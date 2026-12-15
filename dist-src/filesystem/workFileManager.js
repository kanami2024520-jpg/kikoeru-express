"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.WorkFileError = void 0;
exports.loadLocalWorkContext = loadLocalWorkContext;
exports.normalizeWorkRelPath = normalizeWorkRelPath;
exports.validateEntryName = validateEntryName;
exports.getWorkFileTree = getWorkFileTree;
exports.renameWorkEntry = renameWorkEntry;
exports.createWorkDir = createWorkDir;
exports.moveOrCopyWorkEntries = moveOrCopyWorkEntries;
exports.deleteWorkEntries = deleteWorkEntries;
exports.uploadWorkFiles = uploadWorkFiles;
exports.proposeGbkName = proposeGbkName;
exports.fixWorkNamesGbk = fixWorkNamesGbk;
exports.resolveWorkFileTarget = resolveWorkFileTarget;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const iconv_lite_1 = __importDefault(require("iconv-lite"));
const config_1 = require("../config");
const db_1 = require("../database/db");
const trackStore_1 = require("../database/trackStore");
const workPathStore_1 = require("../database/workPathStore");
const registry_1 = require("./backend/registry");
const errors_1 = require("./backend/errors");
const workScanQueue_1 = require("./workScanQueue");
const utils_1 = require("./utils");
class WorkFileError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
        this.name = 'WorkFileError';
    }
}
exports.WorkFileError = WorkFileError;
async function loadWorkContext(workId, options) {
    if (!Number.isInteger(workId) || workId <= 0) {
        throw new WorkFileError(400, '作品 id 无效');
    }
    const work = await (0, db_1.knex)('t_work')
        .select('title', 'root_folder', 'dir', 'lyric_status', 'memo')
        .where('id', '=', workId)
        .first();
    if (!work)
        throw new WorkFileError(404, `作品 id=${workId} 不存在`);
    const loc = (0, registry_1.resolveWork)(work);
    const localPath = loc.provider.getLocalPath(loc.workRelPath);
    if (options.requireLocal) {
        if (!loc.writable || loc.provider.kind !== 'local') {
            throw new errors_1.UnsupportedOnRemoteError('作品文件管理', loc.rootFolderName);
        }
        if (!localPath) {
            throw new errors_1.UnsupportedOnRemoteError('作品文件管理', loc.rootFolderName);
        }
    }
    if (!localPath) {
        return { workId, work, loc, rootAbs: '', rootReal: '' };
    }
    let rootReal;
    try {
        rootReal = await fs_1.default.promises.realpath(localPath);
    }
    catch (err) {
        if (err.code === 'ENOENT') {
            throw new WorkFileError(404, `作品文件夹不存在：${localPath}`);
        }
        throw err;
    }
    const stat = await fs_1.default.promises.stat(rootReal);
    if (!stat.isDirectory())
        throw new WorkFileError(404, `作品路径不是文件夹：${localPath}`);
    return { workId, work, loc, rootAbs: localPath, rootReal };
}
function loadLocalWorkContext(workId) {
    return loadWorkContext(workId, { requireLocal: true });
}
function hasControlChars(value) {
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code <= 0x1f || code === 0x7f)
            return true;
    }
    return false;
}
function joinRel(parent, name) {
    return parent ? `${parent}/${name}` : name;
}
function dirnameRel(rel) {
    const dir = path_1.default.posix.dirname(rel);
    return dir === '.' ? '' : dir;
}
function providerRelPath(ctx, rel) {
    const joined = path_1.default.posix.join(ctx.loc.workRelPath || '', rel || '');
    return joined === '.' ? '' : joined;
}
function absOf(ctx, rel) {
    return rel ? path_1.default.join(ctx.rootAbs, ...rel.split('/')) : ctx.rootAbs;
}
function isInsideOrSame(parent, child) {
    const rel = path_1.default.relative(parent, child);
    return rel === '' || (rel !== '..' && !rel.startsWith('..' + path_1.default.sep) && !path_1.default.isAbsolute(rel));
}
async function nearestExistingRealpath(absPath) {
    let current = path_1.default.dirname(absPath);
    for (;;) {
        try {
            return await fs_1.default.promises.realpath(current);
        }
        catch (err) {
            if (err.code !== 'ENOENT')
                throw err;
            const parent = path_1.default.dirname(current);
            if (parent === current)
                return current;
            current = parent;
        }
    }
}
async function assertInsideWork(ctx, absPath, allowWorkRoot = false) {
    if (!ctx.rootAbs || !ctx.rootReal) {
        throw new errors_1.UnsupportedOnRemoteError('作品文件管理', ctx.loc.rootFolderName);
    }
    const lexicalRoot = path_1.default.resolve(ctx.rootAbs);
    const resolved = path_1.default.resolve(absPath);
    const lexicalRel = path_1.default.relative(lexicalRoot, resolved);
    if (!allowWorkRoot && lexicalRel === '') {
        throw new WorkFileError(400, '不能对作品文件夹本身执行该操作');
    }
    if (lexicalRel === '..' || lexicalRel.startsWith('..' + path_1.default.sep) || path_1.default.isAbsolute(lexicalRel)) {
        throw new WorkFileError(403, '目标路径超出了作品文件夹');
    }
    let realPath;
    try {
        realPath = await fs_1.default.promises.realpath(resolved);
    }
    catch (err) {
        if (err.code !== 'ENOENT')
            throw err;
        realPath = await nearestExistingRealpath(resolved);
    }
    if (!isInsideOrSame(ctx.rootReal, realPath)) {
        throw new WorkFileError(403, '目标路径超出了作品文件夹');
    }
}
function normalizeWorkRelPath(input, allowRoot = false) {
    if (typeof input !== 'string')
        throw new WorkFileError(400, '路径必须是字符串');
    if (input.includes('\0'))
        throw new WorkFileError(400, '路径包含非法字符');
    let rel = process.platform === 'win32' ? input.replace(/\\/g, '/') : input;
    if (rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) {
        throw new WorkFileError(400, '路径必须是作品内的相对路径');
    }
    const segments = [];
    for (const segment of rel.split('/')) {
        if (!segment || segment === '.')
            continue;
        if (segment === '..')
            throw new WorkFileError(400, '路径不能包含 ..');
        if (hasControlChars(segment))
            throw new WorkFileError(400, '路径包含非法字符');
        if (process.platform === 'win32' && /[:*?"<>|]/.test(segment)) {
            throw new WorkFileError(400, 'Windows 下路径不能包含 : * ? " < > |');
        }
        segments.push(segment);
    }
    const result = segments.join('/');
    if (!allowRoot && !result) {
        throw new WorkFileError(400, '不能对作品文件夹本身执行该操作');
    }
    return result;
}
function validateEntryName(input) {
    if (typeof input !== 'string')
        throw new WorkFileError(400, '名称必须是字符串');
    const name = input.normalize('NFC');
    if (!name)
        throw new WorkFileError(400, '名称不能为空');
    if (name !== name.trim())
        throw new WorkFileError(400, '名称首尾不能包含空白字符');
    if (name === '.' || name === '..')
        throw new WorkFileError(400, '名称不能是 . 或 ..');
    if (name.includes('/') || (process.platform === 'win32' && name.includes('\\'))) {
        throw new WorkFileError(400, '名称不能包含路径分隔符');
    }
    if (hasControlChars(name))
        throw new WorkFileError(400, '名称包含非法字符');
    if (Buffer.byteLength(name, 'utf8') > 255)
        throw new WorkFileError(400, '名称过长');
    if (process.platform === 'win32') {
        if (/[<>:"|?*]/.test(name))
            throw new WorkFileError(400, 'Windows 下名称不能包含 < > : " | ? *');
        if (/[. ]$/.test(name))
            throw new WorkFileError(400, 'Windows 下名称不能以空格或点结尾');
        if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)) {
            throw new WorkFileError(400, '该名称是 Windows 保留名称');
        }
    }
    return name;
}
async function resolveExisting(ctx, rel, allowRoot = false) {
    const abs = absOf(ctx, rel);
    await assertInsideWork(ctx, abs, allowRoot);
    let stat;
    try {
        stat = await fs_1.default.promises.lstat(abs);
    }
    catch (err) {
        if (err.code === 'ENOENT') {
            throw new WorkFileError(404, `文件或文件夹不存在：${rel || '作品根目录'}`);
        }
        throw err;
    }
    if (stat.isSymbolicLink())
        throw new WorkFileError(400, '不支持操作符号链接');
    return { rel, abs, stat };
}
async function resolveDir(ctx, rel, allowRoot = true) {
    const entry = await resolveExisting(ctx, rel, allowRoot);
    if (!entry.stat.isDirectory())
        throw new WorkFileError(400, `不是文件夹：${rel || '作品根目录'}`);
    return entry;
}
async function lstatOrNull(absPath) {
    try {
        return await fs_1.default.promises.lstat(absPath);
    }
    catch (err) {
        if (err.code === 'ENOENT')
            return null;
        throw err;
    }
}
async function renameViaProvider(ctx, fromRel, toRel) {
    await ctx.loc.provider.rename(providerRelPath(ctx, fromRel), providerRelPath(ctx, toRel));
}
function classifyFileExt(name) {
    const ext = path_1.default.extname(name).toLowerCase();
    if (utils_1.supportedMediaExtList.includes(ext))
        return 'audio';
    if (utils_1.supportedImageExtList.includes(ext))
        return 'image';
    if (utils_1.supportedSubtitleExtList.includes(ext) || ext === '.txt')
        return 'text';
    return 'other';
}
function relativeToWork(workRelPath, relPath) {
    if (!workRelPath)
        return relPath;
    const prefix = workRelPath.replace(/\/+$/, '') + '/';
    return relPath.startsWith(prefix) ? relPath.slice(prefix.length) : relPath;
}
function collectTrackedNodes(tree, target) {
    for (const node of tree) {
        if (node.type === 'folder') {
            if (node.children)
                collectTrackedNodes(node.children, target);
        }
        else if (node.relPath) {
            target.set(node.relPath, node);
        }
    }
}
function fileManageUrls(workId, rel) {
    const encoded = encodeURIComponent(rel);
    return {
        downloadUrl: `/api/files/${workId}/download?path=${encoded}`,
        contentUrl: `/api/files/${workId}/content?path=${encoded}`,
    };
}
async function buildDiskTree(ctx, relDir, tracked) {
    const entries = await ctx.loc.provider.list(providerRelPath(ctx, relDir));
    const nodes = [];
    for (const entry of entries) {
        const rel = relativeToWork(ctx.loc.workRelPath, entry.relPath);
        if (entry.isDir) {
            nodes.push({
                type: 'folder',
                title: entry.name,
                relPath: rel,
                children: await buildDiskTree(ctx, rel, tracked),
            });
            continue;
        }
        const trackedNode = tracked.get(rel);
        const node = {
            type: trackedNode ? trackedNode.type : classifyFileExt(entry.name),
            title: entry.name,
            relPath: rel,
            size: entry.size,
            ...fileManageUrls(ctx.workId, rel),
        };
        if (trackedNode) {
            node.hash = trackedNode.hash;
            node.subtitle = trackedNode.subtitle;
            node.duration = trackedNode.duration;
            node.workTitle = trackedNode.workTitle;
            node.mediaStreamUrl = trackedNode.mediaStreamUrl;
            node.mediaDownloadUrl = trackedNode.mediaDownloadUrl;
        }
        else {
            node.untracked = true;
        }
        nodes.push(node);
    }
    return nodes;
}
async function getWorkFileTree(workId) {
    const ctx = await loadWorkContext(workId, { requireLocal: false });
    const tracks = await (0, utils_1.getTrackList)(workId, ctx.loc, { sync: true });
    const trackTree = (0, utils_1.toTree)(tracks, ctx.work.title, ctx.work.dir, ctx.loc.rootFolderName);
    (0, utils_1.naturalSortTree)(trackTree);
    const isLocalWritable = ctx.loc.writable && ctx.loc.provider.kind === 'local' && !!ctx.rootAbs;
    let tree = trackTree;
    if (isLocalWritable) {
        const tracked = new Map();
        collectTrackedNodes(trackTree, tracked);
        tree = await buildDiskTree(ctx, '', tracked);
        (0, utils_1.naturalSortTree)(tree);
    }
    const importantPathArr = (0, utils_1.getMaxAudioFileFolderForExtensions)(tree, config_1.config.importantWorkTreeOption);
    (0, utils_1.assignImportantPathFlag)(tree, importantPathArr);
    if ((0, utils_1.rowsMissingDuration)(await (0, trackStore_1.getTrackRows)(workId))) {
        (0, workScanQueue_1.enqueueWorkScan)(workId, { priority: true, reason: 'tracks-query' });
    }
    return {
        workId,
        title: ctx.work.title,
        rootFolder: ctx.loc.rootFolderName,
        dir: ctx.work.dir,
        writable: isLocalWritable,
        tree,
    };
}
async function finalizeChange(ctx, options = {}) {
    if (options.mappings && options.mappings.length > 0) {
        try {
            await (0, workPathStore_1.applyWorkRelPathMappings)(ctx.workId, options.mappings);
        }
        catch (err) {
            console.error('[workFiles] 更新 t_track / t_translate_task 路径失败，改为全量同步：', err);
        }
    }
    if (options.deleted && options.deleted.length > 0) {
        try {
            await (0, workPathStore_1.deleteTranslateTasksUnder)(ctx.workId, options.deleted);
        }
        catch (err) {
            console.error('[workFiles] 清理已删除文件的翻译任务失败：', err);
        }
    }
    const oldMemo = (0, utils_1.parseWorkMemo)(ctx.work.memo);
    const { memo } = await (0, utils_1.scrapeWorkMemoLight)(ctx.loc);
    await (0, db_1.setWorkMemo)(ctx.workId, memo);
    await (0, db_1.updateWorkLocalLyricStatus)(!!memo.isContainLyric, String(ctx.work.lyric_status || ''), ctx.workId);
    await (0, utils_1.syncWorkTracks)(ctx.workId, ctx.loc);
    await (0, utils_1.migrateDurationsFromMemo)(ctx.workId, oldMemo);
    const rows = await (0, trackStore_1.getTrackRows)(ctx.workId);
    const workScanQueued = (0, utils_1.rowsMissingDuration)(rows);
    if (workScanQueued) {
        (0, workScanQueue_1.enqueueWorkScan)(ctx.workId, { priority: true, reason: 'manual-rescan' });
    }
    return { memo, workScanQueued };
}
async function renameWorkEntry(workId, rawPath, rawName) {
    const ctx = await loadLocalWorkContext(workId);
    const rel = normalizeWorkRelPath(rawPath);
    const newName = validateEntryName(rawName);
    const src = await resolveExisting(ctx, rel);
    const parentRel = dirnameRel(rel);
    const targetRel = joinRel(parentRel, newName);
    const targetAbs = absOf(ctx, targetRel);
    await assertInsideWork(ctx, targetAbs);
    const isDir = src.stat.isDirectory();
    if (src.abs === targetAbs) {
        return { path: rel, changed: false, isDir, workScanQueued: false };
    }
    const exists = await lstatOrNull(targetAbs);
    if (exists) {
        const sameInode = !!(exists.ino && src.stat.ino && exists.ino === src.stat.ino && exists.dev === src.stat.dev);
        const caseOnly = (sameInode || (process.platform !== 'linux' && src.abs.toLowerCase() === targetAbs.toLowerCase()));
        if (!caseOnly) {
            throw new WorkFileError(409, `目标名称已存在：${newName}`);
        }
        const tempRel = joinRel(parentRel, `.kikoeru-rename-${Date.now()}-${Math.random().toString(36).slice(2)}`);
        await renameViaProvider(ctx, rel, tempRel);
        try {
            await renameViaProvider(ctx, tempRel, targetRel);
        }
        catch (err) {
            await renameViaProvider(ctx, tempRel, rel).catch(() => { });
            throw err;
        }
    }
    else {
        await renameViaProvider(ctx, rel, targetRel);
    }
    const result = await finalizeChange(ctx, { mappings: [{ from: rel, to: targetRel }] });
    return { path: targetRel, changed: true, isDir, ...result };
}
async function createWorkDir(workId, rawParent, rawName) {
    const ctx = await loadLocalWorkContext(workId);
    const parentRel = normalizeWorkRelPath(rawParent ?? '', true);
    const name = validateEntryName(rawName);
    await resolveDir(ctx, parentRel);
    const targetRel = joinRel(parentRel, name);
    const targetAbs = absOf(ctx, targetRel);
    await assertInsideWork(ctx, targetAbs);
    if (await lstatOrNull(targetAbs)) {
        throw new WorkFileError(409, `文件夹已存在：${name}`);
    }
    await fs_1.default.promises.mkdir(targetAbs);
    return { path: targetRel };
}
function normalizePathArray(input, field) {
    if (!Array.isArray(input) || input.length === 0) {
        throw new WorkFileError(400, `${field} 不能为空`);
    }
    const result = [];
    for (const item of input) {
        const rel = normalizeWorkRelPath(item);
        if (!result.includes(rel))
            result.push(rel);
    }
    if (result.length === 0)
        throw new WorkFileError(400, `${field} 不能为空`);
    return result;
}
function dropNestedPaths(paths) {
    return paths.filter((item) => !paths.some((other) => other !== item && item.startsWith(other + '/')));
}
function describeBatchError(err) {
    if (err instanceof WorkFileError)
        return err.message;
    const code = err.code;
    if (code === 'EEXIST')
        return '目标位置已存在同名项';
    if (code === 'ENOENT')
        return '文件或文件夹不存在';
    if (code === 'EACCES' || code === 'EPERM')
        return '没有权限操作该文件';
    return err.message || String(err);
}
async function moveOrCopyWorkEntries(workId, rawPaths, rawTarget, copy) {
    const ctx = await loadLocalWorkContext(workId);
    const paths = dropNestedPaths(normalizePathArray(rawPaths, 'paths'));
    const targetRel = normalizeWorkRelPath(rawTarget ?? '', true);
    await resolveDir(ctx, targetRel);
    const results = [];
    const errors = [];
    const mappings = [];
    for (const rel of paths) {
        try {
            const src = await resolveExisting(ctx, rel);
            const parentRel = dirnameRel(rel);
            const itemName = path_1.default.posix.basename(rel);
            if (targetRel === rel) {
                throw new WorkFileError(400, '目标文件夹不能是源文件夹自身');
            }
            if (src.stat.isDirectory() && targetRel.startsWith(rel + '/')) {
                throw new WorkFileError(400, '不能把文件夹移动/复制到它自己的子文件夹');
            }
            if (targetRel === parentRel) {
                throw new WorkFileError(400, copy ? '目标位置就是当前所在文件夹' : '目标位置与当前位置相同');
            }
            const destRel = joinRel(targetRel, itemName);
            const destAbs = absOf(ctx, destRel);
            await assertInsideWork(ctx, destAbs);
            if (await lstatOrNull(destAbs)) {
                throw new WorkFileError(409, `目标位置已存在同名项：${itemName}`);
            }
            if (copy) {
                await fs_1.default.promises.cp(src.abs, destAbs, {
                    recursive: src.stat.isDirectory(),
                    force: false,
                    errorOnExist: true,
                    preserveTimestamps: true,
                });
            }
            else {
                await renameViaProvider(ctx, rel, destRel);
                mappings.push({ from: rel, to: destRel });
            }
            results.push({ path: destRel, from: rel, isDir: src.stat.isDirectory() });
        }
        catch (err) {
            errors.push({ path: rel, error: describeBatchError(err) });
        }
    }
    if (results.length === 0) {
        return { success: false, results, errors, workScanQueued: false };
    }
    const final = await finalizeChange(ctx, { mappings });
    return { success: errors.length === 0, results, errors, ...final };
}
async function deleteWorkEntries(workId, rawPaths, recursive) {
    const ctx = await loadLocalWorkContext(workId);
    const paths = dropNestedPaths(normalizePathArray(rawPaths, 'paths'));
    const results = [];
    const errors = [];
    const deleted = [];
    for (const rel of paths) {
        try {
            const src = await resolveExisting(ctx, rel);
            if (src.stat.isDirectory()) {
                if (!recursive) {
                    const children = await fs_1.default.promises.readdir(src.abs);
                    if (children.length > 0) {
                        throw new WorkFileError(400, '文件夹非空，需要确认递归删除');
                    }
                    await fs_1.default.promises.rmdir(src.abs);
                }
                else {
                    await fs_1.default.promises.rm(src.abs, { recursive: true, force: false });
                }
            }
            else {
                await fs_1.default.promises.unlink(src.abs);
            }
            deleted.push(rel);
            results.push({ path: rel, isDir: src.stat.isDirectory() });
        }
        catch (err) {
            errors.push({ path: rel, error: describeBatchError(err) });
        }
    }
    if (deleted.length === 0) {
        return { success: false, results, errors, workScanQueued: false };
    }
    const final = await finalizeChange(ctx, { deleted });
    return { success: errors.length === 0, results, errors, ...final };
}
function decodeUploadName(raw) {
    if (!raw)
        return '';
    if (Buffer.byteLength(raw, 'utf8') === raw.length)
        return raw;
    const decoded = Buffer.from(raw, 'latin1').toString('utf8');
    if (decoded.includes('\uFFFD'))
        return raw;
    return decoded;
}
function sanitizeUploadName(raw) {
    let name = decodeUploadName(raw).normalize('NFC');
    name = process.platform === 'win32' ? name.replace(/^.*[\\/]/, '') : name.replace(/^.*\//, '');
    name = Array.from(name).map((ch) => (hasControlChars(ch) ? '_' : ch)).join('').trim();
    if (process.platform === 'win32') {
        name = name.replace(/[<>:"|?*]/g, '_').replace(/[. ]+$/, '');
        if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name))
            name = '_' + name;
    }
    if (!name || name === '.' || name === '..') {
        throw new WorkFileError(400, '文件名无效');
    }
    const parsed = path_1.default.parse(name);
    if (Buffer.byteLength(name, 'utf8') > 255) {
        let base = parsed.name;
        const ext = parsed.ext;
        while (base && Buffer.byteLength(base + ext, 'utf8') > 255)
            base = base.slice(0, -1);
        name = (base || 'file') + ext;
    }
    return name;
}
async function uniqueNameInDir(dirAbs, name) {
    const parsed = path_1.default.parse(name);
    for (let i = 0; i < 1000; i += 1) {
        const candidate = i === 0 ? name : `${parsed.name} (${i})${parsed.ext}`;
        if (!(await lstatOrNull(path_1.default.join(dirAbs, candidate))))
            return candidate;
    }
    throw new WorkFileError(409, `同名文件过多：${name}`);
}
async function moveTempFile(tempPath, destAbs) {
    try {
        await fs_1.default.promises.rename(tempPath, destAbs);
    }
    catch (err) {
        if (err.code !== 'EXDEV')
            throw err;
        await fs_1.default.promises.copyFile(tempPath, destAbs);
        await fs_1.default.promises.unlink(tempPath);
    }
}
async function uploadWorkFiles(workId, rawTarget, files) {
    const ctx = await loadLocalWorkContext(workId);
    if (!Array.isArray(files) || files.length === 0) {
        throw new WorkFileError(400, '没有收到上传文件');
    }
    const targetRel = normalizeWorkRelPath(rawTarget ?? '', true);
    await resolveDir(ctx, targetRel);
    const saved = [];
    const errors = [];
    for (const file of files) {
        const originalName = file.originalname || path_1.default.basename(file.path || '');
        try {
            if (!file.path)
                throw new WorkFileError(400, '上传文件缺少临时路径');
            const name = sanitizeUploadName(originalName);
            const targetDirAbs = absOf(ctx, targetRel);
            const finalName = await uniqueNameInDir(targetDirAbs, name);
            const destRel = joinRel(targetRel, finalName);
            const destAbs = absOf(ctx, destRel);
            await assertInsideWork(ctx, destAbs);
            await moveTempFile(file.path, destAbs);
            saved.push({ originalName, name: finalName, path: destRel, size: file.size || 0 });
        }
        catch (err) {
            errors.push({ name: originalName, error: describeBatchError(err) });
        }
        finally {
            await fs_1.default.promises.unlink(file.path).catch(() => { });
        }
    }
    if (saved.length === 0) {
        return { success: false, files: saved, errors, workScanQueued: false };
    }
    const final = await finalizeChange(ctx);
    return { success: errors.length === 0, files: saved, errors, ...final };
}
const GBK_REPLACEMENT_CHAR = '\uFFFD';
const HALFWIDTH_KATAKANA = /[\uFF61-\uFF9F]/;
function proposeGbkName(name) {
    try {
        const gbkBytes = iconv_lite_1.default.encode(name, 'gbk');
        if (iconv_lite_1.default.decode(gbkBytes, 'gbk') !== name)
            return null;
        const converted = iconv_lite_1.default.decode(gbkBytes, 'shift-jis');
        if (!converted || converted === name)
            return null;
        if (converted.includes(GBK_REPLACEMENT_CHAR))
            return null;
        if (HALFWIDTH_KATAKANA.test(converted))
            return null;
        if (hasControlChars(converted))
            return null;
        if (converted.includes('/') || converted.includes('\\'))
            return null;
        return converted;
    }
    catch {
        return null;
    }
}
function dirMayContainSelection(dirRel, prefixes, exact) {
    if (!dirRel)
        return true;
    if (prefixes.some((prefix) => prefix === ''))
        return true;
    if (prefixes.some((prefix) => prefix === dirRel || prefix.startsWith(dirRel + '/')))
        return true;
    if (prefixes.some((prefix) => dirRel.startsWith(prefix + '/')))
        return true;
    for (const item of exact) {
        if (item === dirRel || item.startsWith(dirRel + '/'))
            return true;
    }
    return false;
}
async function planDirectoryGbk(ctx, oldDirRel, finalDirRel, prefixes, exact, items) {
    if (!dirMayContainSelection(oldDirRel, prefixes, exact))
        return;
    const entries = await ctx.loc.provider.list(providerRelPath(ctx, oldDirRel));
    const isEligible = (rel) => {
        if (exact.has(rel))
            return true;
        return prefixes.some((prefix) => prefix === '' || rel === prefix || rel.startsWith(prefix + '/'));
    };
    const decisions = entries.map((entry) => {
        const oldRel = joinRel(oldDirRel, entry.name);
        const proposed = isEligible(oldRel) ? proposeGbkName(entry.name) : null;
        return {
            name: entry.name,
            oldRel,
            isDir: entry.isDir,
            desiredName: proposed || entry.name,
            proposedName: proposed,
            status: 'ok',
        };
    });
    const nameCounts = new Map();
    for (const decision of decisions) {
        nameCounts.set(decision.desiredName, (nameCounts.get(decision.desiredName) || 0) + 1);
    }
    for (const decision of decisions) {
        if (!decision.proposedName)
            continue;
        if ((nameCounts.get(decision.desiredName) || 0) > 1) {
            decision.status = 'conflict';
            decision.reason = '同一文件夹内有多个文件会转换为相同名称';
            decision.desiredName = decision.name;
            continue;
        }
        const targetAbs = absOf(ctx, joinRel(oldDirRel, decision.desiredName));
        const existing = await lstatOrNull(targetAbs);
        if (existing) {
            const caseOnly = decision.name.toLowerCase() === decision.desiredName.toLowerCase();
            if (!caseOnly) {
                decision.status = 'conflict';
                decision.reason = '目标名称已存在';
                decision.desiredName = decision.name;
            }
        }
    }
    for (const decision of decisions) {
        const finalChildRel = joinRel(finalDirRel, decision.desiredName);
        if (decision.isDir) {
            await planDirectoryGbk(ctx, decision.oldRel, finalChildRel, prefixes, exact, items);
        }
        if (decision.proposedName) {
            const ok = decision.status === 'ok';
            items.push({
                from: decision.oldRel,
                to: ok ? finalChildRel : decision.oldRel,
                currentName: decision.name,
                proposedName: decision.proposedName,
                isDir: decision.isDir,
                status: decision.status,
                reason: decision.reason,
            });
        }
    }
}
function depthOf(rel) {
    return rel ? rel.split('/').length : 0;
}
async function fixWorkNamesGbk(workId, rawPaths, dryRun) {
    const ctx = await loadLocalWorkContext(workId);
    let prefixes;
    let exact = new Set();
    if (rawPaths === undefined || rawPaths === null || (Array.isArray(rawPaths) && rawPaths.length === 0)) {
        prefixes = [''];
    }
    else {
        const selections = dropNestedPaths(normalizePathArrayWithRoot(rawPaths))
            .filter((rel) => rel !== '');
        if (selections.length === 0) {
            prefixes = [''];
        }
        else {
            for (const rel of selections) {
                await resolveExisting(ctx, rel);
            }
            prefixes = selections;
            exact = new Set(selections);
        }
    }
    const items = [];
    await planDirectoryGbk(ctx, '', '', prefixes, exact, items);
    if (dryRun || items.filter((item) => item.status === 'ok').length === 0) {
        return { dryRun, items, applied: 0, errors: [], workScanQueued: false };
    }
    const okItems = items
        .filter((item) => item.status === 'ok')
        .slice()
        .sort((a, b) => depthOf(b.from) - depthOf(a.from));
    const mappings = [];
    const errors = [];
    for (const item of okItems) {
        const parentRel = dirnameRel(item.from);
        const physicalTo = joinRel(parentRel, item.proposedName);
        try {
            await renameViaProvider(ctx, item.from, physicalTo);
            mappings.push({ from: item.from, to: item.to });
        }
        catch (err) {
            errors.push({ path: item.from, error: describeBatchError(err) });
        }
    }
    const final = await finalizeChange(ctx, { mappings: errors.length === 0 ? mappings : [] });
    return {
        dryRun,
        items,
        applied: mappings.length,
        errors,
        ...final,
    };
}
function normalizePathArrayWithRoot(input) {
    if (!Array.isArray(input))
        throw new WorkFileError(400, 'paths 必须是数组');
    const result = [];
    for (const item of input) {
        const rel = normalizeWorkRelPath(item, true);
        if (!result.includes(rel))
            result.push(rel);
    }
    if (result.length === 0)
        throw new WorkFileError(400, 'paths 不能为空');
    return result;
}
async function resolveWorkFileTarget(workId, rawPath, mode) {
    const ctx = await loadWorkContext(workId, { requireLocal: false });
    const rel = normalizeWorkRelPath(rawPath);
    const name = path_1.default.posix.basename(rel);
    if (ctx.rootAbs) {
        const abs = absOf(ctx, rel);
        await assertInsideWork(ctx, abs);
        const stat = await fs_1.default.promises.lstat(abs);
        if (stat.isSymbolicLink())
            throw new WorkFileError(400, '不支持下载符号链接');
        if (!stat.isFile())
            throw new WorkFileError(400, `不是文件：${rel}`);
        return { target: { type: 'local', path: abs }, name, size: stat.size };
    }
    const providerRel = providerRelPath(ctx, rel);
    const stat = await ctx.loc.provider.stat(providerRel);
    if (!stat || stat.isDir)
        throw new WorkFileError(404, `文件不存在：${rel}`);
    const target = await ctx.loc.provider.resolveMedia(providerRel, mode);
    return { target, name, size: stat.size };
}
