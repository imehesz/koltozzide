'use strict';
// Line icons for the neighborhood strip (24x24, stroked by the page's CSS).
const ICONS = {
  train: '<rect x="5" y="3" width="14" height="13" rx="3"/><path d="M5 10h14M9 6.5h6M8 20l1.5-4M16 20l-1.5-4"/><circle cx="8.5" cy="13" r=".6"/><circle cx="15.5" cy="13" r=".6"/>',
  bus: '<rect x="4" y="3" width="16" height="14" rx="2.5"/><path d="M4 11h16M8 7h8M7 17v3M17 17v3"/><circle cx="8" cy="14" r=".6"/><circle cx="16" cy="14" r=".6"/>',
  shop: '<path d="M4 9l1.2-5h13.6L20 9M4 9v11h16V9M4 9c0 1.7 1.3 3 3 3s3-1.3 3-3c0 1.7 1.3 3 3 3s3-1.3 3-3c0 1.7 1.3 3 3 3"/><path d="M10 20v-5h4v5"/>',
  school: '<path d="M2.5 9L12 4.5 21.5 9 12 13.5z"/><path d="M6.5 11v5c1.5 1.6 3.4 2.4 5.5 2.4s4-.8 5.5-2.4v-5M21.5 9v6"/>',
  park: '<path d="M12 21v-7M12 14l-3-2.5M12 15.5l3-2.5"/><path d="M12 3c-3 0-5.5 2.4-5.5 5.4 0 1 .3 2 .8 2.8C6 12 5 13.3 5 14.8 5 17 6.9 18.5 9 18.5h6c2.1 0 4-1.5 4-3.7 0-1.5-1-2.8-2.3-3.6.5-.8.8-1.8.8-2.8C17.5 5.4 15 3 12 3z"/>',
  car: '<path d="M4 16v-4l2-5h12l2 5v4M4 16h16M4 16v3h3v-3M17 16v3h3v-3M4 12h16"/><circle cx="7.5" cy="14" r=".6"/><circle cx="16.5" cy="14" r=".6"/>',
  health: '<rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/>',
  sport: '<circle cx="12" cy="12" r="8"/><path d="M12 4v16M4 12h16M6.3 6.3c2.8 2.8 2.8 8.6 0 11.4M17.7 6.3c-2.8 2.8-2.8 8.6 0 11.4"/>',
  water: '<path d="M3 9c1.5-1.3 3-1.3 4.5 0s3 1.3 4.5 0 3-1.3 4.5 0 3 1.3 4.5 0M3 14c1.5-1.3 3-1.3 4.5 0s3 1.3 4.5 0 3-1.3 4.5 0 3 1.3 4.5 0M3 19c1.5-1.3 3-1.3 4.5 0s3 1.3 4.5 0 3-1.3 4.5 0 3 1.3 4.5 0"/>',
  church: '<path d="M12 2v4M10.5 3.5h3M12 6l-5 5v9h10v-9zM4 20h16M10 20v-4a2 2 0 014 0v4"/>',
};

function svg(name) {
  return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[name] || ICONS.park) + '</svg>';
}

module.exports = { svg, names: Object.keys(ICONS) };
