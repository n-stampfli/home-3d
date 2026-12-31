// TV mode: open the app with ?tv=1 for a view-only show of the home on a 1920×1080 TV.
// No editing UI, no pointer editing, never saves (app.readOnly is checked in store.js and sync.js).
// The camera flies slowly around the shown floor; Enter switches to a top-down plan.
// Remote keys: Left/Right step 45° (plan: 90°), Up/Down change floor, Enter fly-around / plan.
// Back and Escape are left to the outer page. prefers-reduced-motion (or &still=1): a still view
// that changes angle every 30 s with a cross-fade.
import './tv.css';
import { app } from '../model/store.js';
import { initSync, sync } from '../model/sync.js';
import { R, sun, pcam, ocam, oc, pc, grid, scene, frameGate, onFrame } from '../scene/scene.js';
import { rebuild } from '../scene/build.js';
import { rooms } from '../scene/rooms.js';
import { floors, curFloor, countOn, onFloor, stepFloor } from '../model/floors.js';
import { applyLight } from '../ui/ui.js';
import { fetchDevices } from './smarthome.js';

export const TV = (() => {
  try { const v = new URLSearchParams(location.search).get('tv'); return v !== null && !/^(0|false|no)$/i.test(v); } catch (_) { return false; }
})();
if (TV) { document.documentElement.classList.add('tv-mode'); document.documentElement.classList.add('tone-warm'); } // TV: a home screen over the flat, warm tone

const ROUND = 75;          // seconds per round of the fly-around
const STILL_EVERY = 30000; // reduced motion: new angle every 30 s
const FADE = 700;          // cross-fade in ms (same as tv.css)
const TZ = 'Europe/Zurich';
const reduce = matchMedia('(prefers-reduced-motion: reduce)');

let mode = 'fly';          // 'fly' | 'plan'
const STILL = /[?&]still=1(&|$)/.test(location.search); // ?tv=1&still=1 forces the still view (testing, or to save GPU)
// &embed=1: shown inside another page (a TV launcher). That page draws its own clock and lights,
// keeps the keyboard focus and sends the remote keys here with postMessage({tvKey}); {tvRefresh: true} re-reads
// the real lights at once (after that page switched one).
const EMBED = /[?&]embed=1(&|$)/.test(location.search);
// &dark=1: always the night look (dark room, the real lamps glow).
const DARK = /[?&]dark=1(&|$)/.test(location.search);
let still = reduce.matches || STILL;
let ang = .6, step = 0, stepTo = 0, planAng = 0, planTo = 0;
let fit = null, shown = null, userFloor = false, lastT = performance.now() / 1000, lastFrame = 0, force = true, stillN = 0;
let hud, clockEl, statusEl, veil, phase = null, queue = [], tm = 0;

const hourIn = () => +new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date());
const isNight = () => { if (DARK) return true; const h = hourIn(); return h >= 19 || h < 7; };
const clockText = () => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());

// The floor with the most objects (the first floor on a tie).
function busiestFloor() {
  let best = floors()[0], n = -1;
  for (const f of floors()) { const c = countOn(f.id); if (c > n) { best = f; n = c; } }
  return best;
}

