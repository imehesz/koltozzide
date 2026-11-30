'use strict';
// Public site pages around the listings, all static:
//   PUBLIC_WEB_ROOT/index.html          landing page: the agents who have live listings
//   PUBLIC_WEB_ROOT/<agent-slug>/       agent page: only that agent's live listings
// Rebuilt on publish / unpublish / startup / admin rebuild / agent profile changes.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const config = require('./config');
const { knex } = require('./db');
const agents = require('./agents');
const images = require('./images');
const listingConfig = require('./listing-config');
const paths = require('./paths');
const { esc, renderFile } = require('./template');

let pending = null;

// Repo site-assets/ (illustrations, icons) -> PUBLIC_WEB_ROOT/assets/, copying only what changed.
// On production site-assets/ isn't deployed with the app (the web deploy puts the images straight
// into PUBLIC_WEB_ROOT/assets/), so a missing folder just means there's nothing to sync.
async function syncAssets() {
  const from = path.join(config.root, 'site-assets');
  if (!fs.existsSync(from)) return;
  const to = path.join(config.publicWebRoot, 'assets');
  await fsp.mkdir(to, { recursive: true });
  for (const f of await fsp.readdir(from)) {
    const src = path.join(from, f);
    const dst = path.join(to, f);
    const [a, b] = await Promise.all([fsp.stat(src), fsp.stat(dst).catch(() => null)]);
    if (!b || b.size !== a.size || b.mtimeMs < a.mtimeMs) await fsp.copyFile(src, dst);
  }
}

/** A listing card. `href` is relative to the page the card sits on. */
function listingCard(l, href) {
  const cfg = listingConfig.fromListing(l);
  const stats = cfg.hero.stats.slice(0, 3).map(s =>
    '<li><b>' + esc(s.value) + '</b> ' + esc(s.label) + '</li>').join('');
  return '<a class="card" href="' + esc(href) + '">' +
    '<div class="ph"><picture><source srcset="' + esc(href) + 'img/hero_thumb.webp" type="image/webp">' +
    '<img src="' + esc(href) + 'img/hero_thumb.jpg" alt="" loading="lazy" width="420" height="280" onerror="this.parentNode.style.display=\'none\'"></picture></div>' +
    '<div class="body"><span class="where">' + esc(cfg.street) + ' · ' + esc(cfg.settlement.name) + '</span>' +
    '<h3>' + esc(cfg.hero.title || cfg.street) + '</h3>' +
    (stats ? '<ul>' + stats + '</ul>' : '') +
    '</div></a>';
}

/** Agent photo, or their initial when there is none. `imgBase` = URL of the agent's img/ folder. */
function avatar(u, imgBase) {
  if (u.hasPhoto) {
    return '<picture><source srcset="' + esc(imgBase) + 'agent.webp" type="image/webp">' +
      '<img src="' + esc(imgBase) + 'agent.jpg" alt="' + esc(u.full_name) + '" loading="lazy" width="160" height="160"></picture>';
  }
  return '<span>' + esc((u.full_name || '?').trim().slice(0, 1).toUpperCase()) + '</span>';
}

function agentCard(u, count) {
  const href = u.slug + '/';
  return '<a class="agent-card" href="' + esc(href) + '">' +
    '<div class="avatar">' + avatar(u, href + 'img/') + '</div>' +
    '<div class="agent-body"><h3>' + esc(u.full_name) + '</h3>' +
    (u.agency_name ? '<span class="agency">' + esc(u.agency_name) + '</span>' : '') +
    '<span class="count">' + esc(require('./i18n').t('landing.agentListingCount', { n: count })) + '</span>' +
    '</div></a>';
}

/** Copy the agent's profile photo into <agent>/img/ (only when it changed); false = no photo. */
async function syncAgentPhoto(u) {
  const dir = path.join(paths.agentDir(u.slug), 'img');
  if (!u.photo_file) {
    await fsp.rm(dir, { recursive: true, force: true });
    return false;
  }
  const [src, dst] = await Promise.all([
    fsp.stat(images.agentPhotoPath(u.id)).catch(() => null),
    fsp.stat(path.join(dir, 'agent.jpg')).catch(() => null),
  ]);
  if (!src) return false;
  if (dst && dst.mtimeMs >= src.mtimeMs) return true;
  return images.renderAgentPhoto(u.id, dir);
}

function basePage() {
  return {
    year: new Date().getFullYear(),
    portalUrl: config.portalPath + '/',
    assets: config.basePath + '/assets',
    home: config.homePath,
  };
}

async function rebuildNow() {
  const { writeAtomic } = require('./build');
  await syncAssets();
  await agents.ensureAllSlugs();

  const live = await knex('listings')
    .where({ status: 'published' })
    .orderBy('last_published_at', 'desc')
    .select('*');
  const byAgent = new Map();
  for (const l of live) {
    if (!byAgent.has(l.user_id)) byAgent.set(l.user_id, []);
    byAgent.get(l.user_id).push(l);
  }

  // ---- one page per agent (pending accounts have nothing public yet) ----
  const users = await knex('users').whereNot({ status: 'pending' }).orderBy('full_name');
  for (const u of users) {
    const own = byAgent.get(u.id) || [];
    u.hasPhoto = await syncAgentPhoto(u);
    const html = renderFile('agent.html', {
      agent: {
        name: u.full_name,
        agency: u.agency_name || '',
        phone: u.phone || '',
        phoneTel: String(u.phone || '').replace(/[^\d+]/g, ''),
      },
      page: Object.assign(basePage(), { canonicalUrl: paths.agentUrl(u.slug), count: own.length }),
      html: {
        avatar: avatar(u, 'img/'),
        // listings sit under the agent's folder, so their links are relative to it
        cards: own.map(l => listingCard(l, l.settlement_slug + '/' + l.listing_slug + '/')).join(''),
      },
      if: {
        hasListings: own.length > 0,
        noListings: own.length === 0,
        hasAgency: !!u.agency_name,
        hasPhone: !!u.phone,
        demo: config.comingSoon,
      },
    });
    await writeAtomic(path.join(paths.agentDir(u.slug), 'index.html'), html);
  }

  // ---- landing page: active agents with at least one live listing ----
  const listed = users.filter(u => u.status === 'active' && byAgent.has(u.id));
  const page = Object.assign(basePage(), {
    canonicalUrl: config.publicUrl + '/',
    home: config.comingSoon ? 'demo.html' : './',
    count: listed.length,
  });
  const html = renderFile('landing.html', {
    page,
    html: { agents: listed.map(u => agentCard(u, byAgent.get(u.id).length)).join('') },
    if: { hasAgents: listed.length > 0, noAgents: listed.length === 0, demo: config.comingSoon },
  });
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
