// Floor-plane geometry for furniture: snap to wall faces and overlap checks.
// Pure functions on the project data (metres, degrees). Item front = local +z, r turns around y.
import { K } from '../model/catalog.js';
import { onFloor } from '../model/floors.js';

export const REACH = .2;          // snap when the item's back is this close to a wall face
export const WARN_COLOR = 0xe0464e; // selection box colour when an item overlaps something
const EPS = .01;                  // touching (e.g. flush against a wall) is not an overlap

// Oriented box on the floor: centre, unit axes u and f, half sizes along them.
export function itemBox(it) {
  const a = (it.r || 0) * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  // three.js rotation.y maps local x to (cos, -sin) and local z to (sin, cos) in (x, z).
  return { x: it.x, z: it.z, ux: c, uz: -s, fx: s, fz: c, hu: it.w / 2, hf: it.d / 2 };
}
export function wallBox(w) {
  const dx = w.x2 - w.x1, dz = w.z2 - w.z1, L = Math.hypot(dx, dz) || 1e-9, ux = dx / L, uz = dz / L;
  return { x: (w.x1 + w.x2) / 2, z: (w.z1 + w.z2) / 2, ux, uz, fx: -uz, fz: ux, hu: L / 2 + w.t / 2, hf: w.t / 2 };
}

// Half width of box b measured along the unit axis (ax, az).
const extent = (b, ax, az) => Math.abs(b.ux * ax + b.uz * az) * b.hu + Math.abs(b.fx * ax + b.fz * az) * b.hf;

// Separating axis test for two oriented boxes: true if they overlap by more than eps.
export function boxesOverlap(a, b, eps = EPS) {
  for (const [ax, az] of [[a.ux, a.uz], [a.fx, a.fz], [b.ux, b.uz], [b.fx, b.fz]]) {
    const dist = Math.abs((b.x - a.x) * ax + (b.z - a.z) * az);
    if (dist >= extent(a, ax, az) + extent(b, ax, az) - eps) return false;
  }
  return true;
}

// Rugs and flat things never count as overlapping.
export const solid = it => !!it.trial || (it.k !== 'rug' && it.h >= .05); // trial pieces always count

// What the item overlaps: other solid items and walls.
export function overlaps(it, S) {
  if (!it || !solid(it)) return [];
  const a = itemBox(it), out = [];
  for (const o of S.items) if (onFloor(o) && o.id !== it.id && solid(o) && boxesOverlap(a, itemBox(o))) out.push({ t: 'item', o });
  for (const w of S.walls) if (onFloor(w) && Math.hypot(w.x2 - w.x1, w.z2 - w.z1) > .01 && boxesOverlap(a, wallBox(w))) out.push({ t: 'wall', o: w });
  return out;
}

// Short warning for the hint, or '' when the item is free.
export function warnText(it, S) {
  const hits = overlaps(it, S); if (!hits.length) return '';
  const items = hits.filter(h => h.t === 'item');
  if (!items.length) return 'Crosses a wall';
  const name = items[0].o.name || ((K[items[0].o.k] || {}).n || 'object').toLowerCase(), more = hits.length - 1; // `name`: trial/kept pieces
  return `Overlaps the ${name}` + (more ? ` and ${more} more` : '');
}

// Where the item goes when its back is snapped flush to the nearest wall face, or null if no wall is close.
// Only walls whose length the item's centre lies along count, so the far end of a long wall never pulls.
export function snapToWall(it, walls, reach = REACH) {
  if (!solid(it)) return null;
  const b = itemBox(it);
  let best = null;
  for (const w of walls) {
    const dx = w.x2 - w.x1, dz = w.z2 - w.z1, L = Math.hypot(dx, dz); if (L < .05) continue;
    const ux = dx / L, uz = dz / L, nx = -uz, nz = ux;
    const px = it.x - w.x1, pz = it.z - w.z1, along = px * ux + pz * uz, s = px * nx + pz * nz;
    if (along < 0 || along > L) continue;
    const side = s < 0 ? -1 : 1, fx = nx * side, fz = nz * side;       // face normal, into the room
    const gap = Math.abs(s) - w.t / 2 - extent(b, fx, fz);
    if (gap > reach || (best && Math.abs(gap) >= Math.abs(best.gap))) continue;
    const dist = w.t / 2 + it.d / 2;
    best = { gap, w, fx, fz, ux, uz, x: w.x1 + ux * along + fx * dist, z: w.z1 + uz * along + fz * dist };
  }
  if (!best) return null;
  const deg = Math.atan2(best.fx, best.fz) * 180 / Math.PI, r = ((Math.round(deg) % 360) + 360) % 360;
  const res = { x: best.x, z: best.z, r };
  // Corner: also push it off a wall that runs across the first one.
  const nb = itemBox({ ...it, ...res });
  for (const w of walls) {
    if (w === best.w) continue;
    const dx = w.x2 - w.x1, dz = w.z2 - w.z1, L = Math.hypot(dx, dz); if (L < .05) continue;
    const ux = dx / L, uz = dz / L; if (Math.abs(ux * best.ux + uz * best.uz) > .02) continue; // not across
    const nx = -uz, nz = ux, px = res.x - w.x1, pz = res.z - w.z1, along = px * ux + pz * uz, s = px * nx + pz * nz;
    if (along < 0 || along > L) continue;
    const side = s < 0 ? -1 : 1, gap = Math.abs(s) - w.t / 2 - extent(nb, nx * side, nz * side);
    if (gap > reach) continue;
    res.x -= nx * side * gap; res.z -= nz * side * gap; nb.x = res.x; nb.z = res.z;
    break;
  }
  return res;
}
