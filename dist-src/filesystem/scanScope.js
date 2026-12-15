"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SCAN_ALL_ROOT_FOLDERS_ENV = exports.SCAN_INCLUDE_ORPHANS_ENV = exports.SCAN_ROOT_FOLDERS_ENV = void 0;
exports.parseIncludeOrphanWorks = parseIncludeOrphanWorks;
exports.includeOrphanWorksFromEnv = includeOrphanWorksFromEnv;
exports.allRootFoldersFromEnv = allRootFoldersFromEnv;
exports.parseScanRootFolders = parseScanRootFolders;
exports.parseScanScopePayload = parseScanScopePayload;
exports.scanRootFoldersFromEnv = scanRootFoldersFromEnv;
exports.isRootFolderSelected = isRootFolderSelected;
exports.filterByScanScope = filterByScanScope;
exports.applyRootFolderFilter = applyRootFolderFilter;
exports.describeScanScope = describeScanScope;
exports.SCAN_ROOT_FOLDERS_ENV = 'KIKOERU_SCAN_ROOT_FOLDERS';
exports.SCAN_INCLUDE_ORPHANS_ENV = 'KIKOERU_SCAN_INCLUDE_ORPHANS';
exports.SCAN_ALL_ROOT_FOLDERS_ENV = 'KIKOERU_SCAN_ALL_ROOT_FOLDERS';
function parseIncludeOrphanWorks(raw) {
    if (typeof raw === 'boolean')
        return raw;
    if (typeof raw === 'string')
        return raw === '1' || raw.toLowerCase() === 'true';
    return false;
}
function includeOrphanWorksFromEnv() {
    return parseIncludeOrphanWorks(process.env[exports.SCAN_INCLUDE_ORPHANS_ENV]);
}
function allRootFoldersFromEnv() {
    return parseIncludeOrphanWorks(process.env[exports.SCAN_ALL_ROOT_FOLDERS_ENV]);
}
function parseScanRootFolders(raw) {
    if (Array.isArray(raw)) {
        return raw
            .filter((item) => typeof item === 'string')
            .map((item) => item.trim())
            .filter(Boolean);
    }
    if (typeof raw === 'string') {
        return raw.split(',').map((item) => item.trim()).filter(Boolean);
    }
    return [];
}
function parseScanScopePayload(payload) {
    return parseScanRootFolders(payload?.rootFolders);
}
function scanRootFoldersFromEnv() {
    return parseScanRootFolders(process.env[exports.SCAN_ROOT_FOLDERS_ENV]);
}
function isRootFolderSelected(name, selected) {
    return selected.length === 0 || selected.includes(name);
}
function filterByScanScope(items, selected) {
    return selected.length === 0 ? items : items.filter((item) => selected.includes(item.name));
}
function applyRootFolderFilter(query, selected) {
    if (selected.length === 0)
        return query;
    return query.whereIn('root_folder', selected);
}
function describeScanScope(selected) {
    return selected.length === 0 ? '全部媒体库' : `媒体库 ${selected.join('、')}`;
}
