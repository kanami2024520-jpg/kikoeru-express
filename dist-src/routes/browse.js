"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const os_1 = __importDefault(require("os"));
const config_1 = require("../config");
const openlistProvider_1 = require("../filesystem/backend/openlistProvider");
const fsPathErrors_1 = require("../filesystem/backend/fsPathErrors");
const router = express_1.default.Router();
const MAX_ENTRIES = 2000;
function isAdmin(req) {
    return !config_1.config.auth || req.user.name === 'admin';
}
function denyNonAdmin(req, res) {
    if (isAdmin(req))
        return false;
    res.status(403).send({ error: '只有 admin 账号能浏览文件夹.' });
    return true;
}
function homeDir() {
    return os_1.default.homedir() || '';
}
async function listLocalDirs(dirPath) {
    const dirents = await fs_1.default.promises.readdir(dirPath, { withFileTypes: true });
    const dirs = [];
    for (const entry of dirents) {
        let isDir = entry.isDirectory();
        if (!isDir && entry.isSymbolicLink()) {
            try {
                isDir = (await fs_1.default.promises.stat(path_1.default.join(dirPath, entry.name))).isDirectory();
            }
            catch {
                isDir = false;
            }
        }
        if (!isDir)
            continue;
        dirs.push({ name: entry.name, path: path_1.default.join(dirPath, entry.name) });
        if (dirs.length >= MAX_ENTRIES)
            break;
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return dirs;
}
function localParent(dirPath) {
    const parent = path_1.default.dirname(dirPath);
    return parent === dirPath ? null : parent;
}
function localErrorReason(code, err) {
    if (code === 'ENOENT')
        return '路径不存在';
    if (code === 'ENOTDIR')
        return '不是文件夹';
    if (code === 'EACCES' || code === 'EPERM')
        return '没有访问权限';
    return err.message;
}
router.post('/local', async (req, res) => {
    if (denyNonAdmin(req, res))
        return;
    const hasRequested = typeof req.body?.path === 'string' && req.body.path.trim().length > 0;
    const requested = hasRequested
        ? req.body.path.trim()
        : config_1.config.voiceWorkDefaultPath || os_1.default.homedir();
    const target = path_1.default.resolve(requested);
    try {
        const entries = await listLocalDirs(target);
        res.send({
            path: target,
            parent: localParent(target),
            home: homeDir(),
            entries,
            notice: null,
        });
        return;
    }
    catch (err) {
        const code = await (0, fsPathErrors_1.normalizePathErrorCode)(err.code, target);
        const reason = localErrorReason(code, err);
        const fallback = os_1.default.homedir();
        if (target !== fallback && (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EACCES' || code === 'EPERM')) {
            try {
                const entries = await listLocalDirs(fallback);
                res.send({
                    path: fallback,
                    parent: localParent(fallback),
                    home: homeDir(),
                    entries,
                    notice: `原路径 ${target} ${reason}，已定位到主目录`,
                });
                return;
            }
            catch {
            }
        }
        res.status(400).send({ error: `无法读取文件夹 ${target}：${reason}` });
    }
});
function parseOpenListParams(body) {
    const url = (body.url || '').trim().replace(/\/+$/, '');
    if (!url)
        return { error: '请先填写 OpenList 地址.' };
    let password = body.password || '';
    let username = body.username || '';
    if (password === config_1.CREDENTIAL_PLACEHOLDER) {
        const saved = (config_1.config.rootFolders || []).find((rf) => rf.name === body.name && rf.type === 'openlist');
        if (saved) {
            password = saved.password || '';
            if (!username)
                username = saved.username || '';
        }
        else {
            password = '';
        }
    }
    return { url, username, password, targetPath: (body.path || '').trim() || '/' };
}
function describeOpenListError(err, targetPath) {
    if (err.name === 'RootFolderNotFoundError') {
        return `OpenList 中不存在该路径（或没有访问权限）：${targetPath}`;
    }
    if (err.name === 'RemoteAuthError') {
        return `OpenList 登录失败，请检查用户名与密码（${err.message.replace(/^.*鉴权失败：/, '')}）`;
    }
    return err.message;
}
router.post('/check', async (req, res) => {
    if (denyNonAdmin(req, res))
        return;
    const body = (req.body || {});
    const mode = body.mode === 'openlist' ? 'openlist' : 'local';
    const rawPath = (body.path || '').trim();
    if (!rawPath) {
        res.send({ ok: false, error: mode === 'openlist' ? '请填写 OpenList 根路径.' : '请填写文件夹绝对路径.' });
        return;
    }
    if (mode === 'local') {
        const target = path_1.default.resolve(rawPath);
        try {
            const stat = await fs_1.default.promises.stat(target);
            if (!stat.isDirectory()) {
                res.send({ ok: false, path: target, error: `不是文件夹：${target}` });
                return;
            }
            res.send({ ok: true, path: target });
        }
        catch (err) {
            const code = await (0, fsPathErrors_1.normalizePathErrorCode)(err.code, target);
            res.send({ ok: false, path: target, error: `文件夹不可用：${target}（${localErrorReason(code, err)}）` });
        }
        return;
    }
    const params = parseOpenListParams(body);
    if ('error' in params) {
        res.send({ ok: false, error: params.error });
        return;
    }
    const provider = new openlistProvider_1.OpenListProvider('__browse__', {
        name: '__browse__',
        url: params.url,
        basePath: params.targetPath,
        username: params.username,
        password: params.password,
    });
    try {
        await provider.init();
        res.send({ ok: true, path: params.targetPath });
    }
    catch (err) {
        res.send({ ok: false, path: params.targetPath, error: describeOpenListError(err, params.targetPath) });
    }
    finally {
        await provider.dispose().catch(() => { });
    }
});
router.post('/openlist', async (req, res) => {
    if (denyNonAdmin(req, res))
        return;
    const params = parseOpenListParams((req.body || {}));
    if ('error' in params) {
        res.status(400).send({ error: params.error });
        return;
    }
    const { targetPath } = params;
    const provider = new openlistProvider_1.OpenListProvider('__browse__', {
        name: '__browse__',
        url: params.url,
        basePath: targetPath,
        username: params.username,
        password: params.password,
    });
    try {
        await provider.init();
        const listed = await provider.list('');
        const entries = listed
            .filter((entry) => entry.isDir)
            .slice(0, MAX_ENTRIES)
            .map((entry) => ({ name: entry.name, path: path_1.default.posix.join(targetPath, entry.relPath) }));
        entries.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
        const parent = targetPath === '/' ? null : path_1.default.posix.dirname(targetPath);
        res.send({ path: targetPath, parent, home: '/', entries });
    }
    catch (err) {
        res.status(400).send({ error: `无法读取 OpenList 目录：${describeOpenListError(err, targetPath)}` });
    }
    finally {
        await provider.dispose().catch(() => { });
    }
});
exports.default = router;
