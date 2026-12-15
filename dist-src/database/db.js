"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.fillNewCustomMetaInfo = exports.customWorkMetadata = exports.getTranslateTasks = exports.createTranslateTask = exports.updatePlayHistroy = exports.getPlayHistroy = exports.deleteUserReview = exports.updateUserReview = exports.getWorksWithReviews = exports.deleteUser = exports.resetUserPassword = exports.updateUserPassword = exports.createUser = exports.getMetadata = exports.getLabels = exports.updateWorkLyricStatus = exports.updateWorkMetadata = exports.getWorksBy = exports.removeWork = exports.getWorkMetadata = exports.insertWorkMetadata = exports.knex = exports.AdvanceSearchCondType = void 0;
exports.isCodeLikeFuzzySearch = isCodeLikeFuzzySearch;
exports.keywordToSearchConditions = keywordToSearchConditions;
exports.updateWorkLocalLyricStatus = updateWorkLocalLyricStatus;
exports.updateWorkAILyricStatus = updateWorkAILyricStatus;
exports.deletePlayHistroy = deletePlayHistroy;
exports.markWorkAILyricStatus = markWorkAILyricStatus;
exports.nsfwFilter = nsfwFilter;
exports.lyricFilter = lyricFilter;
exports.getWorkMemo = getWorkMemo;
exports.setWorkMemo = setWorkMemo;
exports.advanceSearch = advanceSearch;
exports.uncensorDlsiteTags = uncensorDlsiteTags;
exports.checkDatabaseExists = checkDatabaseExists;
exports.countQuery = countQuery;
exports.fixDatabase = fixDatabase;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const config_1 = require("../config");
const common_1 = require("../common");
const idConverter_1 = require("../filesystem/idConverter");
const dlsite_tag_uncensored_lut_1 = require("../scraper/dlsite_tag_uncensored_lut");
const knexfile_1 = require("./knexfile");
const views_1 = require("./views");
const utils_1 = require("../scraper/utils");
const knexfile_2 = require("./knexfile");
const mysql2_1 = __importDefault(require("mysql2"));
const knex_1 = __importDefault(require("knex"));
const environment = process.env.KNEX_ENV || process.env.NODE_ENV || 'development';
const knex = (0, knex_1.default)(knexfile_2.knexConnections[environment]);
exports.knex = knex;
function mysqlCheckTableExists(connection, tableName) {
    return new Promise((resolve, reject) => {
        const query = `show tables like ?`;
        connection.query(query, [tableName], (err, results) => {
            if (err) {
                console.error('Error executing query:', err);
                reject(err);
                return;
            }
            if (results.length > 0) {
                console.log(`Table "${tableName}" exists.`);
                resolve(true);
            }
            else {
                console.log(`Table "${tableName}" does not exist.`);
                resolve(false);
            }
        });
    });
}
async function checkDatabaseExists() {
    console.log('checkDatabaseExists: ', config_1.config.sqliteType);
    if (config_1.config.sqliteType.includes("sqlite3")) {
        const sqlitePath = path_1.default.join(config_1.config.databaseFolderDir, 'db.sqlite3');
        const exists = fs_1.default.existsSync(sqlitePath);
        console.log('checkDatabaseExists sqlite file path: : ', sqlitePath, ' exists: ', exists);
        return exists;
    }
    else if (config_1.config.sqliteType.includes("mysql")) {
        const connection = mysql2_1.default.createConnection(config_1.config.mysqlConnection);
        const tableName = 't_translate_task';
        const exists = await mysqlCheckTableExists(connection, tableName);
        connection.end();
        return exists;
    }
}
async function fixDatabase() {
    try {
        const zeroIdCircle = await knex('t_circle').where('id', 0).first();
        if (zeroIdCircle) {
            const sameNameCircle = await knex('t_circle').where('name', zeroIdCircle.name).andWhereNot('id', zeroIdCircle.id).first();
            if (sameNameCircle) {
                await knex('t_work').where('circle_id', 0).update({ circle_id: sameNameCircle.id });
                await knex('t_circle').where('id', 0).del();
            }
            console.log(`修复circle id 0 bug`);
        }
    }
    catch (error) {
        console.error('修复数据库失败', error);
    }
    try {
        await repairReviewWorkIds();
    }
    catch (error) {
        console.error('修复 t_review.work_id 失败', error);
    }
    try {
        await knex.select('total_duration').from('staticMetadata').limit(1);
    }
    catch {
        try {
            await (0, views_1.rebuildStaticMetadataView)(knex);
            console.log('已重建 staticMetadata 视图（补充 total_duration）');
        }
        catch (err) {
            console.error('重建 staticMetadata 视图失败', err);
        }
    }
}
const insertWorkMetadata = (work) => knex.transaction(trx => trx.raw(trx('t_circle')
    .insert({
    id: work.circle.id,
    name: work.circle.name,
}).toString().replace('insert', knexfile_1.dbSpecifiedFunctionName.insertOrIgnore))
    .then(() => trx('t_work')
    .insert({
    id: work.id,
    root_folder: work.rootFolderName,
    dir: work.dir,
    title: work.title,
    circle_id: work.circle.id,
    nsfw: work.nsfw,
    release: work.release,
    dl_count: work.dl_count,
    price: work.price,
    review_count: work.review_count,
    rate_count: work.rate_count,
    rate_average_2dp: work.rate_average_2dp,
    rate_count_detail: JSON.stringify(work.rate_count_detail),
    rank: work.rank ? JSON.stringify(work.rank) : null,
    lyric_status: work.lyric_status,
    original_work_id: work.original_work_id,
}))
    .then(() => {
    const promises = [];
    for (let i = 0; i < work.tags.length; i += 1) {
        promises.push(trx.raw(trx('t_tag')
            .insert({
            id: work.tags[i].id,
            name: work.tags[i].name,
        }).toString().replace('insert', knexfile_1.dbSpecifiedFunctionName.insertOrIgnore))
            .then(() => trx('r_tag_work')
            .insert({
            tag_id: work.tags[i].id,
            work_id: work.id,
        })));
    }
    for (let i = 0; i < work.vas.length; i += 1) {
        promises.push(trx.raw(trx('t_va')
            .insert({
            id: work.vas[i].id,
            name: work.vas[i].name,
        }).toString().replace('insert', knexfile_1.dbSpecifiedFunctionName.insertOrIgnore))
            .then(() => trx.raw(trx('r_va_work')
            .insert({
            va_id: work.vas[i].id,
            work_id: work.id,
        }).toString().replace('insert', knexfile_1.dbSpecifiedFunctionName.insertOrIgnore))));
    }
    return Promise.all(promises)
        .then(() => trx);
}));
exports.insertWorkMetadata = insertWorkMetadata;
const updateWorkMetadata = (work, options = {}) => knex.transaction(async (trx) => {
    await trx('t_work')
        .where('id', '=', work.id)
        .update({
        dl_count: work.dl_count,
        price: work.price,
        review_count: work.review_count,
        rate_count: work.rate_count,
        rate_average_2dp: work.rate_average_2dp,
        rate_count_detail: JSON.stringify(work.rate_count_detail),
        rank: work.rank ? JSON.stringify(work.rank) : null,
        original_work_id: work.original_work_id,
    });
    if (options.includeVA || options.refreshAll) {
        await trx('r_va_work').where('work_id', work.id).del();
        for (const va of work.vas) {
            await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO t_va(id, name) VALUES (?, ?)`, [va.id, va.name]);
            await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO r_va_work(va_id, work_id) VALUES (?, ?)`, [va.id, work.id]);
        }
    }
    if (options.includeTags || options.refreshAll) {
        if (options.purgeTags) {
            await trx('r_tag_work').where('work_id', work.id).del();
        }
        for (const tag of work.tags) {
            await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO t_tag(id, name) VALUES (?, ?)`, [tag.id, tag.name]);
            await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO r_tag_work(tag_id, work_id) VALUES (?, ?)`, [tag.id, work.id]);
        }
    }
    if (options.includeNSFW) {
        await trx('t_work')
            .where('id', '=', work.id)
            .update({
            nsfw: work.nsfw
        });
    }
    if (options.refreshAll) {
        await trx.raw(trx('t_circle')
            .insert({
            id: work.circle.id,
            name: work.circle.name,
        })
            .toString()
            .replace('insert', knexfile_1.dbSpecifiedFunctionName.insertOrIgnore));
        await trx('t_work')
            .where('id', '=', work.id)
            .update({
            nsfw: work.nsfw,
            title: work.title,
            release: work.release,
            circle_id: work.circle.id,
        });
    }
});
exports.updateWorkMetadata = updateWorkMetadata;
const customWorkMetadata = (workId, someMetadata) => knex.transaction(async (trx) => {
    const workUpdate = {};
    let hasEdit = false;
    if (typeof someMetadata.title === 'string' && someMetadata.title.trim()) {
        workUpdate.title = someMetadata.title;
        hasEdit = true;
    }
    if (typeof someMetadata.release === 'string') {
        workUpdate.release = someMetadata.release;
        hasEdit = true;
    }
    if (typeof someMetadata.nsfw === 'boolean') {
        workUpdate.nsfw = someMetadata.nsfw;
        hasEdit = true;
    }
    for (const field of ['dl_count', 'price', 'review_count', 'rate_count', 'rate_average_2dp']) {
        const value = someMetadata[field];
        if (value === undefined || value === null || value === '')
            continue;
        const num = Number(value);
        if (!Number.isFinite(num)) {
            throw new Error(`${field} 不是有效数字`);
        }
        workUpdate[field] = num;
        hasEdit = true;
    }
    if (someMetadata.rate_count_detail !== undefined) {
        workUpdate.rate_count_detail = JSON.stringify(someMetadata.rate_count_detail);
        hasEdit = true;
    }
    if (someMetadata.rank !== undefined) {
        workUpdate.rank = someMetadata.rank === null ? null : JSON.stringify(someMetadata.rank);
        hasEdit = true;
    }
    if (typeof someMetadata.original_work_id === 'number' && Number.isFinite(someMetadata.original_work_id)) {
        workUpdate.original_work_id = someMetadata.original_work_id;
        hasEdit = true;
    }
    if (someMetadata.tags) {
        hasEdit = true;
        await trx('r_tag_work').where('work_id', workId).del();
        for (const tag of someMetadata.tags) {
            if (tag.id === 0) {
                const result = await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO t_tag(id, name) VALUES (
          CASE 
            WHEN (SELECT MIN(id) FROM t_tag) IS NULL THEN -1  -- 如果表为空，插入 -1
            WHEN (SELECT MIN(id) FROM t_tag) > 0 THEN -1  -- 如果最小值大于0，插入 -1
            ELSE (SELECT MIN(id) FROM t_tag) - 1  -- 否则插入最小值减一
          END,
          ?
        )
        RETURNING id; -- knex可能版本太老没有returning()能用，只能在sql里手动return了
        `, [tag.name]);
                tag.id = result[0] && result[0].id;
            }
            else {
                await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO t_tag(id, name) VALUES (?, ?)`, [tag.id, tag.name]);
            }
            await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO r_tag_work(tag_id, work_id) VALUES (?, ?)`, [tag.id, workId]);
        }
    }
    if (someMetadata.vas) {
        hasEdit = true;
        await trx('r_va_work').where('work_id', workId).del();
        for (const va of someMetadata.vas) {
            if (Number(va.id) === 0)
                va.id = (0, utils_1.nameToUUID)(va.name);
            await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO t_va(id, name) VALUES (?, ?)`, [va.id, va.name]);
            await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO r_va_work(va_id, work_id) VALUES (?, ?)`, [va.id, workId]);
        }
    }
    if (someMetadata.circle) {
        hasEdit = true;
        const circle = someMetadata.circle;
        if (!circle.name) {
            throw new Error('社团名称不能为空');
        }
        if (circle.id === 0) {
            const result = await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO t_circle(id, name) VALUES (
        CASE 
          WHEN (SELECT MIN(id) FROM t_circle) IS NULL THEN -1  -- 如果表为空，插入 -1
          WHEN (SELECT MIN(id) FROM t_circle) > 0 THEN -1  -- 如果最小值大于0，插入 -1
          ELSE (SELECT MIN(id) FROM t_circle) - 1  -- 否则插入最小值减一
        END,
        ?
      )
      RETURNING id; -- knex可能版本太老没有returning()能用，只能在sql里手动return了
      `, [circle.name]);
            circle.id = result[0] && result[0].id;
            console.log("insert new circle: ", circle);
        }
        else {
            await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO t_circle(id, name) VALUES (?, ?)`, [circle.id, circle.name]);
            console.log("exists circle: ", circle);
        }
        workUpdate.circle_id = circle.id;
    }
    if (hasEdit) {
        workUpdate.is_custom_meta = 1;
    }
    if (Object.keys(workUpdate).length > 0) {
        await trx('t_work').where('id', '=', workId).update(workUpdate);
    }
});
exports.customWorkMetadata = customWorkMetadata;
const fillNewCustomMetaInfo = (someMetadata) => knex.transaction(async (trx) => {
    const existingRow = await trx('t_circle').where("name", "=", someMetadata.circle.name).first();
    if (existingRow) {
        someMetadata.circle.id = existingRow.id;
        console.log("existing row");
    }
    else {
        let minId;
        const minIdRow = await trx('t_circle').min('id as minId').first();
        console.log("new minIdRow = ", minIdRow);
        if (!minIdRow) {
            minId = -1;
            console.log("no circle");
        }
        else if (minIdRow && minIdRow.minId > 0) {
            minId = -1;
            console.log("no custom circle");
        }
        else {
            minId = minIdRow.minId - 1;
            console.log("next custom circle");
        }
        console.log("insert new circle ", minId, someMetadata.circle.name);
        someMetadata.circle.id = minId;
        await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO t_circle(id, name) VALUES (?,?)`, [minId, someMetadata.circle.name]);
    }
    if (!(0, idConverter_1.isValidWorkId)(someMetadata.id)) {
        const result = await trx('t_work')
            .whereBetween('id', [(0, idConverter_1.getMinCustomNumber)(), (0, idConverter_1.getMaxCustomNumber)()])
            .orderBy('id', 'desc')
            .first();
        let newWorkId;
        if (result) {
            newWorkId = result.id + 1;
        }
        else {
            newWorkId = (0, idConverter_1.getMinCustomNumber)();
        }
        someMetadata.id = newWorkId;
    }
});
exports.fillNewCustomMetaInfo = fillNewCustomMetaInfo;
const updateWorkLyricStatus = (workId, new_status) => knex.transaction(async (trx) => {
    await trx('t_work')
        .where('id', '=', workId)
        .update({
        lyric_status: new_status,
    });
});
exports.updateWorkLyricStatus = updateWorkLyricStatus;
async function updateWorkLocalLyricStatus(isContainLocalLyric, currentStatus, workId) {
    let toStatus = currentStatus;
    if (isContainLocalLyric && !currentStatus.includes("local")) {
        toStatus = currentStatus.includes("ai") ? "ai_local" : "local";
    }
    else if (!isContainLocalLyric && currentStatus.includes("local")) {
        toStatus = currentStatus.includes("ai") ? "ai" : "";
    }
    if (toStatus !== currentStatus) {
        console.log('update local lyric status: ', workId, toStatus);
        await updateWorkLyricStatus(workId, toStatus);
        return true;
    }
    return false;
}
async function updateWorkAILyricStatus(isContainAILyric, currentStatus, workId) {
    let toStatus = currentStatus;
    if (isContainAILyric && !currentStatus.includes("ai")) {
        toStatus = currentStatus.includes("local") ? "ai_local" : "ai";
    }
    else if (!isContainAILyric && currentStatus.includes("ai")) {
        toStatus = currentStatus.includes("local") ? "local" : "";
    }
    if (toStatus !== currentStatus) {
        await updateWorkLyricStatus(workId, toStatus);
        return true;
    }
    return false;
}
const getWorkMetadata = async (id, username) => {
    const ratingSubQuery = knex('t_review')
        .select(['t_review.work_id', 't_review.rating AS userRating', 't_review.review_text', 't_review.progress', "t_review.updated_at", 't_review.user_name'])
        .join('t_work', 't_work.id', 't_review.work_id')
        .where('t_review.user_name', username).as('userrate');
    const histroyQuery = knex('t_play_histroy')
        .select([
        't_play_histroy.work_id',
        't_play_histroy.state AS state',
        't_play_histroy.updated_at AS play_updated_at'
    ])
        .join('t_work', 't_work.id', 't_play_histroy.work_id')
        .where('t_play_histroy.user_name', "=", username).as('histroy');
    let query = () => knex('staticMetadata')
        .select(['staticMetadata.*', 'userrate.userRating', 'userrate.review_text', 'userrate.progress', 'userrate.updated_at', 'userrate.user_name', 'histroy.state', 'histroy.play_updated_at'])
        .leftJoin(ratingSubQuery, 'userrate.work_id', 'staticMetadata.id')
        .leftJoin(histroyQuery, 'histroy.work_id', 'staticMetadata.id')
        .where('id', '=', id);
    const work = await query();
    if (work.length === 0)
        throw new Error(`There is no work with id ${id} in the database.`);
    return work;
};
exports.getWorkMetadata = getWorkMetadata;
const cleanupOrphans = async (trxProvider, circle, tags, vas) => {
    const trx = await trxProvider();
    const getCount = (tableName, colName, colValue) => new Promise((resolveCount, rejectCount) => {
        trx(tableName)
            .select(colName)
            .where(colName, '=', colValue)
            .count()
            .first()
            .then((res) => res['count(*)'])
            .then((count) => resolveCount(count))
            .catch((err) => rejectCount(err));
    });
    const promises = [];
    promises.push(new Promise((resolveCircle, rejectCircle) => {
        getCount('t_work', 'circle_id', circle)
            .then((count) => {
            if (count === 0) {
                trx('t_circle')
                    .del()
                    .where('id', '=', circle)
                    .then(() => resolveCircle())
                    .catch((err) => rejectCircle(err));
            }
            else {
                resolveCircle();
            }
        });
    }));
    for (let i = 0; i < tags.length; i += 1) {
        const tag = tags[i];
        const count = await getCount('r_tag_work', 'tag_id', tag);
        if (count === 0) {
            promises.push(trx('t_tag')
                .delete()
                .where('id', '=', tag));
        }
    }
    for (let i = 0; i < vas.length; i += 1) {
        const va = vas[i];
        const count = await getCount('r_va_work', 'va_id', va);
        if (count === 0) {
            promises.push(trx('t_va')
                .delete()
                .where('id', '=', va));
        }
    }
    await Promise.all(promises);
};
const deleteWorkTranslateTasks = async (work_id, trxProvider) => {
    const trx = await trxProvider();
    const tasks = await trx('t_translate_task').select('id').where('work_id', '=', work_id);
    for (const t of tasks) {
        const lyric_path = path_1.default.join(config_1.config.lyricFolderDir, `${t.id}.lrc`);
        if (fs_1.default.existsSync(lyric_path)) {
            fs_1.default.unlinkSync(lyric_path);
        }
    }
    await await trx('t_translate_task').del().where('work_id', '=', work_id);
};
const removeWork = async (id, trxProvider) => {
    const trx = await trxProvider();
    const circle = await trx('t_work').select('circle_id').where('id', '=', id).first();
    const tags = await trx('r_tag_work').select('tag_id').where('work_id', '=', id);
    const vas = await trx('r_va_work').select('va_id').where('work_id', '=', id);
    await deleteWorkTranslateTasks(id, trxProvider);
    await trx('t_play_histroy').del().where('work_id', '=', id);
    await trx('r_tag_work').del().where('work_id', '=', id);
    await trx('r_va_work').del().where('work_id', '=', id);
    await trx('t_review').del().where('work_id', '=', id);
    await trx('t_work').del().where('id', '=', id);
    await cleanupOrphans(trxProvider, circle.circle_id, tags.map((tag) => tag.tag_id), vas.map((va) => va.va_id));
};
exports.removeWork = removeWork;
function nsfwFilter(nsfw, knexQuery) {
    switch (nsfw) {
        case 1: return knexQuery.where('nsfw', '=', false);
        case 2: return knexQuery.where('nsfw', '=', true);
        default: return knexQuery;
    }
}
function lyricFilter(lyricFilter, knexQuery) {
    const raw = lyricFilter
        .trim()
        .split("_")
        .filter((x) => x.length > 0)
        .filter((x) => ["local", "ai", "no"].includes(x))
        .map((x) => x === "no"
        ? `lyric_status = ''`
        : `lyric_status LIKE '%${x}%'`)
        .join(" OR ");
    let query = knexQuery;
    if (raw.length > 0) {
        query = knexQuery.whereRaw(`(${raw})`);
    }
    return query;
}
const getWorksBy = (username, field, id) => {
    let workIdQuery;
    const ratingSubQuery = knex('t_review')
        .select(['t_review.work_id', 't_review.rating'])
        .join('t_work', 't_work.id', 't_review.work_id')
        .where('t_review.user_name', username).as('userrate');
    switch (field) {
        case 'circle':
            return knex('staticMetadata').select(['staticMetadata.*', 'userrate.rating AS userRating'])
                .leftJoin(ratingSubQuery, 'userrate.work_id', 'staticMetadata.id')
                .where('circle_id', '=', id);
        case 'tag':
            workIdQuery = knex('r_tag_work').select('work_id').where('tag_id', '=', id);
            return knex('staticMetadata').select(['staticMetadata.*', 'userrate.rating AS userRating'])
                .leftJoin(ratingSubQuery, 'userrate.work_id', 'staticMetadata.id')
                .where('id', 'in', workIdQuery);
        case 'va':
            workIdQuery = knex('r_va_work').select('work_id').where('va_id', '=', id);
            return knex('staticMetadata').select(['staticMetadata.*', 'userrate.rating AS userRating'])
                .leftJoin(ratingSubQuery, 'userrate.work_id', 'staticMetadata.id')
                .where('id', 'in', workIdQuery);
        default:
            return knex('staticMetadata').select(['staticMetadata.*', 'userrate.rating AS userRating'])
                .leftJoin(ratingSubQuery, 'userrate.work_id', 'staticMetadata.id');
    }
};
exports.getWorksBy = getWorksBy;
exports.AdvanceSearchCondType = {
    UNKNOWN: 0,
    FUZZY: 1,
    VA: 2,
    TAG: 3,
    CIRCLE: 4,
    CODE: 5,
};
const FUZZY_CODE_PATTERN = /^(RJ|BJ|VJ|CC)\d{6,8}$/i;
const FUZZY_NUMBER_PATTERN = /^\d{6,8}$/;
function isCodeLikeFuzzySearch(value) {
    const text = String(value || '').trim();
    return FUZZY_CODE_PATTERN.test(text) || FUZZY_NUMBER_PATTERN.test(text);
}
function buildCodeWorkIdQuery(searchCode) {
    const code = String(searchCode || '').trim();
    let workIdQuery = knex('t_work').select('id as work_id');
    if (/^(RJ|BJ|VJ|CC)\d+/i.test(code)) {
        return workIdQuery.where('id', '=', (0, idConverter_1.codeToIdNumber)(code));
    }
    if (/^\d+/.test(code)) {
        const idNumber = parseInt(code);
        workIdQuery = workIdQuery.where('id', '=', idNumber);
        idConverter_1.ID_TYPE_LIST.forEach((_, idTypeNumber) => {
            if (idTypeNumber === 0)
                return;
            workIdQuery = workIdQuery.orWhere('id', '=', idTypeNumber * idConverter_1.idSplitter + idNumber);
        });
        return workIdQuery;
    }
    return null;
}
function keywordToSearchConditions(keyword) {
    const text = String(keyword || '').trim();
    const legacyCodeMatch = /(RJ|BJ|VJ)?(\d{6,8})/i.exec(text);
    if (legacyCodeMatch) {
        return [{ t: exports.AdvanceSearchCondType.CODE, d: legacyCodeMatch[0].toUpperCase() }];
    }
    return [{ t: exports.AdvanceSearchCondType.FUZZY, d: text }];
}
function advanceSearch(conditions, username) {
    const allowFuzzyCodeFallback = conditions.length === 1;
    const intersectQueryList = [];
    for (let cond of conditions) {
        const data = cond.d;
        if (cond.t === exports.AdvanceSearchCondType.FUZZY) {
            const fuzzyText = String(data || '').trim();
            if (allowFuzzyCodeFallback && isCodeLikeFuzzySearch(fuzzyText)) {
                const codeWorkIdQuery = buildCodeWorkIdQuery(fuzzyText);
                if (codeWorkIdQuery)
                    intersectQueryList.push(codeWorkIdQuery);
                continue;
            }
            const circleIdQuery = knex('t_circle').select('id').where('name', 'like', `%${fuzzyText}%`);
            const tagIdQuery = knex('t_tag').select('id').where('name', 'like', `%${fuzzyText}%`);
            const vaIdQuery = knex('t_va').select('id').where('name', 'like', `%${fuzzyText}%`);
            const workIdQuery = knex('t_work').select('id as work_id')
                .where('title', 'like', `%${fuzzyText}%`)
                .orWhere('circle_id', 'in', circleIdQuery)
                .union([
                knex('r_tag_work').select('work_id').where('tag_id', 'in', tagIdQuery),
                knex('r_va_work').select('work_id').where('va_id', 'in', vaIdQuery),
            ]);
            intersectQueryList.push(workIdQuery);
        }
        else if (cond.t === exports.AdvanceSearchCondType.TAG) {
            const workIdQuery = knex('r_tag_work').select('work_id').where('tag_id', '=', data);
            intersectQueryList.push(workIdQuery);
        }
        else if (cond.t === exports.AdvanceSearchCondType.VA) {
            const workIdQuery = knex('r_va_work').select('work_id').where('va_id', '=', data);
            intersectQueryList.push(workIdQuery);
        }
        else if (cond.t === exports.AdvanceSearchCondType.CIRCLE) {
            const workIdQuery = knex('t_work').select('id as work_id').where('circle_id', '=', data);
            intersectQueryList.push(workIdQuery);
        }
        else if (cond.t === exports.AdvanceSearchCondType.CODE) {
            const workIdQuery = buildCodeWorkIdQuery(String(data || ''));
            if (workIdQuery)
                intersectQueryList.push(workIdQuery);
        }
    }
    const ratingSubQuery = knex('t_review')
        .select(['t_review.work_id', 't_review.rating'])
        .join('t_work', 't_work.id', 't_review.work_id')
        .where('t_review.user_name', username).as('userrate');
    const query = knex('staticMetadata').select(['staticMetadata.*', 'userrate.rating AS userRating'])
        .leftJoin(ratingSubQuery, 'userrate.work_id', 'staticMetadata.id');
    const matchedWorkIds = intersectQueryList.reduce((accQuery, idQuery) => accQuery.andWhere("id", "in", idQuery), knex('t_work').select('id'));
    const originalWorkIds = knex('t_work').select('original_work_id').where('id', 'in', matchedWorkIds);
    return query.where('original_work_id', 'in', originalWorkIds);
}
const getLabels = (field) => {
    if (field === 'circle') {
        return knex('t_work')
            .join(`t_${field}`, `${field}_id`, '=', `t_${field}.id`)
            .select(`t_${field}.id`, 'name')
            .groupBy(`${field}_id`)
            .count(`${field}_id as count`);
    }
    else if (field === 'tag' || field === 'va') {
        return knex(`r_${field}_work`)
            .join(`t_${field}`, `${field}_id`, '=', 'id')
            .select('id', 'name')
            .groupBy(`${field}_id`)
            .count(`${field}_id as count`);
    }
};
exports.getLabels = getLabels;
const createUser = (user) => knex.transaction(trx => trx('t_user')
    .where('name', '=', user.name)
    .first()
    .then((res) => {
    if (res) {
        throw new Error(`用户 ${user.name} 已存在.`);
    }
    return trx('t_user')
        .insert(user);
}));
exports.createUser = createUser;
const updateUserPassword = (user, newPassword) => knex.transaction(trx => trx('t_user')
    .where('name', '=', user.name)
    .first()
    .then((res) => {
    if (!res) {
        throw new Error('用户名或密码错误.');
    }
    return trx('t_user')
        .where('name', '=', user.name)
        .update({
        password: newPassword
    });
}));
exports.updateUserPassword = updateUserPassword;
const resetUserPassword = (user) => knex.transaction(trx => trx('t_user')
    .where('name', '=', user.name)
    .first()
    .then((res) => {
    if (!res) {
        throw new Error('用户名错误.');
    }
    return trx('t_user')
        .where('name', '=', user.name)
        .update({
        password: 'password'
    });
}));
exports.resetUserPassword = resetUserPassword;
const deleteUser = (users) => knex.transaction(trx => trx('t_user')
    .where('name', 'in', users.map((user) => user.name))
    .del());
