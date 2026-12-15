"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.OpenListProvider = void 0;
const axios_1 = __importDefault(require("axios"));
const path_1 = __importDefault(require("path"));
const minimatch_1 = __importDefault(require("minimatch"));
const config_1 = require("../../config");
const errors_1 = require("./errors");
const localProvider_1 = require("./localProvider");
const sourceUserAgent_1 = require("./sourceUserAgent");
const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_RAW_URL_TTL_MS = 60 * 60 * 1000;
const EXTERNAL_URL_TTL_MS = 5 * 60 * 1000;
const NAME_MAP_TTL_MS = 5 * 60 * 1000;
const MAX_CONCURRENCY = 8;
const PAGE_SIZE = 200;
class Semaphore {
    constructor(limit) {
        this.limit = limit;
        this.active = 0;
        this.queue = [];
    }
    async run(fn) {
        if (this.active >= this.limit) {
            await new Promise((resolve) => this.queue.push(resolve));
        }
        this.active++;
        try {
            return await fn();
        }
        finally {
            this.active--;
            const next = this.queue.shift();
            if (next)
                next();
        }
    }
}
function parseTime(value) {
    if (typeof value !== 'string' || !value)
        return 0;
    const t = Date.parse(value);
    return isNaN(t) ? 0 : t;
}
function joinPosix(...parts) {
    return path_1.default.posix.join(...parts.filter((p) => p !== undefined && p !== null && p !== ''));
}
class OpenListProvider {
    constructor(name, options) {
        this.name = name;
        this.kind = 'openlist';
        this.writable = false;
        this.semaphore = new Semaphore(MAX_CONCURRENCY);
        this.token = null;
        this.nameMaps = new Map();
        this.urlCache = new Map();
        this.baseUrl = (options.url || '').replace(/\/+$/, '');
        const base = options.basePath || '/';
        this.basePath = base.startsWith('/') ? base.replace(/\/+$/, '') || '/' : '/' + base.replace(/\/+$/, '');
        this.username = options.username || '';
        this.password = options.password || '';
        this.timeoutMs = options.requestTimeoutMs && options.requestTimeoutMs > 0 ? options.requestTimeoutMs : DEFAULT_TIMEOUT_MS;
        this.rawUrlTtlMs = options.rawUrlCacheTtlMs && options.rawUrlCacheTtlMs > 0 ? options.rawUrlCacheTtlMs : DEFAULT_RAW_URL_TTL_MS;
    }
    async init() {
        this.token = null;
        this.nameMaps.clear();
        this.urlCache.clear();
        await this.login();
        const info = await this.apiGet(this.basePath, true);
        if (!info) {
            throw new errors_1.RootFolderNotFoundError(this.name);
        }
    }
    async dispose() {
        this.token = null;
        this.nameMaps.clear();
        this.urlCache.clear();
    }
    async stat(relPath) {
        const raw = await this.toRawPath(relPath);
        const info = await this.apiGet(raw, true);
        if (!info)
            return null;
        return {
            isDir: !!info.is_dir,
            size: typeof info.size === 'number' ? info.size : 0,
            mtimeMs: parseTime(info.modified),
        };
    }
    async exists(relPath) {
        return (await this.stat(relPath)) !== null;
    }
    async list(relPath) {
        const rawDir = await this.toRawPath(relPath);
        const content = await this.apiList(rawDir);
        this.cacheNameMap(rawDir, content);
        const entries = content.map((item) => {
            const rel = relPath ? `${relPath}/${item.name}` : item.name;
            return {
                name: (0, localProvider_1.normalizeName)(item.name),
                relPath: (0, localProvider_1.normalizeName)(rel),
                isDir: !!item.is_dir,
                size: typeof item.size === 'number' ? item.size : 0,
                mtimeMs: parseTime(item.modified),
            };
        });
        return entries.sort((a, b) => {
            if (a.isDir !== b.isDir)
                return a.isDir ? -1 : 1;
            return a.name.localeCompare(b.name, undefined, { numeric: true });
        });
    }
    async *listRecursive(relPath = '') {
        const stack = [relPath];
        while (stack.length > 0) {
            const dir = stack.pop();
            const entries = await this.list(dir);
            for (const entry of entries) {
                if (entry.isDir) {
                    stack.push(entry.relPath);
                }
                else if (!this.isExcluded(entry.relPath)) {
                    yield entry;
                }
            }
        }
    }
    async readFile(relPath) {
        const url = await this.resolveSource(relPath);
        const headers = {};
        const userAgent = (0, sourceUserAgent_1.getSourceUserAgent)(url);
        if (userAgent) {
            headers['User-Agent'] = userAgent;
        }
        const res = await this.semaphore.run(() => axios_1.default.get(url, {
            responseType: 'arraybuffer',
            timeout: this.timeoutMs,
            headers,
        }));
        return Buffer.from(res.data);
    }
    async resolveMedia(relPath, _mode) {
        return { type: 'redirect', url: await this.resolveSource(relPath) };
    }
    async resolveSource(relPath) {
        const cached = this.urlCache.get(relPath);
        if (cached && Date.now() < cached.expiresAt) {
            return cached.url;
        }
        const raw = await this.toRawPath(relPath);
        const info = await this.apiGet(raw, false);
        const url = info && info.raw_url;
        if (!url) {
            throw new Error(`OpenList 未返回直链: ${relPath}`);
        }
        this.urlCache.set(relPath, { url, expiresAt: Date.now() + this.ttlForUrl(url) });
        return url;
    }
    ttlForUrl(url) {
        try {
            const host = new URL(url).host;
            if (host === new URL(this.baseUrl).host) {
                return this.rawUrlTtlMs;
            }
            return Math.min(this.rawUrlTtlMs, EXTERNAL_URL_TTL_MS);
        }
        catch {
            return Math.min(this.rawUrlTtlMs, EXTERNAL_URL_TTL_MS);
        }
    }
    async rename(oldRel, newRel) {
        const rawOld = await this.toRawPath(oldRel);
        const newName = path_1.default.posix.basename(newRel);
        if (!newName)
            throw new Error(`非法的目标名称: ${newRel}`);
        await this.request('POST', '/api/fs/rename', { path: rawOld, name: newName });
        this.nameMaps.clear();
        this.urlCache.clear();
    }
    getLocalPath(_relPath) {
        return null;
    }
    async login() {
        let res;
        try {
            res = await axios_1.default.post(`${this.baseUrl}/api/auth/login`, {
                username: this.username,
                password: this.password,
            }, { timeout: this.timeoutMs });
        }
        catch (err) {
            throw new errors_1.RemoteAuthError(this.name, err.message);
        }
        const body = res.data;
        const token = body && body.data && body.data.token;
        if (!token) {
            throw new errors_1.RemoteAuthError(this.name, (body && body.message) || '登录未返回 token');
        }
        this.token = token;
        return token;
    }
    async getToken() {
        if (this.token)
            return this.token;
        return this.login();
    }
    async request(method, apiPath, data, allowNotFound = false, retried = false) {
        const token = await this.getToken();
        let body;
        try {
            const res = await this.semaphore.run(() => axios_1.default.request({
                method,
                url: this.baseUrl + apiPath,
                data,
                headers: { 'Content-Type': 'application/json', Authorization: token },
                timeout: this.timeoutMs,
                validateStatus: () => true,
            }));
            body = res.data;
        }
        catch (err) {
            throw new Error(`OpenList 请求失败 (${apiPath}): ${err.message}`);
        }
        if (!body || typeof body.code !== 'number') {
            throw new Error(`OpenList 返回了非预期格式 (${apiPath})`);
        }
        if (body.code === 200) {
            return body.data;
        }
        if (body.code === 401) {
            if (!retried) {
                this.token = null;
                return this.request(method, apiPath, data, allowNotFound, true);
            }
            throw new errors_1.RemoteAuthError(this.name, body.message || 'token 失效且重登失败');
        }
        if (allowNotFound && this.isNotFound(body)) {
            return null;
        }
        throw new Error(`OpenList 接口错误 (${apiPath}, code=${body.code}): ${body.message}`);
    }
    isNotFound(body) {
        if (body.code === 404)
            return true;
        const msg = (body.message || '').toLowerCase();
        return msg.includes('not found') || msg.includes('object not found');
    }
    async apiList(rawDir) {
        const collected = [];
        let page = 1;
        for (;;) {
            const data = await this.request('POST', '/api/fs/list', { path: rawDir, page, per_page: PAGE_SIZE, refresh: false });
            const content = (data && data.content) || [];
            collected.push(...content);
            if (content.length < PAGE_SIZE)
                break;
            page++;
            if (page > 1000)
                break;
        }
        return collected;
    }
    async apiGet(rawPath, allowNotFound) {
        return this.request('POST', '/api/fs/get', { path: rawPath }, allowNotFound);
    }
    cacheNameMap(rawDir, content) {
        const map = new Map();
        for (const item of content) {
            map.set((0, localProvider_1.normalizeName)(item.name), item.name);
        }
        this.nameMaps.set(rawDir, { map, at: Date.now() });
        return map;
    }
    async getNameMap(rawDir) {
        const cached = this.nameMaps.get(rawDir);
        if (cached && Date.now() - cached.at < NAME_MAP_TTL_MS) {
            return cached.map;
        }
        const content = await this.apiList(rawDir);
        return this.cacheNameMap(rawDir, content);
    }
    async toRawPath(relPath) {
        const segments = (relPath || '').split('/').filter(Boolean);
        if (segments.length === 0)
            return this.basePath;
        let raw = this.basePath;
        for (const segment of segments) {
            const map = await this.getNameMap(raw);
            const rawName = map.get(segment) || segment;
            raw = joinPosix(raw, rawName);
        }
        return raw;
    }
    isExcluded(relPath) {
        const globs = config_1.config.excludeFolderGlobs;
        if (!globs || globs.length === 0)
            return false;
        return globs.some((rule) => (0, minimatch_1.default)(relPath, rule));
    }
}
exports.OpenListProvider = OpenListProvider;
