// Storen (exterior roller blinds / Lamellenstoren) on windows.
// Data: a window opening may have an optional `blind: {pos, dev?, side?}`
//   pos  0 = fully open (up) ... 1 = fully closed (down)
//   dev  device name of the real Storen (for later: no hardware is connected)
//   side 1 or -1 = which side of the wall is outside (wall-local z); missing = worked out automatically
// The blind is drawn as children of the wall group (built in buildWall), so a tap on it selects the wall.
// Up/Down animate over TRAVEL_S seconds; one undo step when all movements have finished.
import * as THREE from 'three';
import './blinds.css';
import { app, commit } from '../model/store.js';
import { G, M, onFrame } from '../scene/scene.js';
import { refreshOne } from '../scene/build.js';
import { findRooms, pointInPoly } from '../model/rooms.js';
import { floorOf } from '../model/floors.js';
import { $, esc, len, clamp } from '../util.js';
import { icon } from '../ui/icons.js';

// Full travel in the app. The real Storen take about 20 s; the 3D view is sped up to 3 s.
export const TRAVEL_S = 3;
const SLAT = .08;                 // slat pitch (one slat per 8 cm)
const OFF = .06;                  // gap between the wall face and the blind
const HOUSING_H = .16, HOUSING_D = .12;
const SLAT_COL = '#6c717a', HOUSING_COL = '#4d525a';
const API = './api/home/blind';

const live = new Map();    // op id -> set(pos): moves the drawn blind
const moving = new Map();  // op id -> {target}
const msgs = new Map();    // op id -> quiet message from the server

const STOP_IC = '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="7" width="10" height="10" rx="1.5"/></svg>';
const bpos = op => clamp(+op.blind.pos || 0, 0, 1);

function findOp(id) {
  for (const w of app.S.walls) for (const op of w.ops || []) if (op.id === id) return { w, op };
  return null;
}
const allBlinds = () => app.S.walls.flatMap(w => (w.ops || []).filter(op => op.type === 'window' && op.blind));

// ---- which side is outside ----
const roomCache = new Map(); // floor id -> {key, rooms}
function roomsOn(fid) {
  const ws = app.S.walls.filter(w => floorOf(w) === fid);
  const key = ws.map(w => [w.x1, w.z1, w.x2, w.z2, w.t].join(',')).join(';');
  let c = roomCache.get(fid);
  if (!c || c.key !== key) { c = { key, rooms: findRooms(ws), ws }; roomCache.set(fid, c); }
  return c;
}
// +1 = the wall's local +z side is outside. The side that lies in a detected room is inside;
// if that does not decide it (no rooms, or rooms on both sides), the side away from the middle of the floor.
export function blindSide(w, op) {
  const s = op.blind && op.blind.side;
  if (s === 1 || s === -1) return s;
  const L = len(w) || 1, dx = (w.x2 - w.x1) / L, dz = (w.z2 - w.z1) / L, nx = -dz, nz = dx;
  const px = w.x1 + dx * op.pos, pz = w.z1 + dz * op.pos;
  const { rooms, ws } = roomsOn(floorOf(w));
  const inP = rooms.some(r => pointInPoly(px + nx * .3, pz + nz * .3, r.poly));
  const inN = rooms.some(r => pointInPoly(px - nx * .3, pz - nz * .3, r.poly));
  if (inP !== inN) return inP ? -1 : 1;
  let cx = 0, cz = 0;
  for (const q of ws) { cx += q.x1 + q.x2; cz += q.z1 + q.z2; }
  cx /= 2 * ws.length || 1; cz /= 2 * ws.length || 1;
  return (px - cx) * nx + (pz - cz) * nz >= 0 ? 1 : -1;
}

// ---- 3D (hook in buildWall) ----
const box = (g, mat, sx, sy, sz, x, y, z) => {
  const m = new THREE.Mesh(G.b, mat); m.scale.set(sx, sy, sz); m.position.set(x, y, z);
  m.castShadow = true; m.receiveShadow = true; g.add(m); return m;
};

