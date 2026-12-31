// Plain Node test for the room detection: node tests/rooms.test.mjs (exit code 1 = a check failed).
import { findRooms, nameRooms, insetPoly, signedArea } from '../src/model/rooms.js';

let fail = 0;
const ok = (c, msg) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const near = (a, b, e = .01) => Math.abs(a - b) < e;
const W = (x1, z1, x2, z2, t = .15) => ({ x1, z1, x2, z2, t });

// Sample flat: 8 x 6 m outside, partition at x = 1 (all walls 15 cm).
const flat = [W(-4, -3, 4, -3), W(4, -3, 4, 3), W(4, 3, -4, 3), W(-4, 3, -4, -3), W(1, -3, 1, 3)];
let r = findRooms(flat);
ok(r.length === 2, `sample flat: 2 rooms (got ${r.length})`);
const left = r.find(q => q.x < 1), right = r.find(q => q.x > 1);
// by hand: left 5 x 6 centre lines -> (5 - .15) x (6 - .15) = 28.37; right 3 x 6 -> 2.85 x 5.85 = 16.67
ok(left && near(left.area, 4.85 * 5.85), `left room ${left && left.area.toFixed(3)} m², expected 28.373`);
ok(right && near(right.area, 2.85 * 5.85), `right room ${right && right.area.toFixed(3)} m², expected 16.673`);
ok(left && near(left.gross, 30), 'left room centre-line area 30');

// Extra wall splitting the left room at z = 0 (from wall to wall): 3 rooms.
r = findRooms([...flat, W(-4, 0, 1, 0)]);
ok(r.length === 3, `split left room: 3 rooms (got ${r.length})`);
ok(near(r.reduce((s, q) => s + q.gross, 0), 48), 'total centre-line area still 48');

// A wall that crosses the partition (not ending on it) still splits both rooms.
r = findRooms([...flat, W(-4, 1, 4, 1)]);
ok(r.length === 4, `crossing wall: 4 rooms (got ${r.length})`);

// A loose wall (does not close anything) is ignored.
r = findRooms([...flat, W(2, 0, 3, 0)]);
ok(r.length === 2 && near(r.find(q => q.x > 1).area, 2.85 * 5.85), 'loose wall ignored');

// Ends that miss by 1 cm are joined; by 10 cm they are not.
r = findRooms([W(0, 0, 4, 0), W(4.01, 0, 4, 3), W(4, 3, 0, 3), W(0, 3, 0, .01)]);
ok(r.length === 1, `1 cm gap closes (got ${r.length})`);
r = findRooms([W(0, 0, 4, 0), W(4, .1, 4, 3), W(4, 3, 0, 3), W(0, 3, 0, 0)]);
ok(r.length === 0, `10 cm gap stays open (got ${r.length})`);

// Deleting the partition merges the two rooms.
r = findRooms(flat.slice(0, 4));
ok(r.length === 1 && near(r[0].area, 7.85 * 5.85), 'no partition: 1 room 45.92 m²');

// L-shaped room: label point inside, inset area by hand.
r = findRooms([W(0, 0, 4, 0, .2), W(4, 0, 4, 2, .2), W(4, 2, 2, 2, .2), W(2, 2, 2, 4, .2), W(2, 4, 0, 4, .2), W(0, 4, 0, 0, .2)]);
// inner L: outer 3.8 x 3.8 square minus the 2 x 2 notch shifted by .1 -> 3.8*1.8 + 1.8*2 = 10.44
ok(r.length === 1 && near(r[0].area, 10.44), `L room ${r[0] && r[0].area.toFixed(3)} m², expected 10.44`);

// Inset of a CCW square
ok(near(signedArea(insetPoly([{ x: 0, z: 0 }, { x: 2, z: 0 }, { x: 2, z: 2 }, { x: 0, z: 2 }], [.1, .1, .1, .1])), 3.24), 'inset square 3.24');

// Names: a stored point inside a room keeps its name, also after a small wall move.
const stored = [{ id: 'a', name: 'Living room', x: -1.5, z: 0 }];
r = nameRooms(findRooms(flat), stored);
ok(r.find(q => q.x < 1).name === 'Living room' && r.find(q => q.x > 1).name === 'Room 2', 'names: stored + default (keeps its number)');
const moved = flat.map((w, i) => i === 4 ? W(1.3, -3, 1.3, 3) : w);
r = nameRooms(findRooms(moved), stored);
ok(r.find(q => q.x < 1.3).name === 'Living room', 'name kept after moving the partition 30 cm');
r = nameRooms(findRooms(flat), [{ id: 'b', name: 'Room 1', x: 2.5, z: 0 }]);
ok(r.find(q => q.x < 1).name === 'Room 2' && r.find(q => q.x > 1).name === 'Room 1', 'default name skips a stored "Room 1"');

// Empty and broken input
ok(findRooms([]).length === 0 && findRooms([W(0, 0, 0, 0)]).length === 0, 'empty input');

console.log(fail ? `${fail} failed` : 'all passed');
process.exit(fail ? 1 : 0);
