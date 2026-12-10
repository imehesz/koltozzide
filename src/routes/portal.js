'use strict';
const express = require('express');
const multer = require('multer');
const config = require('../config');
const { knex, now } = require('../db');
const { t, clientStrings } = require('../i18n');
const auth = require('../auth');
const build = require('../build');
const images = require('../images');
const listings = require('../listings');
const listingConfig = require('../listing-config');
const paths = require('../paths');
const icons = require('../icons');
const zipImport = require('../zip-import');

const router = express.Router();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1 } });
const P = config.portalPath;

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const clip = (v, n) => String(v || '').trim().slice(0, n);

function flash(req, type, key, vars) {
  req.session.flash = { type, text: t(key, vars) };
}

// ---- auth -----------------------------------------------------------------------------------

router.get('/login', (req, res) => {
  if (req.user) return res.redirect(P + '/');
  res.render('login', { title: t('login.title'), email: '', error: null });
});

router.post('/login', wrap(async (req, res, next) => {
  const email = clip(req.body.email, 191).toLowerCase();
  const u = await knex('users').where({ email }).first();
  const ok = u && (await auth.checkPassword(req.body.password, u.password_hash));
  let error = null;
  if (!ok) error = t('login.bad');
  else if (u.status === 'pending') error = t('login.pending');
  else if (u.status !== 'active') error = t('login.suspended');
  if (error) return res.status(401).render('login', { title: t('login.title'), email, error });

  auth.logInAndRedirect(req, res, next, u, P + (u.role === 'superadmin' ? '/admin' : '/'));
}));

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect(P + '/login'));
});

router.get('/register', (req, res) => {
  if (req.user) return res.redirect(P + '/');
  res.render('register', { title: t('register.title'), form: {}, error: null });
});

router.post('/register', wrap(async (req, res) => {
  const form = auth.readAgentForm(req.body);
  const pw = String(req.body.password || '');
  const errKey = await auth.agentFormError(form, pw);
  if (errKey) return res.status(400).render('register', { title: t('register.title'), form, error: t(errKey) });

  const ts = now();
  await knex('users').insert(Object.assign({}, form, {
    password_hash: await auth.hashPassword(pw),
    role: 'agent',
    status: 'pending',
    created_at: ts,
    updated_at: ts,
  }));
  await require('../agents').ensureSlug(await knex('users').where({ email: form.email }).first());
  res.render('register-done', { title: t('register.doneTitle') });
}));

// ---- forgotten password ----------------------------------------------------------------------

// The visitor's real IP: behind Cloudflare -> Apache -> Node, req.ip is a Cloudflare edge address
// (shared by many people), so prefer the header Cloudflare adds. It can be faked by someone hitting
// the server directly, which only dodges THIS limit; the per-account limit lives in the DB.
const clientIp = req => req.get('cf-connecting-ip') || req.ip;

// Per-IP limit on the forgot form, in memory (resets on restart; fine for one small process).
const FORGOT_MAX_PER_IP = 10;
const FORGOT_WINDOW_MS = 15 * 60 * 1000;
const forgotHits = new Map(); // ip -> [timestamps]
function forgotTooMany(ip) {
  const cutoff = Date.now() - FORGOT_WINDOW_MS;
  const hits = (forgotHits.get(ip) || []).filter(ts => ts > cutoff);
  hits.push(Date.now());
  forgotHits.set(ip, hits);
  if (forgotHits.size > 5000) { // don't grow forever: drop IPs with nothing recent
    for (const [k, v] of forgotHits) if (!v.some(ts => ts > cutoff)) forgotHits.delete(k);
  }
  return hits.length > FORGOT_MAX_PER_IP;
}

router.get('/forgot', (req, res) => {
  if (req.user) return res.redirect(P + '/');
  res.render('forgot', { title: t('forgot.title'), email: '', error: null, sent: false });
});