// Bounding box of the walls on the shown floor (items and lights if there are no walls).
function computeFit() {
  const f = curFloor(), H = +app.S.wallH || 2.5;
  let pts = app.S.walls.filter(w => onFloor(w)).flatMap(w => [[w.x1, w.z1], [w.x2, w.z2]]);
  if (!pts.length) pts = [...app.S.items, ...app.S.lights].filter(o => onFloor(o)).map(o => [o.x, o.z]);
  if (!pts.length) pts = [[-4, -3], [4, 3]];
  const xs = pts.map(p => p[0]), zs = pts.map(p => p[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), z0 = Math.min(...zs), z1 = Math.max(...zs);
  fit = { cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, w: Math.max(x1 - x0, 2), d: Math.max(z1 - z0, 2), elev: f.elev, H };
}

function flyPose(theta, t) {
  const { cx, cz, w, d, elev, H } = fit;
  const rs = .5 * Math.hypot(w, d, H), vf = pcam.fov * Math.PI / 180, hf = 2 * Math.atan(Math.tan(vf / 2) * pcam.aspect);
  const dist = rs / Math.sin(Math.min(vf, hf) / 2) * (EMBED ? 1.3 : .92);   // embed: the room has to fit above its lights strip
  const phi = (56 + 7 * Math.sin(t * 2 * Math.PI / 170)) * Math.PI / 180; // gentle height change, ~3 min period; high enough to see into a small room over its 2.5 m walls
  const ty = elev + H * .3;
  pcam.position.set(cx + dist * Math.cos(phi) * Math.sin(theta), ty + dist * Math.sin(phi), cz + dist * Math.cos(phi) * Math.cos(theta));
  oc.target.set(cx, ty, cz);
}

function planPose(a) {
  const { cx, cz, w, d, elev } = fit, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a));
  const W = w * c + d * s, D = w * s + d * c, hh = (ocam.top - ocam.bottom) / 2 || 7, asp = (ocam.right - ocam.left) / (ocam.top - ocam.bottom) || 1;
  ocam.position.set(cx, elev + 50, cz); ocam.up.set(Math.sin(a), 0, -Math.cos(a)); ocam.lookAt(cx, elev, cz);
  ocam.zoom = Math.min(hh / (D / 2 * 1.12), hh * asp / (W / 2 * 1.12)); ocam.updateProjectionMatrix();
}

function tick() {
  const now = performance.now() / 1000, dt = Math.min(now - lastT, .25); lastT = now;
  if (!fit || curFloor().id !== shown) { shown = curFloor().id; computeFit(); status(); }
  const k = still ? 1 : 1 - Math.exp(-dt * 2.2);
  step += (stepTo - step) * k; planAng += (planTo - planAng) * k;
  if (mode === 'fly') { if (!still) ang += dt * 2 * Math.PI / ROUND; flyPose(ang + step, still ? stillN * 47 : now); }
  else planPose(planAng);
}

// Frame budget: 30 fps while moving, 2 fps for the still view (reduced motion).
function gate() {
  const now = performance.now();
  if (force) { force = false; lastFrame = now; return true; }
  const moving = Math.abs(stepTo - step) > 1e-3 || Math.abs(planTo - planAng) > 1e-3;
  if (now - lastFrame < (still && !moving ? 500 : 1000 / 30 - 2)) return false;
  lastFrame = now; return true;
}

// Cross-fade through the background colour; fn runs while the view is covered.
function fade(fn) {
  queue.push(fn);
  if (phase === 'in') return;
  phase = 'in'; clearTimeout(tm);
  veil.style.background = scene.background ? '#' + scene.background.getHexString() : 'var(--bg)';
  veil.classList.add('on');
  tm = setTimeout(() => {
    const q = queue; queue = []; q.forEach(f => f()); force = true;
    tm = setTimeout(() => { phase = 'out'; veil.classList.remove('on'); tm = setTimeout(() => { phase = null; }, FADE); }, 150);
  }, FADE);
}

function status() {
  if (!statusEl) return;
  const head = floors().length > 1 ? curFloor().name : 'Home 3D', parts = [];
  if (rooms.length) parts.push(rooms.length === 1 ? '1 room' : `${rooms.length} rooms`);
  const ls = app.S.lights.filter(l => onFloor(l)), on = ls.filter(l => l.on).length;
  if (ls.length) parts.push(`${on} of ${ls.length} ${ls.length === 1 ? 'light' : 'lights'} on`);
  let line = parts.length ? `${head}: ${parts.join(', ')}.` : head; // one plain sentence, no dot chain
  if (sync.state === 'offline') line += app.fresh ? ' Sample flat, the server is not answering.' : ' The server is not answering, this is the last saved copy.';
  statusEl.textContent = line;
}

