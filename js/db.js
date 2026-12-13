// Tiny IndexedDB wrapper: swing records + binary blobs (videos, images).
const DB_NAME = 'golf-swing-coach';
let dbp;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (e.oldVersion < 1) {
        db.createObjectStore('swings', { keyPath: 'id' });
        db.createObjectStore('blobs');
        db.createObjectStore('settings');
      }
      if (e.oldVersion < 2) db.createObjectStore('rounds', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    const r = fn(s);
    if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Storage transaction aborted (the phone may be out of space).'));
  });
}

// set by sync.js
export const hooks = {};

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const db = {
  listSwings: async () => (await tx('swings', 'readonly', (s) => s.getAll())).sort((a, b) => b.createdAt - a.createdAt),
  getSwing: (id) => tx('swings', 'readonly', (s) => s.get(id)),
  // putSwing marks a local edit (to be synced); putSwingRaw stores as-is (used by sync)
  putSwing: async (sw) => {
    sw.updatedAt = Date.now();
    await tx('swings', 'readwrite', (s) => s.put(sw));
    hooks.onChange?.(sw);
  },
  putSwingRaw: (sw) => tx('swings', 'readwrite', (s) => s.put(sw)),
  deleteSwing: async (id, { remote = true } = {}) => {
    const sw = await db.getSwing(id);
    if (sw) for (const k of blobKeys(sw)) await db.deleteBlob(k);
    await tx('swings', 'readwrite', (s) => s.delete(id));
    if (sw && remote) hooks.onDelete?.(sw);
  },
  // golf rounds (scores), same pattern as swings
  listRounds: async () => (await tx('rounds', 'readonly', (s) => s.getAll())).sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.createdAt - a.createdAt),
  getRound: (id) => tx('rounds', 'readonly', (s) => s.get(id)),
  putRound: async (r) => {
    r.updatedAt = Date.now();
    await tx('rounds', 'readwrite', (s) => s.put(r));
    hooks.onChange?.(r);
  },
  putRoundRaw: (r) => tx('rounds', 'readwrite', (s) => s.put(r)),
  deleteRound: async (id, { remote = true } = {}) => {
    const r = await db.getRound(id);
    if (r) for (const k of roundBlobKeys(r)) await db.deleteBlob(k);
    await tx('rounds', 'readwrite', (s) => s.delete(id));
    if (r && remote) hooks.onDeleteRound?.(r);
  },
  getLocalBlob: (k) => tx('blobs', 'readonly', (s) => s.get(k)),
  // Falls back to the cloud copy (if sync is on) and caches it on this device.
  getBlob: async (k) => {
    if (!k) return undefined;
    const b = await db.getLocalBlob(k);
    if (b || !hooks.fetchRemote) return b;
    try {
      const r = await hooks.fetchRemote(k);
      if (r) await db.putBlob(k, r);
      return r;
    } catch (e) { console.warn('remote fetch failed', k, e); return undefined; }
  },
  putBlob: (k, b) => tx('blobs', 'readwrite', (s) => s.put(b, k)),
  deleteBlob: (k) => tx('blobs', 'readwrite', (s) => s.delete(k)),
  getSetting: (k) => tx('settings', 'readonly', (s) => s.get(k)),
  setSetting: (k, v) => tx('settings', 'readwrite', (s) => s.put(v, k)),
};

export function blobKeys(sw) {
  const keys = [];
  for (const a of sw.angles || []) {
    if (a.videoKey) keys.push(a.videoKey);
    if (a.keyFramesKey) keys.push(a.keyFramesKey);
    if (a.thumbKey) keys.push(a.thumbKey);
    if (a.seriesKey) keys.push(a.seriesKey);
    for (const f of a.findings || []) if (f.imageKey) keys.push(f.imageKey);
  }
  return keys;
}

export const roundBlobKeys = (r) => (r.photoKey ? [r.photoKey] : []);

const toDataURL = (b) => new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
const fromDataURL = async (u) => (await fetch(u)).blob();

// Backup file: swing records + images (videos optional, they are large).
export async function exportLibrary({ includeVideos = false } = {}) {
  const swings = await db.listSwings();
  const blobs = {};
  for (const sw of swings) {
    for (const k of blobKeys(sw)) {
      if (!includeVideos && k.endsWith(':video')) continue;
      const b = await db.getBlob(k);
      if (b) blobs[k] = await toDataURL(b);
    }
  }
  const rounds = await db.listRounds();
  for (const r of rounds) for (const k of roundBlobKeys(r)) { const b = await db.getBlob(k); if (b) blobs[k] = await toDataURL(b); }
  return new Blob([JSON.stringify({ app: 'golf-swing-coach', version: 1, exportedAt: new Date().toISOString(), swings, rounds, blobs })], { type: 'application/json' });
}

export async function importLibrary(file) {
  const data = JSON.parse(await file.text());
  if (data.app !== 'golf-swing-coach') throw new Error('That file is not a Golf Swing Coach backup.');
  let n = 0;
  for (const [k, u] of Object.entries(data.blobs || {})) await db.putBlob(k, await fromDataURL(u));
  for (const sw of data.swings || []) {
    for (const a of sw.angles || []) if (a.videoKey && !(a.videoKey in (data.blobs || {})) && !(await db.getBlob(a.videoKey))) a.videoKey = null;
    await db.putSwing(sw); n++;
  }
  for (const r of data.rounds || []) { await db.putRound(r); n++; }
  return n;
}
