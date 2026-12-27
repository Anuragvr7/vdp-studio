// Builds print PDFs from the sample job with core.js, for checking with check-pdf.py.
// Run: NODE_PATH=<node_modules with pdf-lib, qrcode-generator, @pdf-lib/fontkit, papaparse> node build-test.js <outdir>
const fs = require('fs'), path = require('path');
const PDFLib = require('pdf-lib');
const qrcode = require('qrcode-generator');
const fontkit = require('@pdf-lib/fontkit');
const Papa = require('papaparse');
const core = require('../core.js');
const { defaultJob } = require('../jobdefaults.js');
const OUT = process.argv[2] || '/tmp';

(async () => {
  // Code 128 table sanity
  core.C128.forEach((p, i) => { const s = [...p].reduce((a, b) => a + +b, 0); if (s !== (i === 106 ? 13 : 11)) throw new Error('bad pattern ' + i); });

  const pdf = fs.readFileSync(path.join(OUT, 'sample-card.pdf'));
  const csv = fs.readFileSync(path.join(OUT, 'sample-staff.csv'), 'utf8');
  const rows = Papa.parse(csv, { header: true, skipEmptyLines: true }).data;
  const fontBytes = {
    lib: fs.readFileSync(path.join(__dirname, '../lib/LiberationSans-Regular.ttf')),
    'lib-b': fs.readFileSync(path.join(__dirname, '../lib/LiberationSans-Bold.ttf'))
  };
  const env = { PDFLib, qrcode, fontkit, fontBytes, templates: { front: { type: 'pdf', bytes: pdf, pageIndex: 0 }, back: { type: 'pdf', bytes: pdf, pageIndex: 1 } } };

  const runs = [
    { name: 'cutstack', mod: j => j },
    { name: 'normal', mod: j => { j.sheet.order = 'normal'; return j; } },
    { name: 'tb-separate', mod: j => { j.sheet.turn = 'tb'; j.output.pages = 'separate'; j.data.copies = 2; j.data.from = 1; j.data.to = 30; return j; } },
    { name: 'single', mod: j => { j.output.mode = 'single'; j.data.to = 5; return j; } },
    { name: 'a4-bleed-rgb', mod: j => { j.sheet.preset = 'a4'; j.sheet.w = 210; j.sheet.h = 297; j.card.bleed = 1.5; j.sheet.gapX = 3; j.sheet.gapY = 3; j.output.cmyk = false; return j; } }
  ];
  const summary = {};
  for (const r of runs) {
    const job = r.mod(defaultJob());
    job.data.rows = rows;
    const t = Date.now();
    const res = await core.buildPdf(job, env);
    fs.writeFileSync(path.join(OUT, 'out-' + r.name + '.pdf'), res.bytes);
    const lay = res.layout;
    summary[r.name] = {
      ms: Date.now() - t, pages: res.pages, sheets: res.sheets, perSheet: res.perSheet, items: res.items,
      errors: res.errors.slice(0, 5), errorCount: res.errors.length,
      layout: lay && { W: lay.W, H: lay.H, cols: lay.cols, rows: lay.rows, cw: lay.cw, ch: lay.ch, cells: lay.cells.map(c => [c.x, c.y]), orient: lay.orient },
      job: { order: job.sheet.order, turn: job.sheet.turn, pages: job.output.pages, mode: job.output.mode || 'sheet', bleed: job.card.bleed },
      expected: core.jobItems(job).map(it => ({ seq: it.seq, serial: it.serial, id: it.row.EmployeeID, name: it.row.Name, phone: it.row.Phone, email: it.row.Email }))
    };
    console.log(r.name, 'pages', res.pages, 'sheets', res.sheets, 'perSheet', res.perSheet, 'items', res.items, 'errors', res.errors.length, (Date.now() - t) + 'ms', (res.bytes.length / 1024).toFixed(0) + 'KB');
  }
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(summary, null, 1));
})().catch(e => { console.error(e); process.exit(1); });
