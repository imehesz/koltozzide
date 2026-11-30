/*
 * Listing editor. One state object (the listing's config.json) rendered into tabs.
 * Inputs carry data-k="path.to.field"; one delegated listener writes them back into state.
 * Images upload immediately; text changes are saved with "Save & build preview".
 * Agent text only ever reaches the DOM through textContent / value / attributes.
 */
(function () {
  'use strict';
  var B = window.KID_EDITOR;
  var S = function (k, vars) {
    var s = B.strings['editor.' + k];
    if (s === undefined) return k;
    if (vars) s = s.replace(/\{(\w+)\}/g, function (m, v) { return vars[v] === undefined ? m : vars[v]; });
    return s;
  };

  var state = B.config;
  var imagesState = B.images;
  var status = B.status;
  var liveCount = B.liveCount;
  var warnings = null;
  var dirty = false;
  var previewStale = false;
  var busy = false;
  var tab = (location.hash || '').replace('#', '') || 'general';
  var openSlots = {};
  state.slots.forEach(function (s) { if (s.enabled) openSlots[s.id] = false; });

  // ---- tiny DOM helpers ----------------------------------------------------------------------
  function h(tag, attrs) {
    var e = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      var v = attrs[k];
      if (v === null || v === undefined || v === false) return;
      if (k === 'text') e.textContent = v;
      else if (k === 'class') e.className = v;
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v;
      else if (k === 'checked') e.checked = !!v;
      else if (k === 'html') e.innerHTML = v; // trusted, server-built SVG only
      else e.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) add(e, arguments[i]);
    return e;
  }
  function add(parent, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { add(parent, x); }); return; }
    parent.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  function get(path) {
    return path.split('.').reduce(function (o, k) { return o == null ? undefined : o[k]; }, state);
  }
  function set(path, v) {
    var keys = path.split('.'), o = state;
    for (var i = 0; i < keys.length - 1; i++) o = o[keys[i]];
    o[keys[keys.length - 1]] = v;
  }
  function field(label, input, hint) {
    return h('label', { class: 'fld' }, label, input, hint ? h('small', { text: hint }) : null);
  }
  function text(path, opts) {
    opts = opts || {};
    return h('input', { type: 'text', 'data-k': path, value: get(path) || '', maxlength: opts.max || 200, placeholder: opts.ph || '' });
  }
  function area(path, opts) {
    opts = opts || {};
    return h('textarea', { 'data-k': path, rows: opts.rows || 4, maxlength: opts.max || 1200, placeholder: opts.ph || '' }, get(path) || '');
  }
  function toggle(path, label) {
    return h('label', { class: 'switch' }, h('input', { type: 'checkbox', 'data-k': path, checked: !!get(path) }), h('span', { class: 'slider' }), h('span', { text: label }));
  }
  function slotNo(id) { return id.slice(4); }
  // UI icon from the server-built set (trusted SVG markup, never agent text).
  function ic(name) { return h('span', { class: 'ic-wrap', html: B.uiIcons[name] || '' }); }
  var TAB_ICONS = { general: 'image', neighborhood: 'pin', slots: 'grid', contact: 'phone', advanced: 'code' };

  // ---- API -------------------------------------------------------------------------------------
  function api(method, path, body, isForm) {
    var opts = { method: method, credentials: 'same-origin', headers: { Accept: 'application/json' } };
    if (body !== undefined) {
      if (isForm) opts.body = body;
      else { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
    }
    return fetch(B.apiBase + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status));
        return j;
      });
    });
  }

  // ---- root render ----------------------------------------------------------------------------
  var root = document.getElementById('editor');
  var TABS = ['general', 'neighborhood', 'slots', 'contact', 'advanced'];

  function render() {
    var scrollY = window.scrollY;
    root.textContent = '';
    var nav = h('nav', { class: 'tabs', role: 'tablist' }, TABS.map(function (k) {
      return h('button', {
        type: 'button', role: 'tab', class: k === tab ? 'on' : '', 'aria-selected': k === tab ? 'true' : 'false',
        onclick: function () { tab = k; history.replaceState(null, '', '#' + k); render(); }
      }, ic(TAB_ICONS[k]), S('tab.' + k));
    }));
    var panel = h('div', { class: 'panel card' });
    ({ general: renderGeneral, neighborhood: renderNeighborhood, slots: renderSlots, contact: renderContact, advanced: renderAdvanced })[tab](panel);
    add(root, [nav, panel, renderBar()]);
    window.scrollTo(0, scrollY);
  }

  root.addEventListener('input', onInput);
  root.addEventListener('change', onInput);
  function onInput(e) {
    var k = e.target.getAttribute && e.target.getAttribute('data-k');
    if (!k) return;
    var v = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    if (e.target.type === 'radio' && !e.target.checked) return;
    set(k, v);
    markDirty();
    // Selects / toggles that change the layout (slot type, contact mode, icon) redraw the panel.
    if (e.type === 'change' && e.target.hasAttribute('data-rerender')) render();
  }
  function markDirty() {
    if (!dirty) { dirty = true; updateBar(); }
  }

  // ---- images ---------------------------------------------------------------------------------
  function dropzone(name, label, hint) {
    var img = imagesState[name];
    var input = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true });
    var zone = h('div', { class: 'drop' + (img ? ' has' : ''), tabindex: '0', role: 'button', 'aria-label': label });
    var st = h("span", { class: "drop-status" });

    function upload(file) {
      if (!file) return;
      if (file.size > B.limits.maxUploadMb * 1048576) { alert(S('tooBig', { mb: B.limits.maxUploadMb })); return; }
      zone.classList.add('busy');
      st.textContent = S("uploading");
      var fd = new FormData();
      fd.append('file', file);
      api('POST', '/images/' + name, fd, true).then(function (r) {
        imagesState = r.images;
        previewStale = true;
        render();
      }).catch(function (err) {
        zone.classList.remove('busy');
        st.textContent = '';
        alert(err.message);
      });
    }
    input.addEventListener('change', function () { upload(input.files[0]); });
    zone.addEventListener('click', function (e) { if (!e.target.closest('.drop-del')) input.click(); });
    zone.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    zone.addEventListener('dragover', function (e) { e.preventDefault(); zone.classList.add('over'); });
    zone.addEventListener('dragleave', function () { zone.classList.remove('over'); });
    zone.addEventListener('drop', function (e) {
      e.preventDefault();
      zone.classList.remove('over');
      upload(e.dataTransfer.files[0]);
    });

    if (img) {
      add(zone, h('img', { src: img.thumb, alt: '' }));
      add(zone, h('button', {
        type: 'button', class: 'drop-del', 'aria-label': S('removeImage'), text: '×',
        onclick: function (e) {
          e.stopPropagation();
          if (!confirm(S('removeImageConfirm'))) return;
          api('DELETE', '/images/' + name).then(function (r) { imagesState = r.images; previewStale = true; render(); })
            .catch(function (err) { alert(err.message); });
        }
      }));
    } else {
      add(zone, h('span', { class: 'drop-ph' }, h('b', { text: '+' }), S('dropHere')));
    }
    add(zone, st);
    return h('div', { class: 'dropwrap' }, h('div', { class: 'drop-label', text: label }), zone, hint ? h('small', { class: 'muted', text: hint }) : null, input);
  }

  // ---- tab: general ---------------------------------------------------------------------------
  function renderGeneral(p) {
    add(p, h('h2', { text: S('tab.general') }));
    add(p, h('div', { class: 'grid2' },
      dropzone('hero', S('heroImage'), S('heroImageHint')),
      h('div', null,
        field(S('eyebrow'), text('hero.eyebrow', { max: 80 }), S('eyebrowHint')),
        field(S('heroTitle'), text('hero.title', { max: 140, ph: S('heroTitlePh') })),
        field(S('heroLead'), text('hero.lead', { max: 140, ph: S('heroLeadPh') })),
        field(S('heroSubtitle'), area('hero.subtitle', { rows: 3, max: 300, ph: S('heroSubtitlePh') })),
        field(S('ctaText'), text('hero.ctaText', { max: 50 }))
      )
    ));

    add(p, h('h3', { text: S('stats') }));
    add(p, h('p', { class: 'muted small', text: S('statsHint') }));
    add(p, listEditor('hero.stats', B.limits.maxStats, function () { return { value: '', label: '' }; }, function (i) {
      return [
        text('hero.stats.' + i + '.value', { max: 20, ph: S('statValuePh') }),
        text('hero.stats.' + i + '.label', { max: 40, ph: S('statLabelPh') })
      ];
    }));

    add(p, h('h3', { text: S('disclaimer') }));
    add(p, h('p', { class: 'muted small', text: S('disclaimerHint') }));
    add(p, h('div', { class: 'grid2' },
      field(S('disclaimerTitle'), text('hero.disclaimerTitle', { max: 60, ph: S('disclaimerTitlePh') })),
      field(S('disclaimerText'), area('hero.disclaimerText', { rows: 2, max: 300 }))
    ));
  }

  /** Repeating rows (stats, facts, neighborhood items) with add/remove. */
  function listEditor(path, max, blank, rowFn) {
    var list = get(path);
    var wrap = h('div', { class: 'rows' });
    list.forEach(function (_, i) {
      add(wrap, h('div', { class: 'row' }, rowFn(i), h('button', {
        type: 'button', class: 'btn small ghost', 'aria-label': S('remove'), text: '×',
        onclick: function () { list.splice(i, 1); markDirty(); render(); }
      })));
    });
    if (list.length < max) {
      add(wrap, h('button', {
        type: 'button', class: 'btn small', text: '+ ' + S('addRow'),
        onclick: function () { list.push(blank()); markDirty(); render(); }
      }));
    }
    return wrap;
  }

  // ---- tab: neighborhood ----------------------------------------------------------------------
  function renderNeighborhood(p) {
    add(p, h('h2', { text: S('tab.neighborhood') }));
    add(p, toggle('neighborhood.enabled', S('neighborhoodEnabled')));
    add(p, field(S('neighborhoodHeadline'), text('neighborhood.headline', { max: 160, ph: S('neighborhoodHeadlinePh') })));
    add(p, h('p', { class: 'muted small', text: S('neighborhoodHint') }));
    add(p, listEditor('neighborhood.items', B.limits.maxItems, function () { return { icon: 'shop', value: '', label: '' }; }, function (i) {
      var k = 'neighborhood.items.' + i + '.icon';
      var cur = get(k);
      var sel = h('select', { 'data-k': k, 'data-rerender': '1' }, B.limits.icons.map(function (n) {
        return h('option', { value: n, selected: n === cur ? 'selected' : null, text: S('icon.' + n) });
      }));
      return [
        h('span', { class: 'icon-preview', html: B.iconSvgs[cur] || '' }),
        sel,
        text('neighborhood.items.' + i + '.value', { max: 20, ph: S('nbValuePh') }),
        text('neighborhood.items.' + i + '.label', { max: 60, ph: S('nbLabelPh') })
      ];
    }));
  }

  // ---- tab: slots -----------------------------------------------------------------------------
  function slotBadge(s) {
    if (s.type === 'floorplan') {
      return imagesState[s.id + '_BEFORE'] ? ['plan', S('badgeFloorplan')] : ['none', S('badgeNoImage')];
    }
    var b = !!imagesState[s.id + '_BEFORE'], a = !!imagesState[s.id + '_AFTER'];
    if (b && a) return ['slider', S('badgeSlider')];
    if (b || a) return ['single', S('badgeSingle')];
    return ['none', S('badgeNoImage')];
  }

  function renderSlots(p) {
    add(p, h('h2', { text: S('tab.slots') }));
    add(p, h('p', { class: 'muted', text: S('slotsIntro') }));
    var enabledCount = state.slots.filter(function (s) { return s.enabled; }).length;
    add(p, h('p', { class: 'small' }, S('slotsEnabledCount', { n: enabledCount })));
    state.slots.forEach(function (s, i) { add(p, slotCard(s, i)); });
  }

  function slotCard(s, i) {
    var base = 'slots.' + i;
    var badge = slotBadge(s);
    var open = !!openSlots[s.id];
    var card = h('section', { class: 'slot' + (s.enabled ? ' on' : ' off') + (open ? ' open' : '') });

    var head = h('div', { class: 'slot-head' },
      h('button', {
        type: 'button', class: 'slot-toggle', 'aria-expanded': open ? 'true' : 'false',
        onclick: function () { openSlots[s.id] = !open; render(); }
      }, h('span', { class: 'slot-no', text: slotNo(s.id) }), h('span', { class: 'slot-title', text: s.title || S('slotUntitled') }), h('span', { class: 'chev', text: open ? '▴' : '▾' })),
      h('span', { class: 'badge b-' + badge[0], text: badge[1] }),
      h('label', { class: 'switch' }, h('input', { type: 'checkbox', 'data-k': base + '.enabled', 'data-rerender': '1', checked: s.enabled }), h('span', { class: 'slider' }), h('span', { class: 'sr', text: S('enabled') }))
    );
    add(card, head);
    if (!open) return card;

    var typeSel = h('div', { class: 'seg' }, ['photo', 'floorplan'].map(function (tp) {
      return h('label', { class: s.type === tp ? 'on' : '' },
        h('input', { type: 'radio', name: 'type-' + s.id, value: tp, 'data-k': base + '.type', 'data-rerender': '1', checked: s.type === tp }),
        S('type.' + tp));
    }));

    var body = h('div', { class: 'slot-body' }, field(S('slotType'), typeSel));
    if (s.type === 'photo') {
      add(body, h('div', { class: 'grid2' },
        dropzone(s.id + '_BEFORE', S('imgBefore'), S('imgBeforeHint')),
        dropzone(s.id + '_AFTER', S('imgAfter'), S('imgAfterHint'))
      ));
      add(body, h('div', { class: 'grid2' },
        field(S('slotTitle'), text(base + '.title', { max: 80, ph: S('slotTitlePh') })),
        field(S('slotLevel'), text(base + '.level', { max: 120, ph: S('slotLevelPh') }))
      ));
      add(body, field(S('slotDescription'), area(base + '.description', { rows: 4, max: 1200 })));
      add(body, h('div', { class: 'fld' }, h('span', { text: S('facts') }), listEditor(base + '.facts', B.limits.maxFacts, function () { return { label: '', value: '' }; }, function (j) {
        return [
          text(base + '.facts.' + j + '.label', { max: 40, ph: S('factLabelPh') }),
          text(base + '.facts.' + j + '.value', { max: 120, ph: S('factValuePh') })
        ];
      })));
    } else {
      add(body, h('div', { class: 'grid2' },
        field(S('slotTitle'), text(base + '.title', { max: 80, ph: S('floorplanTitlePh') })),
        field(S('slotLevel'), text(base + '.level', { max: 120, ph: S('floorplanLevelPh') }))
      ));
      add(body, field(S('floorplanNote'), area(base + '.description', { rows: 2, max: 1200, ph: S('floorplanNotePh') })));
      if (!imagesState[s.id + '_BEFORE']) add(body, dropzone(s.id + '_BEFORE', S('imgFloorplan'), S('imgFloorplanHint')));
      else add(body, pinEditor(s, i));
    }
    add(card, body);
    return card;
  }

  /** Click the plan to drop a pin, drag pins to move them. */
  function pinEditor(s, i) {
    var base = 'slots.' + i + '.pins';
    var img = imagesState[s.id + '_BEFORE'];
    var stage = h('div', { class: 'pin-stage' }, h('img', { src: img.full, alt: '', draggable: 'false' }));
    var dragging = null, moved = false;

    function pct(e) {
      var r = stage.getBoundingClientRect();
      return {
        x: Math.round(Math.min(100, Math.max(0, (e.clientX - r.left) / r.width * 100)) * 10) / 10,
        y: Math.round(Math.min(100, Math.max(0, (e.clientY - r.top) / r.height * 100)) * 10) / 10
      };
    }
    s.pins.forEach(function (pin, j) {
      var b = h('button', { type: 'button', class: 'epin', style: 'left:' + pin.x + '%;top:' + pin.y + '%', text: String(j + 1), 'aria-label': pin.label || String(j + 1) });
      b.addEventListener('pointerdown', function (e) { e.stopPropagation(); dragging = { j: j, el: b }; moved = false; b.setPointerCapture(e.pointerId); });
      b.addEventListener('pointermove', function (e) {
        if (!dragging || dragging.j !== j) return;
        var c = pct(e);
        pin.x = c.x; pin.y = c.y; moved = true;
        b.style.left = c.x + '%'; b.style.top = c.y + '%';
      });
      b.addEventListener('pointerup', function () { if (moved) markDirty(); dragging = null; });
      b.addEventListener('click', function (e) { e.stopPropagation(); });
      add(stage, b);
    });
    stage.addEventListener('click', function (e) {
      if (s.pins.length >= B.limits.maxPins) return;
      var c = pct(e);
      s.pins.push({ x: c.x, y: c.y, label: '', slotRef: '' });
      markDirty();
      render();
    });

    var photoSlots = state.slots.filter(function (x) { return x.type === 'photo'; });
    var rows = h('div', { class: 'rows' }, s.pins.map(function (pin, j) {
      var k = base + '.' + j;
      return h('div', { class: 'row' },
        h('span', { class: 'epin static', text: String(j + 1) }),
        text(k + '.label', { max: 60, ph: S('pinLabelPh') }),
        h('select', { 'data-k': k + '.slotRef' },
          h('option', { value: '', text: S('pinNoPhoto') }),
          photoSlots.map(function (x) {
            return h('option', { value: x.id, selected: pin.slotRef === x.id ? 'selected' : null, text: slotNo(x.id) + ' · ' + (x.title || S('slotUntitled')) + (x.enabled ? '' : ' (' + S('off') + ')') });
          })
        ),
        h('button', { type: 'button', class: 'btn small ghost', text: '×', 'aria-label': S('remove'), onclick: function () { s.pins.splice(j, 1); markDirty(); render(); } })
      );
    }));
    return h('div', { class: 'fld' },
      h('span', { text: S('pins') }),
      h('small', { class: 'muted', text: S('pinsHint') }),
      stage,
      rows,
      h('div', { class: 'row-actions' }, dropzone(s.id + '_BEFORE', S('imgFloorplanReplace')))
    );
  }

  // ---- tab: contact & SEO ---------------------------------------------------------------------
  function renderContact(p) {
    add(p, h('h2', { text: S('tab.contact') }));
    add(p, toggle('contact.enabled', S('contactEnabled')));
    var mode = state.contact.mode;
    add(p, field(S('contactMode'), h('div', { class: 'seg' }, ['phone', 'email'].map(function (m) {
      return h('label', { class: mode === m ? 'on' : '' },
        h('input', { type: 'radio', name: 'contact-mode', value: m, 'data-k': 'contact.mode', 'data-rerender': '1', checked: mode === m }),
        S('mode.' + m));
    })), S('modeHint.' + mode)));
    if (mode === 'phone' && !B.ownerHasPhone) add(p, h('p', { class: 'flash warn', text: S('noPhoneWarn') }));
    if (mode === 'email') add(p, toggle('contact.showPhone', S('showPhone')));
    add(p, field(S('formHeadline'), text('contact.formHeadline', { max: 120 })));
    add(p, h('p', { class: 'muted small' }, S('agentFromProfile'), ' ', h('a', { href: B.apiBase.replace(/\/api\/listings\/\d+$/, '/profile'), text: S('editProfile') })));

    add(p, h('h3', { text: S('seo') }));
    add(p, field(S('metaTitle'), text('seo.metaTitle', { max: 120 }), S('metaTitleHint')));
    add(p, field(S('metaDescription'), area('seo.metaDescription', { rows: 2, max: 300 }), S('metaDescriptionHint')));
    add(p, h('h3', { text: S('legal') }));
    add(p, field(S('legalDisclaimer'), area('legal.disclaimer', { rows: 3, max: 1000 })));
  }

  // ---- tab: advanced (raw JSON + ZIP) ---------------------------------------------------------
  function renderAdvanced(p) {
    add(p, h('h2', { text: S('tab.advanced') }));
    add(p, h('p', { class: 'muted', text: S('advancedIntro') }));
    add(p, h('div', { class: 'row-actions' },
      h('a', { class: 'btn', href: B.apiBase.replace('/api/listings/', '/listings/') + '/config.json', text: S('downloadJson') })
    ));

    var ta = h('textarea', { class: 'code', rows: 22, spellcheck: 'false' }, JSON.stringify(state, null, 2));
    var msg = h('p', { class: 'small' });
    add(p, h('h3', { text: S('rawJson') }));
    add(p, ta);
    add(p, msg);
    add(p, h('button', {
      type: 'button', class: 'btn primary', text: S('applyJson'),
      onclick: function () {
        var parsed;
        try { parsed = JSON.parse(ta.value); } catch (err) { msg.className = 'flash err'; msg.textContent = S('jsonError', { msg: err.message }); return; }
        state = parsed;
        save();
      }
    }));

    add(p, h('h3', { text: S('zipImport') }));
    add(p, h('p', { class: 'muted small', text: S('zipHint') }));
    var zipIn = h('input', { type: 'file', accept: '.zip,application/zip' });
    var zipMsg = h('p', { class: 'small' });
    add(p, h('div', { class: 'row-actions' }, zipIn, h('button', {
      type: 'button', class: 'btn', text: S('zipUpload'),
      onclick: function () {
        if (!zipIn.files[0]) return;
        if (dirty && !confirm(S('zipOverwrite'))) return;
        var fd = new FormData();
        fd.append('file', zipIn.files[0]);
        zipMsg.className = 'small'; zipMsg.textContent = S('zipWorking');
        setBusy(true);
        api('POST', '/import', fd, true).then(function (r) {
          applyServer(r);
          dirty = false;
          previewStale = false;
          tab = 'slots';
          render();
          flashBar(S('zipDone', { n: r.imported.length }) + (r.configImported ? ' ' + S('zipConfigImported') : '') + (r.skipped.length ? ' ' + S('zipSkipped', { files: r.skipped.join(', ') }) : ''));
        }).catch(function (err) { zipMsg.className = 'flash err'; zipMsg.textContent = err.message; })
          .then(function () { setBusy(false); });
      }
    })));
    add(p, zipMsg);
  }

  // ---- action bar -----------------------------------------------------------------------------
  var bar = null;
  function renderBar() {
    bar = h('div', { class: 'actionbar' });
    updateBar();
    return bar;
  }

  function updateBar() {
    if (!bar) return;
    bar.textContent = '';
    var left = h('div', { class: 'ab-left' },
      h('span', { class: 'badge ' + status, text: S('status.' + status) }),
      h('span', { class: 'small muted', text: S('liveCount', { n: liveCount, max: B.listingLimit }) }),
      dirty ? h('span', { class: 'small unsaved', text: S('unsaved') }) : (previewStale ? h('span', { class: 'small unsaved', text: S('previewStale') }) : null)
    );
    var right = h('div', { class: 'ab-right' },
      h('a', { class: 'btn', href: B.previewUrl, target: '_blank', rel: 'noopener' }, ic('eye'), S('openPreview')),
      status === 'published' ? h('a', { class: 'btn', href: B.liveUrl, target: '_blank', rel: 'noopener' }, ic('external'), S('openLive')) : null,
      h('button', { type: 'button', class: 'btn primary', disabled: busy, onclick: function () { save(); } }, ic('save'), S('saveBuild')),
      status === 'published'
        ? [h('button', { type: 'button', class: 'btn bronze', disabled: busy, onclick: publish }, ic('rocket'), S('republish')),
           h('button', { type: 'button', class: 'btn danger', disabled: busy, text: S('unpublish'), onclick: unpublish })]
        : h('button', { type: 'button', class: 'btn bronze', disabled: busy, onclick: publish }, ic('rocket'), S('publish'))
    );
    add(bar, [left, right]);
    if (warnings && warnings.length) {
      add(bar, h('div', { class: 'ab-warn' }, h('b', { text: S('warningsTitle') }), h('ul', null, warnings.map(function (w) { return h('li', { text: w }); }))));
    }
    if (barMessage) add(bar, h('div', { class: 'ab-msg', text: barMessage }));
  }

  var barMessage = '';
  var barTimer = null;
  function flashBar(m) {
    barMessage = m;
    updateBar();
    clearTimeout(barTimer);
    barTimer = setTimeout(function () { barMessage = ''; updateBar(); }, 6000);
  }
  function setBusy(b) { busy = b; updateBar(); }

  function applyServer(r) {
    if (r.config) state = r.config;
    if (r.images) imagesState = r.images;
    if (r.status) status = r.status;
    if (r.warnings) warnings = r.warnings;
    if (typeof r.liveCount === 'number') liveCount = r.liveCount;
  }

  function save() {
    setBusy(true);
    return api('POST', '/config', { config: state }).then(function (r) {
      applyServer(r);
      dirty = false;
      previewStale = false;
      render();
      flashBar(S('saved'));
      return r;
    }).catch(function (err) {
      flashBar(S('saveFailed', { msg: err.message }));
      throw err;
    }).then(function (r) { setBusy(false); return r; }, function (e) { setBusy(false); throw e; });
  }

  function publish() {
    if (!confirm(status === 'published' ? S('republishConfirm') : S('publishConfirm'))) return;
    var first = dirty || previewStale ? save() : Promise.resolve();
    first.then(function () {
      setBusy(true);
      return api('POST', '/publish').then(function (r) {
        applyServer(r);
        render();
        flashBar(S('published'));
        window.open(B.liveUrl, '_blank', 'noopener');
      });
    }).catch(function (err) { flashBar(err.message); })
      .then(function () { setBusy(false); });
  }

  function unpublish() {
    if (!confirm(S('unpublishConfirm'))) return;
    setBusy(true);
    api('POST', '/unpublish').then(function (r) {
      applyServer(r);
      render();
      flashBar(S('unpublished'));
    }).catch(function (err) { flashBar(err.message); })
      .then(function () { setBusy(false); });
  }

  window.addEventListener('beforeunload', function (e) {
    if (dirty) { e.preventDefault(); e.returnValue = ''; }
  });

  if (TABS.indexOf(tab) < 0) tab = 'general';
  render();
})();
