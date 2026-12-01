// OCR with Tesseract.js (English + Italian by default). Loaded on first use.
const TESS_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
const LANG_PATH = 'https://cdn.jsdelivr.net/gh/naptha/tessdata@gh-pages/4.0.0_best_int';

let worker = null, workerLang = null;

function loadScript(src) {
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src; s.onload = res;
    s.onerror = () => rej(new Error('Could not load OCR engine (are you offline?)'));
    document.head.appendChild(s);
  });
}

export async function recognise(canvas, lang, onProgress) {
  if (!window.Tesseract) await loadScript(TESS_URL);
  if (!worker || workerLang !== lang) {
    if (worker) await worker.terminate();
    worker = await window.Tesseract.createWorker(lang.split('+'), 1, {
      langPath: LANG_PATH,
      logger: m => onProgress?.(m),
    });
    workerLang = lang;
  }
  const { data } = await worker.recognize(canvas);
  const lines = (data.lines || [])
    .map(l => ({ text: l.text.replace(/\s*\|?\s*$/, ''), x0: l.bbox.x0, y0: l.bbox.y0, x1: l.bbox.x1, y1: l.bbox.y1 }))
    .filter(l => /[\p{L}\p{N}]/u.test(l.text)); // drop scan-edge noise like "|"
  return { text: lines.map(l => l.text).join('\n'), lines };
}

export async function shutdown() { if (worker) { await worker.terminate(); worker = null; } }
