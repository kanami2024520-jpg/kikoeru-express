"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.pendingFolderChanges = void 0;
exports.startWatcher = startWatcher;
exports.stopWatcher = stopWatcher;
exports.debounceDelayMs = debounceDelayMs;
exports.getDepth = getDepth;
exports.buildIgnorePatterns = buildIgnorePatterns;
exports.isDirectory = isDirectory;
exports.isWithinDepthLimit = isWithinDepthLimit;
exports.isValidFolderEvent = isValidFolderEvent;
exports.handleFolderAdd = handleFolderAdd;
exports.handleExistingWork = handleExistingWork;
exports.handleNewWork = handleNewWork;
exports.collectFolderChange = collectFolderChange;
exports.normalizeAndGetUniqueCodes = normalizeAndGetUniqueCodes;
exports.flushPendingChanges = flushPendingChanges;
exports.scheduleDebounceFlush = scheduleDebounceFlush;
exports.processWatcherEvents = processWatcherEvents;
exports.watchRootFolder = watchRootFolder;
const watcher_1 = require("@parcel/watcher");
const path_1 = require("path");
const fs_1 = require("fs");
const config_1 = require("../config");
const db_1 = require("../database/db");
const idConverter_1 = require("./idConverter");
const scannerModules_1 = require("./scannerModules");
const TaskQueue_1 = require("../utils/TaskQueue");
const utils_1 = require("./utils");
const registry_1 = require("./backend/registry");
const DEFAULT_DEBOUNCE_DELAY_MS = 10 * 1000;
function debounceDelayMs() {
    const ms = config_1.config.fileWatcherDebounceMs;
    return typeof ms === 'number' && ms >= 0 ? ms : DEFAULT_DEBOUNCE_DELAY_MS;
}
const pendingFolderChanges = new Map();
exports.pendingFolderChanges = pendingFolderChanges;
function getDepth(rootPath, targetPath) {
    const relative = (0, path_1.relative)(rootPath, targetPath);
    if (relative === targetPath)
        return 0;
    return relative.split(path_1.sep).length;
}
function buildIgnorePatterns(maxDepth) {
    return [
        '**/node_modules/**',
        '**/.git/**',
        '**/System Volume Information/**',
        './' + '*/'.repeat(maxDepth) + '**'
    ];
}
function isDirectory(filePath) {
    try {
        return (0, fs_1.statSync)(filePath).isDirectory();
    }
    catch {
        return false;
    }
}
function isWithinDepthLimit(rootPath, absolutePath, maxDepth) {
    const depth = getDepth(rootPath, absolutePath);
    return depth <= maxDepth;
}
function isValidFolderEvent(event) {
    return event.type === 'create' || event.type === 'update';
}
async function handleFolderAdd(rootFolderName, code, codeFolderPath, eventType) {
    console.log(`[FileWatcher][eventType:${eventType}] 处理作品文件夹: ${codeFolderPath}, Code: ${code}`);
    const workId = (0, idConverter_1.codeToIdNumber)(code);
    const existingWork = await (0, db_1.knex)('t_work')
        .where('id', '=', workId)
        .first();
    if (existingWork) {
        await handleExistingWork(rootFolderName, code, codeFolderPath, existingWork);
    }
    else {
        await handleNewWork(rootFolderName, code, codeFolderPath);
    }
}
async function handleExistingWork(rootFolderName, code, codeFolderPath, existingWork) {
    const existingProvider = (0, registry_1.tryGetProvider)(existingWork.root_folder);
    let workFolderExists = false;
    if (existingProvider) {
        try {
            workFolderExists = await existingProvider.exists(existingWork.dir);
        }
        catch {
            workFolderExists = true;
        }
    }
    if (!workFolderExists) {
        console.log(`[FileWatcher] 数据库中作品 ${code} 的原始文件夹已不存在（${existingWork.root_folder}/${existingWork.dir}），更新为新的路径: ${codeFolderPath}`);
        await (0, db_1.knex)('t_work')
            .where('id', '=', (0, idConverter_1.codeToIdNumber)(code))
            .update({
            root_folder: rootFolderName,
            dir: codeFolderPath
        });
    }
    else {
        console.error(`[FileWatcher][ERROR] 作品 ${code} 已存在且文件夹路径仍存在，检测到重复文件夹: ${codeFolderPath}，跳过，原路径为: ${existingWork.root_folder}/${existingWork.dir}`);
    }
}
async function handleNewWork(rootFolderName, code, codeFolderPath) {
    console.log(`[FileWatcher] 开始处理新作品: ${code}`);
    const folder = {
        provider: (0, registry_1.getProvider)(rootFolderName),
        relativePath: codeFolderPath,
        rootFolderName: rootFolderName,
        code
    };
    await (0, scannerModules_1.processFolder)(folder);
}
function collectFolderChange(rootFolderName, relativePath, eventType) {
    const key = `${rootFolderName}:${relativePath}`;
    pendingFolderChanges.set(key, {
        rootFolderName,
        relativePath,
        eventType,
        timestamp: Date.now()
    });
}
function normalizeAndGetUniqueCodes() {
    const codeMap = new Map();
    for (const [, change] of pendingFolderChanges) {
        const result = (0, utils_1.tryMatchWorkCodeFromTopPath)(change.relativePath);
        if (!result) {
            console.log(`[FileWatcher] 忽略非作品文件夹: ${change.relativePath}`);
            continue;
        }
        const { code, codeFolderPath } = result;
        if (!codeMap.has(code)) {
            codeMap.set(code, {
                rootFolderName: change.rootFolderName,
                code,
                codeFolderPath,
                eventType: change.eventType
            });
        }
    }
    pendingFolderChanges.clear();
    return Array.from(codeMap.values());
}
async function flushPendingChanges() {
    if (pendingFolderChanges.size === 0) {
        return;
    }
    const uniqueCodes = normalizeAndGetUniqueCodes();
    console.log(`[FileWatcher] 防抖到期，批量处理 ${uniqueCodes.length} 个作品文件夹变更`);
    for (const { rootFolderName, code, codeFolderPath, eventType } of uniqueCodes) {
        TaskQueue_1.scanTaskQueue.add(() => handleFolderAdd(rootFolderName, code, codeFolderPath, eventType))
            .catch(err => console.error(`[FileWatcher] 处理文件夹失败: ${err.message}`));
    }
}
let debounceTimer = null;
function scheduleDebounceFlush() {
    if (debounceTimer) {
        clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
        flushPendingChanges().finally(() => {
            debounceTimer = null;
        });
    }, debounceDelayMs());
}
async function processWatcherEvents(rootFolder, events) {
    const maxDepth = config_1.config.scannerMaxRecursionDepth;
    for (const event of events) {
        if (!isValidFolderEvent(event))
            continue;
        const absolutePath = event.path;
        if (!isDirectory(absolutePath))
            continue;
        const relativePath = (0, path_1.relative)(rootFolder.path, absolutePath).split(path_1.sep).join('/');
        if (!isWithinDepthLimit(rootFolder.path, absolutePath, maxDepth)) {
            console.log(`[FileWatcher] 超过递归深度限制 (${getDepth(rootFolder.path, absolutePath)} > ${maxDepth}), 忽略: ${relativePath}`);
            continue;
        }
        console.log(`[FileWatcher] 收到事件: ${event.type}, rootFolder[${rootFolder.name}].relativePath:  ${relativePath}`);
        collectFolderChange(rootFolder.name, relativePath, event.type);
    }
    scheduleDebounceFlush();
}
async function watchRootFolder(rootFolder, subscribeFn = watcher_1.subscribe) {
    const ignorePatterns = buildIgnorePatterns(config_1.config.scannerMaxRecursionDepth);
    console.log(`[FileWatcher] 监听文件夹: ${rootFolder.path} (${rootFolder.name})`);
    console.log(`[FileWatcher] depthIgnorePattern: ${ignorePatterns[ignorePatterns.length - 1]}`);
    try {
        void subscribeFn(rootFolder.path, (err, events) => {
            if (err) {
                console.error(`[FileWatcher] 监听错误: ${err.message}`);
                return;
            }
            setTimeout(() => {
                processWatcherEvents(rootFolder, events);
            }, 100);
        }, { ignore: ignorePatterns });
        console.log(`[FileWatcher] 已开始监听: ${rootFolder.name}`);
    }
    catch (err) {
        console.error(`[FileWatcher] 启动监听失败 (${rootFolder.name}): ${err.message}`);
    }
}
async function startWatcher() {
    console.log('[FileWatcher] 开始初始化文件监听器...');
    console.log(`[FileWatcher] 防抖延迟: ${debounceDelayMs() / 1000} 秒`);
    await (0, registry_1.initProviders)();
    for (const rootFolder of config_1.config.rootFolders.filter((rf) => rf.type !== 'openlist')) {
        await watchRootFolder(rootFolder);
    }
}
async function stopWatcher() {
    if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
    }
    console.log('[FileWatcher] 已停止文件监听');
}
