'use strict';
/*
 * Static Build Engine.
 *
 *   buildPreview(id)  originals -> minta/img, render minta/index.html (noindex + preview bar)
 *   publish(id)       buildPreview, copy minta/img -> img, render live index.html atomically
 *   unpublish(id)     live index.html -> "no longer available" page, live img/ removed, minta kept
 *
 * The live index.html must ALWAYS exist (blank placeholder until first publish) so the web
 * server never shows a directory listing of the folder.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const config = require('./config');
const { knex, now } = require('./db');
const { t } = require('./i18n');
const images = require('./images');
const paths = require('./paths');
const icons = require('./icons');
const listingConfig = require('./listing-config');
const { esc, jsonForScript, renderFile } = require('./template');

const PLACEHOLDER_HTML = '<!-- draft -->\n';

// ---- per-listing lock: two saves of the same listing never build at the same time ----------
const locks = new Map();
function withLock(id, fn) {
  const prev = locks.get(id) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  locks.set(id, next);
  next.finally(() => { if (locks.get(id) === next) locks.delete(id); }).catch(() => {});
  return next;
}

async function writeAtomic(file, content) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  await fsp.writeFile(tmp, content);
  await fsp.rename(tmp, file);
}

async function exists(file) {
  try { await fsp.access(file); return true; } catch (e) { return false; }
}

// ---- page rendering ----------------------------------------------------------------------

function telHref(phone) {
  return String(phone || '').replace(/[^\d+]/g, '');
}

function imgName(slotId, side) {
  return slotId + '_' + side;
}

/**
 * Pure function: config + which images exist -> { html, warnings }.
 * @param o { listing, user, cfg, available:Set<string>, sizes:{name:{width,height}}, hasAgentPhoto, preview }
 */
