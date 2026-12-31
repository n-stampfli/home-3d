// Pointer editing: select and drag, draw walls, add doors/windows/lights, calibrate the plan image.
import * as THREE from 'three';
import { app, get, commit } from '../model/store.js';
import { OP, HINT } from '../model/catalog.js';
import { snap, clamp, uid, len } from '../util.js';
import { cv, cam, ctl, world, hg, prev, G, SEL } from '../scene/scene.js';
import { buildWall, rebuild, refreshOne } from '../scene/build.js';
import { hint, select, setTool, openDlg } from '../ui/ui.js';
import { snapToWall, warnText } from './snap.js';
import { pickRoom } from '../scene/rooms.js';
import { stampFloor, onFloor, curElev } from '../model/floors.js';
import { measureDown, measureMove, measureUp } from './measure.js';
import { hitMeasure } from '../scene/measures.js';
import { multiDown, multiMove, multiUp } from './multiselect.js';
import { verdictLine } from '../model/fit.js';

const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), fplane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
let drag = null, tap = null;

function setRay(e) { const r = cv.getBoundingClientRect(); ndc.set((e.clientX - r.left) / r.width * 2 - 1, -(e.clientY - r.top) / r.height * 2 + 1); ray.setFromCamera(ndc, cam()); }
function floorPt(e) { setRay(e); fplane.constant = -curElev(); const v = new THREE.Vector3(); return ray.ray.intersectPlane(fplane, v) ? { x: v.x, z: v.z } : null; }
function pick(e) {
  setRay(e);
  const room = pickRoom(ray); if (room) return room; // room labels lie on top
  for (const h of ray.intersectObjects([...hg.children, ...world.children], true)) {
    let o = h.object; while (o && !o.userData.ref) o = o.parent;
    if (o) return o.userData.ref;
  }
  return null;
}
// Snap to another wall's end within 28 cm, else to the 5 cm grid.
function snapPt(p, except) {
  let best = null, bd = .28;
  for (const w of app.S.walls) {
    if (w.id === except || !onFloor(w)) continue;
    for (const n of [1, 2]) { const d = Math.hypot(p.x - w['x' + n], p.z - w['z' + n]); if (d < bd) { bd = d; best = { x: w['x' + n], z: w['z' + n], s: 1 }; } }
  }
  return best || { x: snap(p.x), z: snap(p.z) };
}
// Nearly straight lines become exactly horizontal or vertical.
function ortho(a, b) {
  if (b.s) return b;
  const dx = b.x - a.x, dz = b.z - a.z;
  if (Math.abs(dz) < Math.abs(dx) * .12) return { x: b.x, z: a.z };
  if (Math.abs(dx) < Math.abs(dz) * .12) return { x: a.x, z: b.z };
  return b;
}
function clearPrev() { while (prev.children.length) prev.remove(prev.children[0]); }
function showPreview() {
  clearPrev(); const { a, b } = drag, L = Math.hypot(b.x - a.x, b.z - a.z);
  if (drag.t === 'wall') { prev.add(buildWall(stampFloor({ x1: a.x, z1: a.z, x2: b.x, z2: b.z, t: .15, ops: [] }))); hint(`Wall ${L.toFixed(2)} m`); }
  else {
    const m = new THREE.Mesh(G.b, SEL); m.scale.set(L, .03, .07); m.position.set((a.x + b.x) / 2, .03, (a.z + b.z) / 2); m.rotation.y = -Math.atan2(b.z - a.z, b.x - a.x);
    prev.add(m); hint(`Line ${L.toFixed(2)} m on the image`);
  }
}

function addOpening(fp, type) {
  let best = null, bd = .6;
  for (const w of app.S.walls) {
    if (!onFloor(w)) continue;
    const dx = w.x2 - w.x1, dz = w.z2 - w.z1, L2 = dx * dx + dz * dz; if (!L2) continue;
    const t = clamp(((fp.x - w.x1) * dx + (fp.z - w.z1) * dz) / L2, 0, 1), d = Math.hypot(fp.x - (w.x1 + t * dx), fp.z - (w.z1 + t * dz));
    if (d < bd) { bd = d; best = { w, t }; }
  }
  if (!best) { hint('Tap closer to a wall.'); return; }
  const w = best.w, L = len(w), o = { id: uid(), ...OP[type] };
  if (L < o.w + .1) { hint('That wall is too short for a ' + type + '.'); return; }
  o.pos = snap(clamp(best.t * L, o.w / 2 + .05, L - o.w / 2 - .05));
  (w.ops = w.ops || []).push(o);
  refreshOne({ t: 'wall', id: w.id }); select({ t: 'wall', id: w.id }); commit();
  hint(`${type === 'door' ? 'Door' : 'Window'} added. Adjust it in the panel.`);
}

