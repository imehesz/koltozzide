'use strict';
/*
 * Listing ZIPs: config.json and/or images named hero.jpg, slot01_BEFORE.jpg, slot01_AFTER.jpg,
 * slot5.png (= slot05_BEFORE) ..., in any subfolder.
 *
 *   readZip(buffer)            parse + validate, nothing written
 *   locationFromConfig(cfg)    town + street suggested by the ZIP's config.json (for the new-listing form)
 *   importZip(listing, buffer) store the images, save the config
 */
const path = require('path');
const AdmZip = require('adm-zip');
const config = require('./config');
const images = require('./images');
const settlements = require('./settlements');
const { slugify, cleanStreetName } = require('./slug');

const MAX_ZIP_ENTRIES = 80;

function userError(key, vars) {
  const e = new Error(key);
  e.userKey = key;
  e.vars = vars;
  return e;
}

/** @returns {{ configInput: object|null, files: {name:string, base:string, entry:object}[], skipped: string[] }} */
function readZip(buffer) {
  let zip;
  try { zip = new AdmZip(buffer); } catch (e) { throw userError('import.badZip'); }
  let entries;
  try { entries = zip.getEntries().filter(e => !e.isDirectory); } catch (e) { throw userError('import.badZip'); }
  if (entries.length > MAX_ZIP_ENTRIES) throw userError('import.tooMany', { max: MAX_ZIP_ENTRIES });

  let configInput = null;
  const files = [];
  const skipped = [];
  for (const e of entries) {
    const base = path.posix.basename(e.entryName);
    if (e.entryName.startsWith('__MACOSX/') || base.startsWith('.')) continue;
    if (e.header.size > config.maxUploadBytes) { skipped.push(base); continue; } // checked before inflating
    if (base.toLowerCase() === 'config.json') {
      try { configInput = JSON.parse(e.getData().toString('utf8')); } catch (err) {
        throw userError('import.badJson', { msg: err.message });
      }
      continue;
    }
    const name = images.nameFromFilename(base);
    if (!name) { skipped.push(base); continue; }
    files.push({ name, base, entry: e });
  }
  return { configInput, files, skipped };
}

/** { settlement: {name, slug} | null, street: string } from a config.json's settlement + street. */
function locationFromConfig(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const s = c.settlement && typeof c.settlement === 'object' ? c.settlement : { name: c.settlement };
  const found = (typeof s.slug === 'string' && settlements.get(s.slug)) ||
    (typeof s.name === 'string' && settlements.get(slugify(s.name))) || null;
  return {
    settlement: found ? { name: found.name, slug: found.slug } : null,
    street: cleanStreetName(typeof c.street === 'string' ? c.street : ''),
  };
}

/** Store the ZIP's images and config on an existing listing. Build the preview afterwards. */
async function importZip(listing, buffer) {
  const listings = require('./listings');
  const { configInput, files, skipped } = readZip(buffer);
  const imported = [];
  for (const f of files) {
    try {
      await listings.addImage(listing, f.name, f.entry.getData());
      imported.push(f.name);
    } catch (err) {
      if (!err.userKey) throw err;
      skipped.push(f.base);
    }
  }
  const cfg = configInput ? await listings.saveConfig(listing, configInput) : null;
  return { imported, skipped, configImported: !!configInput, cfg };
}

module.exports = { readZip, locationFromConfig, importZip, MAX_ZIP_ENTRIES };
