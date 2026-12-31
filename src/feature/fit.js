// "Does it fit?": try a piece of furniture from a shop before buying it. "Check a size" in the
// Furniture sheet asks for a name and the size in cm, then places a TRIAL item (a normal item with
// `trial: true` and `name`): see-through, dashed outline, a label with its name, size and a live
// verdict ("Fits", "Overlaps the sofa", "Too tall for the room"). Keep turns it into normal furniture.
import * as THREE from 'three';
import { app, get, commit } from '../model/store.js';
import { K } from '../model/catalog.js';
import { $, uid, snap, esc } from '../util.js';
import { ctl, cv, mainEl, scene, SEL_COLOR } from '../scene/scene.js';
import { rebuild, refreshOne, objs } from '../scene/build.js';
import { hint, select, showProps } from '../ui/ui.js';
import { icon } from '../ui/icons.js';
import { stampFloor, onFloor, floorElev } from '../model/floors.js';
import { WARN_COLOR } from '../tools/snap.js';
import { verdict, verdictLine, sizeText, itemName, cm } from '../model/fit.js';

const KINDS = ['box', ...Object.keys(K).filter(k => k !== 'box' && k !== 'rug')];

// ---- look in the scene (called from build.js buildItem) ----
const SEE = new Map(), EDGES = new Map();
const LINE_OK = new THREE.LineDashedMaterial({ color: SEL_COLOR, dashSize: .07, gapSize: .05 });
const LINE_BAD = new THREE.LineDashedMaterial({ color: WARN_COLOR, dashSize: .07, gapSize: .05 });
function seeThrough(m) {
  let t = SEE.get(m);
  if (!t) { t = m.clone(); t.transparent = true; t.opacity = .42; t.depthWrite = false; SEE.set(m, t); }
  return t;
}
function edges(w, h, d) {
  const k = `${w}|${h}|${d}`;
  if (!EDGES.has(k)) { if (EDGES.size > 40) EDGES.clear(); EDGES.set(k, new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, d))); }
  return EDGES.get(k);
}
export function trialLook(g, it) {
  g.traverse(o => { if (o.isMesh) { o.material = Array.isArray(o.material) ? o.material.map(seeThrough) : seeThrough(o.material); o.castShadow = false; } });
  const line = new THREE.LineSegments(edges(it.w, it.h, it.d), LINE_OK);
  line.computeLineDistances(); line.position.y = it.h / 2;
  line.raycast = () => { };          // lines would be picked from far away; the meshes are the hit area
  line.userData.fitLine = 1; g.add(line);
}

// ---- labels over the trial items (HTML, positioned every frame like the measure labels) ----
const layer = document.createElement('div'); layer.className = 'fitlabels';
mainEl.insertBefore(layer, cv.nextSibling);
const labels = new Map(); // item id -> {el, key, tf}
const tmp = new THREE.Vector3();

