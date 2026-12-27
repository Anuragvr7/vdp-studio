/* Default job settings: the sample business card job shown when the app first opens. */
(function (root) {
  'use strict';
  let n = 0;
  const id = () => 'f' + Date.now().toString(36) + (n++).toString(36);

  function newField(type, over) {
    const base = { id: id(), side: 'front', type, x: 6, y: 6, w: 40, h: 6, bg: '', hidden: false };
    if (type === 'text') Object.assign(base, { name: 'Text', value: '{Name}', font: 'lib', size: 9, color: '#000000', align: 'left', valign: 'middle', shrink: true, minSize: 5, upper: false, lineHeight: 1.15, pad: 0 });
    if (type === 'serial') Object.assign(base, { name: 'Number', value: '{SERIAL}', font: 'lib', size: 7, color: '#000000', align: 'left', valign: 'middle', shrink: true, minSize: 4, upper: false, lineHeight: 1.15, pad: 0, w: 28, h: 4 });
    if (type === 'qr') Object.assign(base, { name: 'QR code', qrMode: 'vcard', value: 'https://example.com/{EmployeeID}', vcard: { name: '{Name}', org: '', title: '{Title}', phone: '{Phone}', email: '{Email}', url: '', address: '' }, ecc: 'M', color: '#000000', quiet: 1, align: 'left', valign: 'top', w: 20, h: 20, bg: '#ffffff' });
    if (type === 'barcode') Object.assign(base, { name: 'Barcode', value: '{EmployeeID}', showText: true, textSize: 6, font: 'lib', color: '#000000', quiet: true, w: 28, h: 11, bg: '#ffffff' });
    return Object.assign(base, over || {});
  }

  function defaultJob() {
    return {
      v: 1,
      name: 'Staff business cards',
      card: { w: 88.9, h: 50.8, bleed: 0, preset: 'us' },
      duplex: true,
      backSource: 'page2',
      data: { from: 1, to: 0, copies: 1, count: 48 },
      numbering: { prefix: 'No. ', start: 1, step: 1, digits: 4, suffix: '' },
      fields: [
        newField('text', { name: 'Name', value: '{Name}', font: 'lib-b', size: 12, x: 6, y: 12.6, w: 52, h: 6.6, bg: '#ffffff', minSize: 7, color: '#10223a' }),
        newField('text', { name: 'Job title', value: '{Title}', font: 'lib', size: 8, x: 6, y: 19.6, w: 52, h: 4.6, bg: '#ffffff', color: '#334155' }),
        newField('text', { name: 'Phone', value: 'T  {Phone}', font: 'lib', size: 7.5, x: 6, y: 28.4, w: 50, h: 4, bg: '#ffffff', color: '#10223a' }),
        newField('text', { name: 'Email', value: 'E  {Email}', font: 'lib', size: 7.5, x: 6, y: 32.9, w: 50, h: 4, bg: '#ffffff', color: '#10223a' }),
        newField('qr', { name: 'Contact QR', x: 62.6, y: 5.6, w: 21.8, h: 21.8, vcard: { name: '{Name}', org: 'Lotus Grid Studio', title: '{Title}', phone: '{Phone}', email: '{Email}', url: '', address: '' } }),
        newField('barcode', { name: 'Employee ID barcode', x: 59, y: 29.5, w: 26, h: 11.5 }),
        newField('serial', { name: 'Serial number', x: 6, y: 44.6, w: 30, h: 4.4, size: 6.5, color: '#ffffff' })
      ],
      sheet: { preset: '12x18', w: 304.8, h: 457.2, orient: 'auto', margin: 10, gapX: 4, gapY: 4, cols: 0, rows: 0, order: 'cutstack', turn: 'lr', backDX: 0, backDY: 0, crop: true, markLen: 5, markOff: 2, slug: true },
      output: { pages: 'interleave', cmyk: true, mode: 'sheet' }
    };
  }

  const api = { defaultJob, newField };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VDPDefaults = api;
})(typeof self !== 'undefined' ? self : this);
