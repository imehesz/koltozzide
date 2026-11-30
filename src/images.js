'use strict';
/*
 * Image storage + sharp pipeline.
 *
 * Originals live privately in DATA_DIR/listings/<id>/src/<name>.<ext>. Each one is rendered into
 * the listing's minta/img/ as <name>.webp + .jpg (max 1600px) and <name>_thumb.webp + .jpg (420px).
 * sharp drops EXIF/GPS by default; .rotate() first bakes in the phone's orientation.
 *
 * Names: hero, slot01_BEFORE .. slot16_AFTER. A floor plan slot uses its _BEFORE image.
 */
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const sharp = require('sharp');
const config = require('./config');

sharp.cache(false); // long-running server: don't keep decoded images around

const NAME_RE = /^(hero|slot(0[1-9]|1[0-6])_(BEFORE|AFTER))$/;
const SOURCE_EXTS = ['jpg', 'png', 'webp'];
const FORMAT_EXT = { jpeg: 'jpg', png: 'png', webp: 'webp' };
const FULL_WIDTH = 1600;
const THUMB_WIDTH = 420;
const QUALITY = 82;
const AGENT_PHOTO_SIZE = 320;

const isValidName = n => NAME_RE.test(n);

/**
 * Map an uploaded/zipped file name to an image name, or null.
 * "slot01_before.JPEG" -> "slot01_BEFORE", "Slot3.jpg" -> "slot03_BEFORE", "HERO.png" -> "hero"
 */
function nameFromFilename(filename) {
  const base = path.basename(String(filename)).replace(/\.(jpe?g|png|webp)$/i, '');
  if (base === path.basename(String(filename))) return null; // unsupported extension
  if (/^hero$/i.test(base)) return 'hero';
  const m = /^slot0?([1-9]|1[0-6])(?:_(before|after))?$/i.exec(base);
  if (!m) return null;
  return 'slot' + m[1].padStart(2, '0') + '_' + (m[2] ? m[2].toUpperCase() : 'BEFORE');
}

function sourceDir(listingId) {
  return path.join(config.dataDir, 'listings', String(parseInt(listingId, 10)), 'src');
}

/** { hero: '/abs/path/hero.jpg', slot01_BEFORE: ... } for every original that exists. */
async function listSources(listingId) {
  const dir = sourceDir(listingId);
  let files = [];
  try { files = await fsp.readdir(dir); } catch (e) { return {}; }
  const out = {};
  for (const f of files) {
    const m = /^(.+)\.(jpg|png|webp)$/.exec(f);
    if (m && isValidName(m[1])) out[m[1]] = path.join(dir, f);
  }
  return out;
}

/** Validate the bytes really are an image we support. Returns the extension to store it under. */
async function detectExt(buffer) {
  let meta;
  try { meta = await sharp(buffer).metadata(); } catch (e) { return null; }
  return FORMAT_EXT[meta.format] || null;
}

async function saveSource(listingId, name, buffer) {
  if (!isValidName(name)) throw userError('images.badName');
  const ext = await detectExt(buffer);
  if (!ext) throw userError('images.badFormat');
  const dir = sourceDir(listingId);
  await fsp.mkdir(dir, { recursive: true });
  await removeSource(listingId, name);
  const file = path.join(dir, name + '.' + ext);
  await fsp.writeFile(file, buffer);
  return file;
}

async function removeSource(listingId, name) {
  if (!isValidName(name)) return;
  const dir = sourceDir(listingId);
  await Promise.all(SOURCE_EXTS.map(ext => fsp.rm(path.join(dir, name + '.' + ext), { force: true })));
}

function outputNames(name) {
  return [name + '.webp', name + '.jpg', name + '_thumb.webp', name + '_thumb.jpg'];
}

async function mtimeMs(file) {
  try { return (await fsp.stat(file)).mtimeMs; } catch (e) { return -1; }
}

/** Render one original into outDir. Skips the work when the outputs are newer than the original. */
async function render(srcFile, outDir, name) {
  await fsp.mkdir(outDir, { recursive: true });
  const srcTime = await mtimeMs(srcFile);
  const outs = outputNames(name).map(f => path.join(outDir, f));
  const times = await Promise.all(outs.map(mtimeMs));
  if (times.every(t => t >= srcTime)) return false;

  const base = sharp(srcFile, { failOn: 'none' }).rotate();
  const full = base.clone().resize({ width: FULL_WIDTH, withoutEnlargement: true });
  const thumb = base.clone().resize({ width: THUMB_WIDTH, withoutEnlargement: true });
  await Promise.all([
    full.clone().webp({ quality: QUALITY }).toFile(outs[0]),
    full.clone().jpeg({ quality: QUALITY, progressive: true }).toFile(outs[1]),
    thumb.clone().webp({ quality: QUALITY }).toFile(outs[2]),
    thumb.clone().jpeg({ quality: QUALITY, progressive: true }).toFile(outs[3]),
  ]);
  return true;
}

/** Pixel size of a rendered image (for floor plan aspect ratios / width+height attrs). */
async function size(file) {
  try {
    const m = await sharp(file).metadata();
    return { width: m.width, height: m.height };
  } catch (e) {
    return null;
  }
}

// ---- agent photo ------------------------------------------------------------------------

function agentPhotoPath(userId) {
  return path.join(config.dataDir, 'agents', parseInt(userId, 10) + '.webp');
}

/** Stores a square, metadata-free 320px WebP. Returns the file name for users.photo_file. */
async function saveAgentPhoto(userId, buffer) {
  if (!(await detectExt(buffer))) throw userError('images.badFormat');
  const file = agentPhotoPath(userId);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await sharp(buffer, { failOn: 'none' })
    .rotate()
    .resize({ width: AGENT_PHOTO_SIZE, height: AGENT_PHOTO_SIZE, fit: 'cover', position: 'attention' })
    .webp({ quality: QUALITY })
    .toFile(file);
  return path.basename(file);
}

async function renderAgentPhoto(userId, outDir) {
  const src = agentPhotoPath(userId);
  if ((await mtimeMs(src)) < 0) return false;
  await fsp.mkdir(outDir, { recursive: true });
  await fsp.copyFile(src, path.join(outDir, 'agent.webp'));
  await sharp(src).jpeg({ quality: QUALITY }).toFile(path.join(outDir, 'agent.jpg'));
  return true;
}

function userError(key) {
  const e = new Error(key);
  e.userKey = key;
  return e;
}

module.exports = {
  isValidName, nameFromFilename, sourceDir, listSources, saveSource, removeSource,
  outputNames, render, size, saveAgentPhoto, renderAgentPhoto, agentPhotoPath, userError,
};
