// Room detection: the closed rooms formed by the walls. Pure functions, no three.js, no app state,
// so they can be tested with plain Node (see tests/rooms.test.mjs).
//
// How it works:
// 1. Wall centre lines become a planar graph: ends closer than 2 cm are merged, and a wall is split
//    where another wall's end touches it or where two walls cross.
// 2. Walls that do not close anything (loose ends) are removed again and again until none are left.
// 3. The faces of the graph are walked with the "next edge clockwise" rule; every bounded face is a
//    room (counter-clockwise, positive area), the outer face of each wall group has negative area.
// 4. The clear floor area is the area of the room polygon after moving every edge inwards by half
//    its wall's thickness (mitred corners). Doors and windows do not matter: they are not edges.

const TOL = .02;       // merge distance in metres
const MIN_AREA = .25;  // faces smaller than this (m², centre lines) are not rooms

// Signed area (shoelace). Positive = counter-clockwise in x/z as used here.
export function signedArea(p) {
  let a = 0;
  for (let i = 0, n = p.length; i < n; i++) { const q = p[i], r = p[(i + 1) % n]; a += q.x * r.z - r.x * q.z; }
  return a / 2;
}

export function pointInPoly(x, z, p) {
  let inside = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
    const a = p[i], b = p[j];
    if ((a.z > z) !== (b.z > z) && x < (b.x - a.x) * (z - a.z) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}

// Build the graph: vertices [{x,z}], edges [{a,b,t}] (indices, wall thickness).
export function buildGraph(walls) {
  const verts = [];
  const vid = (x, z) => {
    for (let i = 0; i < verts.length; i++) if (Math.hypot(verts[i].x - x, verts[i].z - z) < TOL) return i;
    verts.push({ x, z }); return verts.length - 1;
  };
  const segs = walls.filter(w => Math.hypot(w.x2 - w.x1, w.z2 - w.z1) > TOL)
    .map(w => ({ x1: +w.x1, z1: +w.z1, x2: +w.x2, z2: +w.z2, t: +w.t || .15, cut: [0, 1] }));
  // where does point (px,pz) lie on segment s? returns u in (0,1) if it touches the inside of s
  const onSeg = (s, px, pz) => {
    const dx = s.x2 - s.x1, dz = s.z2 - s.z1, L2 = dx * dx + dz * dz;
    const u = ((px - s.x1) * dx + (pz - s.z1) * dz) / L2;
    if (u <= 0 || u >= 1) return null;
    return Math.hypot(px - (s.x1 + u * dx), pz - (s.z1 + u * dz)) < TOL ? u : null;
  };
  for (let i = 0; i < segs.length; i++) for (let j = 0; j < segs.length; j++) {
    if (i === j) continue;
    const s = segs[i], o = segs[j];
    // T-junction: an end of o touches the inside of s
    for (const [px, pz] of [[o.x1, o.z1], [o.x2, o.z2]]) { const u = onSeg(s, px, pz); if (u !== null) s.cut.push(u); }
    // proper crossing (computed once per pair, cut both)
    if (j < i) continue;
    const rx = s.x2 - s.x1, rz = s.z2 - s.z1, qx = o.x2 - o.x1, qz = o.z2 - o.z1, den = rx * qz - rz * qx;
    if (Math.abs(den) < 1e-9) continue;
    const u = ((o.x1 - s.x1) * qz - (o.z1 - s.z1) * qx) / den, v = ((o.x1 - s.x1) * rz - (o.z1 - s.z1) * rx) / den;
    if (u > 0 && u < 1 && v > 0 && v < 1) { s.cut.push(u); o.cut.push(v); }
  }
  const ekey = new Map(), edges = [];
  for (const s of segs) {
    const us = [...new Set(s.cut)].sort((a, b) => a - b);
    let prev = null;
    for (const u of us) {
      const v = vid(s.x1 + u * (s.x2 - s.x1), s.z1 + u * (s.z2 - s.z1));
      if (prev !== null && v !== prev) {
        const k = prev < v ? prev + ',' + v : v + ',' + prev, e = ekey.get(k);
        if (e) e.t = Math.max(e.t, s.t); // two walls on top of each other: one edge
        else { const ne = { a: prev, b: v, t: s.t }; ekey.set(k, ne); edges.push(ne); }
      }
      prev = v;
    }
  }
  return { verts, edges };
}

// Remove edges with a loose end until every vertex has two or more edges.
function prune(nv, edges) {
  let es = edges;
  for (; ;) {
    const deg = new Array(nv).fill(0);
    for (const e of es) { deg[e.a]++; deg[e.b]++; }
    const next = es.filter(e => deg[e.a] > 1 && deg[e.b] > 1);
    if (next.length === es.length) return es;
    es = next;
  }
}

// Inset polygon: every edge moved inwards by d[i] (polygon must be counter-clockwise).
// Edge i runs from p[i] to p[i+1]. Mitred corners; parallel neighbours use the plain offset.
export function insetPoly(p, d) {
  const n = p.length, lines = [];
  for (let i = 0; i < n; i++) {
    const a = p[i], b = p[(i + 1) % n], L = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const nx = -(b.z - a.z) / L, nz = (b.x - a.x) / L; // left normal = inside for a CCW polygon
    lines.push({ x: a.x + nx * d[i], z: a.z + nz * d[i], dx: (b.x - a.x) / L, dz: (b.z - a.z) / L, nx, nz });
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const l1 = lines[(i + n - 1) % n], l2 = lines[i], den = l1.dx * l2.dz - l1.dz * l2.dx;
    if (Math.abs(den) < 1e-6) { out.push({ x: p[i].x + l2.nx * d[i], z: p[i].z + l2.nz * d[i] }); continue; }
    const s = ((l2.x - l1.x) * l2.dz - (l2.z - l1.z) * l2.dx) / den;
    out.push({ x: l1.x + s * l1.dx, z: l1.z + s * l1.dz });
  }
  return out;
}

// A point well inside the polygon for the label: the centroid if it is inside, otherwise the middle
// of the widest inside stretch on a few horizontal lines.
export function labelPoint(p) {
  let A = 0, cx = 0, cz = 0;
  for (let i = 0, n = p.length; i < n; i++) {
    const q = p[i], r = p[(i + 1) % n], f = q.x * r.z - r.x * q.z;
    A += f; cx += (q.x + r.x) * f; cz += (q.z + r.z) * f;
  }
  if (Math.abs(A) > 1e-9) { cx /= 3 * A; cz /= 3 * A; } else { cx = p[0].x; cz = p[0].z; }
  let best = null, bw = -1;
  const z0 = Math.min(...p.map(q => q.z)), z1 = Math.max(...p.map(q => q.z));
  for (const f of [.5, .35, .65, .2, .8]) {
    const z = z0 + (z1 - z0) * f, xs = [];
    for (let i = 0, n = p.length; i < n; i++) {
      const a = p[i], b = p[(i + 1) % n];
      if ((a.z > z) !== (b.z > z)) xs.push(a.x + (z - a.z) * (b.x - a.x) / (b.z - a.z));
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) if (xs[i + 1] - xs[i] > bw) { bw = xs[i + 1] - xs[i]; best = { x: (xs[i] + xs[i + 1]) / 2, z }; }
  }
  if (pointInPoly(cx, cz, p)) return { x: cx, z: cz };
  return best || { x: cx, z: cz };
}

// All rooms: [{poly:[{x,z}], area (clear floor, m²), gross (centre lines), x, z (label point)}].
export function findRooms(walls) {
  const { verts, edges: all } = buildGraph(walls || []);
  const edges = prune(verts.length, all);
  // half-edges: 2k = a->b, 2k+1 = b->a
  const out = verts.map(() => []);
  const he = [];
  edges.forEach((e, k) => {
    he.push({ from: e.a, to: e.b, t: e.t }, { from: e.b, to: e.a, t: e.t });
    out[e.a].push(2 * k); out[e.b].push(2 * k + 1);
  });
  const ang = h => Math.atan2(verts[he[h].to].z - verts[he[h].from].z, verts[he[h].to].x - verts[he[h].from].x);
  for (const l of out) l.sort((p, q) => ang(p) - ang(q)); // counter-clockwise order around each vertex
  const pos = new Map(); out.forEach(l => l.forEach((h, i) => pos.set(h, i)));
  const seen = new Uint8Array(he.length), rooms = [];
  for (let h0 = 0; h0 < he.length; h0++) {
    if (seen[h0]) continue;
    const cyc = [];
    let h = h0, guard = 0;
    while (!seen[h] && guard++ < he.length) {
      seen[h] = 1; cyc.push(h);
      // at the end vertex, turn to the edge just clockwise of the way back
      const v = he[h].to, l = out[v], back = h ^ 1;
      h = l[(pos.get(back) - 1 + l.length) % l.length];
    }
    const poly = cyc.map(k => verts[he[k].from]);
    const gross = signedArea(poly);
    if (gross < MIN_AREA) continue; // outer face (negative) or a sliver
    const inner = insetPoly(poly, cyc.map(k => he[k].t / 2));
    let area = signedArea(inner);
    if (!(area > 0) || area > gross) area = Math.max(0, gross - cyc.reduce((s, k) => { const a = verts[he[k].from], b = verts[he[k].to]; return s + Math.hypot(b.x - a.x, b.z - a.z) * he[k].t / 2; }, 0));
    const lp = labelPoint(poly);
    rooms.push({ poly, area, gross, x: lp.x, z: lp.z });
  }
  // stable order: top to bottom, then left to right (by label point, 10 cm rows)
  rooms.sort((a, b) => Math.round(a.z * 10) - Math.round(b.z * 10) || a.x - b.x);
  return rooms;
}

// Give each detected room a stored name: a stored entry {id,name,x,z} belongs to the room that
// contains its point. Rooms without one get id null and the next free default name "Room n".
export function nameRooms(rooms, stored) {
  const used = new Set(), names = new Set((stored || []).map(s => s.name));
  for (const r of rooms) {
    const s = (stored || []).find(q => !used.has(q.id) && pointInPoly(+q.x, +q.z, r.poly));
    if (s) { used.add(s.id); r.id = s.id; r.name = s.name; } else { r.id = null; r.name = null; }
  }
  // default name = its place in the order ("Room 2" stays "Room 2" when room 1 gets a name)
  rooms.forEach((r, i) => {
    if (r.name) return;
    let n = i + 1;
    while (names.has('Room ' + n)) n++;
    r.name = 'Room ' + n; names.add(r.name);
  });
  return rooms;
}

export const fmtArea = a => a.toFixed(1) + ' m²';
