'use strict';
const knex = require('knex')(require('../knexfile'));

// DATETIME values as 'YYYY-MM-DD HH:MM:SS' UTC strings: identical in SQLite and MySQL 5.5.
function now() {
  return new Date().toISOString().slice(0, 19).replace('T', ' ');
}

module.exports = { knex, now };
