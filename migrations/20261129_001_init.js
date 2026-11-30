'use strict';
/*
 * MySQL 5.5 rules followed here:
 *  - no JSON columns (config lives in LONGTEXT)
 *  - utf8mb4 + utf8mb4_unicode_ci on every table
 *  - InnoDB index keys max 767 bytes = 191 utf8mb4 chars. The (settlement_slug, listing_slug)
 *    composite unique is 60 + 90 = 150 chars = 600 bytes.
 *  - timestamps are plain DATETIME set by the app (only one CURRENT_TIMESTAMP column allowed in 5.5)
 */

function mysqlTable(knex, t) {
  if (knex.client.config.client === 'mysql2') {
    t.engine('InnoDB');
    t.charset('utf8mb4');
    t.collate('utf8mb4_unicode_ci');
  }
}

exports.up = async function (knex) {
  await knex.schema.createTable('users', t => {
    mysqlTable(knex, t);
    t.increments('id').primary();
    t.string('email', 191).notNullable().unique();
    t.string('password_hash', 255).notNullable();
    t.string('full_name', 150).notNullable();
    t.string('agency_name', 150);
    t.string('phone', 50);
    t.string('photo_file', 100); // file name inside DATA_DIR/agents/, null = no photo
    t.string('role', 20).notNullable().defaultTo('agent'); // 'superadmin' | 'agent'
    t.string('status', 20).notNullable().defaultTo('pending'); // 'pending' | 'active' | 'suspended'
    t.integer('listing_limit').notNullable().defaultTo(5); // max LIVE listings
    t.text('operating_areas_json'); // reserved, not used in the prototype
    t.dateTime('created_at').notNullable();
    t.dateTime('updated_at').notNullable();
  });

  await knex.schema.createTable('listings', t => {
    mysqlTable(knex, t);
    t.increments('id').primary();
    t.integer('user_id').unsigned().notNullable().references('id').inTable('users');
    t.string('settlement_slug', 60).notNullable();
    t.string('settlement_name', 100).notNullable();
    t.string('street_name', 150).notNullable();
    t.string('listing_slug', 90); // "<street-slug>-<id>", set right after insert
    t.string('status', 20).notNullable().defaultTo('draft'); // 'draft' | 'published' | 'archived'
    t.text('config_json', 'longtext').notNullable();
    t.dateTime('last_preview_at');
    t.dateTime('last_published_at');
    t.dateTime('created_at').notNullable();
    t.dateTime('updated_at').notNullable();
    t.unique(['settlement_slug', 'listing_slug']);
    t.index(['user_id']);
    t.index(['status']);
  });

  await knex.schema.createTable('sessions', t => {
    mysqlTable(knex, t);
    t.string('sid', 128).primary();
    t.text('sess').notNullable();
    t.dateTime('expires').notNullable();
    t.index(['expires']);
  });
};

exports.down = async function (knex) {
  await knex.schema.dropTableIfExists('sessions');
  await knex.schema.dropTableIfExists('listings');
  await knex.schema.dropTableIfExists('users');
};
