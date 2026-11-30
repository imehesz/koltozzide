'use strict';
// Lists locale keys used in code/templates that are missing from locales/hu.json.
// Usage: node tools/check-locale.js
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const strings = require(path.join(root, 'locales', 'hu.json'));
const files = [];
(function walk(dir) {
  for (const f of fs.readdirSync(dir)) {
    const p = path.join(dir, f);
    if (f === 'node_modules' || f === 'var' || f === 'requirements') continue;
    if (fs.statSync(p).isDirectory()) walk(p);
    else if (/\.(js|ejs|html)$/.test(f)) files.push(p);
  }
})(root);

const missing = new Set();
for (const f of files) {
  const src = fs.readFileSync(f, 'utf8');
  const isEditor = f.endsWith(path.join('public', 'editor.js'));
  for (const m of src.matchAll(/\bt\(\s*'([\w.]+)'/g)) if (!(m[1] in strings)) missing.add(m[1] + '  (' + path.relative(root, f) + ')');
  for (const m of src.matchAll(/\{\{\s*t:([\w.]+)\s*\}\}/g)) if (!(m[1] in strings)) missing.add(m[1] + '  (' + path.relative(root, f) + ')');
  for (const m of src.matchAll(/userKey = '([\w.]+)'/g)) if (!(m[1] in strings)) missing.add(m[1] + '  (' + path.relative(root, f) + ')');
  if (isEditor) {
    for (const m of src.matchAll(/\bS\(\s*'([\w.]+)'/g)) if (!(('editor.' + m[1]) in strings)) missing.add('editor.' + m[1]);
  }
}
// Dynamic keys built in code
const dynamic = [];
['general', 'neighborhood', 'slots', 'contact', 'advanced'].forEach(k => dynamic.push('editor.tab.' + k));
['photo', 'floorplan'].forEach(k => dynamic.push('editor.type.' + k));
['phone', 'email'].forEach(k => { dynamic.push('editor.mode.' + k); dynamic.push('editor.modeHint.' + k); });
['draft', 'published', 'archived'].forEach(k => { dynamic.push('editor.status.' + k); dynamic.push('status.' + k); });
['pending', 'active', 'suspended'].forEach(k => dynamic.push('userStatus.' + k));
['light', 'dark'].forEach(k => dynamic.push('profile.theme_' + k));
require(path.join(root, 'src', 'listing-config')).NEIGHBORHOOD_ICONS.forEach(k => dynamic.push('editor.icon.' + k));
dynamic.forEach(k => { if (!(k in strings)) missing.add(k + '  (dynamic)'); });

// Keys ending in "." are concatenated in code (covered by `dynamic`); page.someKey is a doc comment.
for (const k of [...missing]) if (/^[\w.]+[._]\s|^[\w.]+[._]$/.test(k) || k.startsWith('page.someKey')) missing.delete(k);
if (missing.size) { console.log('MISSING:\n  ' + [...missing].join('\n  ')); process.exit(1); }
console.log('all locale keys present (' + Object.keys(strings).length + ' strings)');
