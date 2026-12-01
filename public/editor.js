/*
 * Inline listing editor.
 *
 * The page in the iframe is the REAL listing template (GET .../canvas), rendered with every section
 * present. This script (running in the portal page, same origin) owns the listing's config.json in
 * `cfg`, and edits the iframe document in place:
 *   - text elements become contenteditable and write straight into cfg (no re-render while typing)
 *   - lists (stats, neighborhood, rooms, facts, floor plans, pins) are re-rendered from cfg on
 *     structural changes (add / remove / upload / toggle)
 *   - photos the agent hasn't uploaded show placeholder images (never published)
 * Changes autosave (POST /config, which also rebuilds the minta/ preview).
 * Agent text only ever reaches the DOM through textContent / value / attributes.
 */
(function () {
  'use strict';
  var B = window.KID_EDITOR;
  function S(k, vars) {
    var s = B.strings['editor.' + k];
    if (s === undefined) return k;
    if (vars) s = s.replace(/\{(\w+)\}/g, function (m, v) { return vars[v] === undefined ? m : vars[v]; });
    return s;
  }

  var cfg = B.config;
  var imgs = B.images;
  var status = B.status;
  var liveCount = B.liveCount;
  var warnings = [];
  var curRoom = null;         // slot id of the room shown in the carousel
  var doc = null;             // the iframe's document
  var frame = document.getElementById('ed-frame');
  var stage = document.getElementById('ed-stage');
  var tools = document.getElementById('ed-tools');
  var toastEl = document.getElementById('ed-toast');

  // ---- helpers ------------------------------------------------------------------------------
  /** Element factory for either document (parent toolbar or iframe canvas). */
  function mk(d, tag, attrs) {
    var e = d.createElement(tag);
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
    for (var i = 3; i < arguments.length; i++) addTo(e, arguments[i]);
    return e;
  }
  function addTo(p, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { addTo(p, x); }); return; }
    p.appendChild(typeof c === 'string' ? p.ownerDocument.createTextNode(c) : c);
  }
  function h(tag, attrs) { return mk.apply(null, [document].concat([].slice.call(arguments))); }
  function c(tag, attrs) { return mk.apply(null, [doc].concat([].slice.call(arguments))); }
  function q(sel, root) { return (root || doc).querySelector(sel); }
  function ic(name) { return h('span', { class: 'ic-wrap', html: B.uiIcons[name] || '' }); }
  function slotById(id) { return cfg.slots.filter(function (s) { return s.id === id; })[0]; }
  function slotNo(id) { return parseInt(id.slice(4), 10); }
  // photos = every enabled photo slot; rooms = the ones ticked "in slideshow" (the carousel)
  function photos() { return cfg.slots.filter(function (s) { return s.enabled && s.type === 'photo'; }); }
  function rooms() { return photos().filter(function (s) { return s.slideshow; }); }
  function hasPhoto(s) { return !!(imgs[s.id + '_BEFORE'] || imgs[s.id + '_AFTER']); }
  function plans() { return cfg.slots.filter(function (s) { return s.enabled && s.type === 'floorplan'; }); }
  function freeSlot() {
    var off = cfg.slots.filter(function (s) { return !s.enabled; });
    var clean = off.filter(function (s) { return !imgs[s.id + '_BEFORE'] && !imgs[s.id + '_AFTER']; });
    return clean[0] || off[0] || null;
  }
  function blankSlot(s, type) {
    s.type = type; s.title = ''; s.level = ''; s.description = ''; s.facts = []; s.pins = [];
    s.slideshow = true; s.onPlan = true;
  }

  function toast(msg, kind) {
    toastEl.textContent = msg;
    toastEl.className = 'ed-toast show' + (kind ? ' ' + kind : '');
    clearTimeout(toast.t);
    toast.t = setTimeout(function () { toastEl.className = 'ed-toast'; }, kind === 'err' ? 8000 : 4000);
  }

  // ---- API ----------------------------------------------------------------------------------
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

  // ---- autosave -----------------------------------------------------------------------------
  // The client's cfg stays the source of truth while editing (the server's normalized copy is not
  // applied back, or half-typed empty rows would vanish under the agent's cursor).
  var saveState = 'saved';   // 'saved' | 'dirty' | 'saving' | 'error'
  var saveTimer = null;
  var inflight = null;
  var again = false;

  function changed() {
    saveState = 'dirty';
    updateSaveLabel();
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 900);
  }

  function flush() {
    clearTimeout(saveTimer);
    if (inflight) { again = true; return inflight; }
    if (saveState === 'saved') return Promise.resolve();
    saveState = 'saving';
    updateSaveLabel();
    inflight = api('POST', '/config', { config: cfg }).then(function (r) {
      warnings = r.warnings || [];
      if (r.status) status = r.status;
      if (r.images) imgs = r.images;
      saveState = 'saved';
    }).catch(function (err) {
      saveState = 'error';
      toast(S('saveFailed', { msg: err.message }), 'err');
    }).then(function () {
      inflight = null;
      updateSaveLabel();
      if (again) { again = false; saveState = 'dirty'; return flush(); }
    });
    return inflight;
  }

  window.addEventListener('beforeunload', function (e) {
    if (saveState !== 'saved') { flush(); e.preventDefault(); e.returnValue = ''; }
  });

  // ---- toolbar ------------------------------------------------------------------------------
  var saveLabel = h('span', { class: 'ed-save' });
  function updateSaveLabel() {
    saveLabel.className = 'ed-save ' + saveState;
    saveLabel.textContent = S('save.' + saveState);
  }

  var device = 'desktop';
  function renderTools() {
    tools.textContent = '';
    var seg = h('div', { class: 'ed-seg', role: 'group', 'aria-label': S('device') },
      ['desktop', 'mobile'].map(function (d) {
        return h('button', {
          type: 'button', class: device === d ? 'on' : '', 'aria-pressed': device === d ? 'true' : 'false', text: S('device.' + d),
          onclick: function () { device = d; stage.className = 'ed-stage ' + d; renderTools(); }
        });
      }));
    addTo(tools, [
      saveLabel,
      h('span', { class: 'badge ' + status, text: S('status.' + status) }),
      seg,
      h('button', { type: 'button', class: 'btn small', onclick: openImages }, ic('image'), S('images')),
      h('button', { type: 'button', class: 'btn small', onclick: openSettings }, ic('code'), S('settings')),
      h('button', { type: 'button', class: 'btn small', onclick: openPreview }, ic('eye'), S('openPreview')),
      status === 'published' ? h('a', { class: 'btn small', href: B.liveUrl, target: '_blank', rel: 'noopener' }, ic('external'), S('openLive')) : null,
      h('button', { type: 'button', class: 'btn small bronze', onclick: publish }, ic('rocket'), S(status === 'published' ? 'republish' : 'publish')),
    ]);
    updateSaveLabel();
  }

  function openPreview() {
    // open the tab synchronously (popup blockers), point it at the preview once the save landed
    var w = window.open('about:blank', '_blank');
    flush().then(function () { if (w) w.location = B.previewUrl; });
  }

  // ---- dialogs (parent page) ----------------------------------------------------------------
  function dialog(title, body, buttons) {
    var dlg = h('dialog', { class: 'ed-dialog' });
    var close = function () { dlg.close(); dlg.remove(); };
    addTo(dlg, [
      h('h2', { text: title }),
      body,
      h('div', { class: 'ed-dialog-actions' }, buttons.map(function (b) {
        return h('button', { type: 'button', class: 'btn ' + (b.cls || ''), text: b.text, onclick: function () { close(); if (b.fn) b.fn(); } });
      })),
    ]);
    dlg.addEventListener('cancel', function () { dlg.remove(); });
    document.body.appendChild(dlg);
    dlg.showModal();
    return { el: dlg, close: close };
  }

  function publish() {
    flush().then(function () {
      if (saveState === 'error') return;
      var re = status === 'published';
      var body = h('div', null,
        h('p', { text: re ? S('republishConfirm') : S('publishConfirm') }),
        warnings.length ? h('div', { class: 'flash warn' }, h('b', { text: S('warningsTitle') }),
          h('ul', null, warnings.map(function (w) { return h('li', { text: w }); }))) : null,
        h('p', { class: 'muted small', text: S('liveCount', { n: liveCount, max: B.listingLimit }) }));
      dialog(re ? S('republish') : S('publish'), body, [
        { text: S('cancel') },
        { text: warnings.length ? S('publishAnyway') : (re ? S('republish') : S('publish')), cls: 'bronze', fn: doPublish },
      ]);
    });
  }

  function doPublish() {
    toast(S('publishing'));
    api('POST', '/publish').then(function (r) {
      status = r.status;
      if (typeof r.liveCount === 'number') liveCount = r.liveCount;
      if (r.liveUrl) B.liveUrl = r.liveUrl;
      renderTools();
      toast(S('published'), 'ok');
    }).catch(function (err) { toast(err.message, 'err'); });
  }

  function unpublish() {
    dialog(S('unpublish'), h('p', { text: S('unpublishConfirm') }), [
      { text: S('cancel') },
      {
        text: S('unpublish'), cls: 'danger', fn: function () {
          api('POST', '/unpublish').then(function (r) {
            status = r.status;
            liveCount = r.liveCount;
            renderTools();
            toast(S('unpublished'), 'ok');
          }).catch(function (err) { toast(err.message, 'err'); });
        }
      },
    ]);
  }

  /** SEO, ZIP import, config.json download, unpublish: the rarely used things. */
  function openSettings() {
    var title = h('input', { type: 'text', maxlength: 120, value: cfg.seo.metaTitle, placeholder: S('metaTitlePh') });
    var desc = h('textarea', { rows: 3, maxlength: 300, placeholder: S('metaDescriptionPh') }, cfg.seo.metaDescription);
    title.addEventListener('input', function () { cfg.seo.metaTitle = title.value; changed(); });
    desc.addEventListener('input', function () { cfg.seo.metaDescription = desc.value; changed(); });

    var zipIn = h('input', { type: 'file', accept: '.zip,application/zip', hidden: true });
    var zipMsg = h('p', { class: 'small' });
    var d;
    zipIn.addEventListener('change', function () {
      var f = zipIn.files[0];
      if (!f) return;
      zipMsg.className = 'small'; zipMsg.textContent = S('zipWorking');
      flush().then(function () {
        var fd = new FormData();
        fd.append('file', f);
        return api('POST', '/import', fd, true);
      }).then(function (r) {
        cfg = r.config; imgs = r.images; warnings = r.warnings || [];
        saveState = 'saved';
        d.close();
        renderAll(true);
        toast(S('zipDone', { n: r.imported.length }) + (r.configImported ? ' ' + S('zipConfigImported') : '') +
          (r.skipped.length ? ' ' + S('zipSkipped', { files: r.skipped.join(', ') }) : ''), 'ok');
      }).catch(function (err) { zipMsg.className = 'flash err'; zipMsg.textContent = err.message; });
    });

    var body = h('div', { class: 'ed-settings' },
      h('h3', { text: S('seo') }),
      h('p', { class: 'muted small', text: S('seoHint') }),
      h('label', { class: 'fld' }, S('metaTitle'), title),
      h('label', { class: 'fld' }, S('metaDescription'), desc),
      h('h3', { text: S('zipExport') }),
      h('p', { class: 'muted small', text: S('zipExportHint') }),
      h('div', { class: 'row-actions' },
        h('a', { class: 'btn small primary', href: B.exportZipUrl, text: S('zipDownload'),
          onclick: function (e) { if (saveState !== 'saved') { e.preventDefault(); var a = e.currentTarget; flush().then(function () { location.href = a.href; }); } } }),
        h('a', { class: 'btn small', href: B.configJsonUrl, text: S('downloadJson') })),
      h('h3', { text: S('zipImport') }),
      h('p', { class: 'muted small', text: S('zipHint') }),
      h('div', { class: 'row-actions' },
        h('button', { type: 'button', class: 'btn small', text: S('zipUpload'), onclick: function () { zipIn.click(); } })),
      zipIn, zipMsg,
      status === 'published' ? [h('h3', { text: S('unpublish') }), h('p', { class: 'muted small', text: S('unpublishHint') }),
        h('button', { type: 'button', class: 'btn small danger', text: S('unpublish'), onclick: function () { d.close(); unpublish(); } })] : null
    );
    d = dialog(S('settings'), body, [{ text: S('done'), cls: 'primary' }]);
  }

  /**
   * Képek: every uploaded room photo with two ticks, "in slideshow" and "on floor plan".
   * Unticking only hides. No upload or delete here (photos are uploaded in the slideshow).
   */
  function openImages() {
    var list = h('div', { class: 'ed-imglist' });

    function tick(s, key, label) {
      var cb = h('input', { type: 'checkbox', checked: s[key] });
      cb.addEventListener('change', function () { s[key] = cb.checked; changed(); renderAll(); draw(); });
      return h('label', { class: 'ed-imgtick' }, cb, ' ' + label);
    }

    function draw() {
      list.textContent = '';
      var all = photos().filter(hasPhoto);
      if (!all.length) { list.appendChild(h('p', { class: 'muted', text: S('imagesEmpty') })); return; }
      all.forEach(function (s) {
        var name = h('b', { class: 'ed-imgname', text: s.title || S('untitledRoom') + ' ' + slotNo(s.id) });
        var pics = ['_BEFORE', '_AFTER'].filter(function (x) { return imgs[s.id + x]; }).map(function (x) {
          return h('img', { src: imgs[s.id + x].thumb, alt: '', title: S(x === '_BEFORE' ? 'imgBefore' : 'imgAfter') });
        });
        list.appendChild(h('div', { class: 'ed-imgrow' + (!s.slideshow && !s.onPlan ? ' unused' : '') },
          h('div', { class: 'ed-imgthumbs' }, pics),
          h('div', { class: 'ed-imgmeta' },
            name,
            h('div', { class: 'ed-imgticks' }, tick(s, 'slideshow', S('inSlideshow')), tick(s, 'onPlan', S('onPlan'))),
            !s.slideshow && !s.onPlan ? h('span', { class: 'small muted', text: S('notUsed') }) : null)));
      });
    }

    var body = h('div', { class: 'ed-settings' },
      h('p', { class: 'muted small', text: S('imagesHint') }),
      list);
    draw();
    dialog(S('images'), body, [{ text: S('done'), cls: 'primary' }]);
  }

  // ---- images -------------------------------------------------------------------------------
  var fileIn = h('input', { type: 'file', accept: 'image/jpeg,image/png,image/webp', hidden: true });
  document.body.appendChild(fileIn);
  var fileCb = null;
  fileIn.addEventListener('change', function () { var f = fileIn.files[0]; fileIn.value = ''; if (f && fileCb) fileCb(f); });
  function pickFile(cb) { fileCb = cb; fileIn.click(); }

  function imgUrl(name, ph, thumb) {
    var i = imgs[name];
    return i ? (thumb ? i.thumb : i.full) : B.placeholders[ph];
  }

  function upload(name, file, busyEl) {
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { toast(S('badImageType'), 'err'); return; }
    if (file.size > B.limits.maxUploadMb * 1048576) { toast(S('tooBig', { mb: B.limits.maxUploadMb }), 'err'); return; }
    if (busyEl) busyEl.classList.add('kid-busy');
    var fd = new FormData();
    fd.append('file', file);
    return api('POST', '/images/' + name, fd, true).then(function (r) {
      imgs = r.images;
      renderAll();
      changed(); // rebuild the preview HTML with the new photo
    }).catch(function (err) {
      if (busyEl) busyEl.classList.remove('kid-busy');
      toast(err.message, 'err');
    });
  }

  function removeImage(name) {
    return api('DELETE', '/images/' + name).then(function (r) { imgs = r.images; renderAll(); changed(); })
      .catch(function (err) { toast(err.message, 'err'); });
  }

  /** Make `el` (in the canvas) accept a dropped image file for `name`. */
  function dropTarget(el, name) {
    el.addEventListener('dragover', function (e) { e.preventDefault(); el.classList.add('kid-over'); });
    el.addEventListener('dragleave', function () { el.classList.remove('kid-over'); });
    el.addEventListener('drop', function (e) {
      e.preventDefault();
      el.classList.remove('kid-over');
      upload(name, e.dataTransfer.files[0], el);
    });
  }

  /** Overlay buttons on a photo: replace (+ remove when it's a real upload). */
  function photoTools(name, label, busyEl, extraClass) {
    var has = !!imgs[name];
    return c('div', { class: 'kid-phototools ' + (extraClass || '') },
      c('button', { type: 'button', class: 'kid-btn', onclick: function (e) { e.stopPropagation(); pickFile(function (f) { upload(name, f, busyEl); }); } },
        (has ? S('replaceImage') : S('uploadImage')) + (label ? ' · ' + label : '')),
      has ? c('button', { type: 'button', class: 'kid-btn kid-icon', title: S('removeImage'), 'aria-label': S('removeImage'), text: '×',
        onclick: function (e) { e.stopPropagation(); if (confirm(S('removeImageConfirm'))) removeImage(name); } }) : null
    );
  }

  // ---- editable text ------------------------------------------------------------------------
  var PLAINTEXT = (function () { var d = document.createElement('div'); try { d.contentEditable = 'plaintext-only'; } catch (e) { return false; } return d.contentEditable === 'plaintext-only'; })();

  function readText(el, multi) {
    var s = (el.innerText || '').replace(/ /g, ' ');
    if (!multi) s = s.replace(/\s*\n\s*/g, ' ');
    return s.replace(/\n$/, '');
  }

  function setText(el, v) {
    if (el === doc.activeElement) return;
    if (el.textContent !== (v || '')) el.textContent = v || '';
  }

  /**
   * opts: { get(), set(v), ph, max, multi }
   * Writes into cfg on every keystroke; never re-renders anything.
   */
  function editable(el, opts) {
    if (!el) return el;
    el.contentEditable = PLAINTEXT ? 'plaintext-only' : 'true';
    el.spellcheck = true;
    el.classList.add('kid-edit');
    el.setAttribute('data-ph', opts.ph || '');
    el.setAttribute('role', 'textbox');
    if (opts.multi) el.setAttribute('aria-multiline', 'true');
    el._kid = opts;
    setText(el, opts.get());
    if (el._kidBound) return el;
    el._kidBound = true;
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !el._kid.multi) { e.preventDefault(); el.blur(); }
      if (e.key === 'Escape') el.blur();
    });
    el.addEventListener('beforeinput', function (e) {
      var o = el._kid;
      if (o.max && /^insert/.test(e.inputType) && e.inputType !== 'insertFromPaste') {
        var sel = doc.getSelection();
        var selLen = sel && sel.rangeCount ? sel.toString().length : 0;
        if (readText(el, o.multi).length - selLen >= o.max) { e.preventDefault(); toast(S('maxChars', { n: o.max })); }
      }
    });
    el.addEventListener('paste', function (e) {
      e.preventDefault();
      var o = el._kid;
      var t = (e.clipboardData || window.clipboardData).getData('text/plain') || '';
      if (!o.multi) t = t.replace(/\s*\n\s*/g, ' ');
      var sel = doc.getSelection();
      var room = o.max ? o.max - (readText(el, o.multi).length - (sel ? sel.toString().length : 0)) : t.length;
      if (room <= 0) { toast(S('maxChars', { n: o.max })); return; }
      if (t.length > room) { t = t.slice(0, room); toast(S('maxChars', { n: o.max })); }
      doc.execCommand('insertText', false, t);
    });
    el.addEventListener('input', function () {
      var o = el._kid;
      var v = readText(el, o.multi);
      if (!v.trim()) { el.textContent = ''; v = ''; } // keeps :empty (the hint text) working
      o.set(v);
      changed();
      if (o.after) o.after(v);
    });
    el.addEventListener('blur', function () { setText(el, el._kid.get()); });
    return el;
  }

  function path(obj, key) {
    return { get: function () { return obj()[key]; }, set: function (v) { obj()[key] = v; } };
  }
  function opt(base, more) { return Object.assign(base, more); }

  // ---- the canvas ---------------------------------------------------------------------------
  frame.addEventListener('load', function () {
    doc = frame.contentDocument;
    var link = doc.createElement('link');
    link.rel = 'stylesheet';
    link.href = B.canvasCss;
    doc.head.appendChild(link);
    doc.documentElement.classList.add('kid-editing');
    setup();
    renderAll(true);
  });
  frame.src = B.canvasUrl;

  /** One-time wiring of the fixed parts of the template. */
  function setup() {
    // Links never navigate inside the editor; in-page anchors still scroll.
    doc.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a');
      if (!a) return;
      e.preventDefault();
      var href = a.getAttribute('href') || '';
      if (href.charAt(0) === '#' && !a.isContentEditable) {
        var t = doc.getElementById(href.slice(1));
        if (t) t.scrollIntoView({ behavior: 'smooth' });
      }
    }, true);
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape') closePop(); });
    doc.addEventListener('pointerdown', function (e) { if (pop && !pop.contains(e.target)) closePop(); });

    // <picture><source> would override the <img> src we set: the canvas uses plain <img>s.
    [].forEach.call(doc.querySelectorAll('.pic source, .ba source'), function (s) { s.remove(); });

    // street + town are fixed at creation
    var logo = q('nav .logo');
    if (logo) logo.title = S('streetFixed');

    var hero = q('.hero');
    editable(q('.hero .text .lab'), opt(path(function () { return cfg.hero; }, 'eyebrow'), { ph: S('ph.eyebrow'), max: 80 }));
    editable(q('.hero h1'), opt(path(function () { return cfg.hero; }, 'title'), { ph: S('ph.title'), max: 140 }));
    editable(q('.hero .sub .lead'), opt(path(function () { return cfg.hero; }, 'lead'), { ph: S('ph.lead'), max: 140 }));
    editable(q('.hero .sub > span'), opt(path(function () { return cfg.hero; }, 'subtitle'), { ph: S('ph.subtitle'), max: 300, multi: true }));
    editable(q('.hero .ctas .pill.bronze'), opt(path(function () { return cfg.hero; }, 'ctaText'), { ph: S('ph.cta'), max: 50 }));
    editable(q('.hero .float b'), opt(path(function () { return cfg.hero; }, 'disclaimerTitle'), { ph: S('ph.disclaimerTitle'), max: 60 }));
    editable(q('.hero .float span'), opt(path(function () { return cfg.hero; }, 'disclaimerText'), { ph: S('ph.disclaimerText'), max: 300, multi: true }));
    var heroPic = q('.hero .pic');
    if (heroPic) dropTarget(heroPic, 'hero');
    if (hero) hero.classList.remove('nohero');

    editable(q('.area .alead'), opt(path(function () { return cfg.neighborhood; }, 'headline'), { ph: S('ph.nbHeadline'), max: 160 }));
    editable(q('.inquiry h2'), opt(path(function () { return cfg.contact; }, 'formHeadline'), { ph: S('ph.formHeadline'), max: 120 }));
    editable(q('footer.legal > p'), opt(path(function () { return cfg.legal; }, 'disclaimer'), { ph: S('ph.legal'), max: 1000, multi: true }));

    // the current room's text fields (re-pointed at the selected slot on every render)
    var room = function () { return slotById(curRoom) || {}; };
    editable(q('#rname'), opt(path(room, 'title'), { ph: S('ph.roomTitle'), max: 80, after: refreshThumbLabels }));
    editable(q('#rlvl'), opt(path(room, 'level'), { ph: S('ph.roomLevel'), max: 120, after: refreshThumbLabels }));
    editable(q('#rtext'), opt(path(room, 'description'), { ph: S('ph.roomText'), max: 1200, multi: true }));
    // "+ Helyiség" sits next to the section's "Helyiségek" label, not in the thumbnail strip
    var roomsLab = q('.rooms .rwrap > .lab');
    if (roomsLab) roomsLab.appendChild(addTile(S('addRoom'), addRoom, 'kid-add-room'));
    var prev = q('#prev'), next = q('#next');
    if (prev) prev.onclick = function () { stepRoom(-1); };
    if (next) next.onclick = function () { stepRoom(1); };
    var ba = q('#ba');
    if (ba) {
      // drop on the left half = "now", right half = "plan"
      ba.addEventListener('dragover', function (e) { e.preventDefault(); ba.classList.add('kid-over'); });
      ba.addEventListener('dragleave', function () { ba.classList.remove('kid-over'); });
      ba.addEventListener('drop', function (e) {
        e.preventDefault();
        ba.classList.remove('kid-over');
        if (!curRoom) return;
        var r = ba.getBoundingClientRect();
        var side = e.clientX - r.left < r.width / 2 ? 'BEFORE' : 'AFTER';
        upload(curRoom + '_' + side, e.dataTransfer.files[0], ba);
      });
    }
    // the inquiry form is only a picture of itself in the editor
    var form = q('#inquiry-form');
    if (form) form.setAttribute('inert', '');

    // section switches
    sectionSwitch(q('.area'), function () { return cfg.neighborhood.enabled; }, function (v) { cfg.neighborhood.enabled = v; }, S('section.neighborhood'));
    sectionSwitch(q('.inquiry'), function () { return cfg.contact.enabled; }, function (v) { cfg.contact.enabled = v; }, S('section.contact'));
  }

  /** A floating "Section: on/off" chip at the top of a section; off = dimmed, not published. */
  function sectionSwitch(section, get, set, label) {
    if (!section) return;
    var input = c('input', { type: 'checkbox' });
    var chip = c('label', { class: 'kid-chip kid-switch' }, input, c('span', { class: 'kid-knob' }), c('span', { class: 'kid-chip-text' }));
    input.addEventListener('change', function () { set(input.checked); changed(); renderAll(); });
    section.classList.add('kid-section');
    section.insertBefore(chip, section.firstChild);
    section._kidSwitch = function () {
      var on = !!get();
      input.checked = on;
      chip.querySelector('.kid-chip-text').textContent = label + ': ' + (on ? S('on') : S('offHidden'));
      section.classList.toggle('kid-off', !on);
    };
  }

  // ---- rendering ----------------------------------------------------------------------------
  function renderAll(force) {
    if (!doc) return;
    closePop();
    if (force) [].forEach.call(doc.querySelectorAll('.kid-edit'), function (el) {
      if (el._kid) el.textContent = el._kid.get() || '';
    });
    renderHero();
    renderStats();
    renderNeighborhood();
    renderRooms();
    renderPlans();
    renderContact();
    renderNav();
    [].forEach.call(doc.querySelectorAll('.kid-section'), function (s) { if (s._kidSwitch) s._kidSwitch(); });
    renderTools();
  }

  function renderHero() {
    var pic = q('.hero .pic');
    if (!pic) return;
    var img = q('img', pic);
    img.src = imgUrl('hero', 'hero');
    pic.classList.toggle('kid-ph', !imgs.hero);
    pic.classList.remove('kid-busy');
    [].forEach.call(pic.querySelectorAll('.kid-phototools,.kid-phbadge'), function (x) { x.remove(); });
    if (!imgs.hero) pic.appendChild(c('span', { class: 'kid-phbadge', text: S('placeholderBadge') }));
    pic.appendChild(photoTools('hero', S('heroImage'), pic));
  }

  /** "+ add" tile used by every list. */
  function addTile(label, fn, cls) {
    return c('button', { type: 'button', class: 'kid-add ' + (cls || ''), onclick: function (e) { e.stopPropagation(); fn(); } }, c('b', { text: '+' }), ' ' + label);
  }
  function removeBtn(fn, label) {
    return c('button', { type: 'button', class: 'kid-x', title: label || S('remove'), 'aria-label': label || S('remove'), text: '×',
      onclick: function (e) { e.stopPropagation(); fn(); } });
  }

  function renderStats() {
    var box = q('.hero .stats');
    if (!box) return;
    box.textContent = '';
    var list = cfg.hero.stats;
    list.forEach(function (s, i) {
      var item = function () { return cfg.hero.stats[i]; };
      box.appendChild(c('div', { class: 'kid-item' },
        editable(c('b'), opt(path(item, 'value'), { ph: S('ph.statValue'), max: 20 })),
        editable(c('span'), opt(path(item, 'label'), { ph: S('ph.statLabel'), max: 40 })),
        removeBtn(function () { list.splice(i, 1); changed(); renderStats(); })));
    });
    if (list.length < B.limits.maxStats) {
      box.appendChild(addTile(S('addStat'), function () { list.push({ value: '', label: '' }); changed(); renderStats(); focusLast(box, 'b'); }, 'kid-add-stat'));
    }
  }

  function focusLast(box, sel) {
    var all = box.querySelectorAll(sel + '.kid-edit');
    if (all.length) all[all.length - 1].focus();
  }

  function renderNeighborhood() {
    var ul = q('.area .aicons');
    if (!ul) return;
    ul.textContent = '';
    var list = cfg.neighborhood.items;
    list.forEach(function (it, i) {
      var item = function () { return cfg.neighborhood.items[i]; };
      var iconBtn = c('button', { type: 'button', class: 'kid-iconbtn', title: S('pickIcon'), 'aria-label': S('pickIcon'), html: B.iconSvgs[it.icon] || '' });
      iconBtn.addEventListener('click', function (e) { e.stopPropagation(); iconPicker(iconBtn, it); });
      ul.appendChild(c('li', { class: 'kid-item' }, iconBtn,
        editable(c('b'), opt(path(item, 'value'), { ph: S('ph.nbValue'), max: 20 })),
        editable(c('span'), opt(path(item, 'label'), { ph: S('ph.nbLabel'), max: 60 })),
        removeBtn(function () { list.splice(i, 1); changed(); renderNeighborhood(); })));
    });
    if (list.length < B.limits.maxItems) {
      ul.appendChild(c('li', { class: 'kid-add-li' }, addTile(S('addNb'), function () {
        list.push({ icon: B.limits.icons[list.length % B.limits.icons.length], value: '', label: '' });
        changed(); renderNeighborhood(); focusLast(ul, 'b');
      })));
    }
  }

  function iconPicker(anchor, item) {
    var grid = c('div', { class: 'kid-icongrid' }, B.limits.icons.map(function (n) {
      return c('button', {
        type: 'button', class: n === item.icon ? 'on' : '', title: S('icon.' + n),
        onclick: function () { item.icon = n; changed(); closePop(); renderNeighborhood(); }
      }, c('span', { html: B.iconSvgs[n] }), c('small', { text: S('icon.' + n) }));
    }));
    openPop(anchor, [c('b', { text: S('pickIcon') }), grid]);
  }

  // ---- rooms (photo slots) ------------------------------------------------------------------
  function stepRoom(d) {
    var list = rooms();
    if (!list.length) return;
    var i = list.indexOf(slotById(curRoom));
    curRoom = list[(i + d + list.length) % list.length].id;
    renderRooms();
    // like the live page: bring the picked thumbnail into view in the strip
    var track = q('#track'), b = track && track.querySelector('[data-slot="' + curRoom + '"]');
    if (b) track.scrollTo({ left: b.offsetLeft - track.offsetLeft, behavior: 'smooth' });
  }

  function addRoom() {
    var s = freeSlot();
    if (!s) { toast(S('noFreeSlot'), 'err'); return; }
    var stale = ['_BEFORE', '_AFTER'].filter(function (x) { return imgs[s.id + x]; });
    blankSlot(s, 'photo');
    s.enabled = true;
    curRoom = s.id;
    changed();
    Promise.all(stale.map(function (x) { return api('DELETE', '/images/' + s.id + x).then(function (r) { imgs = r.images; }); }))
      .then(function () { renderRooms(); var n = q('#rname'); if (n) { n.scrollIntoView({ block: 'center' }); n.focus(); } });
  }

  /** Carousel button: takes the room out of the slideshow only; its photos stay (Képek + floor plan). */
  function removeFromSlideshow(s) {
    if (!hasPhoto(s)) { deleteEmptyRoom(s); return; } // an empty room has nothing worth keeping
    s.slideshow = false;
    curRoom = null;
    changed();
    renderAll();
    toast(S('removedFromSlideshow'), 'ok');
  }

  /** Frees a photo slot: clears it and every pin's link to it (and any stray image files). */
  function deleteEmptyRoom(s) {
    var names = ['_BEFORE', '_AFTER'].map(function (x) { return s.id + x; }).filter(function (n) { return imgs[n]; });
    s.enabled = false;
    blankSlot(s, 'photo');
    cfg.slots.forEach(function (p) { p.pins.forEach(function (pin) { if (pin.slotRef === s.id) pin.slotRef = ''; }); });
    curRoom = null;
    changed();
    return Promise.all(names.map(function (n) { return api('DELETE', '/images/' + n).then(function (r) { imgs = r.images; }); }))
      .then(function () { renderAll(); });
  }

  function refreshThumbLabels() {
    var track = q('#track');
    if (!track) return;
    rooms().forEach(function (s) {
      var b = track.querySelector('[data-slot="' + s.id + '"]');
      if (!b) return;
      b.querySelector('span').textContent = s.title || S('untitledRoom');
      b.querySelector('small').textContent = (s.level || '').split(' · ')[0];
    });
  }

  function renderRooms() {
    var section = q('.rooms');
    if (!section) return;
    var list = rooms();
    if (list.indexOf(slotById(curRoom)) < 0) curRoom = list.length ? list[0].id : null;
    section.classList.toggle('kid-empty', !list.length);
    section.classList.remove('onlyone');

    var track = q('#track');
    track.textContent = '';
    list.forEach(function (s) {
      var main = imgs[s.id + '_AFTER'] ? s.id + '_AFTER' : s.id + '_BEFORE';
      var b = c('button', { type: 'button', 'data-slot': s.id, 'aria-pressed': s.id === curRoom ? 'true' : 'false' },
        c('img', { src: imgUrl(main, imgs[s.id + '_AFTER'] ? 'after' : 'before', true), alt: '', width: 420, height: 315 }),
        c('span', { text: s.title || S('untitledRoom') }), c('small', { text: (s.level || '').split(' · ')[0] }));
      b.addEventListener('click', function (e) { e.stopPropagation(); curRoom = s.id; renderRooms(); });
      track.appendChild(b);
    });

    // empty state: one big button instead of the carousel
    var empty = q('.kid-rooms-empty', section);
    if (!list.length) {
      if (!empty) {
        empty = c('div', { class: 'kid-rooms-empty' }, c('p', { text: S('roomsEmpty') }), addTile(S('addRoom'), addRoom));
        q('.rwrap', section).appendChild(empty);
      }
      return;
    }
    if (empty) empty.remove();

    var s = slotById(curRoom);
    [q('#rname'), q('#rlvl'), q('#rtext')].forEach(function (el) { if (el && el._kid) el.textContent = el._kid.get() || ''; });

    // facts
    var facts = q('#rfacts');
    facts.textContent = '';
    s.facts.forEach(function (f, i) {
      var item = function () { return slotById(curRoom).facts[i]; };
      facts.appendChild(c('div', { class: 'kid-item' },
        editable(c('h4'), opt(path(item, 'label'), { ph: S('ph.factLabel'), max: 40 })),
        editable(c('p'), opt(path(item, 'value'), { ph: S('ph.factValue'), max: 120 })),
        removeBtn(function () { s.facts.splice(i, 1); changed(); renderRooms(); })));
    });
    if (s.facts.length < B.limits.maxFacts) {
      facts.appendChild(addTile(S('addFact'), function () { s.facts.push({ label: '', value: '' }); changed(); renderRooms(); focusLast(facts, 'h4'); }, 'kid-add-fact'));
    }

    // room actions under the text
    var acts = q('.kid-room-actions', section);
    if (!acts) { acts = c('div', { class: 'kid-room-actions' }); q('.rleft', section).insertBefore(acts, q('.thumbs', section)); }
    acts.textContent = '';
    acts.appendChild(c('button', { type: 'button', class: 'kid-btn kid-danger', text: S('deleteRoom'), onclick: function () { removeFromSlideshow(s); } }));

    // before / after
    var ba = q('#ba');
    var bef = q('.bef', ba), aft = q('.aft', ba);
    var hasB = !!imgs[s.id + '_BEFORE'], hasA = !!imgs[s.id + '_AFTER'];
    bef.src = imgUrl(s.id + '_BEFORE', 'before');
    aft.src = imgUrl(s.id + '_AFTER', 'after');
    ba.classList.remove('single', 'kid-busy');
    ba.classList.toggle('kid-ph-before', !hasB);
    ba.classList.toggle('kid-ph-after', !hasA);
    [].forEach.call(ba.querySelectorAll('.kid-phototools,.kid-phbadge'), function (x) { x.remove(); });
    ba.appendChild(photoTools(s.id + '_BEFORE', S('imgBefore'), ba, 'kid-left'));
    ba.appendChild(photoTools(s.id + '_AFTER', S('imgAfter'), ba, 'kid-right'));
    if (!hasB || !hasA) {
      ba.appendChild(c('span', { class: 'kid-phbadge kid-bottom', text: !hasB && !hasA ? S('placeholderBadge') : (!hasB ? S('placeholderBefore') : S('placeholderAfter')) }));
    }
  }

  // ---- floor plans --------------------------------------------------------------------------
  function addPlan() {
    var s = freeSlot();
    if (!s) { toast(S('noFreeSlot'), 'err'); return; }
    var stale = ['_BEFORE', '_AFTER'].filter(function (x) { return imgs[s.id + x]; });
    blankSlot(s, 'floorplan');
    s.enabled = true;
    changed();
    Promise.all(stale.map(function (x) { return api('DELETE', '/images/' + s.id + x).then(function (r) { imgs = r.images; }); }))
      .then(function () { renderPlans(); });
  }

  function deletePlan(s) {
    if (!confirm(S('deletePlanConfirm'))) return;
    var name = s.id + '_BEFORE';
    s.enabled = false;
    blankSlot(s, 'photo');
    changed();
    (imgs[name] ? api('DELETE', '/images/' + name).then(function (r) { imgs = r.images; }) : Promise.resolve())
      .then(function () { renderAll(); });
  }

  function renderPlans() {
    var wrap = q('.plan .pwrap');
    if (!wrap) return;
    var box = q('.kid-plans', wrap);
    if (!box) { box = c('div', { class: 'kid-plans' }); wrap.insertBefore(box, q('#tip', wrap)); }
    box.textContent = '';
    var list = plans();
    q('.plan').classList.toggle('kid-empty', !list.length);
    list.forEach(function (s) {
      var name = s.id + '_BEFORE';
      var has = !!imgs[name];
      var stageEl = c('div', { class: 'plan-box' + (has ? '' : ' kid-ph') },
        c('img', { src: imgUrl(name, 'plan'), alt: '', draggable: 'false' }));
      dropTarget(stageEl, name);
      if (has) {
        s.pins.forEach(function (pin, j) { stageEl.appendChild(pinEl(s, stageEl, pin, j)); });
        stageEl.addEventListener('click', function (e) {
          if (e.target.closest('.pin,.kid-phototools')) return;
          if (s.pins.length >= B.limits.maxPins) { toast(S('maxPins', { n: B.limits.maxPins }), 'err'); return; }
          var p = pct(stageEl, e);
          s.pins.push({ x: p.x, y: p.y, label: '', slotRef: '' });
          changed();
          renderPlans();
          var pins = box.querySelectorAll('[data-plan="' + s.id + '"] .pin');
          if (pins.length) pinPopover(s, pins[pins.length - 1], s.pins[s.pins.length - 1]);
        });
      } else {
        stageEl.appendChild(c('span', { class: 'kid-phbadge', text: S('placeholderPlan') }));
      }
      stageEl.appendChild(photoTools(name, S('imgFloorplan'), stageEl));
      var plan = function () { return slotById(s.id); };
      box.appendChild(c('div', { class: 'fp', 'data-plan': s.id },
        editable(c('h2'), opt(path(plan, 'title'), { ph: S('ph.planTitle'), max: 80 })),
        editable(c('p', { class: 'rlvl' }), opt(path(plan, 'level'), { ph: S('ph.planLevel'), max: 120 })),
        c('div', { class: 'plan-frame' }, stageEl),
        c('p', { class: 'small kid-hint', text: has ? S('pinsHint') : S('planUploadHint') }),
        editable(c('p', { class: 'small' }), opt(path(plan, 'description'), { ph: S('ph.planNote'), max: 1200, multi: true })),
        c('div', { class: 'kid-room-actions' }, c('button', { type: 'button', class: 'kid-btn kid-danger', text: S('deletePlan'), onclick: function () { deletePlan(s); } }))
      ));
    });
    box.appendChild(addTile(S('addPlan'), addPlan, 'kid-add-plan'));
  }

  function pct(stageEl, e) {
    var r = stageEl.getBoundingClientRect();
    return {
      x: Math.round(Math.min(100, Math.max(0, (e.clientX - r.left) / r.width * 100)) * 10) / 10,
      y: Math.round(Math.min(100, Math.max(0, (e.clientY - r.top) / r.height * 100)) * 10) / 10,
    };
  }

  /** Pin: drag to move, click to edit its label / linked room. */
  function pinEl(s, stageEl, pin, j) {
    var b = c('button', { type: 'button', class: 'pin', style: 'left:' + pin.x + '%;top:' + pin.y + '%', text: String(j + 1), title: pin.label || '' });
    var drag = null;
    b.addEventListener('pointerdown', function (e) { e.stopPropagation(); drag = { moved: false }; b.setPointerCapture(e.pointerId); });
    b.addEventListener('pointermove', function (e) {
      if (!drag) return;
      var p = pct(stageEl, e);
      if (Math.abs(p.x - pin.x) + Math.abs(p.y - pin.y) > 0.4) drag.moved = true;
      if (!drag.moved) return;
      pin.x = p.x; pin.y = p.y;
      b.style.left = p.x + '%'; b.style.top = p.y + '%';
    });
    b.addEventListener('pointerup', function () {
      var moved = drag && drag.moved;
      drag = null;
      if (moved) changed(); else pinPopover(s, b, pin);
    });
    b.addEventListener('click', function (e) { e.stopPropagation(); });
    return b;
  }

  function pinPopover(s, anchor, pin) {
    var label = c('input', { type: 'text', maxlength: 60, value: pin.label, placeholder: S('ph.pinLabel') });
    label.addEventListener('input', function () { pin.label = label.value; anchor.title = label.value; changed(); });
    label.addEventListener('keydown', function (e) { if (e.key === 'Enter') closePop(); });
    var sel = c('select', null, c('option', { value: '', text: S('pinNoPhoto') }), photos().filter(function (r) { return r.onPlan; }).map(function (r) {
      return c('option', { value: r.id, selected: pin.slotRef === r.id ? 'selected' : null, text: r.title || S('untitledRoom') + ' ' + slotNo(r.id) });
    }));
    sel.addEventListener('change', function () { pin.slotRef = sel.value; changed(); });
    // a plan-only photo (not in the slideshow) is "this pin's own": it can be replaced from here
    var ref = slotById(pin.slotRef);
    var own = ref && ref.enabled && ref.type === 'photo' && !ref.slideshow ? ref : null;
    label.addEventListener('input', function () { if (own) own.title = label.value; });
    var refImg = ref && ref.enabled && (imgs[ref.id + '_BEFORE'] || imgs[ref.id + '_AFTER']);
    openPop(anchor, [
      c('b', { text: S('pinTitle', { n: s.pins.indexOf(pin) + 1 }) }),
      c('label', { class: 'kid-fld' }, S('pinLabel'), label),
      refImg ? c('img', { class: 'kid-pin-thumb', src: refImg.thumb, alt: '' }) : null,
      c('button', { type: 'button', class: 'kid-btn', text: own ? S('pinReplace') : S('pinUpload'),
        onclick: function () { pickFile(function (f) { pinUpload(s, pin, own, f); }); } }),
      c('label', { class: 'kid-fld' }, S('pinRoom'), sel),
      c('div', { class: 'kid-pop-actions' },
        c('button', { type: 'button', class: 'kid-btn kid-danger', text: S('deletePin'), onclick: function () { s.pins.splice(s.pins.indexOf(pin), 1); changed(); closePop(); renderPlans(); } }),
        c('button', { type: 'button', class: 'kid-btn kid-primary', text: S('done'), onclick: closePop })),
    ]);
    label.focus();
  }

  /**
   * Upload a photo straight onto a pin. Behind the scenes it's a photo slot with
   * slideshow off (shows only on the floor plan); `own` = the pin's existing one to replace.
   */
  function pinUpload(plan, pin, own, file) {
    var slot = own;
    var stale = [];
    if (!slot) {
      slot = freeSlot();
      if (!slot) { toast(S('noFreeSlot'), 'err'); return; }
      stale = ['_BEFORE', '_AFTER'].filter(function (x) { return imgs[slot.id + x]; });
      blankSlot(slot, 'photo');
      slot.enabled = true;
      slot.slideshow = false;
      slot.title = pin.label || '';
    }
    closePop();
    toast(S('pinUploading'));
    Promise.all(stale.map(function (x) { return api('DELETE', '/images/' + slot.id + x).then(function (r) { imgs = r.images; }); }))
      .then(function () { return upload(slot.id + '_BEFORE', file); })
      .then(function () {
        if (!imgs[slot.id + '_BEFORE']) { // upload refused: undo the new slot
          if (!own) { slot.enabled = false; blankSlot(slot, 'photo'); changed(); }
          return;
        }
        pin.slotRef = slot.id;
        changed();
        renderPlans();
        toast(S('pinUploaded'), 'ok');
        var b = doc.querySelectorAll('[data-plan="' + plan.id + '"] .pin')[plan.pins.indexOf(pin)];
        if (b) pinPopover(plan, b, pin);
      });
  }

  // ---- contact ------------------------------------------------------------------------------
  function renderContact() {
    var sec = q('.inquiry');
    if (!sec) return;
    var mode = cfg.contact.mode;
    q('.iwrap', sec).classList.toggle('phone-only', mode === 'phone');
    var call = q('.callbox', sec), form = q('#inquiry-form', sec);
    if (call) call.hidden = mode !== 'phone';
    if (form) form.hidden = mode !== 'email';
    var intros = sec.querySelectorAll('.iwrap > div:first-child > p.sub');
    // template order: email intro, then phone intro
    if (intros[0]) intros[0].hidden = mode !== 'email';
    if (intros[1]) intros[1].hidden = mode !== 'phone';

    var bar = q('.kid-contact-bar', sec);
    if (!bar) { bar = c('div', { class: 'kid-contact-bar' }); q('.iwrap', sec).parentNode.insertBefore(bar, q('.iwrap', sec)); }
    bar.textContent = '';
    bar.appendChild(c('div', { class: 'kid-seg' }, ['phone', 'email'].map(function (m) {
      return c('button', { type: 'button', class: mode === m ? 'on' : '', text: S('mode.' + m),
        onclick: function () { cfg.contact.mode = m; changed(); renderContact(); renderNav(); } });
    })));
    bar.appendChild(c('span', { class: 'kid-note', text: S('modeHint.' + mode) }));
    if (mode === 'email') {
      var cb = c('input', { type: 'checkbox', checked: cfg.contact.showPhone });
      cb.addEventListener('change', function () { cfg.contact.showPhone = cb.checked; changed(); renderContact(); });
      bar.appendChild(c('label', { class: 'kid-check' }, cb, ' ' + S('showPhone')));
    }
    if (mode === 'phone' && !B.ownerHasPhone) bar.appendChild(c('span', { class: 'kid-warn', text: S('noPhoneWarn') }));

    // agent card comes from the profile
    var card = q('.agent-card', sec);
    if (card && !q('.kid-from-profile', card)) {
      card.appendChild(c('a', { class: 'kid-from-profile', href: B.profileUrl, text: S('agentFromProfile'),
        onclick: function (e) { e.preventDefault(); window.open(B.profileUrl, '_blank'); } }));
    }
    var phoneLine = card && card.querySelector('div > span:nth-of-type(2)');
    if (phoneLine) phoneLine.hidden = !(mode === 'phone' || cfg.contact.showPhone);
  }

  /** Top nav links follow what will actually be on the live page. */
  function renderNav() {
    var show = {
      '#kornyek': cfg.neighborhood.enabled,
      '#szobak': rooms().length > 0,
      '#alaprajz': plans().length > 0,
      '#kapcsolat': cfg.contact.enabled,
    };
    [].forEach.call(doc.querySelectorAll('nav .links a'), function (a) {
      var k = a.getAttribute('href');
      if (k in show) a.hidden = !show[k];
    });
  }

  // ---- popover inside the canvas ------------------------------------------------------------
  var pop = null;
  function openPop(anchor, content) {
    closePop();
    pop = c('div', { class: 'kid-pop', role: 'dialog' }, content);
    doc.body.appendChild(pop);
    var r = anchor.getBoundingClientRect();
    var w = pop.offsetWidth, vw = doc.documentElement.clientWidth;
    var left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), vw - w - 8);
    pop.style.left = (left + frame.contentWindow.scrollX) + 'px';
    pop.style.top = (r.bottom + 10 + frame.contentWindow.scrollY) + 'px';
  }
  function closePop() { if (pop) { pop.remove(); pop = null; } }

  renderTools();
})();
