'use strict';
// Listing data access shared by the portal, API and admin routes.
const fsp = require('fs').promises;
const path = require('path');
const { knex, now } = require('./db');
const listingConfig = require('./listing-config');
const settlements = require('./settlements');
const images = require('./images');
const paths = require('./paths');
const { cleanStreetName, listingSlug } = require('./slug');

/** The listing if `user` owns it (or is an admin: the admin listings tab links to every editor), otherwise null. */
async function getForUser(id, user) {
  const n = parseInt(id, 10);
  if (!n || !user) return null;
  const listing = await knex('listings').where({ id: n }).first();
  if (!listing) return null;
  if (listing.user_id !== user.id && !require('./auth').isAdmin(user)) return null;
  return listing;
}

async function create(user, settlementSlug, streetInput) {
  const settlement = settlements.get(String(settlementSlug || ''));
  if (!settlement) { const e = new Error('settlement'); e.userKey = 'newListing.badSettlement'; throw e; }
  const street = cleanStreetName(streetInput);
  if (!street) { const e = new Error('street'); e.userKey = 'newListing.badStreet'; throw e; }

  const agentSlug = await require('./agents').ensureSlug(user);
  const ts = now();
  const ctx = { settlementSlug: settlement.slug, settlementName: settlement.name, streetName: street, listingSlug: '' };
  const inserted = await knex('listings').insert({
    user_id: user.id,
    agent_slug: agentSlug, // frozen with the listing's URL, even if the agent is renamed later
    settlement_slug: settlement.slug,
    settlement_name: settlement.name,
    street_name: street,
    status: 'draft',
    config_json: JSON.stringify(listingConfig.defaultConfig(ctx)),
    created_at: ts,
    updated_at: ts,
  });
  const id = Array.isArray(inserted) ? (typeof inserted[0] === 'object' ? inserted[0].id : inserted[0]) : inserted;
  const slug = listingSlug(street, id);
  ctx.listingSlug = slug;
  await knex('listings').where({ id }).update({
    listing_slug: slug,
    config_json: JSON.stringify(listingConfig.defaultConfig(ctx)),
  });
  return knex('listings').where({ id }).first();
}

async function saveConfig(listing, input) {
  const cfg = listingConfig.normalize(input, listingConfig.ctxFromListing(listing));
  await knex('listings').where({ id: listing.id }).update({ config_json: JSON.stringify(cfg), updated_at: now() });
  return cfg;
}

/**
 * What the editor needs to show the photos: { name: { thumb, full } } for every original.
 * URLs point at the rendered copies in minta/img (rendered on upload), cache-busted by mtime.
 */
async function imageState(listing) {
  const sources = await images.listSources(listing.id);
  const base = paths.previewPath(listing) + 'img/';
  const dir = path.join(paths.previewDir(listing), 'img');
  const out = {};
  for (const name of Object.keys(sources)) {
    let v = 0;
    try { v = Math.round((await fsp.stat(path.join(dir, name + '_thumb.webp'))).mtimeMs); } catch (e) { /* not rendered */ }
    out[name] = { thumb: base + name + '_thumb.webp?v=' + v, full: base + name + '.webp?v=' + v };
  }
  return out;
}

/** Store an original and render it into minta/img right away so the editor can show it. */
async function addImage(listing, name, buffer) {
  const file = await images.saveSource(listing.id, name, buffer);
  await images.render(file, path.join(paths.previewDir(listing), 'img'), name);
}

async function removeImage(listing, name) {
  await images.removeSource(listing.id, name);
  const dir = path.join(paths.previewDir(listing), 'img');
  await Promise.all(images.outputNames(name).map(f => fsp.rm(path.join(dir, f), { force: true })));
}

async function liveCount(userId) {
  const row = await knex('listings').where({ user_id: userId, status: 'published' }).count({ n: 'id' }).first();
  return Number(row.n);
}

module.exports = { getForUser, create, saveConfig, imageState, addImage, removeImage, liveCount };
