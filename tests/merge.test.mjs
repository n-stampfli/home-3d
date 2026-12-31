// Plain Node test for the three-way project merge (src/model/merge.js): node tests/merge.test.mjs
import { mergeProjects, same } from '../src/model/merge.js';
import { migrate } from '../src/model/store.js';

let fail = 0;
const ok = (c, msg) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const clone = o => JSON.parse(JSON.stringify(o));
const ids = a => a.map(o => o.id).sort().join(',');

const base = migrate({
  wallH: 2.5, bg: { w: 12, x: 0, z: 0, op: .7, a: .75, img: 'p1' },
  walls: [{ id: 'w1', x1: 0, z1: 0, x2: 4, z2: 0, t: .15, ops: [{ id: 'o1', type: 'window', pos: 1, w: 1.2, b: .9, top: 2.1 }] },
          { id: 'w2', x1: 4, z1: 0, x2: 4, z2: 3, t: .15, ops: [] }],
  items: [{ id: 'sofa', k: 'sofa', x: 1, z: 1, r: 0, w: 2, d: .9, h: .85, c: '#555' },
          { id: 'bed', k: 'bed', x: 3, z: 2, r: 90, w: 1.6, d: 2, h: .5, c: '#888' },
          { id: 'desk', k: 'desk', x: 0, z: 2, r: 0, w: 1.2, d: .6, h: .75, c: '#999' }],
  lights: [{ id: 'l1', x: 1, z: 1, y: 2.35, c: '#ffd8a8', i: 1.2, on: true, ent: '' }],
  rooms: [{ id: 'r1', name: 'Bedroom', x: 2, z: 1 }],
  layouts: [{ id: 'n', name: 'normal', items: { sofa: { x: 1, z: 1, r: 0 } } }],
});

