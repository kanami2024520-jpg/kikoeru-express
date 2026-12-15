"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.onScanMessage = onScanMessage;
exports.performCleanup = performCleanup;
exports.fixVADatabase = fixVADatabase;
exports.tryScanRootFolders = tryScanRootFolders;
exports.tryProcessFolderListParallel = tryProcessFolderListParallel;
exports.refreshWorks = refreshWorks;
exports.fetchCoverForWork = fetchCoverForWork;
exports.performCoverScan = performCoverScan;
exports.performScan = performScan;
exports.performUpdate = performUpdate;
exports.processFolder = processFolder;
const fs_1 = require("fs");
const LimitPromise = require("limit-promise");
const axios_1 = require("../scraper/axios");
const dlsite_new_1 = require("../scraper/dlsite-new");
const asmrOne_1 = require("../scraper/asmrOne");
const db_1 = require("../database/db");
const utils_1 = require("./utils");
const workScanQueue_1 = require("./workScanQueue");
const scanScope_1 = require("./scanScope");
const registry_1 = require("./backend/registry");
const utils_2 = require("../scraper/utils");
const config_1 = require("../config");
const upgrade_1 = require("../upgrade");
const idConverter_1 = require("./idConverter");
const scannerLogic_1 = require("./scannerLogic");
const scannerWorkflow_1 = require("./scannerWorkflow");
const scannerLogger_1 = require("./scannerLogger");
const { LOG, state: scanState } = (0, scannerLogger_1.createScannerLogger)(process.send ? (message) => { process.send?.(message); } : undefined);
function scannerHooks() {
    return {
        consoleLog: (message) => console.log(message),
        consoleError: (message) => console.error(message),
        mainLog: (message) => LOG.main.log(message),
        mainWarn: (message) => LOG.main.warn(message),
        mainError: (message) => LOG.main.error(message),
        taskAdd: (rjcode) => LOG.task.add(rjcode),
        taskLog: (rjcode, message) => LOG.task.log(rjcode, message),
        taskInfo: (rjcode, message) => LOG.task.info(rjcode, message),
        taskWarn: (rjcode, message) => LOG.task.warn(rjcode, message),
        taskError: (rjcode, message) => LOG.task.error(rjcode, message),
        taskRemove: (rjcode, result) => LOG.task.remove(rjcode, result),
        resultAdd: (rjcode, result, count) => LOG.result.add(rjcode, result, count),
    };
}
function onScanMessage(m) {
    (0, scannerWorkflow_1.handleScanMessage)(m, {
        send: process.send ? (message) => { process.send?.(message); } : undefined,
        exit: (code) => process.exit(code),
        getState: () => scanState,
        hooks: scannerHooks(),
    });
}
process.on('message', onScanMessage);
async function waitIpcFlush() {
    if (!process.send)
        return;
    await new Promise((resolve) => {
        process.send({ event: 'SCAN_FLUSH_ACK' }, undefined, undefined, (_err) => resolve());
    });
}
async function retryScrapeWorkMetadata(id) {
    return (0, scannerWorkflow_1.scrapeMetadataWithFallback)(id, {
        scrapeDlsite: (workId) => (0, dlsite_new_1.newScrapeWorkMetadataFromDLsite)(workId),
        scrapeAsmr: (workId) => (0, asmrOne_1.scrapeWorkMetadataFromAsmrOne)(workId),
        hooks: scannerHooks(),
    });
}
async function getMetadata(id, rootFolderName, dir, hasLyric) {
    const rjcode = (0, idConverter_1.idNumberToCode)(id);
    LOG.task.info(rjcode, '从 DLSite 抓取元数据...');
    const metadata = await retryScrapeWorkMetadata(id);
    return (0, scannerWorkflow_1.persistScrapedMetadata)(metadata, id, rootFolderName, dir, hasLyric, {
        insertWorkMetadata: async (m) => { await (0, db_1.insertWorkMetadata)(m); },
        hooks: scannerHooks(),
    });
}
;
async function insertCustomMetadata(code, loc, hasLyric) {
    return (0, scannerWorkflow_1.insertCustomMetadataCore)(code, loc, hasLyric, {
        fillNewCustomMetaInfo: async (meta) => { await (0, db_1.fillNewCustomMetaInfo)(meta); },
        insertWorkMetadata: async (meta) => {
            await (0, db_1.insertWorkMetadata)(meta);
        },
        defaultVA: dlsite_new_1.defaultNVA,
        hooks: scannerHooks(),
    });
}
function coverImageDeps() {
    return {
        getDlsiteCoverUrls: dlsite_new_1.getCoverUrlsFromDLsite,
        getAsmrCoverUrls: asmrOne_1.getCoverUrlsFromAsmrOne,
        fetchImage: (url) => (0, axios_1.retryGet)(url, { retry: {}, responseType: 'arraybuffer' }),
        saveImage: utils_1.saveCoverImageToDisk,
        hooks: scannerHooks(),
    };
}
async function getCoverImageForTranslated(code, types, skipFailed = false) {
    return (0, scannerWorkflow_1.getCoverImageCore)(code, types, coverImageDeps(), skipFailed);
}
async function getCoverImage(coverForCode, types) {
    return (0, scannerWorkflow_1.getCoverImageCore)(coverForCode, types, coverImageDeps());
}
async function processFolder(folder) {
    const loc = (0, utils_1.scanFolderToLocation)(folder);
    return (0, scannerWorkflow_1.processFolderCore)(folder, loc, {
        countWork: async (id) => {
            const res = await (0, db_1.knex)('t_work')
                .select('id')
                .where('id', '=', id)
                .count()
                .first();
            return res['count(*)'];
        },
        isCustomCode: idConverter_1.isCustomCode,
        hasLyric: utils_1.isContainLyric,
        insertCustomMetadata: async (folderCode, location, hasLyric) => {
            const meta = await insertCustomMetadata(folderCode, location, hasLyric);
            return meta ? { id: meta.id, code: meta.code } : null;
        },
        getMetadata,
        requestWorkScan: (id) => (0, workScanQueue_1.requestWorkScan)(id, 'import'),
        getCoverImageForTranslated,
        hooks: scannerHooks(),
    });
}
const MAX = config_1.config.maxParallelism;
const limitP = new LimitPromise(MAX);
async function processFolderLimited(folder) {
    return await limitP.call(processFolder, folder);
}
;
async function performCleanup(workId) {
    await (0, registry_1.initProviders)();
    const trxProvider = db_1.knex.transactionProvider();
    const trx = await trxProvider();
    const scope = (0, scannerLogic_1.resolveCleanupScope)({
        configuredRootFolders: (config_1.config.rootFolders || []).map((rf) => rf.name),
        selectedRootFolders: (0, scanScope_1.scanRootFoldersFromEnv)(),
        allRootFolders: (0, scanScope_1.allRootFoldersFromEnv)(),
        includeOrphanWorks: (0, scanScope_1.includeOrphanWorksFromEnv)(),
    });
    const { scopedRootFolders, includeOrphanWorks } = scope;
    const baseQuery = (0, scannerLogic_1.buildCleanupQuery)(trx, scope);
    const works = workId ? await trx('t_work').select('id', 'root_folder', 'dir').where('id', '=', workId) : await baseQuery;
    if (!workId) {
        const scopeText = scopedRootFolders.length ? (0, scanScope_1.describeScanScope)(scopedRootFolders) : '无';
        LOG.main.info(`本次清理范围：已存在媒体库（${scopeText}）${includeOrphanWorks ? ' + 所属媒体库已不存在的作品' : ''}`);
    }
    LOG.main.info(workId
        ? `开始清理失效作品 (作品 ${(0, idConverter_1.idNumberToCode)(workId)})`
        : '开始清理失效作品');
    LOG.main.info(`共 ${works.length} 个作品，开始检查其文件夹是否仍然存在...`);
    const counts = {
        removed: 0,
        kept: 0,
        failed: 0,
    };
    await Promise.all(works.map((work) => (0, scannerWorkflow_1.cleanupOneWork)(work, counts, {
        resolveWork: registry_1.resolveWork,
        providerExists: (loc) => loc.provider.exists(loc.workRelPath),
        removeWork: async (id) => { await (0, db_1.removeWork)(id, trxProvider); },
        deleteCover: utils_1.deleteCoverImageFromDisk,
        hooks: scannerHooks(),
    })));
    await trx.commit();
    const message = (0, scannerLogic_1.formatCleanupSummary)(counts);
    LOG.finish(message);
    await waitIpcFlush();
    db_1.knex.destroy();
    process.exit(0);
}
async function fixVADatabase() {
    return (0, scannerWorkflow_1.runFixVADatabase)({
        lockPresent: upgrade_1.updateLock.isLockFilePresent,
        fixVA: upgrade_1.updateLock.lockFileConfig.fixVA,
        fixVoiceActorBug,
        removeLockFile: () => upgrade_1.updateLock.removeLockFile(),
        hooks: scannerHooks(),
    });
}
async function tryScanRootFolders(selectedRootFolders = (0, scanScope_1.scanRootFoldersFromEnv)(), readyProviders = (0, registry_1.listProviders)()) {
    let folderList = [];
    try {
        for (const name of (0, scannerLogic_1.findUnavailableSelectedProviders)(selectedRootFolders, readyProviders)) {
            LOG.main.warn(`媒体库 "${name}" 当前不可用（未就绪），本次扫描跳过`);
        }
        for (const provider of (0, scanScope_1.filterByScanScope)(readyProviders, selectedRootFolders)) {
            for await (const folder of (0, utils_1.getFolderList)(provider, '', 0)) {
                folderList.push(folder);
            }
        }
        LOG.main.info(`扫描范围：${(0, scanScope_1.describeScanScope)(selectedRootFolders)}，共找到 ${folderList.length} 个音声文件夹.`);
    }
    catch (err) {
        LOG.main.error(`在扫描根文件夹的过程中出错: ${err.message}`);
        process.exit(1);
    }
    return folderList;
}
async function tryProcessFolderListParallel(folderList, processFolderFn = processFolderLimited) {
    const counts = {
        added: 0,
        failed: 0,
        skipped: 0,
        updated: 0
    };
    const { customCodeFolder, dlsiteCodeFolder } = (0, scannerLogic_1.partitionScanFolders)(folderList, idConverter_1.isCustomCode);
    try {
        const { uniqueList: uniqueFolderList, duplicateSet } = (0, scannerLogic_1.uniqueFolderListSeparate)(dlsiteCodeFolder);
        const duplicateNum = dlsiteCodeFolder.length - uniqueFolderList.length;
        if (duplicateNum) {
            LOG.main.info(`发现 ${duplicateNum} 个重复的音声文件夹.`);
            for (const key in duplicateSet) {
                const addedFolder = uniqueFolderList.find(folder => folder.code === key);
                duplicateSet[key].push(addedFolder);
                LOG.main.info(`[${key}] 存在多个文件夹:`);
                duplicateSet[key].forEach((folder) => {
                    LOG.main.info(`--> [${folder.rootFolderName}] ${folder.relativePath}`);
                });
            }
        }
        counts.skipped += duplicateNum;
        const readyToBeProcessedFolderList = uniqueFolderList.concat(customCodeFolder);
        await Promise.all(readyToBeProcessedFolderList.map(async (folder) => {
            const result = await processFolderFn(folder);
            counts[result] += 1;
            switch (result) {
                case 'added':
                    LOG.task.info(folder.code, `添加成功! Added: ${counts.added}`);
                    break;
                case 'failed':
                    LOG.task.error(folder.code, `添加失败! Failed: ${counts.failed}`);
                    break;
                default: break;
            }
            LOG.task.remove(folder.code, result);
            if (result !== 'skipped')
                LOG.result.add(folder.code, result, counts[result]);
        }));
    }
    catch (err) {
        LOG.main.error(`在并行处理音声文件夹过程中出错: ${err.message}`);
        console.error(err.stack);
        process.exit(1);
    }
    return counts;
}
async function performScan() {
    await (0, registry_1.initProviders)();
    return (0, scannerWorkflow_1.runScanPhases)({
        ensureCoverFolder: () => (0, scannerWorkflow_1.ensureCoverFolder)({
            coverFolderDir: config_1.config.coverFolderDir,
            exists: fs_1.existsSync,
            mkdir: (dirPath) => (0, fs_1.mkdirSync)(dirPath, { recursive: true }),
            hooks: scannerHooks(),
        }),
        fixVADatabase,
        describeScope: () => (0, scanScope_1.describeScanScope)((0, scanScope_1.scanRootFoldersFromEnv)()),
        listFolders: tryScanRootFolders,
        processFolders: tryProcessFolderListParallel,
        onInfo: (message) => LOG.main.info(message),
        finish: (message) => LOG.finish(message),
        waitIpcFlush,
        waitQueueIdle: workScanQueue_1.waitForWorkScanQueueIdle,
        destroyDb: () => db_1.knex.destroy(),
        exit: (code) => process.exit(code),
    });
}
;
async function updateMetadata(id, options = {}) {
    const scrape = (0, scannerWorkflow_1.makeUpdateScrapeFn)({
        scrapeDynamic: (workId) => (0, dlsite_new_1.newDLSiteDynamicExtended)(workId),
        scrapeFull: (workId) => retryScrapeWorkMetadata(workId),
        hooks: scannerHooks(),
    });
    return (0, scannerWorkflow_1.runUpdateMetadata)(id, options, {
        getWork: (workId) => (0, db_1.knex)('t_work').select(["id", "is_custom_meta"]).where('id', '=', workId).first(),
        scrape,
        updateWorkMetadata: (metadata, opts) => (0, db_1.updateWorkMetadata)(metadata, opts),
        hooks: scannerHooks(),
    });
}
;
async function updateMetadataLimited(id, options = {}) {
    return limitP.call(updateMetadata, id, options);
}
async function updateVoiceActorLimited(id) {
    return limitP.call(updateMetadata, id, { includeVA: true });
}
async function performUpdate(options) {
    const selectedRootFolders = (0, scanScope_1.scanRootFoldersFromEnv)();
    const baseQuery = (0, scanScope_1.applyRootFolderFilter)((0, db_1.knex)('t_work').select('id'), selectedRootFolders);
    const processor = (id) => updateMetadataLimited(id, options);
    LOG.main.info(`本次扫描范围：${(0, scanScope_1.describeScanScope)(selectedRootFolders)}`);
    const counts = await refreshWorks(baseQuery, 'id', processor);
    const message = (0, scannerLogic_1.formatUpdateSummary)(counts);
    LOG.finish(message);
    await waitIpcFlush();
    db_1.knex.destroy();
    if (counts.failed)
        process.exit(1);
}
;
async function fixVoiceActorBug() {
    const baseQuery = (0, db_1.knex)('r_va_work').select('va_id', 'work_id');
    const filter = (query) => query.where('va_id', (0, utils_2.nameToUUID)('かの仔')).orWhere('va_id', (0, utils_2.nameToUUID)('こっこ'));
    const processor = (id) => updateVoiceActorLimited(id);
    return await refreshWorks(filter(baseQuery), 'work_id', processor);
}
;
async function refreshWorks(query, idColumnName, processor) {
    const works = await query;
    LOG.main.info(`共 ${works.length} 个作品. 开始刷新`);
    const counts = {
        updated: 0,
        failed: 0,
    };
    await Promise.all(works.map(async (work) => {
        const workid = work[idColumnName];
        const rjcode = (0, idConverter_1.idNumberToCode)(workid);
        const result = (await processor(workid)) === 'failed'
            ? 'failed'
            : 'updated';
        counts[result]++;
        LOG.task.remove(rjcode, result);
        LOG.result.add(rjcode, result, counts[result]);
    }));
    LOG.main.log(`完成元数据更新 ${counts.updated} 个，失败 ${counts.failed} 个.`);
    return counts;
}
;
async function fetchCoverForWork(id) {
    return (0, scannerWorkflow_1.fetchCoverForWorkCore)(id, {
        getWork: (workId) => (0, db_1.knex)('t_work').select('is_custom_meta').where('id', '=', workId).first(),
        coverFolderDir: config_1.config.coverFolderDir,
        getCoverImage,
        hooks: scannerHooks(),
    });
}
async function performCoverScan(workId) {
    const selectedRootFolders = (0, scanScope_1.scanRootFoldersFromEnv)();
    const baseQuery = (0, scanScope_1.applyRootFolderFilter)((0, db_1.knex)('t_work').select('id', 'is_custom_meta'), selectedRootFolders);
    const works = workId ? await baseQuery.where('id', '=', workId) : await baseQuery;
    if (!workId)
        LOG.main.info(`本次扫描范围：${(0, scanScope_1.describeScanScope)(selectedRootFolders)}`);
    LOG.main.info(workId
        ? `开始扫描缺失封面 (作品 ${(0, idConverter_1.idNumberToCode)(workId)})`
        : '开始扫描缺失封面');
    LOG.main.info(`共 ${works.length} 个作品. 开始检查缺失封面`);
    const counts = {
        added: 0,
        skipped: 0,
        failed: 0,
    };
    const coverScanLimit = new LimitPromise(2);
    const processOneWork = (work) => (0, scannerWorkflow_1.coverScanOneWork)(work, counts, {
        coverFolderDir: config_1.config.coverFolderDir,
        downloadCover: (rjcode, types) => getCoverImage(rjcode, types),
        hooks: scannerHooks(),
    });
    await Promise.all(works.map((work) => coverScanLimit.call(processOneWork, work)));
    const message = (0, scannerLogic_1.formatCoverScanSummary)(counts);
    LOG.finish(message);
    await waitIpcFlush();
    db_1.knex.destroy();
    process.exit(0);
}
