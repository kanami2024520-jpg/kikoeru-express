exports.up = async function (knex) {
    await knex.raw('UPDATE t_work SET original_work_id = id WHERE original_work_id IS NULL OR original_work_id = 0;');
};
exports.down = async function () {
};
