"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.initProviders = initProviders;
exports.tryGetProvider = tryGetProvider;
exports.getProvider = getProvider;
exports.listProviders = listProviders;
exports.resolveWork = resolveWork;
exports.resolveTrackPath = resolveTrackPath;
exports.toRootFolderRelPath = toRootFolderRelPath;
exports.requireLocalRoot = requireLocalRoot;
const path_1 = __importDefault(require("path"));
const config_1 = require("../../config");
const localProvider_1 = require("./localProvider");
const openlistProvider_1 = require("./openlistProvider");
const errors_1 = require("./errors");
const providers = new Map();
function buildProvider(rootFolder) {
    const type = rootFolder.type || 'local';
    if (type === 'local') {
        if (!('path' in rootFolder) || !rootFolder.path) {
            console.error(`[registry] rootFolder "${rootFolder.name}" 缺少 path，已跳过`);
            return null;
        }
        return new localProvider_1.LocalProvider(rootFolder.name, rootFolder.path);
    }
    if (type === 'openlist') {
        if (!('url' in rootFolder) || !rootFolder.url || !rootFolder.basePath) {
            console.error(`[registry] rootFolder "${rootFolder.name}" 缺少 url 或 basePath，已跳过`);
            return null;
        }
        return new openlistProvider_1.OpenListProvider(rootFolder.name, {
            name: rootFolder.name,
            url: rootFolder.url,
            basePath: rootFolder.basePath,
            username: rootFolder.username,
            password: rootFolder.password,
            requestTimeoutMs: rootFolder.requestTimeoutMs,
            rawUrlCacheTtlMs: rootFolder.rawUrlCacheTtlMs,
        });
    }
    console.error(`[registry] rootFolder "${rootFolder.name}" 的 type="${type}" 暂不支持，已跳过`);
    return null;
}
const providerInitFailures = new Map();
async function initProviders() {
    providers.clear();
    providerInitFailures.clear();
    for (const rootFolder of config_1.config.rootFolders || []) {
        const provider = buildProvider(rootFolder);
        if (!provider)
            continue;
        try {
            await provider.init();
            providers.set(provider.name, provider);
        }
        catch (err) {
            providerInitFailures.set(rootFolder.name, err.message);
            console.error(`[registry] 媒体库 "${rootFolder.name}" 初始化失败：${err.message}`);
        }
    }
    console.log(`[registry] 已就绪的媒体库: ${providers.size}/${(config_1.config.rootFolders || []).length} -> ${listProviders().map(p => `${p.name}(${p.kind})`).join(', ') || '(无)'}`);
}
function tryGetProvider(name) {
    return providers.get(name) || null;
}
function getProvider(name) {
    const provider = providers.get(name);
    if (provider)
        return provider;
    const initError = providerInitFailures.get(name);
    if (initError) {
        throw new errors_1.RootFolderNotFoundError(`${name}（该媒体库初始化失败：${initError}）`);
    }
    throw new errors_1.RootFolderNotFoundError(name);
}
function listProviders() {
    return Array.from(providers.values());
}
function resolveWork(work) {
    const provider = getProvider(work.root_folder);
    return {
        provider,
        rootFolderName: work.root_folder,
        workRelPath: (0, localProvider_1.toPosixPath)(work.dir || ''),
        writable: provider.writable,
    };
}
function resolveTrackPath(loc, track) {
    return path_1.default.posix.join(loc.workRelPath, track.subtitle || '', track.title);
}
function toRootFolderRelPath(loc, trackRelPath) {
    return path_1.default.posix.join(loc.workRelPath, trackRelPath || '');
}
function requireLocalRoot(loc, feature) {
    if (!loc.writable) {
        throw new errors_1.UnsupportedOnRemoteError(feature, loc.rootFolderName);
    }
    const localPath = loc.provider.getLocalPath(loc.workRelPath);
    if (!localPath) {
        throw new errors_1.UnsupportedOnRemoteError(feature, loc.rootFolderName);
    }
    return localPath;
}
