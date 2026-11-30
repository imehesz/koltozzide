'use strict';
/*
 * Animated landing hero: the before/after divider starts at SPLIT, eases 25% to the left, back,
 * 25% to the right, back, and loops. Writes hero-anim.webp / hero-anim-800.webp (animated WebP,
 * what the page uses) and hero-anim.gif (fallback) into site-assets/.
 *
 * Usage: node tools/make-hero-anim.js <raw-dir>   (raw-dir holds hero.png + hero-before.png)
 * Needs ffmpeg on PATH.
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const sharp = require('sharp');

const RAW = path.resolve(process.argv[2] || '.');
const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'site-assets');
const FRAMES = path.join(RAW, 'hero-anim-frames');
const W = 1376, H = 768;          // source size
const SPLIT = 0.6, SWING = 0.25;  // middle + how far each way (fraction of width)
const FPS = 15;
const MOVE = 1.1, HOLD = 0.35;    // seconds per move, pause at each turning point

const ease = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2); // easeInOutCubic

// keyframes: middle -> left -> middle -> right -> middle (loop restarts at middle)
function positions() {
  const stops = [SPLIT, SPLIT - SWING, SPLIT, SPLIT + SWING, SPLIT];
  const out = [];
  for (let s = 0; s < stops.length - 1; s++) {
    const n = Math.round(MOVE * FPS);
    for (let i = 0; i < n; i++) out.push(stops[s] + (stops[s + 1] - stops[s]) * ease(i / n));
    for (let i = 0; i < Math.round(HOLD * FPS); i++) out.push(stops[s + 1]);
  }
  return out;
}

function overlay(x) {
  const cy = Math.round(H * 0.56);
  const r = Math.round(H * 0.045);
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <defs><filter id="s" x="-50%" y="-50%" width="200%" height="200%"><feDropShadow dx="0" dy="2" stdDeviation="4" flood-color="#231d18" flood-opacity=".35"/></filter></defs>
    <rect x="${x - 2}" y="0" width="4" height="${H}" fill="#fff" opacity=".95" filter="url(#s)"/>
    <circle cx="${x}" cy="${cy}" r="${r}" fill="#fbf7f1" filter="url(#s)"/>
    <path d="M${x - r * 0.22} ${cy - r * 0.32} L${x - r * 0.5} ${cy} L${x - r * 0.22} ${cy + r * 0.32} M${x + r * 0.22} ${cy - r * 0.32} L${x + r * 0.5} ${cy} L${x + r * 0.22} ${cy + r * 0.32}"
      fill="none" stroke="#231d18" stroke-width="${Math.max(2, r * 0.09)}" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`);
}

(async () => {
  fs.mkdirSync(FRAMES, { recursive: true });
  for (const f of fs.readdirSync(FRAMES)) fs.unlinkSync(path.join(FRAMES, f));
  const after = await sharp(path.join(RAW, 'hero.png')).resize(W, H, { fit: 'fill' }).png().toBuffer();
  const before = await sharp(path.join(RAW, 'hero-before.png')).resize(W, H, { fit: 'fill' }).png().toBuffer();

  const pos = positions();
  for (let i = 0; i < pos.length; i++) {
    const x = Math.round(W * pos[i]);
    const left = await sharp(before).extract({ left: 0, top: 0, width: x, height: H }).toBuffer();
    await sharp(after).composite([{ input: left, left: 0, top: 0 }, { input: overlay(x), left: 0, top: 0 }])
      .png({ compressionLevel: 1 }).toFile(path.join(FRAMES, 'f' + String(i).padStart(4, '0') + '.png'));
  }
  console.log(pos.length + ' frames, ' + (pos.length / FPS).toFixed(1) + ' s loop');

  const input = ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(FRAMES, 'f%04d.png')];
  const webp = (w, q, file) => execFileSync('ffmpeg', input.concat(['-vf', `scale=${w}:-2:flags=lanczos`, '-c:v', 'libwebp_anim', '-lossless', '0', '-q:v', String(q), '-compression_level', '6', '-loop', '0', path.join(OUT, file)]));
  webp(1200, 72, 'hero-anim.webp');
  webp(800, 70, 'hero-anim-800.webp');
  // GIF: per-file optimised palette, light dithering (watercolour gradients band badly without it)
  execFileSync('ffmpeg', input.concat(['-vf', 'scale=800:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=256:stats_mode=diff[p];[b][p]paletteuse=dither=sierra2_4a:diff_mode=rectangle', '-loop', '0', path.join(OUT, 'hero-anim.gif')]));

  for (const f of ['hero-anim.webp', 'hero-anim-800.webp', 'hero-anim.gif']) {
    console.log(f.padEnd(20) + Math.round(fs.statSync(path.join(OUT, f)).size / 1024) + ' KB');
  }
})().catch(e => { console.error(e.stderr ? String(e.stderr) : e); process.exit(1); });
