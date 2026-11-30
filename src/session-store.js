'use strict';
// Minimal express-session store on the `sessions` table (works on SQLite and MySQL 5.5).
const session = require('express-session');
const { knex } = require('./db');

const toDateTime = d => d.toISOString().slice(0, 19).replace('T', ' ');

class KnexStore extends session.Store {
  constructor(ttlMs) {
    super();
    this.ttlMs = ttlMs;
    const timer = setInterval(() => {
      knex('sessions').where('expires', '<', toDateTime(new Date())).del().catch(() => {});
    }, 60 * 60 * 1000);
    timer.unref();
  }

  expiresFor(sess) {
    const exp = sess && sess.cookie && sess.cookie.expires
      ? new Date(sess.cookie.expires)
      : new Date(Date.now() + this.ttlMs);
    return toDateTime(exp);
  }

  get(sid, cb) {
    knex('sessions').where({ sid }).first()
      .then(row => {
        if (!row || row.expires < toDateTime(new Date())) return cb(null, null);
        cb(null, JSON.parse(row.sess));
      })
      .catch(cb);
  }

  set(sid, sess, cb) {
    const row = { sid, sess: JSON.stringify(sess), expires: this.expiresFor(sess) };
    knex('sessions').where({ sid }).update({ sess: row.sess, expires: row.expires })
      .then(n => (n ? null : knex('sessions').insert(row)))
      .then(() => cb && cb(null))
      .catch(err => cb && cb(err));
  }

  touch(sid, sess, cb) {
    knex('sessions').where({ sid }).update({ expires: this.expiresFor(sess) })
      .then(() => cb && cb(null))
      .catch(err => cb && cb(err));
  }

  destroy(sid, cb) {
    knex('sessions').where({ sid }).del()
      .then(() => cb && cb(null))
      .catch(err => cb && cb(err));
  }
}

module.exports = KnexStore;
