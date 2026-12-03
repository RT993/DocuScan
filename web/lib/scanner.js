// Live document scanner modelled on the iOS Files "Scan Documents" flow:
// camera view with a yellow page outline, auto-capture when the page is held
// steady (or manual shutter), then a review screen with Crop / Filter /
// Rotate / Retake / Delete, and Save.
import { loadCv, getCv, detectQuad, frameQuality, processPage, orderCorners } from './pipeline.js';
import { ICON } from './icons.js';

export const FILTERS = {
  color: { label: 'Color', s: { colorMode: 'color', shadows: true, whiten: false, docOnly: false } },
  gray: { label: 'Grayscale', s: { colorMode: 'gray', shadows: true, whiten: false, docOnly: false } },
  bw: { label: 'B&W', s: { colorMode: 'bw', shadows: true, whiten: false, docOnly: false } },
  photo: { label: 'Photo', s: { colorMode: 'color', shadows: false, whiten: false, docOnly: false } },
};
/** Settings for one page: the global settings, overridden by the page's own filter. */
export const filterSettings = (base, f) => (f && FILTERS[f] ? { ...base, ...FILTERS[f].s } : base);

export function rotateCanvas(c, deg) {
  deg = ((deg % 360) + 360) % 360;
  if (!deg) return c;
  const o = document.createElement('canvas');
  const swap = deg === 90 || deg === 270;
  o.width = swap ? c.height : c.width; o.height = swap ? c.width : c.height;
  const x = o.getContext('2d');
  x.translate(o.width / 2, o.height / 2); x.rotate(deg * Math.PI / 180);
  x.drawImage(c, -c.width / 2, -c.height / 2);
  return o;
}
/** Applies a page's rotation to a processPage() result. */
export function applyRotation(r, deg) {
  if (!((deg % 360) + 360) % 360) return r;
  const same = r.ocrCanvas === r.canvas;
  r.canvas = rotateCanvas(r.canvas, deg);
  r.ocrCanvas = same ? r.canvas : rotateCanvas(r.ocrCanvas, deg);
  r.width = r.canvas.width; r.height = r.canvas.height;
  return r;
}

// Quality thresholds, tuned on controlled synthetic frames (sharp ~0.40, blurred <= 0.13; paper ~210 bright).
// They are starting points: real cameras and papers will need tuning.
export const QUALITY = { blur: 0.2, blurMinContrast: 15, dark: 100, glare: 0.08, closeArea: 0.22 };

/** What is wrong with this frame, if anything. fq = frameQuality() result. */
export function assess(fq) {
  if (fq.area < QUALITY.closeArea) return { id: 'close', text: 'Move closer' };
  if (fq.cutoff) return { id: 'cutoff', text: 'Fit the whole page in view' };
  if (fq.bright < QUALITY.dark) return { id: 'dark', text: 'Too dark — add light' };
  if (fq.glare > QUALITY.glare) return { id: 'glare', text: 'Glare — tilt the page' };
  if (fq.contrast >= QUALITY.blurMinContrast && fq.focus < QUALITY.blur) return { id: 'blur', text: 'Too blurry — hold steady' };
  return null;
}
/** Problems worth flagging on a page that was already captured. */
export function pageWarning(fq) {
  const a = assess({ ...fq, area: 1, cutoff: false });
  return a ? { blur: 'looks blurry', dark: 'looks too dark', glare: 'has glare' }[a.id] || null : null;
}

const dist = (a, b) => Math.max(...a.map((p, i) => Math.hypot(p.x - b[i].x, p.y - b[i].y)));
const area = q => Math.abs(q.reduce((t, p, i) => { const n = q[(i + 1) % 4]; return t + (p.x * n.y - n.x * p.y); }, 0)) / 2;
const toBlob = (c, type, q) => new Promise(res => c.toBlob(res, type, q));

const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstChild; };

/**
 * deps: { makePage(blob, quadHint) -> page, editCorners(page) -> Promise, ask(msg, ok) -> Promise<bool>,
 *         getSettings(), listPresets() -> [{name}], currentPreset() -> index|-1, applyPreset(i) }
 * Resolves { pages, save, error? }. `pages` is the session's captured pages.
 */
