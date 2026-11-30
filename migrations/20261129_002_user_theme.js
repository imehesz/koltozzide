'use strict';
// Portal colour theme preference per user: 'light' | 'dark'.
exports.up = async function (knex) {
  await knex.schema.alterTable('users', t => {
    t.string('ui_theme', 10).notNullable().defaultTo('light');
  });
};

exports.down = async function (knex) {
  await knex.schema.alterTable('users', t => {
    t.dropColumn('ui_theme');
  });
};
