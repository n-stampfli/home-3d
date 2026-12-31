// Plain Node test for the "Does it fit?" check: node tests/fit.test.mjs (exit code 1 = a check failed).
import { app } from '../src/model/store.js';
import { verdict, verdictLine, travel, backWall, doorCheck } from '../src/model/fit.js';
import { snapToWall, itemBox, wallBox } from '../src/tools/snap.js';

let fail = 0;
const ok = (c, msg) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const W = (x1, z1, x2, z2, ops = []) => ({ id: Math.random().toString(36).slice(2), x1, z1, x2, z2, t: .1, ops });

// One room, 4 m (x 0..4) by 3 m (z 0..3), walls 10 cm, inner faces at .05 / 3.95 and .05 / 2.95.
// A door 90 cm wide and 2.05 m high in the bottom wall, a sofa against the top wall.
const S = {
  version: 1, wallH: 2.5, floors: [{ id: 'f1', name: 'Ground floor', elev: 0 }],
  walls: [W(0, 0, 4, 0), W(4, 0, 4, 3), W(4, 3, 0, 3, [{ id: 'd', type: 'door', pos: 2, w: .9, b: 0, top: 2.05 }]), W(0, 3, 0, 0)],
  items: [{ id: 'sofa', k: 'sofa', x: 2, z: .5, r: 0, w: 2.1, d: .9, h: .85, c: '#000' }],
  lights: [],
};
app.S = S;
const kallax = { id: 't', k: 'box', x: 1, z: 2.5, r: 0, w: .77, d: .39, h: 1.47, c: '#999', trial: true, name: 'IKEA Kallax' };
S.items.push(kallax);

// Against the left wall (x = 0): snap turns it so its back is on the wall.
Object.assign(kallax, { x: .3, z: 1.6 });
const s = snapToWall(kallax, S.walls); ok(!!s, 'snaps to the left wall');
Object.assign(kallax, s);
ok(Math.abs(kallax.x - (.05 + .195)) < .001, `flush against the wall face (x ${kallax.x.toFixed(3)})`);
ok(backWall(kallax, S.walls) === S.walls[3], 'back wall found');
let v = verdict(kallax, S);
ok(v.ok && v.main === 'Fits', `verdict Fits (${v.main})`);
// Item spans z 1.215..1.985 -> 1.165 m to the top face (z .05) and .965 m to the bottom face (z 2.95).
// Facing +x (r = 90), your right as you stand in front of it is -z (the top wall).
ok(v.gaps === '97 cm left, 117 cm right', `gaps: ${v.gaps}`);
console.log('     hint: ' + verdictLine(kallax, S));
const b = itemBox(kallax);
ok(Math.abs(travel(b, wallBox(S.walls[0]), 0, -1) - 1.165) < .01, 'travel to the top wall 1.165 m');

// Into the corner: the gap on that side is 0.
Object.assign(kallax, { z: .05 + .385 });
v = verdict(kallax, S); ok(v.ok && /(^|, )0 cm (left|right)/.test(v.gaps), `corner gap 0 (${v.gaps})`);

// Onto the sofa.
Object.assign(kallax, { x: 2, z: .8, r: 0 });
v = verdict(kallax, S); ok(!v.ok && v.main === 'Overlaps the sofa', `overlap message (${v.main})`);
ok(v.gaps === '', 'no gaps when not against a wall');

// Crossing a wall.
Object.assign(kallax, { x: 3.9, z: 1.5, r: 0 });
v = verdict(kallax, S); ok(!v.ok && v.main === 'Crosses a wall', `crosses a wall (${v.main})`);

// 260 cm tall wardrobe: too tall for the room.
const ward = { id: 'w2', k: 'wardrobe', x: 2, z: 2, r: 0, w: 1, d: .6, h: 2.6, c: '#fff', trial: true, name: 'Pax' };
S.items.push(ward);
v = verdict(ward, S); ok(!v.ok && v.main === 'Too tall for the room: 2.60 m > 2.50 m', `too tall (${v.main})`);
S.items.pop();

// Doors: 2.10 m tall, 60 deep fits only tipped; 1.0 x 2.2 x 2.3 does not fit at all.
let d = doorCheck({ w: .8, d: .6, h: 2.1 }, S); ok(d && !d.bad && /Too tall for the doors: 2.10 m > 2.05 m/.test(d.text), `door note (${d && d.text})`);
d = doorCheck({ w: 1, d: 2.2, h: 2.3 }, S); ok(d && d.bad, `door too big (${d && d.text})`);
d = doorCheck({ w: .77, d: .39, h: 1.47 }, S); ok(d === null, 'Kallax passes the door');
// Trial items are solid even when drawn as a rug.
const rugT = { id: 'r', k: 'rug', x: 2, z: .8, r: 0, w: 1, d: 1, h: .01, c: '#000', trial: true };
S.items.push(rugT); v = verdict(rugT, S); ok(!v.ok, 'trial rug counts as solid'); S.items.pop();

process.exit(fail ? 1 : 0);
