'use strict';
/*
 * config.json schema v1 + normalizer.
 *
 * normalize() never throws on bad shapes: it keeps what fits, drops what doesn't, clamps
 * string lengths and fills defaults, so the editor, the raw-JSON tab and ZIP imports all go
 * through the same gate. Server-owned fields (listingId, settlement, street) are always
 * overwritten from the database row; a raw JSON edit can't move a listing to another URL.
 */

const SCHEMA_VERSION = '1.0';
const SLOT_COUNT = 16;
const SLOT_IDS = Array.from({ length: SLOT_COUNT }, (_, i) => 'slot' + String(i + 1).padStart(2, '0'));
const SLOT_TYPES = ['photo', 'floorplan'];
const CONTACT_MODES = ['phone', 'email'];
const NEIGHBORHOOD_ICONS = ['train', 'bus', 'shop', 'school', 'park', 'car', 'health', 'sport', 'water', 'church'];
const MAX_STATS = 3;
const MAX_FACTS = 3;
const MAX_NEIGHBORHOOD_ITEMS = 6;
const MAX_PINS = 30;

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const obj = v => (isObj(v) ? v : {});
const arr = v => (Array.isArray(v) ? v : []);
const bool = (v, d) => (typeof v === 'boolean' ? v : d);
function str(v, max, d) {
  if (typeof v === 'number') v = String(v);
  if (typeof v !== 'string') return d === undefined ? '' : d;
  return v.replace(/\r\n?/g, '\n').trim().slice(0, max);
}
function num(v, min, max) {
  const n = typeof v === 'string' ? parseFloat(v) : v;
  if (typeof n !== 'number' || !isFinite(n)) return null;
  return Math.round(Math.min(max, Math.max(min, n)) * 10) / 10;
}

function defaultSlot(id) {
  return { id, enabled: false, type: 'photo', slideshow: true, onPlan: true, title: '', level: '', description: '', facts: [], pins: [] };
}

function defaultConfig(ctx) {
  return normalize({
    hero: {
      eyebrow: ctx.settlementName,
      title: '',
      lead: '',
      subtitle: '',
      ctaText: 'Nézd meg, mi lehet belőle →',
      disclaimerTitle: '',
      disclaimerText: '',
      stats: [],
    },
    // A new listing opens in the editor looking like a finished page: 3 rooms + the neighborhood
    // strip are on, shown with placeholder photos / hint text until the agent fills them.
    neighborhood: { enabled: true, headline: '', items: [] },
    slots: SLOT_IDS.map((id, i) => Object.assign(defaultSlot(id), { enabled: i < 3 })),
    contact: { enabled: true, mode: 'phone', showPhone: true, formHeadline: 'Érdekel az ingatlan?' },
    seo: { metaTitle: '', metaDescription: '' },
    legal: { disclaimer: '' },
  }, ctx);
}

/**
 * @param input  anything (parsed JSON)
 * @param ctx    { listingSlug, settlementSlug, settlementName, streetName }
 */
function normalize(input, ctx) {
  const c = obj(input);
  const hero = obj(c.hero);
  const nb = obj(c.neighborhood);
  const contact = obj(c.contact);
  const seo = obj(c.seo);
  const legal = obj(c.legal);

  const inSlots = arr(c.slots);
  const slots = SLOT_IDS.map((id, i) => {
    // Accept slots by id, falling back to position, so a hand-edited file with ids missing still works.
    const s = obj(inSlots.find(x => isObj(x) && x.id === id) || (isObj(inSlots[i]) && !inSlots[i].id ? inSlots[i] : null));
    const type = SLOT_TYPES.includes(s.type) ? s.type : 'photo';
    return {
      id,
      enabled: bool(s.enabled, false),
      type,
      // photo slots only: shown in the room slideshow / offered as a floor-plan pin photo
      slideshow: bool(s.slideshow, true),
      onPlan: bool(s.onPlan, true),
      title: str(s.title, 80),
      level: str(s.level, 120),
      description: str(s.description, 1200),
      facts: arr(s.facts).filter(isObj).slice(0, MAX_FACTS)
        .map(f => ({ label: str(f.label, 40), value: str(f.value, 120) }))
        .filter(f => f.label || f.value),
      pins: type !== 'floorplan' ? [] : arr(s.pins).filter(isObj).slice(0, MAX_PINS)
        .map(p => ({
          x: num(p.x, 0, 100),
          y: num(p.y, 0, 100),
          label: str(p.label, 60),
          slotRef: SLOT_IDS.includes(p.slotRef) ? p.slotRef : '',
        }))
        .filter(p => p.x !== null && p.y !== null),
    };
  });

  return {
    schemaVersion: SCHEMA_VERSION,
    listingId: ctx.listingSlug || '',
    settlement: { name: ctx.settlementName, slug: ctx.settlementSlug },
    street: ctx.streetName,
    hero: {
      eyebrow: str(hero.eyebrow, 80, ctx.settlementName),
      title: str(hero.title, 140),
      lead: str(hero.lead, 140),
      subtitle: str(hero.subtitle, 300),
      ctaText: str(hero.ctaText, 50),
      disclaimerTitle: str(hero.disclaimerTitle, 60),
      disclaimerText: str(hero.disclaimerText, 300),
      stats: arr(hero.stats).filter(isObj).slice(0, MAX_STATS)
        .map(s => ({ value: str(s.value, 20), label: str(s.label, 40) }))
        .filter(s => s.value || s.label),
    },
    neighborhood: {
      enabled: bool(nb.enabled, false),
      headline: str(nb.headline, 160),
      items: arr(nb.items).filter(isObj).slice(0, MAX_NEIGHBORHOOD_ITEMS)
        .map(it => ({
          icon: NEIGHBORHOOD_ICONS.includes(it.icon) ? it.icon : 'park',
          value: str(it.value, 20),
          label: str(it.label, 60),
        }))
        .filter(it => it.value || it.label),
    },
    slots,
    contact: {
      enabled: bool(contact.enabled, true),
      mode: CONTACT_MODES.includes(contact.mode) ? contact.mode : 'phone',
      showPhone: bool(contact.showPhone, true),
      formHeadline: str(contact.formHeadline, 120),
    },
    seo: {
      metaTitle: str(seo.metaTitle, 120),
      metaDescription: str(seo.metaDescription, 300),
    },
    legal: { disclaimer: str(legal.disclaimer, 1000) },
  };
}

function ctxFromListing(listing) {
  return {
    listingSlug: listing.listing_slug,
    settlementSlug: listing.settlement_slug,
    settlementName: listing.settlement_name,
    streetName: listing.street_name,
  };
}

function fromListing(listing) {
  let parsed = {};
  try { parsed = JSON.parse(listing.config_json || '{}'); } catch (e) { parsed = {}; }
  return normalize(parsed, ctxFromListing(listing));
}

module.exports = {
  SCHEMA_VERSION, SLOT_COUNT, SLOT_IDS, SLOT_TYPES, CONTACT_MODES, NEIGHBORHOOD_ICONS,
  MAX_STATS, MAX_FACTS, MAX_NEIGHBORHOOD_ITEMS, MAX_PINS,
  defaultConfig, normalize, fromListing, ctxFromListing,
};
