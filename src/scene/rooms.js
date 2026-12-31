// Room labels ("Living room   23.4 m²") on the floor, a faint tint on the selected room, and the
// small room panel. Rooms are recomputed from the walls on every rebuild (see model/rooms.js).
import * as THREE from 'three';
import { app, commit } from '../model/store.js';
import { findRooms, nameRooms, fmtArea } from '../model/rooms.js';
import { uid, esc } from '../util.js';
import { scene } from './scene.js';
import { onFloor, curElev, stampFloor } from '../model/floors.js';
import { climateLabel, climateRow } from '../feature/smarthome.js';

export let rooms = [];                 // detected rooms of the last build, with id/name
const roomG = new THREE.Group(); roomG.renderOrder = 10; scene.add(roomG);
let labels = [], tint = null;
const LABEL_PX = 28;                   // label height on screen in CSS pixels (plan and 3D)

const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const font = () => css('--font-text') || '"Noto Sans", sans-serif';
const mono = () => css('--font-mono') || 'monospace';

// Text label as a canvas texture: name in text colour (Noto Sans 700), area in text-2 (mono), solid surface tag.
function labelTexture(name, area, selected) {
  const S = 2, H = LABEL_PX * S, f = font(), c = document.createElement('canvas'), g = c.getContext('2d');
  const fName = `700 ${13 * S}px ${f}`, fArea = `400 ${12 * S}px ${mono()}`, sep = '   ';
  g.font = fName; const wn = g.measureText(name).width;
  g.font = fArea; const wa = g.measureText(sep + area).width;
  const pad = 12 * S, W = Math.ceil(wn + wa + 2 * pad);
  c.width = W; c.height = H;
  g.beginPath(); g.roundRect(S, S, W - 2 * S, H - 2 * S, 6 * S);
  g.fillStyle = css('--surface') || '#121418'; g.globalAlpha = .92; g.fill(); g.globalAlpha = 1;
  g.lineWidth = selected ? 2 * S : S; g.strokeStyle = selected ? (css('--loud-hex') || '#2f45ff') : (css('--line') || 'rgba(245,245,247,.12)'); g.stroke();
  g.textBaseline = 'middle';
  g.font = fName; g.fillStyle = css('--text') || '#f5f5f7'; g.fillText(name, pad, H / 2 + S);
  g.font = fArea; g.fillStyle = css('--text-2') || '#9ba1aa'; g.fillText(sep + area, pad + wn, H / 2 + S);
  const t = new THREE.CanvasTexture(c); t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
  return { t, w: W / S, h: H / S };
}

// Keep the label the same size on screen in both views (it is scaled before each draw).
function keepScreenSize(sp, px) {
  sp.onBeforeRender = (r, s, camera) => {
    const hpx = r.domElement.clientHeight || 1;
    let wpp; // world units per CSS pixel at the label
    if (camera.isOrthographicCamera) wpp = (camera.top - camera.bottom) / camera.zoom / hpx;
    else wpp = 2 * camera.position.distanceTo(sp.position) * Math.tan(camera.fov * Math.PI / 360) / hpx;
    sp.scale.set(px.w * wpp, px.h * wpp, 1); sp.updateMatrixWorld();
  };
}

function clear() {
  for (const l of labels) { l.material.map.dispose(); l.material.dispose(); }
  if (tint) { tint.geometry.dispose(); tint.material.dispose(); }
  while (roomG.children.length) roomG.remove(roomG.children[0]);
  labels = []; tint = null;
}

// Recompute the rooms from the walls and redraw labels. Called from rebuild() and refreshOne().
export function buildRooms() {
  clear();
  roomG.position.y = curElev();
  roomG.visible = !app.readOnly; // TV mode: no room labels on the floor
  rooms = nameRooms(findRooms(app.S.walls.filter(w => onFloor(w))), (app.S.rooms || []).filter(q => onFloor(q)));
  const sel = app.sel && app.sel.t === 'room' ? app.sel.id : null;
  rooms.forEach((r, i) => {
    const on = sel && r.id === sel, px = labelTexture(r.name, fmtArea(r.area) + climateLabel(r.id), on); // + live temperature (feature/smarthome.js)
    const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: px.t, depthTest: false, depthWrite: false, transparent: true }));
    sp.position.set(r.x, .05, r.z); sp.renderOrder = 10; sp.userData.room = i;
    keepScreenSize(sp, px); roomG.add(sp); labels.push(sp);
    if (on) {
      const shape = new THREE.Shape(r.poly.map(p => new THREE.Vector2(p.x, -p.z)));
      tint = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color: css('--loud-hex') || '#2f45ff', transparent: true, opacity: .14, depthWrite: false }));
      tint.rotation.x = -Math.PI / 2; tint.position.y = .008; roomG.add(tint);
    }
  });
}

// Pointer pick (Select tool): a tapped label -> {t:'room', id}. A room without a stored entry gets
// one now (its default name and label point), so it can be selected and named.
export function pickRoom(ray) {
  const hit = ray.intersectObjects(labels, false)[0]; if (!hit) return null;
  const r = rooms[hit.object.userData.room]; if (!r) return null;
  if (!r.id) {
    r.id = uid();
    (app.S.rooms = app.S.rooms || []).push(stampFloor({ id: r.id, name: r.name, x: +r.x.toFixed(2), z: +r.z.toFixed(2) }));
  }
  return { t: 'room', id: r.id };
}

// Properties panel body for a selected room (ui.js showProps).
export function roomPanel(o) {
  const r = rooms.find(q => q.id === o.id);
  return `<h2 class="panel-title">Room</h2>`
    + `<label class="f-row"><span>Room name</span><input class="input" type="text" data-room="name" value="${esc(o.name || '')}" maxlength="40" enterkeyhint="done"></label>`
    + `<div class="f-row"><span>Floor area</span><output class="num room-area">${r ? fmtArea(r.area) : '–'}</output></div>`
    + `<p class="small">Clear floor inside the walls. Walls that do not close a room are left out.</p>`
    + climateRow(o); // climate sensor picker and reading (feature/smarthome.js)
}

export function initRooms() {
  const P = document.querySelector('#props');
  const stored = () => app.sel && app.sel.t === 'room' ? (app.S.rooms || []).find(q => q.id === app.sel.id) : null;
  P.addEventListener('input', e => {
    if (e.target.dataset.room !== 'name') return;
    const o = stored(); if (!o) return;
    o.name = e.target.value; buildRooms();
  });
  P.addEventListener('change', e => {
    if (e.target.dataset.room !== 'name') return;
    const o = stored(); if (!o) return;
    o.name = e.target.value.trim();
    if (!o.name) { o.name = 'Room'; e.target.value = o.name; } // a room always has a name
    buildRooms(); commit();
  });
  P.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.room) e.target.blur(); });
  // theme or font change: redraw the labels in the new colours
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => app.S && buildRooms());
  // The labels are drawn on a canvas: draw them again once the vendored fonts are loaded.
  document.fonts.load(`700 13px ${font()}`).then(() => document.fonts.load(`400 12px ${mono()}`)).then(() => app.S && buildRooms()).catch(() => { });
  if (document.fonts) document.fonts.ready.then(() => app.S && buildRooms());
}