function frame(c) {
  const W = cv.clientWidth, H = cv.clientHeight, seen = new Set();
  const list = app.view === 'walk' || !app.S ? [] : app.S.items.filter(it => it.trial && onFloor(it));
  for (const it of list) {
    seen.add(it.id);
    let L = labels.get(it.id);
    if (!L) { L = { el: document.createElement('div'), key: '', tf: '' }; L.el.className = 'fitlabel'; layer.appendChild(L.el); labels.set(it.id, L); }
    const v = verdict(it, app.S), key = [itemName(it), sizeText(it), v.ok, v.main].join('|');
    if (key !== L.key) {
      L.key = key;
      L.el.innerHTML = `<span class="n">${esc(itemName(it))}</span><span class="s num">${sizeText(it)}</span><span class="v ${v.ok ? 'ok' : 'bad'}">${esc(v.ok ? 'Fits' : v.main)}</span>`;
    }
    const sel = !!(app.sel && app.sel.id === it.id);
    L.el.classList.toggle('on', sel);
    // outline colour follows the verdict
    const g = objs[it.id]; if (g) g.traverse(o => { if (o.userData.fitLine) o.material = v.ok ? LINE_OK : LINE_BAD; });
    if (sel) { const pv = document.querySelector('#props .fit-v'); if (pv && pv.dataset.key !== key + v.gaps + v.note) fillVerdict(pv, v, key); }
    // above the piece, so it never covers it: over its top in 3D, past its far edge in Plan (screen up = -z)
    const p3 = c.isPerspectiveCamera;
    tmp.set(it.x, floorElev(it) + (p3 ? it.h + .1 : it.h), it.z - (p3 ? 0 : Math.hypot(it.w, it.d) / 2)); tmp.project(c);
    const vis = tmp.z > -1 && tmp.z < 1 && Math.abs(tmp.x) < 1.2 && Math.abs(tmp.y) < 1.2;
    const tf = vis ? `translate(${Math.round((tmp.x + 1) / 2 * W)}px,${Math.round((1 - tmp.y) / 2 * H)}px) translate(-50%,calc(-100% - 6px))` : 'none';
    if (tf !== L.tf) { L.tf = tf; L.el.hidden = !vis; if (vis) L.el.style.transform = tf; }
  }
  for (const [id, L] of labels) if (!seen.has(id)) { L.el.remove(); labels.delete(id); }
}
const before = scene.onBeforeRender;
scene.onBeforeRender = function (r, s, c, t) { before.call(this, r, s, c, t); frame(c); };

// ---- properties panel of a trial item (ui.js showProps) ----
function fillVerdict(el, v, key) {
  el.dataset.key = key + v.gaps + v.note;
  el.innerHTML = `<p class="fit-main ${v.ok ? 'ok' : 'bad'}">${esc(v.main)}</p>`
    + (v.gaps || v.note ? `<p class="small">${esc([v.gaps, v.note].filter(Boolean).join('. '))}</p>` : '');
}
const num = (l, k, v) => `<label class="f-row"><span>${l}</span><input class="input num" type="number" inputmode="decimal" min="1" max="1000" step="1" data-fk="${k}" value="${cm(v)}"><output>cm</output></label>`;
export function fitPanel(o) {
  return `<h2 class="panel-title">${esc(itemName(o))}</h2>`
    + `<div class="fit-v" role="status"></div>`
    + `<label class="f-row"><span>Name</span><input class="input" type="text" data-fk="name" value="${esc(o.name || '')}" maxlength="40" enterkeyhint="done"></label>`
    + num('Width', 'w', o.w) + num('Depth', 'd', o.d) + num('Height', 'h', o.h)
    + `<div class="acts"><button class="btn btn--sm" data-a="rot">Turn 90°</button><button class="btn btn--sm btn--primary" data-a="fit-keep">Keep</button><button class="btn btn--sm danger" data-a="del">Remove</button></div>`
    + `<p class="small fit-tip">Trial piece. Drag it into place; it snaps to walls. Keep makes it normal furniture.</p>`;
}

// Panel buttons that ui.js does not know (returns true when handled).
export function fitAction(a, o) {
  if (a !== 'fit-keep' || !o || !o.trial) return false;
  delete o.trial;
  refreshOne(app.sel); commit(); showProps();
  hint(`${itemName(o)} kept as furniture.`);
  return true;
}

