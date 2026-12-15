"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PlaylistError = void 0;
exports.normalizePlaylistName = normalizePlaylistName;
exports.normalizePlaylistDescription = normalizePlaylistDescription;
exports.listPlaylists = listPlaylists;
exports.getPlaylist = getPlaylist;
exports.getPlaylistWorks = getPlaylistWorks;
exports.createPlaylist = createPlaylist;
exports.updatePlaylist = updatePlaylist;
exports.deletePlaylist = deletePlaylist;
exports.addWorksToPlaylist = addWorksToPlaylist;
exports.removeWorkFromPlaylist = removeWorkFromPlaylist;
exports.reorderPlaylistWorks = reorderPlaylistWorks;
exports.setPlaylistCover = setPlaylistCover;
exports.getPlaylistCover = getPlaylistCover;
exports.serializePlaylist = serializePlaylist;
const path_1 = __importDefault(require("path"));
const db_1 = require("./db");
class PlaylistError extends Error {
    constructor(status, message, extra = {}) {
        super(message);
        this.name = 'PlaylistError';
        this.status = status;
        this.extra = extra;
    }
}
exports.PlaylistError = PlaylistError;
function normalizePlaylistName(raw) {
    if (typeof raw !== 'string') {
        throw new PlaylistError(400, '播放列表名称不能为空或过长');
    }
    const name = raw.trim().normalize('NFC');
    if (!name || name.length > 64) {
        throw new PlaylistError(400, '播放列表名称不能为空或过长');
    }
    const nameKey = name.toLowerCase();
    if (!nameKey || nameKey.length > 128) {
        throw new PlaylistError(400, '播放列表名称不能为空或过长');
    }
    return { name, nameKey };
}
function normalizePlaylistDescription(raw) {
    if (raw === undefined || raw === null)
        return '';
    if (typeof raw !== 'string') {
        throw new PlaylistError(400, '播放列表描述过长');
    }
    const description = raw.trim().normalize('NFC');
    if (description.length > 500) {
        throw new PlaylistError(400, '播放列表描述过长');
    }
    return description;
}
function isUniqueConstraintError(err) {
    const e = err;
    const message = String(e?.message || '');
    return e?.code === 'SQLITE_CONSTRAINT_UNIQUE'
        || e?.code === 'SQLITE_CONSTRAINT'
        || e?.code === 'ER_DUP_ENTRY'
        || e?.errno === 1062
        || /unique constraint failed|duplicate entry/i.test(message);
}
function coverVersion(coverFile) {
    return coverFile ? path_1.default.basename(coverFile) : null;
}
function basePlaylistQuery(username) {
    return (0, db_1.knex)('t_playlist as p')
        .select([
        'p.id',
        'p.user_name',
        'p.name',
        'p.name_key',
        'p.description',
        'p.cover_file',
        'p.created_at',
        'p.updated_at',
        db_1.knex.raw(`COALESCE(pc.workCount, 0) AS workCount`),
        db_1.knex.raw(`(
        SELECT pw2.work_id FROM r_playlist_work pw2
        WHERE pw2.playlist_id = p.id
        ORDER BY pw2.position ASC, pw2.added_at ASC, pw2.work_id ASC
        LIMIT 1
      ) AS coverWorkId`),
    ])
        .leftJoin((0, db_1.knex)('r_playlist_work')
        .select('playlist_id')
        .count({ workCount: 'work_id' })
        .groupBy('playlist_id')
        .as('pc'), 'pc.playlist_id', 'p.id')
        .where('p.user_name', username);
}
async function listPlaylists(username, workId) {
    if (workId !== undefined) {
        const work = await (0, db_1.knex)('t_work').where({ id: workId }).first('id');
        if (!work)
            throw new PlaylistError(404, '作品不存在');
    }
    const query = basePlaylistQuery(username);
    if (workId !== undefined) {
        query.select(db_1.knex.raw('EXISTS (SELECT 1 FROM r_playlist_work pwm WHERE pwm.playlist_id = p.id AND pwm.work_id = ?) AS containsWork', [workId]));
    }
    return query.orderBy([
        { column: 'p.updated_at', order: 'desc' },
        { column: 'p.id', order: 'desc' },
    ]);
}
async function getPlaylist(username, playlistId) {
    const row = await basePlaylistQuery(username).where('p.id', playlistId).first();
    return row || null;
}
async function getPlaylistWorks(username, playlistId) {
    const playlist = await (0, db_1.knex)('t_playlist').where({ id: playlistId }).andWhere('user_name', username).first('id');
    if (!playlist)
        throw new PlaylistError(404, '播放列表不存在');
    const histroySubQuery = (0, db_1.knex)('t_play_histroy')
        .select([
        't_play_histroy.work_id',
        't_play_histroy.state AS state',
        't_play_histroy.updated_at AS play_updated_at',
    ])
        .where('t_play_histroy.user_name', username).as('histroy');
    return (0, db_1.knex)('staticMetadata')
        .select([
        'staticMetadata.*',
        'pw.position AS playlistPosition',
        'pw.added_at AS addedAt',
        'histroy.state',
        'histroy.play_updated_at',
    ])
        .join('r_playlist_work as pw', 'pw.work_id', 'staticMetadata.id')
        .leftJoin(histroySubQuery, 'histroy.work_id', 'staticMetadata.id')
        .where('pw.playlist_id', playlistId)
        .orderBy([
        { column: 'pw.position', order: 'asc' },
        { column: 'pw.added_at', order: 'asc' },
        { column: 'pw.work_id', order: 'asc' },
    ]);
}
async function createPlaylist(username, input) {
    const { name, nameKey } = normalizePlaylistName(input.name);
    const description = normalizePlaylistDescription(input.description);
    const existing = await (0, db_1.knex)('t_playlist').where({ user_name: username, name_key: nameKey }).first('id');
    if (existing)
        throw new PlaylistError(409, '已有同名播放列表');
    try {
        const [id] = await (0, db_1.knex)('t_playlist').insert({
            user_name: username,
            name,
            name_key: nameKey,
            description,
            cover_file: null,
        });
        const playlist = await getPlaylist(username, Number(id));
        if (!playlist)
            throw new PlaylistError(500, '创建播放列表失败');
        return playlist;
    }
    catch (err) {
        if (err instanceof PlaylistError)
            throw err;
        if (isUniqueConstraintError(err))
            throw new PlaylistError(409, '已有同名播放列表');
        throw err;
    }
}
async function updatePlaylist(username, playlistId, patch) {
    const existing = await (0, db_1.knex)('t_playlist').where({ id: playlistId }).andWhere('user_name', username).first();
    if (!existing)
        throw new PlaylistError(404, '播放列表不存在');
    if (patch.name === undefined && patch.description === undefined) {
        throw new PlaylistError(400, '没有需要更新的字段');
    }
    const update = {};
    if (patch.name !== undefined) {
        const { name, nameKey } = normalizePlaylistName(patch.name);
        const conflict = await (0, db_1.knex)('t_playlist')
            .where({ user_name: username, name_key: nameKey })
            .andWhereNot('id', playlistId)
            .first('id');
        if (conflict)
            throw new PlaylistError(409, '已有同名播放列表');
        update.name = name;
        update.name_key = nameKey;
    }
    if (patch.description !== undefined) {
        update.description = normalizePlaylistDescription(patch.description);
    }
    update.updated_at = db_1.knex.fn.now();
    try {
        await (0, db_1.knex)('t_playlist').where({ id: playlistId }).andWhere('user_name', username).update(update);
    }
    catch (err) {
        if (isUniqueConstraintError(err))
            throw new PlaylistError(409, '已有同名播放列表');
        throw err;
    }
    const playlist = await getPlaylist(username, playlistId);
    if (!playlist)
        throw new PlaylistError(404, '播放列表不存在');
    return playlist;
}
async function deletePlaylist(username, playlistId) {
    const existing = await (0, db_1.knex)('t_playlist').where({ id: playlistId }).andWhere('user_name', username).first();
    if (!existing)
        throw new PlaylistError(404, '播放列表不存在');
    await (0, db_1.knex)('t_playlist').where({ id: playlistId }).andWhere('user_name', username).delete();
    return { coverFile: existing.cover_file || null };
}
async function addWorksToPlaylist(username, playlistId, rawWorkIds) {
    const workIds = Array.from(new Set(rawWorkIds.map((id) => Number(id))));
    if (workIds.length === 0)
        return { added: [], skipped: [] };
    return db_1.knex.transaction(async (trx) => {
        const playlist = await trx('t_playlist').where({ id: playlistId }).andWhere('user_name', username).first('id');
        if (!playlist)
            throw new PlaylistError(404, '播放列表不存在');
        const found = await trx('t_work').whereIn('id', workIds).pluck('id');
        const foundSet = new Set(found.map((id) => Number(id)));
        const invalidWorkIds = workIds.filter((id) => !foundSet.has(id));
        if (invalidWorkIds.length > 0) {
            throw new PlaylistError(400, '作品不存在', { invalidWorkIds });
        }
        const existing = await trx('r_playlist_work')
            .where({ playlist_id: playlistId })
            .whereIn('work_id', workIds)
            .pluck('work_id');
        const existingSet = new Set(existing.map((id) => Number(id)));
        const added = workIds.filter((id) => !existingSet.has(id));
        const skipped = workIds.filter((id) => existingSet.has(id));
        if (added.length > 0) {
            const maxRow = await trx('r_playlist_work')
                .where({ playlist_id: playlistId })
                .max({ maxPosition: 'position' })
                .first();
            let nextPosition = Number(maxRow?.maxPosition ?? -1) + 1;
            await trx('r_playlist_work').insert(added.map((workId) => ({
                playlist_id: playlistId,
                work_id: workId,
                position: nextPosition++,
            })));
            await trx('t_playlist').where({ id: playlistId }).andWhere('user_name', username).update({
                updated_at: trx.fn.now(),
            });
        }
        return { added, skipped };
    });
}
async function removeWorkFromPlaylist(username, playlistId, workId) {
    return db_1.knex.transaction(async (trx) => {
        const playlist = await trx('t_playlist').where({ id: playlistId }).andWhere('user_name', username).first('id');
        if (!playlist)
            throw new PlaylistError(404, '播放列表不存在');
        const removed = await trx('r_playlist_work')
            .where({ playlist_id: playlistId, work_id: workId })
            .delete();
        if (Number(removed) > 0) {
            await trx('t_playlist').where({ id: playlistId }).andWhere('user_name', username).update({
                updated_at: trx.fn.now(),
            });
        }
        return Number(removed) > 0;
    });
}
async function reorderPlaylistWorks(username, playlistId, orderedWorkIds) {
    const ids = orderedWorkIds.map((id) => Number(id));
    if (new Set(ids).size !== ids.length) {
        throw new PlaylistError(409, '排序列表与当前作品不一致');
    }
    await db_1.knex.transaction(async (trx) => {
        const playlist = await trx('t_playlist').where({ id: playlistId }).andWhere('user_name', username).first('id');
        if (!playlist)
            throw new PlaylistError(404, '播放列表不存在');
        const current = await trx('r_playlist_work')
            .where({ playlist_id: playlistId })
            .orderBy([{ column: 'position', order: 'asc' }, { column: 'added_at', order: 'asc' }, { column: 'work_id', order: 'asc' }])
            .pluck('work_id');
        const currentIds = current.map((id) => Number(id));
        if (currentIds.length !== ids.length || currentIds.some((id) => !ids.includes(id))) {
            throw new PlaylistError(409, '排序列表与当前作品不一致');
        }
        for (let i = 0; i < ids.length; i++) {
            await trx('r_playlist_work')
                .where({ playlist_id: playlistId, work_id: ids[i] })
                .update({ position: i });
        }
        await trx('t_playlist').where({ id: playlistId }).andWhere('user_name', username).update({
            updated_at: trx.fn.now(),
        });
    });
}
async function setPlaylistCover(username, playlistId, coverFile) {
    const existing = await (0, db_1.knex)('t_playlist').where({ id: playlistId }).andWhere('user_name', username).first();
    if (!existing)
        throw new PlaylistError(404, '播放列表不存在');
    await (0, db_1.knex)('t_playlist').where({ id: playlistId }).andWhere('user_name', username).update({
        cover_file: coverFile,
        updated_at: db_1.knex.fn.now(),
    });
    const playlist = await getPlaylist(username, playlistId);
    if (!playlist)
        throw new PlaylistError(404, '播放列表不存在');
    return { playlist, oldCoverFile: existing.cover_file || null };
}
async function getPlaylistCover(username, playlistId) {
    const existing = await (0, db_1.knex)('t_playlist').where({ id: playlistId }).andWhere('user_name', username).first('cover_file');
    if (!existing)
        throw new PlaylistError(404, '播放列表不存在');
    return existing.cover_file || null;
}
function serializePlaylist(row) {
    const coverWorkId = row.coverWorkId === null || row.coverWorkId === undefined
        ? null
        : Number(row.coverWorkId);
    const coverFile = row.cover_file || null;
    return {
        id: Number(row.id),
        name: row.name,
        description: row.description || '',
        workCount: Number(row.workCount || 0),
        coverWorkId,
        coverType: coverFile ? 'custom' : (coverWorkId === null ? 'none' : 'work'),
        coverVersion: coverVersion(coverFile),
    };
}
