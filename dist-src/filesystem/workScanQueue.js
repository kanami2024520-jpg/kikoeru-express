"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.WORK_SCAN_NEEDED_EVENT = exports.SCAN_CHILD_ENV = void 0;
exports.normalizeWorkScanReason = normalizeWorkScanReason;
exports.getWorkScanLogs = getWorkScanLogs;
exports.setWorkScanListener = setWorkScanListener;
exports.enqueueWorkScan = enqueueWorkScan;
exports.requestWorkScan = requestWorkScan;
exports.enqueueAllWorksForScan = enqueueAllWorksForScan;
exports.isWorkScanQueueBusy = isWorkScanQueueBusy;
exports.isBulkWorkScanRunning = isBulkWorkScanRunning;
exports.waitForWorkScanQueueIdle = waitForWorkScanQueueIdle;
exports.getWorkScanQueueStatus = getWorkScanQueueStatus;
exports.cancelBulkWorkScan = cancelBulkWorkScan;
const config_1 = require("../config");
const db_1 = require("../database/db");
const trackStore_1 = require("../database/trackStore");
const idConverter_1 = require("./idConverter");
const registry_1 = require("./backend/registry");
const utils_1 = require("./utils");
exports.SCAN_CHILD_ENV = 'KIKOERU_SCAN_CHILD';
exports.WORK_SCAN_NEEDED_EVENT = 'WORK_SCAN_NEEDED';
const IDLE_POLL_INTERVAL_MS = 200;
const MAX_RECENT_RECORDS = 10;
const MAX_LOGS = 300;
const WORK_SCAN_REASONS = ['import', 'library-scan', 'tracks-query', 'manual-rescan', 'gbk-fix', 'unknown'];
const pending = [];
const pendingSet = new Set();
let running = false;
let current = null;
let recent = [];
const totals = { processed: 0, succeeded: 0, failed: 0 };
let finishedWorks = 0;
let lastBulk = null;
let logs = [];
let listener = null;
let roundTotal = 0;
let roundDone = 0;
let roundFailed = 0;
let bulkSet = new Set();
let bulkTotal = 0;
let bulkDone = 0;
let bulkFailed = 0;
let bulkCancelled = false;
let bulkStartedAt = null;
function normalizeWorkIds(workIds) {
    const list = Array.isArray(workIds) ? workIds : [workIds];
    const ids = [];
    for (const raw of list) {
        const id = typeof raw === 'string' ? parseInt(raw, 10) : raw;
        if (typeof id === 'number' && Number.isFinite(id) && !ids.includes(id)) {
            ids.push(id);
        }
    }
    return ids;
}
function normalizeWorkScanReason(reason) {
    return WORK_SCAN_REASONS.includes(reason) ? reason : 'unknown';
}
function isScannerChildProcess() {
    return process.env[exports.SCAN_CHILD_ENV] === '1' && typeof process.send === 'function';
}
function log(level, message) {
    console[level === 'debug' ? 'log' : level](`[WorkScan] ${message}`);
    const entry = { level, message };
    logs.push(entry);
    if (logs.length > MAX_LOGS) {
        logs = logs.slice(-MAX_LOGS);
    }
    listener?.onLog?.({ ...entry });
}
function pushRecent(record) {
    recent.unshift(record);
    if (recent.length > MAX_RECENT_RECORDS) {
        recent = recent.slice(0, MAX_RECENT_RECORDS);
    }
}
function getWorkScanLogs() {
    return logs.map((item) => ({ ...item }));
}
function setWorkScanListener(newListener) {
    listener = newListener;
}
function enqueueWorkScan(workIds, options = {}) {
    const ids = normalizeWorkIds(workIds);
    if (!ids.length)
        return;
    const reason = options.reason || 'unknown';
    const idle = !running && pending.length === 0;
    if (idle) {
        roundTotal = 0;
        roundDone = 0;
        roundFailed = 0;
    }
    for (const id of ids) {
        if (pendingSet.has(id)) {
            if (options.priority) {
                const index = pending.findIndex((item) => item.id === id);
                if (index > 0) {
                    const [entry] = pending.splice(index, 1);
                    entry.reason = reason;
                    pending.unshift(entry);
                }
            }
            continue;
        }
        pendingSet.add(id);
        roundTotal++;
        const entry = { id, reason, queuedAt: Date.now() };
        if (options.priority)
            pending.unshift(entry);
        else
            pending.push(entry);
    }
    if (idle && pending.length > 0) {
        log('info', `扫描队列开始工作，本次共 ${pending.length} 个作品（一次只扫一个作品）`);
    }
    void runQueue();
}
function requestWorkScan(workIds, reason = 'unknown') {
    const ids = normalizeWorkIds(workIds);
    if (!ids.length)
        return;
    if (isScannerChildProcess()) {
        process.send?.({ event: exports.WORK_SCAN_NEEDED_EVENT, payload: { workIds: ids, reason } });
        return;
    }
    enqueueWorkScan(ids, { reason });
}
async function enqueueAllWorksForScan(rootFolders = []) {
    if (bulkSet.size > 0) {
        return { started: false, total: bulkTotal, message: '作品文件扫描已在运行中，请等待当前扫描结束.' };
    }
    const baseQuery = (0, db_1.knex)('t_work').select('id');
    const works = rootFolders.length ? await baseQuery.whereIn('root_folder', rootFolders) : await baseQuery;
    const ids = works.map((work) => work.id);
    const scopeText = rootFolders.length ? `媒体库 ${rootFolders.join('、')}` : '全部媒体库';
    if (!ids.length) {
        return { started: false, total: 0, message: `扫描范围（${scopeText}）内没有作品.` };
    }
    bulkSet = new Set(ids);
    bulkTotal = ids.length;
    bulkDone = 0;
    bulkFailed = 0;
    bulkCancelled = false;
    bulkStartedAt = Date.now();
    log('info', `开始扫描 ${ids.length} 个作品的文件变化（范围：${scopeText}；文件清单/mtime + 音频时长一起处理）`);
    enqueueWorkScan(ids, { reason: 'library-scan' });
    return { started: true, total: ids.length, message: `已开始扫描 ${ids.length} 个作品（后台逐个作品进行）` };
}
function isWorkScanQueueBusy() {
    return running || pending.length > 0;
}
function isBulkWorkScanRunning() {
    return bulkSet.size > 0;
}
async function waitForWorkScanQueueIdle() {
    while (isWorkScanQueueBusy()) {
        await (0, utils_1.asleep)(IDLE_POLL_INTERVAL_MS);
    }
}
function getWorkScanQueueStatus() {
    return {
        busy: isWorkScanQueueBusy(),
        queueLength: pending.length,
        finishedWorks,
        lastBulk: lastBulk ? { ...lastBulk } : null,
        current: current ? { ...current } : null,
        pending: pending.map((item) => ({
            id: item.id,
            code: (0, idConverter_1.idNumberToCode)(item.id),
            reason: item.reason,
            queuedAt: item.queuedAt,
        })),
        recent: recent.map((item) => ({ ...item })),
        totals: { ...totals },
        round: { total: roundTotal, done: roundDone, failed: roundFailed },
        bulk: {
            running: bulkSet.size > 0,
            total: bulkTotal,
            done: bulkDone,
            remaining: bulkSet.size,
            failed: bulkFailed,
            cancelled: bulkCancelled,
            startedAt: bulkStartedAt,
        },
        logs: getWorkScanLogs(),
        settings: { concurrency: Math.max(1, config_1.config.workScanConcurrency || 1) },
    };
}
async function runQueue() {
    if (running)
        return;
    running = true;
    try {
        while (pending.length > 0) {
            const entry = pending.shift();
            try {
                await scanOneWork(entry.id, entry.reason);
            }
            catch (err) {
                finishWorkBookkeeping(entry.id, entry.reason, { title: '', scanned: 0, succeeded: 0, failed: 0 }, `扫描出错：${err.message}`);
                log('error', `[${(0, idConverter_1.idNumberToCode)(entry.id)}] 扫描作品文件失败：${err.message}`);
                console.error(err.stack);
            }
            pendingSet.delete(entry.id);
        }
    }
    finally {
        current = null;
        running = false;
    }
}
async function scanOneWork(workId, reason) {
    const rjcode = (0, idConverter_1.idNumberToCode)(workId);
    const work = await (0, db_1.knex)('t_work')
        .select('id', 'title', 'root_folder', 'dir', 'memo', 'lyric_status')
        .where('id', '=', workId)
        .first();
    if (!work) {
        finishWorkBookkeeping(workId, reason, { title: '', scanned: 0, succeeded: 0, failed: 0 }, '作品已不存在，跳过');
        return;
    }
    let loc;
    try {
        loc = (0, registry_1.resolveWork)(work);
    }
    catch (err) {
        log('warn', `[${rjcode}] 找不到媒体库 "${work.root_folder}"，跳过扫描：${err.message}`);
        finishWorkBookkeeping(workId, reason, { title: work.title || '', scanned: 0, succeeded: 0, failed: 0 }, `找不到媒体库 "${work.root_folder}"，跳过`);
        return;
    }
    const startedAt = Date.now();
    current = {
        id: workId,
        code: rjcode,
        title: work.title || '',
        reason,
        startedAt,
        phase: 'listing',
        filesTotal: 0,
        filesDone: 0,
        succeeded: 0,
        failed: 0,
        currentFile: null,
    };
    const oldMemo = (0, utils_1.parseWorkMemo)(work.memo);
    const { memo } = await (0, utils_1.scrapeWorkMemoLight)(loc);
    if (await (0, db_1.updateWorkLocalLyricStatus)(memo.isContainLyric, work.lyric_status, workId)) {
        log('info', `[${rjcode}] 歌词状态发生改变：${memo.isContainLyric ? '有' : '无'}本地字幕`);
    }
    await (0, db_1.setWorkMemo)(workId, memo);
    await (0, utils_1.syncWorkTracks)(workId, loc);
    await (0, utils_1.migrateDurationsFromMemo)(workId, oldMemo);
    current.phase = 'probing';
    const rows = await (0, trackStore_1.getTrackRows)(workId);
    const { scanned, succeeded, failed } = await (0, utils_1.scanWorkDurations)(loc, rows, config_1.config.workScanConcurrency, (progress) => {
        if (!current || current.id !== workId)
            return;
        current.filesTotal = progress.total;
        current.filesDone = progress.done;
        current.succeeded = progress.succeeded;
        current.failed = progress.failed;
        current.currentFile = progress.currentFile;
    });
    current.phase = 'writing';
    const durationMs = Date.now() - startedAt;
    if (scanned > 0) {
        totals.processed++;
        totals.succeeded += succeeded;
        totals.failed += failed;
        log('info', `[${rjcode}] 扫描完成：探测 ${scanned} 个文件时长，成功 ${succeeded} 个，失败 ${failed} 个，耗时 ${durationMs}ms`);
    }
    else {
        log('debug', `[${rjcode}] 扫描完成：文件信息已更新，无需补扫时长，耗时 ${durationMs}ms`);
    }
    finishWorkBookkeeping(workId, reason, {
        title: work.title || '',
        scanned,
        succeeded,
        failed,
        durationMs,
    });
}
function finishWorkBookkeeping(workId, reason, result, note) {
    pushRecent({
        id: workId,
        code: (0, idConverter_1.idNumberToCode)(workId),
        title: result.title,
        reason,
        finishedAt: Date.now(),
        scanned: result.scanned,
        succeeded: result.succeeded,
        failed: result.failed,
        durationMs: result.durationMs || 0,
        note,
    });
    finishedWorks++;
    roundDone++;
    if (result.failed > 0 || note)
        roundFailed++;
    if (!bulkSet.delete(workId))
        return;
    bulkDone++;
    if (result.failed > 0 || note)
        bulkFailed++;
    if (bulkSet.size === 0) {
        finishBulkScan();
    }
    else if (bulkDone % 10 === 0) {
        log('info', `批量扫描进度：${bulkDone}/${bulkTotal}（失败 ${bulkFailed} 个）`);
    }
}
function finishBulkScan() {
    const cancelled = bulkCancelled;
    const message = `${cancelled ? '扫描已取消' : '扫描完成'}: 共处理 ${bulkDone}/${bulkTotal} 个作品，失败 ${bulkFailed} 个.`;
    if (bulkTotal > 0) {
        lastBulk = {
            total: bulkTotal,
            done: bulkDone,
            failed: bulkFailed,
            cancelled,
            finishedAt: Date.now(),
        };
    }
    bulkSet = new Set();
    bulkTotal = 0;
    bulkDone = 0;
    bulkFailed = 0;
    bulkCancelled = false;
    bulkStartedAt = null;
    console.log(`[WorkScan] ${message}`);
    listener?.onFinish?.(message);
}
function cancelBulkWorkScan() {
    if (bulkSet.size === 0) {
        return { cancelled: false, removed: 0, message: '当前没有正在进行的作品文件扫描.' };
    }
    let removed = 0;
    for (let i = pending.length - 1; i >= 0; i--) {
        const entry = pending[i];
        if (!bulkSet.has(entry.id))
            continue;
        pending.splice(i, 1);
        pendingSet.delete(entry.id);
        bulkSet.delete(entry.id);
        roundTotal = Math.max(0, roundTotal - 1);
        removed++;
    }
    bulkCancelled = true;
    if (bulkSet.size === 0) {
        finishBulkScan();
    }
    else {
        log('warn', `收到取消请求：已移除队列中剩余 ${removed} 个作品，当前作品扫描完成后停止.`);
    }
    return { cancelled: true, removed, message: `已请求取消，从队列移除 ${removed} 个待扫作品.` };
}