export function addBlinds(g, w) {
  const L = len(w), H = app.S.wallH;
  for (const op of w.ops || []) {
    if (op.type !== 'window' || !op.blind) continue;
    const a = Math.max(0, op.pos - op.w / 2), b = Math.min(L, op.pos + op.w / 2);
    const top = Math.min(op.top, H), bot = Math.min(op.b, top);
    if (b - a < .05 || top - bot < .05) continue;
    const s = blindSide(w, op), z = s * (w.t / 2 + OFF), W = b - a + .04, cx = (a + b) / 2;
    const bg = new THREE.Group(); g.add(bg);
    const hy = Math.min(top + HOUSING_H / 2, H - HOUSING_H / 2);
    box(bg, M(HOUSING_COL), W + .04, HOUSING_H, HOUSING_D, cx, hy, s * (w.t / 2 + HOUSING_D / 2));
    for (const x of [a - .01, b + .01]) box(bg, M(HOUSING_COL), .025, top - bot, .04, x, (top + bot) / 2, z); // guide rails
    const n = Math.ceil((top - bot) / SLAT), slats = [];
    for (let i = 0; i < n; i++) { const m = box(bg, M(SLAT_COL), W - .02, SLAT - .008, .012, cx, top, z); m.rotation.x = s * .25; slats.push(m); }
    const rail = box(bg, M(HOUSING_COL), W - .02, .03, .03, cx, top, z);
    const set = p => {
      const yb = top - clamp(p, 0, 1) * (top - bot);
      rail.position.y = Math.max(yb, bot) + .015;
      slats.forEach((m, i) => { const y = top - (i + .5) * SLAT; m.visible = y > yb + .03; m.position.y = y; });
    };
    set(bpos(op));
    live.set(op.id, set);
  }
}

// ---- movement ----
function finishIfIdle() { if (!moving.size) commit(); }

export function blindCmd(id, cmd) {
  const f = findOp(id); if (!f || !f.op.blind) return;
  if (cmd === 'stop') { const was = moving.delete(id); if (was) finishIfIdle(); }
  else {
    const target = cmd === 'up' ? 0 : 1;
    if (bpos(f.op) !== target) moving.set(id, { target }); else moving.delete(id);
  }
  send(f.op, cmd);
  redraw(id);
}

// All Storen on every floor (File dialog).
function allCmd(cmd) { for (const op of allBlinds()) blindCmd(op.id, cmd); }

let lastT = 0;
function frame() {
  const now = performance.now(), dt = Math.min((now - lastT) / 1000, .1); lastT = now;
  if (!moving.size) return;
  for (const [id, m] of moving) {
    const f = findOp(id);
    if (!f || !f.op.blind) { moving.delete(id); continue; }
    let p = bpos(f.op);
    const step = dt / TRAVEL_S;
    p = m.target > p ? Math.min(m.target, p + step) : Math.max(m.target, p - step);
    f.op.blind.pos = Math.round(p * 1000) / 1000;
    const set = live.get(id); if (set) set(p);
    if (p === m.target) { moving.delete(id); redraw(id); }
    else showPos(id, p);
  }
  if (!moving.size) commit();
}

// ---- connection to the real Storen (POST ./api/home/blind); only blinds with a device name ----
async function send(op, cmd) {
  const dev = (op.blind.dev || '').trim(); if (!dev) return;
  let t = '';
  try {
    const r = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dev, cmd }), cache: 'no-store' });
    if (!r.ok) { const j = await r.json().catch(() => ({})); t = j.error || `The server answered ${r.status}.`; }
  } catch (_) { t = 'The server is not answering. Only the 3D view moved.'; }
  if (t) msgs.set(op.id, t); else msgs.delete(op.id);
  redraw(op.id);
}

// ---- panel (hook in the wall panel of ui.js, one block per window) ----
const posText = p => p <= 0 ? 'Open' : p >= 1 ? 'Closed' : Math.round(p * 100) + ' %';

export function blindRow(op) {
  if (op.type !== 'window') return '';
  const id = esc(op.id);
  if (!op.blind) return `<div class="bl" data-bl="${id}"><div class="acts"><button class="btn btn--sm" data-ba="add">Add Storen</button></div></div>`;
  const p = bpos(op), mv = moving.get(op.id), m = msgs.get(op.id);
  const pr = t => ` aria-pressed="${!!(mv && mv.target === t)}"`;
  return `<div class="bl" data-bl="${id}">
    <label class="f-row"><span>Storen</span><input type="range" data-bpos min="0" max="1" step=".01" value="${p}" aria-label="Storen position, open to closed"><output class="num">${posText(p)}</output></label>
    <div class="bl-move" role="group" aria-label="Move Storen">
      <button class="btn btn--sm" data-ba="up"${pr(0)}>${icon('up')}Up</button>
      <button class="btn btn--sm" data-ba="stop">${STOP_IC}Stop</button>
      <button class="btn btn--sm" data-ba="down"${pr(1)}>${icon('down')}Down</button>
    </div>
    <label class="f-row"><span>Device (for later)</span><input class="input" type="text" data-bdev value="${esc(op.blind.dev || '')}" placeholder="storen.living_room" maxlength="60"></label>
    ${m ? `<p class="small bl-msg" role="status">${esc(m)}</p>` : ''}
    <div class="acts"><button class="btn btn--sm btn--ghost" data-ba="flip">Swap outside</button><button class="btn btn--sm btn--ghost" data-ba="rm">Remove Storen</button></div>
  </div>`;
}

