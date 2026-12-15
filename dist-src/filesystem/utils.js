"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.supportedImageExtList = exports.supportedSubtitleExtList = exports.supportedMediaExtList = exports.saveCoverImageToDisk = exports.toTree = exports.getTrackList = void 0;
exports.isContainLyric = isContainLyric;
exports.getAudioFileDuration = getAudioFileDuration;
exports.syncWorkTracks = syncWorkTracks;
exports.consumeWorkScanNeeded = consumeWorkScanNeeded;
exports.getTrackBySeq = getTrackBySeq;
exports.naturalSortTree = naturalSortTree;
exports.getFolderList = getFolderList;
exports.deleteCoverImageFromDisk = deleteCoverImageFromDisk;
exports.scrapeWorkMemoLight = scrapeWorkMemoLight;
exports.scanWorkDurations = scanWorkDurations;
exports.migrateDurationsFromMemo = migrateDurationsFromMemo;
exports.tracksMissingDuration = tracksMissingDuration;
exports.rowsMissingDuration = rowsMissingDuration;
exports.fixGBKShiftJISEncodingBug = fixGBKShiftJISEncodingBug;
exports.audioLyricMatchLevel = audioLyricMatchLevel;
exports.ensureIsJsonObject = ensureIsJsonObject;
exports.parseWorkMemo = parseWorkMemo;
exports.formatSeconds = formatSeconds;
exports.getCoverPath = getCoverPath;
exports.getMaxAudioFileFolderForExtensions = getMaxAudioFileFolderForExtensions;
exports.assignImportantPathFlag = assignImportantPathFlag;
exports.genUniqueRandomName = genUniqueRandomName;
exports.ensureDir = ensureDir;
exports.parseSafeInt = parseSafeInt;
exports.asleep = asleep;
exports.formatBytes = formatBytes;
exports.isWorkFolderName = isWorkFolderName;
exports.matchWorkCode = matchWorkCode;
exports.tryMatchWorkCodeFromTopPath = tryMatchWorkCodeFromTopPath;
exports.scanFolderToLocation = scanFolderToLocation;
const fs_1 = __importDefault(require("fs"));
const fsPromises = fs_1.default.promises;
const path_1 = __importDefault(require("path"));
const iconv_lite_1 = __importDefault(require("iconv-lite"));
const natural_orderby_1 = require("natural-orderby");
const url_1 = require("../routes/utils/url");
const config_1 = require("../config");
const natural_compare_lite_1 = __importDefault(require("natural-compare-lite"));
const crypto_1 = __importDefault(require("crypto"));
const supportedMediaExtList = ['.mp3', '.ogg', '.opus', '.wav', '.aac', '.flac', '.webm', '.mp4', '.m4a', '.mka', '.aiff', '.avi'];
exports.supportedMediaExtList = supportedMediaExtList;
const supportedSubtitleExtList = ['.lrc', '.srt', '.ass', ".vtt"];
exports.supportedSubtitleExtList = supportedSubtitleExtList;
const supportedImageExtList = ['.jpg', '.jpeg', '.png', '.webp'];
exports.supportedImageExtList = supportedImageExtList;
const limit_promise_1 = __importDefault(require("limit-promise"));
const util_1 = __importDefault(require("util"));
const idConverter_1 = require("./idConverter");
const child_process_1 = __importDefault(require("child_process"));
const execFile = util_1.default.promisify(child_process_1.default.execFile);
const sourceUserAgent_1 = require("./backend/sourceUserAgent");
const trackStore_1 = require("../database/trackStore");
const audioCache_1 = require("./audioCache");
function toMemoKey(workRelPath, fileRelPath) {
    return path_1.default.posix.relative(workRelPath, fileRelPath);
}
function scanFolderToLocation(folder) {
    return {
        provider: folder.provider,
        rootFolderName: folder.rootFolderName,
        workRelPath: folder.relativePath,
        writable: folder.provider.writable,
    };
}
async function getAudioFileDuration(source) {
    const userAgent = (0, sourceUserAgent_1.getSourceUserAgent)(source);
    try {
        const { stdout } = await execFile('ffprobe', [
            "-v",
            "error",
            ...(userAgent ? ["-user_agent", userAgent] : []),
            "-show_entries",
            "format=duration",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            source,
        ]);
        const durationSecs = parseFloat(stdout);
        return durationSecs;
    }
    catch (err) {
        console.error(`get duration failed, source = ${source}${userAgent ? `, user_agent = ${userAgent}` : ''}`, err);
    }
    return NaN;
}
async function isContainLyric(loc) {
    console.log("isContainLyric check dir: ", loc.rootFolderName + '/' + loc.workRelPath);
    let lyricFileCount = 0;
    for await (const entry of loc.provider.listRecursive(loc.workRelPath)) {
        const ext = path_1.default.extname(entry.name).toLocaleLowerCase();
        if (supportedSubtitleExtList.includes(ext)) {
            lyricFileCount++;
        }
    }
    console.log("isContainLyric check all files lenth = ", lyricFileCount);
    return lyricFileCount > 0;
}
async function scrapeWorkMemoLight(loc) {
    return { memo: { isContainLyric: await isContainLyric(loc) } };
}
async function migrateDurationsFromMemo(workId, oldMemo) {
    const memoMtime = (oldMemo && oldMemo.mtime) || {};
    const memoDuration = (oldMemo && oldMemo.duration) || {};
    if (Object.keys(memoDuration).length === 0)
        return 0;
    const rows = await (0, trackStore_1.getTrackRows)(workId);
    let migrated = 0;
    for (const row of rows) {
        if (row.duration !== null && row.duration !== undefined)
            continue;
        if (!supportedMediaExtList.includes(row.ext))
            continue;
        const duration = memoDuration[row.rel_path];
        if (duration === undefined)
            continue;
        const mtime = Math.round(Number(row.mtime));
        if (Number(memoMtime[row.rel_path]) !== mtime)
            continue;
        await (0, trackStore_1.updateTrackDuration)(row.id, Number(duration), mtime);
        migrated++;
    }
    return migrated;
}
async function scanWorkDurations(loc, rows, concurrency = 1, onProgress) {
    const targets = [];
    for (const row of rows) {
        if (!supportedMediaExtList.includes(row.ext))
            continue;
        if (row.duration !== null && row.duration !== undefined)
            continue;
        if (Number(row.duration_probe_mtime) === Math.round(Number(row.mtime)))
            continue;
        targets.push(row);
    }
    const progress = { total: targets.length, done: 0, succeeded: 0, failed: 0, currentFile: null };
    onProgress?.({ ...progress });
    const results = new Array(targets.length).fill(null);
    const limitP = new limit_promise_1.default(Math.max(1, concurrency));
    await Promise.all(targets.map((row, index) => limitP.call(async () => {
        const mtime = Math.round(Number(row.mtime));
        progress.currentFile = row.rel_path;
        onProgress?.({ ...progress });
        console.log(`[DurationScan] 探测时长: ${row.rel_path}, mtime: ${mtime}`);
        let duration;
        try {
            const source = await loc.provider.resolveSource(path_1.default.posix.join(loc.workRelPath, row.rel_path));
            const probed = await getAudioFileDuration(source);
            if (!isNaN(probed) && typeof probed === 'number')
                duration = probed;
        }
        catch (err) {
            console.error(`[DurationScan] 探测失败: ${row.rel_path}`, err);
        }
        results[index] = { id: row.id, mtime, duration };
        progress.done++;
        if (duration !== undefined)
            progress.succeeded++;
        else
            progress.failed++;
        onProgress?.({ ...progress });
    })));
    progress.currentFile = null;
    onProgress?.({ ...progress });
    let succeeded = 0;
    let failed = 0;
    for (const item of results) {
        if (!item)
            continue;
        if (item.duration !== undefined) {
            await (0, trackStore_1.updateTrackDuration)(item.id, item.duration, item.mtime);
            succeeded++;
        }
        else {
            await (0, trackStore_1.updateTrackDuration)(item.id, null, item.mtime);
            failed++;
        }
    }
    return { scanned: targets.length, succeeded, failed };
}
function tracksMissingDuration(tracks) {
    return tracks.some((track) => supportedMediaExtList.includes(track.ext) && track.duration === undefined);
}
function rowsMissingDuration(rows) {
    return rows.some((row) => supportedMediaExtList.includes(row.ext) && (row.duration === null || row.duration === undefined));
}
function classifyWorkFileType(ext) {
    if (supportedMediaExtList.includes(ext))
        return 'audio';
    if (supportedImageExtList.includes(ext))
        return 'image';
    if (supportedSubtitleExtList.includes(ext) || ext === '.txt')
        return 'text';
    if (ext === '.pdf')
        return 'unknown';
    return null;
}
async function listWorkFileEntries(loc, statMissing = true) {
    const items = [];
    for await (const entry of loc.provider.listRecursive(loc.workRelPath)) {
        const ext = path_1.default.extname(entry.name).toLowerCase();
        const fileType = classifyWorkFileType(ext);
        if (!fileType)
            continue;
        const relPath = toMemoKey(loc.workRelPath, entry.relPath);
        const dirName = path_1.default.posix.dirname(relPath);
        let size = entry.size || 0;
        let mtime = entry.mtimeMs > 0 ? Math.round(entry.mtimeMs) : 0;
        if (statMissing && size === 0 && mtime === 0) {
            try {
                const st = await loc.provider.stat(entry.relPath);
                if (st) {
                    size = st.size || 0;
                    mtime = st.mtimeMs > 0 ? Math.round(st.mtimeMs) : 0;
                }
            }
            catch { }
        }
        items.push({
            relPath,
            title: entry.name,
            subtitle: dirName === '.' ? null : dirName,
            ext,
            fileType,
            size,
            mtime,
        });
    }
    return (0, natural_orderby_1.orderBy)(items, [(v) => v.subtitle, (v) => v.title, (v) => v.ext]);
}
function toNewTrackRow(e) {
    return { rel_path: e.relPath, ext: e.ext, file_type: e.fileType, size: e.size, mtime: e.mtime };
}
const workTrackLocks = new Map();
function withWorkTrackLock(id, fn) {
    const prev = workTrackLocks.get(id) ?? Promise.resolve();
    const run = prev.then(() => fn(), () => fn());
    workTrackLocks.set(id, run.then(() => { }).catch(() => { }));
    return run;
}
const workScanNeeded = new Set();
function consumeWorkScanNeeded(id) {
    return workScanNeeded.delete(id);
}
async function seedWorkTracksUnlocked(id, loc) {
    const entries = await listWorkFileEntries(loc);
    await (0, trackStore_1.allocateAndInsert)(id, entries.map(toNewTrackRow));
}
async function syncWorkTracks(id, loc) {
    await withWorkTrackLock(id, () => syncWorkTracksUnlocked(id, loc, true));
}
async function syncWorkTracksUnlocked(id, loc, statMissing) {
    const entries = await listWorkFileEntries(loc, statMissing);
    const existing = await (0, trackStore_1.getTrackRows)(id);
    if (existing.length === 0) {
        await (0, trackStore_1.allocateAndInsert)(id, entries.map(toNewTrackRow));
        return entries.length > 0;
    }
    const entryByRel = new Map(entries.map((e) => [e.relPath, e]));
    const existingByRel = new Map(existing.map((r) => [r.rel_path, r]));
    const toAdd = [];
    for (const e of entries) {
        if (!existingByRel.has(e.relPath))
            toAdd.push(toNewTrackRow(e));
    }
    const toDelete = [];
    for (const r of existing) {
        if (!entryByRel.has(r.rel_path))
            toDelete.push({ id: r.id, seq: Number(r.seq) });
    }
    if (statMissing) {
        for (const e of entries) {
            const r = existingByRel.get(e.relPath);
            if (!r)
                continue;
            const contentChanged = Number(r.size) !== e.size || Math.round(Number(r.mtime)) !== e.mtime;
            if (contentChanged || r.ext !== e.ext || r.file_type !== e.fileType) {
                await (0, trackStore_1.updateTrackFileMeta)(r.id, { ext: e.ext, file_type: e.fileType, size: e.size, mtime: e.mtime }, contentChanged);
            }
        }
    }
    if (toAdd.length > 0)
        await (0, trackStore_1.allocateAndInsert)(id, toAdd);
    if (toDelete.length > 0) {
        await (0, trackStore_1.deleteTrackRows)(toDelete.map((r) => r.id));
        for (const r of toDelete)
            (0, audioCache_1.deleteTrackCacheFiles)(config_1.config.audioCacheFolderDir, id, r.seq);
    }
    return toAdd.length > 0 || toDelete.length > 0;
}
const getTrackList = async function (id, loc, options) {
    try {
        let rows = await (0, trackStore_1.getTrackRows)(id);
        if (rows.length === 0 && loc) {
            await withWorkTrackLock(id, async () => {
                const current = await (0, trackStore_1.getTrackRows)(id);
                if (current.length === 0)
                    await seedWorkTracksUnlocked(id, loc);
            });
            rows = await (0, trackStore_1.getTrackRows)(id);
        }
        else if (loc && options && options.sync) {
            const changed = await withWorkTrackLock(id, () => syncWorkTracksUnlocked(id, loc, false));
            if (changed)
                workScanNeeded.add(Number(id));
            rows = await (0, trackStore_1.getTrackRows)(id);
        }
        return rows.map((row) => {
            const dirName = path_1.default.posix.dirname(row.rel_path);
            const track = {
                title: path_1.default.posix.basename(row.rel_path),
                subtitle: dirName === '.' ? null : dirName,
                hash: (0, trackStore_1.makeTrackHash)(id, Number(row.seq)),
                seq: Number(row.seq),
                relPath: row.rel_path,
                ext: row.ext,
                duration: undefined,
            };
            if (supportedMediaExtList.includes(track.ext) && row.duration !== null && row.duration !== undefined) {
                track.duration = Number(row.duration);
            }
            return track;
        });
    }
    catch (err) {
        console.log('getTrackList error = ', err);
        throw new Error(`Failed to get tracklist from disk: ${err}`);
    }
};
exports.getTrackList = getTrackList;
function getTrackBySeq(tracks, seqOrHash) {
    const raw = String(seqOrHash ?? '');
    const seqPart = raw.includes('/') ? raw.split('/').pop() : raw;
    const seq = Number(seqPart);
    if (!Number.isFinite(seq))
        return undefined;
    return tracks.find((t) => Number(t.seq) === seq);
}
function splitPathFolders(path) {
    return path ? path.split(/\/|\\/) : [];
}
const toTree = (tracks, workTitle, workDir, rootFolderName) => {
    const tree = [];
    tracks.forEach((track) => {
        let fatherFolder = tree;
        let parentRel = '';
        const folderList = splitPathFolders(track.subtitle);
        folderList.forEach((folderName) => {
            const folderRel = path_1.default.posix.join(parentRel, folderName);
            const index = fatherFolder.findIndex(item => item.type === 'folder' && item.title === folderName);
            if (index === -1) {
                fatherFolder.push({
                    type: 'folder',
                    title: folderName,
                    relPath: folderRel,
                    children: []
                });
            }
            fatherFolder = fatherFolder.find(item => item.type === 'folder' && item.title === folderName).children;
            parentRel = folderRel;
        });
    });
    tracks.forEach((track) => {
        let fatherFolder = tree;
        const folderList = splitPathFolders(track.subtitle);
        folderList.forEach((folderName) => {
            fatherFolder = fatherFolder.find(item => item.type === 'folder' && item.title === folderName).children;
        });
        let offloadStreamUrl = (0, url_1.joinFragments)(config_1.config.offloadStreamPath, rootFolderName, workDir, track.subtitle || '', track.title);
        let offloadDownloadUrl = (0, url_1.joinFragments)(config_1.config.offloadDownloadPath, rootFolderName, workDir, track.subtitle || '', track.title);
        if (process.platform === 'win32') {
            offloadStreamUrl = offloadStreamUrl.replace(/\\/g, '/');
            offloadDownloadUrl = offloadDownloadUrl.replace(/\\/g, '/');
        }
        const textBaseUrl = '/api/media/stream/';
        const mediaStreamBaseUrl = '/api/media/stream/';
        const mediaDownloadBaseUrl = '/api/media/download/';
        const textStreamBaseUrl = textBaseUrl + track.hash;
        const textDownloadBaseUrl = config_1.config.offloadMedia ? offloadDownloadUrl : mediaDownloadBaseUrl + track.hash;
        const mediaStreamUrl = config_1.config.offloadMedia ? offloadStreamUrl : mediaStreamBaseUrl + track.hash;
        const mediaDownloadUrl = config_1.config.offloadMedia ? offloadDownloadUrl : mediaDownloadBaseUrl + track.hash;
        if (track.ext === '.txt' || track.ext === '.lrc' || track.ext === '.srt' || track.ext === '.ass' || track.ext === '.vtt') {
            fatherFolder.push({
                type: 'text',
                hash: track.hash,
                title: track.title,
                subtitle: track.subtitle,
                relPath: track.relPath,
                workTitle,
                mediaStreamUrl: textStreamBaseUrl,
                mediaDownloadUrl: textDownloadBaseUrl
            });
        }
        else if (track.ext === '.jpg' || track.ext === '.jpeg' || track.ext === '.png' || track.ext === '.webp') {
            fatherFolder.push({
                type: 'image',
                hash: track.hash,
                title: track.title,
                subtitle: track.subtitle,
                relPath: track.relPath,
                workTitle,
                mediaStreamUrl,
                mediaDownloadUrl
            });
        }
        else if (track.ext === '.pdf') {
            fatherFolder.push({
                type: 'other',
                hash: track.hash,
                title: track.title,
                subtitle: track.subtitle,
                relPath: track.relPath,
                workTitle,
                mediaStreamUrl,
                mediaDownloadUrl
            });
        }
        else {
            fatherFolder.push({
                type: 'audio',
                hash: track.hash,
                title: track.title,
                subtitle: track.subtitle,
                relPath: track.relPath,
                duration: track.duration,
                workTitle,
                mediaStreamUrl,
                mediaDownloadUrl
            });
        }
    });
    return tree;
};
exports.toTree = toTree;
function fullWidthToHalfWidth(str) {
    return str.replace(/[\uFF10-\uFF19]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0));
}
function naturalSortTree(tree) {
    const folders = tree.filter((item) => item.type === 'folder');
    const files = tree.filter((item) => item.type !== 'folder');
    function naturalSortItem(itemA, itemB) {
        return (0, natural_compare_lite_1.default)(fullWidthToHalfWidth(itemA.title), fullWidthToHalfWidth(itemB.title));
    }
    folders.sort(naturalSortItem);
    files.sort(naturalSortItem);
    folders.forEach((item) => naturalSortTree(item.children));
    tree.splice(0, tree.length, ...folders, ...files);
}
function getMaxAudioFileFolderForExtensions(tree, importantOption) {
    if (importantOption == 'off') {
        return [];
    }
    const arr = importantOption.split(':', 2);
    if (arr.length != 2) {
        console.error("重要文件夹配置项无效，配置不全：", importantOption);
        return [];
    }
    const mode = arr[0];
    if (!['time', 'count'].includes(mode)) {
        console.error("重要文件夹配置项模式异常：", importantOption);
        return [];
    }
    let fileRegex = null;
    try {
        fileRegex = RegExp(arr[1], 'i');
    }
    catch (e) {
        console.error("重要文件夹配置正则匹配创建失败，", importantOption, e);
        return [];
    }
    const keyMetric = (fileItem) => {
        if (fileRegex.test(path_1.default.join(fileItem.subtitle || "", fileItem.title).replaceAll('\\', '/'))) {
            if (mode == 'count')
                return 1;
            else if (mode == 'time') {
                return fileItem.duration || 1;
            }
        }
        return 0;
    };
    const [pathArr] = getMaxAudioFileFolder(tree, keyMetric);
    return pathArr;
}
function getMaxAudioFileFolder(tree, keyMetric) {
    let returnPathArr = [];
    let localMetric = 0;
    for (const item of tree.filter((item) => item.type != 'folder')) {
        localMetric += keyMetric(item);
    }
    let maxCount = localMetric;
    for (const subFolderTree of tree.filter((item) => item.type == 'folder')) {
        if (!subFolderTree.children)
            break;
        const [subTreePathArr, subCount] = getMaxAudioFileFolder(subFolderTree.children, keyMetric);
        if (subCount > maxCount) {
            returnPathArr = [subFolderTree.title, ...subTreePathArr];
            maxCount = subCount;
        }
    }
    return [returnPathArr, maxCount];
}
function assignImportantPathFlag(tree, importantPathArr) {
    if (importantPathArr.length <= 0)
        return;
    for (const subTree of tree.filter((item) => item.type == 'folder')) {
        if (subTree.title == importantPathArr[0]) {
            subTree.important = true;
            assignImportantPathFlag(subTree.children, importantPathArr.slice(1));
        }
    }
}
const fixRegex = /^([a-zA-Z]{2})(\d*)$/;
function tryNormalizeCode(rawCode) {
    const result = fixRegex.exec(rawCode);
    if (!result)
        throw new Error(`${rawCode} is not a valide code for dlsite`);
    let type = result[1];
    let digits = result[2];
    if (digits.length < 6) {
        while (digits.length < 6) {
            digits = "0".concat(digits);
        }
    }
    else if (6 < digits.length && digits.length < 8) {
        while (digits.length < 8) {
            digits = "0".concat(digits);
        }
    }
    const returnCode = `${type}${digits}`;
    console.log("normalize ", rawCode, " to ", returnCode);
    return returnCode;
}
const codeRegex = /((RJ|BJ|VJ|CC)\d+)/i;
function isWorkFolderName(folderName) {
    return codeRegex.test(folderName);
}
function matchWorkCode(folderName) {
    const match = folderName.match(codeRegex);
    return match ? match[1].toUpperCase() : null;
}
function tryMatchWorkCodeFromTopPath(relativePath) {
    const parts = relativePath.split('/');
    for (const part of parts) {
        if (isWorkFolderName(part)) {
            const code = matchWorkCode(part);
            const codeIndex = parts.indexOf(part);
            const codeFolderPath = parts.slice(0, codeIndex + 1).join('/');
            return { code, codeFolderPath };
        }
    }
    return null;
}
async function* getFolderList(provider, current = '', depth = 0) {
    const entries = await provider.list(current);
    for (const entry of entries) {
        if (!entry.isDir)
            continue;
        if (isWorkFolderName(entry.name)) {
            yield {
                provider,
                relativePath: entry.relPath,
                rootFolderName: provider.name,
                code: tryNormalizeCode(matchWorkCode(entry.name).toUpperCase())
            };
        }
        else if (depth + 1 < config_1.config.scannerMaxRecursionDepth) {
            yield* getFolderList(provider, entry.relPath, depth + 1);
        }
    }
}
function deleteCoverImageFromDisk(rjcode) {
    const types = ['main', 'sam', '240x240', '360x360'];
    types.forEach(type => {
        fs_1.default.rmSync(path_1.default.join(config_1.config.coverFolderDir, `${rjcode}_img_${type}.jpg`), { force: true });
    });
}
const saveCoverImageToDisk = (buffer, rjcode, type) => new Promise((resolve, reject) => {
    try {
        if (!fs_1.default.existsSync(config_1.config.coverFolderDir)) {
            fs_1.default.mkdirSync(config_1.config.coverFolderDir, { recursive: true });
        }
        const filePath = path_1.default.join(config_1.config.coverFolderDir, `${rjcode}_img_${type}.jpg`);
        fs_1.default.writeFile(filePath, buffer, (err) => {
            if (err) {
                reject(err);
            }
            else {
                resolve();
            }
        });
    }
    catch (err) {
        reject(err);
    }
});
exports.saveCoverImageToDisk = saveCoverImageToDisk;
async function fixGBKShiftJISEncodingBug(workDir) {
    const subItems = await fsPromises.readdir(workDir);
    for (let item of subItems) {
        const absItem = path_1.default.join(workDir, item);
        const stat = fs_1.default.lstatSync(absItem);
        if (stat.isDirectory()) {
            await fixGBKShiftJISEncodingBug(absItem);
        }
        const buf = iconv_lite_1.default.encode(item, 'gbk');
        const newName = iconv_lite_1.default.decode(buf, 'shift-jis');
        if (newName === item) {
            continue;
        }
        await fsPromises.rename(absItem, path_1.default.join(workDir, newName));
    }
}
function editDistance(s1, s2) {
    s1 = s1.toLowerCase();
    s2 = s2.toLowerCase();
    var costs = [];
    for (var i = 0; i <= s1.length; i++) {
        var lastValue = i;
        for (var j = 0; j <= s2.length; j++) {
            if (i == 0)
                costs[j] = j;
            else {
                if (j > 0) {
                    var newValue = costs[j - 1];
                    if (s1.charAt(i - 1) != s2.charAt(j - 1))
                        newValue = Math.min(Math.min(newValue, lastValue), costs[j]) + 1;
                    costs[j - 1] = lastValue;
                    lastValue = newValue;
                }
            }
        }
        if (i > 0)
            costs[s2.length] = lastValue;
    }
    return costs[s2.length];
}
function similarity(s1, s2) {
    let longer = s1;
    let shorter = s2;
    if (s1.length < s2.length) {
        longer = s2;
        shorter = s1;
    }
    const longerLength = longer.length;
    if (longerLength == 0) {
        return [1.0, 0];
    }
    const ed = editDistance(longer, shorter);
    return [(longerLength - ed) / parseFloat(String(longerLength)), ed];
}
function bidirectionSimilarity(s1, s2) {
    let longer = s1;
    let shorter = s2;
    if (s1.length < s2.length) {
        longer = s2;
        shorter = s1;
    }
    const longerLength = longer.length;
    const shorterLength = shorter.length;
    if (longerLength == 0) {
        return 1.0;
    }
    const buf = Array(longerLength).fill(0);
    for (let i = 0; i < shorterLength; ++i) {
        if (longer[i] == shorter[i])
            buf[i]++;
        if (longer[longerLength - i - 1] == shorter[shorterLength - i - 1])
            buf[longerLength - i]++;
    }
    const samePortion = buf.reduce((acc, x) => acc + (x == 0 ? 0 : 1), 0);
    const value = samePortion / shorterLength;
    return value;
}
function audioLyricMatchLevel(audioName, lyricName) {
    if (audioName === lyricName)
        return 0;
    else if (audioName.includes(lyricName))
        return 1;
    const opposition = /(あり|なし)/g, oppositionPlaceholder = "<o><p><o>";
    if (audioName.replace(opposition, oppositionPlaceholder) === lyricName.replace(opposition, oppositionPlaceholder)) {
        return 1;
    }
    const digitDetector = /\d/g;
    if (digitDetector.test(audioName) && digitDetector.test(lyricName) && audioName.replace(digitDetector, "") === lyricName.replace(digitDetector, "")) {
        return -1;
    }
    const [sim, ed] = similarity(audioName, lyricName);
    if (audioName.length == lyricName.length && ed <= 2) {
        return -1;
    }
    if (sim > 0.8)
        return 2;
    else if (bidirectionSimilarity(audioName, lyricName) > 0.9)
        return 3;
    return -1;
}
function ensureIsJsonObject(stringOrObject) {
    if (typeof (stringOrObject) === "string") {
        return JSON.parse(stringOrObject);
    }
    return stringOrObject;
}
function parseWorkMemo(raw) {
    if (raw === null || raw === undefined)
        return {};
    const parsed = ensureIsJsonObject(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}
function formatSeconds(seconds, showMillis = false) {
    const hours = Math.floor(seconds / 3600);
    const h = `${hours}`;
    const m = `${Math.floor(seconds / 60) % 60}`.padStart(2, "0");
    const s = `${Math.floor(seconds) % 60}`.padStart(2, "0");
    let ms = Math.floor(seconds * 1000) % 1000;
    let mss = showMillis ? "." + `${ms}`.padStart(3, "0") : "";
    return hours === 0
        ? m + ":" + s + mss
        : h + ":" + m + ":" + s + mss;
}
function getCoverPath(workId, type, currentUsing = true) {
    const rjcode = (0, idConverter_1.idNumberToCode)(workId);
    const usingTag = currentUsing ? "" : "_origin";
    return path_1.default.join(config_1.config.coverFolderDir, `${rjcode}_img_${type}${usingTag}.jpg`);
}
function ensureDir(dirPath) {
    if (!fs_1.default.existsSync(dirPath)) {
        try {
            fs_1.default.mkdirSync(dirPath, { recursive: true });
        }
        catch (err) {
            console.error("ensureDir failed: ", err);
            return false;
        }
    }
    return true;
}
function genUniqueRandomName() {
    return `${crypto_1.default.randomBytes(6).toString('hex')}_${Date.now()}`;
}
function parseSafeInt(strOrAnyThing, defaultValue = 0) {
    if (typeof (strOrAnyThing) !== 'string') {
        return defaultValue;
    }
    try {
        return parseInt(strOrAnyThing);
    }
    catch {
        return defaultValue;
    }
}
async function asleep(ms) {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}
function formatBytes(bytes, decimals = 0) {
    if (bytes === 0)
        return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(decimals)) + ' ' + sizes[i];
}