export async function runScanner(deps) {
  const I = ICON;
  const root = el(`
<div class="scn" role="dialog" aria-label="Document scanner">
  <video class="src" playsinline muted autoplay></video>
  <canvas class="pv"></canvas>
  <canvas class="ov"></canvas>
  <div class="flash"></div>
  <div class="bar top glass" role="toolbar" aria-label="Camera options">
    <button class="tb on" data-a="hd" aria-pressed="true"><b>HD</b>Quality</button>
    <button class="tb" data-a="grid" aria-pressed="false">${I.grid}Grid</button>
    <button class="tb" data-a="torch" aria-pressed="false" disabled title="Flash is not available on this device or browser">${I.bolt}Flash</button>
    <button class="tb on" data-a="auto" aria-pressed="true">${I.auto}Auto</button>
    <button class="tb" data-a="filters" aria-expanded="false">${I.wand}Filters</button>
    <button class="tb" data-a="cancel">${I.x}Close</button>
  </div>
  <div class="chipsbar glass" hidden role="radiogroup" aria-label="Filter for new pages"></div>
  <button class="fab glass" data-a="review" aria-label="Edit scanned pages" hidden>${I.edit}Edit<span class="badge"></span></button>
  <div class="hint glass" aria-live="polite">Looking for a document…</div>
  <div class="presets glass" hidden role="dialog" aria-label="Presets"></div>
  <div class="bar dock glass">
    <button class="db" data-a="gallery">${I.image}Gallery</button>
    <button class="shutter" data-a="shutter" aria-label="Take picture">${I.camera}</button>
    <button class="db" data-a="presets" aria-expanded="false"><b>DOC</b>Presets</button>
  </div>
  <input class="gal" type="file" accept="image/*" multiple hidden>
</div>`);
  document.body.appendChild(root);
  const $ = s => root.querySelector(s);
  const video = $('video'), ov = $('canvas.ov'), hint = $('.hint');

  const done = (v) => { teardown(); root.remove(); resolve(v); };
  let resolve; const result = new Promise(r => { resolve = r; });

  let stream = null, wake = null, timer = null, closed = false;
  const pages = [];
  root.__pages = pages; // exposed for tests
  let auto = true, grid = false, hd = true, sessionFilter = null;
  let cur = null, stable = 0, miss = 0, armed = true, capturing = false, retakeAt = -1;
  let capturedQuad = null, busy = false;

  function teardown() {
    closed = true; clearTimeout(timer);
    stream?.getTracks().forEach(t => t.stop());
    wake?.release?.().catch(() => {});
  }

  // ---- camera ----------------------------------------------------------
  // Preview watchdog: if the video stops producing frames (seen on some iOS
  // Safari builds), re-attach the stream. Capture reads the same stream, so this
  // only affects what the viewfinder shows.
  let frames = 0;
  function watchPreview() {
    if ('requestVideoFrameCallback' in video) {
      const cb = () => { frames++; if (!closed) video.requestVideoFrameCallback(cb); };
      video.requestVideoFrameCallback(cb);
    }
    let lastFrames = 0, stalls = 0;
    const iv = setInterval(async () => {
      if (closed) return clearInterval(iv);
      const now = 'requestVideoFrameCallback' in video ? frames : video.currentTime;
      if (now !== lastFrames) { lastFrames = now; stalls = 0; return; }
      stalls++;
      if (stalls === 4) { say('Restarting camera preview…', 2500); try { await video.play(); } catch { /* ignore */ } }
      if (stalls === 8 && !closed) {
        try { video.srcObject = stream; await video.play(); } catch { /* ignore */ }
        say('Camera preview was blank, reconnected. Capture still works.', 3500);
        stalls = 0;
      }
    }, 500);
  }

  const HD = { width: { ideal: 3840 }, height: { ideal: 2160 } }, SD = { width: { ideal: 1920 }, height: { ideal: 1080 } };
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no camera access.');
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, ...HD } });
    video.srcObject = stream;
    await video.play();
    await loadCv();
    watchPreview();
  } catch (e) {
    teardown(); root.remove();
    return { pages: [], save: false, error: e?.name === 'NotAllowedError' ? 'Camera permission was denied or is blocked here.' : (e?.message || String(e)) };
  }
  try { wake = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  const track = stream.getVideoTracks()[0];
  if (track.getCapabilities?.().torch) { const t = $('[data-a=torch]'); t.disabled = false; t.removeAttribute('title'); }

  // ---- overlay ---------------------------------------------------------
  function frameRect() { // video uses object-fit: contain (the whole camera frame stays visible)
    const cw = ov.clientWidth, ch = ov.clientHeight, vw = video.videoWidth || 1, vh = video.videoHeight || 1;
    const k = Math.min(cw / vw, ch / vh);
    return { x: (cw - vw * k) / 2, y: (ch - vh * k) / 2, w: vw * k, h: vh * k };
  }
  function draw() {
    const dpr = window.devicePixelRatio || 1;
    if (ov.width !== ov.clientWidth * dpr) { ov.width = ov.clientWidth * dpr; ov.height = ov.clientHeight * dpr; }
    const g = ov.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = ov.clientWidth, H = ov.clientHeight;
    g.clearRect(0, 0, W, H);
    if (grid) { // rule-of-thirds inside the visible camera frame
      const r = frameRect();
      g.strokeStyle = 'rgba(255,255,255,.28)'; g.lineWidth = 1; g.beginPath();
      for (const t of [1 / 3, 2 / 3]) {
        g.moveTo(r.x + r.w * t, r.y); g.lineTo(r.x + r.w * t, r.y + r.h);
        g.moveTo(r.x, r.y + r.h * t); g.lineTo(r.x + r.w, r.y + r.h * t);
      }
      g.stroke();
    }
    if (!cur) return;
    const f = frameRect();
    const P = cur.map(p => ({ x: f.x + p.x * f.w, y: f.y + p.y * f.h }));
    const col = issue ? '255,162,74' : '242,227,106';
    const ready = Math.min(1, stable / 6);
    // soft fill
    g.beginPath(); P.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y))); g.closePath();
    g.fillStyle = `rgba(${col},${0.08 + 0.12 * ready})`; g.fill();
    // dashed edges
    g.setLineDash([12, 9]); g.lineWidth = 3; g.strokeStyle = `rgba(${col},.95)`; g.lineJoin = 'round'; g.stroke();
    // solid corner brackets
    g.setLineDash([]); g.lineWidth = 5; g.lineCap = 'round';
    P.forEach((p, i) => {
      const a = P[(i + 3) % 4], b = P[(i + 1) % 4], L = 22;
      const toward = q => { const dx = q.x - p.x, dy = q.y - p.y, d = Math.hypot(dx, dy) || 1; return { x: p.x + dx / d * L, y: p.y + dy / d * L }; };
      const u = toward(a), v = toward(b);
      g.beginPath(); g.moveTo(u.x, u.y); g.lineTo(p.x, p.y); g.lineTo(v.x, v.y); g.stroke();
    });
  }

  // ---- viewfinder ------------------------------------------------------
  // The viewfinder paints camera frames onto a canvas ourselves. Some iOS Safari
  // builds show a <video> element black even while its frames are readable.
  const pv = $('canvas.pv');
  function paintPreview() {
    if (closed) return;
    requestAnimationFrame(paintPreview);
    const dpr = window.devicePixelRatio || 1;
    if (pv.width !== pv.clientWidth * dpr) { pv.width = pv.clientWidth * dpr; pv.height = pv.clientHeight * dpr; }
    const g = pv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#000'; g.fillRect(0, 0, pv.clientWidth, pv.clientHeight);
    if (video.readyState >= 2 && video.videoWidth) {
      const f = frameRect();
      try { g.drawImage(video, f.x, f.y, f.w, f.h); } catch { /* frame not ready yet */ }
    }
  }

  // ---- detection loop ---------------------------------------------------
  const mid = document.createElement('canvas');
  let issue = null, hintTimer = null;
  const say = (t, ms = 0) => { hint.textContent = t; if (ms) { clearTimeout(hintTimer); hintTimer = setTimeout(() => { hintTimer = null; }, ms); } };
  function grabMid(src, sw, sh) {
    const H = 640; mid.height = H; mid.width = Math.round(H * sw / sh);
    mid.getContext('2d').drawImage(src, 0, 0, mid.width, mid.height);
  }
  function tick() {
    if (closed) return;
    timer = setTimeout(tick, 160);
    if (busy || capturing || !video.videoWidth) return;
    grabMid(video, video.videoWidth, video.videoHeight);
    let q = null, fq = null;
    try {
      q = detectQuad(getCv(), mid, { height: 360, segment: false, minContrast: 16, minArea: 0.08 });
      if (q) fq = frameQuality(getCv(), mid, q);
    } catch { /* skip frame */ }

    if (!q) {
      miss++; issue = null;
      if (miss >= 3) { cur = null; stable = 0; }
      if (!armed && miss >= 4) armed = true; // page removed: ready for the next one
      if (!hintTimer) say(retakeAt >= 0 ? `Retaking page ${retakeAt + 1}` : pages.length ? 'Move to the next page' : 'Looking for a document…');
    } else {
      miss = 0;
      stable = cur && dist(cur, q) < 0.03 ? stable + 1 : 0;
      cur = cur && dist(cur, q) < 0.2 ? cur.map((p, i) => ({ x: p.x * 0.4 + q[i].x * 0.6, y: p.y * 0.4 + q[i].y * 0.6 })) : q;
      if (!armed && capturedQuad && dist(capturedQuad, q) > 0.15) armed = true;
      issue = assess(fq);
      if (!hintTimer) {
        if (issue) say(issue.id === 'dark' && !$('[data-a=torch]').disabled && !$('[data-a=torch]').classList.contains('on') ? 'Too dark — turn on Flash' : issue.text);
        else say(auto ? (armed ? 'Hold steady' : 'Move to the next page') : 'Tap the shutter');
      }
      if (auto && armed && !issue && stable >= 6) capture();
    }
    root.classList.toggle('bad', !!(q && issue));
    draw();
  }
  tick();
  paintPreview();

  // ---- capture ---------------------------------------------------------
  function addPage(page) {
    if (sessionFilter && !page.filter) page.filter = sessionFilter;
    if (retakeAt >= 0 && pages[retakeAt]) { pages[retakeAt] = page; retakeAt = -1; } else pages.push(page);
    updateBar();
  }
  async function capture() {
    if (capturing || closed) return;
    capturing = true;
    try {
      const hintQuad = cur ? orderCorners(cur) : null;
      $('.flash').classList.add('go'); setTimeout(() => $('.flash').classList.remove('go'), 220);
      // Burst of 3 frames ~80 ms apart; keep the sharpest (hand shake varies frame to frame).
      let best = null, bestFocus = -1, bestFq = null;
      for (let k = 0; k < 3 && !closed; k++) {
        const c = document.createElement('canvas');
        c.width = video.videoWidth; c.height = video.videoHeight;
        c.getContext('2d').drawImage(video, 0, 0);
        let fq = null;
        try { grabMid(c, c.width, c.height); fq = frameQuality(getCv(), mid, hintQuad); } catch { /* keep going */ }
        const f = fq ? fq.focus : 0;
        if (f > bestFocus) { if (best) best.width = best.height = 0; best = c; bestFocus = f; bestFq = fq; } else c.width = c.height = 0;
        if (k < 2) await new Promise(r => setTimeout(r, 80));
      }
      if (!best) return;
      const blob = await toBlob(best, 'image/jpeg', 0.92);
      best.width = best.height = 0;
      const page = await deps.makePage(blob, hintQuad);
      page.warn = bestFq ? pageWarning(bestFq) : null;
      addPage(page);
      capturedQuad = hintQuad; armed = false; stable = 0;
      if (page.warn) say(`Page ${pages.indexOf(page) + 1} ${page.warn}. Tap Edit to review.`, 3500);
    } finally { capturing = false; }
  }

  function updateBar() {
    const n = pages.length, fab = $('.fab');
    fab.hidden = n === 0;
    $('.badge').textContent = n;
    fab.classList.toggle('warn', pages.some(p => p.warn));
  }

  // ---- toolbar helpers ----------------------------------------------------
  const press = (b, on) => { b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); };
  function renderFilterChips() {
    const opts = [[null, 'Auto'], ...Object.entries(FILTERS).map(([k, f]) => [k, f.label])];
    $('.chipsbar').innerHTML = opts.map(([k, l]) => `<button role="radio" aria-checked="${sessionFilter === k}" class="${sessionFilter === k ? 'on' : ''}" data-sf="${k ?? ''}">${l}</button>`).join('');
  }
  function renderPresets() {
    const list = deps.listPresets?.() || [], curI = deps.currentPreset?.() ?? -1;
    $('.presets').innerHTML = '<h4>Presets</h4>' + list.map((p, i) => `<button data-p="${i}" class="${i === curI ? 'on' : ''}"><span>${p.name.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))}</span>${i === curI ? I.check : ''}</button>`).join('');
  }
  const closePanels = except => {
    if (except !== 'filters') { $('.chipsbar').hidden = true; $('[data-a=filters]').setAttribute('aria-expanded', 'false'); }
    if (except !== 'presets') { $('.presets').hidden = true; $('[data-a=presets]').setAttribute('aria-expanded', 'false'); }
  };

  // ---- gallery import -----------------------------------------------------
  $('.gal').onchange = async e => {
    const files = [...e.target.files]; e.target.value = '';
    busy = true;
    try {
      for (const f of files) {
        const page = await deps.makePage(f, null);
        try { page.quad = detectQuad(getCv(), page.prevCanvas) || false; } catch { page.quad = false; }
        try { page.warn = pageWarning(frameQuality(getCv(), page.prevCanvas, page.quad || null)); } catch { /* optional */ }
        addPage(page);
      }
      if (files.length) say(`Added ${files.length} page${files.length > 1 ? 's' : ''} from Gallery`, 2500);
    } finally { busy = false; }
  };

  // ---- controls --------------------------------------------------------
  root.addEventListener('click', async e => {
    const sf = e.target.closest('[data-sf]');
    if (sf) { sessionFilter = sf.dataset.sf || null; renderFilterChips(); press($('[data-a=filters]'), !!sessionFilter); return; }
    const pr = e.target.closest('[data-p]');
    if (pr) { deps.applyPreset?.(+pr.dataset.p); closePanels(); say(`Preset: ${deps.listPresets()[+pr.dataset.p].name}`, 2000); return; }
    const b = e.target.closest('[data-a]'); if (!b || busy) return;
    const a = b.dataset.a;
    if (a !== 'filters' && a !== 'presets') closePanels();
    if (a === 'shutter') capture();
    if (a === 'auto') { auto = !auto; press(b, auto); stable = 0; }
    if (a === 'grid') { grid = !grid; press(b, grid); draw(); }
    if (a === 'hd') {
      hd = !hd; press(b, hd); b.querySelector('b').textContent = hd ? 'HD' : 'SD';
      try { await track.applyConstraints(hd ? HD : SD); } catch { /* keep current resolution */ }
    }
    if (a === 'torch') { const on = !b.classList.contains('on'); press(b, on); try { await track.applyConstraints({ advanced: [{ torch: on }] }); } catch { press(b, false); } }
    if (a === 'filters') { const open = $('.chipsbar').hidden; closePanels('filters'); renderFilterChips(); $('.chipsbar').hidden = !open; b.setAttribute('aria-expanded', String(open)); }
    if (a === 'presets') { const open = $('.presets').hidden; closePanels('presets'); renderPresets(); $('.presets').hidden = !open; b.setAttribute('aria-expanded', String(open)); }
    if (a === 'gallery') $('.gal').click();
    if (a === 'cancel') {
      if (pages.length && !(await deps.ask(`Discard ${pages.length} scanned page${pages.length > 1 ? 's' : ''}?`, 'Discard'))) return;
      done({ pages: [], save: false });
    }
    if (a === 'save') done({ pages, save: true });
    if (a === 'review') {
      busy = true; const r = await review(pages.length - 1); busy = false; updateBar(); draw();
      if (r === 'save' && pages.length) done({ pages, save: true });
    }
  });

  root.dataset.ready = '1'; // controls are live

  // ---- review screen ----------------------------------------------------
  function review(start) {
    return new Promise(closeReview => {
      let i = Math.min(start, pages.length - 1);
      const rv = el(`
<div class="scn rev" role="dialog" aria-label="Edit scanned pages">
  <div class="bar top glass">
    <button class="tb" data-r="done">${I.back}Camera</button>
    <span class="cnt"></span>
    <button class="savebtn" data-r="save">${I.check}Save</button>
  </div>
  <div class="note" hidden></div>
  <div class="stage"><button class="nav l" data-r="prev" aria-label="Previous page">${I.prev}</button><div class="pv"></div><button class="nav r" data-r="next" aria-label="Next page">${I.next}</button></div>
  <div class="strip"></div>
  <div class="chipsbar glass" hidden role="radiogroup" aria-label="Filter for this page"></div>
  <div class="bar dock glass">
    <button class="tb" data-r="crop">${I.crop}Crop</button>
    <button class="tb" data-r="filter" aria-expanded="false">${I.wand}Filters</button>
    <button class="tb" data-r="rotate">${I.rotate}Rotate</button>
    <button class="tb" data-r="retake">${I.retake}Retake</button>
    <button class="tb" data-r="delete">${I.trash}Delete</button>
  </div>
</div>`);
      document.body.appendChild(rv);
      const q = s => rv.querySelector(s);
      let token = 0;
      const finish = v => { rv.remove(); closeReview(v); };

      async function render() {
        if (!pages.length) { finish('empty'); return; }
        i = Math.max(0, Math.min(i, pages.length - 1));
        const p = pages[i], my = ++token;
        q('.cnt').textContent = `${i + 1} of ${pages.length}`;
        q('.strip').innerHTML = pages.map((x, k) => `<img src="${x.thumb}" class="${k === i ? 'cur' : ''}${x.warn ? ' warn' : ''}" data-k="${k}" alt="page ${k + 1}${x.warn ? ' (' + x.warn + ')' : ''}">`).join('');
        const nt = q('.note'); nt.hidden = !p.warn; nt.textContent = p.warn ? `This page ${p.warn}. Tap Retake to scan it again.` : '';
        q('.chipsbar').innerHTML = [[null, 'Auto'], ...Object.entries(FILTERS).map(([k, f]) => [k, f.label])]
          .map(([k, l]) => `<button role="radio" aria-checked="${(p.filter || null) === k}" data-f="${k ?? ''}" class="${(p.filter || null) === k ? 'on' : ''}">${l}</button>`).join('');
        const pv = q('.pv'); pv.classList.add('loading');
        await new Promise(r => setTimeout(r, 20));
        if (my !== token) return;
        try {
          const base = { ...deps.getSettings(), dpi: 100, runOcr: false, transparent: false };
          const r = applyRotation(processPage(getCv(), p.prevCanvas, p.quad || null, filterSettings(base, p.filter)), p.rot || 0);
          pv.replaceChildren(r.canvas); r.canvas.setAttribute('aria-label', `Page ${i + 1} preview`);
        } catch (e) { pv.textContent = 'Preview failed: ' + (e.message || e); }
        pv.classList.remove('loading');
      }

      rv.addEventListener('click', async e => {
        const f = e.target.closest('[data-f]');
        if (f) { pages[i].filter = f.dataset.f || null; return render(); }
        const k = e.target.closest('[data-k]'); if (k) { i = +k.dataset.k; return render(); }
        const b = e.target.closest('[data-r]'); if (!b) return;
        const r = b.dataset.r;
        if (r === 'prev') { i--; render(); }
        if (r === 'next') { i++; render(); }
        if (r === 'rotate') { pages[i].rot = ((pages[i].rot || 0) + 90) % 360; render(); }
        if (r === 'filter') { const open = q('.chipsbar').hidden; q('.chipsbar').hidden = !open; b.setAttribute('aria-expanded', String(open)); b.classList.toggle('on', open); }
        if (r === 'crop') { await deps.editCorners(pages[i]); render(); }
        if (r === 'delete') { pages.splice(i, 1); render(); }
        if (r === 'retake') { retakeAt = i; finish('retake'); }
        if (r === 'done') finish('done');
        if (r === 'save') finish('save');
      });
      let sx = null;
      q('.stage').addEventListener('touchstart', e => { sx = e.touches[0].clientX; }, { passive: true });
      q('.stage').addEventListener('touchend', e => {
        if (sx == null) return; const dx = e.changedTouches[0].clientX - sx; sx = null;
        if (Math.abs(dx) > 60) { i += dx < 0 ? 1 : -1; render(); }
      });
      render();
    });
  }

  return result;
}
