"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.RESULT_WAIT_MAX_MS = exports.RESULT_WAIT_DEFAULT_MS = exports.TRANSCODE_MAX_WAIT_MS = exports.waveformRegistry = exports.loudnormRegistry = exports.transcodeRegistry = exports.TaskRegistry = void 0;
exports.taskKey = taskKey;
exports.getRecentTranscodeFailure = getRecentTranscodeFailure;
exports.doTranscodeOrReadFromCache = doTranscodeOrReadFromCache;
exports.runTranscodeTask = runTranscodeTask;
exports.startTranscodeTask = startTranscodeTask;
exports.startLoudnormTask = startLoudnormTask;
exports.sendWaveform = sendWaveform;
exports.readCachedWaveform = readCachedWaveform;
exports.hasCachedWaveform = hasCachedWaveform;
exports.startWaveformTask = startWaveformTask;
exports.isMediaTaskName = isMediaTaskName;
exports.createMediaProcessRouter = createMediaProcessRouter;
const express_1 = __importDefault(require("express"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const express_validator_1 = require("express-validator");
const events_1 = require("events");
const config_1 = require("../config");
const db_1 = require("../database/db");
const audioProcessor_1 = require("../filesystem/audioProcessor");
const trackStore_1 = require("../database/trackStore");
const audioCache_1 = require("../filesystem/audioCache");
const TaskQueue_1 = require("../utils/TaskQueue");
const utils_1 = require("../filesystem/utils");
const registry_1 = require("../filesystem/backend/registry");
const audioWaveform_1 = require("../filesystem/audioWaveform");
const waveformCodec_1 = require("../filesystem/waveformCodec");
const validate_1 = require("./utils/validate");
class TaskRegistry {
    constructor(keepMs = 60 * 1000) {
        this.keepMs = keepMs;
        this.tasks = new Map();
    }
    get(key) {
        return this.tasks.get(key);
    }
    getActive(key) {
        const task = this.tasks.get(key);
        if (!task)
            return undefined;
        return task.info.state === 'queued' || task.info.state === 'running' ? task : undefined;
    }
    isActive(key) {
        return this.getActive(key) !== undefined;
    }
    create(key, options = {}) {
        const handle = {
            key,
            retained: options.retained !== false,
            info: {
                state: 'queued',
                percent: options.percent ?? 0,
                updatedAt: Date.now(),
                extra: options.extra,
            },
            emitter: new events_1.EventEmitter(),
        };
        handle.emitter.setMaxListeners(0);
        this.tasks.set(key, handle);
        return handle;
    }
    update(handle, patch) {
        handle.info = { ...handle.info, ...patch, updatedAt: Date.now() };
        handle.emitter.emit('progress', handle.info);
        return handle.info;
    }
    finish(handle, patch) {
        const info = this.update(handle, patch);
        if (handle.retained) {
            setTimeout(() => { if (this.tasks.get(handle.key) === handle)
                this.tasks.delete(handle.key); }, this.keepMs).unref?.();
        }
        else {
            this.remove(handle);
        }
        return info;
    }
    remove(handle) {
        if (this.tasks.get(handle.key) === handle)
            this.tasks.delete(handle.key);
    }
}
exports.TaskRegistry = TaskRegistry;
exports.transcodeRegistry = new TaskRegistry();
exports.loudnormRegistry = new TaskRegistry();
exports.waveformRegistry = new TaskRegistry();
function taskKey(workId, seq) {
    return workId + '/' + seq;
}
const transcodeTaskFailures = new Map();
const TRANSCODE_FAILURE_TTL_MS = 30 * 1000;
exports.TRANSCODE_MAX_WAIT_MS = 15 * 60 * 1000;
function recordTranscodeFailure(identifier, message) {
    const now = Date.now();
    for (const [key, value] of transcodeTaskFailures) {
        if (now - value.at > TRANSCODE_FAILURE_TTL_MS)
            transcodeTaskFailures.delete(key);
    }
    transcodeTaskFailures.set(identifier, { message, at: now });
}
function getRecentTranscodeFailure(identifier) {
    const failure = transcodeTaskFailures.get(identifier);
    if (!failure)
        return null;
    if (Date.now() - failure.at > TRANSCODE_FAILURE_TTL_MS) {
        transcodeTaskFailures.delete(identifier);
        return null;
    }
    return failure;
}
async function doTranscodeOrReadFromCache(workId, hashIndex, targetBitRate, readOnly = false, onEvent) {
    const transcodeTaskIdentifier = (0, audioProcessor_1.genTranscodeTaskIdentifier)(workId, hashIndex, targetBitRate);
    const work = await (0, db_1.knex)('t_work')
        .select('root_folder', 'dir')
        .where('id', '=', workId)
        .first();
    const loc = (0, registry_1.resolveWork)(work);
    if (!loc) {
        throw new Error('找不到文件夹: "' + work.root_folder + '"，请尝试重启服务器或重新扫描.');
    }
    const trackRow = await (0, trackStore_1.getTrackRow)(workId, hashIndex);
    if (!trackRow) {
        throw new Error('找不到 track: ' + workId + '/' + hashIndex);
    }
    const relPath = (0, registry_1.toRootFolderRelPath)(loc, trackRow.rel_path);
    const source = await loc.provider.resolveSource(relPath);
    if (!utils_1.supportedMediaExtList.includes(trackRow.ext)) {
        throw new Error('Unsupported media type');
    }
    const transcodePath = (0, audioCache_1.genTranscodeOutputPath)(config_1.config.audioCacheFolderDir, workId, hashIndex, targetBitRate);
    const transcodeTempPath = (0, audioCache_1.genTranscodeTempOutputPath)(config_1.config.audioCacheFolderDir, workId);
    if (fs_1.default.existsSync(transcodePath)) {
        return transcodePath;
    }
    if (readOnly) {
        return null;
    }
    (0, utils_1.ensureDir)(path_1.default.dirname(transcodeTempPath));
    onEvent?.('start');
    function onProgress(progressObj) {
        onEvent?.('progress', progressObj);
    }
    try {
        await (0, audioProcessor_1.convertAudioToM4a)(source, transcodeTempPath, targetBitRate, onProgress);
    }
    catch (err) {
        recordTranscodeFailure(transcodeTaskIdentifier, err && err.message ? err.message : String(err));
        try {
            fs_1.default.rmSync(transcodeTempPath, { force: true });
        }
        catch {
        }
        throw err;
    }
    try {
        fs_1.default.copyFileSync(transcodeTempPath, transcodePath);
    }
    catch (e) {
        console.log('trancode write file error: ', e);
    }
    fs_1.default.unlink(transcodeTempPath, (err) => {
        if (err) {
            console.error('delete temp transcode failed: ', err);
        }
    });
    setTimeout(() => {
        (0, audioCache_1.deleteOldTranscodeFiles)(config_1.config.audioCacheFolderDir, config_1.config.transcodeKeepCount);
    }, 1000 * 10);
    if (!fs_1.default.existsSync(transcodePath)) {
        throw new Error('transcode final check error, output file not exist may due to some system error');
    }
    return transcodePath;
}
function transcodeEventUpdater(handle) {
    return (event, params) => {
        if (event === 'start') {
            exports.transcodeRegistry.update(handle, { state: 'running', percent: 0, extra: { percent: 0 } });
            return;
        }
        const raw = Number(params?.percent);
        const percent = Number.isFinite(raw) ? Math.max(0, Math.min(99, Math.round(raw))) : handle.info.percent;
        exports.transcodeRegistry.update(handle, { state: 'running', percent, extra: { ...(params ?? {}) } });
    };
}
async function runTranscodeTask(workId, hashIndex, targetBitRate) {
    const key = (0, audioProcessor_1.genTranscodeTaskIdentifier)(workId, hashIndex, targetBitRate);
    const handle = exports.transcodeRegistry.create(key, { retained: false, extra: { percent: 0 } });
    const promise = doTranscodeOrReadFromCache(workId, hashIndex, targetBitRate, false, transcodeEventUpdater(handle));
    handle.promise = promise;
    try {
        const outputPath = await promise;
        exports.transcodeRegistry.finish(handle, { state: 'done', percent: 100 });
        return outputPath;
    }
    catch (err) {
        exports.transcodeRegistry.finish(handle, { state: 'failed', percent: 0, error: err instanceof Error ? err.message : String(err) });
        throw err;
    }
}
function startTranscodeTask(workId, hashIndex, targetBitRate) {
    const key = (0, audioProcessor_1.genTranscodeTaskIdentifier)(workId, hashIndex, targetBitRate);
    const existing = exports.transcodeRegistry.getActive(key);
    if (existing)
        return existing;
    const handle = exports.transcodeRegistry.create(key, { retained: true, extra: { percent: 0 } });
    handle.promise = doTranscodeOrReadFromCache(workId, hashIndex, targetBitRate, false, transcodeEventUpdater(handle)).then((outputPath) => { exports.transcodeRegistry.finish(handle, { state: 'done', percent: 100 }); return outputPath; }, (err) => { exports.transcodeRegistry.finish(handle, { state: 'failed', percent: 0, error: err && err.message ? err.message : String(err) }); return null; });
    return handle;
}
async function computeAndPersistLoudnorm(workId, seq, source, durationSec, onState) {
    const result = await TaskQueue_1.lightTaskQueue.add(() => {
        onState({ state: 'running', percent: 0 });
        return (0, audioProcessor_1.calculateLUFSReadOnly)(source, {
            durationSec,
            onProgress: (percent) => onState({ state: 'running', percent }),
        });
    });
    const loudnorm = result;
    const lufsValue = Number(loudnorm && loudnorm.input_i);
    if (Number.isFinite(lufsValue)) {
        await (0, trackStore_1.updateTrackLufs)(workId, seq, lufsValue);
    }
    return { loudnorm, peakLevels: [] };
}
function startLoudnormTask(workId, seq, source, durationSec) {
    const key = taskKey(workId, seq);
    const existing = exports.loudnormRegistry.getActive(key);
    if (existing)
        return existing;
    const handle = exports.loudnormRegistry.create(key, { retained: true });
    const compute = computeAndPersistLoudnorm(workId, seq, source, durationSec, (patch) => exports.loudnormRegistry.update(handle, patch));
    handle.promise = compute;
    void compute.then(() => exports.loudnormRegistry.finish(handle, { state: 'done', percent: 100 }), (err) => exports.loudnormRegistry.finish(handle, { state: 'failed', percent: 0, error: err && err.message ? err.message : String(err) }));
    return handle;
}
const WAVEFORM_FORMAT = 'KWAV/' + waveformCodec_1.WAVEFORM_VERSION;
function sendWaveform(res, buffer) {
    res.setHeader('Content-Type', 'application/octet-stream');
    res.send(buffer);
}
async function readCachedWaveform(workId, seq, wantFormat) {
    const row = await (0, trackStore_1.getTrackRow)(workId, seq);
    if (!row || !row.waveform_path || row.waveform_format !== wantFormat)
        return null;
    const abs = path_1.default.join(config_1.config.audioCacheFolderDir, row.waveform_path);
    try {
        const buffer = fs_1.default.readFileSync(abs);
        return { buffer, waveform: (0, waveformCodec_1.decodeAudioWaveform)(buffer) };
    }
    catch (e) {
        console.error('read persisted waveform failed: ', abs, e);
        return null;
    }
}
function hasCachedWaveform(row) {
    if (!row || !row.waveform_path || row.waveform_format !== WAVEFORM_FORMAT)
        return false;
    const abs = path_1.default.join(config_1.config.audioCacheFolderDir, row.waveform_path);
    try {
        return fs_1.default.statSync(abs).isFile();
    }
    catch {
        return false;
    }
}
async function computeAndPersistWaveform(workId, seq, source, wantFormat, onState) {
    const waveform = await TaskQueue_1.heavyTaskQueue.add(() => {
        onState({ state: 'running', percent: 0 });
        return (0, audioWaveform_1.getAudioWaveform)(source, { onProgress: (percent) => onState({ state: 'running', percent }) });
    });
    const buffer = (0, waveformCodec_1.encodeAudioWaveform)(waveform);
    try {
        const abs = (0, audioCache_1.genWaveformPath)(config_1.config.audioCacheFolderDir, workId, seq);
        fs_1.default.mkdirSync(path_1.default.dirname(abs), { recursive: true });
        const tmp = abs + '.tmp';
        fs_1.default.writeFileSync(tmp, buffer);
        fs_1.default.renameSync(tmp, abs);
        await (0, trackStore_1.updateTrackWaveform)(workId, seq, (0, audioCache_1.relativeWaveformPath)(workId, seq), wantFormat, waveform.bucketDurationSec);
    }
    catch (e) {
        console.error('persist waveform failed: ', e);
    }
    return { buffer, waveform };
}
function startWaveformTask(workId, seq, source, wantFormat) {
    const key = taskKey(workId, seq);
    const existing = exports.waveformRegistry.getActive(key);
    if (existing)
        return existing;
    const handle = exports.waveformRegistry.create(key, { retained: true });
    handle.promise = computeAndPersistWaveform(workId, seq, source, wantFormat, (patch) => exports.waveformRegistry.update(handle, patch)).then(() => { exports.waveformRegistry.finish(handle, { state: 'done', percent: 100 }); }, (err) => { exports.waveformRegistry.finish(handle, { state: 'failed', percent: 0, error: err && err.message ? err.message : String(err) }); });
    return handle;
}
const MEDIA_TASK_NAMES = ['transcode', 'loudnorm', 'waveform'];
function isMediaTaskName(value) {
    return MEDIA_TASK_NAMES.includes(value);
}
class TaskRouteError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
        this.name = 'TaskRouteError';
    }
}
function transcodeOutputPath(ctx) {
    return (0, audioCache_1.genTranscodeOutputPath)(config_1.config.audioCacheFolderDir, ctx.workId, ctx.seq, ctx.bitRate);
}
async function resolveSourcePath(ctx) {
    const work = await (0, db_1.knex)('t_work')
        .select('root_folder', 'dir')
        .where('id', '=', ctx.workId)
        .first();
    const loc = (0, registry_1.resolveWork)(work);
    if (!loc) {
        throw new TaskRouteError(500, '找不到文件夹: "' + (work ? work.root_folder : '') + '"，请尝试重启服务器或重新扫描.');
    }
    const rootRelPath = (0, registry_1.toRootFolderRelPath)(loc, ctx.trackRow.rel_path);
    const localPath = loc.provider.getLocalPath(rootRelPath);
    return localPath || await loc.provider.resolveSource(rootRelPath);
}
const EMPTY_LOUDNORM = {
    input_i: '', input_tp: '', input_lra: '', input_thresh: '',
    output_i: '', output_tp: '', output_lra: '', output_thresh: '',
    normalization_type: '', target_offset: '',
};
function loudnormPayload(lufs) {
    return {
        loudnorm: { ...EMPTY_LOUDNORM, input_i: Number(lufs).toFixed(2) },
        peakLevels: [],
    };
}
function normalizeWaveformResolution(query) {
    let resolution = Number(query.resolution !== undefined ? query.resolution : query.bucketDurationSec);
    if (!Number.isFinite(resolution) || resolution <= 0)
        resolution = audioWaveform_1.DEFAULT_WAVEFORM_BUCKET_SEC;
    if (resolution < audioWaveform_1.DEFAULT_WAVEFORM_BUCKET_SEC)
        resolution = audioWaveform_1.DEFAULT_WAVEFORM_BUCKET_SEC;
    if (resolution > 60)
        resolution = 60;
    return resolution;
}
const transcodeDescriptor = {
    key: (ctx) => (0, audioProcessor_1.genTranscodeTaskIdentifier)(ctx.workId, ctx.seq, ctx.bitRate),
    registry: exports.transcodeRegistry,
    ready: async (ctx) => fs_1.default.existsSync(transcodeOutputPath(ctx)),
    start: async (ctx) => {
        const alreadyRunning = exports.transcodeRegistry.isActive((0, audioProcessor_1.genTranscodeTaskIdentifier)(ctx.workId, ctx.seq, ctx.bitRate));
        const handle = startTranscodeTask(ctx.workId, ctx.seq, ctx.bitRate);
        return { handle, alreadyRunning };
    },
    progress: (info, ctx) => ({
        state: info.state,
        percent: info.percent,
        bitRate: ctx.bitRate,
        error: info.error,
        updatedAt: info.updatedAt,
    }),
    idleEvent: async (ctx) => (fs_1.default.existsSync(transcodeOutputPath(ctx)) ? { state: 'done', percent: 100 } : { state: 'idle', percent: 0 }),
    sendResult: async (ctx, res) => { res.sendFile(transcodeOutputPath(ctx)); },
};
const loudnormDescriptor = {
    key: (ctx) => taskKey(ctx.workId, ctx.seq),
    registry: exports.loudnormRegistry,
    ready: async (ctx) => ctx.trackRow.lufs !== null && ctx.trackRow.lufs !== undefined,
    start: async (ctx) => {
        const key = taskKey(ctx.workId, ctx.seq);
        const existing = exports.loudnormRegistry.getActive(key);
        if (existing)
            return { handle: existing, alreadyRunning: true };
        const source = await resolveSourcePath(ctx);
        const durationSec = (ctx.trackRow.duration === null || ctx.trackRow.duration === undefined) ? undefined : Number(ctx.trackRow.duration);
        const handle = startLoudnormTask(ctx.workId, ctx.seq, source, durationSec);
        return { handle, alreadyRunning: false };
    },
    progress: (info) => info,
    idleEvent: async (ctx) => {
        const fresh = await (0, trackStore_1.getTrackRow)(ctx.workId, ctx.seq);
        return fresh && fresh.lufs !== null && fresh.lufs !== undefined ? { state: 'done', percent: 100 } : { state: 'idle', percent: 0 };
    },
    sendResult: async (ctx, res) => { res.send(loudnormPayload(ctx.trackRow.lufs)); },
};
const waveformDescriptor = {
    key: (ctx) => taskKey(ctx.workId, ctx.seq),
    registry: exports.waveformRegistry,
    ready: async (ctx) => hasCachedWaveform(ctx.trackRow),
    start: async (ctx) => {
        const key = taskKey(ctx.workId, ctx.seq);
        const existing = exports.waveformRegistry.getActive(key);
        if (existing)
            return { handle: existing, alreadyRunning: true };
        const source = await resolveSourcePath(ctx);
        const handle = startWaveformTask(ctx.workId, ctx.seq, source, WAVEFORM_FORMAT);
        return { handle, alreadyRunning: false };
    },
    progress: (info) => info,
    idleEvent: async (ctx) => {
        const cached = await readCachedWaveform(ctx.workId, ctx.seq, WAVEFORM_FORMAT);
        return cached ? { state: 'done', percent: 100 } : { state: 'idle', percent: 0 };
    },
    sendResult: async (ctx, res) => {
        const cached = await readCachedWaveform(ctx.workId, ctx.seq, WAVEFORM_FORMAT);
        if (!cached)
            throw new TaskRouteError(404, '波形结果不存在');
        const resolution = normalizeWaveformResolution(ctx.query);
        if (resolution > cached.waveform.bucketDurationSec) {
            sendWaveform(res, (0, waveformCodec_1.encodeAudioWaveform)((0, audioWaveform_1.mergeAudioWaveform)(cached.waveform, resolution)));
        }
        else {
            sendWaveform(res, cached.buffer);
        }
    },
};
const TASK_DESCRIPTORS = {
    transcode: transcodeDescriptor,
    loudnorm: loudnormDescriptor,
    waveform: waveformDescriptor,
};
async function buildTaskContext(req, res) {
    const taskName = req.params.task;
    if (!isMediaTaskName(taskName)) {
        res.status(404).send({ error: '未知任务类型: ' + taskName });
        return null;
    }
    const workId = parseInt(req.params.id);
    const seq = parseInt(req.params.seq);
    const bitRate = (0, utils_1.parseSafeInt)(req.query.bitRate, 128);
    const trackRow = await (0, trackStore_1.getTrackRow)(workId, seq);
    if (!trackRow) {
        res.status(404).send({ error: '找不到 track: ' + workId + '/' + seq });
        return null;
    }
    return { taskName, ctx: { workId, seq, bitRate, trackRow, query: req.query } };
}
function taskProgressView(descriptor, info, ctx) {
    return descriptor.progress(info, ctx);
}
function deriveTaskState(ready, active, task) {
    if (active)
        return active.info.state;
    if (ready)
        return 'done';
    if (task && task.info.state === 'failed')
        return 'failed';
    return 'absent';
}
function resultRetryPayload(taskName, ctx, active, view) {
    let notifyUrl = '/api/media/task/' + taskName + '/stream_notify/' + ctx.workId + '/' + ctx.seq;
    if (taskName === 'transcode')
        notifyUrl += '?bitRate=' + ctx.bitRate;
    return {
        status: 'not_ready',
        task: taskName,
        workId: ctx.workId,
        seq: ctx.seq,
        state: active.info.state,
        progress: view,
        notifyUrl,
    };
}
function streamTaskProgress(req, res, descriptor, ctx, task) {
    let closed = false;
    const heartbeat = setInterval(() => { if (!closed)
        res.write(': keep-alive\n\n'); }, 15000);
    function cleanup() {
        if (closed)
            return;
        closed = true;
        clearInterval(heartbeat);
        task.emitter.removeListener('progress', onProgress);
        req.removeListener('close', cleanup);
    }
    function onProgress(info) {
        if (closed)
            return;
        res.write('data: ' + JSON.stringify(taskProgressView(descriptor, info, ctx)) + '\n\n');
        if (info.state === 'done' || info.state === 'failed') {
            cleanup();
            res.end();
        }
    }
    req.on('close', cleanup);
    task.emitter.on('progress', onProgress);
    onProgress(task.info);
}
exports.RESULT_WAIT_DEFAULT_MS = 15 * 60 * 1000;
exports.RESULT_WAIT_MAX_MS = 60 * 60 * 1000;
function parseWaitFlag(value) {
    if (typeof value !== 'string')
        return false;
    return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}
