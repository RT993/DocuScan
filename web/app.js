import { loadCv, getCv, blobToCanvas, detectQuad, processPage, makeTransparent, orderCorners } from './lib/pipeline.js';
import { recognise } from './lib/ocr.js';
import { buildPdf } from './lib/pdf.js';
import * as store from './lib/store.js';
import { runScanner, filterSettings, applyRotation, FILTERS } from './lib/scanner.js';
import { ICON, paintIcons } from './lib/icons.js';

const $ = id => document.getElementById(id);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()));

const state = {
  fronts: [],
  folder: null, libFolder: null, docs: [],
};
const list = () => state.fronts;

// ---------------------------------------------------------------- settings
const FIELDS = ['dpi', 'colorMode', 'paper', 'format', 'lang', 'quality'];
const CHECKS = { autoCrop: 'autoCrop', shadows: 'shadows', whiten: 'whiten', runOcr: 'runOcr', docOnly: 'docOnly', transparent: 'transparent' };

function readSettings() {
  const s = {};
  FIELDS.forEach(f => { s[f] = $(f).value; });
  s.dpi = +s.dpi; s.quality = Math.min(100, Math.max(40, +s.quality || 85));
  Object.entries(CHECKS).forEach(([k, id]) => { s[k] = $(id).checked; });
  s.password = $('password').value;
  return s;
}
function applySettings(s) {
  const m = { ...s };
  if (m.format && !['spdf', 'pdf', 'jpeg', 'png'].includes(m.format)) m.format = 'spdf';
  FIELDS.forEach(f => { if (m[f] !== undefined) $(f).value = m[f]; });
  Object.entries(CHECKS).forEach(([k, id]) => { if (m[k] !== undefined) $(id).checked = m[k]; });
  summary();
}
function summary() {
  const s = readSettings();
  const cm = { color: 'Colour', gray: 'Grayscale', bw: 'B&W' }[s.colorMode] || s.colorMode;
  const fm = { spdf: 'Searchable PDF', pdf: 'PDF', jpeg: 'JPEG', png: 'PNG' }[s.format] || s.format;
  $('optSummary').textContent = `${s.dpi} dpi · ${cm} · ${fm}`;
}
document.querySelectorAll('#options select,#options input').forEach(e => e.addEventListener('change', summary));

function renderPresets() {
  $('preset').innerHTML = '<option value="">Custom</option>' +
    store.getPresets().map((p, i) => `<option value="${i}">${esc(p.name)}</option>`).join('');
}
$('preset').onchange = () => {
  const p = store.getPresets()[+$('preset').value];
  if (p) applySettings(p.s);
};
$('savePreset').onclick = async () => {
  const name = await askText('Preset name');
  if (!name?.trim()) return;
  const { password, ...s } = readSettings(); // never store passwords
  store.savePreset({ name: name.trim(), s });
  renderPresets();
};

function renderFolders() {
  const f = store.getFolders();
  $('folder').innerHTML = f.map(n => `<option>${esc(n)}</option>`).join('');
  if (state.folder && f.includes(state.folder)) $('folder').value = state.folder;
}
$('folder').onchange = () => { state.folder = $('folder').value; };
$('addFolder').onclick = async () => {
  const n = (await askText('New folder name', '', { voice: true }))?.trim();
  if (!n) return;
  store.addFolder(n); state.folder = n; renderFolders();
};

// In-page replacements for prompt()/confirm(), which sandboxed pages cannot use.
function dialogAsk(msg, { ok = 'OK', input = null, voice = false } = {}) {
  return new Promise(res => {
    const dlg = $('askDlg'), inp = $('askIn'), mic = $('askMic'), note = $('askNote');
    $('askMsg').textContent = msg; $('askYes').textContent = ok; note.textContent = '';
    inp.hidden = input === null; inp.value = input ?? '';
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    mic.hidden = !(voice && SR); mic.classList.remove('on');
    let rec = null, settled = false;
    const stopVoice = () => { try { rec?.abort(); } catch { /* already stopped */ } rec = null; mic.classList.remove('on'); };
    mic.onclick = () => {
      if (rec) { rec.stop(); return; }
      note.textContent = '';
      rec = new SR(); rec.lang = navigator.language || 'en-US'; rec.interimResults = true; rec.maxAlternatives = 1;
      rec.onresult = e => { inp.value = [...e.results].map(r => r[0].transcript).join(' ').trim().replace(/[.。]$/, ''); };
      rec.onerror = e => { note.textContent = e.error === 'not-allowed' || e.error === 'service-not-allowed' ? 'The microphone is blocked here. Type the name instead.' : e.error === 'no-speech' ? 'Did not hear anything. Try again.' : 'Voice input failed. Type the name instead.'; };
      rec.onend = () => { rec = null; mic.classList.remove('on'); };
      try { rec.start(); mic.classList.add('on'); } catch { rec = null; note.textContent = 'Voice input could not start.'; }
    };
    const finish = v => { if (settled) return; settled = true; stopVoice(); dlg.close(); res(v); };
    $('askYes').onclick = () => finish(input === null ? true : inp.value);
    $('askNo').onclick = () => finish(input === null ? false : null);
    dlg.oncancel = () => finish(input === null ? false : null);
    inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('askYes').click(); } };
    dlg.showModal(); if (input !== null) inp.focus();
  });
}
const ask = (msg, ok) => dialogAsk(msg, { ok });
const askText = (msg, def = '', opts = {}) => dialogAsk(msg, { input: def, ...opts });

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ------------------------------------------------------------------ pages
$('title').value = 'Scan ' + new Date().toISOString().slice(0, 16).replace('T', ' ');

