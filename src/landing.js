'use strict';
// Public landing page: PUBLIC_WEB_ROOT/index.html, a static grid of every LIVE listing.
// Rebuilt on publish / unpublish / startup / admin rebuild.
const path = require('path');
const config = require('./config');
const { knex } = require('./db');
const listingConfig = require('./listing-config');
const { esc, renderFile } = require('./template');

let pending = null;

// Repo site-assets/ (illustrations, icons) -> PUBLIC_WEB_ROOT/assets/, copying only what changed.
// On production site-assets/ isn't deployed with the app (the web deploy puts the images straight
// into PUBLIC_WEB_ROOT/assets/), so a missing folder just means there's nothing to sync.
async function syncAssets() {
  const fsp = require('fs').promises;
  const from = path.join(config.root, 'site-assets');
  if (!require('fs').existsSync(from)) return;
  const to = path.join(config.publicWebRoot, 'assets');
  await fsp.mkdir(to, { recursive: true });
  for (const f of await fsp.readdir(from)) {
    const src = path.join(from, f);
    const dst = path.join(to, f);
    const [a, b] = await Promise.all([fsp.stat(src), fsp.stat(dst).catch(() => null)]);
    if (!b || b.size !== a.size || b.mtimeMs < a.mtimeMs) await fsp.copyFile(src, dst);
  }
}

async function rebuildNow() {
  await syncAssets();
  const rows = await knex('listings')
    .where({ status: 'published' })
    .orderBy('last_published_at', 'desc')
    .select('*');

  const cards = rows.map(l => {
    const cfg = listingConfig.fromListing(l);
    const href = l.settlement_slug + '/' + l.listing_slug + '/';
    const stats = cfg.hero.stats.slice(0, 3).map(s =>
      '<li><b>' + esc(s.value) + '</b> ' + esc(s.label) + '</li>').join('');
    return '<a class="card" href="' + esc(href) + '">' +
      '<div class="ph"><picture><source srcset="' + esc(href) + 'img/hero_thumb.webp" type="image/webp">' +
      '<img src="' + esc(href) + 'img/hero_thumb.jpg" alt="" loading="lazy" width="420" height="280" onerror="this.parentNode.style.display=\'none\'"></picture></div>' +
      '<div class="body"><span class="where">' + esc(cfg.street) + ' · ' + esc(cfg.settlement.name) + '</span>' +
      '<h3>' + esc(cfg.hero.title || cfg.street) + '</h3>' +
      (stats ? '<ul>' + stats + '</ul>' : '') +
      '</div></a>';
  }).join('');

  const page = {
    year: new Date().getFullYear(),
    portalUrl: config.portalPath + '/',
    assets: config.basePath + '/assets',
    canonicalUrl: config.publicUrl + '/',
    home: config.comingSoon ? 'demo.html' : './',
    count: rows.length,
  };
  const html = renderFile('landing.html', {
    page,
    html: { cards },
    if: { hasListings: rows.length > 0, noListings: rows.length === 0, demo: config.comingSoon },
  });
  const { writeAtomic } = require('./build');
  const fsp = require('fs').promises;
  const demoFile = path.join(config.publicWebRoot, 'demo.html');
  if (config.comingSoon) {
    // Soft release: the real landing page lives at demo.html for testers, index.html is the teaser.
    await writeAtomic(demoFile, html);
    await writeAtomic(path.join(config.publicWebRoot, 'index.html'), renderFile('coming-soon.html', { page }));
  } else {
    await writeAtomic(path.join(config.publicWebRoot, 'index.html'), html);
    await fsp.unlink(demoFile).catch(() => {});
  }
}

// Coalesce bursts (Rebuild All publishes every listing) into one write at the end of the burst.
function rebuild() {
  if (!pending) {
    pending = new Promise(r => setImmediate(r)).then(rebuildNow).finally(() => { pending = null; });
  }
  return pending;
}

module.exports = { rebuild };
