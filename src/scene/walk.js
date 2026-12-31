// Walk view: stand inside the flat at eye height and walk around.
// Desktop: W/A/S/D or arrow keys move (Shift faster), mouse drag looks around.
// Touch: the joystick bottom-left moves, one-finger drag elsewhere looks around.
// Walls block (each wall is a capsule of radius t/2 + BODY), door openings are walkable.
// Furniture on the floor blocks too (rotated footprint + FURN_BODY) when it is taller than
// FURN_MIN_H and not a rug, so you slide along a sofa or a coffee table but walk over rugs.
import { app } from '../model/store.js';
import { cv, mainEl, wcam, onFrame } from './scene.js';
import { len } from '../util.js';
import { onFloor, curElev } from '../model/floors.js';
import { itemBox } from '../tools/snap.js';
import { buildSlabs } from './slabs.js';

const FURN_MIN_H = .4, FURN_BODY = .18; // furniture: block if h > 0.4 m; smaller body so 40 cm gaps stay walkable
const EYE = 1.6, BODY = .25, SPEED = 1.4, FAST = 2.6, LOOK = .005, PITCH = 1.35, PAD_R = 44;
const st = { x: 0, z: 0, yaw: 0, pitch: 0 };
const vel = { x: 0, z: 0 };
let on = false, saved = null, last = 0, look = null, pad = null, padEl = null, knob = null;
const keys = new Set();
const joy = { x: 0, y: 0 }; // -1..1, y up = forward

// Solid wall pieces as segments {ax, az, bx, bz, r}. Door gaps are left out;
// next to a door the piece is shortened by t/2 so the round end matches the square wall end.
function solids() {
  const out = [];
  for (const w of app.S.walls.filter(w => onFloor(w))) {
    const L = len(w); if (L < .01) continue;
    const ux = (w.x2 - w.x1) / L, uz = (w.z2 - w.z1) / L, r = w.t / 2 + BODY;
    const doors = (w.ops || []).filter(o => o.type === 'door').map(o => [Math.max(0, o.pos - o.w / 2), Math.min(L, o.pos + o.w / 2)]).filter(d => d[1] > d[0]).sort((p, q) => p[0] - q[0]);
    let a = 0, aDoor = false;
    const add = (s, e, sDoor, eDoor) => {
      if (sDoor) s += w.t / 2; if (eDoor) e -= w.t / 2;
      if (e - s < .001) { const m = (s + e) / 2; s = e = m; }
      out.push({ ax: w.x1 + ux * s, az: w.z1 + uz * s, bx: w.x1 + ux * e, bz: w.z1 + uz * e, r });
    };
    for (const [d0, d1] of doors) {
      if (d0 < a) { a = Math.max(a, d1); continue; }
      if (d0 - a > .001) add(a, d0, aDoor, true);
      a = d1; aDoor = true;
    }
    if (L - a > .001 || !aDoor) add(a, L, aDoor, false);
  }
  for (const it of app.S.items) {
    if (!onFloor(it) || it.k === 'rug' || !(it.h > FURN_MIN_H) || !(it.w > 0) || !(it.d > 0)) continue;
    out.push({ box: itemBox(it), r: FURN_BODY });
  }
  return out;
}

// Furniture: push the point out of the box grown by r (rounded corners). Returns true on a hit.
function pushBox(p, s) {
  const b = s.box, dx = p.x - b.x, dz = p.z - b.z;
  const u = dx * b.ux + dz * b.uz, f = dx * b.fx + dz * b.fz; // point in box coordinates
  const cu = Math.max(-b.hu, Math.min(b.hu, u)), cf = Math.max(-b.hf, Math.min(b.hf, f));
  let ou = u - cu, of = f - cf, d = Math.hypot(ou, of);
  if (d >= s.r) return false;
  let nu, nf;
  if (d > 1e-6) { nu = cu + ou / d * s.r; nf = cf + of / d * s.r; }
  else if (b.hu - Math.abs(u) < b.hf - Math.abs(f)) { nu = (u < 0 ? -1 : 1) * (b.hu + s.r); nf = f; } // inside: nearest side
  else { nu = u; nf = (f < 0 ? -1 : 1) * (b.hf + s.r); }
  p.x = b.x + nu * b.ux + nf * b.fx; p.z = b.z + nu * b.uz + nf * b.fz;
  return true;
}
const inBox = (x, z, s) => { const p = { x, z }; return pushBox(p, s); };