router.post('/forgot', (req, res) => {
  const email = clip(req.body.email, 191).toLowerCase();
  const view = { title: t('forgot.title'), email, error: null, sent: false };
  if (!auth.EMAIL_RE.test(email)) return res.status(400).render('forgot', Object.assign(view, { error: t('register.badEmail') }));
  const ip = clientIp(req);
  if (forgotTooMany(ip)) return res.status(429).render('forgot', Object.assign(view, { error: t('forgot.tooMany') }));

  // Not awaited on purpose: the answer must come back equally fast whether or not the address has an
  // account (sending takes a second), otherwise the timing would tell. Failures only go to the log.
  require('../password-reset').requestReset(email, ip)
    .then(outcome => { if (outcome !== 'sent') console.log('[forgot] %s: %s', email, outcome); })
    .catch(e => console.error('[forgot] sending failed for %s: %s', email, e.message));
  res.render('forgot', Object.assign(view, { sent: true }));
});

// ---- set a new password from the emailed link ----------------------------------------------------

// The token sits in the URL: never send it on as a Referer (the page loads Google Fonts) and never
// let a browser or proxy cache the page.
function resetHeaders(res) {
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Cache-Control', 'no-store');
}

// GET only shows the form: it must NOT use up the token (email scanners open links too).
router.get('/reset/:token', wrap(async (req, res) => {
  resetHeaders(res);
  const found = await require('../password-reset').findValid(req.params.token);
  if (!found) return res.status(410).render('reset', { title: t('reset.invalidTitle'), valid: false });
  res.render('reset', { title: t('reset.title'), valid: true, token: req.params.token, email: found.user.email, error: null });
}));

router.post('/reset/:token', wrap(async (req, res, next) => {
  resetHeaders(res);
  const pr = require('../password-reset');
  const token = req.params.token;
  const found = await pr.findValid(token);
  if (!found) return res.status(410).render('reset', { title: t('reset.invalidTitle'), valid: false });

  const pw = String(req.body.password || '');
  let errKey = null;
  if (pw.length < auth.MIN_PASSWORD) errKey = 'register.badPassword';
  else if (pw !== String(req.body.password2 || '')) errKey = 'reset.mismatch';
  if (errKey) {
    return res.status(400).render('reset', {
      title: t('reset.title'), valid: true, token, email: found.user.email, error: t(errKey),
    });
  }

  const user = await pr.resetPassword(token, pw);
  if (!user) return res.status(410).render('reset', { title: t('reset.invalidTitle'), valid: false });
  console.log('[reset] new password set for user %d', user.id);
  // fresh session, logged in, AFTER password_changed_at, so this device stays in and all others drop out
  req.session.regenerate(err => {
    if (err) return next(err);
    req.session.userId = user.id;
    req.session.loginAt = now();
    flash(req, 'ok', 'reset.done');
    auth.saveAndRedirect(req, res, next, P + '/');
  });
}));

// ---- everything below needs a logged-in, active user -----------------------------------------

router.use(auth.requireUser);

router.get('/', wrap(async (req, res) => {
  const rows = await knex('listings').where({ user_id: req.user.id }).orderBy('updated_at', 'desc');
  const fs = require('fs');
  const path = require('path');
  const items = rows.map(l => {
    const thumbFile = path.join(paths.previewDir(l), 'img', 'hero_thumb.webp');
    let thumb = null;
    try { thumb = paths.previewPath(l) + 'img/hero_thumb.webp?v=' + Math.round(fs.statSync(thumbFile).mtimeMs); } catch (e) { /* no hero yet */ }
    return {
      l,
      cfg: listingConfig.fromListing(l),
      previewUrl: paths.previewPath(l),
      liveUrl: paths.livePath(l),
      thumb,
    };
  });
  res.render('dashboard', {
    title: t('dashboard.title'),
    navActive: 'dashboard',
    items,
    liveCount: rows.filter(l => l.status === 'published').length,
  });
}));

// "koltozzide.hu/mehesz-imre/": the start of the agent's listing URLs, shown in the new-listing form.
async function urlPrefix(user) {
  return config.publicUrl.replace(/^https?:\/\//, '') + '/' + (await require('../agents').ensureSlug(user)) + '/';
}

router.get('/listings/new', wrap(async (req, res) => {
  res.render('listing-new', {
    title: t('newListing.title'),
    navActive: 'dashboard',
    error: null,
    form: {},
    urlPrefix: await urlPrefix(req.user),
  });
}));

const zipUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxZipBytes, files: 1 } });

