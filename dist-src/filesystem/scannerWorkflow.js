"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.scrapeMetadataWithFallback = scrapeMetadataWithFallback;
exports.persistScrapedMetadata = persistScrapedMetadata;
exports.processFolderCore = processFolderCore;
exports.insertCustomMetadataCore = insertCustomMetadataCore;
exports.getCoverImageCore = getCoverImageCore;
exports.fetchCoverForWorkCore = fetchCoverForWorkCore;
exports.ensureCoverFolder = ensureCoverFolder;
exports.runScanPhases = runScanPhases;
exports.handleScanMessage = handleScanMessage;
exports.makeUpdateScrapeFn = makeUpdateScrapeFn;
exports.cleanupOneWork = cleanupOneWork;
exports.coverScanOneWork = coverScanOneWork;
exports.runUpdateMetadata = runUpdateMetadata;
exports.runFixVADatabase = runFixVADatabase;
const idConverter_1 = require("./idConverter");
const scannerLogic_1 = require("./scannerLogic");
async function scrapeMetadataWithFallback(id, deps) {
    const rjcode = (0, idConverter_1.idNumberToCode)(id);
    try {
        deps.hooks?.consoleLog?.(`[${rjcode}] 从 DLsite 数据源抓取元数据...`);
        const data = await deps.scrapeDlsite(id);
        deps.hooks?.consoleLog?.(`[${rjcode}] 从 DLsite 数据源抓取元数据成功`);
        return data;
    }
    catch (error) {
        deps.hooks?.taskWarn?.(rjcode, `DLSite 获取元数据失败: ${error.message}`);
    }
    try {
        deps.hooks?.consoleLog?.(`[${rjcode}] 从 ASMR ONE 数据源抓取元数据...`);
        const data = await deps.scrapeAsmr(id);
        deps.hooks?.consoleLog?.(`[${rjcode}] 从 ASMR ONE 数据源抓取元数据成功`);
        return data;
    }
    catch (error) {
        deps.hooks?.taskWarn?.(rjcode, `ASMR ONE获取元数据失败: ${error.message}`);
    }
    deps.hooks?.taskWarn?.(rjcode, `所有尝试获取元数据的方法均失败，无法添加该作品`);
    return null;
}
async function persistScrapedMetadata(metadata, id, rootFolderName, dir, hasLyric, deps) {
    const rjcode = (0, idConverter_1.idNumberToCode)(id);
    if (metadata === null) {
        deps.hooks?.taskError?.(rjcode, `元数据获取失败`);
        return 'failed';
    }
    deps.hooks?.taskInfo?.(rjcode, '元数据抓取成功，准备添加到数据库...');
    metadata.rootFolderName = rootFolderName;
    metadata.dir = dir;
    metadata.lyric_status = hasLyric ? 'local' : '';
    try {
        await deps.insertWorkMetadata(metadata);
    }
    catch (error) {
        deps.hooks?.taskError?.(rjcode, `元数据添加失败: ${error.message}`);
        return 'failed';
    }
    deps.hooks?.taskInfo?.(rjcode, '元数据成功添加到数据库.');
    return 'added';
}
async function processFolderCore(folder, loc, deps) {
    const count = await deps.countWork((0, idConverter_1.codeToIdNumber)(folder.code));
    const rjcode = folder.code;
    const coverTypes = scannerLogic_1.COVER_TYPES;
    let coverResult;
    if (deps.isCustomCode(rjcode)) {
        if (count) {
            coverResult = 'skipped';
        }
        else {
            const hasLyric = await deps.hasLyric(loc);
            deps.hooks?.taskInfo?.(rjcode, `作品中是否有字幕：${hasLyric}`);
            const insertedMetaOrNull = await deps.insertCustomMetadata(folder.code, loc, hasLyric);
            if (!insertedMetaOrNull) {
                return 'failed';
            }
            folder.code = insertedMetaOrNull.code;
            deps.requestWorkScan(insertedMetaOrNull.id, 'import');
            coverResult = 'skipped';
        }
    }
    else if (count) {
        coverResult = 'skipped';
    }
    else {
        deps.hooks?.taskAdd?.(rjcode);
        deps.hooks?.taskInfo?.(rjcode, `发现新文件夹: [${loc.rootFolderName}] ${loc.workRelPath}`);
        const hasLyric = await deps.hasLyric(loc);
        deps.hooks?.taskInfo?.(rjcode, `作品中是否有字幕：${hasLyric}`);
        const work_id = (0, idConverter_1.codeToIdNumber)(folder.code);
        const result = await deps.getMetadata(work_id, folder.rootFolderName, folder.relativePath, hasLyric);
        if (result === 'failed') {
            return 'failed';
        }
        deps.requestWorkScan(work_id, 'import');
        coverResult = await deps.getCoverImageForTranslated(folder.code, coverTypes, true);
    }
    return (0, scannerLogic_1.resolveProcessFolderResult)(coverResult, !!count);
}
async function insertCustomMetadataCore(code, loc, hasLyric, deps) {
    const initMeta = (0, scannerLogic_1.buildCustomInitMeta)({
        workRelPath: loc.workRelPath,
        rootFolderName: loc.rootFolderName,
        hasLyric,
        id: (0, idConverter_1.codeToIdNumber)(code),
        defaultVA: deps.defaultVA,
    });
    await deps.fillNewCustomMetaInfo(initMeta);
    initMeta.original_work_id = initMeta.id;
    deps.hooks?.consoleLog?.(`insert custom metadata: ${JSON.stringify(initMeta)}`);
    const rjcode = (0, idConverter_1.idNumberToCode)(initMeta.id);
    initMeta.code = rjcode;
    deps.hooks?.taskAdd?.(rjcode);
    deps.hooks?.taskInfo?.(rjcode, `新增自定义作品，配置code为：${rjcode}`);
    const { basename, newBasename, newWorkRelPath } = (0, scannerLogic_1.computeRenamedCustomPath)(loc.workRelPath, rjcode);
    if (newWorkRelPath !== loc.workRelPath) {
        try {
            await loc.provider.rename(loc.workRelPath, newWorkRelPath);
        }
        catch (err) {
            deps.hooks?.taskError?.(rjcode, `重命名作品文件夹失败，放弃该作品入库：${err.message}`);
            return null;
        }
        deps.hooks?.taskInfo?.(rjcode, `修改原文件夹名称，从'${basename}'变成'${newBasename}'`);
    }
    else {
        deps.hooks?.taskInfo?.(rjcode, `文件夹名已是 ${newBasename}，无需修改`);
    }
    initMeta.dir = newWorkRelPath;
    try {
        await deps.insertWorkMetadata(initMeta);
    }
    catch (error) {
        deps.hooks?.taskError?.(rjcode, `元数据添加失败: ${error.message}`);
        return null;
    }
    return initMeta;
}
async function getCoverImageCore(coverForCode, types, deps, skipFailed = false) {
    deps.hooks?.taskInfo?.(coverForCode, '从 DLsite 下载封面...');
    const id = (0, idConverter_1.codeToIdNumber)(coverForCode);
    const coverUrls = await deps.getDlsiteCoverUrls(id);
    const download = async (type, url) => {
        try {
            const imageRes = await deps.fetchImage(url);
            deps.hooks?.taskInfo?.(coverForCode, `封面 ${coverForCode}_img_${type}.jpg network response got`);
            await deps.saveImage(imageRes.data, coverForCode, type);
            deps.hooks?.taskInfo?.(coverForCode, `封面 ${coverForCode}_img_${type}.jpg 下载成功.`);
            return true;
        }
        catch (err) {
            const msg = type === 'main' ? '主图失败' : '非主图或缩略图下载失败请忽略';
            deps.hooks?.taskWarn?.(coverForCode, `在下载封面 ${coverForCode}_img_${type}.jpg 过程中出错: ${err.message}, url = ${url}, msg = ${msg}`);
            deps.hooks?.mainWarn?.(`[${coverForCode}] 在下载封面 ${coverForCode}_img_${type}.jpg 过程中出错: ${err.message}, url = ${url}, msg = ${msg}`);
            return false;
        }
    };
    const failedTypes = [];
    const results = await Promise.all(types.map(async (type) => {
        const url = coverUrls?.[type];
        if (!url) {
            deps.hooks?.taskWarn?.(coverForCode, `封面 ${type} 无 URL，跳过`);
            failedTypes.push(type);
            return null;
        }
        deps.hooks?.taskInfo?.(coverForCode, `从 DLsite 下载封面 ${type}, url: ${url}`);
        const ok = await download(type, url);
        if (!ok)
            failedTypes.push(type);
        return ok ? type : null;
    }));
    if (failedTypes.length) {
        deps.hooks?.taskInfo?.(coverForCode, `封面类型 [${failedTypes.join(', ')}] 缺失，尝试从 ASMR ONE 获取...`);
        const asmrOneCoverUrls = await deps.getAsmrCoverUrls(id);
        if (asmrOneCoverUrls) {
            const retried = await Promise.all(failedTypes.map(async (type) => {
                const url = asmrOneCoverUrls[type];
                if (!url) {
                    deps.hooks?.taskWarn?.(coverForCode, `ASMR ONE 没有封面 ${type} 的 URL，跳过`);
                    return null;
                }
                deps.hooks?.taskInfo?.(coverForCode, `从 ASMR ONE 下载封面 ${type}, url: ${url}`);
                return (await download(type, url)) ? type : null;
            }));
            results.push(...retried);
        }
        else {
            deps.hooks?.taskWarn?.(coverForCode, 'ASMR ONE 获取封面 URL 失败（作品未收录、请求出错或无封面数据），无法补齐');
            deps.hooks?.mainWarn?.(`[${coverForCode}] ASMR ONE 获取封面 URL 失败，详见服务器 main log`);
        }
    }
    const success = results.filter(Boolean);
    const result = (0, scannerLogic_1.resolveCoverResult)(types, success);
    if (result === 'failed' && skipFailed) {
        deps.hooks?.mainWarn?.(`${coverForCode} 作品本身在DlSite上缺失部分图片，忽略这些问题`);
        return 'skipped';
    }
    return result;
}
async function fetchCoverForWorkCore(id, deps) {
    const rjcode = (0, idConverter_1.idNumberToCode)(id);
    const work = await deps.getWork(id);
    if (!work)
        return 'failed';
    const lostCoverTypes = (0, scannerLogic_1.getLostCoverTypes)(rjcode, deps.coverFolderDir, deps.exists);
    const decision = (0, scannerLogic_1.resolveCoverScanDecision)(Number(work.is_custom_meta) >= 1, lostCoverTypes);
    if (decision === 'skip-custom') {
        deps.hooks?.taskWarn?.(rjcode, '自定义作品没有 DLsite/ASMR ONE 封面，跳过');
        return 'skipped';
    }
    if (decision === 'skip-complete') {
        deps.hooks?.taskInfo?.(rjcode, '封面图片完整，无需下载');
        return 'skipped';
    }
    deps.hooks?.taskAdd?.(rjcode);
    deps.hooks?.taskInfo?.(rjcode, `封面图片缺失 [${lostCoverTypes.join(', ')}]，尝试下载补齐...`);
    const result = await deps.getCoverImage(rjcode, lostCoverTypes);
    deps.hooks?.taskRemove?.(rjcode, result);
    return result;
}
function ensureCoverFolder(deps) {
    if (deps.exists(deps.coverFolderDir))
        return true;
    try {
        deps.mkdir(deps.coverFolderDir);
        return true;
    }
    catch (err) {
        deps.hooks?.mainError?.(`在创建存放音声封面图片的文件夹时出错: ${err.message}`);
        return false;
    }
}
async function runScanPhases(deps) {
    if (!deps.ensureCoverFolder()) {
        deps.exit(1);
        return;
    }
    const fixVADatabaseSuccess = await deps.fixVADatabase();
    deps.onInfo(`本次扫描范围：${deps.describeScope()}`);
    const folderList = await deps.listFolders();
    const folderResult = await deps.processFolders(folderList);
    const message = (0, scannerLogic_1.formatScanSummary)(folderResult);
    deps.onInfo('作品文件信息（含音频时长）由后台扫描队列继续处理，不影响本次扫描结果');
    deps.finish(message);
    await deps.waitIpcFlush();
    await deps.waitQueueIdle();
    deps.destroyDb();
    if (!fixVADatabaseSuccess) {
        deps.exit(1);
        return;
    }
    deps.exit(0);
}
function handleScanMessage(m, deps) {
    if (m.emit === 'SCAN_INIT_STATE') {
        deps.send?.({ event: 'SCAN_INIT_STATE', payload: deps.getState() });
    }
    else if (m.exit) {
        deps.hooks?.mainError?.(' ! 终止扫描进程.');
        deps.exit(1);
    }
}
function makeUpdateScrapeFn(deps) {
    return (workId, mode) => {
        if (mode === 'full')
            return deps.scrapeFull(workId);
        try {
            return deps.scrapeDynamic(workId);
        }
        catch (error) {
            deps.hooks?.taskWarn?.((0, idConverter_1.idNumberToCode)(workId), `获取动态元数据失败: ${error.message}`);
            return Promise.resolve(undefined);
        }
    };
}
async function cleanupOneWork(work, counts, deps) {
    const rjcode = (0, idConverter_1.idNumberToCode)(work.id);
    let loc;
    try {
        loc = deps.resolveWork(work);
    }
    catch {
        loc = null;
    }
    if (loc) {
        let exists;
        try {
            exists = await deps.providerExists(loc);
        }
        catch (err) {
            counts.failed++;
            deps.hooks?.mainError?.(`[${rjcode}] 检查作品文件夹时出错，已跳过（不视为已删除）：${err.message}`);
            return;
        }
        if (exists) {
            counts.kept++;
            return;
        }
    }
    try {
        await deps.removeWork(work.id);
        counts.removed++;
        deps.hooks?.mainLog?.(`[${rjcode}] 作品文件夹已不存在，已移除其数据`);
    }
    catch (err) {
        counts.failed++;
        deps.hooks?.mainError?.(`[${rjcode}] 在清理数据过程中出错: ${err.message}`);
        return;
    }
    try {
        deps.deleteCover(rjcode);
    }
    catch (err) {
        if (err && err.code !== 'ENOENT') {
            deps.hooks?.mainError?.(`[${rjcode}] 在删除封面过程中出错: ${err.message}`);
        }
    }
}
async function coverScanOneWork(work, counts, deps) {
    const rjcode = (0, idConverter_1.idNumberToCode)(work.id);
    const lostCoverTypes = (0, scannerLogic_1.getLostCoverTypes)(rjcode, deps.coverFolderDir, deps.exists);
    const decision = (0, scannerLogic_1.resolveCoverScanDecision)(Number(work.is_custom_meta) >= 1, lostCoverTypes);
    if (decision === 'skip-custom') {
        deps.hooks?.mainLog?.(`[${rjcode}] 自定义作品，跳过封面扫描`);
        counts.skipped++;
        return;
    }
    if (decision === 'skip-complete') {
        counts.skipped++;
        return;
    }
    deps.hooks?.taskAdd?.(rjcode);
    deps.hooks?.taskInfo?.(rjcode, `封面图片缺失 [${lostCoverTypes.join(', ')}]，尝试下载补齐...`);
    const result = await deps.downloadCover(rjcode, lostCoverTypes);
    counts[result] += 1;
    deps.hooks?.taskRemove?.(rjcode, result);
    deps.hooks?.resultAdd?.(rjcode, result, counts[result]);
}
async function runUpdateMetadata(id, options, deps) {
    const mode = (0, scannerLogic_1.resolveUpdateScrapeMode)(options);
    const rjcode = (0, idConverter_1.idNumberToCode)(id);
    deps.hooks?.taskAdd?.(rjcode);
    try {
        const work = await deps.getWork(id);
        if (work && Number(work.is_custom_meta) >= 1) {
            deps.hooks?.taskLog?.(rjcode, `存在自定义元数据，为避免覆盖掉自定义内容，跳过当前作品的更新流程`);
            return 'failed';
        }
        const metadata = await deps.scrape(id, mode);
        if (!metadata) {
            deps.hooks?.taskWarn?.(rjcode, `获取元数据失败，跳过更新`);
            return 'failed';
        }
        deps.hooks?.taskLog?.(rjcode, `元数据抓取成功，准备更新元数据...`);
        metadata.id = id;
        await deps.updateWorkMetadata(metadata, options);
        deps.hooks?.taskLog?.(rjcode, `元数据更新成功`);
        return 'updated';
    }
    catch (err) {
        deps.hooks?.taskError?.(rjcode, `在抓取元数据过程中出错: ${err}`);
        deps.hooks?.consoleError?.(String(err && err.stack ? err.stack : err));
        return 'failed';
    }
}
async function runFixVADatabase(deps) {
    if (!(0, scannerLogic_1.shouldRunFixVA)(deps.lockPresent, deps.fixVA))
        return true;
    deps.hooks?.mainLog?.('开始进行声优元数据修复，需要联网');
    try {
        await deps.fixVoiceActorBug();
        deps.removeLockFile();
        deps.hooks?.mainLog?.('完成元数据修复');
        return true;
    }
    catch (err) {
        deps.hooks?.mainError?.(String(err));
        return false;
    }
}
