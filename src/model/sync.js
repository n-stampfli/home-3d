// Keeps the project in step with the server. The browser copy (localStorage) stays as the
// offline fallback. Every save sends the server rev it was based on; if another device saved
// in between, the server answers 409: we then merge this device's changes onto the newer version
// (merge.js, based on the server version we last had, kept as home3d.base) and save the result,
// so edits made offline are not lost. Without that base we load the newer version as before.
import { app, hooks, migrate, adopt, BGKEY } from './store.js';
import { mergeProjects } from './merge.js';
import { uploadModels } from '../feature/model-upload.js';

const PID = 'home', API = `./api/projects/${PID}`;
const REV = 'home3d.rev', DIRTY = 'home3d.dirty', BGPEND = 'home3d.bgPending', BASE = 'home3d.base';
const ls = {
  get: k => { if (app.readOnly && k === DIRTY) return null; try { return localStorage.getItem(k); } catch (_) { return null; } },
  set: (k, v) => { if (app.readOnly) return; try { localStorage.setItem(k, v); } catch (_) { } },
  del: k => { if (app.readOnly) return; try { localStorage.removeItem(k); } catch (_) { } },
};

export const sync = { state: 'local', updated: 0 }; // state: local | saving | saved | offline
let rev = +ls.get(REV) || 0, timer = null, pushing = false, again = false, cb = { status() { }, loaded() { } };

async function req(method, url, body, type = 'application/json') {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 8000);
  try {
    return await fetch(url, { method, body, headers: body ? { 'Content-Type': type } : {}, signal: ac.signal, cache: 'no-store' });
  } finally { clearTimeout(t); }
}
function setState(s) { sync.state = s; cb.status(s); }
export const bgUrl = img => `${API}/bg?v=${encodeURIComponent(img)}`;

// The server version (rev + project) our local edits start from: what the next merge compares against.
// Deleted first, so a failed write (storage full) leaves no stale base; a base is used only for its rev.
function setBase(r, json) { ls.del(BASE); ls.set(BASE, `{"rev":${r},"p":${json}}`); }
function getBase() { try { const b = JSON.parse(ls.get(BASE)); return b && b.rev === rev && b.p ? b.p : null; } catch (_) { return null; } }

function show(p) {
  adopt(p);
  // a plan image saved on another device: load it from the server
  if (p.bg && p.bg.img && ls.get(BGPEND) !== p.bg.img) app.bgData = bgUrl(p.bg.img);
  if (!p.bg) app.bgData = null;
}

function takeServer(d) {
  const p = migrate(d.project); if (!p) return false;
  rev = d.rev; sync.updated = d.updated; ls.set(REV, rev); ls.del(DIRTY);
  setBase(rev, JSON.stringify(p));
  show(p);
  return true;
}

// Another device saved a newer version d: put this device's changes on top of it. The result is
// shown and marked unsaved (the caller sends it). Returns the message, or null if no merge was possible.
function mergeServer(d) {
  const b = getBase(), s = migrate(d.project);
  if (!b || !s) return null;
  const { project, clashes } = mergeProjects(b, app.S, s);
  const p = migrate(project); if (!p) return null;
  rev = d.rev; sync.updated = d.updated; ls.set(REV, rev);
  setBase(rev, JSON.stringify(s));
  show(p); ls.set(DIRTY, '1');
  return 'Another device saved changes in the meantime. Added your changes to that version' +
    (clashes ? ', and where both changed the same thing, kept the change made here.' : '.');
}

async function pushBgIfPending() {
  const img = ls.get(BGPEND);
  if (!img || !app.S.bg || app.S.bg.img !== img || !app.bgData || !app.bgData.startsWith('data:')) { if (img && (!app.S.bg || app.S.bg.img !== img)) ls.del(BGPEND); return true; }
  const blob = await (await fetch(app.bgData)).blob();
  const r = await req('PUT', `${API}/bg?img=${encodeURIComponent(img)}`, blob, blob.type || 'image/png');
  if (!r.ok) return false;
  ls.del(BGPEND);
  return true;
}

// Send the current project. Called (debounced) after every change.
async function push() {
  if (app.readOnly) return; // TV mode: read only
  if (pushing) { again = true; return; }
  pushing = true; setState('saving');
  try {
    if (!(await pushBgIfPending())) throw new Error('image');
    if (!(await uploadModels(app.S))) throw new Error('model'); // models before the project that uses them
    const sent = JSON.stringify(app.S);
    const r = await req('PUT', API, `{"base_rev":${rev},"project":${sent}}`);
    if (r.status === 409) {
      const d = await (await req('GET', API)).json();
      const msg = mergeServer(d);
      if (msg) { cb.loaded(msg); again = true; setState('saving'); } // send the merged version
      else { if (takeServer(d)) cb.loaded('Changed on another device. Loaded that version, your last change was not saved.'); setState('saved'); }
    } else if (r.ok) {
      const d = await r.json(); rev = d.rev; sync.updated = d.updated; ls.set(REV, rev); ls.del(DIRTY); setBase(rev, sent); setState('saved');
    } else throw new Error('HTTP ' + r.status);
  } catch (_) { setState('offline'); }
  pushing = false;
  if (again) { again = false; schedule(); }
}
function schedule() { clearTimeout(timer); timer = setTimeout(push, 500); }

// Check for a newer version saved by another device.
export async function pull({ busy } = {}) {
  if (ls.get(DIRTY)) { schedule(); return; }
  try {
    const r = await req('GET', `${API}/meta`);
    if (r.status === 404) { ls.set(DIRTY, '1'); schedule(); return; }
    if (!r.ok) throw 0;
    const m = await r.json();
    if (sync.state === 'offline') setState('saved');
    sync.updated = m.updated;
    if (m.rev === rev || (busy && busy())) return;
    const d = await (await req('GET', API)).json();
    if (takeServer(d)) cb.loaded('Loaded the newer version from your other device.');
  } catch (_) { setState('offline'); }
}

// Start: load the server copy, or upload the local one if the server has none yet.
export async function initSync(callbacks, busy) {
  cb = callbacks;
  hooks.changed = () => { ls.set(DIRTY, '1'); schedule(); };
  try {
    const r = await req('GET', API);
    if (r.status === 404) { ls.set(DIRTY, '1'); if (app.bgData && app.bgData.startsWith('data:') && app.S.bg) { app.S.bg.img = app.S.bg.img || Date.now().toString(36); ls.set(BGPEND, app.S.bg.img); } await push(); return 'uploaded'; }
    if (!r.ok) throw 0;
    const d = await r.json();
    const dirty = ls.get(DIRTY);
    if (dirty && d.rev === rev) { await push(); return 'pushed'; } // offline edits on top of the latest version
    const msg = dirty && mergeServer(d); // offline edits, and another device saved meanwhile
    if (msg) { cb.loaded(msg); await push(); return 'merged'; }
    takeServer(d); setState('saved'); return dirty ? 'conflict' : 'loaded';
  } catch (_) { setState('offline'); return 'offline'; }
  finally {
    const check = () => { if (document.visibilityState === 'visible') pull({ busy }); };
    document.addEventListener('visibilitychange', check);
    addEventListener('focus', check);
    setInterval(check, 20000);
  }
}

// A new plan image: remember it locally, then upload with the next save.
export function newBg(img) { ls.set(BGPEND, img); }
export function removeBg() { if (app.readOnly) return; ls.del(BGPEND); req('DELETE', `${API}/bg`).catch(() => { }); try { localStorage.removeItem(BGKEY); } catch (_) { } }
