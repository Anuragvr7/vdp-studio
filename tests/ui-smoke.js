// Loads the app in jsdom (with node-canvas), checks it boots, renders card and sheet views to PNG,
// drives a few edits and exports a PDF. Run: NODE_PATH=<node_modules with jsdom, canvas> node ui-smoke.js <outdir>
const fs = require('fs'), path = require('path');
const { JSDOM, VirtualConsole, requestInterceptor } = require('jsdom');
const intercept = requestInterceptor(request => {
  const p = new URL(request.url);
  if (p.hostname !== 'vdp.test') return new Response('', { status: 404 });
  return new Response(fs.readFileSync(path.join(ROOT, decodeURIComponent(p.pathname))), { headers: { 'Content-Type': p.pathname.endsWith('.js') ? 'application/javascript' : 'application/octet-stream' } });
});
const ROOT = path.join(__dirname, '..');
const OUT = process.argv[2] || '/tmp';
try { const { GlobalFonts } = require('@napi-rs/canvas'); GlobalFonts.registerFromPath(path.join(ROOT, 'lib/LiberationSans-Regular.ttf'), 'VDP Liberation Sans'); GlobalFonts.registerFromPath(path.join(ROOT, 'lib/LiberationSans-Bold.ttf'), 'VDP Liberation Sans'); } catch (e) { console.log('fonts not registered', e.message); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const errors = [];
  const vc = new VirtualConsole();
  vc.on('jsdomError', e => errors.push('jsdomError: ' + (e.stack || e.message)));
  vc.on('error', (...a) => errors.push('console.error: ' + a.map(String).join(' ')));
  vc.on('warn', (...a) => console.log('warn:', ...a.map(String)));
  let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  // load the pdf.js worker in the page so pdf.js runs without a Worker (jsdom has none)
  html = html.replace('<script src="lib/pdf.min.js"></script>', '<script src="lib/pdf.min.js"></script><script src="lib/pdf.worker.min.js"></script>');
  const blobs = new Map();
  const dom = new JSDOM(html, {
    url: 'http://vdp.test/index.html', resources: { interceptors: [intercept] }, runScripts: 'dangerously', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.fetch = async url => { const b = fs.readFileSync(path.join(ROOT, String(url))); return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; };
      w.structuredClone = globalThis.structuredClone;
      for (const k of ['ReadableStream', 'WritableStream', 'TransformStream', 'TextDecoder', 'TextEncoder']) if (!w[k]) w[k] = globalThis[k];
      Object.defineProperty(w.HTMLElement.prototype, 'clientWidth', { get() { return this.id === 'stage' ? 1100 : 0; } });
      Object.defineProperty(w.HTMLElement.prototype, 'clientHeight', { get() { return this.id === 'stage' ? 760 : 0; } });
      w.ResizeObserver = class { observe() {} disconnect() {} };
      w.URL.createObjectURL = b => { const id = 'blob:test/' + blobs.size; blobs.set(id, b); return id; };
      w.HTMLAnchorElement.prototype.click = function () { w.__downloaded = { name: this.download, href: this.href }; };
    }
  });
  const w = dom.window;
  for (let i = 0; i < 100 && w.document.getElementById('loading'); i++) await sleep(200);
  if (w.document.getElementById('loading')) errors.push('still loading: ' + w.document.getElementById('loadMsg').textContent);
  await sleep(1500);
  if (!w.document.querySelector('#flist li')) { console.log('BOOT FAILED', w.document.getElementById('loadMsg')?.textContent); errors.forEach(e => console.log(e.slice(0, 900))); process.exit(1); }
  const shot = async name => { await sleep(300); const cv = w.document.getElementById('cv'); const d = cv.toDataURL('image/png'); if (!d) { errors.push('no canvas image for ' + name); return; } fs.writeFileSync(path.join(OUT, name), Buffer.from(d.split(',')[1], 'base64')); };
  const $ = id => w.document.getElementById(id);
  console.log('status:', $('status').textContent);
  console.log('fields:', $('flist').children.length, 'data:', $('dataInfo').textContent, '| sheet:', $('sheetSummary').textContent);
  await shot('ui-card-front.png');
  // go to record 5 (long name), select a field
  $('recNum').value = '5'; $('recNum').dispatchEvent(new w.Event('change', { bubbles: true }));
  w.document.querySelector('#flist li').dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
  await shot('ui-card-rec5-selected.png');
  console.log('props inputs:', w.document.querySelectorAll('#props [data-fbind]').length, 'status:', $('status').textContent);
  // edit a field size through the panel
  const size = w.document.querySelector('#props [data-fbind="size"]');
  size.value = '14'; size.dispatchEvent(new w.Event('input', { bubbles: true })); size.dispatchEvent(new w.Event('change', { bubbles: true }));
  console.log('undo enabled:', !$('undo').disabled);
  $('undo').click(); await sleep(100);
  console.log('after undo, name size =', JSON.parse(w.localStorage.getItem('vdp.job') || '{}').fields?.[0]?.size);
  // add each field type
  for (const t of ['text', 'qr', 'barcode', 'serial']) w.document.querySelector('[data-add="' + t + '"]').click();
  console.log('fields after add:', $('flist').children.length);
  $('sideB').click(); await shot('ui-card-back.png');
  $('sideF').click();
  $('tabSheet').click(); await shot('ui-sheet-front.png');
  $('sideB').click(); await shot('ui-sheet-back.png');
  console.log('sheet status:', $('status').textContent);
  // sheet setting change
  const sel = $('sheetPreset'); sel.value = 'a4'; sel.dispatchEvent(new w.Event('change', { bubbles: true }));
  await sleep(200); console.log('A4:', $('sheetSummary').textContent);
  sel.value = '12x18'; sel.dispatchEvent(new w.Event('change', { bubbles: true }));
  // remove the 4 added fields via undo x4
  for (let i = 0; i < 4; i++) $('undo').click();
  await sleep(200);
  console.log('fields after undo:', $('flist').children.length);
  // export
  $('exportBtn').click();
  for (let i = 0; i < 100 && !$('savePdf'); i++) await sleep(200);
  console.log('export modal:', $('exportCard').textContent.replace(/\s+/g, ' ').slice(0, 200));
  const href = $('pdfLink') && $('pdfLink').href;
  const blob = blobs.get(href);
  if (blob) { const ab = await blob.arrayBuffer(); fs.writeFileSync(path.join(OUT, 'ui-export.pdf'), Buffer.from(ab)); console.log('exported bytes', ab.byteLength); }
  else errors.push('no exported blob');
  $('savePdf').click(); await sleep(200);
  console.log('download fallback:', JSON.stringify(w.__downloaded));
  console.log('ERRORS:', errors.length); errors.slice(0, 10).forEach(e => console.log(' ', e.slice(0, 600)));
  w.close();
  process.exit(0);
})();
