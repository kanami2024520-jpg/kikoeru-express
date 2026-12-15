"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const express_1 = __importDefault(require("express"));
const router = express_1.default.Router();
const express_validator_1 = require("express-validator");
const db_1 = require("../database/db");
const config_1 = require("../config");
const normalize_1 = __importDefault(require("./utils/normalize"));
const validate_1 = require("./utils/validate");
const randomOrder_1 = require("./randomOrder");
const utils_1 = require("../filesystem/utils");
const workScanQueue_1 = require("../filesystem/workScanQueue");
const scannerModules_1 = require("../filesystem/scannerModules");
const idConverter_1 = require("../filesystem/idConverter");
const registry_1 = require("../filesystem/backend/registry");
const trackStore_1 = require("../database/trackStore");
const audioCache_1 = require("../filesystem/audioCache");
const localCover_1 = require("../filesystem/localCover");
const PAGE_SIZE = config_1.config.pageSize || 12;
router.get('/cover/:id', (0, express_validator_1.param)('id').isInt(), (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = parseInt(req.params.id || "0");
    const type = String(req.query.type || 'main');
    const sendNoImage = () => {
        res.sendFile(path_1.default.join(__dirname, '../static/no-image.jpg'), (err2) => {
            if (err2)
                next(err2);
        });
    };
    const sendCoverWithFallback = (filePath, fallback) => {
        res.sendFile(filePath, (err) => {
            if (!err)
                return;
            if (res.headersSent)
                return;
            fallback();
        });
    };
    const sendLegacyCover = () => {
        const coverPath = (0, utils_1.getCoverPath)(work_id, type);
        res.sendFile(coverPath, (err) => {
            if (!err)
                return;
            if (res.headersSent)
                return;
            sendNoImage();
        });
    };
    if (type !== 'main') {
        sendLegacyCover();
        return;
    }
    const customOrigin = (0, utils_1.getCoverPath)(work_id, type, false);
    const usingCover = (0, utils_1.getCoverPath)(work_id, type, true);
    if (fs_1.default.existsSync(customOrigin) && fs_1.default.existsSync(usingCover)) {
        sendLegacyCover();
        return;
    }
    (0, localCover_1.resolveLocalWorkCover)(work_id)
        .then((localPath) => {
        if (localPath == null) {
            sendLegacyCover();
            return;
        }
        sendCoverWithFallback(localPath, sendLegacyCover);
    })
        .catch(() => sendLegacyCover());
});
router.get('/work/:id', (0, express_validator_1.param)('id').isInt(), (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    let username = 'admin';
    if (config_1.config.auth) {
        username = req.user.name;
    }
    (0, db_1.getWorkMetadata)(Number(req.params.id), username)
        .then(work => {
        (0, normalize_1.default)(work);
        res.send(work[0]);
    })
        .catch(err => next(err));
});
router.get('/workInfo/:code', (0, express_validator_1.param)('code').isString(), (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const code = req.params.code;
    const id = (0, idConverter_1.codeToIdNumber)(code);
    let username = 'admin';
    if (config_1.config.auth) {
        username = req.user.name;
    }
    (0, db_1.getWorkMetadata)(id, username)
        .then(work => {
        (0, normalize_1.default)(work);
        res.send(work[0]);
    })
        .catch(err => next(err));
});
router.get('/tracks/:id', (0, express_validator_1.param)('id').isInt(), async (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = Number(req.params.id);
    try {
        const work = await (0, db_1.knex)('t_work')
            .select('title', 'root_folder', 'dir', 'memo')
            .where('id', '=', work_id)
            .first();
        const loc = (0, registry_1.resolveWork)(work);
        if (loc) {
            try {
                const oldMemo = (0, utils_1.parseWorkMemo)(work.memo);
                const tracks = await (0, utils_1.getTrackList)(work_id, loc, { sync: true });
                const migrated = await (0, utils_1.migrateDurationsFromMemo)(work_id, oldMemo);
                if (oldMemo.duration !== undefined || oldMemo.mtime !== undefined || oldMemo.durationFail !== undefined) {
                    const cleaned = { ...oldMemo };
                    delete cleaned.duration;
                    delete cleaned.mtime;
                    delete cleaned.durationFail;
                    await (0, db_1.setWorkMemo)(work_id, cleaned);
                }
                const finalTracks = migrated > 0 ? await (0, utils_1.getTrackList)(work_id, loc) : tracks;
                if ((0, utils_1.tracksMissingDuration)(finalTracks) || (0, utils_1.consumeWorkScanNeeded)(work_id)) {
                    (0, workScanQueue_1.enqueueWorkScan)(work_id, { priority: true, reason: 'tracks-query' });
                }
                const tree = (0, utils_1.toTree)(finalTracks, work.title, work.dir, loc.rootFolderName);
                (0, utils_1.naturalSortTree)(tree);
                const pathArr = (0, utils_1.getMaxAudioFileFolderForExtensions)(tree, config_1.config.importantWorkTreeOption);
                (0, utils_1.assignImportantPathFlag)(tree, pathArr);
                res.send(tree);
            }
            catch (err) {
                console.error(err);
                res.status(500).send({ error: '获取文件列表失败，请检查文件是否存在或重新扫描清理' });
            }
        }
        else {
            res.status(500).send({ error: `找不到文件夹: "${work.root_folder}"，请尝试重启服务器或重新扫描.` });
        }
    }
    catch (err) {
        next(err);
    }
});
router.get('/works', (0, express_validator_1.query)('page').optional({ nullable: true }).isInt(), (0, express_validator_1.query)('order').optional({ nullable: true }).isIn(["release", "rating", "dl_count", "price", "rate_average_2dp", "review_count", "id", "created_at", "random", "betterRandom", "total_duration"]), (0, express_validator_1.query)('sort').optional({ nullable: true }).isIn(['desc', 'asc']), (0, express_validator_1.query)('nsfw').optional({ nullable: true }).isInt().isIn([0, 1, 2]), (0, express_validator_1.query)('seed').optional({ nullable: true }).isInt(), async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const currentPage = parseInt(req.query.page) || 1;
    const order = req.query.order || 'release';
    const sort = req.query.sort || 'desc';
    const nsfw = parseInt(req.query.nsfw || '0');
    const lyric = req.query.lyric || '';
    const offset = (currentPage - 1) * PAGE_SIZE;
    const username = config_1.config.auth ? req.user.name : 'admin';
    const shuffleSeed = req.query.seed ? req.query.seed : 7;
    try {
        const query = () => (0, db_1.lyricFilter)(lyric, (0, db_1.nsfwFilter)(nsfw, (0, db_1.getWorksBy)(username)));
        const totalCount = await (0, db_1.countQuery)(query(), 'id');
        let works = null;
        if (order === 'random') {
            const ids = await (0, randomOrder_1.randomPageIds)({
                baseQuery: query,
                seed: shuffleSeed,
                offset,
                limit: PAGE_SIZE,
                scope: `works|${username}|${lyric}|${nsfw}`,
            });
            works = ids.length ? await query().whereIn('id', ids) : [];
            works = orderRowsByIds(works, ids);
        }
        else if (order === 'betterRandom') {
            works = await query().limit(1).orderByRaw('random()');
        }
        else {
            works = await query().offset(offset).limit(PAGE_SIZE).orderBy(order, sort)
                .orderBy([{ column: 'release', order: 'desc' }, { column: 'id', order: 'desc' }]);
        }
        works = (0, normalize_1.default)(works);
        res.send({
            works,
            pagination: {
                currentPage,
                pageSize: PAGE_SIZE,
                totalCount,
            }
        });
    }
    catch (err) {
        res.status(500).send({ error: '服务器错误' });
        console.error(err);
    }
});
router.get('/:field(circle|tag|va)s/:id', (0, express_validator_1.param)('field').isIn(['circle', 'tag', 'va']), (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    return (0, db_1.getMetadata)({ field: req.params.field, id: req.params.id })
        .then(item => {
        if (item) {
            res.send(item);
        }
        else {
            const errorMessage = {
                'circle': `社团${req.params.id}不存在`,
                'tag': `标签${req.params.id}不存在`,
                'va': `声优${req.params.id}不存在`
            };
            res.status(404).send({ error: errorMessage[req.params.field] });
        }
    })
        .catch(err => next(err));
});
router.get('/search', async (req, res) => {
    const keyword = req.query.keyword ? req.query.keyword.trim() : '';
    const isAdvance = 1 === parseInt(req.query.isAdvance || "0");
    const currentPage = parseInt(req.query.page) || 1;
    const order = req.query.order || 'release';
    const sort = req.query.sort || 'desc';
    const nsfw = parseInt(req.query.nsfw || '0');
    const lyric = req.query.lyric || '';
    const offset = (currentPage - 1) * PAGE_SIZE;
    const username = config_1.config.auth ? req.user.name : 'admin';
    const shuffleSeed = req.query.seed ? req.query.seed : 7;
    try {
        const conditions = isAdvance
            ? JSON.parse(keyword)
            : (0, db_1.keywordToSearchConditions)(keyword);
        const query = () => (0, db_1.lyricFilter)(lyric, (0, db_1.nsfwFilter)(nsfw, (0, db_1.advanceSearch)(conditions, username)));
        const totalCount = await (0, db_1.countQuery)(query(), 'id');
        let works = null;
        if (order === 'random') {
            const ids = await (0, randomOrder_1.randomPageIds)({
                baseQuery: query,
                seed: shuffleSeed,
                offset,
                limit: PAGE_SIZE,
                scope: `search|${username}|${isAdvance ? 'adv' : 'kw'}|${keyword}|${lyric}|${nsfw}`,
            });
            works = ids.length ? await query().whereIn('id', ids) : [];
            works = orderRowsByIds(works, ids);
        }
        else {
            works = await query().offset(offset).limit(PAGE_SIZE).orderBy(order, sort)
                .orderBy([{ column: 'release', order: 'desc' }, { column: 'id', order: 'desc' }]);
        }
        works = (0, normalize_1.default)(works);
        res.send({
            works,
            pagination: {
                currentPage,
                pageSize: PAGE_SIZE,
                totalCount: totalCount
            }
        });
    }
    catch (err) {
        res.status(500).send({ error: '查询过程中出错' });
        console.error(err);
    }
});
router.get('/:field(circle|tag|va)s/:id/works', (0, express_validator_1.param)('field').isIn(['circle', 'tag', 'va']), async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const currentPage = parseInt(req.query.page) || 1;
    const order = req.query.order || 'release';
    const sort = req.query.sort || 'desc';
    const nsfw = parseInt(req.query.nsfw || '0');
    const lyric = req.query.lyric || '';
    const offset = (currentPage - 1) * PAGE_SIZE;
    const username = config_1.config.auth ? req.user.name : 'admin';
    const shuffleSeed = req.query.seed ? req.query.seed : 7;
    try {
        const field = req.params.field;
        const conditionType = field === 'circle'
            ? db_1.AdvanceSearchCondType.CIRCLE
            : field === 'tag'
                ? db_1.AdvanceSearchCondType.TAG
                : db_1.AdvanceSearchCondType.VA;
        const query = () => (0, db_1.lyricFilter)(lyric, (0, db_1.nsfwFilter)(nsfw, (0, db_1.advanceSearch)([{ t: conditionType, d: req.params.id }], username)));
        const totalCount = await (0, db_1.countQuery)(query(), 'id');
        let works = null;
        if (order === 'random') {
            const ids = await (0, randomOrder_1.randomPageIds)({
                baseQuery: query,
                seed: shuffleSeed,
                offset,
                limit: PAGE_SIZE,
                scope: `${field}|${username}|${req.params.id}|${lyric}|${nsfw}`,
            });
            works = ids.length ? await query().whereIn('id', ids) : [];
            works = orderRowsByIds(works, ids);
        }
        else {
            works = await query().offset(offset).limit(PAGE_SIZE).orderBy(order, sort)
                .orderBy([{ column: 'release', order: 'desc' }, { column: 'id', order: 'desc' }]);
        }
        works = (0, normalize_1.default)(works);
        res.send({
            works,
            pagination: {
                currentPage,
                pageSize: PAGE_SIZE,
                totalCount: totalCount
            }
        });
    }
    catch (err) {
        res.status(500).send({ error: '查询过程中出错' });
        console.error(err);
    }
});
router.get('/:field(circle|tag|va)s/', (0, express_validator_1.param)('field').isIn(['circle', 'tag', 'va']), (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const field = req.params.field;
    (0, db_1.getLabels)(field)
        .orderBy(`name`, 'asc')
        .then(list => res.send(list))
        .catch(err => next(err));
});
router.post('/uncensor/tags', async function (req, res) {
    console.log("uncensor tags name");
    await (0, db_1.uncensorDlsiteTags)();
    res.send({ result: "finished" });
});
router.post('/work/scan/:id', (0, express_validator_1.param)('id').isInt(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = parseInt(req.params.id);
    try {
        const work = await (0, db_1.knex)('t_work')
            .select('root_folder', 'dir', 'lyric_status', 'memo')
            .where('id', '=', work_id)
            .first();
        const loc = (0, registry_1.resolveWork)(work);
        if (!loc) {
            res.status(500).send({ error: "扫描作品文件失败，没有找到rootFolder: " + work.root_folder });
            return;
        }
        const oldMemo = (0, utils_1.parseWorkMemo)(work.memo);
        const { memo } = await (0, utils_1.scrapeWorkMemoLight)(loc);
        await (0, db_1.setWorkMemo)(work_id, memo);
        await (0, db_1.updateWorkLocalLyricStatus)(memo.isContainLyric, work.lyric_status, work_id);
        await (0, utils_1.syncWorkTracks)(work_id, loc);
        await (0, utils_1.migrateDurationsFromMemo)(work_id, oldMemo);
        const rows = await (0, trackStore_1.getTrackRows)(work_id);
        const workScanQueued = (0, utils_1.rowsMissingDuration)(rows);
        if (workScanQueued)
            (0, workScanQueue_1.enqueueWorkScan)(work_id, { priority: true, reason: 'manual-rescan' });
        res.send({ memo, workScanQueued });
    }
    catch (err) {
        console.error(err);
        res.status(500).send({ error: "刷新作品本地文件失败：" + err.message });
    }
});
router.post('/work/:id/cover', (0, express_validator_1.param)('id').isInt(), async function (req, res) {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = parseInt(req.params.id);
    try {
        const result = await (0, scannerModules_1.fetchCoverForWork)(work_id);
        if (result === 'added') {
            res.send({ result, message: '封面抓取完成' });
        }
        else if (result === 'skipped') {
            res.send({ result, message: '封面已完整，或 DLsite/ASMR ONE 无可用封面' });
        }
        else {
            res.status(500).send({ error: '封面抓取失败（DLsite/ASMR ONE 均无可用封面）' });
        }
    }
    catch (err) {
        console.error(err);
        res.status(500).send({ error: "抓取封面失败：" + err.message });
    }
});
router.post('/work/fix/gbk/:id', (0, express_validator_1.param)('id').isInt(), async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = req.params.id;
    try {
        const work = await (0, db_1.knex)('t_work')
            .select('title', 'root_folder', 'dir', 'lyric_status', 'memo')
            .where('id', '=', work_id)
            .first();
        const loc = (0, registry_1.resolveWork)(work);
        if (loc) {
            const workdir = (0, registry_1.requireLocalRoot)(loc, '修复文件名乱码');
            try {
                await (0, utils_1.fixGBKShiftJISEncodingBug)(workdir);
                const oldMemo = (0, utils_1.parseWorkMemo)(work.memo);
                const { memo } = await (0, utils_1.scrapeWorkMemoLight)(loc);
                await (0, db_1.setWorkMemo)(work_id, memo);
                await (0, db_1.updateWorkLocalLyricStatus)(memo.isContainLyric, work.lyric_status, work_id);
                await (0, utils_1.syncWorkTracks)(work_id, loc);
                await (0, utils_1.migrateDurationsFromMemo)(work_id, oldMemo);
                const rows = await (0, trackStore_1.getTrackRows)(work_id);
                const workScanQueued = (0, utils_1.rowsMissingDuration)(rows);
                if (workScanQueued)
                    (0, workScanQueue_1.enqueueWorkScan)(work_id, { priority: true, reason: 'gbk-fix' });
                res.send({ memo, workScanQueued });
            }
            catch (err) {
                res.status(500).send({ error: '修复乱码文件夹出现错误' + err.message });
            }
        }
        else {
            res.status(500).send({ error: `找不到文件夹: "${work.root_folder}"，请尝试重启服务器或重新扫描.` });
        }
    }
    catch (err) {
        if (err.name === 'UnsupportedOnRemoteError') {
            res.status(501).send({ error: err.message, remoteReadonly: true });
            return;
        }
        console.error(err);
        res.status(500).send({ error: "修复乱码问题失败：" + err.message });
    }
});
router.delete('/work/:id', (0, express_validator_1.param)('id').isInt(), async (req, res, _next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = parseInt(req.params.id);
    const deleteFiles = req.query.deleteFiles === 'true';
    try {
        const work = await (0, db_1.knex)('t_work')
            .select('root_folder', 'dir', 'title')
            .where('id', '=', work_id)
            .first();
        if (!work) {
            res.status(404).send({ error: `作品 id=${work_id} 不存在` });
            return;
        }
        let loc = null;
        try {
            loc = (0, registry_1.resolveWork)(work);
        }
        catch { }
        const remoteFilesKept = deleteFiles && loc !== null && !loc.writable;
        if (deleteFiles && loc && loc.writable) {
            const workFolderPath = (0, registry_1.requireLocalRoot)(loc, '删除作品文件');
            if (fs_1.default.existsSync(workFolderPath)) {
                fs_1.default.rmSync(workFolderPath, { recursive: true, force: true });
                console.log(`已删除本地文件: ${workFolderPath}`);
            }
        }
        try {
            (0, utils_1.deleteCoverImageFromDisk)((0, idConverter_1.idNumberToCode)(work_id));
        }
        catch (e) {
            console.warn(`删除封面失败: ${e.message}`);
        }
        await db_1.knex.transaction(async (trx) => { await (0, db_1.removeWork)(work_id, async () => trx); });
        res.send({
            success: true,
            message: remoteFilesKept
                ? `作品 "${work.title}" 的数据库记录已删除；该作品位于只读的远程媒体库，实际文件未删除`
                : `作品 "${work.title}" 已删除`,
            remoteFilesKept,
        });
    }
    catch (err) {
        console.error(err);
        res.status(500).send({ error: '删除作品失败：' + err.message });
    }
});
router.get('/work/:id/fileinfo', (0, express_validator_1.param)('id').isInt(), async (req, res, _next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = parseInt(req.params.id);
    try {
        const work = await (0, db_1.knex)('t_work')
            .select('root_folder', 'dir')
            .where('id', '=', work_id)
            .first();
        if (!work) {
            res.status(404).send({ error: `作品 id=${work_id} 不存在` });
            return;
        }
        let loc = null;
        try {
            loc = (0, registry_1.resolveWork)(work);
        }
        catch { }
        const rootFolderConfig = config_1.config.rootFolders.find(rf => rf.name === work.root_folder);
        const remoteConfig = rootFolderConfig && rootFolderConfig.type === 'openlist' ? rootFolderConfig : null;
        const remoteBase = remoteConfig
            ? `${remoteConfig.url.replace(/\/+$/, '')}${remoteConfig.basePath.startsWith('/') ? '' : '/'}${remoteConfig.basePath}`
            : '';
        const localRootPath = loc ? loc.provider.getLocalPath('') : null;
        const localFullPath = loc ? loc.provider.getLocalPath(loc.workRelPath) : null;
        const path = localRootPath || remoteBase || '';
        const fullPath = localFullPath || (remoteBase && loc ? `${remoteBase}/${loc.workRelPath}` : null);
        res.send({
            rootFolder: loc ? {
                name: loc.rootFolderName,
                path,
                type: loc.provider.kind,
                writable: loc.provider.writable,
                url: remoteConfig ? remoteConfig.url : undefined,
                basePath: remoteConfig ? remoteConfig.basePath : undefined,
            } : null,
            dir: work.dir,
            fullPath,
            writable: loc ? loc.writable : false,
        });
    }
    catch (err) {
        console.error(err);
        res.status(500).send({ error: '获取文件信息失败：' + err.message });
    }
});
router.get('/work/:id/trackinfo', (0, express_validator_1.param)('id').isInt(), async (req, res, _next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = parseInt(req.params.id);
    try {
        const work = await (0, db_1.knex)('t_work')
            .select('id', 'title', 'root_folder', 'dir', 'track_max_seq')
            .where('id', '=', work_id)
            .first();
        if (!work) {
            res.status(404).send({ error: `作品 id=${work_id} 不存在` });
            return;
        }
        let loc = null;
        try {
            loc = (0, registry_1.resolveWork)(work);
        }
        catch { }
        const rootFolderConfig = config_1.config.rootFolders.find(rf => rf.name === work.root_folder);
        const remoteConfig = rootFolderConfig && rootFolderConfig.type === 'openlist' ? rootFolderConfig : null;
        const remoteBase = remoteConfig
            ? `${remoteConfig.url.replace(/\/+$/, '')}${remoteConfig.basePath.startsWith('/') ? '' : '/'}${remoteConfig.basePath}`
            : '';
        let rows = [];
        let trackTableReady = true;
        try {
            rows = await (0, trackStore_1.getTrackRows)(work_id);
        }
        catch (err) {
            trackTableReady = false;
            console.error('读取 t_track 失败（可能尚未执行迁移）：', err);
        }
        const cacheDir = (0, audioCache_1.workCacheDir)(config_1.config.audioCacheFolderDir, work_id);
        const tracks = rows.map((row) => {
            const relPath = row.rel_path;
            const rootRelPath = loc ? path_1.default.posix.join(loc.workRelPath, relPath) : relPath;
            let waveformFile = null;
            if (row.waveform_path) {
                const abs = path_1.default.join(config_1.config.audioCacheFolderDir, row.waveform_path);
                try {
                    const st = fs_1.default.statSync(abs);
                    waveformFile = { path: abs, exists: true, size: st.size, mtime: st.mtimeMs };
                }
                catch {
                    waveformFile = { path: abs, exists: false, size: 0, mtime: 0 };
                }
            }
            return {
                id: Number(row.id),
                seq: Number(row.seq),
                relPath,
                rootRelPath,
                ext: row.ext,
                fileType: row.file_type,
                size: Number(row.size),
                mtime: Number(row.mtime),
                duration: row.duration,
                durationProbeMtime: row.duration_probe_mtime,
                sampleRate: row.sample_rate,
                channels: row.channels,
                bitRate: row.bit_rate,
                lufs: row.lufs,
                lufsUpdatedAt: row.lufs_updated_at,
                waveformPath: row.waveform_path,
                waveformFormat: row.waveform_format,
                waveformResolution: row.waveform_resolution,
                waveformUpdatedAt: row.waveform_updated_at,
                transcode: row.transcode,
                createdAt: row.created_at ?? null,
                updatedAt: row.updated_at ?? null,
                waveformFile,
            };
        });
        const summary = {
            total: tracks.length,
            audio: tracks.filter(t => t.fileType === 'audio').length,
            withDuration: tracks.filter(t => t.duration !== null && t.duration !== undefined).length,
            withLufs: tracks.filter(t => t.lufs !== null && t.lufs !== undefined).length,
            withWaveform: tracks.filter(t => !!t.waveformPath).length,
            withTranscode: tracks.filter(t => t.transcode !== null && t.transcode !== undefined).length,
            totalSize: tracks.reduce((sum, t) => sum + (t.size || 0), 0),
        };
        res.send({
            work: {
                id: Number(work.id),
                title: work.title,
                dir: work.dir,
                trackMaxSeq: work.track_max_seq,
            },
            mediaLibrary: {
                name: loc ? loc.rootFolderName : work.root_folder,
                type: loc ? loc.provider.kind : (remoteConfig ? 'openlist' : 'local'),
                writable: loc ? loc.writable : false,
                absolutePath: (loc ? loc.provider.getLocalPath('') : null) || remoteBase || '',
                url: remoteConfig ? remoteConfig.url : undefined,
                basePath: remoteConfig ? remoteConfig.basePath : undefined,
            },
            paths: {
                dir: work.dir,
                fullPath: loc ? loc.provider.getLocalPath(loc.workRelPath) : (remoteBase || null),
                cacheDir,
            },
            trackTableReady,
            summary,
            tracks,
        });
    }
    catch (err) {
        console.error(err);
        res.status(500).send({ error: '获取作品内部数据失败：' + err.message });
    }
});
function orderRowsByIds(rows, ids) {
    const byId = new Map(rows.map((row) => [Number(row.id), row]));
    return ids.map((id) => byId.get(Number(id))).filter(Boolean);
}
exports.default = router;