// ---- "Check a size" form ----
function dialog() {
  const d = document.createElement('div');
  d.className = 'scrim dlg'; d.id = 'dFit'; d.hidden = true;
  const f = (id, l, ph) => `<div class="field"><label for="${id}">${l}</label><input class="input num" type="number" id="${id}" min="1" max="1000" step="1" inputmode="decimal" placeholder="${ph}"></div>`;
  d.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dFitT">
    <h3 id="dFitT">Check a size</h3>
    <p class="small">Enter the size the shop shows. It is placed as a see-through trial piece that says if it fits.</p>
    <div class="field"><label for="fitName">Name</label><input class="input" type="text" id="fitName" maxlength="40" placeholder="IKEA Kallax" autocomplete="off"></div>
    <div class="fit-dims">${f('fitW', 'Width in cm', '77')}${f('fitD', 'Depth in cm', '39')}${f('fitH', 'Height in cm', '147')}</div>
    <div class="field"><label for="fitKind">Draw as</label><select class="input" id="fitKind">${KINDS.map(k => `<option value="${k}">${esc(K[k].n)}</option>`).join('')}</select></div>
    <p class="small danger" id="fitMsg" role="status"></p>
    <div class="dialog__row"><button class="btn btn--ghost" data-close>Cancel</button><button class="btn btn--primary" id="fitOk">Place</button></div>
  </div>`;
  document.body.appendChild(d);
  d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.hidden = true; });
  d.addEventListener('keydown', e => {
    e.stopPropagation(); // the app's shortcuts (Delete, R, Ctrl+Z) must not act on the plan while typing here
    if (e.key === 'Escape') d.hidden = true;
    else if (e.key === 'Enter' && e.target.tagName === 'INPUT') place();
  });
  $('#fitOk').onclick = place;
  return d;
}

function openForm() {
  const d = $('#dFit');
  $('#fitMsg').textContent = '';
  d.hidden = false;
  $('#fitName').focus();
}

function place() {
  const val = id => +String($(id).value).replace(',', '.');
  const w = val('#fitW'), dd = val('#fitD'), h = val('#fitH'), k = $('#fitKind').value in K ? $('#fitKind').value : 'box';
  if (![w, dd, h].every(v => v >= 1 && v <= 1000)) { $('#fitMsg').textContent = 'Enter width, depth and height in cm (1 to 1000).'; return; }
  const name = $('#fitName').value.trim() || K[k].n, c = ctl().target;
  const it = stampFloor({ id: uid(), k, x: snap(c.x), z: snap(c.z), r: 0, w: w / 100, d: dd / 100, h: h / 100, c: K[k].c, trial: true, name });
  app.S.items.push(it); rebuild(); select({ t: 'item', id: it.id }); commit();
  $('#dFit').hidden = true;
  hint(`${name} placed in the middle of the view. Drag it into place: ${verdictLine(it, app.S)}`);
  for (const id of ['#fitName', '#fitW', '#fitD', '#fitH']) $(id).value = '';
}

export function initFit() {
  dialog();
  // entry in the Furniture sheet (its own row above the kinds)
  const pal = $('#pal'), row = document.createElement('div');
  row.className = 'fit-row';
  row.innerHTML = `<button class="btn btn--sm" data-fit>${icon('ruler')}Check a size</button><span class="small">Does a piece from a shop fit? Try it before buying.</span>`;
  pal.insertBefore(row, pal.querySelector('.pal-grid')); // at the top, so phones see it without scrolling
  row.querySelector('[data-fit]').addEventListener('click', () => { pal.hidden = true; openForm(); });

  // size and name fields in the trial panel
  const P = $('#props');
  P.addEventListener('input', e => {
    const k = e.target.dataset.fk; if (!k) return;
    const o = get(app.sel); if (!o || !o.trial) return;
    if (k === 'name') { o.name = e.target.value; const h2 = P.querySelector('.panel-title'); if (h2) h2.textContent = itemName(o); return; }
    const v = +String(e.target.value).replace(',', '.') / 100;
    if (!(v >= .01 && v <= 10)) return;
    o[k] = v; refreshOne(app.sel); hint(verdictLine(o, app.S));
  });
  P.addEventListener('change', e => {
    const k = e.target.dataset.fk; if (!k) return;
    const o = get(app.sel); if (!o || !o.trial) return;
    if (k === 'name') o.name = e.target.value.trim();
    else e.target.value = cm(o[k]);
    commit();
  });
  P.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.dataset.fk) e.target.blur(); });
}
