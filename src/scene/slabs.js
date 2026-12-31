// Floor slabs and ceilings for the detected rooms (model/rooms.js findRooms).
// Slab: a 20 cm thick plate under each room on an upper floor, so furniture stands on something.
// The ground floor gets no slab (the ground plane is already there).
// Ceiling: a thin plate at floor level + wallH. Shown only in the Walk view, so the 3D and Plan
// views keep their cut-away look. Floors follow the floor rules: active = normal, below = faded,
// above = hidden, except that in Walk view the ceilings of the active floor are shown.
import * as THREE from 'three';
import { app } from '../model/store.js';
import { findRooms } from '../model/rooms.js';
import { scene } from './scene.js';
import { floors, floorVis, onFloor, firstFloor } from '../model/floors.js';

export const SLAB_T = .2, CEIL_T = .04;
const slabG = new THREE.Group(), ceilG = new THREE.Group();
scene.add(slabG, ceilG);

const SLAB = new THREE.MeshStandardMaterial({ color: '#d8c9b0', roughness: .95 }); // same as the ground plane
const SLAB_FADED = new THREE.MeshStandardMaterial({ color: '#d8c9b0', roughness: .95, transparent: true, opacity: .22, depthWrite: false });
// The underside only gets the dim ground colour of the hemisphere light, so it glows a little to look white.
const CEIL = new THREE.MeshStandardMaterial({ color: '#f6f4f0', roughness: .95, emissive: '#6e6a63' });

function clear(g) {
  while (g.children.length) { const m = g.children[0]; m.geometry.dispose(); g.remove(m); }
}

// Extruded plate for a room polygon (x/z), top face at y = top, thickness t.
function plate(poly, top, t, mat) {
  const shape = new THREE.Shape(poly.map(p => new THREE.Vector2(p.x, -p.z)));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: t, bevelEnabled: false });
  const m = new THREE.Mesh(geo, mat);
  // shape lies in x/y; rotate so y becomes -z and the extrusion (+z) points up
  m.rotation.x = -Math.PI / 2; m.position.y = top - t;
  return m;
}

// Rebuild all slabs and ceilings. Called at the end of rebuild() and when walls change.
export function buildSlabs() {
  clear(slabG); clear(ceilG);
  if (!app.S) return;
  CEIL.emissiveIntensity = app.night ? .06 : 1; // no glow at night
  const H = +app.S.wallH || 2.5, ground = firstFloor().id, walk = app.view === 'walk';
  for (const f of floors()) {
    const vis = floorVis({ f: f.id });
    if (vis === 'hidden') continue;
    const rooms = findRooms(app.S.walls.filter(w => onFloor(w, f.id)));
    for (const r of rooms) {
      // the slab reaches to the wall centre lines, so it sits under the walls too (no gap)
      if (f.id !== ground) {
        const s = plate(r.poly, f.elev, SLAB_T, vis === 'active' ? SLAB : SLAB_FADED);
        s.receiveShadow = vis === 'active';
        slabG.add(s);
      }
      if (walk && vis === 'active') {
        ceilG.add(plate(r.poly, f.elev + H + CEIL_T, CEIL_T, CEIL)); // sits on the wall tops
      }
    }
  }
}
