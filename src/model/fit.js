// "Does it fit?" check for a trial item (a size from a shop, before buying). Pure functions on the
// project data (metres). A trial item is a normal item with `trial: true` and an optional `name`.
import { K } from './catalog.js';
import { onFloor, floorOf } from './floors.js';
import { itemBox, wallBox, warnText } from '../tools/snap.js';

export const cm = m => Math.round(m * 100);
export const sizeText = it => `${cm(it.w)} × ${cm(it.d)} × ${cm(it.h)} cm`;
export const itemName = it => it.name || (K[it.k] || {}).n || 'Object';
const m2 = v => v.toFixed(2) + ' m';

// Half width of box b along the unit axis (ax, az) (same as snap.js).
const extent = (b, ax, az) => Math.abs(b.ux * ax + b.uz * az) * b.hu + Math.abs(b.fx * ax + b.fz * az) * b.hf;

// How far box a can move along the unit direction (dx, dz) before it touches box b, or null if it
// never does. Exact: for each separating axis the overlap is an interval of the distance t.
export function travel(a, b, dx, dz, eps = .002) {
  let lo = -Infinity, hi = Infinity;
  for (const [ax, az] of [[a.ux, a.uz], [a.fx, a.fz], [b.ux, b.uz], [b.fx, b.fz]]) {
    const p = (b.x - a.x) * ax + (b.z - a.z) * az, q = dx * ax + dz * az, R = extent(a, ax, az) + extent(b, ax, az) - eps;
    if (Math.abs(q) < 1e-9) { if (Math.abs(p) >= R) return null; continue; }
    let t1 = (p - R) / q, t2 = (p + R) / q; if (t1 > t2) [t1, t2] = [t2, t1];
    lo = Math.max(lo, t1); hi = Math.min(hi, t2);
  }
  if (lo >= hi || hi <= 0) return null;
  return Math.max(lo, 0);
}

// The wall the item's back stands against (flush within 2 cm), or null.
export function backWall(it, walls) {
  const b = itemBox(it), bx = -b.fx, bz = -b.fz; // back = local -z
  for (const w of walls) {
    const L = Math.hypot(w.x2 - w.x1, w.z2 - w.z1); if (L < .05) continue;
    const ux = (w.x2 - w.x1) / L, uz = (w.z2 - w.z1) / L;
    if (Math.abs(ux * bx + uz * bz) > .02) continue;                  // back is not parallel to the wall
    const px = it.x - w.x1, pz = it.z - w.z1, along = px * ux + pz * uz; if (along < 0 || along > L) continue;
    const s = px * -uz + pz * ux, side = s < 0 ? -1 : 1;              // which face of the wall
    if ((-uz * side) * bx + (ux * side) * bz > -.98) continue;        // back must point at the wall
    const gap = Math.abs(s) - w.t / 2 - it.d / 2;
    if (Math.abs(gap) < .02) return w;
  }
  return null;
}

// Free space beside an item standing against a wall: {left, right} in metres to the nearest other
// wall (null = none within 10 m). Left and right as seen standing in front of the item.
export function sideGaps(it, walls, back) {
  const b = itemBox(it), out = { left: null, right: null };
  for (const [key, sg] of [['right', 1], ['left', -1]]) {
    for (const w of walls) {
      if (w === back || Math.hypot(w.x2 - w.x1, w.z2 - w.z1) < .01) continue;
      const t = travel(b, wallBox(w), b.ux * sg, b.uz * sg);
      if (t !== null && t < 10 && (out[key] === null || t < out[key])) out[key] = t;
    }
  }
  return out;
}

// Doors of the whole project (to get it into the flat): can the item pass each door upright, or tipped over?
export function doorCheck(it, S) {
  const H = +S.wallH || 2.5, doors = [];
  for (const w of S.walls || []) for (const op of w.ops || []) if (op.type === 'door') doors.push({ w: +op.w, h: Math.min(+op.top || 2.05, H) - (+op.b || 0) });
  if (!doors.length) return null;
  const [a, b] = [it.w, it.d, it.h].sort((p, q) => p - q);
  const tipped = doors.find(d => !(a <= d.w + .001 && b <= d.h + .001));
  if (tipped) return { bad: true, text: `Too big for the doors, even tipped over: ${cm(a)} × ${cm(b)} cm > door ${cm(tipped.w)} × ${cm(tipped.h)} cm` };
  const upright = doors.find(d => !(Math.min(it.w, it.d) <= d.w + .001 && it.h <= d.h + .001));
  if (upright) return { bad: false, text: it.h > upright.h + .001 ? `Too tall for the doors: ${m2(it.h)} > ${m2(upright.h)}, tip it to carry it in` : `Turn it sideways for the doors (${cm(upright.w)} cm wide)` };
  return null;
}

// Full verdict for a trial item: {ok, main, gaps, note}.
//  main = "Fits" or the first problem; gaps = "12 cm left, 30 cm right" when against a wall; note = door advice.
export function verdict(it, S) {
  const walls = (S.walls || []).filter(w => onFloor(w, floorOf(it)));
  let main = warnText(it, S), ok = !main;
  const H = +S.wallH || 2.5;
  if (ok && it.h > H + .001) { ok = false; main = `Too tall for the room: ${m2(it.h)} > ${m2(H)}`; }
  const door = doorCheck(it, S);
  if (ok && door && door.bad) { ok = false; main = door.text; }
  if (ok) main = 'Fits';
  let gaps = '';
  const back = backWall(it, walls);
  if (back) {
    const g = sideGaps(it, walls, back), parts = [];
    if (g.left !== null) parts.push(`${cm(g.left)} cm left`);
    if (g.right !== null) parts.push(`${cm(g.right)} cm right`);
    gaps = parts.join(', ');
  }
  return { ok, main, gaps, note: door && !door.bad ? door.text : '' };
}

// One line for the hint: "Fits. 12 cm left, 30 cm right. Too tall for the doors: …".
export function verdictLine(it, S) {
  const v = verdict(it, S);
  return [v.main, v.gaps, v.note].filter(Boolean).join('. ');
}
