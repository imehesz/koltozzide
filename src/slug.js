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

module.exports = { slugify, cleanStreetName, listingSlug, isSafeSlug };
