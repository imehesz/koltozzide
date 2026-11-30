/* New listing: optional ZIP (pre-fills town + street from its config.json), searchable
   settlement combobox, live URL preview. */
(function () {
  var cfg = window.KID_NEW;
  var S = cfg.s;
  var fmt = function (s, vars) { return s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] === undefined ? m : vars[k]; }); };
  var $ = function (id) { return document.getElementById(id); };
  var input = $('settlement-input'), list = $('settlement-list'), slugField = $('settlement-slug');
  var street = $('street-input'), uTown = $('u-town'), uStreet = $('u-street');
  var form = $('new-listing'), createBtn = $('create-btn');
  var zipdrop = $('zipdrop'), zipInput = $('zip-input'), zipTitle = $('zip-title'), zipHint = $('zip-hint'), zipClear = $('zip-clear');
  var items = [], active = -1, timer = null, seq = 0;

  // ---- settlement combobox ------------------------------------------------------------------
  function render() {
    list.textContent = '';
    if (!items.length) {
      var li = document.createElement('li');
      li.className = 'none';
      li.textContent = S.none;
      list.appendChild(li);
    }
    items.forEach(function (s, i) {
      var li = document.createElement('li');
      li.setAttribute('role', 'option');
      li.className = i === active ? 'on' : '';
      li.textContent = s.name;
      var z = document.createElement('small');
      z.textContent = s.zip;
      li.appendChild(z);
      li.addEventListener('mousedown', function (e) { e.preventDefault(); choose(i); });
      list.appendChild(li);
    });
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }
  function close() { list.hidden = true; input.setAttribute('aria-expanded', 'false'); }
  function setSettlement(s) {
    input.value = s.name;
    slugField.value = s.slug;
    input.setCustomValidity('');
    preview();
  }
  function choose(i) {
    if (!items[i]) return;
    setSettlement(items[i]);
    close();
    street.focus();
  }
  function search() {
    var q = input.value.trim();
    if (!q) { items = []; close(); return; }
    var my = ++seq;
    fetch(cfg.api + '?q=' + encodeURIComponent(q), { credentials: 'same-origin' })
      .then(function (r) { return r.json(); })
      .then(function (rows) {
        if (my !== seq) return;
        items = rows;
        active = rows.length ? 0 : -1;
        render();
      });
  }
  input.addEventListener('input', function () {
    slugField.value = '';
    preview();
    clearTimeout(timer);
    timer = setTimeout(search, 120);
  });
  input.addEventListener('keydown', function (e) {
    if (list.hidden) return;
    if (e.key === 'ArrowDown') { active = Math.min(items.length - 1, active + 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { active = Math.max(0, active - 1); render(); e.preventDefault(); }
    else if (e.key === 'Enter') { if (active >= 0) { choose(active); e.preventDefault(); } }
    else if (e.key === 'Escape') close();
  });
  input.addEventListener('blur', function () { setTimeout(close, 100); });
  input.addEventListener('focus', function () { if (input.value && !slugField.value) search(); });

  function preview() {
    uTown.textContent = slugField.value || '…';
    uStreet.textContent = KidSlug.slugify(KidSlug.cleanStreetName(street.value), 70) || '…';
  }
  street.addEventListener('input', preview);
  preview();

  // ---- ZIP ------------------------------------------------------------------------------------
  function zipState(cls, title, hint) {
    zipdrop.className = 'zipdrop' + (cls ? ' ' + cls : '');
    zipTitle.textContent = title;
    zipHint.textContent = hint;
  }
  function resetZip() {
    zipInput.value = '';
    zipClear.hidden = true;
    zipState('', S.zipTitle, zipHint.getAttribute('data-default'));
    createBtn.textContent = S.submit;
  }
  zipHint.setAttribute('data-default', zipHint.textContent);

  function useZip(file) {
    if (!file) return;
    if (file.size > cfg.maxZipMb * 1048576) { zipState('err', file.name, fmt(S.zipTooBig, { mb: cfg.maxZipMb })); return; }
    // Put the file in the form's input (drag & drop gives us a File, not an input selection).
    if (zipInput.files[0] !== file) {
      try { var dt = new DataTransfer(); dt.items.add(file); zipInput.files = dt.files; } catch (e) { /* old browser: input already holds it */ }
    }
    zipClear.hidden = false;
    zipState('busy', file.name, S.zipReading);
    var fd = new FormData();
    fd.append('file', file);
    fetch(cfg.peek, { method: 'POST', body: fd, credentials: 'same-origin' })
      .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || r.status); return j; }); })
      .then(function (z) {
        var parts = [fmt(S.zipSummary, { n: z.imageCount })];
        if (!z.hasConfig) parts.push(S.zipNoConfig);
        if (z.settlement) setSettlement(z.settlement);
        if (z.street && !street.value.trim()) { street.value = z.street; preview(); }
        parts.push(z.settlement && z.street ? S.zipFilled : S.zipNoLocation);
        zipState('ok', (z.title ? z.title + ' · ' : '') + file.name, parts.join(' · '));
        createBtn.textContent = S.submitZip;
        if (!z.settlement) input.focus(); else if (!street.value.trim()) street.focus();
      })
      .catch(function (err) {
        zipInput.value = '';
        zipState('err', file.name, err.message);
        createBtn.textContent = S.submit;
      });
  }

  zipdrop.addEventListener('click', function (e) { if (!e.target.closest('#zip-clear')) zipInput.click(); });
  zipdrop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); zipInput.click(); } });
  zipInput.addEventListener('change', function () { useZip(zipInput.files[0]); });
  zipdrop.addEventListener('dragover', function (e) { e.preventDefault(); zipdrop.classList.add('over'); });
  zipdrop.addEventListener('dragleave', function () { zipdrop.classList.remove('over'); });
  zipdrop.addEventListener('drop', function (e) {
    e.preventDefault();
    zipdrop.classList.remove('over');
    useZip(e.dataTransfer.files[0]);
  });
  zipClear.addEventListener('click', function (e) { e.stopPropagation(); resetZip(); });

  // ---- submit ---------------------------------------------------------------------------------
  form.addEventListener('submit', function (e) {
    if (!slugField.value) {
      e.preventDefault();
      input.setCustomValidity(S.pick);
      input.reportValidity();
      input.addEventListener('input', function f() { input.setCustomValidity(''); input.removeEventListener('input', f); });
      return;
    }
    createBtn.disabled = true;
    createBtn.textContent = S.working;
  });
})();