function onDown(e) {
  if (app.view === 'walk') return; // no editing in the walk view (walk.js handles the pointer)
  if (drag || (e.pointerType === 'mouse' && e.button !== 0)) return;
  const fp = floorPt(e); if (!fp) return; tap = null;
  const start = d => { drag = { ...d, pid: e.pointerId, fp0: fp, moved: false }; ctl().enabled = false; try { cv.setPointerCapture(e.pointerId); } catch (_) { } };
  const tool = app.tool;
  if (tool === 'select') {
    const ref = pick(e);
    const m = multiDown(e, ref); if (m) { if (m !== true) start(m); return; } // multi-select
    if (!ref) { const mh = hitMeasure(e, cam(), e.pointerType === 'mouse' ? 10 : 16); if (mh) { select({ t: 'measure', id: mh }); return; } tap = { x: e.clientX, y: e.clientY }; return; }
    if (ref.t === 'handle') { start({ t: 'handle', ref }); return; }
    if (ref.t === 'room') { select(ref); return; } // rooms are not dragged
    if (!app.sel || app.sel.id !== ref.id) select(ref);
    start({ t: 'move', ref, orig: JSON.parse(JSON.stringify(get(ref))) });
  } else if (tool === 'wall' || tool === 'calib') { const p = tool === 'wall' ? snapPt(fp) : fp; start({ t: tool, a: p, b: p }); }
  else if (tool === 'measure') { const m = measureDown(e, fp); if (m) start(m); }
  else if (tool === 'door' || tool === 'window') addOpening(fp, tool);
  else if (tool === 'light') {
    const l = stampFloor({ id: uid(), x: snap(fp.x), z: snap(fp.z), y: app.S.wallH - .15, c: '#ffd8a8', i: 1.2, on: true, ent: '' });
    app.S.lights.push(l); rebuild();
    const ref = { t: 'light', id: l.id }; setTool('select'); select(ref);
    start({ t: 'move', ref, orig: { ...l }, isNew: true });
  }
}

function onMove(e) {
  if (!drag || e.pointerId !== drag.pid) return;
  const fp = floorPt(e); if (!fp) return; drag.moved = true;
  if (multiMove(drag, fp)) return; // multi-select
  const dx = fp.x - drag.fp0.x, dz = fp.z - drag.fp0.z;
  if (drag.t === 'move') {
    const o = get(drag.ref), g = drag.orig; if (!o) return;
    if (drag.ref.t === 'wall') { const sx = snap(dx), sz = snap(dz); o.x1 = g.x1 + sx; o.z1 = g.z1 + sz; o.x2 = g.x2 + sx; o.z2 = g.z2 + sz; }
    else { o.x = snap(g.x + dx); o.z = snap(g.z + dz); }
    if (drag.ref.t === 'item') { o.r = g.r || 0; const s = !e.altKey && snapToWall(o, app.S.walls.filter(w => onFloor(w))); if (s) Object.assign(o, s); drag.snapped = !!s; } // Alt = no snap
    refreshOne(drag.ref);
    if (drag.ref.t === 'item') hint(warnText(o, app.S) || (drag.snapped ? 'Against the wall.' + (e.pointerType === 'mouse' ? ' Hold Alt to place it freely.' : '') : HINT.select));
    if (drag.ref.t === 'item' && o.trial) hint(verdictLine(o, app.S)); // trial piece: live "Fits" verdict
  } else if (drag.t === 'handle') {
    const w = get(drag.ref), n = drag.ref.end, other = n === 1 ? { x: w.x2, z: w.z2 } : { x: w.x1, z: w.z1 }, p = ortho(other, snapPt(fp, w.id));
    w['x' + n] = p.x; w['z' + n] = p.z; refreshOne({ t: 'wall', id: w.id }); hint(`Wall ${len(w).toFixed(2)} m`);
  } else if (drag.t === 'wall') { drag.b = ortho(drag.a, snapPt(fp)); showPreview(); }
  else if (drag.t === 'calib') { drag.b = fp; showPreview(); }
  else if (drag.t === 'measure') measureMove(drag, fp, e);
}

function onUp(e) {
  if (tap && !drag) { if (Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 6) select(null); tap = null; return; }
  if (!drag || e.pointerId !== drag.pid) return;
  const d = drag; drag = null; ctl().enabled = true; clearPrev();
  if (multiUp(d, e)) return; // multi-select
  if (d.t === 'wall') {
    const L = Math.hypot(d.b.x - d.a.x, d.b.z - d.a.z);
    if (L > .15) { app.S.walls.push(stampFloor({ id: uid(), x1: d.a.x, z1: d.a.z, x2: d.b.x, z2: d.b.z, t: .15, ops: [] })); rebuild(); commit(); hint(`Wall added (${L.toFixed(2)} m). Keep dragging to draw the next one.`); }
    else hint(HINT.wall);
  } else if (d.t === 'measure') measureUp(d, e);
  else if (d.t === 'calib') {
    const L = Math.hypot(d.b.x - d.a.x, d.b.z - d.a.z);
    if (L > .2) { app.calLine = { a: d.a, L }; openDlg('#dCal'); document.querySelector('#calIn').focus(); }
  } else if (d.moved || d.isNew) {
    commit(); if (d.t === 'handle') select(app.sel);
    if (d.t === 'move' && d.ref.t === 'item') hint(warnText(get(d.ref), app.S) || (d.snapped ? 'Placed against the wall.' : HINT.select));
    if (d.t === 'move' && d.ref.t === 'item' && (get(d.ref) || {}).trial) hint(verdictLine(get(d.ref), app.S)); // trial piece
  }
}

export const isBusy = () => drag !== null;

// Must run before createControls() (see scene.js).
export function attachPointer() {
  cv.addEventListener('pointerdown', onDown);
  cv.addEventListener('pointermove', onMove);
  cv.addEventListener('pointerup', onUp);
  cv.addEventListener('pointercancel', onUp);
}
