// Three-way merge of a project (pure, no DOM; tests: node tests/merge.test.mjs).
// base   = the server version this device's edits started from
// local  = this device's project (base + its own edits, e.g. made while offline)
// server = the newer version another device saved in the meantime
// Result = the server version with this device's changes applied on top, object by object:
// lists of objects with an `id` (walls, items, lights, rooms, measures, floors, layouts, a wall's ops)
// are matched by id, plain objects field by field. Added and removed objects on either side are kept.
// When both changed the same value differently, this device's value wins (`clashes` counts them);
// an object one side removed while the other changed it is kept (also a clash).

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isIdList = v => Array.isArray(v) && v.every(o => isObj(o) && o.id != null);

export function same(a, b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v, i) => same(v, b[i]));
  if (isObj(a)) {
    if (!isObj(b)) return false;
    const ka = Object.keys(a).filter(k => a[k] !== undefined), kb = Object.keys(b).filter(k => b[k] !== undefined);
    return ka.length === kb.length && ka.every(k => same(a[k], b[k]));
  }
  return false;
}

function m3(b, l, s, c) {
  if (same(l, b)) return s;            // not changed here: the server's value
  if (same(s, b) || same(s, l)) return l; // changed only here (or the same way on both)
  if (isIdList(l) && isIdList(s) && (b === undefined || isIdList(b))) return mergeList(b || [], l, s, c);
  if (isObj(l) && isObj(s) && isObj(b)) return mergeObj(b, l, s, c);
  c.n++; return l;                      // both changed it differently: keep this device's
}

function mergeObj(b, l, s, c) {
  const out = {};
  for (const k of new Set([...Object.keys(s), ...Object.keys(l)])) {
    const v = m3(b[k], l[k], s[k], c);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function mergeList(b, l, s, c) {
  const byId = a => new Map(a.map(o => [String(o.id), o]));
  const B = byId(b), L = byId(l), S = byId(s), out = [];
  for (const so of s) {
    const id = String(so.id);
    if (!B.has(id)) out.push(L.has(id) ? m3(undefined, L.get(id), so, c) : so); // new on the server
    else if (!L.has(id)) { if (!same(so, B.get(id))) { c.n++; out.push(so); } }  // removed here
    else out.push(m3(B.get(id), L.get(id), so, c));
  }
  for (const lo of l) {
    const id = String(lo.id);
    if (S.has(id)) continue;
    if (!B.has(id)) out.push(lo);                              // new here
    else if (!same(lo, B.get(id))) { c.n++; out.push(lo); }    // removed on the server, changed here
  }
  return out;
}

export function mergeProjects(base, local, server) {
  const c = { n: 0 };
  return { project: mergeObj(base, local, server, c), clashes: c.n };
}
