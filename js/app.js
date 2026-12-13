/* ============================================================
   PDF Compressor | Tools By JRN
   Compression logic is unchanged from the original tool.
   ============================================================ */

pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

const MAX_SIZE = 50 * 1024 * 1024; // 50 MB upload limit

// Quality ladder, best to smallest. dpi = render resolution, quality = JPEG quality.
const STEPS = [
  { dpi: 220, quality: 0.90 },
  { dpi: 200, quality: 0.85 },
  { dpi: 180, quality: 0.80 },
  { dpi: 160, quality: 0.75 },
  { dpi: 140, quality: 0.70 },
  { dpi: 120, quality: 0.62 },
  { dpi: 100, quality: 0.55 },
  { dpi: 85,  quality: 0.48 },
  { dpi: 70,  quality: 0.42 },
  { dpi: 55,  quality: 0.35 }
];
// Which ladder step each preset button uses
const PRESETS = { low: 1, med: 3, high: 5 };
const SAFETY = 0.92; // aim a little under the target so the real result fits

const $ = id => document.getElementById(id);
const drop = $('drop'), fileInput = $('fileInput');
let currentFile = null;
let resultBlob = null;

// Sampled pages + per-step size estimates for the current file
let samples = [];
let totalPages = 0;
let stepEst = [];
let estToken = 0;

/* ---------- Helpers ---------- */
function fmt(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(1) + ' KB';
  return (bytes / 1048576).toFixed(2) + ' MB';
}

function showError(msg) {
  const e = $('error');
  e.textContent = msg;
  e.hidden = !msg;
}
function selectedKey() { return document.querySelector('input[name="level"]:checked').value; }

// Returns null (no limit), NaN (invalid input), or the target in bytes
function getTarget() {
  if (!$('useTarget').checked) return null;
  const v = parseFloat($('targetVal').value);
  if (!(v > 0)) return NaN;
  return Math.round(v * ($('targetUnit').value === 'KB' ? 1024 : 1048576));
}

// First ladder step whose estimate fits under the target (or the smallest step)
function pickStep(target) {
  for (let i = 0; i < STEPS.length; i++) {
    if (stepEst[i] != null && stepEst[i] <= target * SAFETY) return i;
  }
  return STEPS.length - 1;
}

// Render one page to a JPEG data URL at the given step
async function renderPage(page, step) {
  const base = page.getViewport({ scale: 1 });             // size in points
  const vp = page.getViewport({ scale: step.dpi / 72 });   // render size
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  const img = canvas.toDataURL('image/jpeg', step.quality);
  canvas.width = canvas.height = 0; // free memory
  return { img, base };
}

// Estimate the output size for one ladder step from the sampled pages
function estimateStep(step) {
  let bytes = 0;
  for (const s of samples) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(s.w * step.dpi / 72));
    c.height = Math.max(1, Math.round(s.h * step.dpi / 72));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(s.canvas, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', step.quality);
    bytes += Math.round((url.length - 23) * 0.75); // base64 length to bytes
    c.width = c.height = 0;
  }
  return Math.round(bytes / samples.length * totalPages) + 1500;
}

function updateLevelLabels() {
  Object.keys(PRESETS).forEach(k => {
    const v = stepEst[PRESETS[k]];
    $('est-' + k).textContent = !currentFile ? '' : (v == null ? 'Estimating...' : '~' + fmt(v));
  });
}

function setSaved(text, warn) {
  return { text, cls: 'saved' + (warn ? ' warn' : '') };
}

function updatePreview() {
  if (!currentFile) { $('preview').hidden = true; return; }
  $('preview').hidden = false;
  $('pvBefore').textContent = fmt(currentFile.size);
  const s = $('pvSaved');
  const target = getTarget();

  if (Number.isNaN(target)) {
    $('pvAfter').textContent = '-';
    s.textContent = 'Enter the size limit you need.';
    s.className = 'saved warn';
    return;
  }
  if (!stepEst.length) {
    $('pvAfter').textContent = 'Estimating...';
    s.textContent = '';
    s.className = 'saved';
    return;
  }

  if (target === null) {
    const est = stepEst[PRESETS[selectedKey()]];
    $('pvAfter').textContent = '~' + fmt(est);
    const saved = 1 - est / currentFile.size;
    if (saved > 0.02) {
      s.textContent = 'About ' + Math.round(saved * 100) + '% smaller';
      s.className = 'saved';
    } else {
      s.textContent = 'This level may not make the file smaller. Try a stronger level.';
      s.className = 'saved warn';
    }
    return;
  }

  // Size limit mode
  const i = pickStep(target);
  const est = stepEst[i];
  $('pvAfter').textContent = '~' + fmt(est);
  if (est <= target * SAFETY) {
    s.textContent = currentFile.size <= target
      ? 'Your file is already under ' + fmt(target) + '. You can still compress it.'
      : 'Should fit under ' + fmt(target);
    s.className = 'saved';
  } else {
    s.textContent = 'Even the strongest setting is about ' + fmt(est) + ', so it may not fit under ' + fmt(target) + '. We will make it as small as possible.';
    s.className = 'saved warn';
  }
}

