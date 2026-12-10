'use strict';
const bcrypt = require('bcryptjs');
const config = require('./config');
const { knex, now } = require('./db');

async function hashPassword(pw) {
  return bcrypt.hash(pw, 10);
}

async function checkPassword(pw, hash) {
  return bcrypt.compare(String(pw || ''), hash || '');
}

/** Create or update the superadmin from SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD on every start. */
async function seedSuperadmin() {
  const { email, password } = config.superadmin;
  if (!email || !password) {
    console.warn('[auth] SUPERADMIN_EMAIL / SUPERADMIN_PASSWORD not set: no admin account seeded');
    return;
  }
  const mail = email.trim().toLowerCase();
  const existing = await knex('users').where({ email: mail }).first();
  const fields = {
    password_hash: await hashPassword(password),
    role: 'superadmin',
    status: 'active',
    updated_at: now(),
  };
  if (existing) {
    await knex('users').where({ id: existing.id }).update(fields);
  } else {
    await knex('users').insert(Object.assign(fields, {
      email: mail, full_name: 'Admin', listing_limit: 100, created_at: now(),
    }));
    console.log('[auth] superadmin created:', mail);
  }
}

// ---- agent account form (public registration + admin "new agent") --------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD = 8;
const clip = (v, n) => String(v || '').trim().slice(0, n);

/** The profile fields of an agent form, trimmed and length-capped. */
function readAgentForm(body) {
  return {
    email: clip(body.email, 191).toLowerCase(),
    full_name: clip(body.full_name, 150),
    agency_name: clip(body.agency_name, 150),
    phone: clip(body.phone, 50),
  };
}

/**
 * Locale key of the first problem with an agent's data, or null when it's fine.
 * opts.exceptId: editing that user (their own email isn't "taken"; an empty password = unchanged).
 */
async function agentFormError(form, password, opts) {
  const exceptId = opts && opts.exceptId;
  const pw = String(password || '');
  if (!EMAIL_RE.test(form.email)) return 'register.badEmail';
  if (!form.full_name) return 'register.badName';
  if (!(exceptId && pw === '') && pw.length < MIN_PASSWORD) return 'register.badPassword';
  const q = knex('users').where({ email: form.email });
  if (exceptId) q.whereNot({ id: exceptId });
  if (await q.first()) return 'register.emailTaken';
  return null;
}

// ---- middleware ---------------------------------------------------------------------------

async function loadUser(req, res, next) {
  res.locals.me = null;
  if (req.session && req.session.userId) {
    try {
      const u = await knex('users').where({ id: req.session.userId }).first();
      // After a password reset every session that logged in BEFORE it is signed out (other devices).
      // loginAt / password_changed_at are both 'YYYY-MM-DD HH:MM:SS' UTC strings, so they compare as text.
      const staleLogin = u && u.password_changed_at && !(req.session.loginAt >= u.password_changed_at);
      if (u && u.status === 'active' && !staleLogin) {
        req.user = u;
        res.locals.me = u;
      } else {
        req.session.userId = null;
      }
    } catch (e) {
      return next(e);
    }
  }
  next();
}

function wantsJson(req) {
  // originalUrl, not path: inside a mounted router req.path has the /api prefix stripped.
  return req.originalUrl.startsWith(config.portalPath + '/api/') || (req.get('accept') || '').includes('application/json');
}

function requireUser(req, res, next) {
  if (req.user) return next();
  if (wantsJson(req)) return res.status(401).json({ error: 'auth.required' });
  res.redirect(config.portalPath + '/login');
}

/*
 * Roles: 'superadmin' (the single .env account), 'admin' (an agent the superadmin promoted), 'agent'.
 * Admins get the whole admin page and keep their own listings. Only the superadmin may manage admins
 * (promote, demote, edit, suspend); nobody manages the superadmin from the UI.
 */
function isAdmin(u) {
  return !!u && (u.role === 'superadmin' || u.role === 'admin');
}

/** May `actor` edit / suspend / approve the account `target` on the admin page? */
function canManage(actor, target) {
  if (!isAdmin(actor) || !target || target.role === 'superadmin') return false;
  return actor.role === 'superadmin' || target.role === 'agent';
}

function requireAdmin(req, res, next) {
  if (isAdmin(req.user)) return next();
  if (wantsJson(req)) return res.status(403).json({ error: 'auth.forbidden' });
  res.status(403).render('error', { title: '403', message: require('./i18n').t('auth.forbidden') });
}

/**
 * Cheap CSRF guard: state-changing requests must come from our own origin.
 * Browsers always send Origin on cross-site POST/DELETE; combined with SameSite=Lax cookies.
 */
function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next();
  const host = req.get('x-forwarded-host') || req.get('host');
  try {
    if (new URL(origin).host === host) return next();
  } catch (e) { /* fall through */ }
  res.status(403).send('Forbidden');
}

/**
 * express-session writes the 302 headers before its store save finishes, so a fast client can
 * follow the redirect before the session row exists (logged-out page, lost flash message).
 * Save first, then redirect.
 */
function saveAndRedirect(req, res, next, url) {
  req.session.save(err => (err ? next(err) : res.redirect(url)));
}

/** Log a user into a fresh session (new session id) and redirect. loginAt: see loadUser. */
function logInAndRedirect(req, res, next, user, url) {
  req.session.regenerate(err => {
    if (err) return next(err);
    req.session.userId = user.id;
    req.session.loginAt = now();
    saveAndRedirect(req, res, next, url);
  });
}

module.exports = {
  hashPassword, checkPassword, seedSuperadmin, loadUser, requireUser, requireAdmin, sameOrigin, saveAndRedirect, logInAndRedirect,
  isAdmin, canManage,
  readAgentForm, agentFormError, MIN_PASSWORD, EMAIL_RE,
};
