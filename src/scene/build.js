// Turns the project data into three.js objects.
import * as THREE from 'three';
import { app, get } from '../model/store.js';
import { K } from '../model/catalog.js';
import { len } from '../util.js';
import { addModel, addLampModel } from '../feature/models.js';
import { drawMeasures } from './measures.js';
import { scene, world, hg, G, M, WALL, GLASS, INV, SEL, SEL_COLOR, POINT_SCALE } from './scene.js';
import { warnText, WARN_COLOR } from '../tools/snap.js';
import { buildRooms } from './rooms.js';
import { floorElev, onFloor } from '../model/floors.js';
import { placeByFloor, clearGhost, afterRebuild, floorLook } from './floors3d.js';
import { buildSlabs } from './slabs.js';
import { addBlinds } from '../feature/blinds.js';
import { liveLight } from '../feature/smarthome.js';
import { trialLook } from '../feature/fit.js';

export const objs = {}; // id -> Group
let helper = null, bgMesh = null, bgSrc = null; // bgSrc = the image source the mesh shows
let groupBoxes = []; // selection boxes of the multi-select group

// Walls are box segments around the openings (no CSG). Local x runs along the wall.
export function buildWall(w) {
  const g = new THREE.Group(), L = len(w), H = app.S.wallH, t = w.t;
  g.position.set(w.x1, floorElev(w), w.z1); g.rotation.y = -Math.atan2(w.z2 - w.z1, w.x2 - w.x1);
  const part = (a, b, y0, y1, glass) => {
    if (b - a < .005 || y1 - y0 < .005) return;
    const m = new THREE.Mesh(G.b, glass ? GLASS : WALL);
    m.scale.set(b - a, y1 - y0, glass ? .03 : t); m.position.set((a + b) / 2, (y0 + y1) / 2, 0);
    if (!glass) m.castShadow = m.receiveShadow = true;
    g.add(m);
  };
  let cur = -t / 2;
  for (const o of [...(w.ops || [])].sort((p, q) => p.pos - q.pos)) {
    const a = Math.max(0, o.pos - o.w / 2), b = Math.min(L, o.pos + o.w / 2), top = Math.min(o.top, H);
    if (a < cur || b <= a) continue;
    part(cur, a, 0, H); part(a, b, 0, o.b); part(a, b, top, H);
    if (o.type === 'window') part(a, b, o.b, top, 1);
    cur = b;
  }
  part(cur, L + t / 2, 0, H);
  addBlinds(g, w); // Storen on windows
  g.userData.ref = { t: 'wall', id: w.id };
  return g;
}

export function buildItem(it) {
  const g = new THREE.Group(), k = K[it.k]; if (!k) return g;
  if (!(it.model && addModel(g, it))) for (const p of k.p) { // a real 3D model replaces the blocks
    const m = new THREE.Mesh(G[p[7] || 'b'], M([it.c, k.c2 || it.c, k.c3 || it.c][p[6] || 0]));
    m.scale.set(p[3] * it.w, Math.max(p[4] * it.h, .005), p[5] * it.d);
    m.position.set((p[0] - .5) * it.w, p[1] * it.h, (p[2] - .5) * it.d);
    m.castShadow = it.h > .05; m.receiveShadow = true; g.add(m);
  }
  if (it.trial) trialLook(g, it); // "Does it fit?" trial piece: see-through, dashed outline
  g.position.set(it.x, floorElev(it) + (+it.y || 0), it.z); g.rotation.y = (it.r || 0) * Math.PI / 180; // optional y: hangs that high above the floor (wall-mounted)
  g.userData.ref = { t: 'item', id: it.id };
  return g;
}

export function buildLight(l) {
  const live = liveLight(l); if (live) l = { ...l, ...live }; // a linked light shows the real light (feature/smarthome.js)
  const g = new THREE.Group(); g.position.set(l.x, l.y + floorElev(l), l.z);
  if (!(l.model && addLampModel(g, l))) { // the lamp's own model (feature/models.js), else a plain bulb and shade
    const bulb = new THREE.Mesh(G.s, l.on ? M(l.c, l.c) : M('#8a8f96')); bulb.scale.setScalar(.16); g.add(bulb);
    const shade = new THREE.Mesh(G.c, M('#2b2f36')); shade.scale.set(.34, .14, .34); shade.position.y = .1; g.add(shade);
  }
  const hit = new THREE.Mesh(G.s, INV); hit.scale.setScalar(.6); g.add(hit);
  if (l.on) { const p = new THREE.PointLight(l.c, l.i * (app.night || app.sunDark ? 1 : .18) * POINT_SCALE, 9, 1.6); p.position.y = -.1; g.add(p); }
  g.userData.ref = { t: 'light', id: l.id };
  return g;
}

