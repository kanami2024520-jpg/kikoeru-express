"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.makeTrackHash = makeTrackHash;
exports.parseTrackHash = parseTrackHash;
exports.getTrackRows = getTrackRows;
exports.getTrackRow = getTrackRow;
exports.allocateAndInsert = allocateAndInsert;
exports.updateTrackFileMeta = updateTrackFileMeta;
exports.updateTrackWaveform = updateTrackWaveform;
exports.updateTrackLufs = updateTrackLufs;
exports.updateTrackDuration = updateTrackDuration;
exports.deleteTrackRows = deleteTrackRows;
const db_1 = require("./db");
function makeTrackHash(workId, seq) {
    return workId + '/' + seq;
}
function parseTrackHash(hash) {
    const m = /^(\d+)\/(\d+)$/.exec(String(hash ?? '').trim());
    if (!m)
        return null;
    return { workId: Number(m[1]), seq: Number(m[2]) };
}
async function getTrackRows(workId) {
    const rows = await (0, db_1.knex)('t_track').where('work_id', '=', workId).orderBy('seq', 'asc');
    return rows;
}
async function getTrackRow(workId, seq) {
    const row = await (0, db_1.knex)('t_track').where('work_id', '=', workId).andWhere('seq', '=', seq).first();
    return row || null;
}
async function allocateAndInsert(workId, rows) {
    if (rows.length === 0)
        return;
    await db_1.knex.transaction(async (trx) => {
        const work = await trx('t_work').select('id', 'track_max_seq').where('id', '=', workId).first();
        let maxSeq = work && work.track_max_seq !== null && work.track_max_seq !== undefined
            ? Number(work.track_max_seq)
            : -1;
        for (const r of rows) {
            maxSeq += 1;
            await trx('t_track').insert({
                work_id: workId,
                seq: maxSeq,
                rel_path: r.rel_path,
                ext: r.ext,
                file_type: r.file_type,
                size: r.size,
                mtime: r.mtime,
            });
        }
        await trx('t_work').where('id', '=', workId).update({ track_max_seq: maxSeq });
    });
}
async function updateTrackFileMeta(id, meta, contentChanged) {
    const patch = {
        ext: meta.ext,
        file_type: meta.file_type,
        size: meta.size,
        mtime: meta.mtime,
    };
    if (contentChanged) {
        patch.duration = null;
        patch.duration_probe_mtime = null;
        patch.lufs = null;
        patch.lufs_updated_at = null;
        patch.waveform_path = null;
        patch.waveform_format = null;
        patch.waveform_resolution = null;
        patch.waveform_updated_at = null;
        patch.transcode = null;
    }
    await (0, db_1.knex)('t_track').where('id', '=', id).update(patch);
}
async function updateTrackWaveform(workId, seq, waveformPath, format, resolution) {
    await (0, db_1.knex)('t_track')
        .where({ work_id: workId, seq })
        .update({
        waveform_path: waveformPath,
        waveform_format: format,
        waveform_resolution: resolution,
        waveform_updated_at: Date.now(),
    });
}
async function updateTrackLufs(workId, seq, lufs) {
    await (0, db_1.knex)('t_track')
        .where({ work_id: workId, seq })
        .update({ lufs, lufs_updated_at: Date.now() });
}
async function updateTrackDuration(id, duration, probeMtime) {
    await (0, db_1.knex)('t_track').where('id', '=', id).update({
        duration,
        duration_probe_mtime: probeMtime,
    });
}
async function deleteTrackRows(ids) {
    if (ids.length === 0)
        return;
    await (0, db_1.knex)('t_track').whereIn('id', ids).delete();
}
