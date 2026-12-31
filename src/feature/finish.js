// Finishes for parts of loaded 3D models (feature/models.js prepare()).
// Small white parts of 3D models (handles, knobs) glare in the dark night view. They become a dark
// brushed metal; other unlit parts become lit; bulbs and big emissive parts stay as authored.
import * as THREE from 'three';

export const DARK_METAL = new THREE.MeshStandardMaterial({ name: 'home3d-dark-metal', color: '#3b3e43', metalness: .55, roughness: .45 });
const SMALL_M = .12, SMALL_REL = .15;
const isBulb = o => /^bulb/i.test(o.name || '');
const glows = m => !!(m.emissive && m.emissiveIntensity > 0 && (m.emissive.r + m.emissive.g + m.emissive.b) > .03) || !!m.emissiveMap;
const lightMetal = m => (m.metalness || 0) > .3 && m.color && (m.color.r + m.color.g + m.color.b) / 3 > .55;

function lit(m) {
  const s = new THREE.MeshStandardMaterial({ name: m.name, color: m.color ? m.color.clone() : 0xffffff, map: m.map || null, roughness: .8, metalness: 0 });
  for (const k of ['transparent', 'opacity', 'side', 'alphaTest', 'vertexColors']) if (k in m) s[k] = m[k];
  return s;
}

// root: a loaded model with updated world matrices. Returns how many parts were changed (for tests).
export function fixFinish(root) {
  root.updateMatrixWorld(true);
  const all = new THREE.Box3().setFromObject(root), big = all.isEmpty() ? 0 : Math.max(...all.getSize(new THREE.Vector3()).toArray());
  const b = new THREE.Box3(), v = new THREE.Vector3(), made = new Map();
  let n = 0;
  root.traverse(o => {
    if (!o.isMesh || isBulb(o)) return;
    const size = Math.max(...b.setFromObject(o).getSize(v).toArray());
    const small = size <= SMALL_M && size <= big * SMALL_REL;
    const fix = m => {
      if (!m || m === DARK_METAL) return m;
      const unlit = m.isMeshBasicMaterial;
      if (small && (unlit || glows(m) || lightMetal(m))) { n++; return DARK_METAL; }
      if (unlit) { n++; if (!made.has(m)) made.set(m, lit(m)); return made.get(m); }
      return m;
    };
    o.material = Array.isArray(o.material) ? o.material.map(fix) : fix(o.material);
  });
  return n;
}
