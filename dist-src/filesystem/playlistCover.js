"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PlaylistCoverError = exports.COVER_ASPECT_RATIO_TOLERANCE = exports.COVER_ASPECT_RATIO = exports.MAX_PLAYLIST_COVER_BYTES = void 0;
exports.getPlaylistCoverDir = getPlaylistCoverDir;
exports.resolvePlaylistCoverPath = resolvePlaylistCoverPath;
exports.probeImageDimensions = probeImageDimensions;
exports.assertCoverAspectRatio = assertCoverAspectRatio;
exports.savePlaylistCover = savePlaylistCover;
exports.removePlaylistCoverFile = removePlaylistCoverFile;
exports.removeAllPlaylistCoverFiles = removeAllPlaylistCoverFiles;
const crypto_1 = __importDefault(require("crypto"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const util_1 = __importDefault(require("util"));
const child_process_1 = __importDefault(require("child_process"));
const config_1 = require("../config");
const execFile = util_1.default.promisify(child_process_1.default.execFile);
exports.MAX_PLAYLIST_COVER_BYTES = 5 * 1024 * 1024;
exports.COVER_ASPECT_RATIO = 4 / 3;
exports.COVER_ASPECT_RATIO_TOLERANCE = 0.02;
const COVER_SUBDIR = 'playlists';
const ALLOWED_MIME_TYPES = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
};
class PlaylistCoverError extends Error {
    constructor(status, message) {
        super(message);
        this.name = 'PlaylistCoverError';
        this.status = status;
    }
}
exports.PlaylistCoverError = PlaylistCoverError;
function coverRootDir() {
    return path_1.default.resolve(config_1.config.coverFolderDir);
}
function getPlaylistCoverDir() {
    return path_1.default.join(coverRootDir(), COVER_SUBDIR);
}
function resolvePlaylistCoverPath(coverFile) {
    const root = coverRootDir();
    if (!coverFile || !coverFile.startsWith(COVER_SUBDIR + '/')) {
        throw new PlaylistCoverError(400, '封面路径非法');
    }
    const target = path_1.default.resolve(root, coverFile);
    if (!target.startsWith(root + path_1.default.sep)) {
        throw new PlaylistCoverError(400, '封面路径非法');
    }
    return target;
}
async function probeImageDimensions(filePath) {
    let stdout;
    try {
        ({ stdout } = await execFile('ffprobe', [
            '-v', 'error',
            '-select_streams', 'v:0',
            '-show_entries', 'stream=width,height',
            '-of', 'json',
            filePath,
        ]));
    }
    catch {
        throw new PlaylistCoverError(400, '无法解析封面图片');
    }
    let parsed;
    try {
        parsed = JSON.parse(stdout);
    }
    catch {
        throw new PlaylistCoverError(400, '无法解析封面图片');
    }
    const stream = parsed.streams && parsed.streams[0];
    const width = Number(stream?.width);
    const height = Number(stream?.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
        throw new PlaylistCoverError(400, '无法解析封面图片');
    }
    return { width, height };
}
function assertCoverAspectRatio(width, height) {
    const ratio = width / height;
    if (Math.abs(ratio - exports.COVER_ASPECT_RATIO) > exports.COVER_ASPECT_RATIO_TOLERANCE) {
        throw new PlaylistCoverError(400, '封面比例必须为 4:3');
    }
}
async function savePlaylistCover(playlistId, tempFilePath, mimeType) {
    const ext = mimeType ? ALLOWED_MIME_TYPES[mimeType] : undefined;
    if (!ext) {
        throw new PlaylistCoverError(400, '封面只支持 JPEG/PNG/WebP');
    }
    const { width, height } = await probeImageDimensions(tempFilePath);
    assertCoverAspectRatio(width, height);
    const dir = getPlaylistCoverDir();
    fs_1.default.mkdirSync(dir, { recursive: true });
    const suffix = crypto_1.default.randomBytes(4).toString('hex');
    const filename = `playlist_${playlistId}_${Date.now()}_${suffix}${ext}`;
    const target = path_1.default.join(dir, filename);
    fs_1.default.copyFileSync(tempFilePath, target);
    return path_1.default.posix.join(COVER_SUBDIR, filename);
}
function removePlaylistCoverFile(coverFile) {
    if (!coverFile)
        return;
    try {
        fs_1.default.rmSync(resolvePlaylistCoverPath(coverFile), { force: true });
    }
    catch (err) {
        console.warn('删除播放列表封面失败:', coverFile, err);
    }
}
function removeAllPlaylistCoverFiles(playlistId) {
    const dir = getPlaylistCoverDir();
    if (!fs_1.default.existsSync(dir))
        return;
    const prefix = `playlist_${playlistId}_`;
    for (const name of fs_1.default.readdirSync(dir)) {
        if (name.startsWith(prefix)) {
            try {
                fs_1.default.rmSync(path_1.default.join(dir, name), { force: true });
            }
            catch (err) {
                console.warn('删除播放列表封面失败:', name, err);
            }
        }
    }
}
