// Control mode: open the app with ?control=1 (for a smart home dashboard, in an iframe: ?control=1&embed=1).
// The home as a light switch: one tap / click on a lamp switches the REAL lamp on or off; hold it (touch) or
// right-click (mouse) for a small brightness box. Drag to turn the view, pinch / wheel to zoom.
// No editing tools, never saves (app.readOnly, like TV mode); the project is read from the server.
// Only linked lamps (light.ent = a real device name) do something; switching goes through our own
// server (./api/home/light, feature/smarthome.js), so the parent page never needs the smart-home token.
// URL options: &theme=light|dark (UI colours; dark also gives the night look, lamps glow), &night=0|1 (override).
// The TV (an item marked tv: true, else the one called "tv", see isTV): a tap switches the real TV on/off
// through ./api/home/tv (server/src/home.rs).
// Parent page (embed): postMessage({theme}), ({night}), ({refresh: true}) to re-read the lamps now. We send
// {home3d: 'ready'} after the first load, {home3d: 'light', name, on, level} / {home3d: 'tv', on} after a switch, to the parent's
// origin only. A message can never switch a lamp (only a real tap in this frame does).
import './control.css';
import * as THREE from 'three';
import { app } from '../model/store.js';
import { initSync } from '../model/sync.js';
import { cv, cam, ctl, world, pcam, oc } from '../scene/scene.js';
import { rebuild } from '../scene/build.js';
import { onFloor, floorElev, curFloor } from '../model/floors.js';
import { applyLight, hint } from '../ui/ui.js';
import { sh, deviceOf, switchLight, fetchDevices } from './smarthome.js';
import { esc } from '../util.js';
import { icon } from '../ui/icons.js';

const qs = new URLSearchParams(location.search);
const flag = k => { const v = qs.get(k); return v !== null && !/^(0|false|no)$/i.test(v); };
export const CONTROL = flag('control');
const EMBED = flag('embed');
const LONG_MS = 500, MOVE_PX = 8;

if (CONTROL) document.documentElement.classList.add('control-mode');

const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), v3 = new THREE.Vector3();
const lights = () => (app.S.lights || []).filter(l => onFloor(l));
let down = null, pop = null, popLamp = null, levelDrag = false, sayT = 0, fitted = false;
const pointers = new Set();

// ---- messages to the user (the #hint line) ----
function say(t, ms = 4000) { clearTimeout(sayT); hint(t); if (ms) sayT = setTimeout(() => hint(''), ms); }

// ---- what is under the pointer ----
// The TV: an item with `tv: true`, or, when no item has that flag, the item of kind 'tv' or whose model
// id or name contains the word "tv".
const isTV = it => (app.S.items.some(o => o.tv === true) ? it.tv === true
  : it.k === 'tv' || /(^|[^a-z0-9])tv([^a-z0-9]|$)/i.test(it.model || '') || /(^|[^a-z0-9])tv([^a-z0-9]|$)/i.test(it.name || ''));
export const tvItem = () => app.S.items.find(it => onFloor(it) && isTV(it)) || null;

// The lamp or TV the ray hits first (a lamp's invisible 0.6 m hit ball counts), else the nearest lamp on
// screen within a finger's reach, so the small ceiling lamps are easy to hit. {lamp} | {tv} | null
function thingAt(x, y, touch = false) {
  const r = cv.getBoundingClientRect();
  ndc.set((x - r.left) / r.width * 2 - 1, -(y - r.top) / r.height * 2 + 1); ray.setFromCamera(ndc, cam());
  for (const h of ray.intersectObjects(world.children, true)) {
    let o = h.object; while (o && !o.userData.ref) o = o.parent;
    if (!o) continue;
    const ref = o.userData.ref;
    if (ref.t === 'light') { const l = (app.S.lights || []).find(q => q.id === ref.id); if (l) return { lamp: l }; }
    if (ref.t === 'item') { const it = app.S.items.find(q => q.id === ref.id); if (it && isTV(it)) return { tv: it }; }
    break;
  }
  let best = null, bd = touch ? 36 : 24;
  for (const l of lights()) {
    v3.set(l.x, l.y + floorElev(l), l.z).project(cam());
    if (v3.z > 1) continue; // behind the camera
    const d = Math.hypot((v3.x + 1) / 2 * r.width + r.left - x, (1 - v3.y) / 2 * r.height + r.top - y);
    if (d < bd) { bd = d; best = l; }
  }
  return best ? { lamp: best } : null;
}
export const lampAt = (x, y, touch) => (thingAt(x, y, touch) || {}).lamp || null;

