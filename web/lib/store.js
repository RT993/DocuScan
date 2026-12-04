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