function wantsResultWait(query) {
    return parseWaitFlag(query.wait) || parseWaitFlag(query.blocking);
}
function parseResultWaitMs(query) {
    const raw = query.waitMs !== undefined ? query.waitMs : query.timeoutMs;
    const parsed = (0, utils_1.parseSafeInt)(raw, exports.RESULT_WAIT_DEFAULT_MS);
    if (!Number.isFinite(parsed) || parsed <= 0)
        return exports.RESULT_WAIT_DEFAULT_MS;
    return Math.min(parsed, exports.RESULT_WAIT_MAX_MS);
}
async function waitForTaskResult(handle, timeoutMs, reloadReady) {
    let timedOut = false;
    let error;
    let timer;
    const taskPromise = handle.promise ?? Promise.resolve();
    const settled = taskPromise.then(() => { }, (err) => { error = err instanceof Error ? err.message : String(err); });
    const timeout = new Promise((resolve) => {
        timer = setTimeout(() => { timedOut = true; resolve(); }, timeoutMs);
    });
    await Promise.race([settled, timeout]);
    if (timer)
        clearTimeout(timer);
    const ready = await reloadReady();
    return { ready, timedOut, error };
}
function createMediaProcessRouter() {
    const router = express_1.default.Router();
    router.get('/task/:task/status/:id/:seq', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('seq').isInt(), async (req, res, next) => {
        if (!(0, validate_1.isValidRequest)(req, res))
            return;
        try {
            const built = await buildTaskContext(req, res);
            if (!built)
                return;
            const { taskName, ctx } = built;
            const descriptor = TASK_DESCRIPTORS[taskName];
            const ready = await descriptor.ready(ctx);
            const key = descriptor.key(ctx);
            const active = descriptor.registry.getActive(key);
            const task = descriptor.registry.get(key);
            res.send({
                task: taskName,
                workId: ctx.workId,
                seq: ctx.seq,
                ...(taskName === 'transcode' ? { bitRate: ctx.bitRate } : {}),
                ready,
                active: Boolean(active),
                state: deriveTaskState(ready, active, task),
                progress: active ? taskProgressView(descriptor, active.info, ctx) : null,
            });
        }
        catch (err) {
            next(err);
        }
    });
    router.post('/task/:task/start/:id/:seq', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('seq').isInt(), async (req, res, next) => {
        if (!(0, validate_1.isValidRequest)(req, res))
            return;
        try {
            const built = await buildTaskContext(req, res);
            if (!built)
                return;
            const { taskName, ctx } = built;
            const descriptor = TASK_DESCRIPTORS[taskName];
            const base = {
                task: taskName,
                workId: ctx.workId,
                seq: ctx.seq,
                ...(taskName === 'transcode' ? { bitRate: ctx.bitRate } : {}),
            };
            if (await descriptor.ready(ctx)) {
                res.send({ ...base, status: 'ready', alreadyRunning: false, ready: true, active: false, state: 'done', progress: null });
                return;
            }
            const { handle, alreadyRunning } = await descriptor.start(ctx);
            res.send({
                ...base,
                status: 'started',
                alreadyRunning,
                ready: false,
                active: true,
                state: handle.info.state,
                progress: taskProgressView(descriptor, handle.info, ctx),
            });
        }
        catch (err) {
            if (err instanceof TaskRouteError) {
                res.status(err.status).send({ error: err.message });
                return;
            }
            next(err);
        }
    });
    router.get('/task/:task/stream_notify/:id/:seq', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('seq').isInt(), async (req, res, next) => {
        if (!(0, validate_1.isValidRequest)(req, res))
            return;
        let built;
        try {
            built = await buildTaskContext(req, res);
        }
        catch (err) {
            next(err);
            return;
        }
        if (!built)
            return;
        const { taskName, ctx } = built;
        const descriptor = TASK_DESCRIPTORS[taskName];
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        const sendEvent = (data) => { res.write('data: ' + JSON.stringify(data) + '\n\n'); };
        const found = descriptor.registry.get(descriptor.key(ctx));
        if (!found) {
            sendEvent(await descriptor.idleEvent(ctx));
            res.end();
            return;
        }
        streamTaskProgress(req, res, descriptor, ctx, found);
    });
    router.get('/task/:task/result/:id/:seq', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('seq').isInt(), async (req, res, next) => {
        if (!(0, validate_1.isValidRequest)(req, res))
            return;
        try {
            const built = await buildTaskContext(req, res);
            if (!built)
                return;
            const { taskName, ctx } = built;
            const descriptor = TASK_DESCRIPTORS[taskName];
            const key = descriptor.key(ctx);
            const ready = await descriptor.ready(ctx);
            if (ready) {
                await descriptor.sendResult(ctx, res);
                return;
            }
            const active = descriptor.registry.getActive(key);
            if (active) {
                if (wantsResultWait(ctx.query)) {
                    const waitMs = parseResultWaitMs(ctx.query);
                    const outcome = await waitForTaskResult(active, waitMs, async () => {
                        const fresh = await (0, trackStore_1.getTrackRow)(ctx.workId, ctx.seq);
                        if (fresh)
                            ctx.trackRow = fresh;
                        return descriptor.ready(ctx);
                    });
                    if (outcome.ready) {
                        await descriptor.sendResult(ctx, res);
                        return;
                    }
                    if (outcome.timedOut) {
                        res.setHeader('Retry-After', '1');
                        res.status(503).send({
                            ...resultRetryPayload(taskName, ctx, active, taskProgressView(descriptor, active.info, ctx)),
                            error: '等待结果超时',
                        });
                        return;
                    }
                    const message = outcome.error || active.info.error || '任务已结束但结果不可用';
                    res.status(500).send({ error: message, task: taskName, workId: ctx.workId, seq: ctx.seq, state: active.info.state });
                    return;
                }
                res.setHeader('Retry-After', '1');
                res.status(202).send(resultRetryPayload(taskName, ctx, active, taskProgressView(descriptor, active.info, ctx)));
                return;
            }
            const task = descriptor.registry.get(key);
            res.status(404).send({
                error: '结果未就绪',
                task: taskName,
                workId: ctx.workId,
                seq: ctx.seq,
                state: task ? task.info.state : 'absent',
            });
        }
        catch (err) {
            if (err instanceof TaskRouteError) {
                res.status(err.status).send({ error: err.message });
                return;
            }
            next(err);
        }
    });
    return router;
}
