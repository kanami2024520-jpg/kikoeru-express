"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.mapRelPath = mapRelPath;
exports.applyWorkRelPathMappings = applyWorkRelPathMappings;
exports.deleteTranslateTasksUnder = deleteTranslateTasksUnder;
const db_1 = require("./db");
function matchesPrefix(relPath, prefix) {
    return relPath === prefix || relPath.startsWith(prefix + '/');
}
function mapRelPath(relPath, mappings) {
    for (const mapping of mappings) {
        if (!mapping.from || mapping.from === mapping.to)
            continue;
        if (matchesPrefix(relPath, mapping.from)) {
            return mapping.to + relPath.slice(mapping.from.length);
        }
    }
    return relPath;
}
function sortMappings(mappings) {
    return mappings
        .filter((m) => m && typeof m.from === 'string' && typeof m.to === 'string' && m.from !== m.to)
        .slice()
        .sort((a, b) => b.from.length - a.from.length);
}
async function applyWorkRelPathMappings(workId, rawMappings) {
    const mappings = sortMappings(rawMappings);
    if (mappings.length === 0)
        return 0;
    let changed = 0;
    const trackRows = await (0, db_1.knex)('t_track')
        .select('id', 'rel_path')
        .where('work_id', '=', workId);
    for (const row of trackRows) {
        const oldRel = String(row.rel_path ?? '');
        const nextRel = mapRelPath(oldRel, mappings);
        if (nextRel !== oldRel) {
            await (0, db_1.knex)('t_track').where('id', '=', row.id).update({ rel_path: nextRel });
            changed++;
        }
    }
    const taskRows = await (0, db_1.knex)('t_translate_task')
        .select('id', 'audio_path')
        .where('work_id', '=', workId);
    for (const row of taskRows) {
        const oldRel = String(row.audio_path ?? '');
        const nextRel = mapRelPath(oldRel, mappings);
        if (nextRel !== oldRel) {
            await (0, db_1.knex)('t_translate_task').where('id', '=', row.id).update({ audio_path: nextRel });
            changed++;
        }
    }
    return changed;
}
async function deleteTranslateTasksUnder(workId, rawPrefixes) {
    const prefixes = rawPrefixes
        .filter((p) => typeof p === 'string' && p.length > 0)
        .map((p) => p.replace(/\/+$/, ''));
    if (prefixes.length === 0)
        return 0;
    const rows = await (0, db_1.knex)('t_translate_task')
        .select('id', 'audio_path')
        .where('work_id', '=', workId);
    const ids = [];
    for (const row of rows) {
        const rel = String(row.audio_path ?? '');
        if (prefixes.some((prefix) => matchesPrefix(rel, prefix)))
            ids.push(row.id);
    }
    if (ids.length > 0) {
        await (0, db_1.knex)('t_translate_task').whereIn('id', ids).delete();
    }
    return ids.length;
}
