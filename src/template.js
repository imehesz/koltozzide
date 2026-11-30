'use strict';
/*
 * Tiny template engine for the static pages. No logic in templates beyond this:
 *
 *   {{path.to.value}}     HTML-escaped value from the context
 *   {{{path.to.html}}}    raw, already-safe HTML built in code (everything inside was escaped there)
 *   {{t:page.someKey}}    escaped locale string
 *   <!--IF:flag--> ... <!--ENDIF:flag-->   kept when ctx.if[flag] is truthy, removed otherwise
 *
 * Every agent-supplied string reaches a page through esc(), escAttr() or jsonForScript().
 */
const fs = require('fs');
const path = require('path');
const { t } = require('./i18n');

const cache = new Map();

function load(file) {
  // Re-read in dev so template tweaks show on the next build; cached otherwise.
  if (process.env.NODE_ENV === 'production' && cache.has(file)) return cache.get(file);
  const src = fs.readFileSync(file, 'utf8');
  cache.set(file, src);
  return src;
}

function esc(v) {
  return String(v === undefined || v === null ? '' : v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
const escAttr = esc;

// Safe inside <script>: no "</script>", no "<!--", no line/paragraph separators breaking JS.
function jsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function lookup(ctx, key) {
  return key.split('.').reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), ctx);
}

function render(src, ctx) {
  const flags = ctx.if || {};
  let out = src;
  // Nested IFs with different names work; resolve repeatedly until none are left.
  const ifRe = /<!--IF:(\w+)-->([\s\S]*?)<!--ENDIF:\1-->/g;
  let prev;
  do {
    prev = out;
    out = out.replace(ifRe, (m, flag, body) => (flags[flag] ? body : ''));
  } while (out !== prev);

  // One pass, so text that was just inserted (an agent typing "{{x}}") is never re-scanned.
  return out.replace(
    /\{\{\{\s*([\w.]+)\s*\}\}\}|\{\{\s*t:([\w.]+)\s*\}\}|\{\{\s*([\w.]+)\s*\}\}/g,
    (m, raw, tkey, key) => {
      if (raw) {
        const v = lookup(ctx, raw);
        return v === undefined || v === null ? '' : String(v);
      }
      if (tkey) return esc(t(tkey));
      return esc(lookup(ctx, key));
    }
  );
}

function renderFile(name, ctx) {
  return render(load(path.join(require('./config').templatesDir, name)), ctx);
}

module.exports = { esc, escAttr, jsonForScript, render, renderFile };