function renderListingPage(o) {
  const { listing, user, cfg, available, sizes, preview } = o;
  const warnings = [];
  const has = n => available.has(n);
  const src = n => 'img/' + n + '.webp';
  const thumb = n => 'img/' + n + '_thumb.webp';

  if (!has('hero')) warnings.push(t('build.noHero'));
  if (!cfg.hero.title) warnings.push(t('build.noTitle'));

  const slotTitle = s => s.title || t('build.untitledSlot', { n: parseInt(s.id.slice(4), 10) });

  // Rooms: enabled photo slots that have at least one image.
  const rooms = [];
  for (const s of cfg.slots) {
    if (!s.enabled || s.type !== 'photo' || !s.slideshow) continue;
    const before = has(imgName(s.id, 'BEFORE')) ? imgName(s.id, 'BEFORE') : null;
    const after = has(imgName(s.id, 'AFTER')) ? imgName(s.id, 'AFTER') : null;
    const main = before || after;
    if (!main) {
      warnings.push(t('build.slotNoImage', { slot: slotTitle(s) }));
      continue;
    }
    const slider = !!(before && after);
    rooms.push({
      title: s.title,
      level: s.level,
      description: s.description,
      facts: s.facts,
      before: src(main),
      after: slider ? src(after) : '',
      beforeAlt: (s.title || '') + (slider ? ': ' + t('page.altNow') : ''),
      afterAlt: slider ? (s.title || '') + ': ' + t('page.altPlan') : '',
      thumb: thumb(slider ? after : main),
      levelShort: (s.level || '').split(' · ')[0],
    });
  }

  // Floor plans: enabled floorplan slots with an image. Pins carry their tooltip in data-*.
  const floorplans = [];
  for (const s of cfg.slots) {
    if (!s.enabled || s.type !== 'floorplan') continue;
    const name = imgName(s.id, 'BEFORE');
    if (!has(name)) {
      warnings.push(t('build.slotNoImage', { slot: slotTitle(s) }));
      continue;
    }
    floorplans.push({ slot: s, name });
  }

  const slotById = new Map(cfg.slots.map(s => [s.id, s]));
  const floorplansHtml = floorplans.map(({ slot, name }) => {
    const dim = sizes[name];
    const wh = dim ? ' width="' + dim.width + '" height="' + dim.height + '"' : '';
    const pins = slot.pins.map((p, i) => {
      // a photo can sit out of the slideshow and still show here; "not on floor plan" hides it
      const r = p.slotRef ? slotById.get(p.slotRef) : null;
      const ref = r && r.enabled && r.type === 'photo' && r.onPlan ? r : null;
      let img = '';
      if (ref) {
        const n = has(imgName(ref.id, 'BEFORE')) ? imgName(ref.id, 'BEFORE')
          : has(imgName(ref.id, 'AFTER')) ? imgName(ref.id, 'AFTER') : '';
        if (n) img = thumb(n);
      }
      const label = p.label || (ref && ref.title) || String(i + 1);
      const sub = img ? t('page.pinNow') : '';
      return '<button type="button" class="pin" style="left:' + p.x + '%;top:' + p.y + '%"' +
        ' data-label="' + esc(label) + '"' + (img ? ' data-img="' + esc(img) + '"' : '') +
        (sub ? ' data-sub="' + esc(sub) + '"' : '') + ' aria-label="' + esc(label) + '">' + (i + 1) + '</button>';
    }).join('');
    return '<div class="fp">' +
      '<h2>' + esc(slot.title || t('page.floorplanLabel')) + '</h2>' +
      (slot.level ? '<p class="rlvl">' + esc(slot.level) + '</p>' : '') +
      '<div class="plan-frame"><div class="plan-box">' +
      '<img src="' + esc(src(name)) + '" alt="' + esc(slot.title || t('page.floorplanLabel')) + '"' + wh + ' loading="lazy">' +
      pins + '</div></div>' +
      (slot.pins.length ? '<p class="small">' + esc(t('page.pinHint')) + '</p>' : '') +
      (slot.description ? '<p class="small">' + esc(slot.description) + '</p>' : '') +
      '</div>';
  }).join('');

  const statsHtml = cfg.hero.stats.map(s =>
    '<div><b>' + esc(s.value) + '</b><span>' + esc(s.label) + '</span></div>').join('');
  const nbHtml = cfg.neighborhood.items.map(it =>
    '<li>' + icons.svg(it.icon) + '<b>' + esc(it.value) + '</b><span>' + esc(it.label) + '</span></li>').join('');
  const thumbsHtml = rooms.map((r, i) =>
    '<button type="button" data-i="' + i + '" aria-pressed="' + (i === 0) + '">' +
    '<img src="' + esc(r.thumb) + '" alt="" loading="lazy" width="420" height="315">' +
    '<span>' + esc(r.title) + '</span><small>' + esc(r.levelShort) + '</small></button>').join('');
  const first = rooms[0] || null;
  const firstFacts = first ? first.facts.map(f =>
    '<div><h4>' + esc(f.label) + '</h4><p>' + esc(f.value) + '</p></div>').join('') : '';

  const agent = {
    name: user.full_name,
    agency: user.agency_name || '',
    phone: user.phone || '',
    phoneTel: telHref(user.phone),
  };
  const contact = cfg.contact;
  const hasContact = contact.enabled;
  if (hasContact && contact.mode === 'phone' && !agent.phone) warnings.push(t('build.noPhone'));
  const contactPhone = hasContact && contact.mode === 'phone' && !!agent.phone;
  const contactEmail = hasContact && contact.mode === 'email';

  const canonicalUrl = paths.liveUrl(listing);
  const seo = {
    metaTitle: cfg.seo.metaTitle || [cfg.hero.title, cfg.street + ', ' + cfg.settlement.name].filter(Boolean).join(' · ') + ' | koltozzide.hu',
    metaDescription: cfg.seo.metaDescription || cfg.hero.subtitle || '',
  };
  const jsonLd = {
    '@context': 'https://schema.org',
    '@type': 'RealEstateListing',
    name: seo.metaTitle,
    description: seo.metaDescription,
    url: canonicalUrl,
  };
  if (has('hero')) jsonLd.image = canonicalUrl + 'img/hero.jpg';

  const ctx = {
    seo,
    hero: cfg.hero,
    neighborhood: cfg.neighborhood,
    contact: Object.assign({}, contact, { formHeadline: contact.formHeadline || t('page.contactHeadlineDefault') }),
    legal: cfg.legal,
    street: cfg.street,
    settlement: cfg.settlement,
    listingId: cfg.listingId,
    agent,
    firstRoom: first || {},
    page: {
      canonicalUrl,
      ogImage: canonicalUrl + 'img/hero.jpg',
      jsonLd: jsonForScript(jsonLd),
      year: new Date().getFullYear(),
      heroClass: has('hero') ? '' : ' nohero',
      roomsClass: rooms.length === 1 ? ' onlyone' : '',
      firstRoomBaClass: first && first.after ? '' : ' single',
      contactClass: contactPhone ? ' phone-only' : '',
      dataJson: jsonForScript({
        rooms: rooms.map(r => ({
          title: r.title, level: r.level, description: r.description, facts: r.facts,
          before: r.before, after: r.after, beforeAlt: r.beforeAlt, afterAlt: r.afterAlt,
        })),
        strings: { formThanks: t('page.formThanks'), formInvalid: t('page.formInvalid') },
      }),
    },
    html: {
      stats: statsHtml,
      neighborhood: nbHtml,
      thumbs: thumbsHtml,
      firstRoomFacts: firstFacts,
      firstRoomAfterImg: first && first.after
        ? '<img class="aft" src="' + esc(first.after) + '" alt="' + esc(first.afterAlt) + '">'
        : '<img class="aft" alt="">',
      floorplans: floorplansHtml,
    },
    if: {
      preview: !!preview,
      hasHero: has('hero'),
      hasLead: !!cfg.hero.lead,
      hasSub: !!(cfg.hero.lead || cfg.hero.subtitle),
      hasCta: !!cfg.hero.ctaText,
      hasStats: cfg.hero.stats.length > 0,
      hasDisclaimer: !!(cfg.hero.disclaimerTitle || cfg.hero.disclaimerText),
      hasNeighborhood: cfg.neighborhood.enabled && cfg.neighborhood.items.length > 0,
      hasRooms: rooms.length > 0,
      hasFloorplans: floorplans.length > 0,
      hasContact: contactPhone || contactEmail,
      contactPhone,
      contactEmail,
      showPhone: !!agent.phone && (contactPhone || contact.showPhone),
      hasAgentPhoto: !!o.hasAgentPhoto,
      hasLegal: !!cfg.legal.disclaimer,
    },
  };
  if (cfg.neighborhood.enabled && !cfg.neighborhood.items.length) warnings.push(t('build.emptyNeighborhood'));

  return { html: renderFile('vantara/index.html', ctx), warnings };
}