// Optional ZIP: validated BEFORE the listing exists (a broken ZIP never leaves an empty listing),
// and its config.json fills in town / street when the form left them empty.
router.post('/listings', zipUpload.single('zip'), wrap(async (req, res, next) => {
  let settlement = req.body.settlement;
  let street = req.body.street;
  try {
    if (req.file) {
      const z = zipImport.readZip(req.file.buffer);
      const loc = zipImport.locationFromConfig(z.configInput);
      if (!settlement && loc.settlement) settlement = loc.settlement.slug;
      if (!String(street || '').trim() && loc.street) street = loc.street;
    }
    const listing = await listings.create(req.user, settlement, street);
    let imported = null;
    if (req.file) imported = await zipImport.importZip(listing, req.file.buffer);
    await build.buildPreview(listing.id);
    if (imported) {
      req.session.flash = {
        type: 'ok',
        text: t('newListing.zipImported', { n: imported.imported.length }) +
          (imported.skipped.length ? ' ' + t('editor.zipSkipped', { files: imported.skipped.join(', ') }) : ''),
      };
    }
    auth.saveAndRedirect(req, res, next, P + '/listings/' + listing.id + '/edit' + (imported ? '#slots' : ''));
  } catch (e) {
    if (!e.userKey) throw e;
    res.status(400).render('listing-new', {
      title: t('newListing.title'),
      navActive: 'dashboard',
      error: t(e.userKey, e.vars),
      form: { settlement: req.body.settlement, settlementName: req.body.settlementName, street: req.body.street },
      urlPrefix: await urlPrefix(req.user),
    });
  }
}));

router.get('/listings/:id/edit', wrap(async (req, res, next) => {
  const listing = await listings.getForUser(req.params.id, req.user);
  if (!listing) return next();
  const owner = listing.user_id === req.user.id ? req.user : await knex('users').where({ id: listing.user_id }).first();
  res.render('listing-edit', {
    title: listing.street_name + ' · ' + listing.settlement_name,
    navActive: 'dashboard',
    listing,
    owner,
    boot: {
      id: listing.id,
      status: listing.status,
      apiBase: P + '/api/listings/' + listing.id,
      canvasUrl: P + '/listings/' + listing.id + '/canvas',
      canvasCss: P + '/assets/canvas.css?v=' + res.locals.v,
      configJsonUrl: P + '/listings/' + listing.id + '/config.json',
      exportZipUrl: P + '/listings/' + listing.id + '/export.zip',
      profileUrl: P + '/profile',
      dashboardUrl: P + '/',
      placeholders: {
        hero: P + '/assets/img/ph-hero.webp',
        before: P + '/assets/img/ph-before.webp',
        after: P + '/assets/img/ph-after.webp',
        plan: P + '/assets/img/ph-plan.webp',
      },
      previewUrl: paths.previewPath(listing),
      liveUrl: paths.livePath(listing),
      config: listingConfig.fromListing(listing),
      images: await listings.imageState(listing),
      ownerHasPhone: !!owner.phone,
      liveCount: await listings.liveCount(owner.id),
      listingLimit: owner.listing_limit,
      limits: {
        slotIds: listingConfig.SLOT_IDS,
        icons: listingConfig.NEIGHBORHOOD_ICONS,
        maxStats: listingConfig.MAX_STATS,
        maxFacts: listingConfig.MAX_FACTS,
        maxItems: listingConfig.MAX_NEIGHBORHOOD_ITEMS,
        maxPins: listingConfig.MAX_PINS,
        maxUploadMb: Math.round(config.maxUploadBytes / 1048576),
      },
      iconSvgs: Object.fromEntries(listingConfig.NEIGHBORHOOD_ICONS.map(n => [n, icons.svg(n)])),
      uiIcons: Object.fromEntries(['image', 'pin', 'grid', 'phone', 'code', 'eye', 'external', 'save', 'rocket', 'listings', 'profile']
        .map(n => [n, require('../ui-icons').icon(n)])),
      strings: clientStrings('editor.'),
    },
  });
}));

// The editor's iframe: the real listing template, every section present, filled by editor.js.
router.get('/listings/:id/canvas', wrap(async (req, res, next) => {
  const listing = await listings.getForUser(req.params.id, req.user);
  if (!listing) return next();
  const owner = listing.user_id === req.user.id ? req.user : await knex('users').where({ id: listing.user_id }).first();
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.type('html').send(build.renderCanvas(listing, owner, listingConfig.fromListing(listing)));
}));

