// Floors (storeys). The project keeps `floors: [{id, name, elev}]` (elev = floor level in metres).
// Walls, items and lights carry an optional `f` (floor id); a missing or unknown `f` means the first
// floor, so projects saved before floors existed load unchanged with everything on the ground floor.
// `app.floor` (session only, not saved) is the floor being edited.
import { app } from './store.js';
import { uid } from '../util.js';

export const DEFAULT_FLOOR = () => ({ id: 'f1', name: 'Ground floor', elev: 0 });
const KINDS = ['walls', 'items', 'lights'];

// For migrate(): a clean list of floors, sorted by level, at least one.
export function normFloors(list) {
  const seen = new Set(), out = [];
  for (const f of Array.isArray(list) ? list : []) {
    if (!f || typeof f !== 'object' || !f.id || seen.has(String(f.id))) continue;
    seen.add(String(f.id));
    out.push({ ...f, id: String(f.id), name: String(f.name || 'Floor'), elev: Number.isFinite(+f.elev) ? +f.elev : 0 });
  }
  if (!out.length) out.push(DEFAULT_FLOOR());
  return out.sort((a, b) => a.elev - b.elev);
}

// The floors of the open project (also works for a project made without migrate(), like sample()).
export const floors = () => (app.S && Array.isArray(app.S.floors) && app.S.floors.length ? app.S.floors : [DEFAULT_FLOOR()]);
export const firstFloor = () => floors()[0];
export const getFloor = id => floors().find(f => f.id === id) || null;
// The active floor; falls back to the first one (after undo, a load, or a deleted floor).
export function curFloor() {
  const f = getFloor(app.floor) || firstFloor();
  app.floor = f.id;
  return f;
}
export const curElev = () => curFloor().elev;

// Floor id of a wall, item or light.
export const floorOf = o => (o && o.f && getFloor(o.f) ? o.f : firstFloor().id);
export const floorElev = o => getFloor(floorOf(o)).elev;
export const onFloor = (o, id = curFloor().id) => floorOf(o) === id;
// 'active' (shown, editable), 'below' (faded, not pickable) or 'hidden' (above the active floor).
export function floorVis(o) {
  const f = getFloor(floorOf(o)), c = curFloor();
  return f.id === c.id ? 'active' : f.elev < c.elev ? 'below' : 'hidden';
}

// Call on every new wall, item or light (and duplicates): puts it on the active floor. Returns obj.
export function stampFloor(obj) { obj.f = curFloor().id; return obj; }

// How many objects are on a floor.
export const countOn = id => KINDS.reduce((n, k) => n + (app.S[k] || []).filter(o => floorOf(o) === id).length, 0);

const ORD = ['Ground floor', 'First floor', 'Second floor', 'Third floor', 'Fourth floor', 'Fifth floor'];
const sortFloors = () => app.S.floors.sort((a, b) => a.elev - b.elev);
// Before the order of floors changes, give every object without a valid `f` the first floor's id,
// so nothing moves to another floor when a different floor becomes the first one.
function pinFloors() {
  const id = firstFloor().id;
  for (const k of KINDS) for (const o of app.S[k] || []) if (!o.f || !getFloor(o.f)) o.f = id;
}

// Adds a floor above the top one and makes it active. Caller rebuilds and commits.
export function addFloor() {
  const list = app.S.floors = floors().map(f => f); // keeps the default floor if the list was missing
  const top = list[list.length - 1], names = new Set(list.map(f => f.name));
  let name = ORD.find(n => !names.has(n)), i = list.length + 1;
  while (!name) { const n = 'Floor ' + i++; if (!names.has(n)) name = n; }
  const f = { id: 'f' + uid(), name, elev: Math.round((top.elev + (+app.S.wallH || 2.5) + .3) * 100) / 100 };
  list.push(f); sortFloors(); app.floor = f.id;
  return f;
}

// Renames a floor or changes its level. Caller rebuilds and commits.
export function editFloor(id, patch) {
  app.S.floors = floors().map(f => f);
  const f = getFloor(id); if (!f) return;
  if (patch.name !== undefined) f.name = String(patch.name).trim() || f.name;
  if (patch.elev !== undefined && Number.isFinite(+patch.elev)) { pinFloors(); f.elev = Math.round(+patch.elev * 100) / 100; sortFloors(); }
}

// Deletes a floor and everything on it (never the last floor). Caller rebuilds and commits once.
export function deleteFloor(id) {
  const list = floors(); if (list.length < 2 || !getFloor(id)) return false;
  pinFloors();
  for (const k of KINDS) app.S[k] = (app.S[k] || []).filter(o => o.f !== id);
  app.S.floors = list.filter(f => f.id !== id);
  if (app.floor === id) app.floor = null;
  curFloor();
  return true;
}

// Next floor up (+1) or down (-1) from the active one, or null.
export function stepFloor(dir) {
  const list = floors(), i = list.indexOf(curFloor()), f = list[i + dir];
  return f || null;
}
