"""Checks the PDFs that build-test.js made: every card's QR (vCard) and Code 128 barcode decode to the
right record, the serial number text is right, card order follows cut-and-stack or normal order,
empty cells are empty, and back sides land on the mirrored cell.
Run: python3 check-pdf.py <outdir>   (needs pypdfium2, pdfplumber, zxing-cpp, pillow)"""
import json, sys, os
import pypdfium2 as pdfium
import pdfplumber, zxingcpp

OUT = sys.argv[1] if len(sys.argv) > 1 else '/tmp'
S = json.load(open(os.path.join(OUT, 'summary.json')))
DPI = 400
mm2px = DPI / 25.4
problems = []

def record_at(order, s, p, per, sheets, total):
    k = s * per + p if order == 'normal' else p * sheets + s
    return k if k < total else None

def back_cell(p, cols, rows, turn):
    r, c = divmod(p, cols)
    if turn == 'tb': return (rows - 1 - r) * cols + c
    if turn == 'none': return p
    return r * cols + (cols - 1 - c)

def check_card(img, x, y, w, h, exp, words, label):
    crop = img.crop((int(x * mm2px), int(y * mm2px), int((x + w) * mm2px), int((y + h) * mm2px)))
    res = zxingcpp.read_barcodes(crop)
    qr = [r.text for r in res if r.format == zxingcpp.BarcodeFormat.QRCode]
    bc = [r.text for r in res if r.format == zxingcpp.BarcodeFormat.Code128]
    ok = True
    if not qr or exp['name'] not in qr[0] or exp['phone'] not in qr[0] or exp['email'] not in qr[0] or 'BEGIN:VCARD' not in qr[0]:
        problems.append(f'{label}: QR wrong {qr[:1]} for {exp["name"]}'); ok = False
    if bc != [exp['id']]:
        problems.append(f'{label}: barcode {bc} expected {exp["id"]}'); ok = False
    txt = ' '.join(wd['text'] for wd in words if x <= wd['x0'] / 72 * 25.4 <= x + w and y <= wd['top'] / 72 * 25.4 <= y + h)
    if exp['serial'] not in txt.replace('No. ', 'No. '):
        problems.append(f'{label}: serial {exp["serial"]} not in text'); ok = False
    if exp['name'].split()[0] not in txt:
        problems.append(f'{label}: name missing'); ok = False
    return ok

def words_of(page):
    # leave out the template's grey placeholder text, which sits under the variable fields
    grey = lambda c: c is not None and len(c) == 3 and abs(c[0] - 0.55) < 0.02
    return page.filter(lambda o: o.get('object_type') != 'char' or not grey(o.get('non_stroking_color'))).extract_words()

def is_blank(img, x, y, w, h):
    crop = img.crop((int(x * mm2px), int(y * mm2px), int((x + w) * mm2px), int((y + h) * mm2px))).convert('L')
    return min(crop.get_flattened_data()) > 245

def is_back(img, x, y, w, h):
    # sample back's dark background near the card's corner area
    px = img.getpixel((int((x + 3) * mm2px), int((y + 3) * mm2px)))
    return sum(px[:3]) < 200

counts = {}
for name, info in S.items():
    path = os.path.join(OUT, f'out-{name}.pdf')
    pdf = pdfium.PdfDocument(path)
    plumb = pdfplumber.open(path)
    exp = info['expected']
    n_ok = 0
    if info['job']['mode'] == 'single':
        for k, e in enumerate(exp):
            pi = k * 2
            img = pdf[pi].render(scale=DPI / 72).to_pil().convert('RGB')
            if check_card(img, 0, 0, 88.9, 50.8, e, words_of(plumb.pages[pi]), f'{name} p{pi+1}'): n_ok += 1
        counts[name] = f'{n_ok}/{len(exp)} cards ok, pages {len(pdf)}'
        continue
    L = info['layout']; per = info['perSheet']; sheets = info['sheets']; total = len(exp)
    order = info['job']['order']; turn = info['job']['turn']; pages = info['job']['pages']
    cw, ch = L['cw'], L['ch']
    seen = []
    for s in range(sheets):
        if pages == 'interleave': fi, bi = s * 2, s * 2 + 1
        else: fi, bi = s, sheets + s
        fimg = pdf[fi].render(scale=DPI / 72).to_pil().convert('RGB')
        words = words_of(plumb.pages[fi])
        bimg = pdf[bi].render(scale=DPI / 72).to_pil().convert('RGB')
        for p in range(per):
            k = record_at(order, s, p, per, sheets, total)
            x, y = L['cells'][p]
            q = back_cell(p, L['cols'], L['rows'], turn)
            bx, by = L['cells'][q]
            if k is None:
                if not is_blank(fimg, x, y, cw, ch): problems.append(f'{name} s{s+1} cell {p}: should be empty')
                if is_back(bimg, bx, by, cw, ch): problems.append(f'{name} s{s+1} back cell {q}: should be empty')
                continue
            if check_card(fimg, x, y, cw, ch, exp[k], words, f'{name} s{s+1} cell {p}'): n_ok += 1
            if not is_back(bimg, bx, by, cw, ch): problems.append(f'{name} s{s+1} back cell {q} missing back')
            seen.append((p, s, exp[k]['seq']))
    # stacking check: cut every sheet, keep stacks by position, put stack 0 on top of stack 1, ...
    stacked = [seq for p, s, seq in sorted(seen)]
    if order != 'normal' and stacked != sorted(stacked):
        problems.append(f'{name}: cut-and-stack order broken')
    if order == 'normal':
        bysheet = [seq for p, s, seq in sorted(seen, key=lambda t: (t[1], t[0]))]
        if bysheet != sorted(bysheet): problems.append(f'{name}: normal order broken')
    counts[name] = f'{n_ok}/{total} cards ok, {sheets} sheets x {per}, pages {len(pdf)}'

for k, v in counts.items(): print(k, '->', v)
print('PROBLEMS:', len(problems))
for p in problems[:30]: print(' ', p)