const build = (t, o) => t === 'wall' ? buildWall(o) : t === 'item' ? buildItem(o) : buildLight(o);

export function rebuild() {
  while (world.children.length) world.remove(world.children[0]);
  for (const k in objs) delete objs[k];
  clearGhost();
  for (const t of ['wall', 'item', 'light']) for (const o of app.S[t + 's']) { const g = build(t, o); if (placeByFloor(o, g)) { world.add(g); objs[o.id] = g; } }
  if (app.sel && !get(app.sel)) app.sel = null;
  if (app.multi.length) { app.multi = app.multi.filter(r => get(r)); if (app.multi.length < 2) app.multi = []; }
  updateSel();
  if ((!app.S.bg || !app.bgData) && bgMesh) { scene.remove(bgMesh); bgMesh = null; bgSrc = null; }
  else if (app.S.bg && app.bgData && (!bgMesh || bgSrc !== app.bgData)) setBgImage();
  else placeBg();
  afterRebuild();
  buildSlabs(); // floor slabs and Walk-view ceilings
  drawMeasures();
}

export function refreshOne(ref) {
  const t = ref.t === 'handle' ? 'wall' : ref.t, o = get(ref), old = objs[ref.id];
  if (old) world.remove(old);
  delete objs[ref.id];
  if (o && onFloor(o)) { const g = floorLook(o, build(t, o)); world.add(g); objs[ref.id] = g; }
  if (app.sel && app.sel.id === ref.id) updateSel();
  if (t === 'wall') { buildRooms(); buildSlabs(); } // rooms (and slabs) follow the walls
}

export function updateSel() {
  if (helper) { scene.remove(helper); helper.geometry.dispose(); helper = null; }
  while (hg.children.length) hg.remove(hg.children[0]);
  buildRooms(); // room labels (also shows which room is selected)
  for (const b of groupBoxes) { scene.remove(b); b.geometry.dispose(); }
  groupBoxes = app.multi.filter(r => objs[r.id]).map(r => { const b = new THREE.BoxHelper(objs[r.id], SEL_COLOR); scene.add(b); return b; });
  const sel = app.sel;
  if (!sel || !objs[sel.id]) return;
  helper = new THREE.BoxHelper(objs[sel.id], sel.t === 'item' && warnText(get(sel), app.S) ? WARN_COLOR : SEL_COLOR); scene.add(helper); // red = overlaps
  if (sel.t === 'wall') {
    const w = get(sel);
    for (const n of [1, 2]) {
      const m = new THREE.Mesh(G.s, SEL); m.scale.setScalar(.34);
      m.position.set(w['x' + n], app.S.wallH + .1 + floorElev(w), w['z' + n]);
      m.userData.ref = { t: 'handle', id: w.id, end: n }; hg.add(m);
    }
  }
}

// The imported floor plan image lies flat on the floor.
export function setBgImage() {
  if (bgMesh) { scene.remove(bgMesh); bgMesh = null; }
  bgSrc = app.bgData;
  if (!app.bgData || !app.S.bg) return;
  const img = new Image(), src = app.bgData;
  img.onload = () => {
    if (!app.S.bg || src !== bgSrc) return;
    const t = new THREE.Texture(img); t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
    app.S.bg.a = img.height / img.width;
    if (bgMesh) scene.remove(bgMesh);
    bgMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }));
    bgMesh.rotation.x = -Math.PI / 2; scene.add(bgMesh); placeBg();
  };
  img.src = app.bgData;
}

export function placeBg() {
  if (!bgMesh || !app.S.bg) return;
  const b = app.S.bg;
  bgMesh.scale.set(b.w, b.w * (b.a || 1), 1); bgMesh.position.set(b.x, .006, b.z); bgMesh.material.opacity = b.op;
}
