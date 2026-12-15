"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.workCacheDir = workCacheDir;
exports.transcodeDir = transcodeDir;
exports.transcodeTempDir = transcodeTempDir;
exports.waveformDir = waveformDir;
exports.genTranscodeOutputPath = genTranscodeOutputPath;
exports.genTranscodeTempOutputPath = genTranscodeTempOutputPath;
exports.genWaveformPath = genWaveformPath;
exports.relativeWaveformPath = relativeWaveformPath;
exports.deleteTrackCacheFiles = deleteTrackCacheFiles;
exports.deleteOldTranscodeFiles = deleteOldTranscodeFiles;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const crypto_1 = __importDefault(require("crypto"));
function workCacheDir(audioCacheFolderDir, workId) {
    return path_1.default.join(audioCacheFolderDir, String(workId));
}
function transcodeDir(audioCacheFolderDir, workId) {
    return path_1.default.join(workCacheDir(audioCacheFolderDir, workId), 'transcode');
}
function transcodeTempDir(audioCacheFolderDir, workId) {
    return path_1.default.join(transcodeDir(audioCacheFolderDir, workId), 'temp');
}
function waveformDir(audioCacheFolderDir, workId) {
    return path_1.default.join(workCacheDir(audioCacheFolderDir, workId), 'waveform');
}
function genTranscodeOutputPath(audioCacheFolderDir, workId, seq, bitRate) {
    return path_1.default.join(transcodeDir(audioCacheFolderDir, workId), seq + '_' + bitRate + '.m4a');
}
function genTranscodeTempOutputPath(audioCacheFolderDir, workId) {
    const name = crypto_1.default.randomBytes(6).toString('hex') + '_' + Date.now() + '.m4a';
    return path_1.default.join(transcodeTempDir(audioCacheFolderDir, workId), name);
}
function genWaveformPath(audioCacheFolderDir, workId, seq) {
    return path_1.default.join(waveformDir(audioCacheFolderDir, workId), seq + '.kwav');
}
function relativeWaveformPath(workId, seq) {
    return path_1.default.posix.join(String(workId), 'waveform', seq + '.kwav');
}
function deleteTrackCacheFiles(audioCacheFolderDir, workId, seq) {
    const wf = genWaveformPath(audioCacheFolderDir, workId, seq);
    try {
        fs_1.default.rmSync(wf, { force: true });
    }
    catch { }
    try {
        fs_1.default.rmSync(wf + '.tmp', { force: true });
    }
    catch { }
    const tdir = transcodeDir(audioCacheFolderDir, workId);
    const prefix = seq + '_';
    let files;
    try {
        files = fs_1.default.readdirSync(tdir);
    }
    catch {
        return;
    }
    for (const name of files) {
        if (name.startsWith(prefix) && name.endsWith('.m4a')) {
            try {
                fs_1.default.rmSync(path_1.default.join(tdir, name), { force: true });
            }
            catch { }
        }
    }
}
function deleteOldTranscodeFiles(audioCacheFolderDir, maxFiles) {
    console.warn('清理转码缓存, maxFiles = ' + maxFiles + ', root = ' + audioCacheFolderDir);
    let workDirs;
    try {
        workDirs = fs_1.default.readdirSync(audioCacheFolderDir);
    }
    catch {
        return;
    }
    const entries = [];
    for (const work of workDirs) {
        const dir = path_1.default.join(audioCacheFolderDir, work, 'transcode');
        let files;
        try {
            files = fs_1.default.readdirSync(dir);
        }
        catch {
            continue;
        }
        for (const f of files) {
            const fullPath = path_1.default.join(dir, f);
            try {
                const st = fs_1.default.statSync(fullPath);
                if (st.isFile())
                    entries.push({ fullPath, atimeMs: st.atimeMs });
            }
            catch { }
        }
    }
    entries.sort((a, b) => a.atimeMs - b.atimeMs);
    const toDelete = Math.max(0, entries.length - maxFiles);
    for (let i = 0; i < toDelete; i++) {
        try {
            fs_1.default.unlinkSync(entries[i].fullPath);
            console.log('Deleted transcode file:', entries[i].fullPath);
        }
        catch (err) {
            console.log('Deleted transcode file failed:', entries[i].fullPath, err);
        }
    }
}
