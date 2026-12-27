// Makes the sample card design (2-page PDF) and sample staff CSV, then writes ../samples.js
// Run: NODE_PATH=<dir with pdf-lib and @pdf-lib/fontkit> node make-samples.js <outdir>
const fs = require('fs'), path = require('path');
const { PDFDocument, rgb } = require('pdf-lib');
const fontkit = require('@pdf-lib/fontkit');
const PT = 72 / 25.4;
const OUT = process.argv[2] || __dirname;
(async () => {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const reg = await doc.embedFont(fs.readFileSync(path.join(__dirname, '../lib/LiberationSans-Regular.ttf')), { subset: true });
  const bold = await doc.embedFont(fs.readFileSync(path.join(__dirname, '../lib/LiberationSans-Bold.ttf')), { subset: true });
  const W = 88.9, H = 50.8;
  const ink = rgb(0x10 / 255, 0x22 / 255, 0x3a / 255), sky = rgb(0x4f / 255, 0xb3 / 255, 0xe8 / 255), org = rgb(1, 0x7a / 255, 0x1a / 255), grey = rgb(0.55, 0.6, 0.66);
  const R = (p, x, y, w, h, color) => p.drawRectangle({ x: x * PT, y: (H - y - h) * PT, width: w * PT, height: h * PT, color });
  const T = (p, t, x, y, size, font, color) => p.drawText(t, { x: x * PT, y: (H - y) * PT, size, font, color });
  const logo = (p, x, y, s, c1, c2) => { R(p, x, y, s, s, c1); R(p, x + s * 0.45, y + s * 0.45, s * 0.75, s * 0.75, c2); };
  // front
  const f = doc.addPage([W * PT, H * PT]);
  R(f, 0, 0, W, H, rgb(1, 1, 1));
  logo(f, 6, 4.2, 3.2, sky, org);
  T(f, 'LOTUS GRID STUDIO', 12, 7.6, 6.5, bold, ink);
  // placeholder text, covered by the variable fields' white boxes
  T(f, 'Your Name', 6, 17.6, 12, bold, grey);
  T(f, 'Designation', 6, 22.9, 8, reg, grey);
  T(f, 'T  +91 00000 00000', 6, 31.2, 7.5, reg, grey);
  T(f, 'E  name@lotusgrid.example', 6, 35.7, 7.5, reg, grey);
  f.drawRectangle({ x: 63 * PT, y: (H - 6 - 21) * PT, width: 21 * PT, height: 21 * PT, borderColor: grey, borderWidth: 0.5, borderDashArray: [2, 2] });
  T(f, 'QR', 71.6, 17.8, 7, bold, grey);
  R(f, 0, 43, W, H - 43, ink);
  R(f, 0, 43, W, 0.8, sky);
  T(f, 'lotusgrid.example', 62.3, 48.2, 6.5, reg, rgb(1, 1, 1));
  // back
  const b = doc.addPage([W * PT, H * PT]);
  R(b, 0, 0, W, H, ink);
  logo(b, 36.5, 12, 10, sky, org);
  const t1 = 'LOTUS GRID STUDIO', w1 = bold.widthOfTextAtSize(t1, 11) / PT;
  T(b, t1, (W - w1) / 2, 36, 11, bold, rgb(1, 1, 1));
  const t2 = 'Packaging · Print · Signage', w2 = reg.widthOfTextAtSize(t2, 7) / PT;
  T(b, t2, (W - w2) / 2, 41.5, 7, reg, sky);
  doc.setTitle('Sample card design');
  const pdf = await doc.save();
  fs.writeFileSync(path.join(OUT, 'sample-card.pdf'), pdf);

  const first = ['Aarav', 'Diya', 'Kabir', 'Meera', 'Rohan', 'Ishita', 'Vikram', 'Ananya', 'Arjun', 'Kavya', 'Nikhil', 'Pooja', 'Siddharth', 'Tara', 'Yash', 'Zoya'];
  const last = ['Sharma', 'Iyer', 'Menon', 'Reddy', 'Kapoor', 'Nair', 'Joshi', 'Bose', 'Pillai', 'Rao', 'Gupta', 'Das'];
  const titles = ['Account Manager', 'Senior Designer', 'Production Lead', 'Prepress Operator', 'Sales Executive', 'Studio Head', 'Print Coordinator', 'Finishing Supervisor'];
  const rows = [['Name', 'Title', 'Phone', 'Email', 'EmployeeID']];
  for (let i = 0; i < 48; i++) {
    const fn = first[i % first.length], ln = last[(i * 7) % last.length];
    const ph = '+91 98' + String(450 + i * 3).padStart(3, '0') + ' ' + String(10000 + i * 1373).slice(-5);
    rows.push([fn + ' ' + ln, titles[(i * 5) % titles.length], ph, (fn + '.' + ln).toLowerCase() + '@lotusgrid.example', 'LGS-' + (1001 + i)]);
  }
  rows[4][0] = 'Rohan Venkataraghavan-Subramanian'; // long name shows auto-shrink
  rows[4][3] = 'rohan.venkataraghavan@lotusgrid.example';
  const csv = rows.map(r => r.map(v => /[",]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v).join(',')).join('\n') + '\n';
  fs.writeFileSync(path.join(OUT, 'sample-staff.csv'), csv);
  const js = '/* Sample job: a 2-page card design (made with pdf-lib) and 48 made-up staff records. */\n' +
    'window.VDP_SAMPLE = {\n  pdf: "' + Buffer.from(pdf).toString('base64') + '",\n  csv: ' + JSON.stringify(csv) + '\n};\n';
  fs.writeFileSync(path.join(__dirname, '../samples.js'), js);
  console.log('pdf bytes', pdf.length, 'csv rows', rows.length - 1);
})();
