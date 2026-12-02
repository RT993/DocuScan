// Image pipeline on OpenCV.js: page detection, perspective flattening,
// cleanup, colour modes, resize to target DPI.

const OPENCV_URL = 'https://cdn.jsdelivr.net/npm/@techstark/opencv-js@4.10.0-release.1/dist/opencv.js';
export const PAPER = { a4: [8.27, 11.69], letter: [8.5, 11], legal: [8.5, 14] };
// iOS Safari limits canvas size (~16.7M px on many devices); stay under it.
export const MAX_PIXELS = 15e6;
export const MAX_SOURCE_SIDE = 4096;

let cvPromise;
/**
 * Loads OpenCV.js. Resolves with `true` — NOT with the cv object: that object
 * has a `then` method, so passing it through a Promise/await never settles.
 * Use getCv() after awaiting.
 */
export function loadCv() {
  if (cvPromise) return cvPromise;
  cvPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = OPENCV_URL;
    s.async = true;
    s.onerror = () => { cvPromise = null; reject(new Error('Could not load OpenCV (are you offline?)')); };
    s.onload = () => {
      const c = window.cv;
      const done = v => { window.cv = v; try { delete v.then; } catch { /* ignore */ } resolve(true); };
      if (c.Mat) done(c);
      else if (typeof c.then === 'function') c.then(done, e => { cvPromise = null; reject(e); });
      else c.onRuntimeInitialized = () => done(c);
    };
    document.head.appendChild(s);
  });
  return cvPromise;
}
export const getCv = () => window.cv;

/** Decode an image Blob to a canvas, honouring EXIF orientation, capped in size. */
export async function blobToCanvas(blob, maxSide = MAX_SOURCE_SIDE) {
  let bmp;
  try { bmp = await createImageBitmap(blob, { imageOrientation: 'from-image' }); }
  catch { bmp = await createImageBitmap(blob); }
  const k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return c;
}

/** Orders 4 points: top-left, top-right, bottom-right, bottom-left. */
export function orderCorners(p) {
  const bySum = [...p].sort((a, b) => (a.x + a.y) - (b.x + b.y));
  const byDiff = [...p].sort((a, b) => (a.y - a.x) - (b.y - b.x));
  return [bySum[0], byDiff[0], bySum[3], byDiff[3]];
}


/** Page outline by colour: everything unlike the surroundings (border ring) is the document. */
export function segmentQuad(cv, small, T) {
  const W = small.cols, H = small.rows;
  const rgb = T(new cv.Mat());
  cv.cvtColor(small, rgb, cv.COLOR_RGBA2RGB);
  const d = rgb.data, b = Math.max(4, Math.round(Math.min(W, H) * 0.03));
  const ch = [[], [], []];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (x < b || y < b || x >= W - b || y >= H - b) { const i = (y * W + x) * 3; ch[0].push(d[i]); ch[1].push(d[i + 1]); ch[2].push(d[i + 2]); }
  }
  const med = a => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
  const bg = ch.map(med);
  const dist = T(new cv.Mat(H, W, cv.CV_8UC1));
  const o = dist.data;
  for (let i = 0; i < W * H; i++) {
    o[i] = Math.min(255, Math.round(Math.hypot(d[i * 3] - bg[0], d[i * 3 + 1] - bg[1], d[i * 3 + 2] - bg[2])));
  }
  const blur = T(new cv.Mat());
  cv.GaussianBlur(dist, blur, new cv.Size(9, 9), 0);
  const mask = T(new cv.Mat());
  const thr = cv.threshold(blur, mask, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
  if (typeof thr === 'number' && thr < 18) return null; // no contrast with the surroundings
  const k = T(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(15, 15)));
  cv.morphologyEx(mask, mask, cv.MORPH_CLOSE, k);
  cv.morphologyEx(mask, mask, cv.MORPH_OPEN, k);
  const contours = T(new cv.MatVector()), hier = T(new cv.Mat());
  cv.findContours(mask, contours, hier, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
  let best = null, bestArea = 0;
  for (let i = 0; i < contours.size(); i++) {
    const c = contours.get(i), a = cv.contourArea(c);
    if (a > bestArea) { best?.delete(); best = c; bestArea = a; } else c.delete();
  }
  try {
    if (!best || bestArea < W * H * 0.2 || bestArea > W * H * 0.97) return null;
    const approx = new cv.Mat();
    cv.approxPolyDP(best, approx, 0.03 * cv.arcLength(best, true), true);
    let pts;
    if (approx.rows === 4) { const dd = approx.data32S; pts = [0, 1, 2, 3].map(i => ({ x: dd[i * 2] / W, y: dd[i * 2 + 1] / H })); }
    else {
      const r = cv.minAreaRect(best);
      pts = cv.RotatedRect.points(r).map(p => ({ x: Math.min(1, Math.max(0, p.x / W)), y: Math.min(1, Math.max(0, p.y / H)) }));
    }
    approx.delete();
    return orderCorners(pts);
  } finally { best?.delete(); }
}

