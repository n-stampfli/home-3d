// Plain Node test for the sun maths: node tests/sun.test.mjs (exit code 1 = a check failed).
// Reference values: noon height = 90 - lat +/- 23.44 at the solstices; sunrise/sunset worked out by hand
// (cos H0 = (sin -0.833 - sin lat sin dec) / (cos lat cos dec), solar noon from the longitude and the equation of time).
import { sunPosition, zurichTime, zurichParts, sunTimes, sunVector, cleanSite, hhmm } from '../src/model/sun.js';

let fail = 0;
const ok = (c, msg) => { console.log((c ? 'ok   ' : 'FAIL ') + msg); if (!c) fail++; };
const near = (a, b, e) => Math.abs(a - b) <= e;
const ZH = [47.37, 8.54];
const at = (ymd, hm) => { const [h, m] = hm.split(':').map(Number); return sunPosition(zurichTime(ymd, h * 60 + m), ...ZH); };

// Zurich clock and summer time
ok(zurichTime('2026-06-21', 13 * 60 + 30).toISOString() === '2026-06-21T11:30:00.000Z', 'summer: 13:30 in Zurich = 11:30 UTC');
ok(zurichTime('2026-12-21', 12 * 60 + 15).toISOString() === '2026-12-21T11:15:00.000Z', 'winter: 12:15 in Zurich = 11:15 UTC');
ok(zurichTime('2026-03-29', 3 * 60).toISOString() === '2026-03-29T01:00:00.000Z', 'switch day 29 Mar: 03:00 = 01:00 UTC');
ok(zurichTime('2026-10-25', 12 * 60).toISOString() === '2026-10-25T11:00:00.000Z', 'switch day 25 Oct: 12:00 = 11:00 UTC');
const p = zurichParts(Date.UTC(2026, 6, 1, 22, 30)); ok(p.d === 2 && p.min === 30, 'zurichParts: 22:30 UTC 1 Jul = 00:30 on 2 Jul');

// Positions
let s = at('2026-06-21', '13:30');
ok(near(s.el, 66, 1), `21 Jun 13:30 elevation ${s.el.toFixed(2)}, expected about 66`);
ok(near(s.az, 180, 2), `21 Jun 13:30 azimuth ${s.az.toFixed(2)}, expected about 180`);
s = at('2026-12-21', '12:15');
ok(near(s.el, 19, 1), `21 Dec 12:15 elevation ${s.el.toFixed(2)}, expected about 19`);
ok(near(s.az, 178, 3), `21 Dec 12:15 azimuth ${s.az.toFixed(2)}, expected about 178`);
s = at('2026-06-21', '08:00');
ok(s.az > 60 && s.az < 110 && s.el > 15 && s.el < 35, `21 Jun 08:00 in the east, low (az ${s.az.toFixed(1)}, el ${s.el.toFixed(1)})`);
s = at('2026-06-21', '19:00');
ok(s.az > 250 && s.az < 300, `21 Jun 19:00 in the west (az ${s.az.toFixed(1)})`);
s = at('2026-12-21', '22:00');
ok(s.el < -30, `21 Dec 22:00 below the horizon (el ${s.el.toFixed(1)})`);
s = sunPosition(Date.UTC(2026, 2, 20, 12, 0), 0, 0);
ok(s.el > 88, `equinox noon at 0/0 almost overhead (el ${s.el.toFixed(2)})`);

// Sunrise and sunset in Zurich (by hand: 21 Jun 05:29 / 21:26, 21 Dec 08:10 / 16:37), tolerance 3 min
let t = sunTimes('2026-06-21', ...ZH);
ok(near(t.rise, 5 * 60 + 29, 3) && near(t.set, 21 * 60 + 26, 3), `21 Jun sunrise ${hhmm(t.rise)} sunset ${hhmm(t.set)}, expected 05:29 / 21:26`);
t = sunTimes('2026-12-21', ...ZH);
ok(near(t.rise, 8 * 60 + 10, 3) && near(t.set, 16 * 60 + 37, 3), `21 Dec sunrise ${hhmm(t.rise)} sunset ${hhmm(t.set)}, expected 08:10 / 16:37`);
t = sunTimes('2026-06-21', 78.2, 15.6); // Svalbard midsummer
ok(t.rise === null && t.set === null, 'polar day: no sunrise or sunset');

// Scene direction: north up, sun in the south at noon -> comes from +z (bottom of the plan)
let v = sunVector(180, 30, 0);
ok(near(v.x, 0, 1e-9) && v.z > 0 && near(v.y, .5, 1e-9), 'south sun points to +z');
v = sunVector(90, 0, 0); ok(near(v.x, 1, 1e-9), 'east sun points to +x (right on the plan)');
v = sunVector(180, 0, 90); ok(near(v.x, -1, 1e-9), 'north rotated to the right: south sun comes from the left');

// Site cleaning
ok(JSON.stringify(cleanSite({ lat: '46.9', lon: 7.4, north: -90 })) === JSON.stringify({ lat: 46.9, lon: 7.4, north: 270 }), 'cleanSite: numbers, north 0-360');
ok(cleanSite(null) === null && cleanSite({}).lat === 47.37, 'cleanSite: defaults');

console.log(fail ? `\n${fail} check(s) failed` : '\nall checks passed');
process.exit(fail ? 1 : 0);
