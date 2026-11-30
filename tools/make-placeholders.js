'use strict';
/*
 * Editor placeholder images -> public/img/ph-*.webp (served under /agentportal/assets/img/).
 * Shown only inside the listing editor where the agent hasn't uploaded a photo yet; never published.
 *   ph-hero      the landing illustration (renovated house)
 *   ph-before    room "now" image  (the run-down version of the same house)
 *   ph-after     room "plan" image (the renovated version, same framing)
 *   ph-plan      a simple line-drawn floor plan
 * Usage: node tools/make-placeholders.js <art-dir>   (art-dir holds hero.png + hero-before.png)
 */
const path = require('path');
const sharp = require('sharp');

const art = path.resolve(process.argv[2] || '');
const out = path.join(__dirname, '..', 'public', 'img');

const PLAN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" viewBox="0 0 1200 800">
<rect width="1200" height="800" fill="#fbf7f1"/>
<g fill="none" stroke="#a2744a" stroke-width="10" stroke-linejoin="round">
  <rect x="120" y="100" width="960" height="600"/>
  <path d="M520 100v230M520 410v290M120 380h280M480 380h40M520 330h560M800 330v370M880 330h-80"/>
</g>
<g fill="none" stroke="#a2744a" stroke-width="4" opacity=".6">
  <path d="M400 380a80 80 0 0 1 80 -80M520 330a80 80 0 0 0 0 80"/>
  <rect x="170" y="440" width="180" height="120" rx="10"/><rect x="590" y="140" width="220" height="140" rx="10"/>
  <rect x="860" y="400" width="160" height="230" rx="10"/><circle cx="300" cy="230" r="55"/>
</g>
<g font-family="Inter, Arial, sans-serif" font-size="30" fill="#6f6255" text-anchor="middle">
  <text x="320" y="330">Nappali</text><text x="800" y="230">Konyha</text><text x="660" y="540">Hálószoba</text><text x="940" y="380">Fürdő</text>
</g>
</svg>`;

(async () => {
  const save = (img, name, w, h) => img.resize(w, h, { fit: 'cover', position: 'centre' }).webp({ quality: 72 }).toFile(path.join(out, name + '.webp'));
  // The two illustrations have different pixel sizes but the same 16:9 framing: scale both to the same box.
  await save(sharp(path.join(art, 'hero.png')), 'ph-hero', 1600, 900);
  await save(sharp(path.join(art, 'hero-before.png')).resize(1376, 768), 'ph-before', 1200, 880);
  await save(sharp(path.join(art, 'hero.png')), 'ph-after', 1200, 880);
  await sharp(Buffer.from(PLAN_SVG)).webp({ quality: 80 }).toFile(path.join(out, 'ph-plan.webp'));
  console.log('placeholders written to ' + out);
})().catch(e => { console.error(e); process.exit(1); });