/** Removes leftover dark strips (table, shadow) along the edges of a warped page. */
function trimBorder(cv, m) {
  const g = new cv.Mat();
  cv.cvtColor(m, g, m.channels() === 4 ? cv.COLOR_RGBA2GRAY : cv.COLOR_RGB2GRAY);
  const W = g.cols, H = g.rows, d = g.data;
  let ref = 0, n = 0;
  for (let y = Math.floor(H * 0.25); y < H * 0.75; y += 4) for (let x = Math.floor(W * 0.25); x < W * 0.75; x += 4) { ref += d[y * W + x]; n++; }
  ref /= Math.max(1, n);
  const rowMean = y => { let t = 0; for (let x = 0; x < W; x += 2) t += d[y * W + x]; return t / Math.ceil(W / 2); };
  const colMean = x => { let t = 0; for (let y = 0; y < H; y += 2) t += d[y * W + x]; return t / Math.ceil(H / 2); };
  const limit = Math.round(Math.min(W, H) * 0.08), dark = 0.72 * ref;
  let top = 0, bottom = H - 1, left = 0, right = W - 1;
  while (top < limit && rowMean(top) < dark) top++;
  while (H - 1 - bottom < limit && rowMean(bottom) < dark) bottom--;
  while (left < limit && colMean(left) < dark) left++;
  while (W - 1 - right < limit && colMean(right) < dark) right--;
  g.delete();
  const pad = top || left || H - 1 - bottom || W - 1 - right ? 2 : 0; // tiny extra inset only when something was trimmed
  const rect = new cv.Rect(left + pad, top + pad, Math.max(10, right - left + 1 - 2 * pad), Math.max(10, bottom - top + 1 - 2 * pad));
  if (rect.x + rect.width > W || rect.y + rect.height > H) return m.clone();
  const roi = m.roi(rect), out = roi.clone();
  roi.delete();
  return out;
}

/**
 * Background removal by illumination normalisation: divide by an estimate of
 * the paper's brightness so paper becomes uniform white while ink keeps its
 * colour. (Better than a threshold: keeps stamps, logos and light pencil.)
 */
function normalizeBackground(cv, m, T) {
  const planes = T(new cv.MatVector());
  cv.split(m, planes);
  const outs = T(new cv.MatVector());
  const f = 4; // estimate the paper on a 1/4 size copy: fast, and ink strokes vanish
  for (let i = 0; i < planes.size(); i++) {
    const p = planes.get(i);
    const small = new cv.Mat(), bg = new cv.Mat(), up = new cv.Mat(), out = new cv.Mat();
    cv.resize(p, small, new cv.Size(Math.max(8, Math.round(p.cols / f)), Math.max(8, Math.round(p.rows / f))), 0, 0, cv.INTER_AREA);
    const kk = Math.max(3, Math.round(Math.min(small.cols, small.rows) / 60) | 1);
    const kern = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(kk, kk));
    cv.dilate(small, small, kern); // wipes out dark ink
    const mk = Math.max(5, Math.round(Math.min(small.cols, small.rows) / 12) | 1);
    cv.medianBlur(small, bg, mk);
    cv.resize(bg, up, new cv.Size(p.cols, p.rows), 0, 0, cv.INTER_LINEAR);
    cv.divide(p, up, out, 255, -1);
    outs.push_back(out);
    [p, small, bg, up, out, kern].forEach(x => x.delete());
  }
  const merged = T(new cv.Mat());
  cv.merge(outs, merged);
  // levels: anything brighter than ~228 becomes pure white, deep ink stays dark
  const lv = T(new cv.Mat());
  cv.convertScaleAbs(merged, lv, 255 / (228 - 30), -30 * 255 / (228 - 30));
  return lv;
}