async function makePage(blob, quadHint = null) {
  const prev = await blobToCanvas(blob, 1000);
  return { id: uid(), file: blob, quad: quadHint, thumb: prev.toDataURL('image/jpeg', 0.6), prevCanvas: prev, filter: null, rot: 0 };
}

async function addFiles(files) {
  const target = list();
  for (const file of files) { target.push(await makePage(file)); renderPages(); }
  // Detect page edges in the background (OpenCV loads on first use).
  setStatus('Detecting page edges…');
  try {
    await loadCv(); const cv = getCv();
    for (const p of target) if (p.quad === null && p.prevCanvas) p.quad = detectQuad(cv, p.prevCanvas) || false;
    setStatus('');
  } catch (e) { setStatus(e.message); }
  renderPages();
}
$('scanBtn').onclick = async () => {
  setStatus('Opening camera…');
  const res = await runScanner({
    makePage, editCorners: openCrop, ask, getSettings: readSettings,
    listPresets: () => store.getPresets(),
    currentPreset: () => ($('preset').value === '' ? -1 : +$('preset').value),
    applyPreset: i => { const p = store.getPresets()[i]; if (p) { $('preset').value = String(i); applySettings(p.s); } },
  });
  setStatus('');
  if (res.error) { setStatus(res.error + ' Use “Take one photo” or “Import” instead.'); return; }
  if (res.pages.length) { list().push(...res.pages); renderPages(); }
  if (res.save && res.pages.length) $('go').click();
};
$('cam').onchange = async e => { const f = [...e.target.files]; e.target.value = ''; await addFiles(f); };
$('imp').onchange = async e => { const f = [...e.target.files]; e.target.value = ''; await addFiles(f); };

function renderPages() {
  const L = list();
  $('count').textContent = state.fronts.length ? `${state.fronts.length} page${state.fronts.length > 1 ? 's' : ''}` : '';
  $('go').disabled = state.fronts.length === 0;
  $('pages').innerHTML = L.map((p, i) => `
    <div class="pg" data-i="${i}">
      <img src="${p.thumb}" alt="page ${i + 1}">
      <div class="tag">${i + 1}${p.quad ? ' · edges found' : p.quad === false ? ' · whole image' : ' · …'}${p.filter ? ' · ' + FILTERS[p.filter].label : ''}${p.rot ? ' · ↻' + p.rot : ''}</div>
      <div class="acts"><button data-a="left" aria-label="Move left">${ICON.prev}</button><button data-a="crop" aria-label="Adjust corners">${ICON.crop}</button><button data-a="right" aria-label="Move right">${ICON.next}</button><button data-a="del" aria-label="Remove page">${ICON.trash}</button></div>
    </div>`).join('');
}
$('pages').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  const i = +b.closest('.pg').dataset.i, L = list();
  if (b.dataset.a === 'del') L.splice(i, 1);
  if (b.dataset.a === 'left' && i > 0) [L[i - 1], L[i]] = [L[i], L[i - 1]];
  if (b.dataset.a === 'right' && i < L.length - 1) [L[i + 1], L[i]] = [L[i], L[i + 1]];
  if (b.dataset.a === 'crop') return openCrop(L[i]);
  renderPages();
};

