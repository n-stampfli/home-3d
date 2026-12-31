// Real sun in the scene: drives the DirectionalLight `sun` (scene.js) from the computed sun position.
// Who wins:
//   - Real sun off (the default): the old fixed sun, nothing changes.
//   - Real sun on: position, colour and brightness come from the date/time ("Live" = the clock,
//     or a set date and time). Below the horizon the scene gets the night look by itself and the
//     ceiling lights shine at full strength (app.sunDark, read by build.js).
//   - The Night button always wins: with Night on, the scene is the old night look whatever the time.
// The on/off switch, live/set time are per device (localStorage); the place (`site`) is in the project.
import * as THREE from 'three';
import { scene, sun, hemi, LIGHT_SCALE, onFrame, onLight, setDayNight } from './scene.js';
import { rebuild } from './build.js';
import { app } from '../model/store.js';
import { getFloor } from '../model/floors.js';
import { sunPosition, sunVector, zurichTime, zurichParts, ymdOf, cleanSite, DEFAULT_SITE } from '../model/sun.js';

const KEY = 'home3d.sun';
// on: real sun switched on; live: follow the clock; ymd + min: the set date and time (Zurich).
export const sunState = { on: false, live: true, ymd: ymdOf(zurichParts()), min: 12 * 60 };
try { Object.assign(sunState, JSON.parse(localStorage.getItem(KEY)) || {}); } catch (_) { }
export function saveSunState() { try { localStorage.setItem(KEY, JSON.stringify(sunState)); } catch (_) { } }

export const site = () => cleanSite(app.S && app.S.site) || { ...DEFAULT_SITE };
// The moment shown: now (live) or the set date and time.
export function sunMoment() {
  if (sunState.live) { const p = zurichParts(); sunState.ymd = ymdOf(p); sunState.min = p.min; return new Date(); }
  return zurichTime(sunState.ymd, sunState.min);
}
export const sunNow = () => { const s = site(); return sunPosition(sunMoment(), s.lat, s.lon); };

// The old fixed sun, to put back when the real sun is switched off.
const FIXED = { pos: sun.position.clone(), color: sun.color.clone(), cam: (({ left, right, top, bottom, near, far }) => ({ left, right, top, bottom, near, far }))(sun.shadow.camera) };
scene.add(sun.target); // so a moved target updates its matrix

const NIGHT_BG = new THREE.Color('#0b0f14'), DAY_BG = new THREE.Color('#e4e9ed'), WARM_BG = new THREE.Color('#ecd6bf');
const LOW = new THREE.Color('#ff9f5a'), MID = new THREE.Color('#ffd2a0'), HIGH = new THREE.Color('#fff2dc');
const bg = new THREE.Color();
const smooth = (x, a, b) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Box around everything on all floors, so the shadow camera covers the model.
function bounds() {
  const b = new THREE.Box3(), v = new THREE.Vector3(), S = app.S, H = S.wallH || 2.5;
  const elev = o => (getFloor(o.f) || { elev: 0 }).elev;
  for (const w of S.walls || []) { const e = elev(w); b.expandByPoint(v.set(w.x1, e, w.z1)); b.expandByPoint(v.set(w.x2, e + H, w.z2)); }
  for (const i of S.items || []) { const e = elev(i), r = Math.max(i.w || 0, i.d || 0) / 2; b.expandByPoint(v.set(i.x - r, e, i.z - r)); b.expandByPoint(v.set(i.x + r, e + (i.h || 0), i.z + r)); }
  if (b.isEmpty()) b.set(v.set(-6, 0, -6), new THREE.Vector3(6, H, 6));
  return b;
}

let wasOn = false, last = 0;
export const sunHooks = { changed: () => { } }; // set by ui/sun.js (updates the capsule label)

export function applySun() {
  if (!sunState.on) {
    if (wasOn) {
      wasOn = false;
      sun.position.copy(FIXED.pos); sun.target.position.set(0, 0, 0); sun.color.copy(FIXED.color);
      Object.assign(sun.shadow.camera, FIXED.cam); sun.shadow.camera.updateProjectionMatrix();
      setDayNight(app.night);
      if (app.sunDark) { app.sunDark = false; rebuild(); }
    }
    return;
  }
  wasOn = true;
  const s = site(), p = sunPosition(sunMoment(), s.lat, s.lon), d = sunVector(p.az, p.el, s.north);

  // Point the light and fit its shadow camera around the model.
  const box = bounds(), c = box.getCenter(new THREE.Vector3()), r = box.getSize(new THREE.Vector3()).length() / 2 + .5;
  const dist = r + 10, low = Math.max(p.el, 2) * Math.PI / 180;
  sun.target.position.copy(c); sun.target.updateMatrixWorld();
  sun.position.set(c.x + d.x * dist, c.y + Math.max(d.y, .02) * dist, c.z + d.z * dist);
  Object.assign(sun.shadow.camera, { left: -r, right: r, top: r, bottom: -r, near: .5, far: dist + r + Math.min(box.max.y / Math.sin(low), 80) });
  sun.shadow.camera.updateProjectionMatrix();

  if (!app.night) {
    const day = smooth(p.el, -6, 10);                      // 0 = night, 1 = full day
    sun.intensity = .62 * smooth(p.el, -.5, 10) * LIGHT_SCALE;
    hemi.intensity = (.05 + .55 * smooth(p.el, -8, 14)) * LIGHT_SCALE;
    sun.color.copy(p.el < 8 ? LOW : MID).lerp(p.el < 8 ? MID : HIGH, p.el < 8 ? smooth(p.el, 0, 8) : smooth(p.el, 8, 30));
    bg.copy(NIGHT_BG).lerp(DAY_BG, day).lerp(WARM_BG, .45 * day * (1 - smooth(p.el, 2, 18)));
    if (scene.background && scene.background.isColor) scene.background.copy(bg); else scene.background = bg.clone();
  }
  const dark = !app.night && p.el < -4;
  if (dark !== !!app.sunDark) { app.sunDark = dark; rebuild(); }
  sunHooks.changed(p);
}

export function initSun3d() {
  onLight.push(() => applySun());
  // Live mode follows the clock, and a moved wall, an undo or a new place show up within 2 s.
  onFrame.push(() => { const t = performance.now(); if (sunState.on && t - last > 2000) { last = t; applySun(); } });
}