/**
 * The listing editor's canvas: the real template with EVERY section and optional element present
 * (the editor script fills, hides and dims them from the live config), served from the portal
 * with <base href> pointing at the listing's minta/ folder so relative img/ paths resolve.
 * Never written to disk, never public.
 */
function renderCanvas(listing, user, cfg) {
  const agent = { name: user.full_name, agency: user.agency_name || '', phone: user.phone || '', phoneTel: telHref(user.phone) };
  const ctx = {
    seo: { metaTitle: cfg.street + ' · ' + cfg.settlement.name, metaDescription: '' },
    hero: cfg.hero,
    neighborhood: cfg.neighborhood,
    contact: Object.assign({}, cfg.contact, { formHeadline: cfg.contact.formHeadline }),
    legal: cfg.legal,
    street: cfg.street,
    settlement: cfg.settlement,
    listingId: cfg.listingId,
    agent,
    firstRoom: {},
    page: {
      canonicalUrl: '', ogImage: '', jsonLd: '{}', year: new Date().getFullYear(),
      heroClass: '', roomsClass: '', firstRoomBaClass: '', contactClass: '',
      // the template's own script runs with no rooms: the editor drives the room carousel itself
      dataJson: jsonForScript({ rooms: [], strings: { formThanks: t('page.formThanks'), formInvalid: t('page.formInvalid') } }),
    },
    html: { stats: '', neighborhood: '', thumbs: '', firstRoomFacts: '', firstRoomAfterImg: '<img class="aft" alt="">', floorplans: '' },
    if: {
      preview: false, hasHero: true, hasLead: true, hasSub: true, hasCta: true, hasStats: true, hasDisclaimer: true,
      hasNeighborhood: true, hasRooms: true, hasFloorplans: true, hasContact: true, contactPhone: true, contactEmail: true,
      showPhone: !!agent.phone, hasAgentPhoto: !!user.photo_file, hasLegal: true,
    },
  };
  const base = '<base href="' + esc(paths.previewPath(listing)) + '">';
  return renderFile('vantara/index.html', ctx)
    .replace('<head>', '<head>\n' + base + '\n<meta name="robots" content="noindex, nofollow">');
}

