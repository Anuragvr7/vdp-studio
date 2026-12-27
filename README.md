# VDP Studio

A free, browser-only variable data printing (VDP) and imposition tool, modelled on the workflow of DIGI FLOW VDP Work Station.

1. Load a card design (PDF, PNG or JPG). Page 2 of a PDF becomes the back.
2. Load a CSV. Columns become `{Column}` tokens. `{SERIAL}` uses the numbering settings; `{#}`, `{N}`, `{ROW}` also work.
3. Add text, QR (vCard or text/link), Code 128 barcode and number fields; drag them on the card.
4. Set the sheet (presets or custom), margin, gaps, crop marks, cut-and-stack or normal order, how the sheet turns for the back.
5. Export a print PDF (vector, fonts embedded, CMYK or RGB), or single cards one per page.

Files: index.html, app.js (editor), core.js (engine, also runs in Node), jobdefaults.js, samples.js, lib/ (open-source libraries and Liberation Sans fonts, SIL OFL).
Tests in tests/: build-test.js + check-pdf.py scan every QR and barcode in the exported PDFs.

## Run it
Open the live page, or serve this folder with any static web server (for example `npx serve .`) and open index.html. Opening index.html straight from disk (file://) blocks the font files in some browsers.

## Libraries
pdf-lib 1.17.1, pdf.js 3.11.174, Papa Parse 5.4.1, qrcode-generator 1.4.4, @pdf-lib/fontkit 1.1.1 (all MIT/Apache licensed), Liberation Sans fonts (SIL Open Font License, see lib/LICENSE-LiberationFonts.txt).