// ------------------------------------------------------------ crop editor
let cropPage = null, handles = [], cropResolve = null;
const cv2 = $('cropCv');
function openCrop(p) {
  cropPage = p;
  const done = new Promise(r => { cropResolve = r; });
  const c = p.prevCanvas;
  cv2.width = c.width; cv2.height = c.height;
  handles = (p.quad || [{ x: .05, y: .05 }, { x: .95, y: .05 }, { x: .95, y: .95 }, { x: .05, y: .95 }]).map(q => ({ ...q }));
  drawCrop();
  $('cropDlg').showModal();
  return done;
}
function drawCrop() {
  const ctx = cv2.getContext('2d'), W = cv2.width, H = cv2.height;
  ctx.drawImage(cropPage.prevCanvas, 0, 0);
  ctx.lineWidth = Math.max(2, W / 250); ctx.strokeStyle = '#f2e36a'; ctx.fillStyle = 'rgba(242,227,106,.9)';
  ctx.beginPath();
  handles.forEach((h, i) => (i ? ctx.lineTo(h.x * W, h.y * H) : ctx.moveTo(h.x * W, h.y * H)));
  ctx.closePath(); ctx.stroke();
  handles.forEach(h => { ctx.beginPath(); ctx.arc(h.x * W, h.y * H, Math.max(10, W / 40), 0, 7); ctx.fill(); });
}
let drag = -1;
const pt = e => { const r = cv2.getBoundingClientRect(); return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; };
cv2.onpointerdown = e => {
  const p = pt(e); let best = -1, bd = 0.12;
  handles.forEach((h, i) => { const d = Math.hypot(h.x - p.x, h.y - p.y); if (d < bd) { bd = d; best = i; } });
  drag = best; if (drag >= 0) cv2.setPointerCapture(e.pointerId);
};
cv2.onpointermove = e => {
  if (drag < 0) return;
  const p = pt(e);
  handles[drag] = { x: Math.min(1, Math.max(0, p.x)), y: Math.min(1, Math.max(0, p.y)) };
  drawCrop();
};
cv2.onpointerup = () => { drag = -1; };
$('cropFull').onclick = () => { handles = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]; drawCrop(); };
$('cropAuto').onclick = async () => {
  try { await loadCv(); const q = detectQuad(getCv(), cropPage.prevCanvas); if (q) { handles = q; drawCrop(); } } catch (e) { setStatus(e.message); }
};
$('cropDone').onclick = () => {
  cropPage.quad = orderCorners(handles);
  $('cropDlg').close(); renderPages();
};
$('cropDlg').addEventListener('close', () => { cropResolve?.(); cropResolve = null; });

// ----------------------------------------------------------------- process
function setStatus(t) { $('status').textContent = t; }
function setProgress(v) { const p = $('prog'); p.hidden = v == null; if (v != null) p.value = v; }

$('go').onclick = async () => {
  const pages = [...state.fronts];
  if (!pages.length) return;
  const s = readSettings();
  const title = $('title').value.trim() || 'Scan';
  $('go').disabled = true;
  try {
    await loadCv(); const cv = getCv();
    const out = [];
    let texts = [], eff = s.dpi;
    const missing = [];
    for (let i = 0; i < pages.length; i++) {
      const p = pages[i];
      setStatus(`Page ${i + 1}/${pages.length}: cleaning up…`); setProgress(i / pages.length);
      await new Promise(r => setTimeout(r)); // let the UI paint
      const src = await blobToCanvas(p.file);
      const r = applyRotation(processPage(cv, src, p.quad || null, filterSettings(s, p.filter)), p.rot || 0);
      src.width = src.height = 0; // free memory early (iOS)
      eff = Math.min(eff, r.effectiveDpi);
      if (r.notFound) missing.push(i + 1);
      let ocr = null;
      if (s.runOcr) {
        setStatus(`Page ${i + 1}/${pages.length}: reading text…`);
        ocr = await recognise(r.ocrCanvas, s.lang, m => {
          if (m.status === 'recognizing text') setProgress((i + m.progress) / pages.length);
          else if (m.status?.startsWith('loading')) setStatus(`Loading ${s.lang} language data (first time only)…`);
        });
        texts.push(ocr.text);
      }
      const transparent = s.transparent && s.format === 'png';
      if (transparent) makeTransparent(r.canvas);
      const lossless = transparent || s.colorMode === 'bw' || s.format === 'png';
      const mime = lossless ? 'image/png' : 'image/jpeg';
      const blob = await new Promise(res => r.canvas.toBlob(res, mime, s.quality / 100));
      out.push({ blob, mime, width: r.width, height: r.height, ocr });
      r.canvas.width = r.canvas.height = 0; r.ocrCanvas.width = r.ocrCanvas.height = 0;
    }

    setStatus('Building file…');
    const files = [];
    const safe = title.replace(/[^\w\- ]+/g, '_').trim() || 'scan';
    if (s.format === 'spdf' || s.format === 'pdf') {
      const blob = await buildPdf(out.map(o => ({ ...o, ocr: s.format === 'spdf' ? o.ocr : null })), eff, s.password || null);
      files.push({ name: safe + '.pdf', type: 'application/pdf', blob });
    } else {
      out.forEach((o, i) => files.push({ name: `${safe}_${i + 1}.${o.mime === 'image/png' ? 'png' : 'jpg'}`, type: o.mime, blob: o.blob }));
    }
    const doc = { id: uid(), title, folder: $('folder').value || 'Inbox', createdAt: Date.now(), pageCount: pages.length, files, ocrText: texts.join('\n\n') };
    await store.putDoc(doc);
    state.fronts = [];
    renderPages();
    const warn = missing.length ? ` Couldn't find the document edges on page ${missing.join(', ')}: tap ✂ on the page and drag the corners, or retake it on a contrasting surface.` : '';
    setStatus(warn ? 'Saved.' + warn : eff < s.dpi ? `Saved. Resolution reduced to ${eff} dpi to fit this device's image-size limit.` : 'Saved to Library.');
    setProgress(null);
    await showLibrary();
  } catch (e) {
    console.error(e);
    setStatus('Failed: ' + (e.message || e)); setProgress(null);
  } finally { $('go').disabled = state.fronts.length === 0; }
};

