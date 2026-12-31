// Real 3D models (GLB, or glTF with everything embedded) for furniture items.
// An item with `model` (a model id) shows that model instead of its block parts, stretched to the
// item's w/d/h box, standing on the floor, front = +z (the glTF convention, same as our kinds).
// While a model loads, or when it cannot be loaded (offline, missing), the item shows its blocks.
// Files live on the server (/api/models/<id>); a file not uploaded yet (chosen in this session,
// or kept in IndexedDB from before a reload, see model-upload.js) is used from an object URL, so it
// works here even while the server is offline.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { app, get, commit } from '../model/store.js';
import { K } from '../model/catalog.js';
import { $, uid, snap, esc, clamp } from '../util.js';
import { ctl } from '../scene/scene.js';
import { rebuild, refreshOne } from '../scene/build.js';
import { hint, select, showProps } from '../ui/ui.js';
import { pending, addPending, restored, modelApi, MAX_MODEL } from './model-upload.js';
import { fixFinish, DARK_METAL } from './finish.js';

const loader = new GLTFLoader();
const cache = new Map(); // model id -> { st: 'load' | 'ok' | 'fail', obj, box, t }
const local = new Map(); // model id -> object URL of a file chosen in this session
const RETRY = 20000;     // a failed model is tried again after 20 s (server back online)

// Make a loaded glTF fit the app: no lights or cameras of its own, shadows on, and colours in the
// same "as authored" space as the rest of the scene (colour management is off, see scene.js).
function prepare(root) {
  const drop = [], mats = new Set();
  root.traverse(o => {
    if (o.isLight || o.isCamera) drop.push(o);
    if (o.isMesh) o.castShadow = o.receiveShadow = true;
  });
  drop.forEach(o => o.parent && o.parent.remove(o));
  fixFinish(root); // no glowing handles: unlit / emissive small parts become dark metal (finish.js)
  root.traverse(o => { if (o.isMesh) [].concat(o.material || []).forEach(m => m !== DARK_METAL && mats.add(m)); });
  for (const m of mats) {
    if (m.color) m.color.convertLinearToSRGB();
    if (m.emissive) m.emissive.convertLinearToSRGB();
    for (const k of ['map', 'emissiveMap']) if (m[k]) { m[k].colorSpace = THREE.NoColorSpace; m[k].needsUpdate = true; }
  }
  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  if (box.isEmpty()) throw new Error('empty model');
  return box;
}

function dispose(root) {
  root.traverse(o => {
    if (!o.isMesh) return;
    o.geometry && o.geometry.dispose();
    for (const m of [].concat(o.material || [])) { if (m === DARK_METAL) continue; for (const k in m) if (m[k] && m[k].isTexture) m[k].dispose(); m.dispose(); }
  });
}

const usedBy = id => [...app.S.items, ...(app.S.lights || [])].filter(i => i.model === id);

// Called when a model finished loading (or failed): redraw the items that use it.
function redraw(id) {
  for (const it of usedBy(id)) refreshOne({ t: app.S.items.includes(it) ? 'item' : 'light', id: it.id });
  const s = get(app.sel);
  if (s && s.model === id) showProps();
}

// Object URL of a model that is not on the server yet (also one brought back after a reload).
function localUrl(id) {
  if (!local.has(id) && pending.has(id)) local.set(id, URL.createObjectURL(pending.get(id)));
  return local.get(id);
}

function load(id) {
  let c = cache.get(id);
  if (c && (c.st !== 'fail' || Date.now() - c.t < RETRY)) return c;
  c = { st: 'load' }; cache.set(id, c);
  restored().then(() => loader.loadAsync(localUrl(id) || modelApi(id)))
    .then(g => { const obj = g.scene || g.scenes[0]; Object.assign(c, { obj, box: prepare(obj), st: 'ok' }); })
    .catch(() => Object.assign(c, { st: 'fail', t: Date.now() }))
    .finally(() => { if (cache.get(id) === c) redraw(id); });
  return c;
}

// build.js hook: adds the item's model to its group. Returns false to show the block parts instead.
export function addModel(g, it) {
  const c = load(it.model);
  if (c.st !== 'ok') return false;
  const size = c.box.getSize(new THREE.Vector3()), ctr = c.box.getCenter(new THREE.Vector3());
  const off = new THREE.Group(), fit = new THREE.Group(), f = (a, s) => s > 1e-6 ? a / s : 1;
  off.position.set(-ctr.x, -c.box.min.y, -ctr.z);
  off.add(c.obj.clone(true)); // clones share geometry and materials with the cached model
  fit.scale.set(f(it.w, size.x), f(it.h, size.y), f(it.d, size.z));
  fit.add(off); g.add(fit);
  return true;
}

