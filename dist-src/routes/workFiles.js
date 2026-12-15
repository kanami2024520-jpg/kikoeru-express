"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const multer_1 = __importDefault(require("multer"));
const express_validator_1 = require("express-validator");
const validate_1 = require("./utils/validate");
const workFileManager_1 = require("../filesystem/workFileManager");
const router = express_1.default.Router();
const MAX_UPLOAD_FILES = 200;
const MAX_UPLOAD_FILE_SIZE = 20 * 1024 * 1024 * 1024;
const upload = (0, multer_1.default)({
    dest: path_1.default.join(os_1.default.tmpdir(), 'kikoeru-workfiles-'),
    limits: {
        files: MAX_UPLOAD_FILES,
        fileSize: MAX_UPLOAD_FILE_SIZE,
    },
});
function sendWorkFileError(res, rawErr) {
    const err = rawErr;
    if (rawErr instanceof workFileManager_1.WorkFileError) {
        res.status(rawErr.status).send({ error: rawErr.message });
        return;
    }
    if (err.name === 'UnsupportedOnRemoteError') {
        res.status(501).send({ error: err.message, remoteReadonly: true });
        return;
    }
    if (err.name === 'RootFolderNotFoundError') {
        res.status(404).send({ error: err.message });
        return;
    }
    switch (err.code) {
        case 'ENOENT':
            res.status(404).send({ error: '文件或文件夹不存在' });
            return;
        case 'EEXIST':
            res.status(409).send({ error: '目标已存在' });
            return;
        case 'EACCES':
        case 'EPERM':
            res.status(403).send({ error: '没有权限操作该文件或文件夹' });
            return;
        case 'ENOTDIR':
            res.status(400).send({ error: '路径中包含不是文件夹的项' });
            return;
        case 'ENOTEMPTY':
            res.status(409).send({ error: '文件夹非空' });
            return;
        case 'ENOSPC':
            res.status(507).send({ error: '服务器磁盘空间不足' });
            return;
        default:
            break;
    }
    console.error('[workFiles] 文件操作失败：', rawErr);
    res.status(500).send({ error: err.message || '文件操作失败' });
}
function asyncRoute(handler) {
    return (req, res) => {
        handler(req, res).catch((err) => {
            if (res.headersSent) {
                console.error('[workFiles] 响应已发送后出错：', err);
                return;
            }
            sendWorkFileError(res, err);
        });
    };
}
function workIdOf(req) {
    return parseInt(req.params.id, 10);
}
function bodyOf(req) {
    return (req.body || {});
}
function uploadMiddleware(req, res, next) {
    upload.array('files', MAX_UPLOAD_FILES)(req, res, (err) => {
        if (!err) {
            next();
            return;
        }
        const multerErr = err;
        if (multerErr.code === 'LIMIT_FILE_SIZE') {
            res.status(413).send({ error: `单个文件超过上传大小限制（${Math.round(MAX_UPLOAD_FILE_SIZE / 1024 / 1024 / 1024)}GB）` });
            return;
        }
        if (multerErr.code === 'LIMIT_FILE_COUNT') {
            res.status(413).send({ error: `一次最多上传 ${MAX_UPLOAD_FILES} 个文件` });
            return;
        }
        if (multerErr.code === 'LIMIT_UNEXPECTED_FILE') {
            res.status(400).send({ error: '上传字段名必须为 files' });
            return;
        }
        console.error('[workFiles] 上传解析失败：', err);
        res.status(400).send({ error: `上传解析失败：${multerErr.message || '未知错误'}` });
    });
}
router.get('/:id/tree', (0, express_validator_1.param)('id').isInt(), asyncRoute(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    res.send(await (0, workFileManager_1.getWorkFileTree)(workIdOf(req)));
}));
router.get('/:id/download', (0, express_validator_1.param)('id').isInt(), asyncRoute(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const result = await (0, workFileManager_1.resolveWorkFileTarget)(workIdOf(req), req.query.path, 'download');
    if (result.target.type === 'redirect') {
        res.redirect(result.target.url);
        return;
    }
    res.download(result.target.path, result.name);
}));
router.get('/:id/content', (0, express_validator_1.param)('id').isInt(), asyncRoute(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const result = await (0, workFileManager_1.resolveWorkFileTarget)(workIdOf(req), req.query.path, 'stream');
    if (result.target.type === 'redirect') {
        res.redirect(result.target.url);
        return;
    }
    res.sendFile(result.target.path, {
        headers: {
            'Content-Disposition': 'inline',
        },
    });
}));
router.post('/:id/rename', (0, express_validator_1.param)('id').isInt(), asyncRoute(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const body = bodyOf(req);
    res.send(await (0, workFileManager_1.renameWorkEntry)(workIdOf(req), body.path, body.newName));
}));
router.post('/:id/mkdir', (0, express_validator_1.param)('id').isInt(), asyncRoute(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const body = bodyOf(req);
    res.send(await (0, workFileManager_1.createWorkDir)(workIdOf(req), body.path, body.name));
}));
router.post('/:id/move', (0, express_validator_1.param)('id').isInt(), asyncRoute(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const body = bodyOf(req);
    res.send(await (0, workFileManager_1.moveOrCopyWorkEntries)(workIdOf(req), body.paths, body.target, false));
}));
router.post('/:id/copy', (0, express_validator_1.param)('id').isInt(), asyncRoute(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const body = bodyOf(req);
    res.send(await (0, workFileManager_1.moveOrCopyWorkEntries)(workIdOf(req), body.paths, body.target, true));
}));
router.post('/:id/delete', (0, express_validator_1.param)('id').isInt(), asyncRoute(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const body = bodyOf(req);
    res.send(await (0, workFileManager_1.deleteWorkEntries)(workIdOf(req), body.paths, body.recursive === true));
}));
router.post('/:id/upload', (0, express_validator_1.param)('id').isInt(), uploadMiddleware, asyncRoute(async (req, res) => {
    const uploaded = (req.files || []);
    const tempFiles = uploaded.map((file) => ({
        path: file.path,
        originalname: file.originalname,
        size: file.size,
    }));
    if (!(0, validate_1.isValidRequest)(req, res)) {
        await Promise.all(tempFiles.map((file) => fs_1.default.promises.unlink(file.path).catch(() => { })));
        return;
    }
    try {
        const result = await (0, workFileManager_1.uploadWorkFiles)(workIdOf(req), bodyOf(req).path, tempFiles);
        res.send(result);
    }
    catch (err) {
        await Promise.all(tempFiles.map((file) => fs_1.default.promises.unlink(file.path).catch(() => { })));
        throw err;
    }
}));
router.post('/:id/fix-gbk', (0, express_validator_1.param)('id').isInt(), asyncRoute(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const body = bodyOf(req);
    res.send(await (0, workFileManager_1.fixWorkNamesGbk)(workIdOf(req), body.paths, body.dryRun === true));
}));
exports.default = router;