/** Turns paper white into transparency (signatures, stamps, logos). Ink colour is kept. */
export function makeTransparent(canvas) {
  const ctx = canvas.getContext('2d');
  const id = ctx.getImageData(0, 0, canvas.width, canvas.height), d = id.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    let a = 255 - Math.min(r, g, b);
    a = a < 14 ? 0 : Math.min(255, Math.round((a - 14) * 255 / (255 - 14)));
    if (a === 0) { d[i + 3] = 0; continue; }
    const k = a / 255; // un-blend ink from white paper
    d[i] = Math.max(0, Math.min(255, Math.round(255 - (255 - r) / k)));
    d[i + 1] = Math.max(0, Math.min(255, Math.round(255 - (255 - g) / k)));
    d[i + 2] = Math.max(0, Math.min(255, Math.round(255 - (255 - b) / k)));
    d[i + 3] = a;
  }
  ctx.putImageData(id, 0, 0);
  return canvas;
}

/** Brightness difference between the inside and the outside of a quad (pixel coords). */
function quadContrast(cv, gray, pts, T) {
  const mask = T(cv.Mat.zeros(gray.rows, gray.cols, cv.CV_8UC1));
  const poly = T(cv.matFromArray(4, 1, cv.CV_32SC2, pts.flatMap(p => [Math.round(p.x), Math.round(p.y)])));
  const pv = T(new cv.MatVector()); pv.push_back(poly);
  cv.fillPoly(mask, pv, new cv.Scalar(255));
  const inv = T(new cv.Mat()); cv.bitwise_not(mask, inv);
  const inside = cv.mean(gray, mask)[0];
  const outside = cv.countNonZero(inv) > gray.rows * gray.cols * 0.02 ? cv.mean(gray, inv)[0] : inside;
  return Math.abs(inside - outside);
}

/**
 * Finds the page outline. Returns 4 normalised (0..1) corners, or null.
 * Rejects blank/featureless frames, outlines that fill the whole frame, and
 * regions that do not stand out from their surroundings (opts.minContrast).
 */
export function detectQuad(cv, canvas, opts = {}) {
  const mats = [];
  const T = m => (mats.push(m), m);
  try {
    const src = T(cv.imread(canvas));
    const H = opts.height || 600, W = Math.round(src.cols * H / src.rows);
    const small = T(new cv.Mat());
    cv.resize(src, small, new cv.Size(W, H), 0, 0, cv.INTER_AREA);
    const gray = T(new cv.Mat());
    cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);

    const mean = T(new cv.Mat()), std = T(new cv.Mat());
    cv.meanStdDev(gray, mean, std);
    if (std.data64F[0] < 7) return null; // blank wall / empty desk: nothing to find

    const blur = T(new cv.Mat());
    cv.GaussianBlur(gray, blur, new cv.Size(5, 5), 0);

    const candidates = [];
    const edges = T(new cv.Mat());
    cv.Canny(blur, edges, 50, 150);
    const k = T(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5)));
    cv.dilate(edges, edges, k);
    candidates.push(edges);
    const otsu = T(new cv.Mat());
    cv.threshold(blur, otsu, 0, 255, cv.THRESH_BINARY + cv.THRESH_OTSU);
    candidates.push(otsu);

    const minArea = W * H * (opts.minArea ?? 0.2), maxArea = W * H * 0.97, minContrast = opts.minContrast ?? 10;
    for (const img of candidates) {
      const contours = T(new cv.MatVector());
      const hier = T(new cv.Mat());
      cv.findContours(img, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      const found = [];
      for (let i = 0; i < contours.size(); i++) {
        const c = contours.get(i);
        const approx = new cv.Mat();
        cv.approxPolyDP(c, approx, 0.02 * cv.arcLength(c, true), true);
        const area = cv.contourArea(approx);
        if (approx.rows === 4 && area > minArea && area < maxArea) {
          const d = approx.data32S;
          found.push({ area, px: [0, 1, 2, 3].map(j => ({ x: d[j * 2], y: d[j * 2 + 1] })) });
        }
        approx.delete(); c.delete();
      }
      found.sort((x, y) => y.area - x.area);
      for (const f of found) {
        if (quadContrast(cv, gray, f.px, T) < minContrast) continue;
        return orderCorners(f.px.map(p => ({ x: p.x / W, y: p.y / H })));
      }
    }
    return opts.segment === false ? null : segmentQuad(cv, small, T);
  } finally { mats.forEach(m => m.delete()); }
}

