'use strict';
// Shared by the app (src/db.js) and the knex CLI (`npm run migrate`).
const fs = require('fs');
const path = require('path');
const config = require('./src/config');

function knexConfig() {
  const migrations = { directory: path.join(__dirname, 'migrations') };

  if (config.db.client === 'mysql') {
    return {
      client: 'mysql2',
      connection: Object.assign({}, config.db.mysql, {
        charset: 'utf8mb4',
        // MySQL 5.5 DATETIME has no timezone; we always write UTC.
        timezone: 'Z',
        dateStrings: true,
      }),
      pool: { min: 0, max: 10 },
      migrations,
    };
  }

  fs.mkdirSync(path.dirname(config.db.sqliteFile), { recursive: true });
  return {
    client: 'sqlite3',
    connection: { filename: config.db.sqliteFile },
    useNullAsDefault: true,
    pool: {
      afterCreate: (conn, done) => conn.run('PRAGMA foreign_keys = ON', done),
    },
    migrations,
  };
}

module.exports = knexConfig();
