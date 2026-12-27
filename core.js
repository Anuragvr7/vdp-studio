/*
  VDP Studio core: data merge, barcodes, QR codes, sheet layout and PDF building.
  Plain script. Runs in the browser (window.VDPCore) and in Node (module.exports).
  Units: layout is in millimetres, drawing operations are in points (1 pt = 1/72 in).
*/
(function (root) {
  'use strict';

  const PT = 72 / 25.4; // points per millimetre

  const SHEET_PRESETS = [
    { id: '12x18', name: '12 × 18 in', w: 304.8, h: 457.2 },
    { id: '13x19', name: '13 × 19 in (Super B)', w: 330.2, h: 482.6 },
    { id: 'sra3', name: 'SRA3 · 320 × 450 mm', w: 320, h: 450 },
    { id: 'a3', name: 'A3 · 297 × 420 mm', w: 297, h: 420 },
    { id: 'a4', name: 'A4 · 210 × 297 mm', w: 210, h: 297 },
    { id: 'tabloid', name: 'Tabloid · 11 × 17 in', w: 279.4, h: 431.8 },
    { id: 'letter', name: 'Letter · 8.5 × 11 in', w: 215.9, h: 279.4 },
    { id: 'legal', name: 'Legal · 8.5 × 14 in', w: 215.9, h: 355.6 },
    { id: 'custom', name: 'Custom size' }
  ];

  const CARD_PRESETS = [
    { id: 'us', name: 'Business card 3.5 × 2 in (88.9 × 50.8)', w: 88.9, h: 50.8 },
    { id: 'eu', name: 'Business card 85 × 55 mm', w: 85, h: 55 },
    { id: 'in', name: 'Business card 90 × 54 mm', w: 90, h: 54 },
    { id: 'cr80', name: 'ID card CR80 (85.6 × 54)', w: 85.6, h: 53.98 },
    { id: 'a6', name: 'A6 postcard (148 × 105)', w: 148, h: 105 },
    { id: 'ticket', name: 'Ticket 2 × 5.5 in (50.8 × 139.7)', w: 50.8, h: 139.7 }
  ];

  // Fonts the app knows. Standard ones need no file; bundled ones are embedded in the PDF.
  const FONT_DEFS = [
    { key: 'lib', label: 'Liberation Sans (embedded)', file: 'lib/LiberationSans-Regular.ttf', css: '"VDP Liberation Sans"', weight: 400, style: 'normal' },
    { key: 'lib-b', label: 'Liberation Sans Bold (embedded)', file: 'lib/LiberationSans-Bold.ttf', css: '"VDP Liberation Sans"', weight: 700, style: 'normal' },
    { key: 'helv', label: 'Helvetica (standard)', std: 'Helvetica', css: 'Helvetica, Arial, sans-serif', weight: 400, style: 'normal' },
    { key: 'helv-b', label: 'Helvetica Bold (standard)', std: 'HelveticaBold', css: 'Helvetica, Arial, sans-serif', weight: 700, style: 'normal' },
    { key: 'helv-i', label: 'Helvetica Oblique (standard)', std: 'HelveticaOblique', css: 'Helvetica, Arial, sans-serif', weight: 400, style: 'italic' },
    { key: 'times', label: 'Times (standard)', std: 'TimesRoman', css: '"Times New Roman", Times, serif', weight: 400, style: 'normal' },
    { key: 'times-b', label: 'Times Bold (standard)', std: 'TimesRomanBold', css: '"Times New Roman", Times, serif', weight: 700, style: 'normal' },
    { key: 'courier', label: 'Courier (standard)', std: 'Courier', css: '"Courier New", Courier, monospace', weight: 400, style: 'normal' },
    { key: 'courier-b', label: 'Courier Bold (standard)', std: 'CourierBold', css: '"Courier New", Courier, monospace', weight: 700, style: 'normal' }
  ];

  /* ---------- helpers ---------- */

  function num(v, d) { const n = parseFloat(v); return Number.isFinite(n) ? n : d; }
  function int(v, d) { const n = parseInt(v, 10); return Number.isFinite(n) ? n : d; }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

  function hexToRgb01(hex) {
    let h = String(hex || '#000000').trim().replace('#', '');
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    if (!/^[0-9a-f]{6}$/i.test(h)) h = '000000';
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
  }

  function rgbToCmyk(r, g, b) {
    const k = 1 - Math.max(r, g, b);
    if (k >= 0.9999) return [0, 0, 0, 1];
    return [(1 - r - k) / (1 - k), (1 - g - k) / (1 - k), (1 - b - k) / (1 - k), k];
  }

  /* ---------- data merge ---------- */

  function lookup(row, key) {
    if (!row) return undefined;
    if (Object.prototype.hasOwnProperty.call(row, key)) return row[key];
    const want = key.trim().toLowerCase();
    for (const k of Object.keys(row)) if (k.trim().toLowerCase() === want) return row[k];
    return undefined;
  }

  const SPECIAL_TOKENS = ['#', 'SERIAL', 'N', 'ROW'];

  function fillTemplate(tpl, ctx) {
    return String(tpl == null ? '' : tpl).replace(/\{([^{}]+)\}/g, (m, key) => {
      const k = key.trim(), up = k.toUpperCase();
      if (k === '#') return String(ctx.seq);
      if (up === 'SERIAL') return ctx.serial;
      if (up === 'N') return String(ctx.total);
      if (up === 'ROW') return String(ctx.rowNumber);
      const v = lookup(ctx.row, k);
      return v == null ? '' : String(v);
    });
  }

  // Tokens in a template that match no column and no special token.
  function unknownTokens(tpl, columns) {
    const cols = (columns || []).map(c => c.trim().toLowerCase());
    const out = [];
    String(tpl || '').replace(/\{([^{}]+)\}/g, (m, key) => {
      const k = key.trim();
      if (!SPECIAL_TOKENS.includes(k.toUpperCase()) && k !== '#' && !cols.includes(k.toLowerCase())) out.push(k);
      return m;
    });
    return out;
  }

  function serialValue(numbering, index) {
    const n = num(numbering.start, 1) + index * num(numbering.step, 1);
    const digits = clamp(int(numbering.digits, 0), 0, 20);
    const body = String(Math.abs(Math.round(n))).padStart(digits, '0');
    return (numbering.prefix || '') + (n < 0 ? '-' : '') + body + (numbering.suffix || '');
  }

  // Expand records into the list of cards to print (range, copies, numbering).
  function jobItems(job) {
    const rows = (job.data && job.data.rows) || [];
    const copies = clamp(int(job.data.copies, 1), 1, 1000);
    const base = [];
    if (rows.length) {
      const from = clamp(int(job.data.from, 1), 1, rows.length);
      const to = clamp(int(job.data.to, rows.length) || rows.length, from, rows.length);
      for (let i = from - 1; i < to; i++) base.push({ row: rows[i], rowNumber: i + 1 });
    } else {
      const count = clamp(int(job.data.count, 1), 1, 100000);
      for (let i = 0; i < count; i++) base.push({ row: {}, rowNumber: i + 1 });
    }
    const items = [];
    for (const b of base) for (let c = 0; c < copies; c++) items.push({ row: b.row, rowNumber: b.rowNumber });
    const total = items.length;
    items.forEach((it, k) => { it.seq = k + 1; it.total = total; it.serial = serialValue(job.numbering || {}, k); });
    return items;
  }

  function vcardText(v) {
    const esc = s => String(s || '').replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/([,;])/g, '\\$1');
    const name = String(v.name || '').trim();
    const parts = name.split(/\s+/).filter(Boolean);
    const last = parts.length > 1 ? parts[parts.length - 1] : (parts[0] || '');
    const first = parts.length > 1 ? parts.slice(0, -1).join(' ') : '';
    const lines = ['BEGIN:VCARD', 'VERSION:3.0', 'N:' + esc(last) + ';' + esc(first) + ';;;', 'FN:' + esc(name)];
    if (v.org) lines.push('ORG:' + esc(v.org));
    if (v.title) lines.push('TITLE:' + esc(v.title));
    if (v.phone) lines.push('TEL;TYPE=CELL:' + String(v.phone).trim());
    if (v.phone2) lines.push('TEL;TYPE=WORK:' + String(v.phone2).trim());
    if (v.email) lines.push('EMAIL;TYPE=INTERNET:' + String(v.email).trim());
    if (v.url) lines.push('URL:' + String(v.url).trim());
    if (v.address) lines.push('ADR;TYPE=WORK:;;' + esc(v.address) + ';;;;');
    lines.push('END:VCARD');
    return lines.join('\r\n');
  }

  function qrContent(field, ctx) {
    if (field.qrMode === 'vcard') {
      const v = field.vcard || {};
      const f = {};
      for (const k of ['name', 'org', 'title', 'phone', 'phone2', 'email', 'url', 'address']) f[k] = fillTemplate(v[k] || '', ctx).trim();
      if (!f.name && !f.phone && !f.email) return '';
      return vcardText(f);
    }
    return fillTemplate(field.value, ctx);
  }

  /* ---------- Code 128 ---------- */

  const C128 = ['212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
    '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
    '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
    '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
    '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
    '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
    '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
    '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
    '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
    '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
    '114131', '311141', '411131', '211412', '211214', '211232', '2331112'];

  function code128Values(text) {
    const s = String(text == null ? '' : text).split('').map(ch => {
      const c = ch.charCodeAt(0); return c >= 32 && c <= 126 ? ch : '?';
    }).join('');
    if (!s.length) return null;
    const isD = i => i < s.length && s.charCodeAt(i) >= 48 && s.charCodeAt(i) <= 57;
    const run = i => { let j = i; while (isD(j)) j++; return j - i; };
    const vals = [];
    let i = 0, set;
    const r0 = run(0);
    if (r0 >= 4 || (r0 === s.length && r0 >= 2 && r0 % 2 === 0)) { set = 'C'; vals.push(105); }
    else { set = 'B'; vals.push(104); }
    while (i < s.length) {
      if (set === 'C') {
        if (run(i) >= 2) { vals.push(parseInt(s.substr(i, 2), 10)); i += 2; continue; }
        vals.push(100); set = 'B'; continue;
      }
      const r = run(i);
      if (r >= 6 || (r >= 4 && i + r === s.length)) {
        if (r % 2 === 1) { vals.push(s.charCodeAt(i) - 32); i++; }
        vals.push(99); set = 'C'; continue;
      }
      vals.push(s.charCodeAt(i) - 32); i++;
    }
    let sum = vals[0];
    for (let k = 1; k < vals.length; k++) sum += vals[k] * k;
    vals.push(sum % 103);
    return { text: s, values: vals };
  }

  // Returns a string of '1' (bar) and '0' (space) modules, without quiet zones.
  function code128Modules(text) {
    const enc = code128Values(text);
    if (!enc) return null;
    let out = '';
    for (const v of enc.values.concat([106])) {
      const p = C128[v];
      for (let k = 0; k < p.length; k++) out += (k % 2 === 0 ? '1' : '0').repeat(+p[k]);
    }
    return { text: enc.text, modules: out };
  }

  /* ---------- QR ---------- */

  function qrMatrix(qrlib, text, ecc) {
    if (qrlib.stringToBytesFuncs && qrlib.stringToBytesFuncs['UTF-8']) qrlib.stringToBytes = qrlib.stringToBytesFuncs['UTF-8'];
    const q = qrlib(0, ecc || 'M');
    q.addData(text, 'Byte');
    q.make();
    const n = q.getModuleCount();
    return { n, dark: (r, c) => q.isDark(r, c) };
  }

  /* ---------- text layout ---------- */

  // measure(text, sizePt) -> width in points. Returns positions in points relative to the field's top-left corner.
  function layoutText(text, f, measure) {
    let str = String(text == null ? '' : text);
    if (f.upper) str = str.toUpperCase();
    const lines = str.split(/\r?\n/);
    const pad = num(f.pad, 0) * PT;
    const boxW = num(f.w, 10) * PT, boxH = num(f.h, 5) * PT;
    const lh = num(f.lineHeight, 1.15);
    let size = num(f.size, 10);
    const blockH = s => (lines.length - 1) * s * lh + s;
    const fits = s => blockH(s) <= boxH + 0.01 && lines.every(l => measure(l, s) <= boxW - 2 * pad + 0.01);
    if (f.shrink) {
      const min = Math.max(1, num(f.minSize, 4));
      while (size > min && !fits(size)) size = Math.max(min, Math.round((size - 0.25) * 100) / 100);
    }
    const cap = size * 0.716;
    const bh = (lines.length - 1) * size * lh + cap;
    let top;
    if (f.valign === 'top') top = 0 + (size - cap) * 0.2;
    else if (f.valign === 'bottom') top = boxH - bh - size * 0.22;
    else top = (boxH - bh) / 2;
    const out = lines.map((l, i) => {
      const w = measure(l, size);
      let x = pad;
      if (f.align === 'center') x = (boxW - w) / 2;
      else if (f.align === 'right') x = boxW - pad - w;
      return { text: l, x, baseline: top + cap + i * size * lh, width: w };
    });
    return { size, lines: out, overflow: !fits(size) };
  }

  /* ---------- card drawing operations ---------- */

  // Builds a list of primitive drawing ops for one side of one card.
  // ops are in points, relative to the card's trim top-left. fonts: {measure, sanitize}
  function cardOps(fields, side, item, fonts, qrlib) {
    const ops = [], errors = [];
    for (const f of fields) {
      if ((f.side || 'front') !== side || f.hidden) continue;
      const X = num(f.x, 0) * PT, Y = num(f.y, 0) * PT, W = num(f.w, 10) * PT, H = num(f.h, 5) * PT;
      if (f.bg) ops.push({ op: 'rect', x: X, y: Y, w: W, h: H, color: f.bg });
      if (f.type === 'text' || f.type === 'serial') {
        const font = f.font || 'lib';
        const raw = fillTemplate(f.type === 'serial' && !f.value ? '{SERIAL}' : f.value, item);
        const txt = fonts.sanitize(font, f.upper ? raw.toUpperCase() : raw);
        const lay = layoutText(txt, Object.assign({}, f, { upper: false }), (t, s) => fonts.measure(font, t, s));
        for (const l of lay.lines) if (l.text) ops.push({ op: 'text', text: l.text, x: X + l.x, y: Y + l.baseline, size: lay.size, font, color: f.color || '#000000' });
        if (lay.overflow) errors.push({ field: f.id, msg: 'Text does not fit' });
      } else if (f.type === 'qr') {
        const content = qrContent(f, item);
        if (!content) continue;
        let m;
        try { m = qrMatrix(qrlib, content, f.ecc); } catch (e) {
          errors.push({ field: f.id, msg: 'QR data too long' });
          ops.push({ op: 'error', x: X, y: Y, w: W, h: H, msg: 'QR too long' });
          continue;
        }
        const quiet = clamp(int(f.quiet, 2), 0, 8);
        const S = Math.min(W, H), total = m.n + 2 * quiet, mod = S / total;
        const ox = X + (f.align === 'center' ? (W - S) / 2 : f.align === 'right' ? W - S : 0);
        const oy = Y + (f.valign === 'middle' ? (H - S) / 2 : f.valign === 'bottom' ? H - S : 0);
        for (let r = 0; r < m.n; r++) {
          let c = 0;
          while (c < m.n) {
            if (!m.dark(r, c)) { c++; continue; }
            let e = c; while (e < m.n && m.dark(r, e)) e++;
            ops.push({ op: 'rect', x: ox + (quiet + c) * mod, y: oy + (quiet + r) * mod, w: (e - c) * mod, h: mod, color: f.color || '#000000', qr: true });
            c = e;
          }
        }
      } else if (f.type === 'barcode') {
        const value = fillTemplate(f.value, item);
        const bc = code128Modules(value);
        if (!bc) continue;
        const quiet = f.quiet === false ? 0 : 10;
        const total = bc.modules.length + 2 * quiet;
        const mw = W / total;
        const ts = num(f.textSize, 7);
        const textFont = f.font || 'lib';
        const showText = f.showText !== false;
        const barH = Math.max(1, H - (showText ? ts * 1.2 : 0));
        let i = 0;
        while (i < bc.modules.length) {
          if (bc.modules[i] !== '1') { i++; continue; }
          let e = i; while (e < bc.modules.length && bc.modules[e] === '1') e++;
          ops.push({ op: 'rect', x: X + (quiet + i) * mw, y: Y, w: (e - i) * mw, h: barH, color: f.color || '#000000', bar: true });
          i = e;
        }
        if (showText) {
          const t = fonts.sanitize(textFont, bc.text);
          const w = fonts.measure(textFont, t, ts);
          ops.push({ op: 'text', text: t, x: X + (W - w) / 2, y: Y + H - ts * 0.18, size: ts, font: textFont, color: f.color || '#000000' });
        }
        if (mw < 0.25 * PT * 0.5) errors.push({ field: f.id, msg: 'Barcode bars very thin; make the box wider' });
      }
    }
    return { ops, errors };
  }

  /* ---------- sheet layout ---------- */

  function orientedSheet(sheet) {
    let w = num(sheet.w, 304.8), h = num(sheet.h, 457.2);
    const lo = Math.min(w, h), hi = Math.max(w, h);
    if (sheet.orient === 'landscape') return { w: hi, h: lo };
    if (sheet.orient === 'portrait') return { w: lo, h: hi };
    return { w, h };
  }

  function layoutFor(W, H, sheet, card) {
    const m = Math.max(0, num(sheet.margin, 10));
    const gx = Math.max(0, num(sheet.gapX, 4)), gy = Math.max(0, num(sheet.gapY, 4));
    const cw = num(card.w, 88.9), ch = num(card.h, 50.8);
    const fitCols = Math.max(0, Math.floor((W - 2 * m + gx) / (cw + gx) + 1e-9));
    const fitRows = Math.max(0, Math.floor((H - 2 * m + gy) / (ch + gy) + 1e-9));
    const cols = int(sheet.cols, 0) > 0 ? int(sheet.cols, 0) : fitCols;
    const rows = int(sheet.rows, 0) > 0 ? int(sheet.rows, 0) : fitRows;
    const blockW = cols * cw + Math.max(0, cols - 1) * gx;
    const blockH = rows * ch + Math.max(0, rows - 1) * gy;
    const x0 = (W - blockW) / 2, y0 = (H - blockH) / 2;
    const cells = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) cells.push({ r, c, x: x0 + c * (cw + gx), y: y0 + r * (ch + gy) });
    const fits = cols > 0 && rows > 0 && blockW <= W - 2 * m + 1e-6 && blockH <= H - 2 * m + 1e-6;
    return { W, H, cols, rows, perSheet: cols * rows, cells, cw, ch, gx, gy, margin: m, x0, y0, blockW, blockH, fits };
  }

  function computeLayout(sheet, card) {
    if (sheet.orient === 'auto') {
      const w = num(sheet.w, 304.8), h = num(sheet.h, 457.2);
      const p = layoutFor(Math.min(w, h), Math.max(w, h), sheet, card);
      const l = layoutFor(Math.max(w, h), Math.min(w, h), sheet, card);
      const pick = l.perSheet > p.perSheet ? l : p;
      pick.orient = pick === l ? 'landscape' : 'portrait';
      return pick;
    }
    const o = orientedSheet(sheet);
    const lay = layoutFor(o.w, o.h, sheet, card);
    lay.orient = o.w > o.h ? 'landscape' : 'portrait';
    return lay;
  }

  // Which card (index into items) sits at cell p of sheet s.
  function recordAt(order, s, p, perSheet, sheets, total) {
    const k = order === 'normal' ? s * perSheet + p : p * sheets + s;
    return k < total ? k : null;
  }

  function sheetCount(total, perSheet) { return perSheet > 0 ? Math.max(1, Math.ceil(total / perSheet)) : 0; }

  // Where the back of the card at front cell p lands on the back sheet.
  function backCell(p, layout, turn) {
    const r = Math.floor(p / layout.cols), c = p % layout.cols;
    if (turn === 'tb') return (layout.rows - 1 - r) * layout.cols + c;
    if (turn === 'none') return p;
    return r * layout.cols + (layout.cols - 1 - c);
  }

  // Inverse map: for back cell q, which front cell is behind it.
  function frontCellForBack(q, layout, turn) {
    for (let p = 0; p < layout.perSheet; p++) if (backCell(p, layout, turn) === q) return p;
    return q;
  }

  // Crop mark line segments in mm (sheet coords, top-left origin).
  function cropMarks(layout, len, off) {
    const L = num(len, 5), O = num(off, 2);
    const xs = [], ys = [];
    for (let c = 0; c < layout.cols; c++) { const x = layout.x0 + c * (layout.cw + layout.gx); xs.push(x, x + layout.cw); }
    for (let r = 0; r < layout.rows; r++) { const y = layout.y0 + r * (layout.ch + layout.gy); ys.push(y, y + layout.ch); }
    const ux = [...new Set(xs.map(v => Math.round(v * 1000) / 1000))];
    const uy = [...new Set(ys.map(v => Math.round(v * 1000) / 1000))];
    const top = layout.y0, bot = layout.y0 + layout.blockH, left = layout.x0, right = layout.x0 + layout.blockW;
    const segs = [];
    for (const x of ux) { segs.push([x, top - O, x, top - O - L]); segs.push([x, bot + O, x, bot + O + L]); }
    for (const y of uy) { segs.push([left - O, y, left - O - L, y]); segs.push([right + O, y, right + O + L, y]); }
    return segs;
  }

  /* ---------- fonts for PDF building and measuring ---------- */

  // defs: [{key, std} | {key, bytes}]. Returns {measure, sanitize, pdf(key)}.
  async function makeFontbook(PDFLib, doc, defs) {
    const pdfFonts = {}, charsets = {};
    for (const d of defs) {
      try {
        pdfFonts[d.key] = d.std ? await doc.embedFont(PDFLib.StandardFonts[d.std]) : await doc.embedFont(d.bytes, { subset: true });
        charsets[d.key] = new Set(pdfFonts[d.key].getCharacterSet());
      } catch (e) { /* missing font: falls back to Helvetica */ }
    }
    if (!pdfFonts.helv) { pdfFonts.helv = await doc.embedFont(PDFLib.StandardFonts.Helvetica); charsets.helv = new Set(pdfFonts.helv.getCharacterSet()); }
    const pick = k => (pdfFonts[k] ? k : 'helv');
    return {
      keys: () => Object.keys(pdfFonts),
      pdf: k => pdfFonts[pick(k)],
      measure: (k, text, size) => { try { return pdfFonts[pick(k)].widthOfTextAtSize(text, size); } catch (e) { return text.length * size * 0.55; } },
      sanitize: (k, text) => {
        const cs = charsets[pick(k)];
        let out = '';
        for (const ch of String(text)) out += cs.has(ch.codePointAt(0)) ? ch : (ch === '\t' ? ' ' : '?');
        return out;
      }
    };
  }

  /* ---------- PDF painting ---------- */

  function makeColor(PDFLib, hex, cmyk) {
    const [r, g, b] = hexToRgb01(hex);
    if (cmyk) { const c = rgbToCmyk(r, g, b); return PDFLib.cmyk(c[0], c[1], c[2], c[3]); }
    return PDFLib.rgb(r, g, b);
  }

  function paintOps(PDFLib, page, ops, fonts, oxPt, topPt, cmyk) {
    const cache = {};
    const col = h => cache[h] || (cache[h] = makeColor(PDFLib, h, cmyk));
    for (const o of ops) {
      if (o.op === 'rect') page.drawRectangle({ x: oxPt + o.x, y: topPt - o.y - o.h, width: o.w, height: o.h, color: col(o.color), borderWidth: 0 });
      else if (o.op === 'text') page.drawText(o.text, { x: oxPt + o.x, y: topPt - o.y, size: o.size, font: fonts.pdf(o.font), color: col(o.color) });
    }
  }

  async function embedSide(PDFLib, doc, src) {
    if (!src || !src.bytes || src.type === 'none') return null;
    if (src.type === 'pdf') {
      const srcDoc = await PDFLib.PDFDocument.load(src.bytes, { ignoreEncryption: true });
      const page = srcDoc.getPage(src.pageIndex || 0);
      const box = page.getCropBox();
      const emb = await doc.embedPage(page, { left: box.x, bottom: box.y, right: box.x + box.width, top: box.y + box.height });
      return { kind: 'pdf', emb };
    }
    const b = src.bytes;
    const isPng = b[0] === 0x89 && b[1] === 0x50;
    const img = isPng ? await doc.embedPng(b) : await doc.embedJpg(b);
    return { kind: 'img', img };
  }

  function drawTemplate(page, tpl, xPt, yPt, wPt, hPt) {
    if (!tpl) return;
    if (tpl.kind === 'pdf') page.drawPage(tpl.emb, { x: xPt, y: yPt, width: wPt, height: hPt });
    else page.drawImage(tpl.img, { x: xPt, y: yPt, width: wPt, height: hPt });
  }

  // The set of font keys a job's fields use.
  function usedFontKeys(job) {
    const s = new Set(['helv']);
    for (const f of job.fields || []) if (f.type !== 'qr') s.add(f.font || 'lib');
    if (job.sheet && job.sheet.slug) s.add('helv');
    return [...s];
  }

  /*
    Build the print PDF.
    job: plain job config with data.rows filled in.
    env: { PDFLib, qrcode, fontkit, templates: {front:{type,bytes,pageIndex}, back:{...}}, fontBytes: {key: Uint8Array} }
  */
  async function buildPdf(job, env, onProgress) {
    const { PDFLib, qrcode: qrlib } = env;
    const doc = await PDFLib.PDFDocument.create();
    if (env.fontkit) doc.registerFontkit(env.fontkit);
    doc.setTitle(job.name || 'VDP job');
    doc.setCreator('VDP Studio');
    doc.setProducer('VDP Studio (pdf-lib)');

    const defs = usedFontKeys(job).map(k => {
      const d = FONT_DEFS.find(x => x.key === k);
      if (d && d.std) return { key: k, std: d.std };
      const bytes = env.fontBytes && env.fontBytes[k];
      return bytes ? { key: k, bytes } : null;
    }).filter(Boolean);
    const fonts = await makeFontbook(PDFLib, doc, defs);

    const duplex = !!job.duplex;
    const front = await embedSide(PDFLib, doc, env.templates.front);
    const back = duplex ? await embedSide(PDFLib, doc, env.templates.back) : null;

    const items = jobItems(job);
    const out = job.output || {};
    const cmyk = out.cmyk !== false;
    const errors = [];

    const card = job.card;
    const bleed = Math.max(0, num(card.bleed, 0));
    const cw = num(card.w, 88.9), ch = num(card.h, 50.8);

    const drawCard = (page, side, tpl, item, xMM, yMM, Hmm, dx, dy) => {
      const x = (xMM + (dx || 0)), y = (yMM + (dy || 0));
      drawTemplate(page, tpl, (x - bleed) * PT, (Hmm - y - ch - bleed) * PT, (cw + 2 * bleed) * PT, (ch + 2 * bleed) * PT);
      const res = cardOps(job.fields || [], side, item, fonts, qrlib);
      for (const e of res.errors) errors.push(Object.assign({ seq: item.seq }, e));
      paintOps(PDFLib, page, res.ops, fonts, x * PT, (Hmm - y) * PT, cmyk);
    };

    const sides = out.pages || 'interleave';

    if (out.mode === 'single') {
      // One card per page, trim size plus bleed: for proofs and digital presses that impose themselves.
      const pw = (cw + 2 * bleed), ph = (ch + 2 * bleed);
      for (let k = 0; k < items.length; k++) {
        if (sides !== 'backs') {
          const pg = doc.addPage([pw * PT, ph * PT]);
          drawCard(pg, 'front', front, items[k], bleed, bleed, ph);
        }
        if (duplex && sides !== 'fronts') {
          const pg = doc.addPage([pw * PT, ph * PT]);
          drawCard(pg, 'back', back, items[k], bleed, bleed, ph);
        }
        if (onProgress && k % 20 === 0) await onProgress(k / items.length);
      }
      const bytes = await doc.save();
      return { bytes, pages: doc.getPageCount(), errors, items: items.length };
    }

    const sheet = job.sheet;
    const lay = computeLayout(sheet, card);
    if (!lay.perSheet) throw new Error('The card does not fit on the sheet. Make the sheet bigger or the margins smaller.');
    const S = sheetCount(items.length, lay.perSheet);
    const order = sheet.order === 'normal' ? 'normal' : 'cutstack';
    const marks = sheet.crop !== false ? cropMarks(lay, sheet.markLen, sheet.markOff) : [];
    const markColor = cmyk ? PDFLib.cmyk(1, 1, 1, 1) : PDFLib.rgb(0, 0, 0); // registration
    const W = lay.W, H = lay.H;

    const addSheet = (s, side) => {
      const page = doc.addPage([W * PT, H * PT]);
      for (let p = 0; p < lay.perSheet; p++) {
        if (side === 'front') {
          const k = recordAt(order, s, p, lay.perSheet, S, items.length);
          if (k == null) continue;
          const c = lay.cells[p];
          drawCard(page, 'front', front, items[k], c.x, c.y, H);
        } else {
          const q = backCell(p, lay, sheet.turn || 'lr');
          const k = recordAt(order, s, p, lay.perSheet, S, items.length);
          if (k == null) continue;
          const c = lay.cells[q];
          drawCard(page, 'back', back, items[k], c.x, c.y, H, num(sheet.backDX, 0), num(sheet.backDY, 0));
        }
      }
      for (const sg of marks) {
        const ddx = side === 'back' ? num(sheet.backDX, 0) : 0, ddy = side === 'back' ? num(sheet.backDY, 0) : 0;
        page.drawLine({ start: { x: (sg[0] + ddx) * PT, y: (H - sg[1] - ddy) * PT }, end: { x: (sg[2] + ddx) * PT, y: (H - sg[3] - ddy) * PT }, thickness: 0.25, color: markColor });
      }
      if (sheet.slug) {
        const first = order === 'normal' ? s * lay.perSheet + 1 : s + 1;
        const txt = fonts.sanitize('helv', (job.name || 'VDP job') + '  ·  sheet ' + (s + 1) + ' of ' + S + '  ·  ' + side +
          '  ·  ' + items.length + ' cards, ' + lay.perSheet + ' per sheet  ·  ' + (order === 'normal' ? 'normal order' : 'cut and stack') +
          (order === 'normal' ? '' : '  ·  first card ' + first));
        // Bottom margin, below the crop marks. Skipped when there is no room.
        const room = H - (lay.y0 + lay.blockH) - (sheet.crop !== false ? num(sheet.markOff, 2) + num(sheet.markLen, 5) : 0);
        if (room >= 3.4) page.drawText(txt, { x: lay.x0 * PT, y: 1.6 * PT, size: 5, font: fonts.pdf('helv'), color: markColor });
      }
    };

    for (let s = 0; s < S; s++) {
      if (sides !== 'backs' && sides !== 'separate') addSheet(s, 'front');
      if (duplex && (sides === 'interleave' || sides === 'backs')) addSheet(s, 'back');
      if (sides === 'separate') addSheet(s, 'front');
      if (onProgress) await onProgress((s + 1) / S);
    }
    if (duplex && sides === 'separate') for (let s = 0; s < S; s++) addSheet(s, 'back');

    const bytes = await doc.save();
    return { bytes, pages: doc.getPageCount(), sheets: S, perSheet: lay.perSheet, layout: lay, errors, items: items.length };
  }

  const api = {
    PT, SHEET_PRESETS, CARD_PRESETS, FONT_DEFS,
    num, int, clamp, hexToRgb01, rgbToCmyk,
    lookup, fillTemplate, unknownTokens, serialValue, jobItems, vcardText, qrContent,
    code128Values, code128Modules, C128, qrMatrix,
    layoutText, cardOps,
    computeLayout, recordAt, sheetCount, backCell, frontCellForBack, cropMarks,
    makeFontbook, buildPdf, usedFontKeys, makeColor
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VDPCore = api;
})(typeof self !== 'undefined' ? self : this);