// Push the point out of every wall capsule (a few passes = sliding along corners).
function collide(p, S) {
  for (let it = 0; it < 4; it++) {
    let hit = false;
    for (const s of S) {
      if (s.box) { if (pushBox(p, s)) hit = true; continue; }
      const dx = s.bx - s.ax, dz = s.bz - s.az, L2 = dx * dx + dz * dz;
      const t = L2 ? Math.min(1, Math.max(0, ((p.x - s.ax) * dx + (p.z - s.az) * dz) / L2)) : 0;
      const cx = s.ax + t * dx, cz = s.az + t * dz;
      let ox = p.x - cx, oz = p.z - cz, d = Math.hypot(ox, oz);
      if (d >= s.r) continue;
      if (d < 1e-6) { ox = -dz; oz = dx; d = Math.hypot(ox, oz) || 1; if (!L2) { ox = 1; oz = 0; d = 1; } }
      p.x = cx + ox / d * s.r; p.z = cz + oz / d * s.r; hit = true;
    }
    if (!hit) break;
  }
  return p;
}
const blocked = (x, z, S) => S.some(s => {
  if (s.box) return inBox(x, z, s);
  const dx = s.bx - s.ax, dz = s.bz - s.az, L2 = dx * dx + dz * dz;
  const t = L2 ? Math.min(1, Math.max(0, ((x - s.ax) * dx + (z - s.az) * dz) / L2)) : 0;
  return Math.hypot(x - s.ax - t * dx, z - s.az - t * dz) < s.r;
});

// Start in the middle of the walls' bounding box (or the nearest free spot),
// looking along the long side, towards the side with more free room.
function startPose() {
  const W = app.S.walls.filter(w => onFloor(w)), S = solids();
  if (!W.length) return { x: 0, z: 0, yaw: 0, pitch: 0 };
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const w of W) { x0 = Math.min(x0, w.x1, w.x2); x1 = Math.max(x1, w.x1, w.x2); z0 = Math.min(z0, w.z1, w.z2); z1 = Math.max(z1, w.z1, w.z2); }
  let x = (x0 + x1) / 2, z = (z0 + z1) / 2;
  if (blocked(x, z, S)) {
    let best = null;
    for (let r = .2; r < 6 && !best; r += .2) for (let a = 0; a < 16 && !best; a++) {
      const px = x + Math.cos(a / 8 * Math.PI) * r, pz = z + Math.sin(a / 8 * Math.PI) * r;
      if (px > x0 && px < x1 && pz > z0 && pz < z1 && !blocked(px, pz, S)) best = { x: px, z: pz };
    }
    if (best) ({ x, z } = best);
  }
  const free = (dx, dz) => { let d = 0; while (d < 30 && !blocked(x + dx * (d + .1), z + dz * (d + .1), S)) d += .1; return d; };
  // yaw 0 looks along -z; yaw = atan2(-dx, -dz) looks along (dx, dz)
  const dirs = x1 - x0 >= z1 - z0 ? [[1, 0], [-1, 0]] : [[0, 1], [0, -1]];
  const [dx, dz] = free(...dirs[0]) >= free(...dirs[1]) ? dirs[0] : dirs[1];
  return { x, z, yaw: Math.atan2(-dx, -dz), pitch: 0 };
}

function place() {
  wcam.position.set(st.x, curElev() + EYE, st.z);
  wcam.rotation.set(st.pitch, st.yaw, 0, 'YXZ');
}

function tick() {
  const now = performance.now(), dt = Math.min(.05, (now - (last || now)) / 1000); last = now;
  if (!on) return;
  let f = 0, s = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) f += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) f -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) s += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) s -= 1;
  const kl = Math.hypot(f, s); if (kl > 1) { f /= kl; s /= kl; }
  f += joy.y; s += joy.x;
  const sp = keys.has('ShiftLeft') || keys.has('ShiftRight') ? FAST : SPEED;
  // forward (yaw) = (-sin, -cos); right = (cos, -sin)
  const sy = Math.sin(st.yaw), cy = Math.cos(st.yaw);
  const tx = (-sy * f + cy * s) * sp, tz = (-cy * f - sy * s) * sp;
  const k = Math.min(1, dt * 12); vel.x += (tx - vel.x) * k; vel.z += (tz - vel.z) * k;
  if (Math.abs(vel.x) + Math.abs(vel.z) > 1e-4) {
    const S = solids(), n = Math.ceil(Math.hypot(vel.x, vel.z) * dt / .08) || 1, p = { x: st.x, z: st.z };
    for (let i = 0; i < n; i++) { p.x += vel.x * dt / n; p.z += vel.z * dt / n; collide(p, S); }
    st.x = p.x; st.z = p.z;
  }
  place();
}

