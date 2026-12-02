// Library in IndexedDB (documents + blobs); folders/presets in localStorage.
const DB = 'docuscan', STORE = 'docs';

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function tx(mode, fn) {
  const db = await open();
  return new Promise((res, rej) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => res(out.result);
    t.onerror = () => rej(t.error);
  });
}

export const putDoc = d => tx('readwrite', s => s.put(d));
export const deleteDoc = id => tx('readwrite', s => s.delete(id));
export const allDocs = async () =>
  (await tx('readonly', s => s.getAll())).sort((a, b) => b.createdAt - a.createdAt);

export function search(docs, q, folder) {
  const n = q.trim().toLowerCase();
  return docs.filter(d => (!folder || d.folder === folder) &&
    (!n || d.title.toLowerCase().includes(n) || (d.ocrText || '').toLowerCase().includes(n)));
}

const ls = {
  get(k, def) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch { return def; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
export const getFolders = () => ls.get('folders', ['Inbox']);
export const addFolder = n => { const f = getFolders(); if (n && !f.includes(n)) { f.push(n); ls.set('folders', f); } return f; };

export const DEFAULT_PRESETS = [
  { name: 'Text document (300 dpi, B&W)', s: { dpi: 300, colorMode: 'bw', format: 'spdf' } },
  { name: 'Receipt (200 dpi, grayscale)', s: { dpi: 200, colorMode: 'gray', whiten: true, format: 'spdf' } },
  { name: 'Fine print / graphics (600 dpi, colour)', s: { dpi: 600, colorMode: 'color', shadows: false, format: 'pdf' } },
  { name: 'Document only — background removed', s: { dpi: 300, colorMode: 'color', docOnly: true, transparent: false, shadows: false, whiten: false, format: 'spdf' } },
  { name: 'Signature / stamp — transparent PNG', s: { dpi: 300, colorMode: 'color', docOnly: true, transparent: true, runOcr: false, shadows: false, whiten: false, format: 'png' } },
  { name: 'Photo (JPEG, colour)', s: { dpi: 300, colorMode: 'color', shadows: false, runOcr: false, format: 'jpeg' } },
];
const custom = () => ls.get('presets', []);
const BASE = { docOnly: false, transparent: false };
export const getPresets = () => [...DEFAULT_PRESETS.map(d => ({ ...d, s: { ...BASE, ...d.s } })), ...custom().filter(c => !DEFAULT_PRESETS.some(d => d.name === c.name))];
export const savePreset = p => {
  const list = custom().filter(x => x.name !== p.name); list.push(p); ls.set('presets', list); return getPresets();
};
