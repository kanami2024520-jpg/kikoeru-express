"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const multer_1 = __importDefault(require("multer"));
const express_validator_1 = require("express-validator");
const config_1 = require("../config");
const playlistStore_1 = require("../database/playlistStore");
const playlistCover_1 = require("../filesystem/playlistCover");
const normalize_1 = __importDefault(require("./utils/normalize"));
const strftime_1 = __importDefault(require("./utils/strftime"));
const validate_1 = require("./utils/validate");
const router = express_1.default.Router();
const MAX_ADD_WORKS_PER_REQUEST = 100;
const upload = (0, multer_1.default)({
    dest: os_1.default.tmpdir(),
    limits: { fileSize: playlistCover_1.MAX_PLAYLIST_COVER_BYTES },
});
function currentUsername(req) {
    return config_1.config.auth ? req.user.name : 'admin';
}
function formatDateTime(value) {
    if (!value)
        return null;
    if (value instanceof Date)
        return (0, strftime_1.default)('%F %H:%M:%S', value);
    return String(value);
}
function serializePlaylistWithDates(row) {
    return {
        ...(0, playlistStore_1.serializePlaylist)(row),
        createdAt: formatDateTime(row.created_at),
        updatedAt: formatDateTime(row.updated_at),
    };
}
function sendError(res, err) {
    if (err instanceof playlistStore_1.PlaylistError || err instanceof playlistCover_1.PlaylistCoverError) {
        res.status(err.status).send({ error: err.message, ...(err instanceof playlistStore_1.PlaylistError ? err.extra : {}) });
        return;
    }
    console.error(err);
    res.status(500).send({ error: '服务器错误' });
}
function asyncHandler(fn) {
    return (req, res) => {
        fn(req, res).catch((err) => sendError(res, err));
    };
}
function uploadCoverMiddleware(req, res, next) {
    upload.single('file')(req, res, (err) => {
        const multerError = err;
        if (multerError) {
            if (multerError.code === 'LIMIT_FILE_SIZE') {
                res.status(413).send({ error: '封面文件不能超过 5MB' });
                return;
            }
            res.status(400).send({ error: '封面上传失败：' + (multerError.message || '未知错误') });
            return;
        }
        next();
    });
}
router.get('/', (0, express_validator_1.query)('workId').optional({ nullable: true }).isInt(), asyncHandler(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const username = currentUsername(req);
    const workId = req.query.workId === undefined ? undefined : Number(req.query.workId);
    const playlists = await (0, playlistStore_1.listPlaylists)(username, workId);
    res.send({
        playlists: playlists.map((p) => ({
            ...serializePlaylistWithDates(p),
            ...(workId === undefined ? {} : { containsWork: Boolean(Number(p.containsWork)) }),
        })),
    });
}));
router.post('/', (0, express_validator_1.body)('name').isString(), (0, express_validator_1.body)('description').optional({ nullable: true }).isString(), asyncHandler(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const playlist = await (0, playlistStore_1.createPlaylist)(currentUsername(req), {
        name: req.body.name,
        description: req.body.description,
    });
    res.send({ playlist: serializePlaylistWithDates(playlist) });
}));
router.get('/:id', (0, express_validator_1.param)('id').isInt(), asyncHandler(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const username = currentUsername(req);
    const playlistId = Number(req.params.id);
    const playlist = await (0, playlistStore_1.getPlaylist)(username, playlistId);
    if (!playlist)
        throw new playlistStore_1.PlaylistError(404, '播放列表不存在');
    const works = await (0, playlistStore_1.getPlaylistWorks)(username, playlistId);
    (0, normalize_1.default)(works, { dateOnly: true });
    for (const work of works) {
        if (work.addedAt)
            work.addedAt = formatDateTime(work.addedAt);
    }
    res.send({
        playlist: serializePlaylistWithDates(playlist),
        works,
        totalCount: works.length,
    });
}));
router.put('/:id', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.body)('name').optional({ nullable: true }).isString(), (0, express_validator_1.body)('description').optional({ nullable: true }).isString(), asyncHandler(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const playlist = await (0, playlistStore_1.updatePlaylist)(currentUsername(req), Number(req.params.id), {
        name: req.body.name,
        description: req.body.description,
    });
    res.send({ playlist: serializePlaylistWithDates(playlist) });
}));
router.delete('/:id', (0, express_validator_1.param)('id').isInt(), asyncHandler(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const playlistId = Number(req.params.id);
    await (0, playlistStore_1.deletePlaylist)(currentUsername(req), playlistId);
    (0, playlistCover_1.removeAllPlaylistCoverFiles)(playlistId);
    res.send({ message: '删除播放列表成功' });
}));
router.post('/:id/works', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.body)('workIds').isArray(), (0, express_validator_1.body)('workIds.*').isInt(), (0, express_validator_1.body)('workIds').custom((value) => {
    if (!Array.isArray(value))
        return true;
    if (value.length > MAX_ADD_WORKS_PER_REQUEST) {
        throw new Error(`单次最多添加 ${MAX_ADD_WORKS_PER_REQUEST} 个作品`);
    }
    return true;
}), asyncHandler(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const result = await (0, playlistStore_1.addWorksToPlaylist)(currentUsername(req), Number(req.params.id), req.body.workIds.map((id) => Number(id)));
    res.send(result);
}));
router.delete('/:id/works/:workId', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.param)('workId').isInt(), asyncHandler(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const removed = await (0, playlistStore_1.removeWorkFromPlaylist)(currentUsername(req), Number(req.params.id), Number(req.params.workId));
    res.send({ removed });
}));
router.put('/:id/works/order', (0, express_validator_1.param)('id').isInt(), (0, express_validator_1.body)('workIds').isArray(), (0, express_validator_1.body)('workIds.*').isInt(), asyncHandler(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    await (0, playlistStore_1.reorderPlaylistWorks)(currentUsername(req), Number(req.params.id), req.body.workIds.map((id) => Number(id)));
    res.send({ message: '排序成功' });
}));
router.get('/:id/cover', (0, express_validator_1.param)('id').isInt(), asyncHandler(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const coverFile = await (0, playlistStore_1.getPlaylistCover)(currentUsername(req), Number(req.params.id));
    if (!coverFile) {
        res.status(404).send({ error: '没有自定义封面' });
        return;
    }
    const coverPath = (0, playlistCover_1.resolvePlaylistCoverPath)(coverFile);
    if (!fs_1.default.existsSync(coverPath)) {
        res.status(404).send({ error: '封面文件不存在' });
        return;
    }
    res.sendFile(coverPath, (err) => {
        if (err && !res.headersSent) {
            res.status(404).send({ error: '封面文件不存在' });
        }
    });
}));
router.post('/:id/cover', (0, express_validator_1.param)('id').isInt(), uploadCoverMiddleware, asyncHandler(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res)) {
        if (req.file)
            fs_1.default.rmSync(req.file.path, { force: true });
        return;
    }
    const tempPath = req.file?.path;
    let newCoverFile = null;
    try {
        if (!tempPath)
            throw new playlistCover_1.PlaylistCoverError(400, '请选择封面图片');
        const playlistId = Number(req.params.id);
        const username = currentUsername(req);
        const playlist = await (0, playlistStore_1.getPlaylist)(username, playlistId);
        if (!playlist)
            throw new playlistStore_1.PlaylistError(404, '播放列表不存在');
        newCoverFile = await (0, playlistCover_1.savePlaylistCover)(playlistId, tempPath, req.file?.mimetype);
        const { playlist: updated, oldCoverFile } = await (0, playlistStore_1.setPlaylistCover)(username, playlistId, newCoverFile);
        if (oldCoverFile)
            (0, playlistCover_1.removePlaylistCoverFile)(oldCoverFile);
        res.send({ playlist: serializePlaylistWithDates(updated) });
    }
    catch (err) {
        if (newCoverFile)
            (0, playlistCover_1.removePlaylistCoverFile)(newCoverFile);
        sendError(res, err);
    }
    finally {
        if (tempPath)
            fs_1.default.rmSync(tempPath, { force: true });
    }
}));
router.delete('/:id/cover', (0, express_validator_1.param)('id').isInt(), asyncHandler(async (req, res) => {
    if (!(0, validate_1.isValidRequest)(req, res))
        return;
    const username = currentUsername(req);
    const playlistId = Number(req.params.id);
    const playlist = await (0, playlistStore_1.getPlaylist)(username, playlistId);
    if (!playlist)
        throw new playlistStore_1.PlaylistError(404, '播放列表不存在');
    const { playlist: updated } = await (0, playlistStore_1.setPlaylistCover)(username, playlistId, null);
    if (playlist.cover_file)
        (0, playlistCover_1.removePlaylistCoverFile)(playlist.cover_file);
    res.send({ playlist: serializePlaylistWithDates(updated) });
}));
exports.default = router;