// ---- look by dragging on the canvas ----
function onDown(e) {
  if (!on || look || (e.pointerType === 'mouse' && e.button !== 0)) return;
  look = { id: e.pointerId, x: e.clientX, y: e.clientY };
  try { cv.setPointerCapture(e.pointerId); } catch (_) { }
}
function onMove(e) {
  if (!look || e.pointerId !== look.id) return;
  // drag moves the scene with the finger (like the 3D view and street view photos)
  st.yaw += (e.clientX - look.x) * LOOK;
  st.pitch = Math.max(-PITCH, Math.min(PITCH, st.pitch + (e.clientY - look.y) * LOOK));
  look.x = e.clientX; look.y = e.clientY; place();
}
function onUp(e) { if (look && e.pointerId === look.id) look = null; }

// ---- joystick (touch) ----
function padSet(e) {
  const r = padEl.getBoundingClientRect();
  let dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
  const d = Math.hypot(dx, dy); if (d > PAD_R) { dx *= PAD_R / d; dy *= PAD_R / d; }
  joy.x = dx / PAD_R; joy.y = -dy / PAD_R;
  knob.style.transform = `translate(${dx}px, ${dy}px)`;
}
function padEnd(e) {
  if (!pad || e.pointerId !== pad) return;
  pad = null; joy.x = joy.y = 0; padEl.classList.remove('on'); knob.style.transform = '';
}
function makePad() {
  padEl = document.createElement('div');
  padEl.id = 'walkPad'; padEl.hidden = true;
  padEl.setAttribute('role', 'application'); padEl.setAttribute('aria-label', 'Move');
  padEl.innerHTML = '<span></span>';
  knob = padEl.firstChild;
  padEl.addEventListener('pointerdown', e => { if (pad !== null) return; pad = e.pointerId; padEl.classList.add('on'); try { padEl.setPointerCapture(e.pointerId); } catch (_) { } padSet(e); e.preventDefault(); });
  padEl.addEventListener('pointermove', e => { if (e.pointerId === pad) padSet(e); });
  padEl.addEventListener('pointerup', padEnd);
  padEl.addEventListener('pointercancel', padEnd);
  mainEl.appendChild(padEl);
}

const touchy = () => matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0;

// Called by setView() in ui.js. Returns the hint text when entering.
export function setWalk(yes) {
  if (yes === on) return;
  on = yes;
  if (!padEl) makePad();
  mainEl.classList.toggle('walking', on);
  keys.clear(); joy.x = joy.y = 0; vel.x = vel.z = 0; look = null; pad = null;
  padEl.hidden = !(on && touchy());
  buildSlabs(); // ceilings only in the Walk view
  if (on) {
    Object.assign(st, saved || startPose()); place();
    document.querySelector('#hint').textContent = touchy()
      ? 'Move with the circle at the bottom left. Drag anywhere else to look around.'
      : 'Walk with W A S D or the arrow keys, Shift to go faster. Drag to look around.';
  } else saved = { ...st };
}

export function initWalk() {
  onFrame.push(tick);
  cv.addEventListener('pointerdown', onDown);
  cv.addEventListener('pointermove', onMove);
  cv.addEventListener('pointerup', onUp);
  cv.addEventListener('pointercancel', onUp);
  addEventListener('keydown', e => {
    if (!on || e.ctrlKey || e.metaKey || e.altKey || (e.target.closest && e.target.closest('input,textarea,select'))) return;
    if (/^(Key[WASD]|Arrow(Up|Down|Left|Right)|Shift(Left|Right))$/.test(e.code)) { keys.add(e.code); if (e.code.startsWith('Arrow')) e.preventDefault(); }
  });
  addEventListener('keyup', e => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
}
