// How floors look in the scene: the active floor is normal, floors below are faded and not pickable
// (they live in `ghost`, not in `world`), floors above are not drawn. The camera follows the active floor.
import { scene, grid, oc, pc, pcam } from './scene.js';
import * as THREE from 'three';
import { curElev, floorVis, floorElev } from '../model/floors.js';

export const ghost = new THREE.Group(); scene.add(ghost);
export const floorHooks = { changed: () => { } }; // set by ui/floors.js (updates the switcher)

const FADED = new Map(); // material -> faded copy
function fadedMat(m) {
  let f = FADED.get(m);
  if (!f) { f = m.clone(); f.transparent = true; f.opacity = Math.min(m.opacity, .22); f.depthWrite = false; FADED.set(m, f); }
  return f;
}
// Turns a built object into a faded copy: see-through materials, no light, no shadows, no pick ref.
function fade(g) {
  g.userData.ref = null;
  const drop = [];
  g.traverse(o => {
    if (o.isLight) drop.push(o);
    if (o.isMesh) { o.material = Array.isArray(o.material) ? o.material.map(fadedMat) : fadedMat(o.material); o.castShadow = false; }
  });
  for (const o of drop) o.parent.remove(o);
  return g;
}

export function clearGhost() { while (ghost.children.length) ghost.remove(ghost.children[0]); }

// Objects on an upper floor cast no shadows: there is no slab under them, so their shadows would
// land on the ground and on the floors below. Called for every object built on the active floor.
export function floorLook(o, g) {
  if (floorElev(o) > .01) g.traverse(m => { if (m.isMesh) m.castShadow = false; });
  return g;
}

// Used by rebuild(): returns true if the object goes into `world` (active floor). Faded objects are
// added to `ghost` here; hidden ones are skipped.
export function placeByFloor(o, g) {
  const v = floorVis(o);
  if (v === 'below') ghost.add(fade(g));
  else if (v === 'active') floorLook(o, g);
  return v === 'active';
}

let lastElev = 0;
// Called at the end of rebuild(): grid at the active level, camera follows a change of level.
export function afterRebuild() {
  const e = curElev();
  grid.position.y = e + .003;
  const d = e - lastElev;
  if (d && oc) { oc.target.y += d; pcam.position.y += d; oc.update(); }
  if (d && pc) { pc.target.y += d; pc.object.position.y += d; pc.update(); }
  lastElev = e;
  floorHooks.changed();
}
