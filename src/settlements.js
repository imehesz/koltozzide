'use strict';
// Hungarian settlement list (data/settlements.json, built by tools/build-settlements.py).
const path = require('path');
const { slugify } = require('./slug');

const list = require(path.join(__dirname, '..', 'data', 'settlements.json'));
const bySlug = new Map(list.map(s => [s.slug, s]));

function get(slug) {
  return bySlug.get(slug) || null;
}

// Accent-insensitive search: prefix matches first, then "contains", max `limit` rows.
function search(q, limit) {
  const needle = slugify(q).replace(/-/g, ' ');
  if (!needle) return [];
  const max = limit || 15;
  const prefix = [];
  const contains = [];
  for (const s of list) {
    const hay = s.slug.replace(/-/g, ' ');
    if (hay.startsWith(needle)) prefix.push(s);
    else if (contains.length < max && hay.includes(needle)) contains.push(s);
  }
  prefix.sort((a, b) => a.slug.length - b.slug.length || a.slug.localeCompare(b.slug));
  return prefix.concat(contains).slice(0, max).map(s => ({ name: s.name, slug: s.slug, zip: s.zips[0] || '' }));
}

module.exports = { get, search };
