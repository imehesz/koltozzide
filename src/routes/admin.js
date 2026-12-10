'use strict';
// Superadmin control panel at /agentportal/admin.
const express = require('express');
const config = require('../config');
const { knex, now } = require('../db');
const { t } = require('../i18n');
const auth = require('../auth');
const build = require('../build');
const paths = require('../paths');
const landing = require('../landing');

const router = express.Router();
const P = config.portalPath + '/admin';
const STATUSES = ['pending', 'active', 'suspended'];

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
function flash(req, type, key, vars) { req.session.flash = { type, text: t(key, vars) }; }

router.use(auth.requireUser, auth.requireAdmin);

const DEFAULT_LIMIT = 5;
const AGENT_FIELDS = ['full_name', 'email', 'phone', 'agency_name', 'listing_limit'];

/**
 * The admin page. `agentForm` = the add/edit agent form, hidden when null:
 *   { mode: 'new' | 'edit', id, values: {...AGENT_FIELDS}, error }
 */
// Numbers for the shared admin header (tabs + pending count), on both admin pages.
async function headerCounts() {
  const [u] = await knex('users').count({ n: 'id' });
  const [p] = await knex('users').where({ status: 'pending' }).count({ n: 'id' });
  const [l] = await knex('listings').count({ n: 'id' });
  return { agentCount: Number(u.n), pendingCount: Number(p.n), listingCount: Number(l.n) };
}

async function renderAdmin(req, res, agentForm) {
  const users = await knex('users').orderByRaw("CASE status WHEN 'pending' THEN 0 WHEN 'active' THEN 1 ELSE 2 END").orderBy('created_at', 'desc');
  const counts = await knex('listings').select('user_id', 'status').count({ n: 'id' }).groupBy('user_id', 'status');
  const byUser = {};
  for (const c of counts) {
    byUser[c.user_id] = byUser[c.user_id] || { published: 0, total: 0 };
    byUser[c.user_id].total += Number(c.n);
    if (c.status === 'published') byUser[c.user_id].published += Number(c.n);
  }
  res.status(agentForm && agentForm.error ? 400 : 200).render('admin', Object.assign({
    title: t('admin.agents') + ' · ' + t('admin.title'),
    navActive: 'admin',
    adminTab: 'agents',
    users: users.map(u => Object.assign(u, { counts: byUser[u.id] || { published: 0, total: 0 } })),
    agentForm: agentForm || null,
    minPassword: auth.MIN_PASSWORD,
  }, await headerCounts()));
}

router.get('/listings', wrap(async (req, res) => {
  const rows = await knex('listings')
    .join('users', 'users.id', 'listings.user_id')
    .select('listings.*', 'users.full_name as agent_name')
    .orderBy('listings.updated_at', 'desc');
  res.render('admin-listings', Object.assign({
    title: t('admin.allListings') + ' · ' + t('admin.title'),
    navActive: 'admin',
    adminTab: 'listings',
    listings: rows.map(l => ({ l, previewUrl: paths.previewPath(l), liveUrl: paths.livePath(l) })),
  }, await headerCounts()));
}));

/** An agent the admin may edit (the superadmin account is managed by .env + Profile). */
async function editableAgent(id) {
  const u = await knex('users').where({ id: parseInt(id, 10) || 0 }).first();
  return u && u.role !== 'superadmin' ? u : null;
}

const pick = u => Object.fromEntries(AGENT_FIELDS.map(k => [k, u[k] === null || u[k] === undefined ? '' : u[k]]));

// ?agent=new opens the empty form, ?agent=<id> opens it filled with that agent; no param = hidden.
router.get('/', wrap(async (req, res) => {
  const which = String(req.query.agent || '');
  let form = null;
  if (which === 'new') {
    form = { mode: 'new', values: { listing_limit: DEFAULT_LIMIT }, error: null };
  } else if (which) {
    const u = await editableAgent(which);
    if (u) form = { mode: 'edit', id: u.id, values: pick(u), error: null };
  }
  return renderAdmin(req, res, form);
}));

/** Shared by create + edit: the posted values, and the locale key of the first problem (or null). */
async function readPosted(req, exceptId) {
  const values = auth.readAgentForm(req.body);
  const limit = parseInt(req.body.listing_limit, 10);
  const limitOk = limit >= 0 && limit <= 1000;
  values.listing_limit = limitOk ? limit : req.body.listing_limit;
  const pw = String(req.body.password || '');
  let errKey = await auth.agentFormError(values, pw, { exceptId });
  if (!errKey && !limitOk) errKey = 'admin.badLimit';
  return { values, pw, errKey };
}