/**
 * Full processing of one page.
 * @param quad normalised corners or null; s = settings
 * @returns {canvas, ocrCanvas, width, height, effectiveDpi, notFound}
 */
export function processPage(cv, srcCanvas, quad, s) {
  const mats = [];
  const T = m => (mats.push(m), m);
  try {
    let img = T(cv.imread(srcCanvas)); // RGBA

    let notFound = false;
    if ((s.autoCrop || s.docOnly) && quad) {
      const W = img.cols, H = img.rows;
      const q = quad.map(p => ({ x: p.x * W, y: p.y * H }));
      const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
      const w = Math.round(Math.max(d(q[0], q[1]), d(q[3], q[2])));
      const h = Math.round(Math.max(d(q[0], q[3]), d(q[1], q[2])));
      if (w > 100 && h > 100) {
        const from = T(cv.matFromArray(4, 1, cv.CV_32FC2, q.flatMap(p => [p.x, p.y])));
        const to = T(cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w - 1, 0, w - 1, h - 1, 0, h - 1]));
        const M = T(cv.getPerspectiveTransform(from, to));
        const out = T(new cv.Mat());
        cv.warpPerspective(img, out, M, new cv.Size(w, h), cv.INTER_LINEAR, cv.BORDER_REPLICATE, new cv.Scalar());
        img = out;
        const t = trimBorder(cv, img); T(t); img = t; // drop leftover table/shadow strips
      }
    } else if (s.docOnly) notFound = true;

    // Resize to the page box at the chosen DPI (effective DPI, not optical).
    const [pw, ph] = PAPER[s.paper] || PAPER.a4;
    let f = Math.min(pw * s.dpi / img.cols, ph * s.dpi / img.rows);
    let effectiveDpi = s.dpi;
    const cap = Math.sqrt(MAX_PIXELS / (img.cols * img.rows));
    if (f > cap) { effectiveDpi = Math.round(s.dpi * cap / f); f = cap; }
    const rw = Math.max(1, Math.round(img.cols * f)), rh = Math.max(1, Math.round(img.rows * f));
    const resized = T(new cv.Mat());
    cv.resize(img, resized, new cv.Size(rw, rh), 0, 0, f < 1 ? cv.INTER_AREA : cv.INTER_CUBIC);

    let ocrCanvas = null;
    let m = T(new cv.Mat());
    cv.cvtColor(resized, m, cv.COLOR_RGBA2RGB);

    if (s.docOnly) {
      m = normalizeBackground(cv, m, T);
    } else if (s.shadows) {
      const planes = T(new cv.MatVector());
      cv.split(m, planes);
      const outs = T(new cv.MatVector());
      const k = T(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(7, 7)));
      for (let i = 0; i < planes.size(); i++) {
        const p = planes.get(i);
        const bg = new cv.Mat(), diff = new cv.Mat();
        cv.dilate(p, bg, k);
        cv.medianBlur(bg, bg, 21);
        cv.absdiff(p, bg, diff);
        cv.bitwise_not(diff, diff);
        cv.normalize(diff, diff, 0, 255, cv.NORM_MINMAX);
        outs.push_back(diff);
        p.delete(); bg.delete(); diff.delete();
      }
      const merged = T(new cv.Mat());
      cv.merge(outs, merged);
      m = merged;
    }

    if (s.colorMode !== 'color') {
      const g = T(new cv.Mat());
      cv.cvtColor(m, g, cv.COLOR_RGB2GRAY);
      m = g;
      if (s.whiten && s.colorMode === 'gray') {
        const mask = T(new cv.Mat());
        cv.threshold(m, mask, 200, 255, cv.THRESH_BINARY);
        cv.max(m, mask, m);
      }
      if (s.colorMode === 'bw') {
        // Keep a grayscale copy for OCR: thresholding erases small accents (à è ù).
        ocrCanvas = document.createElement('canvas');
        cv.imshow(ocrCanvas, m);
        const b = T(new cv.Mat());
        cv.adaptiveThreshold(m, b, 255, cv.ADAPTIVE_THRESH_GAUSSIAN_C, cv.THRESH_BINARY, 31, 15);
        m = b;
      }
    } else if (s.whiten) {
      // colour: lift near-white paper to white
      const mask = T(new cv.Mat());
      cv.threshold(m, mask, 205, 255, cv.THRESH_BINARY);
      cv.max(m, mask, m);
    }

    const canvas = document.createElement('canvas');
    cv.imshow(canvas, m);
    return { canvas, ocrCanvas: ocrCanvas || canvas, width: canvas.width, height: canvas.height, effectiveDpi, notFound };
  } finally {
    // Mats pushed after reassignments are all tracked; double-delete guarded below.
    for (const m of mats) { try { if (!m.isDeleted()) m.delete(); } catch { /* already freed */ } }
  }
}

