'use strict';
/*
 * Turn raw Higgsfield generations into the site's image assets.
 *
 * Usage: node tools/process-art.js <raw-dir>
 *   <raw-dir> holds hero.png, agents.png, login.png and icon-*.png (icons on flat magenta).
 *
 * Writes:
 *   site-assets/   copied into PUBLIC_WEB_ROOT/assets/ at startup (landing + listing pages)
 *   public/img/    portal-only images, served under /agentportal/assets/img/
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.resolve(__dirname, '..');
const RAW = path.resolve(process.argv[2] || '.');
const SITE = path.join(ROOT, 'site-assets');
const PORTAL = path.join(ROOT, 'public', 'img');

// scene -> [output dir, widths]
const SCENES = {
  hero: [SITE, [1600, 800]],
  agents: [SITE, [900]],
  login: [PORTAL, [800]],
};
// icon -> output dirs (icons on landing + portal + unavailable page)
const ICONS = {
  'icon-slider': [SITE],
  'icon-fast': [SITE],
  'icon-contact': [SITE],
  'icon-unavailable': [SITE, PORTAL],
  'icon-empty': [PORTAL],
};
const ICON_SIZE = 360;

// Landing hero as a (non-interactive) before/after: <name>-before.png on the left of SPLIT,
// <name>.png on the right, plus the same white divider + round handle as the listing slider.
const SPLIT = 0.6; // fraction of the width, just left of the porch
async function beforeAfter(name) {
  const after = path.join(RAW, name + '.png');
  const before = path.join(RAW, name + '-before.png');
  if (!fs.existsSync(before)) return after;
  const { width: W, height: H } = await sharp(after).metadata();
  const x = Math.round(W * SPLIT);
  const left = await sharp(before).resize(W, H, { fit: 'fill' }).extract({ left: 0, top: 0, width: x, height: H }).toBuffer();
  const cy = Math.round(H * 0.56);
  const r = Math.round(H * 0.045);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs><filter id="s" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#231d18" flood-opacity=".35"/></filter></defs>
    <rect x="${x - 2}" y="0" width="4" height="${H}" fill="#fff" opacity=".95" filter="url(#s)"/>
    <circle cx="${x}" cy="${cy}" r="${r}" fill="#fbf7f1" filter="url(#s)"/>
    <path d="M${x - r * 0.22} ${cy - r * 0.32} L${x - r * 0.5} ${cy} L${x - r * 0.22} ${cy + r * 0.32} M${x + r * 0.22} ${cy - r * 0.32} L${x + r * 0.5} ${cy} L${x + r * 0.22} ${cy + r * 0.32}"
      fill="none" stroke="#231d18" stroke-width="${Math.max(2, r * 0.09)}" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
  console.log('split', name, 'at', x + 'px of', W);
  return sharp(after).composite([{ input: left, left: 0, top: 0 }, { input: Buffer.from(svg), left: 0, top: 0 }]).png().toBuffer();
}

async function scene(name, outDir, widths) {
  const src = await beforeAfter(name);
  for (const w of widths) {
    const suffix = widths.length > 1 && w !== widths[0] ? '-' + w : '';
    const base = sharp(src).resize({ width: w, withoutEnlargement: true });
    await base.clone().webp({ quality: 78 }).toFile(path.join(outDir, name + suffix + '.webp'));
    await base.clone().jpeg({ quality: 80, progressive: true }).toFile(path.join(outDir, name + suffix + '.jpg'));
  }
  console.log('scene', name, widths.join('/'));
}

// Magenta backdrop -> transparent. Flood fill from every border pixel through "magenta-ish"
// pixels, so magenta-ish colour INSIDE the subject (red geraniums) is never touched.
async function icon(name, outDirs) {
  const src = path.join(RAW, name + '.png');
  const { data, info } = await sharp(src).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width: W, height: H } = info;
  const px = i => [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
  const isBg = i => { const [r, g, b] = px(i); return r - g > 70 && b - g > 40 && r > 120; };
  const isFringe = i => { const [r, g, b] = px(i); return r - g > 40 && b - g > 20; };

  const bg = new Uint8Array(W * H);
  const stack = [];
  for (let x = 0; x < W; x++) { stack.push(x, (H - 1) * W + x); }
  for (let y = 0; y < H; y++) { stack.push(y * W, y * W + W - 1); }
  while (stack.length) {
    const i = stack.pop();
    if (bg[i] || !isBg(i)) continue;
    bg[i] = 1;
    const x = i % W, y = (i / W) | 0;
    if (x > 0) stack.push(i - 1);
    if (x < W - 1) stack.push(i + 1);
    if (y > 0) stack.push(i - W);
    if (y < H - 1) stack.push(i + W);
  }
  // Enclosed holes (inside a key ring, between handset and cord) can't be reached from the
  // border. Nothing in these icons is genuinely magenta (red geraniums fail isBg: b-g is ~10),
  // so clear strongly magenta pixels everywhere.
  for (let i = 0; i < W * H; i++) if (!bg[i] && isBg(i)) bg[i] = 1;
  // Two passes eating pink anti-aliased fringe that touches the cleared background.
  for (let pass = 0; pass < 2; pass++) {
    const eat = [];
    for (let i = 0; i < W * H; i++) {
      if (bg[i] || !isFringe(i)) continue;
      const x = i % W, y = (i / W) | 0;
      if ((x > 0 && bg[i - 1]) || (x < W - 1 && bg[i + 1]) || (y > 0 && bg[i - W]) || (y < H - 1 && bg[i + W])) eat.push(i);
    }
    eat.forEach(i => { bg[i] = 1; });
  }

  let minX = W, minY = H, maxX = 0, maxY = 0;
  for (let i = 0; i < W * H; i++) {
    if (bg[i]) { data[i * 4 + 3] = 0; continue; }
    const x = i % W, y = (i / W) | 0;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  const keyed = sharp(data, { raw: { width: W, height: H, channels: 4 } })
    .extract({ left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 })
    .resize({ width: ICON_SIZE, height: ICON_SIZE, fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } });
  const buf = await keyed.png().toBuffer();
  for (const dir of outDirs) {
    await sharp(buf).webp({ quality: 82, alphaQuality: 90 }).toFile(path.join(dir, name + '.webp'));
    await sharp(buf).png({ compressionLevel: 9, palette: true }).toFile(path.join(dir, name + '.png'));
  }
  console.log('icon ', name, 'bbox', maxX - minX + 1, 'x', maxY - minY + 1);
}

(async () => {
  fs.mkdirSync(SITE, { recursive: true });
  fs.mkdirSync(PORTAL, { recursive: true });
  for (const [n, [dir, widths]] of Object.entries(SCENES)) {
    if (fs.existsSync(path.join(RAW, n + '.png'))) await scene(n, dir, widths); else console.log('skip ', n, '(no raw file)');
  }
  for (const [n, dirs] of Object.entries(ICONS)) {
    if (fs.existsSync(path.join(RAW, n + '.png'))) await icon(n, dirs); else console.log('skip ', n, '(no raw file)');
  }
})().catch(e => { console.error(e); process.exit(1); });
