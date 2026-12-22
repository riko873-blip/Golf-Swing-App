// Sync with the Golf Swing Coach home server (server/golf_sync_server.py on a
// Raspberry Pi). Every device keeps a local copy (works offline) and pushes /
// pulls changes when the server is reachable. Photos and videos from other
// devices are downloaded on demand.
import { db, blobKeys, roundBlobKeys, hooks } from './db.js';

const listeners = new Set();
export const state = { status: 'off', message: '', enabled: false, serverUrl: '' };
function emit(patch) { Object.assign(state, patch); listeners.forEach((f) => f(state)); }
export const onState = (f) => { listeners.add(f); return () => listeners.delete(f); };

let cfg = { enabled: false, serverUrl: '', token: '', deleted: [], deletedRounds: [] };
const saveCfg = () => db.setSetting('sync', cfg);
const base = () => cfg.serverUrl.replace(/\/+$/, '');

class SyncError extends Error {}

async function api(path, opts = {}) {
  let r;
  try {
    r = await fetch(`${base()}/api/${path}`, { ...opts, headers: { Authorization: `Bearer ${cfg.token}`, ...(opts.headers || {}) } });
  } catch {
    throw new SyncError('Home server not reachable (is Tailscale on?)');
  }
  if (r.status === 401) throw new SyncError('Wrong access code');
  if (!r.ok) {
    let msg = `Server error ${r.status}`;
    try { msg = (await r.json()).error || msg; } catch { /* ignore */ }
    throw new SyncError(msg);
  }
  return r;
}
const enc = encodeURIComponent;

hooks.fetchRemote = async (key) => {
  if (!cfg.enabled) return undefined;
  const r = await api(`blobs/${enc(key)}`).catch(() => null);
  return r ? r.blob() : undefined;
};

let timer;
function schedule(ms = 1500) {
  if (!cfg.enabled) return;
  clearTimeout(timer);
  timer = setTimeout(() => sync().catch(() => {}), ms);
}
hooks.onChange = () => schedule();
hooks.onDelete = async (sw) => {
  if (!cfg.enabled) return;
  if (!cfg.deleted.includes(sw.id)) cfg.deleted.push(sw.id);
  await saveCfg();
  schedule(200);
};
hooks.onDeleteRound = async (r) => {
  if (!cfg.enabled) return;
  if (!cfg.deletedRounds.includes(r.id)) cfg.deletedRounds.push(r.id);
  await saveCfg();
  schedule(200);
};

// The two synced collections share one protocol: list, PUT/GET record, blobs by key.
const KINDS = {
  swings: {
    delKey: 'deleted', list: () => db.listSwings(), get: (id) => db.getSwing(id), putRaw: (r) => db.putSwingRaw(r),
    remove: (id) => db.deleteSwing(id, { remote: false }), keys: blobKeys,
    afterPull: async (sw) => { for (const a of sw.angles || []) if (a.thumbKey) await db.getBlob(a.thumbKey); },
  },
  rounds: {
    delKey: 'deletedRounds', list: () => db.listRounds(), get: (id) => db.getRound(id), putRaw: (r) => db.putRoundRaw(r),
    remove: (id) => db.deleteRound(id, { remote: false }), keys: roundBlobKeys, afterPull: async () => {},
  },
};

let running = null;
export function sync() {
  if (!running) running = doSync().finally(() => { running = null; });
  return running;
}

