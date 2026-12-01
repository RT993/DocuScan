// Live document scanner modelled on the iOS Files "Scan Documents" flow:
// camera view with a yellow page outline, auto-capture when the page is held
// steady (or manual shutter), then a review screen with Crop / Filter /
// Rotate / Retake / Delete, and Save.
import { loadCv, getCv, detectQuad, frameQuality, processPage, orderCorners } from './pipeline.js';

export const FILTERS = {
  color: { label: 'Color', s: { colorMode: 'color', shadows: true, whiten: false, docOnly: false } },
  gray: { label: 'Grayscale', s: { colorMode: 'gray', shadows: true, whiten: false, docOnly: false } },
  bw: { label: 'Black & White', s: { colorMode: 'bw', shadows: true, whiten: false, docOnly: false } },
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
 * deps: { makePage(blob, quadHint) -> page, editCorners(page) -> Promise, ask(msg, ok) -> Promise<bool>, getSettings() }
 * Resolves { pages, save, error? }. `pages` is the session's captured pages.
 */
export async function runScanner(deps) {
  const root = el(`
<div class="scn" role="dialog" aria-label="Document scanner">
  <video playsinline muted autoplay></video>
  <canvas class="ov"></canvas>
  <div class="flash"></div>
  <div class="top">
    <button class="pill" data-a="cancel">Cancel</button>
    <button class="pill on" data-a="auto" aria-pressed="true">Auto</button>
    <button class="pill" data-a="torch" hidden>Light</button>
  </div>
  <div class="hint" aria-live="polite">Looking for a document…</div>
  <div class="bot">
    <button class="thumb" data-a="review" aria-label="Review scans" hidden><img alt=""><b></b></button>
    <button class="shutter" data-a="shutter" aria-label="Take picture"></button>
    <button class="pill save" data-a="save" hidden>Save</button>
  </div>
</div>`);
  document.body.appendChild(root);
  const $ = s => root.querySelector(s);
  const video = $('video'), ov = $('canvas.ov'), hint = $('.hint');

  const done = (v) => { teardown(); root.remove(); resolve(v); };
  let resolve; const result = new Promise(r => { resolve = r; });

  let stream = null, wake = null, timer = null, closed = false;
  const pages = [];
  root.__pages = pages; // exposed for tests
  let auto = true, cur = null, stable = 0, miss = 0, armed = true, capturing = false, retakeAt = -1;
  let capturedQuad = null, busy = false;

  function teardown() {
    closed = true; clearTimeout(timer);
    stream?.getTracks().forEach(t => t.stop());
    wake?.release?.().catch(() => {});
  }

  // ---- camera ----------------------------------------------------------
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no camera access.');
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 3840 }, height: { ideal: 2160 } },
    });
    video.srcObject = stream;
    await video.play();
    await loadCv();
  } catch (e) {
    teardown(); root.remove();
    return { pages: [], save: false, error: e?.name === 'NotAllowedError' ? 'Camera permission was denied or is blocked here.' : (e?.message || String(e)) };
  }
  try { wake = await navigator.wakeLock?.request('screen'); } catch { /* optional */ }
  const track = stream.getVideoTracks()[0];
  if (track.getCapabilities?.().torch) $('[data-a=torch]').hidden = false;

  // ---- overlay ---------------------------------------------------------
  function frameRect() {
    const cw = ov.clientWidth, ch = ov.clientHeight, vw = video.videoWidth || 1, vh = video.videoHeight || 1;
    const k = Math.min(cw / vw, ch / vh);
    return { x: (cw - vw * k) / 2, y: (ch - vh * k) / 2, w: vw * k, h: vh * k };
  }
  function draw() {
    const dpr = window.devicePixelRatio || 1;
    if (ov.width !== ov.clientWidth * dpr) { ov.width = ov.clientWidth * dpr; ov.height = ov.clientHeight * dpr; }
    const g = ov.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, ov.clientWidth, ov.clientHeight);
    if (!cur) return;
    const f = frameRect();
    g.beginPath();
    cur.forEach((p, i) => (i ? g.lineTo : g.moveTo).call(g, f.x + p.x * f.w, f.y + p.y * f.h));
    g.closePath();
    const ready = Math.min(1, stable / 6);
    const col = issue ? '255,149,0' : '255,204,0';
    g.fillStyle = `rgba(${col},${0.18 + 0.2 * ready})`; g.fill();
    g.lineWidth = 3; g.strokeStyle = `rgb(${col})`; g.lineJoin = 'round'; g.stroke();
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
      if (!hintTimer) say(pages.length ? 'Move to the next page' : 'Looking for a document…');
    } else {
      miss = 0;
      stable = cur && dist(cur, q) < 0.03 ? stable + 1 : 0;
      cur = cur && dist(cur, q) < 0.2 ? cur.map((p, i) => ({ x: p.x * 0.4 + q[i].x * 0.6, y: p.y * 0.4 + q[i].y * 0.6 })) : q;
      if (!armed && capturedQuad && dist(capturedQuad, q) > 0.15) armed = true;
      issue = assess(fq);
      if (!hintTimer) {
        if (issue) say(issue.text);
        else say(auto ? (armed ? 'Hold steady' : 'Move to the next page') : 'Tap the shutter');
      }
      root.classList.toggle('bad', !!issue);
      if (issue?.id === 'dark' && !$('[data-a=torch]').hidden && !$('[data-a=torch]').classList.contains('on')) say('Too dark — turn on the light');
      if (auto && armed && !issue && stable >= 6) capture();
    }
    if (!q) root.classList.remove('bad');
    draw();
  }
  tick();

  // ---- capture ---------------------------------------------------------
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
      if (retakeAt >= 0 && pages[retakeAt]) { pages[retakeAt] = page; retakeAt = -1; } else pages.push(page);
      capturedQuad = hintQuad; armed = false; stable = 0;
      updateBar();
      if (page.warn) say(`Page ${pages.indexOf(page) + 1} ${page.warn}. Tap the thumbnail to review.`, 3500);
    } finally { capturing = false; }
  }

  function updateBar() {
    const n = pages.length;
    $('.thumb').hidden = $('.save').hidden = n === 0;
    if (n) { $('.thumb img').src = pages[n - 1].thumb; $('.thumb b').textContent = n; $('.thumb').classList.toggle('warn', !!pages[n - 1].warn); }
  }

  // ---- controls --------------------------------------------------------
  root.addEventListener('click', async e => {
    const b = e.target.closest('[data-a]'); if (!b || busy) return;
    const a = b.dataset.a;
    if (a === 'shutter') capture();
    if (a === 'auto') { auto = !auto; b.classList.toggle('on', auto); b.setAttribute('aria-pressed', auto); stable = 0; }
    if (a === 'torch') { const on = !b.classList.contains('on'); b.classList.toggle('on', on); try { await track.applyConstraints({ advanced: [{ torch: on }] }); } catch { /* unsupported */ } }
    if (a === 'cancel') {
      if (pages.length && !(await deps.ask(`Discard ${pages.length} scanned page${pages.length > 1 ? 's' : ''}?`, 'Discard'))) return;
      done({ pages: [], save: false });
    }
    if (a === 'save') done({ pages, save: true });
    if (a === 'review') { busy = true; await review(pages.length - 1); busy = false; updateBar(); draw(); }
  });

  // ---- review screen ----------------------------------------------------
  function review(start) {
    return new Promise(closeReview => {
      let i = Math.min(start, pages.length - 1);
      const rv = el(`
<div class="scn rev" role="dialog" aria-label="Review scans">
  <div class="top"><button class="pill" data-r="retake">Retake</button><span class="cnt"></span><button class="pill save" data-r="done">Done</button></div>
  <div class="note" hidden></div>
  <div class="stage"><button class="nav l" data-r="prev" aria-label="Previous page">‹</button><div class="pv"></div><button class="nav r" data-r="next" aria-label="Next page">›</button></div>
  <div class="strip"></div>
  <div class="filters" hidden></div>
  <div class="tools">
    <button data-r="crop"><i>✂</i>Crop</button>
    <button data-r="filter"><i>◐</i>Filters</button>
    <button data-r="rotate"><i>⟳</i>Rotate</button>
    <button data-r="delete"><i>🗑</i>Delete</button>
  </div>
</div>`);
      document.body.appendChild(rv);
      const q = s => rv.querySelector(s);
      let token = 0;

      async function render() {
        if (!pages.length) { rv.remove(); closeReview(); return; }
        i = Math.max(0, Math.min(i, pages.length - 1));
        const p = pages[i], my = ++token;
        q('.cnt').textContent = `${i + 1} of ${pages.length}`;
        q('.strip').innerHTML = pages.map((x, k) => `<img src="${x.thumb}" class="${k === i ? 'cur' : ''}${x.warn ? ' warn' : ''}" data-k="${k}" alt="page ${k + 1}${x.warn ? ' (' + x.warn + ')' : ''}">`).join('');
        const nt = q('.note'); nt.hidden = !p.warn; nt.textContent = p.warn ? `This page ${p.warn}. Tap Retake to scan it again.` : '';
        q('.filters').innerHTML = Object.entries(FILTERS).map(([k, f]) => `<button data-f="${k}" class="${(p.filter || 'auto') === k ? 'on' : ''}">${f.label}</button>`).join('');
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
        if (f) { pages[i].filter = f.dataset.f; return render(); }
        const k = e.target.closest('[data-k]'); if (k) { i = +k.dataset.k; return render(); }
        const b = e.target.closest('[data-r]'); if (!b) return;
        const r = b.dataset.r;
        if (r === 'prev') { i--; render(); }
        if (r === 'next') { i++; render(); }
        if (r === 'rotate') { pages[i].rot = ((pages[i].rot || 0) + 90) % 360; render(); }
        if (r === 'filter') q('.filters').hidden = !q('.filters').hidden;
        if (r === 'crop') { await deps.editCorners(pages[i]); render(); }
        if (r === 'delete') { pages.splice(i, 1); render(); }
        if (r === 'retake') { retakeAt = i; rv.remove(); closeReview(); }
        if (r === 'done') { rv.remove(); closeReview(); }
      });
      // swipe between pages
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
