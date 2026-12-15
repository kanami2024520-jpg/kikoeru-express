"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.LocalProvider = void 0;
exports.toPosixPath = toPosixPath;
exports.normalizeName = normalizeName;
const fs_1 = __importDefault(require("fs"));
const fsPromises = fs_1.default.promises;
const path_1 = __importDefault(require("path"));
const recursive_readdir_1 = __importDefault(require("recursive-readdir"));
const minimatch_1 = __importDefault(require("minimatch"));
const config_1 = require("../../config");
const errors_1 = require("./errors");
const fsPathErrors_1 = require("./fsPathErrors");
function toPosixPath(p) {
    return p.split(path_1.default.sep).join('/');
}
function normalizeName(name) {
    return name.normalize('NFC');
}
const RENAME_RETRY_TIMES = 3;
const RENAME_RETRY_DELAY_MS = 100;
const DIR_NAME_CACHE_MAX = 1024;
const EMPTY_DIR_NAME_MAP = new Map();
async function renameWithRetry(from, to) {
    for (let attempt = 0;; attempt += 1) {
        try {
            await fsPromises.rename(from, to);
            return;
        }
        catch (err) {
            const code = err.code;
            const transient = code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
            if (!transient || attempt >= RENAME_RETRY_TIMES)
                throw err;
            await new Promise((resolve) => setTimeout(resolve, RENAME_RETRY_DELAY_MS));
        }
    }
}
class LocalProvider {
    constructor(name, rootPath, options = {}) {
        this.name = name;
        this.rootPath = rootPath;
        this.kind = 'local';
        this.writable = true;
        this.dirNameCache = new Map();
        this.dirNameCacheMax = options.dirNameCacheMax && options.dirNameCacheMax > 0
            ? Math.floor(options.dirNameCacheMax)
            : DIR_NAME_CACHE_MAX;
    }
    async init() {
        if (!fs_1.default.existsSync(this.rootPath) || !fs_1.default.statSync(this.rootPath).isDirectory()) {
            throw new errors_1.RootFolderNotFoundError(this.name);
        }
        this.dirNameCache.clear();
    }
    async dispose() {
        this.dirNameCache.clear();
    }
    buildDirNameMap(rawNames) {
        const map = new Map();
        for (const rawName of rawNames) {
            const nfcName = rawName.normalize('NFC');
            if (nfcName !== rawName)
                map.set(nfcName, rawName);
        }
        return map;
    }
    setDirNameMap(rawDir, map) {
        this.dirNameCache.delete(rawDir);
        this.dirNameCache.set(rawDir, map);
        while (this.dirNameCache.size > this.dirNameCacheMax) {
            const oldest = this.dirNameCache.keys().next().value;
            if (oldest === undefined)
                break;
            this.dirNameCache.delete(oldest);
        }
    }
    getDirNameMap(rawDir) {
        const cached = this.dirNameCache.get(rawDir);
        if (cached)
            return cached;
        try {
            const names = fs_1.default.readdirSync(rawDir);
            const map = this.buildDirNameMap(names);
            this.setDirNameMap(rawDir, map);
            return map;
        }
        catch {
            return EMPTY_DIR_NAME_MAP;
        }
    }
    refreshDirNameMap(rawDir, rawNames) {
        this.setDirNameMap(rawDir, this.buildDirNameMap(rawNames));
    }
    invalidateDirNameMap(rawDir) {
        this.dirNameCache.delete(rawDir);
    }
    invalidateDirNameMapsUnder(rawRoot) {
        this.dirNameCache.delete(rawRoot);
        const prefix = rawRoot.endsWith(path_1.default.sep) ? rawRoot : rawRoot + path_1.default.sep;
        for (const rawDir of this.dirNameCache.keys()) {
            if (rawDir.startsWith(prefix))
                this.dirNameCache.delete(rawDir);
        }
    }
    abs(relPath) {
        if (!relPath)
            return this.rootPath;
        const normalizedRel = path_1.default.sep === '\\' ? relPath.replace(/\\/g, '/') : relPath;
        let rawPath = this.rootPath;
        for (const segment of normalizedRel.split('/')) {
            if (!segment)
                continue;
            if (segment === '.')
                continue;
            if (segment === '..') {
                rawPath = path_1.default.join(rawPath, segment);
                continue;
            }
            const nfcSegment = segment.normalize('NFC');
            if (nfcSegment !== segment) {
                rawPath = path_1.default.join(rawPath, segment);
                continue;
            }
            const rawName = this.getDirNameMap(rawPath).get(nfcSegment) || nfcSegment;
            rawPath = path_1.default.join(rawPath, rawName);
        }
        return rawPath;
    }
    async stat(relPath) {
        const absPath = this.abs(relPath);
        try {
            const st = await fsPromises.stat(absPath);
            return { isDir: st.isDirectory(), size: st.size, mtimeMs: st.mtimeMs };
        }
        catch (err) {
            const code = await (0, fsPathErrors_1.normalizePathErrorCode)(err.code, absPath);
            if (code === 'ENOENT')
                return null;
            if (code === 'ENOTDIR')
                throw (0, fsPathErrors_1.createFsError)('ENOTDIR', absPath);
            throw err;
        }
    }
    async exists(relPath) {
        return (await this.stat(relPath)) !== null;
    }
    async list(relPath) {
        const absDir = this.abs(relPath);
        const names = await fsPromises.readdir(absDir);
        this.refreshDirNameMap(absDir, names);
        const entries = [];
        for (const name of names) {
            const absChild = path_1.default.join(absDir, name);
            let st;
            try {
                st = await fsPromises.stat(absChild);
            }
            catch (err) {
                if (err.code === 'EPERM') {
                    if (err.path && !err.path.endsWith('System Volume Information')) {
                        console.error(` ! 无法访问 ${err.path}`);
                    }
                    continue;
                }
                if (err.code === 'ENOENT')
                    continue;
                throw err;
            }
            const rel = relPath ? `${relPath}/${name}` : name;
            entries.push({
                name: normalizeName(name),
                relPath: normalizeName(toPosixPath(rel)),
                isDir: st.isDirectory(),
                size: st.size,
                mtimeMs: st.mtimeMs,
            });
        }
        return entries;
    }
    async *listRecursive(relPath = '') {
        const rawRoot = this.abs(relPath);
        this.invalidateDirNameMapsUnder(rawRoot);
        const files = await (0, recursive_readdir_1.default)(rawRoot);
        for (const file of files) {
            const rel = toPosixPath(path_1.default.relative(this.rootPath, file));
            if (this.isExcluded(rel))
                continue;
            yield {
                name: normalizeName(path_1.default.basename(file)),
                relPath: normalizeName(rel),
                isDir: false,
                size: 0,
                mtimeMs: 0,
            };
        }
    }
    isExcluded(relPath) {
        const globs = config_1.config.excludeFolderGlobs;
        if (!globs || globs.length === 0)
            return false;
        const absPath = this.abs(relPath);
        return globs.some((rule) => (0, minimatch_1.default)(relPath, rule) || (0, minimatch_1.default)(absPath, rule));
    }
    async readFile(relPath) {
        return fsPromises.readFile(this.abs(relPath));
    }
    async resolveMedia(relPath, _mode) {
        return { type: 'local', path: this.abs(relPath) };
    }
    async resolveSource(relPath) {
        return this.abs(relPath);
    }
    async rename(oldRel, newRel) {
        const from = this.abs(oldRel);
        const to = this.abs(newRel);
        if (from === to)
            return;
        await renameWithRetry(from, to);
        this.invalidateDirNameMap(path_1.default.dirname(from));
        this.invalidateDirNameMap(path_1.default.dirname(to));
    }
    getLocalPath(relPath) {
        return this.abs(relPath);
    }
}
exports.LocalProvider = LocalProvider;