async function syncKind(kind) {
  const K = KINDS[kind];
  let changed = false;
  // 1. deletions made on this device while offline
  for (const id of [...cfg[K.delKey]]) {
    await api(`${kind}/${enc(id)}`, { method: 'DELETE' });
    cfg[K.delKey] = cfg[K.delKey].filter((x) => x !== id);
    await saveCfg();
  }
  const remote = await (await api(kind)).json();
  const items = remote[kind] || [];
  const rmap = new Map(items.map((s) => [s.id, s]));
  const tomb = remote.deleted || {};
  const local = await K.list();
  const localIds = new Set(local.map((s) => s.id));
  const toPush = [], toPull = [];
  for (const rec of local) {
    const r = rmap.get(rec.id);
    const lu = rec.updatedAt || rec.createdAt;
    if (!r) {
      // deleted on another device (unless edited here since)
      if (tomb[rec.id] && tomb[rec.id] >= lu) { await K.remove(rec.id); changed = true; } else toPush.push(rec);
    } else if (lu > r.updatedAt) toPush.push(rec);
    else if (r.updatedAt > lu) toPull.push(r);
  }
  for (const r of items) if (!localIds.has(r.id)) toPull.push(r);

  // 2. upload
  const total = toPush.reduce((n, rec) => n + K.keys(rec).filter((k) => !(rmap.get(rec.id)?.blobs || []).includes(k)).length, 0);
  let done = 0;
  for (const rec of toPush) {
    const have = new Set(rmap.get(rec.id)?.blobs || []);
    const keys = K.keys(rec);
    for (const key of keys) {
      if (have.has(key)) continue;
      const blob = await db.getLocalBlob(key);
      if (!blob) continue;
      emit({ message: `Uploading ${++done} of ${total}…` });
      await api(`blobs/${enc(key)}`, { method: 'PUT', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
    }
    const updatedAt = rec.updatedAt || rec.createdAt;
    const out = { ...rec, updatedAt };
    delete out.syncedAt;
    await api(`${kind}/${enc(rec.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(out) });
    // images replaced by a re-analysis
    const keep = new Set(keys);
    for (const k of have) if (!keep.has(k)) await api(`blobs/${enc(k)}`, { method: 'DELETE' });
    await K.putRaw({ ...rec, updatedAt, syncedAt: Date.now() });
  }

  // 3. download records (photos and videos load when you open them)
  for (const [i, r] of toPull.entries()) {
    emit({ message: `Downloading ${i + 1} of ${toPull.length}…` });
    const rec = await (await api(`${kind}/${enc(r.id)}`)).json();
    const prev = await K.get(rec.id);
    if (prev) { const nk = new Set(K.keys(rec)); for (const k of K.keys(prev)) if (!nk.has(k)) await db.deleteBlob(k); }
    await K.putRaw({ ...rec, syncedAt: Date.now() });
    await K.afterPull(rec);
    changed = true;
  }
  return changed;
}

async function doSync() {
  if (!cfg.enabled) return { changed: false };
  emit({ status: 'syncing', message: 'Syncing…' });
  try {
    const changed = await syncKind('swings');
    let roundsChanged = false;
    try { roundsChanged = await syncKind('rounds'); } catch (e) {
      // a home server that has not been updated yet has no /api/rounds
      if (!/Server error 404|Not found/.test(e.message)) throw e;
    }
    cfg.lastSync = Date.now(); await saveCfg();
    emit({ status: 'ok', message: `Synced ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` });
    if (changed) window.dispatchEvent(new CustomEvent('swings-synced'));
    if (roundsChanged) window.dispatchEvent(new CustomEvent('rounds-synced'));
    return { changed: changed || roundsChanged };
  } catch (e) {
    console.warn('sync failed', e);
    emit({ status: 'error', message: e.message });
    throw e;
  }
}

// Course search and scorecards (OpenGolfAPI, free, no key). Through the home
// server when connected (avoids browser CORS limits), otherwise directly.
const COURSE_API = 'https://api.opengolfapi.org/api/v1/courses';
async function courseGet(path) {
  if (cfg.enabled) return (await api(`courses/${path}`)).json();
  let r;
  try { r = await fetch(`${COURSE_API}/${path}`); } catch { throw new SyncError('Course search needs the home server: connect it in Settings.'); }
  if (!r.ok) throw new SyncError(`Course search error ${r.status}`);
  return r.json();
}
export const searchCourses = (q, state = '', geo = null) => {
  const ps = new URLSearchParams({ limit: '50' });
  if (q) ps.set('q', q);
  if (state) ps.set('state', state);
  if (geo) for (const [k, v] of Object.entries(geo)) ps.set(k, String(v));
  return courseGet(`search?${ps}`);
};
export const getCourse = (id) => courseGet(enc(id));

// Put a course and tee on the list the Garmin watch downloads.
export async function sendCourseToWatch({ course, courseId, place, tees, rating, slope, holes }) {
  if (!cfg.enabled) throw new SyncError('Connect to your home server (Settings) to send courses to the watch.');
  const body = { course, courseId, place, tees, rating, slope, holes: holes.map(({ par, yds, hcp }) => ({ par, yds, hcp })) };
  await api('watch-courses', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

// Read a photo of a paper scorecard on the home server (which asks Claude).
export async function readScorecard(blob, onProgress) {
  if (!cfg.enabled) throw new SyncError('Connect to your home server (Settings) to read scorecards automatically.');
  const r = await (await api('scorecard', { method: 'POST', headers: { 'Content-Type': blob.type || 'image/jpeg' }, body: blob })).json();
  if (!r.job) return r; // older server answered directly
  // The Pi reads it in the background (a minute or more); check every few seconds.
  const t0 = Date.now();
  while (Date.now() - t0 < 15 * 60 * 1000) {
    await new Promise((ok) => setTimeout(ok, 3000));
    const j = await (await api(`scorecard/${enc(r.job)}`)).json();
    if (j.status === 'done') return j.result;
    if (j.status === 'error') throw new SyncError(j.error);
    onProgress?.(Math.round((Date.now() - t0) / 1000));
  }
  throw new SyncError('Reading the scorecard took too long. You can enter the scores by hand.');
}

export async function init() {
  cfg = { ...cfg, ...((await db.getSetting('sync')) || {}) };
  cfg.deleted ||= [];
  cfg.deletedRounds ||= [];
  // When the app is opened from the home server itself, default to it.
  if (!cfg.serverUrl && !/github\.io$|^localhost$|^127\./.test(location.hostname)) {
    const ok = await fetch('api/ping').then((r) => r.status === 401 || r.ok).catch(() => false);
    if (ok) cfg.serverUrl = location.origin + location.pathname.replace(/\/[^/]*$/, '');
  }
  emit({ enabled: cfg.enabled, serverUrl: cfg.serverUrl });
  if (cfg.enabled) sync().catch(() => {});
  // catch up whenever the app comes back to the foreground or goes online
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') schedule(300); });
  window.addEventListener('online', () => schedule(300));
}

export async function connect(serverUrl, token) {
  const prev = { ...cfg };
  cfg.serverUrl = serverUrl.trim().replace(/\/+$/, '');
  cfg.token = token.trim();
  if (!/^https?:\/\//.test(cfg.serverUrl)) { cfg = prev; throw new Error('The server address should start with https://'); }
  try { await api('ping'); } catch (e) { cfg = prev; throw e; }
  cfg.enabled = true; await saveCfg();
  emit({ enabled: true, serverUrl: cfg.serverUrl });
  return sync();
}

// A link that connects another device in one tap (it carries the access code).
export function pairLink() {
  if (!cfg.enabled) return '';
  return `${base()}/#/connect?code=${enc(cfg.token)}`;
}
export const appBase = () => location.origin + location.pathname.replace(/\/[^/]*$/, '');

export async function disconnect() {
  cfg.enabled = false; await saveCfg();
  emit({ enabled: false, status: 'off', message: '' });
}