// Render a few sample pages once, then estimate every ladder step quickly
async function analyze(file) {
  const token = ++estToken;
  samples.forEach(s => { s.canvas.width = s.canvas.height = 0; });
  samples = [];
  stepEst = [];
  totalPages = 0;
  updateLevelLabels();
  updatePreview();
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    const pdf = await pdfjsLib.getDocument({ data }).promise;
    const total = pdf.numPages;
    const n = Math.min(3, total);
    const pages = n === 1 ? [1] :
      [...new Set(Array.from({ length: n }, (_, i) => Math.round(1 + i * (total - 1) / (n - 1))))];
    const found = [];
    for (const p of pages) {
      const page = await pdf.getPage(p);
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: STEPS[0].dpi / 72 });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(vp.width);
      canvas.height = Math.floor(vp.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      found.push({ canvas, w: base.width, h: base.height });
      page.cleanup();
    }
    if (token !== estToken) { found.forEach(s => { s.canvas.width = s.canvas.height = 0; }); return; }
    samples = found;
    totalPages = total;
    stepEst = STEPS.map(estimateStep);
    updateLevelLabels();
    updatePreview();
  } catch (err) {
    if (token !== estToken) return;
    console.error(err);
    Object.keys(PRESETS).forEach(k => { $('est-' + k).textContent = ''; });
    $('pvAfter').textContent = 'Unknown';
    $('pvSaved').textContent = '';
  }
}

function setFile(file) {
  showError('');
  $('result').hidden = true;
  if (!file) return;
  if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
    showError('Please choose a PDF file.');
    return;
  }
  if (file.size > MAX_SIZE) {
    showError('This file is ' + fmt(file.size) + '. The limit is 50 MB, please choose a smaller PDF.');
    return;
  }
  currentFile = file;
  $('fileName').textContent = file.name;
  $('fileSize').textContent = fmt(file.size);
  drop.hidden = true;
  $('fileInfo').hidden = false;
  $('compressBtn').disabled = false;
  updatePreview();
  analyze(file);
}