// Where a lamp / item is on the screen (CSS px in this page), or null. Read-only; used by tests/browser/control.mjs.
function toScreen(x, y, z) {
  const r = cv.getBoundingClientRect(); v3.set(x, y, z).project(cam());
  return { x: (v3.x + 1) / 2 * r.width + r.left, y: (1 - v3.y) / 2 * r.height + r.top };
}
const lampPoint = id => { const l = lights().find(o => o.id === id); return l ? toScreen(l.x, l.y + floorElev(l), l.z) : null; };
const itemPoint = id => { const it = app.S.items.find(o => o.id === id); return it ? toScreen(it.x, floorElev(it) + (+it.y || 0) + it.h * .6, it.z) : null; };
if (CONTROL) window.home3dControl = { lampPoint, itemPoint };

// ---- the TV (our server passes it on to TV_URL) ----
const TV_MS = 10000;
const tv = { st: null, err: '', busy: false, tried: 0 }; // st: {configured, on, reachable}

async function tvCall(method, body) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 8000);
  let r, d = null;
  try { r = await fetch('./api/home/tv', { method, body: body ? JSON.stringify(body) : undefined, headers: body ? { 'Content-Type': 'application/json' } : {}, signal: ac.signal, cache: 'no-store' }); }
  catch (_) { throw new Error('The Home 3D server is not answering.'); } finally { clearTimeout(t); }
  try { d = await r.json(); } catch (_) { }
  if (!d) throw new Error('The Home 3D server is not answering.');
  if (!r.ok) throw new Error(r.status === 501 ? 'The TV is not connected to Home 3D yet.' : d.error || d.detail || `The Home 3D server answered ${r.status}.`);
  return d;
}

async function fetchTV() {
  if (tv.busy) return;
  tv.tried = Date.now();
  try { tv.st = await tvCall('GET'); tv.err = ''; } catch (e) { tv.err = e.message; }
}

async function toggleTV() {
  if (tv.busy) { say('Still switching the TV…'); return; }
  if (!tv.st && !tv.err) await fetchTV();
  if (tv.st && tv.st.configured === false) { say('The TV is not connected to Home 3D yet.'); return; }
  if (!tv.st) { say(tv.err || 'The TV system is not answering.', 6000); return; }
  const on = !tv.st.on;
  tv.busy = true; say(on ? 'Switching the TV on…' : 'Switching the TV off…', 0);
  try {
    tv.st = await tvCall('POST', { on }); tv.err = '';
    say(`TV: ${tv.st.on ? 'on' : 'off'}`, 2500);
    const to = parentOrigin(); if (to) try { parent.postMessage({ home3d: 'tv', on: tv.st.on }, to); } catch (_) { }
  } catch (e) { tv.err = e.message; say(e.message, 6000); }
  tv.busy = false;
}

// ---- switching ----
function stateText(d) { return `${d.label}: ${d.on ? 'on' : 'off'}${d.on && d.dimmable && d.level != null ? `, ${d.level} %` : ''}`; }

// Why a lamp cannot be switched right now ('' = it can).
function cannot(l) {
  if (!l.ent) return 'This lamp is not linked to a real light.';
  if (!sh.devices) return sh.err || 'Looking for the smart home…';
  const d = deviceOf(l.ent);
  if (!d) return `The smart home has no light called "${l.ent}".`;
  if (!d.reachable) return `${d.label} is not reachable.`;
  return '';
}

function tell(l) {
  const d = deviceOf(l.ent); if (!d) return;
  const to = parentOrigin();
  if (to) try { parent.postMessage({ home3d: 'light', name: d.name, on: d.on, level: d.level }, to); } catch (_) { }
}

async function send(l, body, busyText) {
  const why = cannot(l); if (why) { say(why); if (!sh.devices) fetchDevices(); return; }
  if (sh.pending) { say('Still switching the last lamp…'); return; }
  say(busyText, 0); updatePop();
  const ok = await switchLight(l, body);
  const d = deviceOf(l.ent);
  if (ok && d) { say(stateText(d), 2500); tell(l); } else say(sh.err || 'That did not work. Try again.', 6000);
  updatePop();
}

export function toggle(l) {
  const d = deviceOf(l.ent), label = d ? d.label : 'the lamp';
  return send(l, { on: !(d && d.on) }, d && d.on ? `Switching ${label} off…` : `Switching ${label} on…`);
}

