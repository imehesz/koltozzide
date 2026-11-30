'use strict';
// JSON API behind the listing editor. Mounted at /agentportal/api.
const express = require('express');
const multer = require('multer');
const config = require('../config');
const { t } = require('../i18n');
const auth = require('../auth');
const build = require('../build');
const images = require('../images');
const listings = require('../listings');
const settlements = require('../settlements');
const paths = require('../paths');
const zipImport = require('../zip-import');

const router = express.Router();
const imageUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxUploadBytes, files: 1 } });
const zipUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.maxZipBytes, files: 1 } });

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

router.use(auth.requireUser);

router.get('/settlements', (req, res) => {
  res.json(settlements.search(String(req.query.q || '').slice(0, 60), 15));
});

// Resolve :id to a listing the user may edit, or 404.
router.param('id', wrap(async (req, res, next) => {
  const listing = await listings.getForUser(req.params.id, req.user);
  if (!listing) return res.status(404).json({ error: t('error.notFound') });
  req.listing = listing;
  next();
}));

async function stateAfterBuild(listing, cfg, warnings) {
  const fresh = await require('../db').knex('listings').where({ id: listing.id }).first();
  return {
    config: cfg,
    warnings,
    status: fresh.status,
    images: await listings.imageState(fresh),
    previewUrl: paths.previewPath(fresh),
    liveUrl: paths.livePath(fresh),
  };
}

router.post('/listings/:id/config', wrap(async (req, res) => {
  const cfg = await listings.saveConfig(req.listing, req.body && req.body.config);
  const { warnings } = await build.buildPreview(req.listing.id);
  res.json(await stateAfterBuild(req.listing, cfg, warnings));
}));

router.post('/listings/:id/images/:name', imageUpload.single('file'), wrap(async (req, res) => {
  const name = req.params.name;
  if (!images.isValidName(name)) return res.status(400).json({ error: t('images.badName') });
  if (!req.file) return res.status(400).json({ error: t('images.noFile') });
  await listings.addImage(req.listing, name, req.file.buffer);
  res.json({ images: await listings.imageState(req.listing) });
}));

router.delete('/listings/:id/images/:name', wrap(async (req, res) => {
  const name = req.params.name;
  if (!images.isValidName(name)) return res.status(400).json({ error: t('images.badName') });
  await listings.removeImage(req.listing, name);
  res.json({ images: await listings.imageState(req.listing) });
}));

/** ZIP with config.json and/or images named hero.jpg, slot01_BEFORE.jpg, slot01_AFTER.jpg, slot05.png ... */
router.post('/listings/:id/import', zipUpload.single('file'), wrap(async (req, res) => {
  if (!req.file) return res.status(400).json({ error: t('images.noFile') });
  const r = await zipImport.importZip(req.listing, req.file.buffer);
  const { warnings, cfg: built } = await build.buildPreview(req.listing.id);
  const out = await stateAfterBuild(req.listing, r.cfg || built, warnings);
  out.imported = r.imported;
  out.skipped = r.skipped;
  out.configImported = r.configImported;
  res.json(out);
}));

/**
 * New-listing form: read a ZIP without creating anything, so the form can pre-fill
 * town + street and show what will be imported.
 */
router.post('/zip-peek', zipUpload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: t('images.noFile') });
  const z = zipImport.readZip(req.file.buffer);
  const loc = zipImport.locationFromConfig(z.configInput);
  res.json({
    settlement: loc.settlement,
    street: loc.street,
    imageCount: z.files.length,
    hasConfig: !!z.configInput,
    title: z.configInput && z.configInput.hero && typeof z.configInput.hero.title === 'string' ? z.configInput.hero.title.slice(0, 140) : '',
    skipped: z.skipped,
  });
});

router.post('/listings/:id/publish', wrap(async (req, res) => {
  const { warnings } = await build.publish(req.listing.id);
  const fresh = await require('../db').knex('listings').where({ id: req.listing.id }).first();
  res.json({ status: fresh.status, warnings, liveUrl: paths.livePath(fresh), liveCount: await listings.liveCount(fresh.user_id) });
}));

router.post('/listings/:id/unpublish', wrap(async (req, res) => {
  await build.unpublish(req.listing.id);
  const fresh = await require('../db').knex('listings').where({ id: req.listing.id }).first();
  res.json({ status: fresh.status, liveCount: await listings.liveCount(fresh.user_id) });
}));

module.exports = router;