// ---- build steps -------------------------------------------------------------------------

async function loadListing(id) {
  const listing = await knex('listings').where({ id }).first();
  if (!listing) throw new Error('listing not found: ' + id);
  const user = await knex('users').where({ id: listing.user_id }).first();
  return { listing, user, cfg: listingConfig.fromListing(listing) };
}

async function ensurePlaceholder(listing) {
  const file = path.join(paths.liveDir(listing), 'index.html');
  if (!(await exists(file))) await writeAtomic(file, PLACEHOLDER_HTML);
  // The town folder (/<agent>/<town>/) gets a tiny redirect up to the agent page instead of a directory listing.
  const townIndex = path.join(paths.settlementDir(listing), 'index.html');
  if (!(await exists(townIndex))) {
    await writeAtomic(townIndex, '<!DOCTYPE html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=../"><link rel="canonical" href="../">\n');
  }
}

/** Remove everything in dir that isn't in `keep` (file names). */
async function pruneDir(dir, keep) {
  let files = [];
  try { files = await fsp.readdir(dir); } catch (e) { return; }
  await Promise.all(files.filter(f => !keep.has(f)).map(f => fsp.rm(path.join(dir, f), { force: true, recursive: true })));
}

/** Render originals into minta/img. Returns { available:Set, sizes, hasAgentPhoto, keep:Set }. */
async function renderImages(listing, user) {
  const outDir = path.join(paths.previewDir(listing), 'img');
  const sources = await images.listSources(listing.id);
  const available = new Set();
  const keep = new Set();
  const sizes = {};
  for (const name of Object.keys(sources)) {
    await images.render(sources[name], outDir, name);
    available.add(name);
    images.outputNames(name).forEach(f => keep.add(f));
  }
  // Floor plan images need their aspect ratio in the HTML so pins don't jump while loading.
  for (const name of available) {
    if (name.endsWith('_BEFORE')) sizes[name] = await images.size(path.join(outDir, name + '.webp'));
  }
  const hasAgentPhoto = user && user.photo_file ? await images.renderAgentPhoto(user.id, outDir) : false;
  if (hasAgentPhoto) { keep.add('agent.webp'); keep.add('agent.jpg'); }
  await pruneDir(outDir, keep);
  return { available, sizes, hasAgentPhoto, keep };
}

async function buildPreviewUnlocked(id) {
  const { listing, user, cfg } = await loadListing(id);
  await ensurePlaceholder(listing);
  const imgs = await renderImages(listing, user);
  const { html, warnings } = renderListingPage({
    listing, user, cfg, available: imgs.available, sizes: imgs.sizes, hasAgentPhoto: imgs.hasAgentPhoto, preview: true,
  });
  await writeAtomic(path.join(paths.previewDir(listing), 'index.html'), html);
  await knex('listings').where({ id }).update({ last_preview_at: now() });
  return { warnings, listing, user, cfg, imgs };
}