// ---- brightness box (hold / right-click) ----
function openPop(l, x, y) {
  popLamp = l;
  if (!pop) {
    pop = document.createElement('div'); pop.id = 'ctlPop'; pop.className = 'ctl-pop'; pop.setAttribute('role', 'dialog');
    document.body.append(pop);
    pop.addEventListener('click', e => {
      if (e.target.closest('[data-c="close"]')) closePop();
      else if (e.target.closest('[data-c="toggle"]') && popLamp) toggle(popLamp);
    });
    pop.addEventListener('input', e => { if (e.target.dataset.c === 'level') { levelDrag = true; e.target.nextElementSibling.textContent = e.target.value + ' %'; } });
    pop.addEventListener('change', e => {
      if (e.target.dataset.c !== 'level' || !popLamp) return;
      levelDrag = false; send(popLamp, { level: +e.target.value }, `Setting ${(deviceOf(popLamp.ent) || {}).label || 'the lamp'} to ${e.target.value} %…`);
    });
  }
  const d = deviceOf(l.ent), why = cannot(l);
  pop.setAttribute('aria-label', d ? d.label : 'Lamp');
  let h = `<div class="ctl-head"><b>${esc(d ? d.label : l.ent || 'Lamp')}</b><button class="btn btn--icon btn--ghost" data-c="close" aria-label="Close">${icon('x')}</button></div>`;
  if (!why) {
    h += `<button class="btn btn--sm ctl-sw" data-c="toggle" aria-pressed="${!!d.on}">${d.on ? 'On' : 'Off'}</button>`;
    if (d.dimmable) { const v = d.level != null ? d.level : 100; h += `<label class="ctl-row"><span>Brightness</span><input type="range" data-c="level" min="1" max="100" step="1" value="${v}" aria-label="Brightness"><output class="num">${v} %</output></label>`; }
  }
  h += `<p class="small ctl-st" data-c="status" role="status">${esc(why || (sh.pending ? sh.pending : stateText(d)))}</p>`;
  pop.innerHTML = h; pop.hidden = false;
  const r = pop.getBoundingClientRect(), m = 8;
  pop.style.left = Math.max(m, Math.min(innerWidth - r.width - m, x - r.width / 2)) + 'px';
  pop.style.top = Math.max(m, Math.min(innerHeight - r.height - m, y - r.height - 16)) + 'px';
}

function closePop() { if (pop) pop.hidden = true; popLamp = null; levelDrag = false; }

// Keep the open box in step with the real lamp (polls, other switches), without rebuilding it while dragging.
function updatePop() {
  if (!pop || pop.hidden || !popLamp) return;
  const d = deviceOf(popLamp.ent), why = cannot(popLamp);
  const st = pop.querySelector('[data-c="status"]'); if (st) st.textContent = why || (sh.pending ? sh.pending : stateText(d));
  const b = pop.querySelector('[data-c="toggle"]');
  if (b && d) { b.textContent = d.on ? 'On' : 'Off'; b.setAttribute('aria-pressed', String(!!d.on)); b.disabled = !!sh.pending; }
  const rg = pop.querySelector('[data-c="level"]');
  if (rg && d && !levelDrag && d.level != null) { rg.value = d.level; rg.nextElementSibling.textContent = d.level + ' %'; }
  if (!b && !why) { const r = pop.getBoundingClientRect(); openPop(popLamp, r.left + r.width / 2, r.bottom + 16); } // became reachable
}

// ---- pointer: tap = switch, hold / right-click = brightness; drags stay with the orbit controls ----
function onDown(e) {
  pointers.add(e.pointerId);
  if (pointers.size > 1) { cancel(); return; } // pinch
  if (e.pointerType === 'mouse' && e.button !== 0) return; // right button: contextmenu below
  closePop();
  const touch = e.pointerType !== 'mouse';
  down = { id: e.pointerId, x: e.clientX, y: e.clientY, touch, long: false };
  down.timer = setTimeout(() => {
    if (!down) return;
    const l = lampAt(down.x, down.y, touch); if (!l) return;
    down.long = true; ctl().enabled = false; // stop turning the view while the box opens
    openPop(l, down.x, down.y);
  }, LONG_MS);
}
function onMove(e) {
  if (down && e.pointerId === down.id && !down.long && Math.hypot(e.clientX - down.x, e.clientY - down.y) > MOVE_PX) cancel();
}
function cancel() { if (!down) return; clearTimeout(down.timer); if (down.long) ctl().enabled = true; down = null; }
function onUp(e) {
  pointers.delete(e.pointerId);
  if (!down || e.pointerId !== down.id) return;
  const d = down; cancel();
  if (d.long) return;
  const hit = thingAt(d.x, d.y, d.touch);
  if (hit && hit.lamp) toggle(hit.lamp);
  else if (hit && hit.tv) toggleTV();
}
function onCancel(e) { pointers.delete(e.pointerId); if (down && e.pointerId === down.id) cancel(); }
function onContext(e) {
  e.preventDefault();
  const l = lampAt(e.clientX, e.clientY, e.pointerType && e.pointerType !== 'mouse');
  if (down) { down.long = true; clearTimeout(down.timer); } // Android: long-press fires this too
  if (l) openPop(l, e.clientX, e.clientY);
}