// New agent created by the admin: active right away (no approval step), can log in immediately.
// The password is set by the admin (or generated in the form) and is never echoed back by the server.
router.post('/agents', wrap(async (req, res, next) => {
  const { values, pw, errKey } = await readPosted(req, null);
  if (errKey) return renderAdmin(req, res, { mode: 'new', values, error: t(errKey) });

  const ts = now();
  await knex('users').insert(Object.assign({}, values, {
    password_hash: await auth.hashPassword(pw),
    role: 'agent',
    status: 'active',
    created_at: ts,
    updated_at: ts,
  }));
  await require('../agents').ensureSlug(await knex('users').where({ email: values.email }).first());
  landing.rebuild().catch(e => console.error('[admin] landing rebuild failed', e.message)); // their (empty) agent page
  flash(req, 'ok', 'admin.agentCreated', { name: values.full_name, email: values.email });
  auth.saveAndRedirect(req, res, next, P);
}));

// Edit an agent: same form. Empty password = keep the current one.
router.post('/agents/:id', wrap(async (req, res, next) => {
  const u = await editableAgent(req.params.id);
  if (!u) {
    flash(req, 'err', 'admin.cannotChange');
    return auth.saveAndRedirect(req, res, next, P);
  }
  const { values, pw, errKey } = await readPosted(req, u.id);
  if (errKey) return renderAdmin(req, res, { mode: 'edit', id: u.id, values, error: t(errKey) });

  const fields = Object.assign({}, values, { updated_at: now() });
  if (pw) {
    fields.password_hash = await auth.hashPassword(pw);
    fields.password_changed_at = fields.updated_at; // signs the agent out everywhere (see auth.loadUser)
  }
  await knex('users').where({ id: u.id }).update(fields);

  // Name / agency / phone are baked into the agent's pages: rebuild them in the background.
  const pageChanged = values.full_name !== u.full_name ||
    values.agency_name !== (u.agency_name || '') || values.phone !== (u.phone || '');
  const own = pageChanged ? await knex('listings').where({ user_id: u.id }).select('id', 'status') : [];
  (async () => {
    for (const l of own) {
      try {
        if (l.status === 'published') await build.publish(l.id, { refresh: true });
        else await build.buildPreview(l.id);
      } catch (e) { console.error('[admin] rebuild failed for listing', l.id, e.message); }
    }
    if (pageChanged) await landing.rebuild(); // agent page + landing show name / agency / phone too
  })().catch(e => console.error('[admin] landing rebuild failed', e.message));

  flash(req, 'ok', own.length ? 'admin.agentSavedRebuilding' : 'admin.agentSaved', { name: values.full_name });
  auth.saveAndRedirect(req, res, next, P);
}));

router.post('/agents/:id/status', wrap(async (req, res, next) => {
  const id = parseInt(req.params.id, 10);
  const status = String(req.body.status || '');
  if (!STATUSES.includes(status) || id === req.user.id) {
    flash(req, 'err', 'admin.cannotChange');
  } else {
    await knex('users').where({ id }).whereNot({ role: 'superadmin' }).update({ status, updated_at: now() });
    // Sessions of a suspended agent die on their next request (loadUser checks status).
    await landing.rebuild(); // the landing page lists active agents only
    flash(req, 'ok', 'admin.statusChanged');
  }
  auth.saveAndRedirect(req, res, next, P);
}));

router.post('/listings/:id/unpublish', wrap(async (req, res, next) => {
  await build.unpublish(parseInt(req.params.id, 10));
  flash(req, 'ok', 'admin.unpublished');
  auth.saveAndRedirect(req, res, next, P + '/listings');
}));

router.post('/rebuild-all', wrap(async (req, res, next) => {
  const r = await build.rebuildAll();
  if (r.failed.length) {
    console.error('[admin] rebuild-all failures', r.failed);
    flash(req, 'err', 'admin.rebuildPartial', { ok: r.ok, failed: r.failed.length });
  } else {
    flash(req, 'ok', 'admin.rebuildDone', { ok: r.ok });
  }
  // back to the tab the button was clicked on
  auth.saveAndRedirect(req, res, next, P + (req.body.back === 'listings' ? '/listings' : ''));
}));

module.exports = router;