// build.js hook for a light with `model` : the lamp's own model at its real size, its origin at
// the light's position (no stretching). Meshes named "bulb..." glow while the light is on. Returns false
// while the model loads or cannot be loaded (the light then shows the plain bulb and shade).
export function addLampModel(g, l) {
  const c = load(l.model);
  if (c.st !== 'ok') return false;
  const obj = c.obj.clone(true);
  obj.traverse(o => {
    if (!o.isMesh || !/^bulb/i.test(o.name)) return;
    const m = o.material.clone();   // own material: on/off differs per light
    if (m.emissive) {
      if (!m.userData.onEmissive) m.userData.onEmissive = m.emissive.clone();
      m.emissive.copy(l.on ? m.userData.onEmissive : new THREE.Color(0));
      m.emissiveIntensity = l.on ? 1.6 : 0;
    }
    if (!l.on) m.color.multiplyScalar(.55);
    o.material = m; o.castShadow = false;
  });
  g.add(obj);
  return true;
}

// Free the GPU memory of a model nothing uses any more (it loads again if undo brings it back).
function forget(id) {
  if (usedBy(id).length) return;
  const c = cache.get(id);
  if (c && c.obj) dispose(c.obj);
  cache.delete(id);
}

// ---- choosing a file ----
async function readFile(f) {
  if (f.size > MAX_MODEL) throw new Error('That file is bigger than 50 MB.');
  const buf = await f.arrayBuffer(), head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  const glb = String.fromCharCode(...head) === 'glTF';
  let g;
  try { g = await loader.parseAsync(buf, ''); }
  catch (_) { throw new Error(glb ? 'That .glb file could not be read.' : 'That file could not be read. Use a .glb file, or a .gltf with everything embedded.'); }
  const obj = g.scene || g.scenes[0], box = prepare(obj);
  const id = uid() + Date.now().toString(36), blob = new Blob([buf], { type: glb ? 'model/gltf-binary' : 'model/gltf+json' });
  local.set(id, URL.createObjectURL(blob));
  addPending(id, blob); // uploaded to the server with the next save; kept on disk until then
  cache.set(id, { st: 'ok', obj, box });
  return { id, box, name: f.name.slice(0, 80) };
}

async function chooseFor(input) {
  const f = input.files[0], o = get(app.sel); input.value = '';
  if (!f || !o || app.sel.t !== 'item') return;
  hint('Reading the model…');
  try {
    const m = await readFile(f), old = o.model;
    o.model = m.id; o.modelName = m.name;
    refreshOne(app.sel); commit(); showProps();
    if (old) forget(old);
    hint('Model added. It is stretched to the width, depth and height in the panel.');
  } catch (e) { hint(e.message); }
}

async function addNew(input) {
  const f = input.files[0]; input.value = '';
  if (!f) return;
  $('#pal').hidden = true; hint('Reading the model…');
  try {
    const m = await readFile(f), s = m.box.getSize(new THREE.Vector3());
    const big = Math.max(s.x, s.y, s.z), real = big >= .05 && big <= 6; // looks like metres
    const k = real ? 1 : .6 / (big || 1), r2 = v => Math.round(v * 100) / 100;
    const c = ctl().target, it = {
      id: uid(), k: 'box', x: snap(c.x), z: snap(c.z), r: 0,
      w: r2(clamp(s.x * k, .1, 5)), d: r2(clamp(s.z * k, .1, 5)), h: r2(clamp(s.y * k, .01, 3)),
      c: K.box.c, model: m.id, modelName: m.name,
    };
    app.S.items.push(it); rebuild(); select({ t: 'item', id: it.id }); commit();
    hint(real ? `${m.name} added at its real size. Drag it into place.` : `${m.name} has no size in metres, so it got a 0.6 m box. Set the real size in the panel.`);
  } catch (e) { hint(e.message); }
}

function removeModel() {
  const o = get(app.sel); if (!o || !o.model) return;
  const id = o.model; delete o.model; delete o.modelName;
  refreshOne(app.sel); commit(); showProps(); forget(id);
  hint('Model removed. The block shape is back.');
}

// ui.js hook: the "3D model" rows in an item's panel.
export function modelRow(o) {
  const c = o.model && cache.get(o.model);
  const st = !o.model ? 'None, block shape' : !c || c.st === 'load' ? 'Loading…' : c.st === 'fail' ? 'Not available here, showing the block' : (o.modelName || 'Model');
  return `<div class="f-row m-row"><span>3D model</span><span class="m-name" title="${esc(st)}">${esc(st)}</span></div>`
    + `<div class="acts m-acts"><label class="btn btn--sm">Choose file<input type="file" data-model accept=".glb,.gltf,model/gltf-binary,model/gltf+json" hidden></label>`
    + `<button class="btn btn--sm btn--ghost" data-m="rm"${o.model ? '' : ' disabled'}>Remove model</button></div>`;
}

export function initModels() {
  $('#props').addEventListener('change', e => { if (e.target.matches('input[data-model]')) chooseFor(e.target); });
  $('#props').addEventListener('click', e => { if (e.target.closest('[data-m="rm"]')) removeModel(); });
  $('#pal .pal-grid').insertAdjacentHTML('beforeend', '<label class="btn btn--sm">Add model<input type="file" data-model-new accept=".glb,.gltf,model/gltf-binary,model/gltf+json" hidden></label>');
  $('#pal').addEventListener('change', e => { if (e.target.matches('input[data-model-new]')) addNew(e.target); });
}
