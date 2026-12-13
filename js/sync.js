// Sync with the Golf Swing Coach home server (server/golf_sync_server.py on a
// Raspberry Pi). Every device keeps a local copy (works offline) and pushes /
// pulls changes when the server is reachable. Photos and videos from other
// devices are downloaded on demand.
import { db, blobKeys, hooks } from './db.js';

const listeners = new Set();
export const state = { status: 'off', message: '', enabled: false, serverUrl: '' };
function emit(patch) { Object.assign(state, patch); listeners.forEach((f) => f(state)); }
export const onState = (f) => { listeners.add(f); return () => listeners.delete(f); };

let cfg = { enabled: false, serverUrl: '', token: '', deleted: [] };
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

let running = null;
export function sync() {
  if (!running) running = doSync().finally(() => { running = null; });
  return running;
}

async function doSync() {
  if (!cfg.enabled) return { changed: false };
  emit({ status: 'syncing', message: 'Syncing…' });
  let changed = false;
  try {
    // 1. deletions made on this device while offline
    for (const id of [...cfg.deleted]) {
      await api(`swings/${enc(id)}`, { method: 'DELETE' });
      cfg.deleted = cfg.deleted.filter((x) => x !== id);
      await saveCfg();
    }
    const remote = await (await api('swings')).json();
    const rmap = new Map(remote.swings.map((s) => [s.id, s]));
    const tomb = remote.deleted || {};
    const local = await db.listSwings();
    const localIds = new Set(local.map((s) => s.id));
    const toPush = [], toPull = [];
    for (const sw of local) {
      const r = rmap.get(sw.id);
      const lu = sw.updatedAt || sw.createdAt;
      if (!r) {
        // deleted on another device (unless edited here since)
        if (tomb[sw.id] && tomb[sw.id] >= lu) { await db.deleteSwing(sw.id, { remote: false }); changed = true; } else toPush.push(sw);
      } else if (lu > r.updatedAt) toPush.push(sw);
      else if (r.updatedAt > lu) toPull.push(r);
    }
    for (const r of remote.swings) if (!localIds.has(r.id)) toPull.push(r);

    // 2. upload
    const total = toPush.reduce((n, sw) => n + blobKeys(sw).filter((k) => !(rmap.get(sw.id)?.blobs || []).includes(k)).length, 0);
    let done = 0;
    for (const sw of toPush) {
      const have = new Set(rmap.get(sw.id)?.blobs || []);
      const keys = blobKeys(sw);
      for (const key of keys) {
        if (have.has(key)) continue;
        const blob = await db.getLocalBlob(key);
        if (!blob) continue;
        emit({ message: `Uploading ${++done} of ${total}…` });
        await api(`blobs/${enc(key)}`, { method: 'PUT', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob });
      }
      const updatedAt = sw.updatedAt || sw.createdAt;
      const rec = { ...sw, updatedAt };
      delete rec.syncedAt;
      await api(`swings/${enc(sw.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rec) });
      // images replaced by a re-analysis
      const keep = new Set(keys);
      for (const k of have) if (!keep.has(k)) await api(`blobs/${enc(k)}`, { method: 'DELETE' });
      await db.putSwingRaw({ ...sw, updatedAt, syncedAt: Date.now() });
    }

    // 3. download records (photos and videos load when you open a swing)
    for (const [i, r] of toPull.entries()) {
      emit({ message: `Downloading ${i + 1} of ${toPull.length}…` });
      const sw = await (await api(`swings/${enc(r.id)}`)).json();
      const prev = await db.getSwing(sw.id);
      if (prev) { const nk = new Set(blobKeys(sw)); for (const k of blobKeys(prev)) if (!nk.has(k)) await db.deleteBlob(k); }
      await db.putSwingRaw({ ...sw, syncedAt: Date.now() });
      for (const a of sw.angles || []) if (a.thumbKey) await db.getBlob(a.thumbKey);
      changed = true;
    }
    cfg.lastSync = Date.now(); await saveCfg();
    emit({ status: 'ok', message: `Synced ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` });
    if (changed) window.dispatchEvent(new CustomEvent('swings-synced'));
    return { changed };
  } catch (e) {
    console.warn('sync failed', e);
    emit({ status: 'error', message: e.message });
    throw e;
  }
}

export async function init() {
  cfg = { ...cfg, ...((await db.getSetting('sync')) || {}) };
  cfg.deleted ||= [];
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
