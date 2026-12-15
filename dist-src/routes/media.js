"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const router = express_1.default.Router();
const config_1 = require("../config");
const db_1 = require("../database/db");
const express_validator_1 = require("express-validator");
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const jschardet_1 = __importDefault(require("jschardet"));
const utils_1 = require("../filesystem/utils");
const url_1 = require("./utils/url");
const registry_1 = require("../filesystem/backend/registry");
const validate_1 = require("./utils/validate");
const iconv_lite_1 = __importDefault(require("iconv-lite"));
const lyricParser_1 = require("../filesystem/lyricParser");
const common_1 = require("../common");
const audioProcessor_1 = require("../filesystem/audioProcessor");
const trackStore_1 = require("../database/trackStore");
const media_process_1 = require("./media-process");
const supportedLyricExtensions = [".lrc", ".srt", ".vtt"];
router.get('/stream/:id/:index', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('index').isInt(), (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    (0, db_1.knex)('t_work')
        .select('root_folder', 'dir')
        .where('id', '=', req.params.id)
        .first()
        .then((work) => {
        const loc = (0, registry_1.resolveWork)(work);
        if (loc) {
            (0, utils_1.getTrackList)(req.params.id, loc)
                .then(async (tracks) => {
                const track = (0, utils_1.getTrackBySeq)(tracks, req.params.index);
                const relPath = (0, registry_1.resolveTrackPath)(loc, track);
                const extName = path_1.default.extname(track.title).toLocaleLowerCase();
                const isTextFile = extName === '.txt' || extName === '.lrc';
                if (extName === '.flac') {
                    res.setHeader('Content-Type', `audio/flac`);
                }
                const target = await loc.provider.resolveMedia(relPath, 'stream');
                if (target.type === 'redirect') {
                    if (isTextFile) {
                        const fileBuffer = await loc.provider.readFile(relPath);
                        const charsetMatch = jschardet_1.default.detect(fileBuffer).encoding;
                        res.setHeader('Content-Type', `text/plain; charset=${charsetMatch || 'utf-8'}`);
                        res.send(iconv_lite_1.default.decode(fileBuffer, charsetMatch));
                        return;
                    }
                    res.redirect(target.url);
                    return;
                }
                if (isTextFile) {
                    const fileBuffer = fs_1.default.readFileSync(target.path);
                    const charsetMatch = jschardet_1.default.detect(fileBuffer).encoding;
                    if (charsetMatch) {
                        res.setHeader('Content-Type', `text/plain; charset=${charsetMatch}`);
                    }
                }
                if (config_1.config.offloadMedia && !isTextFile) {
                    const baseUrl = config_1.config.offloadStreamPath;
                    let offloadUrl = (0, url_1.joinFragments)(baseUrl, loc.rootFolderName, loc.workRelPath, track.subtitle || '', track.title);
                    if (process.platform === 'win32') {
                        offloadUrl = offloadUrl.replace(/\\/g, '/');
                    }
                    res.redirect(offloadUrl);
                }
                else {
                    res.sendFile(target.path);
                }
            })
                .catch(err => next(err));
        }
        else {
            res.status(500).send({ error: `找不到文件夹: "${work.root_folder}"，请尝试重启服务器或重新扫描.` });
        }
    })
        .catch(err => next(err));
});
router.get('/download/:id/:index', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('index').isInt(), (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    (0, db_1.knex)('t_work')
        .select('root_folder', 'dir')
        .where('id', '=', req.params.id)
        .first()
        .then((work) => {
        const loc = (0, registry_1.resolveWork)(work);
        if (loc) {
            (0, utils_1.getTrackList)(req.params.id, loc)
                .then(async (tracks) => {
                const track = (0, utils_1.getTrackBySeq)(tracks, req.params.index);
                const target = await loc.provider.resolveMedia((0, registry_1.resolveTrackPath)(loc, track), 'download');
                if (target.type === 'redirect') {
                    res.redirect(target.url);
                    return;
                }
                if (config_1.config.offloadMedia) {
                    const baseUrl = config_1.config.offloadDownloadPath;
                    let offloadUrl = (0, url_1.joinFragments)(baseUrl, loc.rootFolderName, loc.workRelPath, track.subtitle || '', track.title);
                    if (process.platform === 'win32') {
                        offloadUrl = offloadUrl.replace(/\\/g, '/');
                    }
                    res.redirect(offloadUrl);
                }
                else {
                    res.download(target.path);
                }
            })
                .catch(err => next(err));
        }
        else {
            res.status(500).send({ error: `找不到文件夹: "${work.root_folder}"，请尝试重启服务器或重新扫描.` });
        }
    })
        .catch(err => next(err));
});
router.get('/query-lrc/:id/:index', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('index').isInt(), async (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = req.params.id;
    const track_index = req.params.index;
    try {
        const work = await (0, db_1.knex)('t_work')
            .select('root_folder', 'dir')
            .where('id', '=', work_id)
            .first();
        const loc = (0, registry_1.resolveWork)(work);
        if (!loc) {
            res.status(500).send({ error: `找不到文件夹: "${work.root_folder}"，请尝试重启服务器或重新扫描.` });
            return;
        }
        const tracks = await (0, utils_1.getTrackList)(work_id, loc);
        const track = (0, utils_1.getTrackBySeq)(tracks, track_index);
        console.log("[find-lrc]", track.subtitle, track.title);
        const lyricTracks = tracks.filter((track) => {
            const ext = path_1.default.extname(track.title).toLowerCase();
            return supportedLyricExtensions.includes(ext);
        }).map(track => ({
            title: track.title,
            subtitle: track.subtitle || '',
            hash: track.hash,
            ext: track.ext,
            isAI: false,
        }));
        console.log("[find-lrc] tracks: ", lyricTracks);
        const aiLrcTaskList = await (0, db_1.getTranslateTasks)(work_id, null, [common_1.AILyricTaskStatus.SUCCESS]);
        const aiLrcTrackList = aiLrcTaskList.map(task => {
            const pp = path_1.default.parse(task.audio_path);
            const mockExt = ".lrc";
            return {
                title: pp.base + mockExt,
                subtitle: pp.dir,
                hash: `${task.id}`,
                ext: mockExt,
                isAI: true,
            };
        });
        const localAndAiTracks = lyricTracks.concat(aiLrcTrackList);
        const fileBasename = path_1.default.parse(track.title).name;
        console.log("[find-lrc] fileBasename: ", fileBasename, track.title);
        const matchedTracks = localAndAiTracks.map((lrcTrack) => {
            let lyricName = lrcTrack.title;
            lyricName = path_1.default.parse(lyricName).name;
            const p = path_1.default.parse(lyricName);
            if (utils_1.supportedMediaExtList.includes(p.ext.toLowerCase())) {
                lyricName = p.name;
            }
            let matchLevel = (0, utils_1.audioLyricMatchLevel)(fileBasename, lyricName);
            console.log("[find-lrc] ", fileBasename, lyricName, matchLevel);
            if (lrcTrack.subtitle != track.subtitle) {
                matchLevel += 0.5;
            }
            return Object.assign({ matchLevel }, lrcTrack);
        });
        matchedTracks.sort((la, lb) => la.matchLevel - lb.matchLevel);
        console.log("[find-lrc] matchedTracks: ", matchedTracks);
        res.send({
            result: true,
            lyricList: matchedTracks,
        });
    }
    catch (err) {
        next(err);
    }
});
router.get('/fetch-lrc/:id/:hash/:ai', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('hash').isInt(), (0, express_validator_1.param)('ai').isInt(), async (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = req.params.id;
    const hash = req.params.hash;
    const is_ai_lyric = Number(req.params.ai) == 1;
    try {
        const work = await (0, db_1.knex)('t_work')
            .select('root_folder', 'dir')
            .where('id', '=', work_id)
            .first();
        const loc = (0, registry_1.resolveWork)(work);
        if (!loc) {
            res.status(500).send({ error: `找不到文件夹: "${work.root_folder}"，请尝试重启服务器或重新扫描.` });
            return;
        }
        let fileName = "";
        let fileBuffer;
        if (is_ai_lyric) {
            const lyricFolder = config_1.config.lyricFolderDir;
            fileName = path_1.default.join(lyricFolder, `${hash}.lrc`);
            fileBuffer = fs_1.default.readFileSync(fileName);
        }
        else {
            const tracks = await (0, utils_1.getTrackList)(work_id, loc);
            const track = (0, utils_1.getTrackBySeq)(tracks, hash);
            fileName = track.title;
            fileBuffer = await loc.provider.readFile((0, registry_1.resolveTrackPath)(loc, track));
        }
        const charsetMatch = jschardet_1.default.detect(fileBuffer).encoding;
        const fileContent = iconv_lite_1.default.decode(fileBuffer, charsetMatch);
        let lrc = [];
        let extension = path_1.default.extname(fileName);
        switch (extension) {
            case ".lrc":
                lrc = (0, lyricParser_1.parseLrc)(fileContent);
                break;
            case ".srt":
            case ".vtt":
                lrc = (0, lyricParser_1.parseSrtOrVtt)(fileContent);
                break;
            default:
                break;
        }
        res.send({
            result: true,
            message: '找到歌词文件',
            hash,
            lyricExtension: extension,
            lrc: lrc,
        });
    }
    catch (e) {
        next(e);
    }
});
router.post('/save-lrc/:id', (0, express_validator_1.param)('id').isInt(), async (req, res, next) => {
    const work_id = req.params.id;
    const writePath = req.body.writePath;
    const lyricLines = req.body.lrc;
    if (!writePath.endsWith(".vtt")) {
        res.status(500).send({ error: `只能保存vtt格式的歌词文件，当前保存路径格式无效${writePath}` });
        return;
    }
    try {
        const work = await (0, db_1.knex)('t_work')
            .select('root_folder', 'dir')
            .where('id', '=', work_id)
            .first();
        const loc = (0, registry_1.resolveWork)(work);
        if (!loc) {
            res.status(500).send({ error: `找不到文件夹: "${work.root_folder}"，请尝试重启服务器或重新扫描.` });
            return;
        }
        const absWorkDir = (0, registry_1.requireLocalRoot)(loc, '保存歌词到作品文件夹');
        const absWritePath = path_1.default.join(absWorkDir, writePath);
        let vtt_content = "WEBVTT\n\n";
        for (let i = 0; i < lyricLines.length; ++i) {
            const oneLyric = lyricLines[i];
            const startMillis = oneLyric.time;
            let endMills = oneLyric.timeEnd >= 0 ? oneLyric.timeEnd : null;
            if (endMills === null) {
                if (i === lyricLines.length - 1) {
                    endMills = startMillis + 60 * 1000 * 3600 * 3600;
                }
                else {
                    endMills = lyricLines[i + 1].time - 1;
                }
            }
            const startTs = (0, utils_1.formatSeconds)(startMillis / 1000, true);
            const endTs = (0, utils_1.formatSeconds)(endMills / 1000, true);
            vtt_content += `${startTs} --> ${endTs}\n${oneLyric.text}\n\n`;
        }
        fs_1.default.writeFileSync(absWritePath, vtt_content);
        res.send({
            result: true,
        });
    }
    catch (e) {
        next(e);
    }
});
router.get('/check-lrc/:id/:index', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('index').isInt(), async (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = req.params.id;
    const track_index = req.params.index;
    try {
        const work = await (0, db_1.knex)('t_work')
            .select('root_folder', 'dir')
            .where('id', '=', work_id)
            .first();
        const loc = (0, registry_1.resolveWork)(work);
        if (!loc) {
            res.status(500).send({ error: `找不到文件夹: "${work.root_folder}"，请尝试重启服务器或重新扫描.` });
            return;
        }
        const tracks = await (0, utils_1.getTrackList)(work_id, loc);
        const track = (0, utils_1.getTrackBySeq)(tracks, track_index);
        console.log("[find-lrc]", track.subtitle, track.title);
        const lyricTracks = tracks.filter((track) => {
            const ext = path_1.default.extname(track.title).toLowerCase();
            return supportedLyricExtensions.includes(ext);
        }).map(track => ({
            title: track.title,
            subtitle: track.subtitle || '',
            hash: track.hash,
            ext: track.ext,
            isAI: false,
        }));
        console.log("[find-lrc] tracks: ", lyricTracks);
        const aiLrcTaskList = await (0, db_1.getTranslateTasks)(work_id, null, [common_1.AILyricTaskStatus.SUCCESS]);
        const aiLrcTrackList = aiLrcTaskList.map(task => {
            const pp = path_1.default.parse(task.audio_path);
            const mockExt = ".lrc";
            return {
                title: pp.base + mockExt,
                subtitle: pp.dir,
                hash: `${task.id}`,
                ext: mockExt,
                isAI: true,
            };
        });
        const localAndAiTracks = lyricTracks.concat(aiLrcTrackList);
        const fileBasename = path_1.default.parse(track.title).name;
        console.log("[find-lrc] fileBasename: ", fileBasename, track.title);
        const matchedTracks = localAndAiTracks.map((lrcTrack) => {
            let lyricName = lrcTrack.title;
            lyricName = path_1.default.parse(lyricName).name;
            const p = path_1.default.parse(lyricName);
            if (utils_1.supportedMediaExtList.includes(p.ext.toLowerCase())) {
                lyricName = p.name;
            }
            let matchLevel = (0, utils_1.audioLyricMatchLevel)(fileBasename, lyricName);
            console.log("[find-lrc] ", fileBasename, lyricName, matchLevel);
            if (lrcTrack.subtitle != track.subtitle) {
                matchLevel += 0.5;
            }
            return Object.assign({ matchLevel }, lrcTrack);
        })
            .filter((lrcTrack) => lrcTrack.matchLevel >= 0);
        matchedTracks.sort((la, lb) => la.matchLevel - lb.matchLevel);
        console.log("[find-lrc] matchedTracks: ", matchedTracks);
        if (matchedTracks.length == 0) {
            res.send({ result: false, message: '不存在歌词文件', hash: '' });
            return;
        }
        const bestLrcTrack = matchedTracks[0];
        let fileName = "";
        let fileBuffer;
        if (bestLrcTrack.isAI) {
            const lyricFolder = config_1.config.lyricFolderDir;
            fileName = path_1.default.join(lyricFolder, `${bestLrcTrack.hash}.lrc`);
            fileBuffer = fs_1.default.readFileSync(fileName);
        }
        else {
            fileName = bestLrcTrack.title;
            fileBuffer = await loc.provider.readFile((0, registry_1.resolveTrackPath)(loc, bestLrcTrack));
        }
        const charsetMatch = jschardet_1.default.detect(fileBuffer).encoding;
        const fileContent = iconv_lite_1.default.decode(fileBuffer, charsetMatch);
        let lrc = [];
        switch (bestLrcTrack.ext) {
            case ".lrc":
                lrc = (0, lyricParser_1.parseLrc)(fileContent);
                break;
            case ".srt":
            case ".vtt":
                lrc = (0, lyricParser_1.parseSrtOrVtt)(fileContent);
                break;
            default:
                break;
        }
        res.send({
            result: true,
            message: '找到歌词文件',
            hash: bestLrcTrack.hash,
            lyricExtension: path_1.default.extname(bestLrcTrack.title).toLowerCase(),
            lrc: lrc,
        });
    }
    catch (err) {
        next(err);
    }
});
router.get('/transcode/:id/:index', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('index').isInt(), async (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const workId = parseInt(req.params.id);
    const hashIndex = parseInt(req.params.index);
    const targetBitRate = (0, utils_1.parseSafeInt)(req.query.bitRate, 128);
    const transcodeTaskIdentifier = (0, audioProcessor_1.genTranscodeTaskIdentifier)(workId, hashIndex, targetBitRate);
    const loopWaitMs = 1000;
    let waitCount = 0;
    let waitedMs = 0;
    while (media_process_1.transcodeRegistry.isActive(transcodeTaskIdentifier)) {
        if (waitedMs >= media_process_1.TRANSCODE_MAX_WAIT_MS) {
            console.error(`[transcode] 等待其他转码任务超过 ${media_process_1.TRANSCODE_MAX_WAIT_MS / 60000} 分钟，放弃：${transcodeTaskIdentifier}`);
            res.status(503).send({ error: '等待其他转码任务超时，请稍后重试' });
            return;
        }
        console.log('wait for same transcoding task...', ++waitCount);
        await (0, utils_1.asleep)(loopWaitMs);
        waitedMs += loopWaitMs;
    }
    const recentFailure = (0, media_process_1.getRecentTranscodeFailure)(transcodeTaskIdentifier);
    if (recentFailure) {
        res.status(502).send({ error: `转码失败：${recentFailure.message}` });
        return;
    }
    try {
        const transcodePath = await (0, media_process_1.runTranscodeTask)(workId, hashIndex, targetBitRate);
        res.sendFile(transcodePath);
    }
    catch (err) {
        next(err);
    }
});
router.get('/pre-transcode/:id/:index', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('index').isInt(), async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const workId = parseInt(req.params.id);
    const hashIndex = parseInt(req.params.index);
    const targetBitRate = (0, utils_1.parseSafeInt)(req.query.bitRate, 128);
    try {
        const readOnly = true;
        const transcodePath = await (0, media_process_1.doTranscodeOrReadFromCache)(workId, hashIndex, targetBitRate, readOnly);
        if (transcodePath !== null) {
            res.send({ ready: Boolean(transcodePath), progress: null });
            return;
        }
    }
    catch (err) {
        console.log('pre-transcode file not exist, ', err);
    }
    const transcodeTaskIdentifier = (0, audioProcessor_1.genTranscodeTaskIdentifier)(workId, hashIndex, targetBitRate);
    const active = media_process_1.transcodeRegistry.getActive(transcodeTaskIdentifier);
    if (!active) {
        res.send({ ready: false, progress: null });
        return;
    }
    res.send({ ready: false, progress: active.info.extra ?? { percent: active.info.percent } });
});
router.post('/pre-transcode/:id/:index', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('index').isInt(), async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const workId = parseInt(req.params.id);
    const hashIndex = parseInt(req.params.index);
    const targetBitRate = (0, utils_1.parseSafeInt)(req.query.bitRate, 128);
    const transcodeTaskIdentifier = (0, audioProcessor_1.genTranscodeTaskIdentifier)(workId, hashIndex, targetBitRate);
    const active = media_process_1.transcodeRegistry.getActive(transcodeTaskIdentifier);
    let isInTranscoding = Boolean(active);
    res.send({
        message: 'pre-transcode started',
        alreadyTranscoding: isInTranscoding,
        progress: active ? (active.info.extra ?? { percent: active.info.percent }) : null,
    });
    if (isInTranscoding) {
        console.log("already transcoding, identifier: ", transcodeTaskIdentifier);
        return;
    }
    try {
        await (0, media_process_1.runTranscodeTask)(workId, hashIndex, targetBitRate);
    }
    catch (err) {
        console.error('pre-transcode failed: ', err);
    }
});
router.get('/calculate/loudnorm/:id/:hash', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('hash').isInt(), async (req, res, next) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const work_id = Number(req.params.id);
    const seq = Number(req.params.hash);
    try {
        const work = await (0, db_1.knex)('t_work')
            .select('root_folder', 'dir')
            .where('id', '=', work_id)
            .first();
        const loc = (0, registry_1.resolveWork)(work);
        if (!loc) {
            res.status(500).send({ error: `找不到文件夹: "${work.root_folder}"，请尝试重启服务器或重新扫描.` });
            return;
        }
        const trackRow = await (0, trackStore_1.getTrackRow)(work_id, seq);
        if (!trackRow) {
            res.status(404).send({ error: `找不到 track: ${work_id}/${seq}` });
            return;
        }
        const rootRelPath = (0, registry_1.toRootFolderRelPath)(loc, trackRow.rel_path);
        const localPath = loc.provider.getLocalPath(rootRelPath);
        const source = localPath || await loc.provider.resolveSource(rootRelPath);
        const loudnormTaskKey = `${work_id}/${seq}`;
        const emptyLoudnorm = {
            input_i: '', input_tp: '', input_lra: '', input_thresh: '',
            output_i: '', output_tp: '', output_lra: '', output_thresh: '',
            normalization_type: '', target_offset: '',
        };
        const fromCache = (lufs) => ({
            loudnorm: { ...emptyLoudnorm, input_i: Number(lufs).toFixed(2) },
            peakLevels: [],
        });
        if (trackRow.lufs !== null && trackRow.lufs !== undefined) {
            res.send(fromCache(trackRow.lufs));
            return;
        }
        const active = media_process_1.loudnormRegistry.getActive(loudnormTaskKey);
        if (active) {
            await active.promise;
            const fresh = await (0, trackStore_1.getTrackRow)(work_id, seq);
            if (fresh && fresh.lufs !== null && fresh.lufs !== undefined) {
                res.send(fromCache(fresh.lufs));
                return;
            }
        }
        console.log("start computing loudnorm for: ", loudnormTaskKey);
        const durationSec = (trackRow.duration === null || trackRow.duration === undefined) ? undefined : Number(trackRow.duration);
        const task = (0, media_process_1.startLoudnormTask)(work_id, seq, source, durationSec);
        const payload = await task.promise;
        console.log("finished computing loudnorm for: ", loudnormTaskKey, payload.loudnorm?.input_i);
        res.send(payload);
    }
    catch (e) {
        next(e);
    }
});
router.use('/', (0, media_process_1.createMediaProcessRouter)());
exports.default = router;
