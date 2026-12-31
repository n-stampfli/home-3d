// Saved measurements (app.S.measures) as thin dimension lines on the floor, with HTML labels.
// Line width and tick size are set in screen pixels every frame, so they stay readable at any zoom.
import * as THREE from 'three';
import { app } from '../model/store.js';
import { scene, cv, mainEl, G, SEL_COLOR } from './scene.js';
import { onFloor, curElev } from '../model/floors.js';

export const mhooks = { pick: () => { } }; // set by tools/measure.js: called with a measure id on a label tap

const grp = new THREE.Group(); scene.add(grp);
const mat = (c, op = 1) => new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: op, depthWrite: false });
const HALO = mat('#f6f7f9', .9), INK = mat('#1a212c'), ACC = mat(SEL_COLOR);
const MATS = [HALO, INK, ACC];

const layer = document.createElement('div'); layer.className = 'mlabels';
mainEl.insertBefore(layer, cv.nextSibling); // under the hint, panels and tool bar
layer.addEventListener('click', e => { const el = e.target.closest('[data-mid]'); if (el) mhooks.pick(el.dataset.mid); });

let all = [], pre = null, dots = [];
export const fmtLen = L => L.toFixed(2);

function make(m, isPre) {
  const g = new THREE.Group(), L = Math.hypot(m.x2 - m.x1, m.z2 - m.z1);
  g.position.set(m.x1, 0, m.z1); g.rotation.y = -Math.atan2(m.z2 - m.z1, m.x2 - m.x1);
  const mk = (mt, ro) => { const x = new THREE.Mesh(G.b, mt); x.renderOrder = ro; g.add(x); return x; };
  const e = { m, g, L, pre: isPre, on: null, halo: [mk(HALO, 20), mk(HALO, 20), mk(HALO, 20)], core: [mk(INK, 21), mk(INK, 21), mk(INK, 21)], tf: '' };
  e.el = document.createElement('div'); e.el.className = 'mlabel';
  if (!isPre) e.el.dataset.mid = m.id;
  e.el.innerHTML = `<span class="num">${fmtLen(L)}</span><span class="u">m</span>`;
  grp.add(g); layer.appendChild(e.el);
  return e;
}
function drop(e) { grp.remove(e.g); e.el.remove(); }

// Called from build.js rebuild(): redraw every saved measurement.
export function drawMeasures() {
  all.forEach(drop); grp.position.y = curElev(); all = (app.S.measures || []).filter(m => onFloor(m)).map(m => make(m, false));
}

// The line being drawn (null to hide). snaps = [startSnapped, endSnapped] shows a dot on snapped ends.
export function setPreview(m, snaps = []) {
  if (pre) { drop(pre); pre = null; }
  dots.forEach(d => grp.remove(d)); dots = [];
  if (!m) return;
  pre = make(m, true);
  snaps.forEach((s, i) => {
    if (!s) return;
    const d = new THREE.Mesh(G.s, ACC); d.renderOrder = 22; d.userData.dot = 1;
    d.position.set(i ? m.x2 : m.x1, 0, i ? m.z2 : m.z1); grp.add(d); dots.push(d);
  });
}

// World size of one CSS pixel at point p for camera c.
const tmp = new THREE.Vector3();
function perPx(c, p) {
  const H = cv.clientHeight || 1;
  if (c.isOrthographicCamera) return (c.top - c.bottom) / c.zoom / H;
  return 2 * c.position.distanceTo(p) * Math.tan(c.fov * Math.PI / 360) / H;
}

function frame(c) {
  const W = cv.clientWidth, H = cv.clientHeight, flat = !c.isPerspectiveCamera;
  for (const m of MATS) m.depthTest = !flat; // plan view: always on top; 3D: hidden behind walls
  const list = pre ? [...all, pre] : all;
  for (const e of list) {
    const m = e.m, L = e.L;
    tmp.set((m.x1 + m.x2) / 2, 0, (m.z1 + m.z2) / 2);
    const k = perPx(c, tmp), w = 2 * k, hw = 5 * k, tk = 14 * k, h = 2 * k;
    e.g.position.y = Math.max(.012, h);
    const [hb, h1, h2] = e.halo, [cb, c1, c2] = e.core;
    cb.scale.set(L, h, w); cb.position.set(L / 2, 0, 0);
    c1.scale.set(w, h, tk); c1.position.set(0, 0, 0);
    c2.scale.set(w, h, tk); c2.position.set(L, 0, 0);
    hb.scale.set(L + 3 * k, h * .9, hw); hb.position.set(L / 2, 0, 0);
    h1.scale.set(hw, h * .9, tk + 3 * k); h1.position.set(0, 0, 0);
    h2.scale.set(hw, h * .9, tk + 3 * k); h2.position.set(L, 0, 0);
    const on = e.pre || !!(app.sel && app.sel.t === 'measure' && app.sel.id === m.id);
    if (on !== e.on) { e.on = on; e.core.forEach(x => { x.material = on ? ACC : INK; }); e.el.classList.toggle('on', on); }
    e.g.updateMatrixWorld(true);
    // label on the middle of the line
    tmp.y = e.g.position.y + grp.position.y; tmp.project(c);
    const vis = tmp.z > -1 && tmp.z < 1 && Math.abs(tmp.x) < 1.2 && Math.abs(tmp.y) < 1.2;
    const tf = vis ? `translate(${Math.round((tmp.x + 1) / 2 * W)}px,${Math.round((1 - tmp.y) / 2 * H)}px)` : 'none';
    if (tf !== e.tf) { e.tf = tf; e.el.hidden = !vis; if (vis) e.el.style.transform = tf + ' translate(-50%,-50%)'; }
  }
  for (const d of dots) { const k = perPx(c, d.position); d.scale.setScalar(10 * k); d.position.y = .02; d.updateMatrixWorld(true); }
}

// Runs inside every render, after the camera (and its damping) has been updated for this frame.
const before = scene.onBeforeRender;
scene.onBeforeRender = function (r, s, c, t) { before.call(this, r, s, c, t); frame(c); };

// Screen-space hit test: id of the saved measurement whose line is within tol px of the pointer.
export function hitMeasure(e, c, tol = 12) {
  const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
  const sc = (x, z) => { tmp.set(x, grp.position.y + .02, z).project(c); return tmp.z > 1 ? null : { x: (tmp.x + 1) / 2 * r.width, y: (1 - tmp.y) / 2 * r.height }; };
  let best = null, bd = tol;
  for (const e2 of all) {
    const a = sc(e2.m.x1, e2.m.z1), b = sc(e2.m.x2, e2.m.z2); if (!a || !b) continue;
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.min(1, Math.max(0, ((px - a.x) * dx + (py - a.y) * dy) / l2)) : 0;
    const d = Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
    if (d < bd) { bd = d; best = e2.m.id; }
  }
  return best;
}
