/* VDP Studio: the editor screen. Uses core.js for merging, layout and PDF building. */
{
  'use strict';
  const C = window.VDPCore, D = window.VDPDefaults, PT = C.PT;
  const $ = id => document.getElementById(id);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = o => JSON.parse(JSON.stringify(o));

  /* ---------- state ---------- */
  let job = D.defaultJob();
  let csv = { text: '', name: '', rows: [], columns: [] };
  const assets = { front: null, backFile: null };   // {type, bytes, pageIndex, name, pages, wMM, hMM}
  const raster = { front: null, back: null };      // canvases of the design at about 300 dpi
  const fontBytes = {};                              // key -> Uint8Array (bundled + uploaded)
  let customFonts = [];                              // [{key, label, family}]
  let fontbook = null;                               // measuring fonts (same metrics as the PDF)
  let items = [];
  const ui = { tab: 'card', side: 'front', rec: 0, sel: null, zoom: 1, sheet: 0, sheetSide: 'front', boxes: true, nums: true };
  let downloads = null;

  /* ---------- small utilities ---------- */
  function getPath(o, p) { return p.split('.').reduce((a, k) => (a == null ? a : a[k]), o); }
  function setPath(o, p, v) { const ks = p.split('.'); let t = o; for (let i = 0; i < ks.length - 1; i++) { if (t[ks[i]] == null) t[ks[i]] = {}; t = t[ks[i]]; } t[ks[ks.length - 1]] = v; }
  function readVal(el) {
    if (el.type === 'checkbox') return el.checked;
    if (el.type === 'number') { const n = parseFloat(el.value); return Number.isFinite(n) ? n : 0; }
    return el.value;
  }
  let toastT;
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 2600); }
  const b64ToBytes = b => { const s = atob(b); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u; };
  const bytesToB64 = u => { let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); };
  const fmt = n => (Math.round(n * 10) / 10).toString();

  /* ---------- storage (this browser only) ---------- */
  const idb = {
    db: null,
    open() {
      if (this.db) return Promise.resolve(this.db);
      return new Promise((res) => {
        try {
          const r = indexedDB.open('vdp-studio', 1);
          r.onupgradeneeded = () => r.result.createObjectStore('kv');
          r.onsuccess = () => { this.db = r.result; res(this.db); };
          r.onerror = () => res(null);
        } catch (e) { res(null); }
      });
    },
    async get(k) { const db = await this.open(); if (!db) return null; return new Promise(res => { try { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => res(q.result || null); q.onerror = () => res(null); } catch (e) { res(null); } }); },
    async set(k, v) { const db = await this.open(); if (!db) return; try { db.transaction('kv', 'readwrite').objectStore('kv').put(v, k); } catch (e) { /* storage full or blocked */ } }
  };
  let saveT;
  function saveSoon() {
    clearTimeout(saveT);
    saveT = setTimeout(() => {
      try { localStorage.setItem('vdp.job', JSON.stringify(job)); } catch (e) { /* no storage */ }
    }, 300);
  }
  function saveAssets() {
    idb.set('front', assets.front);
    idb.set('backFile', assets.backFile);
    idb.set('csv', { text: csv.text, name: csv.name });
    idb.set('fonts', customFonts.map(f => ({ key: f.key, label: f.label, bytes: fontBytes[f.key] })));
  }

  /* ---------- undo ---------- */
  let undoStack = [], redoStack = [], lastSnap = '';
  function commit() {
    const s = JSON.stringify(job);
    if (s === lastSnap) return;
    if (lastSnap) undoStack.push(lastSnap);
    if (undoStack.length > 150) undoStack.shift();
    redoStack = [];
    lastSnap = s;
    saveSoon();
    updUndo();
  }
  function resetUndo() { undoStack = []; redoStack = []; lastSnap = JSON.stringify(job); updUndo(); }
  function updUndo() { $('undo').disabled = !undoStack.length; $('redo').disabled = !redoStack.length; }
  function restore(s) { job = JSON.parse(s); lastSnap = s; afterJobLoad(false); saveSoon(); updUndo(); }
  function undo() { if (!undoStack.length) return; redoStack.push(lastSnap); restore(undoStack.pop()); }
  function redo() { if (!redoStack.length) return; undoStack.push(lastSnap); restore(redoStack.pop()); }

  /* ---------- fonts ---------- */
  async function fetchBytes(url) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(url + ' ' + r.status);
    return new Uint8Array(await r.arrayBuffer());
  }
  function fontInfo(key) {
    const d = C.FONT_DEFS.find(x => x.key === key);
    if (d) return d;
    const c = customFonts.find(x => x.key === key);
    if (c) return { key, label: c.label, css: '"' + c.family + '"', weight: 400, style: 'normal' };
    return C.FONT_DEFS.find(x => x.key === 'helv');
  }
  function cssFont(key, px) {
    const f = fontInfo(key);
    const fallback = fontBytes[key] || !f.file ? f.css : 'Arial, Helvetica, sans-serif';
    return (f.style === 'italic' ? 'italic ' : '') + f.weight + ' ' + px + 'px ' + fallback;
  }
  async function registerFace(family, bytes, weight) {
    try {
      const face = new FontFace(family, bytes.slice().buffer, { weight: String(weight || 400) });
      await face.load();
      document.fonts.add(face);
    } catch (e) { /* preview falls back to a system font */ }
  }
  async function rebuildFontbook() {
    const doc = await PDFLib.PDFDocument.create();
    doc.registerFontkit(window.fontkit);
    const defs = C.FONT_DEFS.map(d => (d.std ? { key: d.key, std: d.std } : (fontBytes[d.key] ? { key: d.key, bytes: fontBytes[d.key] } : null))).filter(Boolean);
    for (const c of customFonts) if (fontBytes[c.key]) defs.push({ key: c.key, bytes: fontBytes[c.key] });
    fontbook = await C.makeFontbook(PDFLib, doc, defs);
  }
  async function loadBundledFonts(onStep) {
    let i = 0;
    for (const d of C.FONT_DEFS.filter(x => x.file)) {
      try {
        fontBytes[d.key] = await fetchBytes(d.file);
        await registerFace('VDP Liberation Sans', fontBytes[d.key], d.weight);
      } catch (e) { console.warn('font not loaded', d.file, e); }
      onStep && onStep(++i);
    }
  }
  async function addCustomFont(name, bytes, key) {
    key = key || ('custom-' + Date.now().toString(36));
    const family = 'VDP Custom ' + key;
    fontBytes[key] = bytes;
    await registerFace(family, bytes, 400);
    customFonts.push({ key, label: name.replace(/\.(ttf|otf)$/i, ''), family });
    return key;
  }

  /* ---------- templates ---------- */
  const pdfDocs = new WeakMap();
  async function pdfjsDoc(bytes) {
    if (pdfDocs.has(bytes)) return pdfDocs.get(bytes);
    const p = pdfjsLib.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
    pdfDocs.set(bytes, p);
    return p;
  }
  function sniff(bytes) {
    if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46) return 'pdf';
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return 'png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return 'jpg';
    return 'other';
  }
  async function toPng(bytes) {
    const bmp = await createImageBitmap(new Blob([bytes]));
    const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
    c.getContext('2d').drawImage(bmp, 0, 0);
    const blob = await new Promise(r => c.toBlob(r, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  }
  async function makeAsset(name, bytes) {
    let kind = sniff(bytes);
    if (kind === 'other') { bytes = await toPng(bytes); kind = 'png'; }
    if (kind === 'pdf') {
      const doc = await pdfjsDoc(bytes);
      const page = await doc.getPage(1);
      const vp = page.getViewport({ scale: 1 });
      return { type: 'pdf', bytes, pageIndex: 0, name, pages: doc.numPages, wMM: vp.width / PT, hMM: vp.height / PT };
    }
    const bmp = await createImageBitmap(new Blob([bytes]));
    return { type: 'image', bytes, pageIndex: 0, name, pages: 1, pxW: bmp.width, pxH: bmp.height };
  }
  function backSrc() {
    if (!job.duplex) return null;
    if (job.backSource === 'page2') return assets.front && assets.front.type === 'pdf' && assets.front.pages > 1 ? { type: 'pdf', bytes: assets.front.bytes, pageIndex: 1 } : null;
    if (job.backSource === 'file') return assets.backFile ? { type: assets.backFile.type === 'pdf' ? 'pdf' : 'image', bytes: assets.backFile.bytes, pageIndex: 0 } : null;
    return null;
  }
  function frontSrc() { return assets.front ? { type: assets.front.type === 'pdf' ? 'pdf' : 'image', bytes: assets.front.bytes, pageIndex: 0 } : null; }
  async function rasterize(src) {
    if (!src) return null;
    const outW = Math.min(2400, Math.max(600, Math.round((C.num(job.card.w, 88.9) + 2 * C.num(job.card.bleed, 0)) * 13)));
    const c = document.createElement('canvas');
    if (src.type === 'pdf') {
      const doc = await pdfjsDoc(src.bytes);
      const page = await doc.getPage((src.pageIndex || 0) + 1);
      const vp1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: outW / vp1.width });
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
    } else {
      const bmp = await createImageBitmap(new Blob([src.bytes]));
      c.width = outW; c.height = Math.round(outW * bmp.height / bmp.width);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
    }
    return c;
  }
  let rasterJob = 0;
  async function refreshRasters() {
    const my = ++rasterJob;
    try {
      const f = await rasterize(frontSrc());
      const b = await rasterize(backSrc());
      if (my !== rasterJob) return;
      raster.front = f; raster.back = b;
    } catch (e) { console.error(e); toast('Could not read the design file: ' + e.message); }
    render();
  }
  function matchPreset(list, w, h) {
    const p = list.find(x => x.w && Math.abs(x.w - w) < 0.6 && Math.abs(x.h - h) < 0.6);
    return p ? p.id : 'custom';
  }
  async function setFrontFile(name, bytes) {
    const a = await makeAsset(name, bytes);
    assets.front = a;
    const bleed = C.num(job.card.bleed, 0);
    if (a.type === 'pdf') {
      job.card.w = Math.round((a.wMM - 2 * bleed) * 100) / 100;
      job.card.h = Math.round((a.hMM - 2 * bleed) * 100) / 100;
      if (a.pages > 1) { job.duplex = true; job.backSource = 'page2'; }
      else if (job.backSource === 'page2') job.duplex = false;
    } else {
      // keep the width, take the height from the picture's shape
      job.card.h = Math.round(C.num(job.card.w, 88.9) * a.pxH / a.pxW * 100) / 100;
      if (job.backSource === 'page2') job.duplex = false;
    }
    job.card.preset = matchPreset(C.CARD_PRESETS, job.card.w, job.card.h);
    commit(); saveAssets();
    syncInputs(); await refreshRasters();
    toast('Design loaded: ' + fmt(job.card.w) + ' × ' + fmt(job.card.h) + ' mm' + (a.pages > 1 ? ', page 2 used as the back' : ''));
  }
  async function setBackFile(name, bytes) {
    assets.backFile = await makeAsset(name, bytes);
    job.duplex = true; job.backSource = 'file';
    commit(); saveAssets(); syncInputs(); await refreshRasters();
    toast('Back design loaded');
  }

  /* ---------- data ---------- */
  function parseCsv(text, name) {
    const res = Papa.parse(text.replace(/^\uFEFF/, ''), { header: true, skipEmptyLines: 'greedy', transformHeader: h => h.trim() });
    const columns = (res.meta.fields || []).filter(Boolean);
    csv = { text, name: name || 'data.csv', rows: res.data, columns };
    if (res.errors && res.errors.length) toast('Data loaded with ' + res.errors.length + ' row warning(s)');
  }
  function setCsv(text, name) {
    parseCsv(text, name);
    job.data.from = 1; job.data.to = 0;
    ui.rec = 0;
    commit(); saveAssets(); refreshItems(); syncInputs(); renderData(); renderFields(); render();
  }
  function refreshItems() {
    job.data.rows = csv.rows;
    items = C.jobItems(job);
    delete job.data.rows;
    if (ui.rec >= items.length) ui.rec = Math.max(0, items.length - 1);
  }
  function renderData() {
    const has = csv.rows.length > 0;
    $('dataInfo').textContent = has ? csv.name + ' · ' + csv.rows.length + ' records · ' + csv.columns.length + ' columns' + (csv.name === 'sample-staff.csv' ? ' · sample data, made-up names' : '') : 'No data loaded. Cards use numbering only.';
    $('cols').innerHTML = csv.columns.map(c => '<button class="chip" data-col="' + esc(c) + '" title="Add {' + esc(c) + '} to the selected text field">{' + esc(c) + '}</button>').join('');
    const head = '<tr><th>#</th>' + csv.columns.map(c => '<th>' + esc(c) + '</th>').join('') + '</tr>';
    const body = csv.rows.slice(0, 50).map((r, i) => '<tr><td>' + (i + 1) + '</td>' + csv.columns.map(c => '<td>' + esc(r[c]) + '</td>').join('') + '</tr>').join('');
    $('tbl').innerHTML = has ? '<table><thead>' + head + '</thead><tbody>' + body + '</tbody></table>' : '';
    $('tbl').hidden = !has;
    $('countBox').hidden = has;
    $('sumData').textContent = has ? csv.rows.length + ' records' : (job.data.count || 0) + ' cards';
    const n = job.numbering;
    $('numPreview').textContent = 'Preview: ' + [0, 1, 2].map(i => C.serialValue(n, i)).join(', ') + ' … ' + C.serialValue(n, Math.max(0, items.length - 1));
  }

  /* ---------- binding of the static inputs ---------- */
  function syncInputs() {
    document.querySelectorAll('[data-bind]').forEach(el => {
      if (el === document.activeElement && el.type !== 'checkbox' && el.tagName !== 'SELECT') return;
      const v = getPath(job, el.dataset.bind);
      if (el.type === 'checkbox') el.checked = !!v;
      else el.value = v == null ? '' : v;
    });
    $('jobName').value = job.name || '';
    $('cardPreset').value = job.card.preset || 'custom';
    $('sheetPreset').value = job.sheet.preset || 'custom';
    $('backBox').hidden = !job.duplex;
    $('duplexBox').hidden = !job.duplex;
    $('backFileBtn').hidden = job.backSource !== 'file';
    const bi = $('backInfo');
    if (job.backSource === 'page2') bi.textContent = assets.front && assets.front.pages > 1 ? 'Using page 2 of ' + assets.front.name : 'The design PDF has only one page. Load a back file or pick a plain back.';
    else if (job.backSource === 'file') bi.textContent = assets.backFile ? assets.backFile.name : 'No back file loaded yet.';
    else bi.textContent = 'The back prints white, with any back-side fields you add.';
    $('sideB').disabled = !job.duplex;
    if (!job.duplex) { ui.side = 'front'; ui.sheetSide = 'front'; }
  }
  function onBound(path) {
    if (path === 'card.w' || path === 'card.h') job.card.preset = matchPreset(C.CARD_PRESETS, job.card.w, job.card.h);
    if (path === 'sheet.w' || path === 'sheet.h') job.sheet.preset = matchPreset(C.SHEET_PRESETS, job.sheet.w, job.sheet.h);
    if (path.startsWith('data.') || path.startsWith('numbering.')) { refreshItems(); renderData(); }
    if (path === 'duplex' || path === 'backSource' || path === 'card.bleed') { syncInputs(); refreshRasters(); }
    if (path === 'duplex' || path === 'backSource') renderFields();
    render();
  }

  /* ---------- fields panel ---------- */
  const TYPE_LABEL = { text: 'Text', qr: 'QR code', barcode: 'Barcode', serial: 'Number' };
  function selField() { return job.fields.find(f => f.id === ui.sel) || null; }
  function renderFields() {
    $('sumFields').textContent = job.fields.length + ' fields';
    $('flist').innerHTML = job.fields.map(f =>
      '<li data-fid="' + esc(f.id) + '" class="' + (f.id === ui.sel ? 'sel' : '') + '"><span>' + esc(f.name || TYPE_LABEL[f.type]) + '</span>' +
      (job.duplex ? '<span class="s">' + (f.side === 'back' ? 'back' : 'front') + '</span>' : '') +
      '<span class="t">' + TYPE_LABEL[f.type] + '</span></li>').join('') || '<p class="note">No fields yet. Add one above.</p>';
    renderProps();
  }
  const fontOptions = sel => C.FONT_DEFS.map(d => '<option value="' + d.key + '"' + (d.key === sel ? ' selected' : '') + '>' + esc(d.label) + '</option>').join('') +
    customFonts.map(c => '<option value="' + esc(c.key) + '"' + (c.key === sel ? ' selected' : '') + '>' + esc(c.label) + ' (embedded)</option>').join('');
  const opt = (v, label, cur) => '<option value="' + v + '"' + (String(cur) === String(v) ? ' selected' : '') + '>' + label + '</option>';
  const inp = (key, label, val, type, extra) => '<label class="f"><span>' + label + '</span><input type="' + (type || 'text') + '" data-fbind="' + key + '" value="' + esc(val) + '"' + (extra || '') + '></label>';
  const colSelect = target => csv.columns.length ? '<select data-insert="' + target + '" aria-label="Insert a column"><option value="">Insert a column…</option>' + csv.columns.map(c => '<option>' + esc(c) + '</option>').join('') + '<option value="SERIAL">SERIAL (numbering)</option><option value="#">#  (card number)</option></select>' : '';
  function tokenWarn(f) {
    const tpls = f.type === 'qr' ? (f.qrMode === 'vcard' ? Object.values(f.vcard || {}) : [f.value]) : [f.value];
    const bad = [...new Set(tpls.flatMap(t => C.unknownTokens(t, csv.columns)))];
    return bad.length ? '<p class="warn">' + bad.map(b => '{' + esc(b) + '}').join(', ') + ' matches no column in the data, so it prints empty.</p>' : '';
  }
  function renderProps() {
    const f = selField();
    const box = $('props');
    if (!f) { box.innerHTML = '<p class="note">Select a field in the list or on the card to change it. Drag it on the card to move it; drag the orange corner to resize. Arrow keys nudge by 0.1 mm (Shift: 1 mm).</p>'; return; }
    let h = '<div class="row">' + inp('name', 'Field name', f.name || '') +
      '<label class="f"><span>Side</span><select data-fbind="side">' + opt('front', 'Front', f.side) + opt('back', 'Back', f.side) + '</select></label></div>' +
      '<div class="row4">' + inp('x', 'X mm', f.x, 'number', ' step="0.1"') + inp('y', 'Y mm', f.y, 'number', ' step="0.1"') + inp('w', 'W mm', f.w, 'number', ' step="0.1" min="1"') + inp('h', 'H mm', f.h, 'number', ' step="0.1" min="1"') + '</div>';
    if (f.type === 'text' || f.type === 'serial') {
      h += '<label class="f"><span>Content (use {Column} for data)</span><textarea data-fbind="value" rows="2" spellcheck="false">' + esc(f.value) + '</textarea></label>' + colSelect('value') +
        '<div class="row"><label class="f"><span>Font</span><select data-fbind="font">' + fontOptions(f.font) + '</select></label>' +
        '<div class="row">' + inp('size', 'Size pt', f.size, 'number', ' step="0.5" min="2"') + '<label class="f"><span>Colour</span><input type="color" data-fbind="color" value="' + esc(f.color || '#000000') + '"></label></div></div>' +
        '<div class="row"><label class="f"><span>Align</span><select data-fbind="align">' + opt('left', 'Left', f.align) + opt('center', 'Centre', f.align) + opt('right', 'Right', f.align) + '</select></label>' +
        '<label class="f"><span>Vertical</span><select data-fbind="valign">' + opt('top', 'Top', f.valign) + opt('middle', 'Middle', f.valign) + opt('bottom', 'Bottom', f.valign) + '</select></label></div>' +
        '<div class="row"><label class="chk"><input type="checkbox" data-fbind="shrink"' + (f.shrink ? ' checked' : '') + '> Shrink long text to fit</label>' + inp('minSize', 'Smallest size pt', f.minSize, 'number', ' step="0.5" min="1"') + '</div>' +
        '<div class="row"><label class="chk"><input type="checkbox" data-fbind="upper"' + (f.upper ? ' checked' : '') + '> CAPITALS</label>' + inp('lineHeight', 'Line spacing', f.lineHeight, 'number', ' step="0.05" min="0.8"') + '</div>';
      if (f.type === 'serial') h += '<p class="note">{SERIAL} follows the numbering settings in step 2.</p>';
    } else if (f.type === 'qr') {
      h += '<label class="f"><span>QR holds</span><select data-fbind="qrMode">' + opt('vcard', 'Contact card (vCard)', f.qrMode) + opt('text', 'Text or web link', f.qrMode) + '</select></label>';
      if (f.qrMode === 'vcard') {
        const v = f.vcard || {};
        h += '<p class="note">Each line can mix fixed text and {Column} tokens.</p><div class="row">' +
          [['name', 'Name'], ['org', 'Company'], ['title', 'Job title'], ['phone', 'Mobile'], ['phone2', 'Work phone'], ['email', 'Email'], ['url', 'Website'], ['address', 'Address']]
            .map(([k, l]) => inp('vcard.' + k, l, v[k] || '')).join('') + '</div>';
      } else {
        h += '<label class="f"><span>Text or link</span><textarea data-fbind="value" rows="2" spellcheck="false">' + esc(f.value) + '</textarea></label>' + colSelect('value');
      }
      h += '<div class="row3"><label class="f"><span>Error correction</span><select data-fbind="ecc">' + opt('L', 'L (7%)', f.ecc) + opt('M', 'M (15%)', f.ecc) + opt('Q', 'Q (25%)', f.ecc) + opt('H', 'H (30%)', f.ecc) + '</select></label>' +
        inp('quiet', 'Border modules', f.quiet, 'number', ' step="1" min="0" max="8"') + '<label class="f"><span>Colour</span><input type="color" data-fbind="color" value="' + esc(f.color || '#000000') + '"></label></div>';
    } else if (f.type === 'barcode') {
      h += '<label class="f"><span>Barcode value (Code 128)</span><input type="text" data-fbind="value" value="' + esc(f.value) + '" spellcheck="false"></label>' + colSelect('value') +
        '<div class="row"><label class="chk"><input type="checkbox" data-fbind="showText"' + (f.showText !== false ? ' checked' : '') + '> Text under bars</label>' + inp('textSize', 'Text size pt', f.textSize, 'number', ' step="0.5" min="3"') + '</div>' +
        '<div class="row"><label class="chk"><input type="checkbox" data-fbind="quiet"' + (f.quiet !== false ? ' checked' : '') + '> Quiet zone at the ends</label><label class="f"><span>Colour</span><input type="color" data-fbind="color" value="' + esc(f.color || '#000000') + '"></label></div>';
    }
    h += '<div class="row"><label class="chk"><input type="checkbox" data-bgtoggle' + (f.bg ? ' checked' : '') + '> Box behind (hides design text)</label>' +
      (f.bg ? '<label class="f"><span>Box colour</span><input type="color" data-fbind="bg" value="' + esc(f.bg) + '"></label>' : '<span></span>') + '</div>';
    h += tokenWarn(f);
    h += '<div class="btns"><button class="btn" id="dupField">Duplicate</button><button class="btn bad" id="delField">Delete field</button></div>';
    box.innerHTML = h;
  }
  function addField(type) {
    const f = D.newField(type, { side: ui.side });
    const firstCol = csv.columns[0];
    if (type === 'text') { f.value = firstCol ? '{' + firstCol + '}' : 'Text'; f.name = firstCol || 'Text'; }
    if (type === 'barcode') { const idc = csv.columns.find(c => /id|code|no|number/i.test(c)) || firstCol; f.value = idc ? '{' + idc + '}' : '{SERIAL}'; }
    if (type === 'qr' && !csv.columns.length) { f.qrMode = 'text'; f.value = '{SERIAL}'; }
    const cw = C.num(job.card.w, 88.9), ch = C.num(job.card.h, 50.8);
    f.x = Math.max(0, Math.round((cw - f.w) / 2 * 10) / 10); f.y = Math.max(0, Math.round((ch - f.h) / 2 * 10) / 10);
    job.fields.push(f); ui.sel = f.id;
    if (ui.tab !== 'card') setTab('card');
    commit(); renderFields(); render();
  }

  /* ---------- drawing a card on a canvas ---------- */
  function drawCard(ctx, side, item, s, ox, oy, opts) {
    // s = px per mm; ox, oy = trim top-left in px
    const cw = C.num(job.card.w, 88.9), ch = C.num(job.card.h, 50.8), b = Math.max(0, C.num(job.card.bleed, 0));
    const r = raster[side];
    if (r) ctx.drawImage(r, ox - b * s, oy - b * s, (cw + 2 * b) * s, (ch + 2 * b) * s);
    else { ctx.fillStyle = '#ffffff'; ctx.fillRect(ox - b * s, oy - b * s, (cw + 2 * b) * s, (ch + 2 * b) * s); }
    if (!item || !fontbook) return { errors: [] };
    const res = C.cardOps(job.fields, side, item, fontbook, qrcode);
    const k = s / PT;
    for (const o of res.ops) {
      if (o.op === 'rect') {
        ctx.fillStyle = o.color;
        if (o.qr || o.bar) ctx.fillRect(ox + o.x * k, oy + o.y * k, o.w * k + (o.qr ? 0.35 : 0), o.h * k + (o.qr ? 0.35 : 0));
        else ctx.fillRect(ox + o.x * k, oy + o.y * k, o.w * k, o.h * k);
      } else if (o.op === 'text') {
        ctx.fillStyle = o.color;
        ctx.font = cssFont(o.font, o.size * k);
        ctx.fillText(o.text, ox + o.x * k, oy + o.y * k);
      } else if (o.op === 'error') {
        ctx.fillStyle = '#fee2e2'; ctx.fillRect(ox + o.x * k, oy + o.y * k, o.w * k, o.h * k);
        ctx.fillStyle = '#b91c1c'; ctx.font = '600 ' + Math.max(8, 9 * k) + 'px Inter, sans-serif'; ctx.fillText(o.msg, ox + o.x * k + 3, oy + o.y * k + 12);
      }
    }
    return res;
  }

  /* ---------- card view ---------- */
  const cv = $('cv'), ov = $('ov'), stage = $('stage');
  let cardScale = 4;
  function stageSize() { return { w: Math.max(200, stage.clientWidth - 48), h: Math.max(160, stage.clientHeight - 48) }; }
  function renderCard() {
    const cw = C.num(job.card.w, 88.9), ch = C.num(job.card.h, 50.8), b = Math.max(0, C.num(job.card.bleed, 0));
    const st = stageSize();
    const fit = Math.min(st.w / (cw + 2 * b), st.h / (ch + 2 * b), 14);
    const s = cardScale = fit * ui.zoom;
    const W = (cw + 2 * b) * s, H = (ch + 2 * b) * s, dpr = window.devicePixelRatio || 1;
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fontKerning = 'none';
    const item = items[ui.rec];
    const res = drawCard(ctx, ui.side, item, s, b * s, b * s);
    if (b > 0) { ctx.setLineDash([5, 4]); ctx.strokeStyle = '#ff7a1a'; ctx.lineWidth = 1; ctx.strokeRect(b * s, b * s, cw * s, ch * s); ctx.setLineDash([]); }
    const errIds = new Set((res.errors || []).map(e => e.field));
    ov.innerHTML = job.fields.filter(f => (f.side || 'front') === ui.side).map(f =>
      '<div class="fbox' + (f.id === ui.sel ? ' sel' : '') + (errIds.has(f.id) ? ' err' : '') + '" data-fid="' + esc(f.id) + '" style="left:' + ((C.num(f.x, 0) + b) * s) + 'px;top:' + ((C.num(f.y, 0) + b) * s) + 'px;width:' + (C.num(f.w, 1) * s) + 'px;height:' + (C.num(f.h, 1) * s) + 'px"><em>' + esc(f.name || TYPE_LABEL[f.type]) + '</em><div class="h"></div></div>').join('');
    ov.style.display = '';
    $('wrap').classList.toggle('hideboxes', !ui.boxes);
    const n = items.length;
    $('recNum').value = n ? ui.rec + 1 : 0; $('recNum').max = n;
    $('recOf').textContent = 'of ' + n;
    let st2 = n ? 'Card ' + (ui.rec + 1) + ' of ' + n + (csv.rows.length ? ' · record ' + item.rowNumber : '') + ' · ' + item.serial : 'No cards';
    if (res.errors && res.errors.length) st2 += ' · ' + res.errors.map(e => e.msg).join('; ');
    setStatus(st2 + ' · ' + fmt(cw) + ' × ' + fmt(ch) + ' mm' + (b ? ', bleed ' + fmt(b) : ''));
  }
  function setStatus(t) { $('status').textContent = t; }

  /* ---------- sheet view ---------- */
  function layoutNow() { return C.computeLayout(job.sheet, job.card); }
  function renderSheet() {
    const lay = layoutNow();
    const n = items.length;
    const S = C.sheetCount(n, lay.perSheet);
    if (ui.sheet >= S) ui.sheet = Math.max(0, S - 1);
    const st = stageSize();
    const s = Math.min(st.w / lay.W, st.h / lay.H) * ui.zoom;
    const W = lay.W * s, H = lay.H * s, dpr = window.devicePixelRatio || 1;
    cv.style.width = W + 'px'; cv.style.height = H + 'px';
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fontKerning = 'none';
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    ov.innerHTML = ''; ov.style.display = 'none';
    const order = job.sheet.order === 'normal' ? 'normal' : 'cutstack';
    const back = ui.sheetSide === 'back' && job.duplex;
    const dx = back ? C.num(job.sheet.backDX, 0) : 0, dy = back ? C.num(job.sheet.backDY, 0) : 0;
    const badges = [];
    if (lay.perSheet) for (let p = 0; p < lay.perSheet; p++) {
      const k = C.recordAt(order, ui.sheet, p, lay.perSheet, S, n);
      if (k == null) continue;
      const cell = lay.cells[back ? C.backCell(p, lay, job.sheet.turn || 'lr') : p];
      const x = (cell.x + dx) * s, y = (cell.y + dy) * s;
      ctx.save();
      const b = Math.max(0, C.num(job.card.bleed, 0));
      ctx.beginPath(); ctx.rect(x - b * s, y - b * s, (lay.cw + 2 * b) * s, (lay.ch + 2 * b) * s); ctx.clip();
      drawCard(ctx, back ? 'back' : 'front', items[k], s, x, y);
      ctx.restore();
      badges.push([x, y, items[k].seq]);
    }
    if (job.sheet.crop !== false && lay.perSheet) {
      ctx.strokeStyle = '#000'; ctx.lineWidth = Math.max(0.5, 0.25 / 72 * 25.4 * s);
      ctx.beginPath();
      for (const g of C.cropMarks(lay, job.sheet.markLen, job.sheet.markOff)) { ctx.moveTo((g[0] + dx) * s, (g[1] + dy) * s); ctx.lineTo((g[2] + dx) * s, (g[3] + dy) * s); }
      ctx.stroke();
    }
    if (ui.nums) for (const [x, y, seq] of badges) {
      const t = String(seq), fs = Math.max(10, Math.min(16, 4 * s));
      ctx.font = '600 ' + fs + 'px Inter, sans-serif';
      const w = ctx.measureText(t).width + 10;
      ctx.fillStyle = '#ff7a1a'; ctx.fillRect(x, y, w, fs + 6);
      ctx.fillStyle = '#fff'; ctx.fillText(t, x + 5, y + fs + 1);
    }
    // margin guide
    ctx.setLineDash([4, 4]); ctx.strokeStyle = '#4fb3e8'; ctx.lineWidth = 1;
    ctx.strokeRect(lay.margin * s, lay.margin * s, (lay.W - 2 * lay.margin) * s, (lay.H - 2 * lay.margin) * s); ctx.setLineDash([]);
    $('shOf').textContent = 'Sheet ' + (S ? ui.sheet + 1 : 0) + ' of ' + S;
    setStatus((back ? 'Back' : 'Front') + ' of sheet ' + (ui.sheet + 1) + ' · ' + fmt(lay.W) + ' × ' + fmt(lay.H) + ' mm ' + lay.orient + ' · ' + lay.cols + ' × ' + lay.rows + ' cards · orange numbers show card order' + (back ? ' · backs are mirrored to line up with their fronts' : ''));
  }
  function renderSheetInfo() {
    const lay = layoutNow();
    const n = items.length, S = C.sheetCount(n, lay.perSheet);
    const last = n - (S - 1) * lay.perSheet;
    $('sheetSummary').innerHTML = lay.perSheet
      ? '<strong>' + lay.perSheet + ' cards per sheet</strong>' + lay.cols + ' across × ' + lay.rows + ' down, ' + lay.orient + ' · ' + S + ' sheet' + (S > 1 ? 's' : '') + ' for ' + n + ' cards' + (job.duplex ? ' (' + S * 2 + ' printed sides)' : '') + (last < lay.perSheet && job.sheet.order !== 'normal' ? ' · last positions on each sheet stay empty' : last < lay.perSheet ? ' · last sheet has ' + last : '')
      : '<strong>The card does not fit</strong>Make the sheet bigger or the margin smaller.';
    $('sumSheet').textContent = lay.perSheet ? lay.perSheet + ' up · ' + S + ' sheets' : 'does not fit';
    const w = [];
    if (lay.perSheet && !lay.fits) w.push('The cards run past the margins.');
    const b = C.num(job.card.bleed, 0);
    if (b > 0 && (lay.gx < 2 * b || lay.gy < 2 * b)) w.push('The gap is smaller than twice the bleed, so neighbouring cards overlap. Set the gaps to at least ' + fmt(2 * b) + ' mm.');
    const need = C.num(job.sheet.markOff, 2) + C.num(job.sheet.markLen, 5);
    if (job.sheet.crop !== false && lay.perSheet && (lay.x0 < need || lay.y0 < need)) w.push('Crop marks run off the sheet. Raise the margin or shorten the marks.');
    if (job.sheet.crop !== false && b === 0 && lay.gx === 0 && lay.gy === 0) w.push('With no gap and no bleed, a small cutting shift shows white edges on cards with colour to the edge.');
    $('sheetWarn').textContent = w.join(' ');
  }

  /* ---------- main render ---------- */
  let rq = 0;
  function render() {
    if (rq) return;
    rq = requestAnimationFrame(() => {
      rq = 0;
      $('tabCard').classList.toggle('on', ui.tab === 'card'); $('tabSheet').classList.toggle('on', ui.tab === 'sheet');
      const side = ui.tab === 'card' ? ui.side : ui.sheetSide;
      $('sideF').classList.toggle('on', side === 'front'); $('sideB').classList.toggle('on', side === 'back');
      $('recNav').hidden = ui.tab !== 'card'; $('sheetNav').hidden = ui.tab !== 'sheet';
      $('boxesChk').hidden = ui.tab !== 'card'; $('numsChk').hidden = ui.tab !== 'sheet';
      $('sumTpl').textContent = assets.front ? fmt(job.card.w) + ' × ' + fmt(job.card.h) + ' mm' + (job.duplex ? ' · 2 sides' : '') : 'no design';
      $('tplInfo').textContent = assets.front ? assets.front.name + ' · ' + (assets.front.type === 'pdf' ? assets.front.pages + ' page' + (assets.front.pages > 1 ? 's' : '') + ' · ' + fmt(assets.front.wMM) + ' × ' + fmt(assets.front.hMM) + ' mm' : assets.front.pxW + ' × ' + assets.front.pxH + ' px picture') : 'No design loaded. Cards print on white.';
      renderSheetInfo();
      if (ui.tab === 'card') renderCard(); else renderSheet();
      snapshot();
    });
  }
  function setTab(t) { ui.tab = t; ui.zoom = 1; render(); }

  /* ---------- drag and resize on the card ---------- */
  let drag = null;
  ov.addEventListener('pointerdown', e => {
    const box = e.target.closest('.fbox');
    if (!box) return;
    e.preventDefault();
    const f = job.fields.find(x => x.id === box.dataset.fid);
    if (!f) return;
    if (ui.sel !== f.id) { ui.sel = f.id; renderFields(); }
    box.setPointerCapture(e.pointerId);
    drag = { f, mode: e.target.classList.contains('h') ? 'size' : 'move', sx: e.clientX, sy: e.clientY, x: C.num(f.x, 0), y: C.num(f.y, 0), w: C.num(f.w, 1), h: C.num(f.h, 1), moved: false };
    render();
  });
  ov.addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = (e.clientX - drag.sx) / cardScale, dy = (e.clientY - drag.sy) / cardScale;
    const snap = v => Math.round(v * 10) / 10;
    if (Math.abs(dx) + Math.abs(dy) > 0.05) drag.moved = true;
    if (drag.mode === 'move') { drag.f.x = snap(drag.x + dx); drag.f.y = snap(drag.y + dy); }
    else { drag.f.w = Math.max(1, snap(drag.w + dx)); drag.f.h = Math.max(1, snap(drag.h + dy)); if (drag.f.type === 'qr' && !e.shiftKey) drag.f.h = drag.f.w; }
    render(); syncPropsXY();
  });
  const endDrag = () => { if (drag) { if (drag.moved) commit(); drag = null; renderProps(); } };
  ov.addEventListener('pointerup', endDrag);
  ov.addEventListener('pointercancel', endDrag);
  stage.addEventListener('pointerdown', e => {
    if (ui.tab === 'card' && !e.target.closest('.fbox') && ui.sel) { ui.sel = null; renderFields(); render(); }
  });
  function syncPropsXY() {
    const f = selField(); if (!f) return;
    for (const k of ['x', 'y', 'w', 'h']) { const el = document.querySelector('#props [data-fbind="' + k + '"]'); if (el && el !== document.activeElement) el.value = f[k]; }
  }

  /* ---------- export ---------- */
  let lastPdf = null;
  function modal(html) { $('exportCard').innerHTML = html; $('exportModal').classList.add('on'); }
  function closeModal() { $('exportModal').classList.remove('on'); }
  async function exportPdf() {
    if (!fontbook) return;
    if (!items.length) { toast('There are no cards to print'); return; }
    modal('<h2>Building your PDF</h2><p class="note" id="expMsg">Placing cards…</p><progress id="expBar" max="1" value="0"></progress>');
    const t0 = performance.now();
    try {
      const j = clone(job);
      j.data.rows = csv.rows;
      const res = await C.buildPdf(j, {
        PDFLib, qrcode, fontkit: window.fontkit, fontBytes,
        templates: { front: frontSrc(), back: backSrc() }
      }, async p => { const b = $('expBar'); if (b) b.value = p; await new Promise(r => setTimeout(r, 0)); });
      const name = (job.name || 'vdp-job').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'vdp-job';
      lastPdf = { bytes: res.bytes, name: name + '.pdf' };
      const secs = ((performance.now() - t0) / 1000).toFixed(1);
      const errs = res.errors || [];
      const byMsg = {};
      for (const e of errs) (byMsg[e.msg] = byMsg[e.msg] || new Set()).add(e.seq);
      const warn = Object.entries(byMsg).map(([m, set]) => '<p class="warn">' + esc(m) + ' on ' + set.size + ' card' + (set.size > 1 ? 's' : '') + ': ' + [...set].slice(0, 12).join(', ') + (set.size > 12 ? '…' : '') + '</p>').join('');
      const mb = (res.bytes.length / 1048576).toFixed(1);
      modal('<h2>Your PDF is ready</h2><p>' + res.items + ' cards · ' + res.pages + ' page' + (res.pages > 1 ? 's' : '') +
        (res.sheets ? ' · ' + res.sheets + ' sheet' + (res.sheets > 1 ? 's' : '') + ' of ' + res.perSheet : '') + ' · ' + mb + ' MB · built in ' + secs + ' s</p>' + warn +
        '<div class="btns"><button class="primary" id="savePdf">Save PDF</button><a class="btn" id="pdfLink" download="' + esc(lastPdf.name) + '">Download link</a><button class="btn" id="closeModal">Close</button></div>' +
        '<p class="note">Check the first sheet at 100% before a long print run.</p>');
      $('pdfLink').href = URL.createObjectURL(new Blob([res.bytes], { type: 'application/pdf' }));
      $('pdfLink').hidden = !!downloads;
    } catch (e) {
      console.error(e);
      modal('<h2>The PDF could not be built</h2><p class="warn">' + esc(e.message || e) + '</p><div class="btns"><button class="btn" id="closeModal">Close</button></div>');
    }
  }
  async function saveFile(filename, data, mime) {
    if (downloads) {
      try { await downloads.save({ filename, data }); toast('Saved ' + filename); return; }
      catch (e) { if (e && e.code === 'declined') return; if (e && e.code === 'rate_limited') { toast('A save is already waiting for your answer'); return; } }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([data], { type: mime }));
    a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  }

  /* ---------- job files ---------- */
  async function saveJobFile() {
    const pack = a => a && Object.assign({}, a, { bytes: bytesToB64(a.bytes) });
    const out = {
      vdpStudioJob: 1, job, csv: { text: csv.text, name: csv.name },
      front: pack(assets.front), backFile: pack(assets.backFile),
      fonts: customFonts.map(f => ({ key: f.key, label: f.label, bytes: bytesToB64(fontBytes[f.key]) }))
    };
    const name = (job.name || 'vdp-job').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'vdp-job';
    await saveFile(name + '.vdpjob.json', JSON.stringify(out), 'application/json');
  }
  async function openJobFile(text) {
    const o = JSON.parse(text);
    if (!o.vdpStudioJob) throw new Error('This is not a VDP Studio job file');
    const unpack = a => a && Object.assign({}, a, { bytes: b64ToBytes(a.bytes) });
    customFonts = [];
    for (const f of o.fonts || []) await addCustomFont(f.label, b64ToBytes(f.bytes), f.key);
    await rebuildFontbook();
    assets.front = unpack(o.front); assets.backFile = unpack(o.backFile);
    if (o.csv && o.csv.text) parseCsv(o.csv.text, o.csv.name); else csv = { text: '', name: '', rows: [], columns: [] };
    job = Object.assign(D.defaultJob(), o.job);
    ui.sel = null; ui.rec = 0;
    afterJobLoad(true);
    resetUndo(); saveSoon(); saveAssets();
    toast('Job opened');
  }
  async function loadSample() {
    job = D.defaultJob();
    customFonts = [];
    assets.backFile = null;
    assets.front = await makeAsset('sample-card.pdf', b64ToBytes(window.VDP_SAMPLE.pdf));
    parseCsv(window.VDP_SAMPLE.csv, 'sample-staff.csv');
    ui.sel = null; ui.rec = 0; ui.sheet = 0;
    await rebuildFontbook();
    afterJobLoad(true);
    resetUndo(); saveSoon(); saveAssets();
  }
  function afterJobLoad(rasters) {
    refreshItems(); syncInputs(); renderData(); renderFields();
    if (rasters) refreshRasters(); else render();
  }

  /* ---------- hot reload state ---------- */
  function snapshot() { try { window.claude && window.claude.hot && window.claude.hot.snapshot(() => ({ job, ui: { tab: ui.tab, side: ui.side, rec: ui.rec, sel: ui.sel, sheet: ui.sheet, sheetSide: ui.sheetSide } })); } catch (e) { /* not in claude */ } }

  /* ---------- events ---------- */
  document.addEventListener('input', e => {
    const el = e.target;
    if (el.dataset.bind) { setPath(job, el.dataset.bind, readVal(el)); onBound(el.dataset.bind); return; }
    if (el.dataset.fbind) {
      const f = selField(); if (!f) return;
      setPath(f, el.dataset.fbind, readVal(el));
      if (el.dataset.fbind === 'name') $('flist').querySelector('li.sel span').textContent = el.value || TYPE_LABEL[f.type];
      render();
    }
  });
  document.addEventListener('change', e => {
    const el = e.target;
    if (el.dataset.fbind) {
      const k = el.dataset.fbind;
      if (k === 'qrMode' || k === 'side' || k === 'value' || k.startsWith('vcard.')) { if (k === 'side') ui.side = el.value; renderFields(); }
      commit(); render(); return;
    }
    if (el.hasAttribute('data-bgtoggle')) { const f = selField(); if (f) { f.bg = el.checked ? '#ffffff' : ''; commit(); renderProps(); render(); } return; }
    if (el.dataset.insert) {
      const f = selField(); if (!f || !el.value) return;
      const tok = '{' + el.value + '}';
      const ta = document.querySelector('#props [data-fbind="' + el.dataset.insert + '"]');
      if (ta) { ta.value += tok; setPath(f, el.dataset.insert, ta.value); }
      el.value = ''; commit(); renderProps(); render(); return;
    }
    if (el.dataset.bind) commit();
  });
  $('jobName').addEventListener('input', e => { job.name = e.target.value; });
  $('jobName').addEventListener('change', commit);
  $('cardPreset').addEventListener('change', e => {
    const p = C.CARD_PRESETS.find(x => x.id === e.target.value);
    job.card.preset = e.target.value;
    if (p) { job.card.w = p.w; job.card.h = p.h; }
    commit(); syncInputs(); refreshRasters();
  });
  $('sheetPreset').addEventListener('change', e => {
    const p = C.SHEET_PRESETS.find(x => x.id === e.target.value);
    job.sheet.preset = e.target.value;
    if (p && p.w) { job.sheet.w = p.w; job.sheet.h = p.h; }
    commit(); syncInputs(); render();
  });
  $('flist').addEventListener('click', e => {
    const li = e.target.closest('li[data-fid]'); if (!li) return;
    const f = job.fields.find(x => x.id === li.dataset.fid); if (!f) return;
    ui.sel = f.id; if (job.duplex) ui.side = f.side || 'front';
    if (ui.tab !== 'card') ui.tab = 'card';
    renderFields(); render();
  });
  $('props').addEventListener('click', e => {
    const f = selField(); if (!f) return;
    if (e.target.id === 'delField') { job.fields = job.fields.filter(x => x !== f); ui.sel = null; commit(); renderFields(); render(); }
    if (e.target.id === 'dupField') { const c = clone(f); c.id = D.newField('text').id; c.name = (f.name || '') + ' copy'; c.y = C.num(f.y, 0) + 2; job.fields.push(c); ui.sel = c.id; commit(); renderFields(); render(); }
  });
  document.querySelectorAll('[data-add]').forEach(b => b.addEventListener('click', () => addField(b.dataset.add)));
  $('cols').addEventListener('click', e => {
    const c = e.target.closest('[data-col]'); if (!c) return;
    const f = selField();
    if (f && (f.type === 'text' || f.type === 'serial' || f.type === 'barcode' || (f.type === 'qr' && f.qrMode === 'text'))) {
      f.value = (f.value || '') + '{' + c.dataset.col + '}'; commit(); renderProps(); render();
    } else {
      try { navigator.clipboard.writeText('{' + c.dataset.col + '}'); toast('Copied {' + c.dataset.col + '}'); } catch (err) { toast('Select a text field first'); }
    }
  });
  $('tabCard').onclick = () => setTab('card');
  $('tabSheet').onclick = () => setTab('sheet');
  $('sideF').onclick = () => { if (ui.tab === 'card') ui.side = 'front'; else ui.sheetSide = 'front'; render(); };
  $('sideB').onclick = () => { if (!job.duplex) return; if (ui.tab === 'card') ui.side = 'back'; else ui.sheetSide = 'back'; render(); };
  $('recPrev').onclick = () => { ui.rec = Math.max(0, ui.rec - 1); render(); };
  $('recNext').onclick = () => { ui.rec = Math.min(items.length - 1, ui.rec + 1); render(); };
  $('recNum').onchange = e => { ui.rec = C.clamp((parseInt(e.target.value, 10) || 1) - 1, 0, Math.max(0, items.length - 1)); render(); };
  $('shPrev').onclick = () => { ui.sheet = Math.max(0, ui.sheet - 1); render(); };
  $('shNext').onclick = () => { const lay = layoutNow(); ui.sheet = Math.min(C.sheetCount(items.length, lay.perSheet) - 1, ui.sheet + 1); render(); };
  $('showBoxes').onchange = e => { ui.boxes = e.target.checked; render(); };
  $('showNums').onchange = e => { ui.nums = e.target.checked; render(); };
  $('zIn').onclick = () => { ui.zoom = Math.min(6, ui.zoom * 1.25); render(); };
  $('zOut').onclick = () => { ui.zoom = Math.max(0.3, ui.zoom / 1.25); render(); };
  $('zFit').onclick = () => { ui.zoom = 1; render(); };
  $('undo').onclick = undo; $('redo').onclick = redo;
  $('exportBtn').onclick = exportPdf; $('exportBtn2').onclick = exportPdf;
  $('exportModal').addEventListener('click', e => {
    if (e.target.id === 'closeModal' || e.target.id === 'exportModal') closeModal();
    if (e.target.id === 'savePdf' && lastPdf) saveFile(lastPdf.name, new Blob([lastPdf.bytes], { type: 'application/pdf' }), 'application/pdf');
  });
  $('saveJob').onclick = saveJobFile;
  $('newJob').onclick = async () => { await loadSample(); toast('Sample job loaded'); };
  $('editCsv').onclick = () => { $('csvText').value = csv.text; $('csvEditBox').hidden = false; $('csvText').focus(); };
  $('cancelCsv').onclick = () => { $('csvEditBox').hidden = true; };
  $('applyCsv').onclick = () => { setCsv($('csvText').value, csv.name || 'data.csv'); $('csvEditBox').hidden = true; toast('Data updated'); };
  $('clearCsv').onclick = () => { csv = { text: '', name: '', rows: [], columns: [] }; ui.rec = 0; saveAssets(); refreshItems(); renderData(); renderFields(); render(); };
  $('saveCsv').onclick = () => { if (csv.text) saveFile((csv.name || 'data.csv').replace(/\.(txt)$/i, '.csv'), csv.text, 'text/csv'); else toast('No data to save'); };

  async function handleFile(file, role) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const n = file.name.toLowerCase();
    try {
      if (role === 'back') return await setBackFile(file.name, bytes);
      if (role === 'csv' || /\.(csv|txt|tsv)$/.test(n)) return setCsv(new TextDecoder().decode(bytes), file.name);
      if (role === 'font' || /\.(ttf|otf)$/.test(n)) {
        const key = await addCustomFont(file.name, bytes);
        await rebuildFontbook(); saveAssets();
        const f = selField(); if (f && f.type !== 'qr') { f.font = key; commit(); }
        renderFields(); render(); return toast('Font added: ' + file.name);
      }
      if (role === 'job' || /\.json$/.test(n)) return await openJobFile(new TextDecoder().decode(bytes));
      return await setFrontFile(file.name, bytes);
    } catch (e) { console.error(e); toast('Could not open ' + file.name + ': ' + (e.message || e)); }
  }
  const fileInput = (id, role) => $(id).addEventListener('change', async e => { const f = e.target.files[0]; e.target.value = ''; if (f) await handleFile(f, role); });
  fileInput('tplFile', 'front'); fileInput('backFile', 'back'); fileInput('csvFile', 'csv'); fileInput('fontFile', 'font'); fileInput('openJob', 'job');
  let dragDepth = 0;
  window.addEventListener('dragenter', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragDepth++; document.body.classList.add('dragging'); } });
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) document.body.classList.remove('dragging'); });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', async e => {
    e.preventDefault(); dragDepth = 0; document.body.classList.remove('dragging');
    for (const f of e.dataTransfer.files) await handleFile(f, null);
  });
  window.addEventListener('keydown', e => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement && document.activeElement.tagName);
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); redo(); return; }
    if (typing || ui.tab !== 'card') return;
    const f = selField();
    if (f && e.key.startsWith('Arrow')) {
      e.preventDefault();
      const st = e.shiftKey ? 1 : 0.1, r = v => Math.round(v * 10) / 10;
      if (e.key === 'ArrowLeft') f.x = r(C.num(f.x, 0) - st);
      if (e.key === 'ArrowRight') f.x = r(C.num(f.x, 0) + st);
      if (e.key === 'ArrowUp') f.y = r(C.num(f.y, 0) - st);
      if (e.key === 'ArrowDown') f.y = r(C.num(f.y, 0) + st);
      syncPropsXY(); render(); clearTimeout(window.__nudge); window.__nudge = setTimeout(commit, 400);
    } else if (f && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault(); job.fields = job.fields.filter(x => x !== f); ui.sel = null; commit(); renderFields(); render();
    } else if (!f && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      ui.rec = C.clamp(ui.rec + (e.key === 'ArrowRight' ? 1 : -1), 0, Math.max(0, items.length - 1)); render();
    }
  });
  new ResizeObserver(() => render()).observe(stage);

  /* ---------- start ---------- */
  async function boot(hotData) {
    const bar = $('loadBar'), msg = $('loadMsg');
    try {
      $('cardPreset').innerHTML = C.CARD_PRESETS.map(p => '<option value="' + p.id + '">' + esc(p.name) + '</option>').join('') + '<option value="custom">Custom size</option>';
      $('sheetPreset').innerHTML = C.SHEET_PRESETS.map(p => '<option value="' + p.id + '">' + esc(p.name) + '</option>').join('');
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
      msg.textContent = 'Loading fonts…'; bar.value = 0.2;
      await loadBundledFonts(i => { bar.value = 0.2 + i * 0.25; });
      msg.textContent = 'Opening your last job…'; bar.value = 0.75;
      let restored = false;
      try {
        const saved = (hotData && hotData.job) || JSON.parse(localStorage.getItem('vdp.job') || 'null');
        const front = await idb.get('front');
        if (saved && front && front.bytes) {
          job = Object.assign(D.defaultJob(), saved);
          assets.front = front;
          assets.backFile = await idb.get('backFile');
          const c = await idb.get('csv');
          if (c && c.text) parseCsv(c.text, c.name);
          const fonts = (await idb.get('fonts')) || [];
          for (const f of fonts) if (f.bytes) await addCustomFont(f.label, f.bytes, f.key);
          if (hotData && hotData.ui) Object.assign(ui, hotData.ui);
          restored = true;
        }
      } catch (e) { console.warn('restore failed', e); }
      if (!restored) await loadSample();
      else { await rebuildFontbook(); afterJobLoad(true); resetUndo(); }
      bar.value = 1;
      $('loading').remove();
    } catch (e) {
      console.error(e);
      msg.textContent = 'Something went wrong while starting: ' + (e.message || e);
    }
    try { if (window.claude && window.claude.use) downloads = await window.claude.use('downloads'); } catch (e) { downloads = null; }
  }
  const hot = window.claude && window.claude.hot;
  if (hot && hot.ready) hot.ready(d => boot(d)); else boot(hot && hot.data);
}