// 1. the reported case: an item added offline here, another item added on the other device
{
  const local = clone(base), server = clone(base);
  local.items.push({ id: 'chairL', k: 'chair', x: 2, z: 2, r: 0, w: .5, d: .5, h: .9, c: '#000' });
  server.items.push({ id: 'chairS', k: 'chair', x: 3, z: 3, r: 0, w: .5, d: .5, h: .9, c: '#000' });
  const { project: p, clashes } = mergeProjects(base, local, server);
  ok(ids(p.items) === 'bed,chairL,chairS,desk,sofa' && clashes === 0, 'both new items kept');
  ok(migrate(p) && same(migrate(p), p), 'result is a valid project unchanged by migrate()');
}
// 2. different objects moved / changed on each side
{
  const local = clone(base), server = clone(base);
  local.items.find(i => i.id === 'sofa').x = 1.5;
  server.items.find(i => i.id === 'bed').r = 0;
  server.lights[0].ent = 'Light 3';
  const { project: p, clashes } = mergeProjects(base, local, server);
  const it = id => p.items.find(i => i.id === id);
  ok(it('sofa').x === 1.5 && it('bed').r === 0 && p.lights[0].ent === 'Light 3' && clashes === 0, 'changes to different objects both kept');
}
// 3. same object, different fields: field by field
{
  const local = clone(base), server = clone(base);
  local.items[0].x = 2; server.items[0].c = '#123456';
  const { project: p, clashes } = mergeProjects(base, local, server);
  ok(p.items[0].x === 2 && p.items[0].c === '#123456' && clashes === 0, 'same item, different fields: both kept');
}
// 4. same field changed on both: this device wins, counted as a clash
{
  const local = clone(base), server = clone(base);
  local.items[0].x = 2; server.items[0].x = 3;
  const { project: p, clashes } = mergeProjects(base, local, server);
  ok(p.items[0].x === 2 && clashes === 1, 'same field on both: this device\'s value, 1 clash');
}
// 5. deletions
{
  const local = clone(base), server = clone(base);
  local.items = local.items.filter(i => i.id !== 'desk');   // deleted here
  server.items = server.items.filter(i => i.id !== 'bed');  // deleted there
  server.rooms = [];                                          // room removed there
  const { project: p, clashes } = mergeProjects(base, local, server);
  ok(ids(p.items) === 'sofa' && p.rooms.length === 0 && clashes === 0, 'deletions on both sides applied');
}
{
  const local = clone(base), server = clone(base);
  local.items.find(i => i.id === 'bed').x = 0;              // changed here ...
  server.items = server.items.filter(i => i.id !== 'bed');  // ... deleted there
  server.items.find(i => i.id === 'desk').x = 5;            // changed there ...
  local.items = local.items.filter(i => i.id !== 'desk');   // ... deleted here
  const { project: p, clashes } = mergeProjects(base, local, server);
  ok(ids(p.items) === 'bed,desk,sofa' && clashes === 2, 'changed on one side, deleted on the other: kept, 2 clashes');
}
// 6. nested: a door added here and a window moved there on the same wall
{
  const local = clone(base), server = clone(base);
  local.walls[0].ops.push({ id: 'd1', type: 'door', pos: 3, w: .9, b: 0, top: 2.05 });
  server.walls[0].ops[0].pos = 1.5;
  server.walls[0].x2 = 4.2;
  const { project: p, clashes } = mergeProjects(base, local, server);
  const w = p.walls[0];
  ok(ids(w.ops) === 'd1,o1' && w.ops.find(o => o.id === 'o1').pos === 1.5 && w.x2 === 4.2 && clashes === 0, 'wall openings merged by id inside a wall');
}
// 7. top-level fields and maps (layouts.items is a map by item id)
{
  const local = clone(base), server = clone(base);
  local.wallH = 2.6;
  server.bg = { ...server.bg, img: 'p2' };
  local.layouts[0].items.bed = { x: 3, z: 2, r: 90 };
  server.layouts[0].items.sofa = { x: 0, z: 0, r: 0 };
  server.site = { lat: 47.4, lon: 8.5, north: 0 };
  const { project: p, clashes } = mergeProjects(base, local, server);
  ok(p.wallH === 2.6 && p.bg.img === 'p2' && p.site && p.site.lat === 47.4 && clashes === 0, 'top-level fields from both sides');
  ok(p.layouts[0].items.bed && p.layouts[0].items.sofa.x === 0, 'layout map merged key by key');
}
// 8. nothing changed here: exactly the server version
{
  const server = clone(base); server.items[0].x = 9; server.measures = [{ id: 'm', x1: 0, z1: 0, x2: 1, z2: 0 }];
  const { project: p, clashes } = mergeProjects(base, clone(base), server);
  ok(same(p, server) && clashes === 0, 'no local change: result equals the server version');
}
// 9. order: the server's order, new local objects at the end; inputs are not modified
{
  const local = clone(base), server = clone(base), l0 = JSON.stringify(local), s0 = JSON.stringify(server);
  server.walls.reverse(); local.walls.push({ id: 'w3', x1: 0, z1: 3, x2: 0, z2: 0, t: .15, ops: [] });
  const l1 = JSON.stringify(local), s1 = JSON.stringify(server);
  const { project: p } = mergeProjects(base, local, server);
  ok(p.walls.map(w => w.id).join(',') === 'w2,w1,w3', 'server order kept, new local wall appended');
  ok(JSON.stringify(local) === l1 && JSON.stringify(server) === s1 && l0 && s0, 'inputs not modified');
}

// 10. browser storage full: the project copy wins over the merge base (store.js keep())
{
  const { app, save } = await import('../src/model/store.js');
  const data = new Map(), QUOTA = 3000;
  const used = () => [...data].reduce((n, [k, v]) => n + k.length + v.length, 0);
  globalThis.localStorage = {
    getItem: k => data.has(k) ? data.get(k) : null,
    removeItem: k => { data.delete(k); },
    setItem: (k, v) => { const old = data.get(k); data.set(k, String(v)); if (used() > QUOTA) { old === undefined ? data.delete(k) : data.set(k, old); throw new Error('QuotaExceededError'); } },
  };
  app.S = clone(base);
  localStorage.setItem('home3d.base', 'x'.repeat(QUOTA - JSON.stringify(base).length));
  app.S.items[0].x = 7; save();
  const kept = JSON.parse(localStorage.getItem('home3d.v1') || 'null');
  ok(kept && kept.items[0].x === 7 && localStorage.getItem('home3d.base') === null, 'storage full: project saved, merge base dropped');
}

if (fail) { console.log(fail + ' failed'); process.exit(1); }
console.log('all ok');