/* ---------- Size limit controls ---------- */
function syncChips() {
  const v = $('targetVal').value, u = $('targetUnit').value;
  document.querySelectorAll('.chip').forEach(c => {
    const on = c.dataset.v === String(v) && c.dataset.u === u;
    c.classList.toggle('active', on);
    c.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

function syncTargetUI() {
  const on = $('useTarget').checked;
  $('limitBox').hidden = !on;
  $('levels').classList.toggle('off', on);
  $('levelTitle').textContent = on ? 'Compression level (not used with a size limit)' : 'Compression level';
  updatePreview();
}
$('useTarget').addEventListener('change', syncTargetUI);
$('targetVal').addEventListener('input', () => { syncChips(); updatePreview(); });
$('targetUnit').addEventListener('change', () => { syncChips(); updatePreview(); });
document.querySelectorAll('.chip').forEach(c => c.addEventListener('click', () => {
  $('targetVal').value = c.dataset.v;
  $('targetUnit').value = c.dataset.u;
  syncChips();
  updatePreview();
}));
document.querySelectorAll('input[name="level"]').forEach(r => r.addEventListener('change', updatePreview));

/* ---------- File picking ---------- */
drop.addEventListener('click', () => fileInput.click());
drop.addEventListener('keydown', e => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
});
$('changeBtn').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', e => { setFile(e.target.files[0]); fileInput.value = ''; });
['dragover', 'dragenter'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, e => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', e => setFile(e.dataTransfer.files[0]));

/* ---------- Compression ---------- */
// Compress the whole document with one ladder step, returns a Blob
async function compressWith(pdf, step, label) {
  const total = pdf.numPages;
  const { jsPDF } = window.jspdf;
  let doc = null;
  for (let i = 1; i <= total; i++) {
    $('progressText').textContent = label + 'Compressing page ' + i + ' of ' + total + '...';
    const page = await pdf.getPage(i);
    const { img, base } = await renderPage(page, step);
    const orient = base.width > base.height ? 'l' : 'p';
    if (!doc) {
      doc = new jsPDF({ orientation: orient, unit: 'pt', format: [base.width, base.height], compress: true });
    } else {
      doc.addPage([base.width, base.height], orient);
    }
    doc.addImage(img, 'JPEG', 0, 0, base.width, base.height, undefined, 'FAST');
    page.cleanup();
    $('barFill').style.width = Math.round((i / total) * 100) + '%';
  }
  return doc.output('blob');
}

function setWorking(on) {
  const b = $('compressBtn');
  b.disabled = on;
  b.classList.toggle('working', on);
  $('compressLabel').textContent = on ? 'Compressing...' : 'Compress PDF';
}

$('compressBtn').addEventListener('click', async () => {
  if (!currentFile) return;
  const target = getTarget();
  if (Number.isNaN(target)) { showError('Please enter the size limit you need.'); return; }

  showError('');
  $('result').hidden = true;
  setWorking(true);
  $('progress').hidden = false;
  $('barFill').style.width = '0%';

  try {
    const data = new Uint8Array(await currentFile.arrayBuffer());
    const pdf = await pdfjsLib.getDocument({ data }).promise;
    let blob;

    if (target === null) {
      blob = await compressWith(pdf, STEPS[PRESETS[selectedKey()]], '');
    } else {
      // Start at the best step expected to fit, then go smaller if the real result is still too big
      let i = stepEst.length ? pickStep(target) : Math.floor(STEPS.length / 2);
      let attempt = 1;
      while (true) {
        $('barFill').style.width = '0%';
        blob = await compressWith(pdf, STEPS[i], attempt > 1 ? 'Retrying smaller (attempt ' + attempt + '). ' : '');
        if (blob.size <= target || i >= STEPS.length - 1 || attempt >= 5) break;
        i = Math.min(STEPS.length - 1, i + (blob.size / target > 1.5 ? 2 : 1));
        attempt++;
      }
    }

    resultBlob = blob;
    $('beforeSize').textContent = fmt(currentFile.size);
    $('afterSize').textContent = fmt(blob.size);
    const s = $('savedText');
    const saved = 1 - blob.size / currentFile.size;

    if (target !== null) {
      if (blob.size <= target) {
        s.textContent = 'Under your ' + fmt(target) + ' limit';
        s.className = 'saved';
      } else {
        s.textContent = 'This is the smallest we could make it, but it is still over ' + fmt(target) + '. Try splitting the PDF into two parts.';
        s.className = 'saved warn';
      }
      if (blob.size >= currentFile.size && currentFile.size <= target) {
        s.textContent = 'Your original is already under ' + fmt(target) + '. You can upload it as it is.';
        s.className = 'saved warn';
      }
    } else if (saved > 0) {
      s.textContent = 'You saved ' + Math.round(saved * 100) + '%';
      s.className = 'saved';
    } else {
      s.textContent = 'This PDF is already small. Try a stronger level, or keep your original.';
      s.className = 'saved warn';
    }
    $('result').hidden = false;
    $('result').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (err) {
    console.error(err);
    showError('Could not compress this file. It may be password-protected or damaged.');
  } finally {
    $('progress').hidden = true;
    setWorking(false);
  }
});

$('downloadBtn').addEventListener('click', () => {
  if (!resultBlob) return;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(resultBlob);
  a.download = currentFile.name.replace(/\.pdf$/i, '') + '-compressed.pdf';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});

/* ============================================================
   Site shell: theme, mobile menu, card entrance, PWA
   ============================================================ */
const THEME_KEY = 'pdfc-theme';
const themeMeta = document.querySelector('meta[name="theme-color"]');
function syncThemeColor() {
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  if (themeMeta) themeMeta.setAttribute('content', dark ? '#15130E' : '#FAF3E1');
}
syncThemeColor();
$('themeBtn').addEventListener('click', () => {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
  syncThemeColor();
});

const menuBtn = $('menuBtn'), mobileMenu = $('mobileMenu');
function setMenu(open) {
  mobileMenu.classList.toggle('open', open);
  menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  menuBtn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
}
menuBtn.addEventListener('click', () => setMenu(menuBtn.getAttribute('aria-expanded') !== 'true'));
mobileMenu.querySelectorAll('a').forEach(a => a.addEventListener('click', () => setMenu(false)));

// Staggered card entrance, 70ms apart, when the cards scroll into view
(function () {
  const cards = Array.from(document.querySelectorAll('.card'));
  function reveal() {
    cards.forEach((c, i) => setTimeout(() => c.classList.add('visible'), i * 70));
  }
  if ('IntersectionObserver' in window) {
    const grid = document.querySelector('.card-grid');
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { reveal(); io.disconnect(); }
    }, { threshold: 0.15 });
    io.observe(grid);
  } else {
    reveal();
  }
})();

// Service worker (offline backup)
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  });
}