// Full export: config.json + every original photo, named exactly as the ZIP import expects
// (hero.jpg, slot01_BEFORE.png …), so the file can be imported again as-is.
router.get('/listings/:id/export.zip', wrap(async (req, res, next) => {
  const listing = await listings.getForUser(req.params.id, req.user);
  if (!listing) return next();
  const AdmZip = require('adm-zip');
  const path = require('path');
  const zip = new AdmZip();
  zip.addFile('config.json', Buffer.from(JSON.stringify(listingConfig.fromListing(listing), null, 2)));
  const sources = await images.listSources(listing.id);
  for (const name of Object.keys(sources)) zip.addLocalFile(sources[name], '', path.basename(sources[name]));
  res.setHeader('Content-Disposition', 'attachment; filename="' + listing.listing_slug + '.zip"');
  res.type('application/zip').send(zip.toBuffer());
}));

router.get('/listings/:id/config.json', wrap(async (req, res, next) => {
  const listing = await listings.getForUser(req.params.id, req.user);
  if (!listing) return next();
  res.setHeader('Content-Disposition', 'attachment; filename="config-' + listing.listing_slug + '.json"');
  res.type('application/json').send(JSON.stringify(listingConfig.fromListing(listing), null, 2));
}));

// ---- profile ---------------------------------------------------------------------------------

router.get('/profile', (req, res) => {
  res.render('profile', { title: t('profile.title'), navActive: 'profile', error: null, photoUrl: photoUrl(req.user) });
});

function photoUrl(u) {
  return u.photo_file ? P + '/profile/photo?v=' + encodeURIComponent(u.updated_at || '') : null;
}

router.get('/profile/photo', (req, res, next) => {
  if (!req.user.photo_file) return next();
  res.sendFile(images.agentPhotoPath(req.user.id), { headers: { 'Cache-Control': 'private, max-age=86400' } });
});

router.post('/profile', upload.single('photo'), wrap(async (req, res, next) => {
  const fields = {
    full_name: clip(req.body.full_name, 150),
    agency_name: clip(req.body.agency_name, 150),
    phone: clip(req.body.phone, 50),
    ui_theme: req.body.ui_theme === 'dark' ? 'dark' : 'light',
    updated_at: now(),
  };
  // Only these end up on the public pages; a theme-only change must not rebuild anything.
  let pageChanged = fields.full_name !== req.user.full_name ||
    fields.agency_name !== (req.user.agency_name || '') ||
    fields.phone !== (req.user.phone || '');
  if (!fields.full_name) {
    return res.status(400).render('profile', { title: t('profile.title'), navActive: 'profile', error: t('register.badName'), photoUrl: photoUrl(req.user) });
  }
  if (req.file) {
    try {
      fields.photo_file = await images.saveAgentPhoto(req.user.id, req.file.buffer);
      pageChanged = true;
    } catch (e) {
      if (!e.userKey) throw e;
      return res.status(400).render('profile', { title: t('profile.title'), navActive: 'profile', error: t(e.userKey), photoUrl: photoUrl(req.user) });
    }
  } else if (req.body.remove_photo && req.user.photo_file) {
    fields.photo_file = null;
    pageChanged = true;
    await require('fs').promises.rm(images.agentPhotoPath(req.user.id), { force: true });
  }
  await knex('users').where({ id: req.user.id }).update(fields);

  // Name / phone / photo are baked into every page: rebuild them in the background.
  const own = pageChanged ? await knex('listings').where({ user_id: req.user.id }).select('id', 'status') : [];
  (async () => {
    for (const l of own) {
      try {
        if (l.status === 'published') await build.publish(l.id);
        else await build.buildPreview(l.id);
      } catch (e) { console.error('[profile] rebuild failed for listing', l.id, e.message); }
    }
    // name / agency / phone / photo are on the agent page + landing page too
    if (pageChanged) await require('../landing').rebuild();
  })().catch(e => console.error('[profile] agent page rebuild failed', e.message));

  flash(req, 'ok', own.length ? 'profile.savedRebuilding' : 'profile.saved');
  auth.saveAndRedirect(req, res, next, P + '/profile');
}));

module.exports = router;
