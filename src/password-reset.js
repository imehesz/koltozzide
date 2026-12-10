'use strict';
/*
 * Password reset tokens (table password_resets, migration 004).
 *
 *  - The raw token (32 random bytes, base64url) only ever exists in the emailed link.
 *    The DB keeps its SHA-256 hash, looked up by exact match.
 *  - Single use, expires after TOKEN_TTL_MINUTES. Issuing a new token cancels the user's older ones.
 *  - Resetting sets users.password_changed_at, which signs out every other session (see auth.loadUser).
 *
 * Used by the /forgot and /reset/:token routes in routes/portal.js.
 */
const crypto = require('crypto');
const config = require('./config');
const { knex, now } = require('./db');
const { t } = require('./i18n');
const auth = require('./auth');
const mailer = require('./mailer');

const TOKEN_TTL_MINUTES = 60;

const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');

/** DATETIME string (same format as db.now()) `minutes` from now; negative = in the past. */
function inMinutes(minutes) {
  return new Date(Date.now() + minutes * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ');
}

/** A token must look like our base64url output before we bother the DB with it. */
function looksLikeToken(raw) {
  return typeof raw === 'string' && /^[A-Za-z0-9_-]{43}$/.test(raw);
}

/**
 * Create a reset token for a user. Cancels their older unused tokens and clears out long-dead rows.
 * Returns the RAW token (put it in the link, never store or log it).
 */
async function createToken(userId, ip) {
  const raw = crypto.randomBytes(32).toString('base64url');
  const ts = now();
  await knex.transaction(async trx => {
    // older links of this user stop working the moment a new one is sent
    await trx('password_resets').where({ user_id: userId }).whereNull('used_at').update({ used_at: ts });
    // housekeeping: anything expired more than a day ago, for everyone
    await trx('password_resets').where('expires_at', '<', inMinutes(-24 * 60)).del();
    await trx('password_resets').insert({
      user_id: userId,
      token_hash: sha256(raw),
      expires_at: inMinutes(TOKEN_TTL_MINUTES),
      request_ip: ip ? String(ip).slice(0, 45) : null,
      created_at: ts,
    });
  });
  return raw;
}

/**
 * The still-usable token row + its (active) user, or null.
 * Read-only: opening the link (GET) must not use it up, email scanners open links too.
 */
async function findValid(raw) {
  if (!looksLikeToken(raw)) return null;
  const row = await knex('password_resets').where({ token_hash: sha256(raw) }).first();
  if (!row || row.used_at || row.expires_at <= now()) return null;
  const user = await knex('users').where({ id: row.user_id }).first();
  if (!user || user.status !== 'active') return null;
  return { reset: row, user };
}

/**
 * Set the new password with a valid token. Marks the token used and stamps password_changed_at.
 * Returns the user row (before the update) or null when the token is no longer valid.
 * The used_at check is inside the UPDATE, so two parallel submits can't both win.
 */
async function resetPassword(raw, newPassword) {
  const found = await findValid(raw);
  if (!found) return null;
  const hash = await auth.hashPassword(newPassword);
  const ts = now();
  const ok = await knex.transaction(async trx => {
    const n = await trx('password_resets').where({ id: found.reset.id }).whereNull('used_at').update({ used_at: ts });
    if (n !== 1) return false;
    await trx('users').where({ id: found.user.id })
      .update({ password_hash: hash, password_changed_at: ts, updated_at: ts });
    // any other open link of this user is pointless now
    await trx('password_resets').where({ user_id: found.user.id }).whereNull('used_at').update({ used_at: ts });
    return true;
  });
  return ok ? found.user : null;
}

/** How many tokens a user (by id) or an IP asked for in the last `minutes`: for rate limiting. */
async function recentCount(where, minutes) {
  const q = knex('password_resets').where('created_at', '>', inMinutes(-minutes));
  if (where.userId) q.where({ user_id: where.userId });
  if (where.ip) q.where({ request_ip: String(where.ip).slice(0, 45) });
  const r = await q.count({ n: '*' }).first();
  return Number(r.n) || 0;
}

const MAX_PER_USER_PER_HOUR = 3;

/** Absolute URL of the "set a new password" page for a raw token. */
function resetUrl(raw) {
  return config.origin + config.portalPath + '/reset/' + raw;
}

/**
 * "Forgot password" for an email address. Sends the reset email only when it belongs to an ACTIVE
 * agent who hasn't asked MAX_PER_USER_PER_HOUR times already. Everyone else (unknown address,
 * pending/suspended, superadmin whose password lives in .env) silently gets nothing, and the
 * caller shows the same answer either way, so the form can't be used to discover accounts.
 * Returns a short outcome string for logs/tests: 'sent' | 'no-user' | 'skipped' | 'rate-limited'.
 */
// The route doesn't await requestReset, so quick repeated submits would run side by side and all pass
// the per-user count before any token row exists. Running them one after another (single process)
// keeps the limit exact.
let queue = Promise.resolve();
function requestReset(email, ip) {
  const job = queue.then(() => requestResetNow(email, ip));
  queue = job.catch(() => {});
  return job;
}

async function requestResetNow(email, ip) {
  const user = await knex('users').where({ email: String(email || '').trim().toLowerCase() }).first();
  if (!user) return 'no-user';
  if (user.role === 'superadmin' || user.status !== 'active') return 'skipped';
  if ((await recentCount({ userId: user.id }, 60)) >= MAX_PER_USER_PER_HOUR) return 'rate-limited';

  const raw = await createToken(user.id, ip);
  await mailer.send({
    to: user.email,
    subject: t('mail.reset.subject'),
    text: t('mail.reset.body', { name: user.full_name, url: resetUrl(raw) }),
  });
  return 'sent';
}

module.exports = {
  createToken, findValid, resetPassword, recentCount, requestReset, resetUrl, TOKEN_TTL_MINUTES, MAX_PER_USER_PER_HOUR,
};
