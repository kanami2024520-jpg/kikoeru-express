"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.RemoteAuthError = exports.RootFolderNotFoundError = exports.UnsupportedOnRemoteError = void 0;
class UnsupportedOnRemoteError extends Error {
    constructor(feature, rootFolderName) {
        super(`媒体库 "${rootFolderName}" 为远程只读媒体库，不支持该操作：${feature}`);
        this.name = 'UnsupportedOnRemoteError';
        this.feature = feature;
        this.rootFolderName = rootFolderName;
    }
}
exports.UnsupportedOnRemoteError = UnsupportedOnRemoteError;
class RootFolderNotFoundError extends Error {
    constructor(rootFolderName) {
        super(`找不到对应的 rootFolder: ${rootFolderName}，请尝试重启服务器或重新扫描.`);
        this.name = 'RootFolderNotFoundError';
    }
}
exports.RootFolderNotFoundError = RootFolderNotFoundError;
class RemoteAuthError extends Error {
    constructor(rootFolderName, detail) {
        super(`远程媒体库 "${rootFolderName}" 鉴权失败：${detail}`);
        this.name = 'RemoteAuthError';
    }
}
exports.RemoteAuthError = RemoteAuthError;
