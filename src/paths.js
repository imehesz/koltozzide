'use strict';
// Filesystem locations + public URLs of a listing. Every path is built from regex-checked slugs.
// Layout: /<agent-slug>/                         agent page (their live listings)
//         /<agent-slug>/<city>/<street>-<id>/    listing (minta/ = preview)
const path = require('path');
const config = require('./config');
const { isSafeSlug } = require('./slug');

function assertSlugs(listing) {
  if (!isSafeSlug(listing.agent_slug) || !isSafeSlug(listing.settlement_slug) || !isSafeSlug(listing.listing_slug)) {
    throw new Error('unsafe slug on listing ' + listing.id);
  }
}

function assertAgentSlug(slug) {
  if (!isSafeSlug(slug)) throw new Error('unsafe agent slug: ' + slug);
  return slug;
}

/** The agent's folder: PUBLIC_WEB_ROOT/<agent-slug>. */
function agentDir(agentSlug) {
  return path.join(config.publicWebRoot, assertAgentSlug(agentSlug));
}

/** Root-relative URL of the agent page, for links inside the portal. */
function agentPath(agentSlug) {
  return config.basePath + '/' + assertAgentSlug(agentSlug) + '/';
}

function agentUrl(agentSlug) {
  return config.publicUrl + '/' + assertAgentSlug(agentSlug) + '/';
}

/** "<agent>/<city>/<street>-<id>" */
function rel(listing) {
  assertSlugs(listing);
  return listing.agent_slug + '/' + listing.settlement_slug + '/' + listing.listing_slug;
}

function settlementDir(listing) {
  assertSlugs(listing);
  return path.join(config.publicWebRoot, listing.agent_slug, listing.settlement_slug);
}

function liveDir(listing) {
  return path.join(settlementDir(listing), listing.listing_slug);
}

function previewDir(listing) {
  return path.join(liveDir(listing), 'minta');
}

function liveUrl(listing) {
  return config.publicUrl + '/' + rel(listing) + '/';
}

function previewUrl(listing) {
  return liveUrl(listing) + 'minta/';
}

// Root-relative versions for links inside the portal (work behind any proxy/origin).
function livePath(listing) {
  return config.basePath + '/' + rel(listing) + '/';
}

function previewPath(listing) {
  return livePath(listing) + 'minta/';
}

module.exports = {
  agentDir, agentPath, agentUrl, rel,
  settlementDir, liveDir, previewDir, liveUrl, previewUrl, livePath, previewPath,
};