function buildPreview(id) {
  return withLock(id, () => buildPreviewUnlocked(id));
}

/** Throws { userKey: 'publish.limitReached' } when the agent has no live slot left. */
async function checkLimit(listing, user) {
  if (listing.status === 'published') return;
  const row = await knex('listings').where({ user_id: user.id, status: 'published' }).count({ n: 'id' }).first();
  if (Number(row.n) >= user.listing_limit) {
    const e = new Error('limit');
    e.userKey = 'publish.limitReached';
    e.vars = { max: user.listing_limit };
    throw e;
  }
}

/**
 * @param opts.refresh  re-render an already-live listing (Rebuild All / dev restart) without
 *                      touching its status or timestamps; a real PUBLISH leaves it false.
 */
function publish(id, opts) {
  const refresh = !!(opts && opts.refresh);
  return withLock(id, async () => {
    const pre = await loadListing(id);
    await checkLimit(pre.listing, pre.user);
    const { listing, user, cfg, imgs } = await buildPreviewUnlocked(id);

    // 1) images first, so the new HTML never points at a missing file
    const from = path.join(paths.previewDir(listing), 'img');
    const to = path.join(paths.liveDir(listing), 'img');
    await fsp.mkdir(to, { recursive: true });
    for (const f of imgs.keep) await fsp.copyFile(path.join(from, f), path.join(to, f));

    // 2) live HTML via tmp + rename
    const { html, warnings } = renderListingPage({
      listing, user, cfg, available: imgs.available, sizes: imgs.sizes, hasAgentPhoto: imgs.hasAgentPhoto, preview: false,
    });
    await writeAtomic(path.join(paths.liveDir(listing), 'index.html'), html);

    // 3) only now drop images the new page no longer uses
    await pruneDir(to, imgs.keep);

    if (!refresh) {
      const ts = now();
      await knex('listings').where({ id }).update({ status: 'published', last_published_at: ts, updated_at: ts });
      await require('./landing').rebuild();
    }
    return { warnings };
  });
}

async function writeUnavailable(listing, cfg) {
  const html = renderFile('unavailable.html', {
    street: cfg.street,
    settlement: cfg.settlement,
    page: { home: config.homePath, assets: config.basePath + '/assets', year: new Date().getFullYear() },
  });
  await writeAtomic(path.join(paths.liveDir(listing), 'index.html'), html);
}

function unpublish(id) {
  return withLock(id, async () => {
    const { listing, cfg } = await loadListing(id);
    if (listing.status !== 'published') return;
    await writeUnavailable(listing, cfg);
    await fsp.rm(path.join(paths.liveDir(listing), 'img'), { recursive: true, force: true });
    await knex('listings').where({ id }).update({ status: 'archived', updated_at: now() });
    await require('./landing').rebuild();
  });
}

/**
 * Admin "Rebuild All" (and `npm run dev` restarts): re-render every preview, live page,
 * "no longer available" page and the landing page. Never changes status or timestamps.
 */
async function rebuildAll() {
  const rows = await knex('listings').select('id', 'status');
  const results = { ok: 0, failed: [] };
  for (const r of rows) {
    try {
      if (r.status === 'published') {
        await publish(r.id, { refresh: true });
      } else {
        const { listing, cfg } = await buildPreview(r.id);
        if (r.status === 'archived') await withLock(r.id, () => writeUnavailable(listing, cfg));
      }
      results.ok++;
    } catch (e) {
      results.failed.push({ id: r.id, error: e.message });
    }
  }
  await require('./landing').rebuild();
  return results;
}

module.exports = { buildPreview, publish, unpublish, rebuildAll, ensurePlaceholder, renderListingPage, renderCanvas, writeAtomic, withLock };
