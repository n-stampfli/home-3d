// Measuring tool (tape measure): drag on the floor from A to B. Ends snap to wall ends, wall corners
// and wall faces within 15 cm; Shift keeps the line horizontal or vertical. Saved in app.S.measures.
import { app, commit } from '../model/store.js';
import { uid, len } from '../util.js';
import { cam } from '../scene/scene.js';
import { rebuild } from '../scene/build.js';
import { setPreview, hitMeasure, mhooks, fmtLen } from '../scene/measures.js';
import { hint, select } from '../ui/ui.js';
import { HINT } from '../model/catalog.js';
import { onFloor, stampFloor } from '../model/floors.js';

const R = .15, r3 = v => Math.round(v * 1000) / 1000;

// The two long faces of a wall's box, each as a segment a-b (the box runs t/2 past both ends).
function faces(w) {
  const L = len(w); if (L < 1e-6) return [];
  const ux = (w.x2 - w.x1) / L, uz = (w.z2 - w.z1) / L, h = (+w.t || .15) / 2;
  const ax = w.x1 - ux * h, az = w.z1 - uz * h, bx = w.x2 + ux * h, bz = w.z2 + uz * h;
  return [1, -1].map(s => ({ ax: ax - uz * h * s, az: az + ux * h * s, bx: bx - uz * h * s, bz: bz + ux * h * s }));
}
// Intersection of two segments (with a tiny tolerance), or null.
function cross(p, q) {
  const rx = p.bx - p.ax, rz = p.bz - p.az, sx = q.bx - q.ax, sz = q.bz - q.az, d = rx * sz - rz * sx;
  if (Math.abs(d) < 1e-9) return null;
  const t = ((q.ax - p.ax) * sz - (q.az - p.az) * sx) / d, u = ((q.ax - p.ax) * rz - (q.az - p.az) * rx) / d;
  return t > -1e-6 && t < 1 + 1e-6 && u > -1e-6 && u < 1 + 1e-6 ? { x: p.ax + t * rx, z: p.az + t * rz } : null;
}
// Snap targets: wall ends (centre line), box corners, and corners where faces of two walls meet.
function targets() {
  const ws = app.S.walls.filter(w => onFloor(w)), pts = [], fs = ws.map(faces);
  ws.forEach((w, i) => {
    pts.push({ x: w.x1, z: w.z1, s: 'wall end' }, { x: w.x2, z: w.z2, s: 'wall end' });
    for (const f of fs[i]) pts.push({ x: f.ax, z: f.az, s: 'corner' }, { x: f.bx, z: f.bz, s: 'corner' });
    for (let j = i + 1; j < ws.length; j++) for (const f of fs[i]) for (const g of fs[j]) { const c = cross(f, g); if (c) pts.push({ ...c, s: 'corner' }); }
  });
  return { pts, fs: fs.flat() };
}
const proj = (f, p) => {
  const dx = f.bx - f.ax, dz = f.bz - f.az, l2 = dx * dx + dz * dz; if (!l2) return null;
  const t = ((p.x - f.ax) * dx + (p.z - f.az) * dz) / l2;
  return t < 0 || t > 1 ? null : { x: f.ax + t * dx, z: f.az + t * dz };
};

// Snap point p. With `axis` = {a, h} (Shift), the result stays on the horizontal (h) or vertical line through a.
export function snapM(p, axis) {
  const { pts, fs } = targets();
  const onAxis = q => axis ? (axis.h ? { x: q.x, z: axis.a.z } : { x: axis.a.x, z: q.z }) : q;
  const c = onAxis(p);
  let best = null, bd = R;
  for (const q of pts) { const d = Math.hypot(q.x - c.x, q.z - c.z); if (d < bd) { bd = d; best = { ...onAxis(q), s: q.s }; } }
  if (best) return best;
  for (const f of fs) {
    let q;
    if (axis) { // where the straight line meets the face
      const big = 1e3, line = axis.h ? { ax: c.x - big, az: c.z, bx: c.x + big, bz: c.z } : { ax: c.x, az: c.z - big, bx: c.x, bz: c.z + big };
      q = cross(line, f);
    } else q = proj(f, c);
    if (!q) continue;
    const d = Math.hypot(q.x - c.x, q.z - c.z); if (d < bd) { bd = d; best = { ...q, s: 'wall face' }; }
  }
  return best || { ...c, s: '' };
}

const asM = (a, b) => ({ x1: a.x, z1: a.z, x2: b.x, z2: b.z });
const dist = (a, b) => Math.hypot(b.x - a.x, b.z - a.z);

// pointer.js hooks. A drag always measures (also when it starts on an older line); a tap selects.
export function measureDown(e, fp) {
  const a = snapM(fp);
  setPreview(asM(a, a), [a.s]);
  return { t: 'measure', a, b: a };
}
export function measureMove(d, fp, e) {
  const raw = e.shiftKey ? { a: d.a, h: Math.abs(fp.x - d.a.x) >= Math.abs(fp.z - d.a.z) } : null;
  d.b = snapM(fp, raw);
  setPreview(asM(d.a, d.b), [d.a.s, d.b.s]);
  hint(`Measuring ${fmtLen(dist(d.a, d.b))} m` + (d.b.s ? `, end on ${d.b.s}` : ''));
}
export function measureUp(d, e) {
  setPreview(null);
  const L = dist(d.a, d.b);
  if (L < .05) {
    const id = hitMeasure(e, cam(), e.pointerType === 'mouse' ? 10 : 16);
    select(id ? { t: 'measure', id } : null); if (!id) hint(HINT.measure); return;
  }
  const list = app.S.measures || (app.S.measures = []);
  list.push(stampFloor({ id: uid(), x1: r3(d.a.x), z1: r3(d.a.z), x2: r3(d.b.x), z2: r3(d.b.z) }));
  rebuild(); commit();
  hint(`Measured ${fmtLen(L)} m. Drag again for another one, tap a measurement to delete it.`);
}

// Properties panel for a selected measurement (ui.js showProps).
export function measurePanel(o) {
  const n = (app.S.measures || []).length;
  return `<h2 class="panel-title">Measurement</h2>`
    + `<p class="m-len"><span class="num">${fmtLen(Math.hypot(o.x2 - o.x1, o.z2 - o.z1))}</span><span class="u">m</span></p>`
    + `<div class="acts"><button class="btn btn--sm danger" data-a="del">Delete</button>`
    + `<button class="btn btn--sm btn--ghost" data-m="clear">Clear measurements${n > 1 ? ` (${n})` : ''}</button></div>`;
}

mhooks.pick = id => select({ t: 'measure', id });
document.querySelector('#props').addEventListener('click', e => {
  if (!e.target.closest('[data-m="clear"]') || !(app.S.measures || []).length) return;
  app.S.measures = []; select(null); rebuild(); commit();
  hint('Measurements cleared. Undo brings them back.');
});
