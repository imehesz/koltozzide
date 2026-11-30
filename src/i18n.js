'use strict';
// All user-facing text lives in locales/<lang>.json. Code and URLs stay English.
const path = require('path');

const LANG = 'hu';
const strings = require(path.join(__dirname, '..', 'locales', LANG + '.json'));

// t('dashboard.liveCount', { n: 2, max: 5 }) -> "Élő hirdetések: 2 / 5"
function t(key, vars) {
  let s = strings[key];
  if (s === undefined) return key;
  if (vars) s = s.replace(/\{(\w+)\}/g, (m, k) => (vars[k] === undefined ? m : String(vars[k])));
  return s;
}

// Subset of strings for a key prefix, e.g. clientStrings('editor.') for the browser.
function clientStrings(prefix) {
  const out = {};
  for (const k of Object.keys(strings)) if (k.startsWith(prefix)) out[k] = strings[k];
  return out;
}

module.exports = { t, clientStrings, lang: LANG };
