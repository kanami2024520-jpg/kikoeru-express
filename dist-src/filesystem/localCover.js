"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveLocalWorkCover = resolveLocalWorkCover;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = __importDefault(require("crypto"));
const child_process_1 = require("child_process");
const config_1 = require("../config");
const db_1 = require("../database/db");
const idConverter_1 = require("./idConverter");
const MAX_SCAN_DEPTH = 4;
const MAX_SCAN_FILES = 5000;
const RESOLVE_TTL_MS = 60_000;
const MAX_COVER_DIMENSION = 2048;
const COVER_KEYWORDS = [
    '封面', 'cover', '表紙', 'パッケージ', 'ジャケット', '主封面', 'メインカバー',
];
const HIGHRES_KEYWORDS = [
    '高画质', '高画質', '高分辨率', '高解像度', '原寸', '无损', '無損', '高清晰',
    'highres', 'high_res', 'hires',
];
const EXCLUDE_KEYWORDS = [
    '差分', 'sample', 'サンプル', '壁纸', '壁紙', '图标', 'アイコン', 'sns',
    '曲目', 'tracklist', '列表', '角色', 'キャラ', '立ち絵', '立绘',
];
const IMAGE_EXTENSIONS = {
    '.png': 3,
    '.jpg': 2,
    '.jpeg': 2,
    '.webp': 1,
    '.bmp': 0,
};
const resolveCache = new Map();
const buildPromises = new Map();
function lower(value) {
    return value.toLowerCase();
}
function scoreCandidate(filePath, depth, size, mtimeMs) {
    const base = lower(path_1.default.basename(filePath));
    const ext = path_1.default.extname(base);
    const extensionRank = IMAGE_EXTENSIONS[ext];
    if (extensionRank === undefined)
        return null;
    const hasCoverKeyword = COVER_KEYWORDS.some((k) => base.includes(lower(k)));
    if (!hasCoverKeyword)
        return null;
    if (EXCLUDE_KEYWORDS.some((k) => base.includes(lower(k))))
        return null;
    let keywordScore = 100;
    if (HIGHRES_KEYWORDS.some((k) => base.includes(lower(k))))
        keywordScore += 20;
    if (base.includes(lower('主封面')) || base.includes(lower('main')))
        keywordScore += 5;
    if (base.startsWith(lower('封面')) || base.startsWith(lower('cover')))
        keywordScore += 5;
    return { filePath, mtimeMs, size, depth, keywordScore, extensionRank };
}
function compareCandidates(a, b) {
    if (a.extensionRank !== b.extensionRank)
        return b.extensionRank - a.extensionRank;
    if (a.keywordScore !== b.keywordScore)
        return b.keywordScore - a.keywordScore;
    if (a.depth !== b.depth)
        return a.depth - b.depth;
    if (a.size !== b.size)
        return b.size - a.size;
    return a.filePath.localeCompare(b.filePath);
}
function scanWorkFolder(workDir) {
    let scanned = 0;
    let best = null;
    const walk = (dir, depth) => {
        if (depth > MAX_SCAN_DEPTH || scanned >= MAX_SCAN_FILES)
            return;
        let entries;
        try {
            entries = fs_1.default.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
            if (scanned >= MAX_SCAN_FILES)
                return;
            if (entry.name.startsWith('.'))
                continue;
            const fullPath = path_1.default.join(dir, entry.name);
            if (entry.isSymbolicLink())
                continue;
            if (entry.isDirectory()) {
                walk(fullPath, depth + 1);
                continue;
            }
            if (!entry.isFile())
                continue;
            scanned++;
            const ext = path_1.default.extname(entry.name).toLowerCase();
            if (IMAGE_EXTENSIONS[ext] === undefined)
                continue;
            let stat;
            try {
                stat = fs_1.default.statSync(fullPath);
            }
            catch {
                continue;
            }
            if (!stat.isFile() || stat.size <= 0)
                continue;
            const candidate = scoreCandidate(fullPath, depth, stat.size, stat.mtimeMs);
            if (candidate != null && (best == null || compareCandidates(candidate, best) < 0)) {
                best = candidate;
            }
        }
    };
    walk(workDir, 0);
    return best;
}
async function resolveCandidate(workId) {
    const cached = resolveCache.get(workId);
    const now = Date.now();
    if (cached != null && cached.expiresAt > now) {
        if (cached.candidate == null)
            return null;
        try {
            const stat = fs_1.default.statSync(cached.candidate.filePath);
            if (stat.isFile() && stat.mtimeMs === cached.sourceMtimeMs && stat.size === cached.sourceSize) {
                return cached.candidate;
            }
        }
        catch {
        }
    }
    let work;
    try {
        work = await (0, db_1.knex)('t_work')
            .where({ id: workId })
            .first('root_folder', 'dir');
    }
    catch {
        work = undefined;
    }
    if (!work || !work.root_folder || !work.dir) {
        resolveCache.set(workId, { expiresAt: now + RESOLVE_TTL_MS, candidate: null });
        return null;
    }
    const rootFolder = config_1.config.rootFolders.find((rf) => rf.name === work.root_folder);
    const rootFolderPath = rootFolder != null && 'path' in rootFolder
        ? rootFolder.path
        : undefined;
    if (!rootFolderPath) {
        resolveCache.set(workId, { expiresAt: now + RESOLVE_TTL_MS, candidate: null });
        return null;
    }
    const rootPath = path_1.default.resolve(rootFolderPath);
    const workDir = path_1.default.resolve(rootPath, work.dir);
    if (workDir !== rootPath && !workDir.startsWith(rootPath + path_1.default.sep)) {
        resolveCache.set(workId, { expiresAt: now + RESOLVE_TTL_MS, candidate: null });
        return null;
    }
    let isDir = false;
    try {
        isDir = fs_1.default.statSync(workDir).isDirectory();
    }
    catch {
        isDir = false;
    }
    if (!isDir) {
        resolveCache.set(workId, { expiresAt: now + RESOLVE_TTL_MS, candidate: null });
        return null;
    }
    const candidate = scanWorkFolder(workDir);
    resolveCache.set(workId, {
        expiresAt: now + RESOLVE_TTL_MS,
        candidate,
        sourceMtimeMs: candidate?.mtimeMs,
        sourceSize: candidate?.size,
    });
    return candidate;
}
function coverCacheDir() {
    return path_1.default.join(config_1.config.coverFolderDir, '.local_cache');
}
function runFfmpeg(input, output) {
    return new Promise((resolve, reject) => {
        const scaleFilter = `scale=w='min(iw,${MAX_COVER_DIMENSION})':h='min(ih,${MAX_COVER_DIMENSION})':force_original_aspect_ratio=decrease`;
        const child = (0, child_process_1.spawn)('ffmpeg', [
            '-hide_banner', '-loglevel', 'error', '-y',
            '-i', input,
            '-vf', scaleFilter,
            '-frames:v', '1',
            '-q:v', '2',
            output,
        ], { stdio: ['ignore', 'ignore', 'pipe'] });
        let stderr = '';
        const timer = setTimeout(() => {
            try {
                child.kill('SIGKILL');
            }
            catch { }
            reject(new Error('ffmpeg cover resize timeout'));
        }, 60000);
        child.stderr?.on('data', (chunk) => {
            stderr += String(chunk);
            if (stderr.length > 4000)
                stderr = stderr.slice(-4000);
        });
        child.on('error', (err) => {
            clearTimeout(timer);
            reject(err);
        });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (code === 0)
                resolve();
            else
                reject(new Error(`ffmpeg exited with ${code}: ${stderr.trim()}`));
        });
    });
}
async function buildOrReuseCachedCover(workId, candidate) {
    const rjcode = (0, idConverter_1.idNumberToCode)(workId);
    const dir = coverCacheDir();
    const sourceHash = crypto_1.default.createHash('sha1').update(candidate.filePath).digest('hex').slice(0, 10);
    const output = path_1.default.join(dir, `${rjcode}_local_${Math.round(candidate.mtimeMs)}_${candidate.size}_${sourceHash}.jpg`);
    if (fs_1.default.existsSync(output))
        return output;
    const pending = buildPromises.get(output);
    if (pending != null)
        return pending;
    const task = (async () => {
        try {
            fs_1.default.mkdirSync(dir, { recursive: true });
            const temp = `${output}.${process.pid}.${Date.now()}.tmp.jpg`;
            try {
                await runFfmpeg(candidate.filePath, temp);
                if (!fs_1.default.existsSync(temp) || fs_1.default.statSync(temp).size <= 0) {
                    throw new Error('ffmpeg produced empty cover');
                }
                fs_1.default.renameSync(temp, output);
            }
            catch (err) {
                try {
                    fs_1.default.rmSync(temp, { force: true });
                }
                catch { }
                console.warn(`[localCover] 生成高清缓存封面失败 ${rjcode}:`, err);
                return null;
            }
            try {
                const prefix = `${rjcode}_local_`;
                for (const name of fs_1.default.readdirSync(dir)) {
                    if (name.startsWith(prefix) && name !== path_1.default.basename(output)) {
                        try {
                            fs_1.default.rmSync(path_1.default.join(dir, name), { force: true });
                        }
                        catch { }
                    }
                }
            }
            catch { }
            return output;
        }
        finally {
            buildPromises.delete(output);
        }
    })();
    buildPromises.set(output, task);
    return task;
}
async function resolveLocalWorkCover(workId) {
    try {
        const candidate = await resolveCandidate(workId);
        if (candidate == null)
            return null;
        const cached = await buildOrReuseCachedCover(workId, candidate);
        if (cached != null)
            return cached;
        if (fs_1.default.existsSync(candidate.filePath))
            return candidate.filePath;
        return null;
    }
    catch (err) {
        console.warn(`[localCover] 解析作品 ${workId} 封面失败:`, err);
        return null;
    }
}