function tickClock() { const t = clockText(); if (clockEl.textContent !== t) clockEl.textContent = t; }

function checkNight(animated) {
  const n = isNight(); if (n === app.night) return;
  const go = () => { app.night = n; applyLight(); status(); };
  if (animated) fade(go); else go();
}

// New data from the server (or the first load): redraw, keep the user's floor if they picked one.
function onData() {
  app.sel = null; app.multi = [];
  if (!userFloor || !floors().some(f => f.id === app.floor)) app.floor = busiestFloor().id;
  rebuild(); computeFit(); shown = curFloor().id; status(); force = true;
}

function onKey(e) {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;
  if (k === 'ArrowLeft' || k === 'ArrowRight') {
    e.preventDefault();
    const d = k === 'ArrowRight' ? 1 : -1;
    if (mode === 'plan') { if (still) fade(() => { planTo += d * Math.PI / 2; planAng = planTo; }); else planTo += d * Math.PI / 2; }
    else if (still) fade(() => { stepTo += d * Math.PI / 4; step = stepTo; });
    else stepTo += d * Math.PI / 4;
  } else if (k === 'ArrowUp' || k === 'ArrowDown') {
    e.preventDefault(); if (e.repeat) return;
    const f = stepFloor(k === 'ArrowUp' ? 1 : -1); if (!f) return;
    fade(() => { userFloor = true; app.floor = f.id; rebuild(); });
  } else if (k === 'Enter') {
    e.preventDefault(); if (e.repeat) return;
    fade(() => { mode = mode === 'fly' ? 'plan' : 'fly'; app.view = mode === 'fly' ? '3d' : 'plan'; grid.visible = false; });
  }
  // Escape, Backspace, BrowserBack: nothing here (the outer page handles them).
}

export function initTV() {
  // light on the GPU: pixel ratio 1, smaller shadow map (set before the first frame), 30 fps
  R.setPixelRatio(1);
  sun.shadow.mapSize.set(1024, 1024);
  frameGate.ok = gate;
  onFrame.push(tick);
  oc.enabled = false; pc.enabled = false; oc.minDistance = 0; oc.maxDistance = 1000;

  hud = document.createElement('div'); hud.className = 'tv-hud';
  hud.innerHTML = '<div class="tv-clock num"></div><p class="tv-status"></p>';
  clockEl = hud.firstChild; statusEl = hud.lastChild;
  veil = document.createElement('div'); veil.className = 'tv-veil'; veil.setAttribute('aria-hidden', 'true');
  document.body.append(veil, hud);
  if (EMBED) {
    document.documentElement.classList.add('tv-embed'); hud.hidden = true;
    // the outer page's lights strip covers the lower ~35 %: draw the picture 14 % of the height higher (and from further away, see flyPose)
    const lift = () => { pcam.setViewOffset(innerWidth, innerHeight, 0, Math.round(innerHeight * .14), innerWidth, innerHeight); force = true; };
    lift(); addEventListener('resize', lift);
  }
  tickClock(); setInterval(tickClock, 1000);

  checkNight(false); setInterval(() => checkNight(true), 30000);
  onData();

  setInterval(() => { if (still && mode === 'fly') fade(() => { stillN++; ang += Math.PI / 4; }); }, STILL_EVERY);
  reduce.addEventListener('change', e => { still = e.matches || STILL; force = true; });
  addEventListener('keydown', onKey);
  if (EMBED) addEventListener('message', e => {   // view-only: the worst a stray message can do is turn the camera
    const m = e.data || {};
    if (m.tvRefresh) fetchDevices();
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter'].includes(m.tvKey)) onKey({ key: m.tvKey, repeat: false, preventDefault() {} });
  });

  // Read only: loads the project and checks for a newer version every 20 s (sync.js); never pushes.
  initSync({ status, loaded: onData }, () => false).then(onData);
}