// ----------------------------------------------------------------- library
document.querySelectorAll('.tab').forEach(t => t.onclick = () => (t.dataset.tab === 'library' ? showLibrary() : showTab('scan')));
function showTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  $('scan').hidden = name !== 'scan'; $('library').hidden = name !== 'library';
}
async function showLibrary() { showTab('library'); state.docs = await store.allDocs(); renderLibrary(); }
$('search').oninput = renderLibrary;

function renderLibrary() {
  const folders = store.getFolders();
  $('chips').innerHTML = ['All', ...folders].map(f =>
    `<button class="chip ${(state.libFolder || 'All') === f ? 'on' : ''}" data-f="${esc(f)}">${esc(f)}</button>`).join('') +
    '<button class="chip" data-new="1">+ Folder</button>';
  const docs = store.search(state.docs, $('search').value, state.libFolder);
  $('docs').innerHTML = docs.length ? docs.map(d => `
    <div class="doc" data-id="${d.id}">
      <span class="dicon">${ICON.doc}</span>
      <h3>${esc(d.title)}</h3>
      <div class="muted">${esc(d.folder)} · ${d.pageCount} page${d.pageCount > 1 ? 's' : ''} · ${new Date(d.createdAt).toLocaleString()}</div>
      <div class="acts"><button data-a="share">${ICON.share}Share / save</button><button data-a="move">${ICON.folder}Move</button><button data-a="del">${ICON.trash}Delete</button></div>
    </div>`).join('') : '<p class="muted">Nothing here yet. Scanned documents appear here.</p>';
}
$('chips').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.new) { const n = await askText('New folder name', '', { voice: true }); if (n?.trim()) { store.addFolder(n.trim()); renderFolders(); } }
  else state.libFolder = b.dataset.f === 'All' ? null : b.dataset.f;
  renderLibrary();
};
$('docs').onclick = async e => {
  const b = e.target.closest('button'); if (!b) return;
  const d = state.docs.find(x => x.id === b.closest('.doc').dataset.id);
  if (b.dataset.a === 'del' && await ask(`Delete "${d.title}"?`, 'Delete')) { await store.deleteDoc(d.id); state.docs = await store.allDocs(); renderLibrary(); }
  if (b.dataset.a === 'move') {
    const to = await askText('Move to folder (' + store.getFolders().join(', ') + ')', d.folder);
    if (to?.trim()) { store.addFolder(to.trim()); d.folder = to.trim(); await store.putDoc(d); renderFolders(); renderLibrary(); }
  }
  if (b.dataset.a === 'share') await shareDoc(d);
};
async function shareDoc(d) {
  const files = d.files.map(f => new File([f.blob], f.name, { type: f.type }));
  try {
    if (navigator.canShare?.({ files })) { await navigator.share({ files, title: d.title }); return; }
  } catch (e) { if (e.name === 'AbortError') return; }
  for (const f of files) { // fallback: download
    const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
}

// -------------------------------------------------------------------- init
paintIcons();
renderPresets(); renderFolders(); applySettings(store.getPresets()[0].s); renderPages();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
window.__docuscan = { state, store }; // handy for debugging/tests
