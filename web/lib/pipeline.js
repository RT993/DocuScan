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

/** Finds the page outline. Returns 4 normalised (0..1) corners, or null. */
export function detectQuad(cv, canvas) {
  const mats = [];
  const T = m => (mats.push(m), m);
  try {
    const src = T(cv.imread(canvas));
    const H = 600, W = Math.round(src.cols * H / src.rows);
    const small = T(new cv.Mat());
    cv.resize(src, small, new cv.Size(W, H), 0, 0, cv.INTER_AREA);
    const gray = T(new cv.Mat());
    cv.cvtColor(small, gray, cv.COLOR_RGBA2GRAY);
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

    const minArea = W * H * 0.2;
    for (const img of candidates) {
      const contours = T(new cv.MatVector());
      const hier = T(new cv.Mat());
      cv.findContours(img, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
      let best = null, bestArea = 0;
      for (let i = 0; i < contours.size(); i++) {
        const c = contours.get(i);
        const approx = new cv.Mat();
        cv.approxPolyDP(c, approx, 0.02 * cv.arcLength(c, true), true);
        const area = cv.contourArea(approx);
        if (approx.rows === 4 && area > minArea && area < W * H * 0.995 && area > bestArea) {
          best?.delete();
          best = approx; bestArea = area;
        } else approx.delete();
        c.delete();
      }
      if (best) {
        const d = best.data32S;
        const pts = [0, 1, 2, 3].map(i => ({ x: d[i * 2] / W, y: d[i * 2 + 1] / H }));
        best.delete();
        return orderCorners(pts);
      }
    }
    return null;
  } finally { mats.forEach(m => m.delete()); }
}

/**
 * Full processing of one page.
 * @param quad normalised corners or null; s = settings
 * @returns {canvas, ocrCanvas, width, height, effectiveDpi}
 */
export function processPage(cv, srcCanvas, quad, s) {
  const mats = [];
  const T = m => (mats.push(m), m);
  try {
    let img = T(cv.imread(srcCanvas)); // RGBA

    if (s.autoCrop && quad) {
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
      }
    }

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

    if (s.shadows) {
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
    return { canvas, ocrCanvas: ocrCanvas || canvas, width: canvas.width, height: canvas.height, effectiveDpi };
  } finally {
    // Mats pushed after reassignments are all tracked; double-delete guarded below.
    for (const m of mats) { try { if (!m.isDeleted()) m.delete(); } catch { /* already freed */ } }
  }
}
