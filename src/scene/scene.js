// Renderer, cameras, controls, lights and shared materials.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { app } from '../model/store.js';

// Keep the v1 (three.js r128) look: colours are used as-is, no sRGB conversion.
THREE.ColorManagement.enabled = false;
// Since r155 lights use physical units; v1 intensities were tuned for the old mode, so they are scaled by these factors.
export const LIGHT_SCALE = Math.PI, POINT_SCALE = Math.PI * 2.5;

export const cv = document.querySelector('#c'), mainEl = document.querySelector('main');
export const R = new THREE.WebGLRenderer({ canvas: cv, antialias: true });
R.outputColorSpace = THREE.LinearSRGBColorSpace;
R.setPixelRatio(Math.min(devicePixelRatio, 2));
R.shadowMap.enabled = true;
R.shadowMap.type = THREE.PCFShadowMap;

export const scene = new THREE.Scene();
export const pcam = new THREE.PerspectiveCamera(50, 1, .05, 200); pcam.position.set(6, 10, 11);
export const ocam = new THREE.OrthographicCamera(-8, 8, 8, -8, .1, 200); ocam.position.set(0, 50, .001);
export const wcam = new THREE.PerspectiveCamera(70, 1, .05, 200); // walk view (walk.js)
export const onFrame = []; // functions called every frame before rendering
export const frameGate = { ok: null }; // optional: return false to skip a frame (TV mode, feature/tv.js)

// Created by createControls(), AFTER the editing pointer listeners are attached,
// so our pointerdown runs first and can switch the controls off during an edit drag.
export let oc = null, pc = null;
export function createControls() {
  oc = new OrbitControls(pcam, cv);
  oc.enableDamping = true; oc.maxPolarAngle = Math.PI / 2 - .04; oc.minDistance = 1; oc.maxDistance = 60; oc.update();
  pc = new OrbitControls(ocam, cv);
  pc.enableRotate = false; pc.screenSpacePanning = true; pc.minZoom = .15; pc.maxZoom = 25;
  pc.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
  pc.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
  pc.update();
}
export const cam = () => app.view === '3d' ? pcam : app.view === 'walk' ? wcam : ocam;
export const ctl = () => app.view === '3d' ? oc : pc;

export const hemi = new THREE.HemisphereLight(0xffffff, 0x8a7f70, .85 * LIGHT_SCALE); scene.add(hemi);
export const sun = new THREE.DirectionalLight(0xfff2dc, .7 * LIGHT_SCALE);
sun.position.set(8, 14, 6); sun.castShadow = true; sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -14, right: 14, top: 14, bottom: -14 }); sun.shadow.bias = -.0005; scene.add(sun);

const floor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.MeshStandardMaterial({ color: '#d8c9b0', roughness: .95 }));
floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; scene.add(floor);
export const grid = new THREE.GridHelper(80, 80, 0x9a8f80, 0xbfb39f); grid.position.y = .003; scene.add(grid);

// world = the model, hg = selection handles, prev = drawing preview
export const world = new THREE.Group(), hg = new THREE.Group(), prev = new THREE.Group();
scene.add(world, hg, prev);

export const G = { b: new THREE.BoxGeometry(1, 1, 1), c: new THREE.CylinderGeometry(.5, .42, 1, 20), s: new THREE.SphereGeometry(.5, 18, 12) };
const MC = {};
export const M = (c, e) => { const k = c + '|' + (e || ''); return MC[k] || (MC[k] = new THREE.MeshStandardMaterial({ color: c, roughness: .75, emissive: e || '#000000', emissiveIntensity: e ? 1.3 : 0 })); };
const side = new THREE.MeshStandardMaterial({ color: '#f3f0ea', roughness: .9 });
export const WALL = [side, side, new THREE.MeshStandardMaterial({ color: '#2a2e35' }), side, side, side];
export const GLASS = new THREE.MeshStandardMaterial({ color: '#a9d6ee', transparent: true, opacity: .35, roughness: .1 });
export const INV = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
export const SEL_COLOR = 0x2f45ff; // the app's one loud colour (ultramarine, --loud in kit.css)
export const SEL = new THREE.MeshBasicMaterial({ color: SEL_COLOR });

export function setDayNight(night) {
  hemi.intensity = (night ? .05 : .6) * LIGHT_SCALE;
  sun.intensity = (night ? 0 : .6) * LIGHT_SCALE;
  scene.background = new THREE.Color(night ? '#0b0f14' : '#e4e9ed');
  for (const f of onLight) f(night); // real sun (sun3d.js) takes over the lights when it is on
}
export const onLight = []; // functions called after setDayNight()

export function startLoop() {
  const ro = new ResizeObserver(() => {
    const w = mainEl.clientWidth, h = mainEl.clientHeight; if (!w || !h) return;
    R.setSize(w, h, false); pcam.aspect = w / h; pcam.updateProjectionMatrix();
    wcam.aspect = w / h; wcam.updateProjectionMatrix();
    const a = w / h, hh = 7; Object.assign(ocam, { left: -hh * a, right: hh * a, top: hh, bottom: -hh }); ocam.updateProjectionMatrix();
  });
  ro.observe(mainEl);
  (function loop() { requestAnimationFrame(loop); if (frameGate.ok && !frameGate.ok()) return; for (const f of onFrame) f(); if (app.view === '3d') oc.update(); R.render(scene, cam()); })();
}