exports.deleteUser = deleteUser;
function canonicalReviewWorkId(workid) {
    const numeric = Number(workid);
    return Number.isFinite(numeric) ? String(Math.trunc(numeric)) : String(workid);
}
function timestampMs(value) {
    if (value instanceof Date)
        return value.getTime();
    if (value === null || value === undefined)
        return 0;
    const text = String(value);
    const parsed = new Date(text.includes('T') ? text : text.replace(' ', 'T') + 'Z');
    return isNaN(parsed.getTime()) ? 0 : parsed.getTime();
}
async function repairReviewWorkIds() {
    let rows;
    try {
        rows = await knex('t_review')
            .select('user_name', 'work_id', 'rating', 'review_text', 'progress', 'created_at', 'updated_at')
            .whereRaw("work_id LIKE '%.0'");
    }
    catch (err) {
        console.error('检查 t_review.work_id 失败', err);
        return;
    }
    let fixed = 0;
    for (const row of rows) {
        const rawWorkId = String(row.work_id);
        const canonical = canonicalReviewWorkId(rawWorkId);
        if (canonical === rawWorkId)
            continue;
        try {
            const existing = await knex('t_review')
                .where({ user_name: row.user_name, work_id: canonical })
                .first();
            await knex.transaction(async (trx) => {
                if (!existing) {
                    await trx('t_review')
                        .where({ user_name: row.user_name, work_id: rawWorkId })
                        .update({ work_id: canonical });
                    return;
                }
                const rowNewer = timestampMs(row.updated_at) >= timestampMs(existing.updated_at);
                const newer = rowNewer ? row : existing;
                const older = rowNewer ? existing : row;
                const merged = {
                    user_name: row.user_name,
                    work_id: canonical,
                    rating: (newer.rating === null || newer.rating === undefined) ? older.rating : newer.rating,
                    review_text: (newer.review_text === null || newer.review_text === undefined) ? older.review_text : newer.review_text,
                    progress: (newer.progress === null || newer.progress === undefined) ? older.progress : newer.progress,
                    created_at: older.created_at || newer.created_at,
                    updated_at: newer.updated_at || older.updated_at,
                };
                await trx('t_review')
                    .where({ user_name: row.user_name })
                    .whereIn('work_id', [rawWorkId, canonical])
                    .del();
                await trx('t_review').insert(merged);
            });
            fixed++;
        }
        catch (err) {
            console.error(`修复 t_review.work_id=${rawWorkId} 失败`, err);
        }
    }
    if (fixed > 0)
        console.log(`修复 t_review 旧版 work_id 重复行: ${fixed} 条`);
}
const updateUserReview = async (username, workid, rating, review_text = '', progress = '', starOnly = true, progressOnly = false) => knex.transaction(async (trx) => {
    const workId = canonicalReviewWorkId(workid);
    if (starOnly) {
        await trx.raw('UPDATE t_review SET rating = ?, updated_at = CURRENT_TIMESTAMP WHERE user_name = ? AND work_id = ?;', [rating, username, workId]);
        await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO t_review (user_name, work_id, rating) VALUES (?, ?, ?);`, [username, workId, rating]);
    }
    else if (progressOnly) {
        await trx.raw('UPDATE t_review SET progress = ?, updated_at = CURRENT_TIMESTAMP WHERE user_name = ? AND work_id = ?;', [progress, username, workId]);
        await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO t_review (user_name, work_id, progress) VALUES (?, ?, ?);`, [username, workId, progress]);
    }
    else {
        await trx.raw('UPDATE t_review SET rating = ?, review_text = ?, progress = ?, updated_at = CURRENT_TIMESTAMP WHERE user_name = ? AND work_id = ?;', [rating, review_text, progress, username, workId]);
        await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO t_review (user_name, work_id, rating, review_text, progress) VALUES (?, ?, ?, ?, ?);`, [username, workId, rating, review_text, progress]);
    }
});
exports.updateUserReview = updateUserReview;
const deleteUserReview = (username, workid) => knex.transaction(trx => trx('t_review')
    .where('user_name', '=', username)
    .andWhere('work_id', '=', canonicalReviewWorkId(workid))
    .del());
exports.deleteUserReview = deleteUserReview;
const getWorksWithReviews = async ({ username = '', limit = 1000, offset = 0, orderBy = 'release', sortOption = 'desc', filter } = {}) => {
    let works;
    let totalCount;
    const ratingSubQuery = knex('t_review')
        .select(['t_review.work_id', 't_review.rating AS userRating', 't_review.review_text', 't_review.progress', 't_review.updated_at as review_updated_at', 't_review.user_name'])
        .join('t_work', 't_work.id', 't_review.work_id')
        .where('t_review.user_name', username).as('userrate');
    const histroySubQuery = knex('t_play_histroy')
        .select([
        't_play_histroy.work_id',
        't_play_histroy.state AS state',
        't_play_histroy.updated_at AS play_updated_at',
    ])
        .where('t_play_histroy.user_name', username).as('histroy');
    if (orderBy == "updated_at") {
        orderBy = "review_updated_at";
    }
    let query = () => knex('staticMetadata')
        .select([
        'staticMetadata.*',
        'userrate.userRating',
        'userrate.review_text',
        'userrate.progress',
        'review_updated_at',
        'userrate.user_name',
        'histroy.state',
        'histroy.play_updated_at',
    ])
        .join(ratingSubQuery, 'userrate.work_id', 'staticMetadata.id')
        .leftJoin(histroySubQuery, 'histroy.work_id', 'staticMetadata.id')
        .orderBy(orderBy, sortOption).orderBy([{ column: 'release', order: 'desc' }, { column: 'id', order: 'desc' }]);
    if (filter) {
        totalCount = await countQuery(query().where('progress', '=', filter), 'id');
        works = await query().where('progress', '=', filter).limit(limit).offset(offset);
    }
    else {
        totalCount = await countQuery(query(), 'id');
        works = await query().limit(limit).offset(offset);
    }
    return { works, totalCount };
};
exports.getWorksWithReviews = getWorksWithReviews;
const getPlayHistroy = async ({ username = '', sortOption = 'desc', limit = 1000, offset = 0 }) => {
    let works;
    let totalCount;
    const histroyQuery = knex('t_play_histroy')
        .select([
        't_play_histroy.work_id',
        't_play_histroy.state AS state',
        't_play_histroy.updated_at AS play_updated_at'
    ])
        .join('t_work', 't_work.id', 't_play_histroy.work_id')
        .where('t_play_histroy.user_name', "=", username).as('histroy');
    const query = () => knex('staticMetadata')
        .select(['staticMetadata.*', 'histroy.state', 'histroy.play_updated_at'])
        .join(histroyQuery, 'histroy.work_id', 'staticMetadata.id')
        .orderBy('play_updated_at', sortOption);
    totalCount = await countQuery(query(), 'id');
    works = await query().limit(limit).offset(offset);
    return { works, totalCount };
};
exports.getPlayHistroy = getPlayHistroy;
const updatePlayHistroy = async (username, work_id, state) => knex.transaction(async (trx) => {
    await trx.raw(`${knexfile_1.dbSpecifiedFunctionName.insertOrIgnore} INTO t_play_histroy (user_name, work_id, state) VALUES (?, ?, ?);`, [username, work_id, state]);
    await trx.raw('UPDATE t_play_histroy SET state = ?, updated_at = CURRENT_TIMESTAMP WHERE user_name = ? AND work_id = ?;', [state, username, work_id]);
});
exports.updatePlayHistroy = updatePlayHistroy;
async function deletePlayHistroy(username, work_id) {
    await knex('t_play_histroy').select('*').where('work_id', '=', work_id).where('user_name', '=', username).first().del();
}
const getMetadata = ({ field = 'circle', id } = {}) => {
    const validFields = ['circle', 'tag', 'va'];
    if (!validFields.includes(field))
        throw new Error('无效的查询域');
    return knex(`t_${field}`)
        .select('*')
        .where('id', '=', id)
        .first();
};
exports.getMetadata = getMetadata;
const createTranslateTask = async (work_id, audio_path) => {
    console.log('createTranslateTask', work_id, audio_path);
    let query = () => knex('t_translate_task')
        .select('id')
        .where('work_id', '=', work_id)
        .where('audio_path', '=', audio_path);
    const work = await query();
    const rjcode = (0, idConverter_1.idNumberToCode)(work_id);
    if (work.length > 0) {
        throw new Error(`${rjcode} already contain translation task[${audio_path}] in the database.`);
    }
    console.log('no duplicate task, insert task now');
    return await knex.transaction((trx) => trx('t_translate_task').insert({
        work_id,
        audio_path,
        status: common_1.AILyricTaskStatus.PENDING,
        worker_name: "",
        worker_status: "",
        secret: "",
    }));
};
exports.createTranslateTask = createTranslateTask;
const getTranslateTasks = (work_id, file_name, status_arr) => {
    let query = knex('t_translate_task')
        .select([
        't_translate_task.id',
        't_translate_task.work_id',
        't_translate_task.audio_path',
        't_translate_task.status',
        't_translate_task.worker_name',
        't_translate_task.worker_status',
        't_work.title',
    ])
        .leftJoin('t_work', 't_translate_task.work_id', 't_work.id');
    if (work_id > 0) {
        query = query.where('t_translate_task.work_id', '=', work_id);
    }
    if (file_name) {
        query = query.where('t_translate_task.audio_path', 'like', `%${file_name}%`);
    }
    if (status_arr.length > 0) {
        query = query.whereIn('t_translate_task.status', status_arr);
    }
    return query;
};
exports.getTranslateTasks = getTranslateTasks;
async function markWorkAILyricStatus(work_id, username, hasLyric) {
    const workList = await getWorkMetadata(work_id, username);
    const work = workList[0];
    await updateWorkAILyricStatus(hasLyric, work.lyric_status, work.id);
}
function parseWorkMemoLocal(raw) {
    if (raw === null || raw === undefined)
        return {};
    try {
        const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? parsed
            : {};
    }
    catch {
        return {};
    }
}
async function getWorkMemo(work_id) {
    const work = await knex('t_work')
        .select('id', 'memo')
        .where('id', '=', work_id)
        .first();
    return parseWorkMemoLocal(work.memo);
}
async function setWorkMemo(work_id, memo) {
    await knex('t_work')
        .where('id', '=', work_id)
        .update({
        memo: JSON.stringify(memo)
    });
}
async function uncensorDlsiteTags() {
    const language = config_1.config.tagLanguage;
    for (let tagId in dlsite_tag_uncensored_lut_1.dlsite_tag_uncensored_lut) {
        const uncensorTagName = dlsite_tag_uncensored_lut_1.dlsite_tag_uncensored_lut[tagId][language].name;
        if (!uncensorTagName) {
            console.warn(`uncensor tag id[${tagId}], get name failed: ${uncensorTagName}, skip it`);
            continue;
        }
        console.log(`reset tag[${tagId}] name to ${uncensorTagName}`);
        await knex('t_tag').where('id', '=', tagId).update({
            name: uncensorTagName,
        });
    }
}
async function countQuery(query, column) {
    return (await knex.from(query.as("temp")).count(column, { as: "count" }))[0].count;
}
