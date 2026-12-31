// 3D model files waiting to be uploaded to the server. Kept in memory and
// also in this browser's IndexedDB (a model can be up to 50 MB, too big for localStorage): a model
// chosen while offline survives a page reload and is uploaded when the server answers again.
// sync.js calls uploadModels() before every project save, so the server always has the model
// before it has a project that points to it (same idea as the plan image).
// If IndexedDB is missing or fails (private window, quota), it works as before: memory only.
export const MODEL_ID = /^[A-Za-z0-9_-]{1,40}$/;
export const MAX_MODEL = 50 * 1024 * 1024;
export const modelApi = id => `./api/models/${encodeURIComponent(id)}`;
export const pending = new Map(); // model id -> Blob (type model/gltf-binary or model/gltf+json)

const DB = 'home3d', STORE = 'pendingModels';
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }).catch(() => null);
  return dbp;
}
async function tx(mode, fn) {
  const d = await db(); if (!d) return null;
  return new Promise(res => {
    let out;
    try {
      const t = d.transaction(STORE, mode), r = fn(t.objectStore(STORE));
      if (r) r.onsuccess = () => { out = r.result; };
      t.oncomplete = () => res(out); t.onerror = t.onabort = () => res(null);
    } catch (_) { res(null); }
  });
}
const keep = (id, blob) => tx('readwrite', s => s.put(blob, id));
const drop = id => tx('readwrite', s => s.delete(id));

let readOnly = false;
// A model the user just chose: upload with the next save, and keep it on disk until then.
export function addPending(id, blob) {
  pending.set(id, blob);
  if (!readOnly) keep(id, blob);
}

// Start-up: bring back models chosen before a reload that never reached the server. `used` = the
// model ids the project in this browser points to; the others can never be needed again (ids are
// made on this device), so they are deleted. Resolves to the ids that came back.
let restoreP = null;
export function restorePending(used, ro = false) {
  readOnly = ro;
  if (ro || typeof indexedDB === 'undefined') return (restoreP = Promise.resolve([]));
  return (restoreP = (async () => {
    const ids = (await tx('readonly', s => s.getAllKeys())) || [], back = [];
    for (const id of ids) {
      if (!used.has(id) || pending.has(id)) { if (!pending.has(id)) await drop(id); continue; }
      const blob = await tx('readonly', s => s.get(id));
      if (blob instanceof Blob) { pending.set(id, blob); back.push(id); } else await drop(id);
    }
    return back;
  })().catch(() => []));
}
export const restored = () => restoreP || Promise.resolve([]);

export async function uploadModels(S) {
  await restored();
  const used = new Set([...(S.items || []), ...(S.lights || [])].map(i => i.model).filter(Boolean));
  for (const [id, blob] of pending) {
    if (!used.has(id)) continue; // not used right now; kept in case undo brings it back
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 120000);
    let r;
    try { r = await fetch(modelApi(id), { method: 'PUT', body: blob, headers: { 'Content-Type': blob.type }, signal: ac.signal }); }
    catch (_) { return false; } // offline: try again with the next save
    finally { clearTimeout(t); }
    if (r.ok || (r.status >= 400 && r.status < 500)) { pending.delete(id); await drop(id); } // 4xx: the server will never take it
    else return false;
  }
  return true;
}
