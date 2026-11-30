'use strict';
/*
 * Create (or refresh) 5 test agents in the database configured by .env.
 *   agent1@koltozzide.hu ... agent5@koltozzide.hu, password "agent123", status active, limit 5.
 *
 * Usage: node tools/seed-test-agents.js [photo-dir]
 *   photo-dir (optional) holds agent1.png ... agent5.png (any jpg/png/webp works) for profile photos.
 *
 * Re-runnable: existing agents are updated by email, never duplicated. Listings are not touched.
 * TEST DATA ONLY: never run this against production.
 */
const fs = require('fs');
const path = require('path');
const config = require('../src/config');
const { knex, now } = require('../src/db');
const auth = require('../src/auth');
const images = require('../src/images');

const PASSWORD = 'agent123';
const AGENTS = [
  { n: 1, full_name: 'Kovács Anna', agency_name: 'Otthonpont Ingatlan', phone: '+36 30 555 0101' },
  { n: 2, full_name: 'Nagy Péter', agency_name: 'Kertváros Ingatlaniroda', phone: '+36 20 555 0102' },
  { n: 3, full_name: 'Szabó Eszter', agency_name: 'Balatoni Házak', phone: '+36 70 555 0103' },
  { n: 4, full_name: 'Tóth Gábor', agency_name: 'Városi Lakások', phone: '+36 30 555 0104' },
  { n: 5, full_name: 'Varga Réka', agency_name: 'Pest Megyei Otthonok', phone: '+36 20 555 0105' },
];

function findPhoto(dir, n) {
  if (!dir) return null;
  for (const ext of ['png', 'jpg', 'jpeg', 'webp']) {
    const f = path.join(dir, 'agent' + n + '.' + ext);
    if (fs.existsSync(f)) return f;
  }
  return null;
}

(async () => {
  const photoDir = process.argv[2] ? path.resolve(process.argv[2]) : null;
  await knex.migrate.latest();
  const hash = await auth.hashPassword(PASSWORD);
  console.log('database: ' + (config.db.client === 'mysql' ? 'mysql ' + config.db.mysql.database : config.db.sqliteFile));

  for (const a of AGENTS) {
    const email = 'agent' + a.n + '@koltozzide.hu';
    const ts = now();
    const fields = {
      full_name: a.full_name, agency_name: a.agency_name, phone: a.phone,
      password_hash: hash, role: 'agent', status: 'active', listing_limit: 5, updated_at: ts,
    };
    let user = await knex('users').where({ email }).first();
    if (user) {
      await knex('users').where({ id: user.id }).update(fields);
    } else {
      await knex('users').insert(Object.assign({ email, created_at: ts }, fields));
      user = await knex('users').where({ email }).first();
    }

    const photo = findPhoto(photoDir, a.n);
    let photoNote = 'no photo';
    if (photo) {
      const file = await images.saveAgentPhoto(user.id, fs.readFileSync(photo));
      await knex('users').where({ id: user.id }).update({ photo_file: file });
      photoNote = 'photo ' + path.basename(photo);
    }
    console.log(`${email}  #${user.id}  ${a.full_name} (${a.agency_name})  ${photoNote}`);
  }
  console.log('password for all: ' + PASSWORD);
  await knex.destroy();
})().catch(async e => { console.error(e); await knex.destroy(); process.exit(1); });
