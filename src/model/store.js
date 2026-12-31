// Project data, saving and undo. Units: metres and degrees.
// The JSON format is the v1 format plus a `version` field; v1 exports (no version) load unchanged.
import { K, OP } from './catalog.js';
import { uid } from '../util.js';
import { normFloors } from './floors.js';
import { cleanSite } from './sun.js';

export const KEY = 'home3d.v1', BGKEY = 'home3d.bg', VERSION = 1;

// Shared app state. Modules read and write these fields directly.
export const app = {
  S: null,          // the project
  hist: [], last: '',
  redo: [],         // redo stack (ui/redo.js); cleared by commit() and adopt()
  sel: null,        // {t:'wall'|'item'|'light'|'handle', id, end?}
  floor: null,      // id of the floor being edited (session only, see floors.js)
  multi: [],        // multi-select group: 2+ refs {t, id} (app.sel is null then), else empty; see tools/multiselect.js
  tool: 'select', view: '3d', night: false,
  bgData: null,     // plan image as data URL (kept only in this browser)
  calLine: null, fresh: false,
  readOnly: false,  // TV mode (feature/tv.js): never save, never push, never write localStorage
};

export function sample() {
  const W = (x1, z1, x2, z2, ops = []) => ({ id: uid(), x1, z1, x2, z2, t: .15, ops: ops.map(o => ({ id: uid(), ...OP[o[0]], pos: o[1], ...(o[2] ? { w: o[2] } : {}) })) });
  const I = (k, x, z, r = 0) => ({ id: uid(), k, x, z, r, w: K[k].w, d: K[k].d, h: K[k].h, c: K[k].c });
  const L = (x, z, y = 2.35, c = '#ffd8a8') => ({ id: uid(), x, z, y, c, i: 1.2, on: true, ent: '' });
  return {
    version: VERSION, wallH: 2.5, bg: null,
    walls: [W(-4, -3, 4, -3, [['window', 2, 1.6], ['window', 6.5]]), W(4, -3, 4, 3, [['window', 3]]), W(4, 3, -4, 3, [['door', 6.8, 1]]), W(-4, 3, -4, -3, [['window', 3, 1.6]]), W(1, -3, 1, 3, [['door', 4.2]])],
    items: [I('rug', -2.3, -.6, 90), I('sofa', -3.45, -.6, 90), I('coffee', -2.3, -.6, 90), I('tv', .72, -.6, -90), I('table', -1, 1.8), I('chair', -1.35, 1.15), I('chair', -.65, 1.15), I('chair', -1.35, 2.45, 180), I('chair', -.65, 2.45, 180), I('plant', -3.6, -2.6), I('bed', 2.9, -1.6, -90), I('wardrobe', 2.5, 2.62, 180), I('desk', 1.38, -.1, 90), I('chair', 1.9, -.1, -90)],
    lights: [L(-2, -.6), L(-1, 1.8, 1.9, '#ffe2b8'), L(2.6, 0)],
  };
}

// Turn any saved or imported object into the current format, or null if it is not a project.
export function migrate(o) {
  if (!o || typeof o !== 'object' || !Array.isArray(o.walls)) return null;
  return {
    version: VERSION,
    wallH: +o.wallH || 2.5,
    bg: o.bg && typeof o.bg === 'object' ? o.bg : null,
    walls: o.walls.map(w => ({ ...w, t: +w.t || .15, ops: Array.isArray(w.ops) ? w.ops : [] })),
    items: (Array.isArray(o.items) ? o.items : []).filter(i => K[i.k]).map(i => i.model === undefined || /^[A-Za-z0-9_-]{1,40}$/.test(i.model) ? i : (({ model, modelName, ...r }) => r)(i)), // optional `model` id (3D model)
    lights: Array.isArray(o.lights) ? o.lights : [],
    ...(cleanLayouts(o.layouts) ? { layouts: cleanLayouts(o.layouts) } : {}), // optional, layouts.js
    // optional room names: [{id, name, x, z}], x/z = a point inside the room
    ...(Array.isArray(o.rooms) ? { rooms: o.rooms.filter(r => r && r.id && typeof r.name === 'string' && isFinite(r.x) && isFinite(r.z)) } : {}),
    floors: normFloors(o.floors), // optional; missing = one ground floor (objects without `f` are on it)
    ...(cleanSite(o.site) ? { site: cleanSite(o.site) } : {}), // optional (sun position): {lat, lon, north}
    // optional (measuring tool): [{id, x1,z1,x2,z2}]; left out when the project has none
    ...(Array.isArray(o.measures) ? { measures: o.measures.filter(m => m && [m.x1, m.z1, m.x2, m.z2].every(Number.isFinite)).map(m => ({ ...m, id: m.id || uid() })) } : {}),
  };
}

// Optional saved furniture layouts (ui/layouts.js): [{id, name, items: {<itemId>: {x, z, r}}}]. Null if absent.
function cleanLayouts(a) {
  if (!Array.isArray(a)) return null;
  return a.filter(l => l && typeof l === 'object' && l.items && typeof l.items === 'object')
    .map(l => ({ id: String(l.id || uid()), name: String(l.name || 'Layout'), items: l.items }));
}

export function initStore() {
  let o = null;
  try { o = migrate(JSON.parse(localStorage.getItem(KEY))); } catch (_) { }
  app.fresh = !o;
  app.S = o || sample();
  try { app.bgData = localStorage.getItem(BGKEY); } catch (_) { }
  app.last = JSON.stringify(app.S);
}

export function get(ref) {
  if (!ref) return null;
  const t = ref.t === 'handle' ? 'wall' : ref.t;
  return (app.S[t + 's'] || []).find(o => o.id === ref.id) || null;
}

// Set by sync.js: called after every local change so it can be sent to the server.
export const hooks = { changed: () => { } };

// The project copy in this browser. If storage is full, drop sync.js's merge base (home3d.base,
// only needed to merge with another device's changes) rather than the project, and try again.
function keep(json) {
  try { localStorage.setItem(KEY, json); } catch (_) {
    try { localStorage.removeItem('home3d.base'); localStorage.setItem(KEY, json); } catch (_) { }
  }
}

export function save() {
  if (app.readOnly) return;
  keep(JSON.stringify(app.S));
  hooks.changed();
}

// Replace the project with one from the server (no undo across devices).
export function adopt(project) {
  app.S = project; app.last = JSON.stringify(project); app.hist = []; app.redo = [];
  if (!app.readOnly) keep(app.last);
}

// Call after every finished change: pushes an undo step and saves.
export function commit() {
  const now = JSON.stringify(app.S);
  if (now === app.last) return;
  app.hist.push(app.last); app.redo = [];
  if (app.hist.length > 80) app.hist.shift();
  app.last = now;
  save();
}