// Must run before createControls(), like the editing pointer (see scene.js).
export function attachControlPointer() {
  cv.addEventListener('pointerdown', onDown);
  cv.addEventListener('pointermove', onMove);
  cv.addEventListener('pointerup', onUp);
  cv.addEventListener('pointercancel', onCancel);
  cv.addEventListener('contextmenu', onContext);
}

// ---- view ----
// Frame the walls of the shown floor (the furniture and lamps if there are no walls), seen from the front-right.
function fitView() {
  let pts = app.S.walls.filter(w => onFloor(w)).flatMap(w => [[w.x1, w.z1], [w.x2, w.z2]]);
  if (!pts.length) pts = [...app.S.items, ...(app.S.lights || [])].filter(o => onFloor(o)).map(o => [o.x, o.z]);
  if (!pts.length) return;
  const xs = pts.map(p => p[0]), zs = pts.map(p => p[1]), H = +app.S.wallH || 2.5, elev = curFloor().elev;
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
  const rs = .5 * Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...zs) - Math.min(...zs), H);
  const vf = pcam.fov * Math.PI / 180, hf = 2 * Math.atan(Math.tan(vf / 2) * (pcam.aspect || 1));
  const dist = Math.max(3, rs / Math.sin(Math.min(vf, hf) / 2) * .95), th = .6, ph = 56 * Math.PI / 180, ty = elev + H * .3;
  pcam.position.set(cx + dist * Math.cos(ph) * Math.sin(th), ty + dist * Math.sin(ph), cz + dist * Math.cos(ph) * Math.cos(th));
  oc.target.set(cx, ty, cz); oc.update();
}

// ---- theme from the parent ----
function setTheme(t, night) {
  const dark = t !== 'light';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  app.night = night === undefined || night === null ? dark : !!night;
  applyLight();
}

function parentOrigin() {
  if (!EMBED || parent === window) return '';
  try { return new URL(document.referrer).origin; } catch (_) { return ''; }
}

function onData() {
  app.sel = null; app.multi = []; rebuild(); closePop();
  if (!fitted) { fitted = true; fitView(); }
}

export function initControl() {
  const night = qs.has('night') ? flag('night') : null;
  setTheme(qs.get('theme') || 'dark', night);
  if (EMBED) addEventListener('message', e => {
    if (e.source !== parent) return; // only our own parent page
    const m = e.data || {};
    if (m.theme === 'light' || m.theme === 'dark') setTheme(m.theme, 'night' in m ? m.night : null);
    else if (typeof m.night === 'boolean') { app.night = m.night; applyLight(); }
    if (m.refresh) { fetchDevices(); if (tvItem()) fetchTV(); }
  });
  addEventListener('keydown', e => { if (e.key === 'Escape') closePop(); });
  setInterval(updatePop, 1000);
  setInterval(() => { if (tvItem() && document.visibilityState !== 'hidden' && Date.now() - tv.tried >= TV_MS - 500) fetchTV(); }, 2000);
  say(matchMedia('(pointer: coarse)').matches ? 'Tap a lamp to switch it. Hold it for the brightness.' : 'Click a lamp to switch it. Right-click it for the brightness.', 6000);
  // Read only: loads the project and checks for a newer version every 20 s (sync.js); never pushes.
  initSync({ status: () => { }, loaded: onData }, () => false).then(how => {
    onData();
    if (how === 'offline') say(app.fresh ? 'The server is not answering.' : 'The server is not answering. This is the last copy seen here.', 0);
    const to = parentOrigin(); if (to) try { parent.postMessage({ home3d: 'ready' }, to); } catch (_) { }
  });
  fetchDevices();
}
