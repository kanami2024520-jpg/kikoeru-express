"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const crypto_1 = __importDefault(require("crypto"));
const express_1 = __importDefault(require("express"));
const router = express_1.default.Router();
const express_validator_1 = require("express-validator");
const db_1 = require("../database/db");
const config_1 = require("../config");
const utils_1 = require("../filesystem/utils");
const registry_1 = require("../filesystem/backend/registry");
const validate_1 = require("./utils/validate");
const common_1 = require("../common");
const url_1 = require("./utils/url");
const PAGE_SIZE = config_1.config.pageSize || 12;
router.get('/translate', (0, express_validator_1.query)('page').isInt({ min: -1 }), (0, express_validator_1.query)('work_id').optional({ nullable: true }).isInt(), (0, express_validator_1.query)('file_name').optional({ nullable: true }).isString(), (0, express_validator_1.query)('status').isJSON(), async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const page = parseInt(req.query.page);
    const work_id = req.query.work_id || 0;
    const file_name = req.query.file_name || '';
    const status = JSON.parse(req.query.status || '[]');
    const offset = page === -1 ? 0 : (page - 1) * PAGE_SIZE;
    try {
        const query = () => (0, db_1.getTranslateTasks)(work_id, file_name, status);
        const totalCount = await (0, db_1.countQuery)(query(), 'id');
        const limitCount = (page == -1 && work_id > 0) ? totalCount : PAGE_SIZE;
        let tasks = await query().offset(offset).limit(limitCount).orderBy([{ column: 't_translate_task.status', order: 'asc' }, { column: 't_translate_task.updated_at', order: 'desc' }]);
        res.send({
            pagination: {
                currentPage: page,
                pageSize: limitCount,
                totalCount: totalCount,
            },
            tasks,
        });
    }
    catch (err) {
        res.status(500).send({ error: '查询过程中出错' });
        console.error(err);
    }
});
router.put('/translate/:id/:index', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('index').isInt(), async (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = parseInt(req.params.id);
    const file_id = req.params.index;
    let work;
    try {
        work = await (0, db_1.knex)('t_work').select('root_folder', 'dir').where('id', '=', work_id).first();
    }
    catch (err) {
        next(err);
        return;
    }
    if (!work) {
        res.status(404).send({ error: `找不到作品: ${work_id}` });
        return;
    }
    let loc;
    try {
        loc = (0, registry_1.resolveWork)(work);
    }
    catch {
        res.status(500).send({ error: `找不到文件夹: "${work.root_folder}"，请尝试重启服务器或重新扫描.` });
        return;
    }
    let filePath;
    let audioPath;
    try {
        const tracks = await (0, utils_1.getTrackList)(work_id, loc);
        const track = (0, utils_1.getTrackBySeq)(tracks, file_id);
        audioPath = path_1.default.posix.join(track.subtitle || '', track.title);
        filePath = (0, registry_1.resolveTrackPath)(loc, track);
        if (!(await loc.provider.exists(filePath))) {
            res.status(500).send({ error: `找不到具体的音频文件: "${filePath}"，请尝试重启服务器` });
            return;
        }
    }
    catch (err) {
        res.status(500).send({ error: err.message });
        return;
    }
    try {
        const ids = await (0, db_1.createTranslateTask)(work_id, audioPath);
        res.send({ id: ids[0] });
        const username = config_1.config.auth ? req.user.name : 'admin';
        (0, db_1.markWorkAILyricStatus)(work_id, username, true);
    }
    catch (err) {
        res.status(500).send({ error: err.message });
        return;
    }
});
router.delete('/translate/:id', (0, express_validator_1.param)('id').isInt(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const id = parseInt(req.params.id);
    const idArr = req.body.idArr ? req.body.idArr : [id];
    try {
        for (const id of idArr) {
            const task = await (0, db_1.knex)('t_translate_task').select('work_id').where('id', '=', id).first();
            const work_id = task.work_id;
            await (0, db_1.knex)('t_translate_task').select('*').where('id', '=', id).first().del();
            const lyric_path = path_1.default.join(config_1.config.lyricFolderDir, `${id}.lrc`);
            if (fs_1.default.existsSync(lyric_path)) {
                fs_1.default.unlinkSync(lyric_path);
            }
            const remainTask = await (0, db_1.knex)('t_translate_task')
                .select('id')
                .where('work_id', '=', work_id)
                .first();
            if (!remainTask) {
                const username = config_1.config.auth ? req.user.name : 'admin';
                await (0, db_1.markWorkAILyricStatus)(work_id, username, false);
                console.log(`work[${work_id}] has no translate task no, clear its ai lyric status`);
            }
        }
        res.send({ result: "success" });
    }
    catch (err) {
        res.status(500).send({ error: "删除翻译任务失败：" + err.message });
    }
});
router.get('/translate/get', (0, express_validator_1.query)('id').isInt(), (0, express_validator_1.query)('secret').isString(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const id = parseInt(req.query.id);
    const secret = req.query.secret;
    try {
        const task = await (0, db_1.knex)('t_translate_task')
            .select("id", "worker_status", "work_id", "audio_path")
            .where('id', '=', id)
            .where('secret', '=', secret)
            .first();
        console.log(`get task[${id}] status = `, task);
        res.send({ task });
    }
    catch (err) {
        res.status(500).send({ error: "获取翻译任务状态失败：" + err.message });
    }
});
router.post('/translate/redo/:id', (0, express_validator_1.param)('id').isInt(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const id = parseInt(req.params.id);
    const idArr = req.body.idArr ? req.body.idArr : [id];
    try {
        const counts = await (0, db_1.knex)('t_translate_task').whereIn('id', idArr).update({
            status: common_1.AILyricTaskStatus.PENDING,
            worker_name: "",
            worker_status: "",
            secret: "",
        });
        res.send({ counts });
    }
    catch (err) {
        res.status(500).send({ error: "重试翻译任务失败：" + err.message });
    }
});
router.post('/translate/acquire', (0, express_validator_1.body)('worker_name').isString(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const worker_name = req.body.worker_name;
    try {
        const secret = crypto_1.default.randomBytes(32).toString('hex');
        const count = await (0, db_1.knex)('t_translate_task')
            .where('id', '=', (0, db_1.knex)('t_translate_task')
            .select('id')
            .where('status', '=', common_1.AILyricTaskStatus.PENDING)
            .orderBy([{ column: 't_translate_task.updated_at', order: 'asc' }])
            .first())
            .update({
            status: common_1.AILyricTaskStatus.TRASCRIPTING,
            worker_name,
            worker_status: "task acquired",
            secret,
        });
        if (count == 0) {
            res.status(404).send({ error: "无待认领的翻译任务" });
            return;
        }
        const task = await (0, db_1.knex)('t_translate_task')
            .select('id', 'audio_path')
            .where('secret', '=', secret)
            .first();
        res.send({ id: task.id, secret, audio_ext: path_1.default.extname(task.audio_path) });
    }
    catch (err) {
        res.status(500).send({ error: "申请翻译任务失败：" + err.message });
    }
});
router.post('/translate/status', (0, express_validator_1.body)('id').isString(), (0, express_validator_1.body)('secret').isString(), (0, express_validator_1.body)('worker_status').isString(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const id = req.body.id;
    const secret = req.body.secret;
    const worker_status = req.body.worker_status;
    try {
        const count = await (0, db_1.knex)('t_translate_task')
            .where('id', '=', (0, db_1.knex)('t_translate_task')
            .select('id')
            .where('id', '=', id)
            .where('secret', '=', secret)
            .where('status', '=', common_1.AILyricTaskStatus.TRASCRIPTING)
            .first()).update({
            worker_status
        });
        res.send({ success: count == 1 });
    }
    catch (err) {
        console.log(err.message);
        res.status(500).send({ success: false, error: "申请翻译任务失败：" + err.message });
    }
});
router.get('/translate/download', (0, express_validator_1.query)('id').isInt(), (0, express_validator_1.query)('secret').isString(), async function (req, res) {
    const task_id = req.query.id;
    const secret = req.query.secret;
    try {
        const task = await (0, db_1.knex)('t_translate_task')
            .select('t_translate_task.audio_path', 't_work.root_folder', 't_work.dir')
            .leftJoin('t_work', 't_translate_task.work_id', 't_work.id')
            .where('t_translate_task.id', '=', task_id)
            .where('t_translate_task.secret', '=', secret)
            .first();
        const loc = (0, registry_1.resolveWork)(task);
        if (loc) {
            const relPath = path_1.default.posix.join(loc.workRelPath, task.audio_path);
            const target = await loc.provider.resolveMedia(relPath, 'download');
            if (target.type === 'redirect') {
                res.redirect(target.url);
                return;
            }
            if (config_1.config.offloadMedia) {
                const baseUrl = config_1.config.offloadDownloadPath;
                let offloadUrl = (0, url_1.joinFragments)(baseUrl, loc.rootFolderName, loc.workRelPath, task.audio_path);
                if (process.platform === 'win32') {
                    offloadUrl = offloadUrl.replace(/\\/g, '/');
                }
                res.redirect(offloadUrl);
            }
            else {
                res.download(target.path);
            }
        }
        else {
            res.status(500).send({ error: `找不到文件夹: "${task.root_folder}"，请尝试重启服务器或重新扫描.` });
        }
    }
    catch (err) {
        res.status(404).send({ error: `下载翻译音频文件失败 ${err.message}` });
    }
});
router.post('/translate/finish', (0, express_validator_1.body)('id').isInt(), (0, express_validator_1.body)('secret').isString(), (0, express_validator_1.body)('success').isBoolean(), (0, express_validator_1.body)('lrc_content').isString(), async function (req, res) {
    console.log("translate finished called");
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    console.log("translate finished is valid");
    const id = req.body.id;
    const secret = req.body.secret;
    const success = req.body.success;
    const lrc_content = req.body.lrc_content || "";
    console.log("translate finished: ", id, success);
    try {
        const task = await (0, db_1.knex)('t_translate_task')
            .select('id')
            .where('id', '=', id)
            .where('secret', '=', secret)
            .where('status', '=', common_1.AILyricTaskStatus.TRASCRIPTING)
            .first();
        if (!task) {
            res.status(404).send({ error: "没有找到指定的任务" });
            return;
        }
        if (success) {
            const lyricFolder = config_1.config.lyricFolderDir;
            if (!fs_1.default.existsSync(lyricFolder)) {
                fs_1.default.mkdirSync(lyricFolder, { recursive: true });
            }
            const lyric_path = path_1.default.join(lyricFolder, `${task.id}.lrc`);
            fs_1.default.writeFileSync(lyric_path, lrc_content);
            console.log("save lrc to: ", lyric_path);
            await (0, db_1.knex)('t_translate_task')
                .where('id', '=', id)
                .update({ status: common_1.AILyricTaskStatus.SUCCESS, secret: "" });
        }
        else {
            await (0, db_1.knex)('t_translate_task')
                .where('id', '=', id)
                .update({ status: common_1.AILyricTaskStatus.ERROR, secret: "" });
        }
        res.send({});
    }
    catch (err) {
        console.log(err.message, err.stack);
        res.status(500).send({ success: false, error: "完结翻译任务失败：" + err.message });
    }
});
router.get('/translate/lrc', (0, express_validator_1.query)('id').isInt({ min: 0 }), async (req, res) => {
    console.log("translate get lrc called");
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const id = req.query.id;
    try {
        const task = await (0, db_1.knex)('t_translate_task')
            .select('id')
            .where('id', '=', id)
            .where('status', '=', common_1.AILyricTaskStatus.SUCCESS)
            .first();
        if (!task) {
            res.status(404).send({ error: `没有找到指定成功的任务id=${id}` });
            return;
        }
        const lyricFolder = config_1.config.lyricFolderDir;
        const lyric_path = path_1.default.join(lyricFolder, `${task.id}.lrc`);
        if (!fs_1.default.existsSync(lyric_path)) {
            res.status(404).send({ error: `没有找到该任务的歌词文件，请检查服务器文件目录是否正确，任务id=${id}` });
            return;
        }
        const lrc_content = fs_1.default.readFileSync(lyric_path, {
            encoding: "utf-8",
            flag: 'r',
        });
        res.send({ lrcContent: lrc_content });
    }
    catch (err) {
        console.log(err.message, err.stack);
        res.status(500).send({ success: false, error: "下载翻译歌词失败：" + err.message });
    }
});
exports.default = router;
