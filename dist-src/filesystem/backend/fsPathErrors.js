"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizePathErrorCode = normalizePathErrorCode;
exports.createFsError = createFsError;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const fsPromises = fs_1.default.promises;
async function normalizePathErrorCode(code, absPath) {
    if (code !== 'ENOENT')
        return code;
    let current = path_1.default.dirname(path_1.default.resolve(absPath));
    for (;;) {
        try {
            const st = await fsPromises.stat(current);
            return st.isDirectory() ? 'ENOENT' : 'ENOTDIR';
        }
        catch {
        }
        const parent = path_1.default.dirname(current);
        if (parent === current)
            return 'ENOENT';
        current = parent;
    }
}
function createFsError(code, absPath) {
    const err = new Error(`${code}: not a directory, stat '${absPath}'`);
    err.code = code;
    err.path = absPath;
    err.syscall = 'stat';
    return err;
}