// Re-render one blind block in the open panel (keeps the rest of the panel and its scroll position).
function redraw(id) {
  const el = document.querySelector(`#props .bl[data-bl="${CSS.escape(id)}"]`), f = findOp(id);
  if (!el || !f) return;
  const focus = document.activeElement && el.contains(document.activeElement) ? document.activeElement.dataset.ba : null;
  el.outerHTML = blindRow(f.op);
  if (focus) { const b = document.querySelector(`#props .bl[data-bl="${CSS.escape(id)}"] [data-ba="${focus}"]`); if (b) b.focus(); }
}
function showPos(id, p) {
  const el = document.querySelector(`#props .bl[data-bl="${CSS.escape(id)}"]`); if (!el) return;
  const r = el.querySelector('[data-bpos]'); if (r && document.activeElement !== r) r.value = p;
  const o = el.querySelector('output'); if (o) o.textContent = posText(p);
}

const rebuildWall = w => refreshOne({ t: 'wall', id: w.id });

function onClick(e) {
  const b = e.target.closest('[data-ba]'), blk = e.target.closest('.bl'); if (!b || !blk) return;
  const id = blk.dataset.bl, f = findOp(id); if (!f) return;
  const a = b.dataset.ba;
  if (a === 'up' || a === 'down' || a === 'stop') { blindCmd(id, a); return; }
  if (a === 'add') f.op.blind = { pos: 0 };
  else if (a === 'rm') { moving.delete(id); msgs.delete(id); delete f.op.blind; }
  else if (a === 'flip') f.op.blind.side = -blindSide(f.w, f.op);
  rebuildWall(f.w); commit(); redraw(id);
}

function onInput(e) {
  const blk = e.target.closest('.bl'); if (!blk) return;
  const f = findOp(blk.dataset.bl); if (!f || !f.op.blind) return;
  if (e.target.matches('[data-bpos]')) {
    const p = clamp(+e.target.value, 0, 1);
    moving.delete(f.op.id); f.op.blind.pos = p;
    const set = live.get(f.op.id); if (set) set(p);
    showPos(f.op.id, p);
  } else if (e.target.matches('[data-bdev]')) {
    const v = e.target.value.trim();
    if (v) f.op.blind.dev = v; else delete f.op.blind.dev;
    msgs.delete(f.op.id);
  }
}
function onChange(e) { if (e.target.closest('.bl') && e.target.matches('[data-bpos],[data-bdev]')) commit(); }

// ---- "All Storen" section in the File dialog ----
function fileSection() {
  let s = $('#blSec');
  if (!s) {
    s = document.createElement('section'); s.className = 'dsec'; s.id = 'blSec';
    const first = $('#dFile .dsec'); first.after(s);
    s.addEventListener('click', e => { const b = e.target.closest('[data-ball]'); if (b) { allCmd(b.dataset.ball); renderFile(); } });
  }
  return s;
}
function renderFile() {
  const s = fileSection(), list = allBlinds();
  const closed = list.filter(op => bpos(op) >= 1).length, open = list.filter(op => bpos(op) <= 0).length;
  const state = !list.length ? '' : list.length === 1 ? `1 Storen, ${posText(bpos(list[0])).toLowerCase()}.`
    : `${list.length} Storen: ${open} open, ${closed} closed, ${list.length - open - closed} in between.`;
  s.innerHTML = `<h2 class="panel-title">Storen</h2>` + (list.length
    ? `<p class="small" role="status">${state}</p><div class="acts"><button class="btn btn--sm" data-ball="up">${icon('up')}All up</button><button class="btn btn--sm" data-ball="stop">${STOP_IC}Stop all</button><button class="btn btn--sm" data-ball="down">${icon('down')}All down</button></div>`
    : `<p class="small">No Storen yet. Select a wall with a window and press Add Storen.</p>`);
}

export function initBlinds() {
  const P = $('#props');
  P.addEventListener('click', onClick);
  P.addEventListener('input', onInput);
  P.addEventListener('change', onChange);
  $('#file').addEventListener('click', renderFile);
  lastT = performance.now();
  onFrame.push(frame);
}

