'use strict';
// Filesystem locations + public URLs of a listing. Every path is built from regex-checked slugs.
const path = require('path');
const config = require('./config');
const { isSafeSlug } = require('./slug');

function assertSlugs(listing) {
  if (!isSafeSlug(listing.settlement_slug) || !isSafeSlug(listing.listing_slug)) {
    throw new Error('unsafe slug on listing ' + listing.id);
  }
}

function settlementDir(listing) {
  assertSlugs(listing);
  return path.join(config.publicWebRoot, listing.settlement_slug);
}

function liveDir(listing) {
  return path.join(settlementDir(listing), listing.listing_slug);
}

function previewDir(listing) {
  return path.join(liveDir(listing), 'minta');
}

function liveUrl(listing) {
  assertSlugs(listing);
  return config.publicUrl + '/' + listing.settlement_slug + '/' + listing.listing_slug + '/';
}

function previewUrl(listing) {
  return liveUrl(listing) + 'minta/';
}

// Root-relative versions for links inside the portal (work behind any proxy/origin).
function livePath(listing) {
  assertSlugs(listing);
  return config.basePath + '/' + listing.settlement_slug + '/' + listing.listing_slug + '/';
}

function previewPath(listing) {
  return livePath(listing) + 'minta/';
}

module.exports = { settlementDir, liveDir, previewDir, liveUrl, previewUrl, livePath, previewPath };
