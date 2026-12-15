"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.dbVersion = exports.createSchema = void 0;
const db_1 = require("./db");
const views_1 = require("./views");
const dbVersion = '20210502081522';
exports.dbVersion = dbVersion;
const createSchema = () => db_1.knex.schema
    .createTable('t_circle', (table) => {
    table.increments();
    table.string('name').notNullable();
})
    .createTable('t_work', (table) => {
    table.bigIncrements('id');
    table.timestamps(true, true);
    table.string('root_folder').notNullable();
    table.string('dir').notNullable();
    table.string('title').notNullable();
    table.integer('circle_id').unsigned().notNullable();
    table.boolean('nsfw');
    table.string('release');
    table.integer('dl_count');
    table.integer('price');
    table.integer('review_count');
    table.integer('rate_count');
    table.float('rate_average_2dp');
    table.text('rate_count_detail');
    table.text('rank');
    table.string('lyric_status').notNullable();
    table.bigInteger('original_work_id').notNullable().defaultTo(0);
    table.json('memo');
    table.integer('is_custom_meta').defaultTo(0);
    table.integer('track_max_seq').notNullable().defaultTo(-1);
    table.foreign('circle_id').references('id').inTable('t_circle');
    table.index(['circle_id', 'release', 'dl_count', 'review_count', 'price', 'rate_average_2dp'], 't_work_index');
})
    .createTable('t_track', (table) => {
    table.bigIncrements('id');
    table.timestamps(true, true);
    table.bigInteger('work_id').notNullable().defaultTo(0);
    table.integer('seq').notNullable().defaultTo(0);
    table.string('rel_path').notNullable().defaultTo('');
    table.string('ext').notNullable().defaultTo('');
    table.string('file_type').notNullable().defaultTo('unknown');
    table.bigInteger('size').notNullable().defaultTo(0);
    table.bigInteger('mtime').notNullable().defaultTo(0);
    table.float('duration');
    table.bigInteger('duration_probe_mtime');
    table.integer('sample_rate');
    table.integer('channels');
    table.integer('bit_rate');
    table.float('lufs');
    table.bigInteger('lufs_updated_at');
    table.string('waveform_path');
    table.string('waveform_format');
    table.float('waveform_resolution');
    table.bigInteger('waveform_updated_at');
    table.json('transcode');
    table.unique(['work_id', 'seq'], 't_track_work_seq');
    table.unique(['work_id', 'rel_path'], 't_track_work_relpath');
    table.index(['work_id', 'file_type'], 't_track_work_type');
    table.foreign('work_id').references('id').inTable('t_work').onDelete('CASCADE');
})
    .createTable('t_tag', (table) => {
    table.increments();
    table.string('name').notNullable();
})
    .createTable('t_va', (table) => {
    table.string('id');
    table.string('name').notNullable();
    table.primary(['id']);
})
    .createTable('r_tag_work', (table) => {
    table.integer('tag_id').unsigned();
    table.bigInteger('work_id').unsigned();
    table.foreign('tag_id').references('id').inTable('t_tag');
    table.foreign('work_id').references('id').inTable('t_work');
    table.primary(['tag_id', 'work_id']);
})
    .createTable('r_va_work', (table) => {
    table.string('va_id');
    table.bigInteger('work_id').unsigned();
    table.foreign('va_id').references('id').inTable('t_va').onUpdate('CASCADE').onDelete('CASCADE');
    table.foreign('work_id').references('id').inTable('t_work').onUpdate('CASCADE').onDelete('CASCADE');
    table.primary(['va_id', 'work_id']);
})
    .createTable('t_user', (table) => {
    table.string('name').notNullable();
    table.string('password').notNullable();
    table.string('group').notNullable();
    table.primary(['name']);
})
    .createTable('t_playlist', (table) => {
    table.increments();
    table.string('user_name').notNullable();
    table.string('name', 64).notNullable();
    table.string('name_key', 128).notNullable();
    table.text('description');
    table.string('cover_file');
    table.timestamps(true, true);
    table.foreign('user_name').references('name').inTable('t_user').onDelete('CASCADE');
    table.unique(['user_name', 'name_key'], 't_playlist_user_name_key');
    table.index(['user_name', 'updated_at'], 't_playlist_user_updated');
})
    .createTable('r_playlist_work', (table) => {
    table.integer('playlist_id').unsigned().notNullable();
    table.bigInteger('work_id').unsigned().notNullable();
    table.integer('position').notNullable().defaultTo(0);
    table.timestamp('added_at').notNullable().defaultTo(db_1.knex.fn.now());
    table.primary(['playlist_id', 'work_id']);
    table.foreign('playlist_id').references('id').inTable('t_playlist').onDelete('CASCADE');
    table.foreign('work_id').references('id').inTable('t_work').onDelete('CASCADE');
    table.index(['playlist_id', 'position'], 'r_playlist_work_pos');
    table.index(['work_id'], 'r_playlist_work_work');
})
    .createTable('t_review', (table) => {
    table.string('user_name').notNullable();
    table.bigInteger('work_id').unsigned().notNullable();
    table.integer('rating');
    table.string('review_text');
    table.timestamps(true, true);
    table.string('progress');
    table.foreign('user_name').references('name').inTable('t_user').onDelete('CASCADE');
    table.foreign('work_id').references('id').inTable('t_work').onDelete('CASCADE');
    table.primary(['user_name', 'work_id']);
})
    .createTable('t_play_histroy', (table) => {
    table.string('user_name').notNullable();
    table.bigInteger('work_id').unsigned().notNullable();
    table.timestamps(true, true);
    table.json('state').notNullable();
    table.foreign('user_name').references('name').inTable('t_user').onDelete('CASCADE');
    table.foreign('work_id').references('id').inTable('t_work').onDelete('CASCADE');
    table.primary(['user_name', 'work_id']);
})
    .createTable('t_translate_task', (table) => {
    table.increments();
    table.timestamps(true, true);
    table.bigInteger('work_id').unsigned().notNullable().defaultTo(0);
    table.string('audio_path').notNullable().defaultTo("");
    table.integer('status').notNullable().defaultTo(0);
    table.string('worker_name').notNullable().defaultTo("");
    table.string('worker_status').notNullable().defaultTo("");
    table.string('secret').notNullable().defaultTo("");
    table.foreign('work_id').references('id').inTable('t_work');
})
    .raw(`DROP VIEW IF EXISTS staticMetadata;`)
    .raw((0, views_1.staticMetadataViewSql)())
    .then(() => {
    console.log(' * 成功构建数据库结构.');
})
    .catch((err) => {
    if (err.toString().indexOf('table `t_circle` already exists') !== -1) {
        console.log(' * 数据库结构已经存在.');
    }
    else {
        throw err;
    }
});
exports.createSchema = createSchema;
