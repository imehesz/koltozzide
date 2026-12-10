'use strict';
/*
 * Forgotten password ("Elfelejtetted a jelszavad?").
 *   password_resets          one row per emailed reset link. Only the SHA-256 hash of the token is
 *                            stored (64 hex chars), so a DB leak doesn't hand out working links.
 *                            A row is usable while used_at IS NULL and expires_at is in the future.
 *   users.password_changed_at set whenever a password is reset; sessions that logged in before it
 *                            are treated as logged out (other devices get signed out).
 * MySQL 5.5: plain DATETIME columns set by the app, utf8mb4, unique key well under 767 bytes.
 */

function mysqlTable(knex, t) {
  if (knex.client.config.client === 'mysql2') {
    t.engine('InnoDB');
    t.charset('utf8mb4');
    t.collate('utf8mb4_unicode_ci');
  }
}

exports.up = async function (knex) {
  await knex.schema.createTable('password_resets', t => {
    mysqlTable(knex, t);
    t.increments('id').primary();
    t.integer('user_id').unsigned().notNullable().references('id').inTable('users');
    t.string('token_hash', 64).notNullable().unique();
    t.dateTime('expires_at').notNullable();
    t.dateTime('used_at');
    t.string('request_ip', 45); // IPv6 max length; for rate limiting / abuse checks only
    t.dateTime('created_at').notNullable();
    t.index(['user_id']);
  });
  await knex.schema.alterTable('users', t => {
    t.dateTime('password_changed_at');
  });
};

exports.down = async function (knex) {
  await knex.schema.alterTable('users', t => {
    t.dropColumn('password_changed_at');
  });
  await knex.schema.dropTableIfExists('password_resets');
};
