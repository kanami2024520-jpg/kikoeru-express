exports.up = async function (knex) {
    if (!(await knex.schema.hasTable('t_playlist'))) {
        await knex.schema.createTable('t_playlist', (table) => {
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
        });
    }
    if (!(await knex.schema.hasTable('r_playlist_work'))) {
        await knex.schema.createTable('r_playlist_work', (table) => {
            table.integer('playlist_id').unsigned().notNullable();
            table.bigInteger('work_id').unsigned().notNullable();
            table.integer('position').notNullable().defaultTo(0);
            table.timestamp('added_at').notNullable().defaultTo(knex.fn.now());
            table.primary(['playlist_id', 'work_id']);
            table.foreign('playlist_id').references('id').inTable('t_playlist').onDelete('CASCADE');
            table.foreign('work_id').references('id').inTable('t_work').onDelete('CASCADE');
            table.index(['playlist_id', 'position'], 'r_playlist_work_pos');
            table.index(['work_id'], 'r_playlist_work_work');
        });
    }
};
exports.down = async function (knex) {
    await knex.schema.dropTableIfExists('r_playlist_work');
    await knex.schema.dropTableIfExists('t_playlist');
};
