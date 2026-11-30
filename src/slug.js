'use strict';
const SLUG_RE = /^[a-z0-9-]+$/;

// "Martinovics tér" -> "martinovics-ter". Folds every accent (ő, ű included) to ASCII.
function slugify(input, maxLen) {
  let s = String(input || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (maxLen && s.length > maxLen) s = s.slice(0, maxLen).replace(/-+$/, '');
  return s;
}

// Agents type addresses even when asked not to: strip a trailing house number ("12", "12/A", "12.").
function cleanStreetName(input) {
  return String(input || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\s,]+\d+[0-9a-z/.\- ]*$/i, '')
    .trim()
    .slice(0, 150);
}

// URL is <city>/<street>-<id>. Never the house number.
function listingSlug(streetName, id) {
  const street = slugify(streetName, 70) || 'ingatlan';
  return street + '-' + id;
}

function isSafeSlug(s) {
  return typeof s === 'string' && s.length > 0 && s.length <= 90 && SLUG_RE.test(s);
}

// Agent pages live at the web root (/<agent-slug>/), so these names are taken by the site itself.
const RESERVED_AGENT_SLUGS = new Set(['agentportal', 'assets', 'demo', 'index', 'img', 'api']);

// "Mehesz Imre" -> "mehesz-imre". Never empty, never a reserved root name.
function agentSlugBase(fullName) {
  const s = slugify(fullName, 80) || 'ugynok';
  return RESERVED_AGENT_SLUGS.has(s) ? s + '-ugynok' : s;
}

/**
 * First free slug for an agent name: "kovacs-anna", then "kovacs-anna-2", "-3" ...
 * @param isTaken async (slug) => boolean
 */
async function uniqueAgentSlug(fullName, isTaken) {
  const base = agentSlugBase(fullName);
  for (let n = 1; ; n++) {
    const s = n === 1 ? base : base + '-' + n;
    if (!(await isTaken(s))) return s;
  }
}

module.exports = { slugify, cleanStreetName, listingSlug, isSafeSlug, agentSlugBase, uniqueAgentSlug, RESERVED_AGENT_SLUGS };
