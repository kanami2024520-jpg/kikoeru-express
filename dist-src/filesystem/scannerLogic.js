"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.COVER_TYPES = void 0;
exports.uniqueFolderListSeparate = uniqueFolderListSeparate;
exports.partitionScanFolders = partitionScanFolders;
exports.resolveCleanupScope = resolveCleanupScope;
exports.buildCleanupQuery = buildCleanupQuery;
exports.getLostCoverTypes = getLostCoverTypes;
exports.resolveCoverResult = resolveCoverResult;
exports.resolveProcessFolderResult = resolveProcessFolderResult;
exports.buildCustomInitMeta = buildCustomInitMeta;
exports.computeRenamedCustomPath = computeRenamedCustomPath;
exports.resolveUpdateScrapeMode = resolveUpdateScrapeMode;
exports.findUnavailableSelectedProviders = findUnavailableSelectedProviders;
exports.resolveCoverScanDecision = resolveCoverScanDecision;
exports.shouldRunFixVA = shouldRunFixVA;
exports.formatScanSummary = formatScanSummary;
exports.formatUpdateSummary = formatUpdateSummary;
exports.formatCoverScanSummary = formatCoverScanSummary;
exports.formatCleanupSummary = formatCleanupSummary;
const path_1 = require("path");
const fs_1 = require("fs");
function uniqueFolderListSeparate(arr) {
    const uniqueList = [];
    const duplicateSet = {};
    for (let i = 0; i < arr.length; i++) {
        for (let j = i + 1; j < arr.length; j++) {
            if (arr[i].code === arr[j].code) {
                duplicateSet[arr[i].code] = duplicateSet[arr[i].code] || [];
                duplicateSet[arr[i].code].push(arr[i]);
                ++i;
            }
        }
        uniqueList.push(arr[i]);
    }
    return {
        uniqueList,
        duplicateSet,
    };
}
function partitionScanFolders(folderList, isCustom) {
    const customCodeFolder = [];
    const dlsiteCodeFolder = [];
    for (const folder of folderList) {
        if (isCustom(folder.code))
            customCodeFolder.push(folder);
        else
            dlsiteCodeFolder.push(folder);
    }
    return { customCodeFolder, dlsiteCodeFolder };
}
function resolveCleanupScope(input) {
    const scopedRootFolders = input.allRootFolders
        ? input.configuredRootFolders
        : input.selectedRootFolders;
    let mode;
    if (!scopedRootFolders.length && !input.includeOrphanWorks) {
        mode = 'none';
    }
    else if (!scopedRootFolders.length) {
        mode = 'orphans';
    }
    else {
        mode = 'scoped';
    }
    return {
        scopedRootFolders,
        configuredRootFolders: input.configuredRootFolders,
        includeOrphanWorks: input.includeOrphanWorks,
        mode,
    };
}
function buildCleanupQuery(trx, scope) {
    const query = trx('t_work').select('id', 'root_folder', 'dir');
    if (scope.mode === 'none') {
        return query.whereRaw('1 = 0');
    }
    if (scope.mode === 'orphans') {
        return query.whereNotIn('root_folder', scope.configuredRootFolders);
    }
    return query.where((builder) => {
        builder.whereIn('root_folder', scope.scopedRootFolders);
        if (scope.includeOrphanWorks) {
            builder.orWhereNotIn('root_folder', scope.configuredRootFolders);
        }
    });
}
exports.COVER_TYPES = ['main', 'sam', '240x240'];
function getLostCoverTypes(rjcode, coverFolderDir, exists = fs_1.existsSync) {
    return exports.COVER_TYPES.filter((type) => !exists((0, path_1.join)(coverFolderDir, `${rjcode}_img_${type}.jpg`)));
}
function resolveCoverResult(types, successTypes) {
    const hasPrimaryType = types.includes('main') || types.includes('240x240');
    return hasPrimaryType
        ? (successTypes.includes('main') || successTypes.includes('240x240') ? 'added' : 'failed')
        : (successTypes.length > 0 ? 'added' : 'failed');
}
function resolveProcessFolderResult(coverResult, existed) {
    switch (coverResult) {
        case 'skipped':
            return existed ? 'skipped' : 'added';
        case 'added':
            return 'added';
        case 'failed':
        default:
            return 'failed';
    }
}
function replaceCustomCode(name, replacement) {
    return name.replace(/CC\d{6,}/g, replacement);
}
function buildCustomInitMeta(input) {
    const { workRelPath, rootFolderName, hasLyric, id, defaultVA } = input;
    return {
        "tags": [],
        "vas": [
            defaultVA,
        ],
        "title": replaceCustomCode(path_1.posix.basename(workRelPath), ''),
        "circle": {
            "id": 0,
            "name": "自定义社团",
        },
        rootFolderName,
        dir: workRelPath,
        lyric_status: hasLyric ? "local" : "",
        "nsfw": true,
        "release": "2025-01-01",
        "id": id,
        "dl_count": 0,
        "rate_average_2dp": 0,
        "rate_count": 0,
        "rate_count_detail": [],
        "review_count": 0,
        "price": 100,
        "original_work_id": id,
        "translation_lang": null,
        "rank": [],
        code: "",
    };
}
function computeRenamedCustomPath(workRelPath, rjcode) {
    const basename = path_1.posix.basename(workRelPath);
    const newBasename = replaceCustomCode(basename, rjcode);
    const newWorkRelPath = path_1.posix.join(path_1.posix.dirname(workRelPath), newBasename);
    return { basename, newBasename, newWorkRelPath };
}
function resolveUpdateScrapeMode(options = {}) {
    return (options.includeVA || options.includeTags || options.includeNSFW || options.refreshAll)
        ? 'full'
        : 'dynamic';
}
function findUnavailableSelectedProviders(selectedRootFolders, readyProviders) {
    const ready = new Set(readyProviders.map((provider) => provider.name));
    return selectedRootFolders.filter((name) => !ready.has(name));
}
function resolveCoverScanDecision(isCustomMeta, lostCoverTypes) {
    if (isCustomMeta)
        return 'skip-custom';
    if (!lostCoverTypes.length)
        return 'skip-complete';
    return 'process';
}
function shouldRunFixVA(lockPresent, fixVA) {
    return lockPresent && !!fixVA;
}
function formatScanSummary(counts) {
    return counts.updated
        ? `扫描完成: 更新 ${counts.updated} 个，新增 ${counts.added} 个，跳过 ${counts.skipped} 个，失败 ${counts.failed} 个.`
        : `扫描完成: 新增 ${counts.added} 个，跳过 ${counts.skipped} 个，失败 ${counts.failed} 个.`;
}
function formatUpdateSummary(counts) {
    return `扫描完成: 更新 ${counts.updated} 个，失败 ${counts.failed} 个.`;
}
function formatCoverScanSummary(counts) {
    return `扫描完成: 补齐 ${counts.added} 个，跳过 ${counts.skipped} 个，失败 ${counts.failed} 个.`;
}
function formatCleanupSummary(counts) {
    return `清理完成: 移除 ${counts.removed} 个，保留 ${counts.kept} 个，失败 ${counts.failed} 个.`;
}