/**
 * Frame quality for the live scanner and for flagging poor captures.
 * quad: normalised corners or null (then the whole frame is measured).
 * Returns { focus, bright, contrast, glare, area, cutoff }:
 *  focus    edge sharpness relative to contrast (higher = sharper); comparable between frames of one scene
 *  bright   mean grey level inside the page (0-255)
 *  glare    share of page pixels that are blown out (>= 250) while the page itself is not that bright
 *  area     page area as a share of the frame; cutoff: a corner touches the frame edge
 */
export function frameQuality(cv, canvas, quad) {
  const mats = [];
  const T = m => (mats.push(m), m);
  try {
    const src = T(cv.imread(canvas));
    const gray = T(new cv.Mat());
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    const W = gray.cols, H = gray.rows;
    let mask = null, area = 1, cutoff = false;
    if (quad) {
      // shrink 4% towards the centre so page borders do not skew the measurement
      const cx = quad.reduce((t, p) => t + p.x, 0) / 4, cy = quad.reduce((t, p) => t + p.y, 0) / 4;
      const px = quad.map(p => ({ x: Math.round((cx + (p.x - cx) * 0.96) * W), y: Math.round((cy + (p.y - cy) * 0.96) * H) }));
      mask = T(cv.Mat.zeros(H, W, cv.CV_8UC1));
      const poly = T(cv.matFromArray(4, 1, cv.CV_32SC2, px.flatMap(p => [p.x, p.y])));
      const pv = T(new cv.MatVector()); pv.push_back(poly);
      cv.fillPoly(mask, pv, new cv.Scalar(255));
      area = quad.reduce((t, p, i) => { const n = quad[(i + 1) % 4]; return t + (p.x * n.y - n.x * p.y); }, 0);
      area = Math.abs(area) / 2;
      cutoff = quad.some(p => p.x < 0.012 || p.x > 0.988 || p.y < 0.012 || p.y > 0.988);
    }
    const blur = T(new cv.Mat());
    cv.GaussianBlur(gray, blur, new cv.Size(3, 3), 0); // ignore sensor noise
    const lap = T(new cv.Mat());
    cv.Laplacian(blur, lap, cv.CV_64F);
    const lm = T(new cv.Mat()), ls = T(new cv.Mat());
    cv.meanStdDev(lap, lm, ls, mask || new cv.Mat());
    const gm = T(new cv.Mat()), gs = T(new cv.Mat());
    cv.meanStdDev(gray, gm, gs, mask || new cv.Mat());
    const bright = gm.data64F[0], contrast = gs.data64F[0], lapStd = ls.data64F[0];
    const hot = T(new cv.Mat());
    cv.threshold(gray, hot, 249, 255, cv.THRESH_BINARY);
    if (mask) cv.bitwise_and(hot, mask, hot);
    const total = mask ? cv.countNonZero(mask) : W * H;
    const glare = bright < 235 ? cv.countNonZero(hot) / Math.max(1, total) : 0;
    return { focus: lapStd / (contrast + 5), bright, contrast, glare, area, cutoff };
  } finally { mats.forEach(m => { try { m.delete(); } catch { /* freed */ } }); }
}
