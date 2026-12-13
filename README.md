# PDF Compressor

A free PDF compressor from **Tools By JRN**. It runs completely in the browser, so your file is never uploaded anywhere.

Redesigned in the Tools By JRN style: cream and orange theme, light and dark modes, Manrope and Inter fonts, installable as an app.

## Features

- Compress PDFs up to **50 MB**
- Presets: **Light**, **Medium** (recommended), **Strong**
- **Size limit mode**: type the maximum size a website allows and the tool picks the best quality that fits
- Size preview before compressing, real before and after sizes after
- Drag and drop or click to choose a file
- Light and dark theme, works offline after first visit

## Files

```
index.html
manifest.json
sw.js
icon-192.png  icon-512.png  icon-maskable-512.png
css/styles.css
js/app.js
```

No build step. Open `index.html` through any static server, or deploy the folder to Vercel or GitHub Pages.

## How it works

1. The PDF is opened with pdf.js.
2. Each page is drawn on a canvas at a chosen dpi and saved as a JPEG.
3. The pages are rebuilt into a new PDF with jsPDF.

Settings (`MAX_SIZE`, `STEPS`, `PRESETS`, `SAFETY`) are at the top of `js/app.js`.

## Limitations

- Pages become images, so text in the compressed PDF cannot be selected or searched.
- Password-protected or damaged PDFs cannot be compressed.
- Very strict limits on long documents may not be reachable.

Made by Jony Roy as part of [Tools By JRN](https://toolsbyjrn.vercel.app).
