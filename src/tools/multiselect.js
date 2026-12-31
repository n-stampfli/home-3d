// Multi-select: several walls, items and lights at once, moved, duplicated, turned or deleted together.
// app.sel stays the single selection; the group lives in app.multi (2+ refs, else empty) and app.sel is null then.
// Desktop: Shift/Ctrl+click adds or removes, Shift+drag on empty space in Plan draws a box.
// Touch: "Select more" in the panel, or a long-press on an object, makes the next taps add to the selection.
import * as THREE from 'three';
import { app, get, commit } from '../model/store.js';
import { snap, uid } from '../util.js';
import { prev, SEL_COLOR } from '../scene/scene.js';
import { rebuild, refreshOne, updateSel } from '../scene/build.js';
import { select, showProps, hint } from '../ui/ui.js';
import { icon } from '../ui/icons.js';
import { onFloor } from '../model/floors.js';

let addMode = false, longT = null, longAt = null, box = null;
const norm = r => ({ t: r.t === 'handle' ? 'wall' : r.t, id: r.id });
const has = r => app.multi.some(m => m.id === r.id);
const current = () => app.multi.length ? [...app.multi] : app.sel && get(app.sel) ? [norm(app.sel)] : [];
const word = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// Called by select() in ui.js: any single selection (or none) ends the group.
export function resetMulti(ref) { app.multi = []; if (!ref) addMode = false; }

function setGroup(list) {
  if (list.length < 2) { select(list[0] || null); if (addMode) hint(MORE_HINT); return; }
  app.sel = null; app.multi = list;
  document.querySelector('#pal').hidden = true;
  updateSel(); showProps();
  hint(addMode ? MORE_HINT : `${list.length} selected. Drag one of them to move them all.`);
}
const MORE_HINT = 'Tap more things to add them, tap one again to take it out.';

function toggle(ref) {
  const cur = current(), i = cur.findIndex(m => m.id === ref.id);
  if (i >= 0) cur.splice(i, 1); else cur.push(ref);
  setGroup(cur);
}

function snapshot() {
  const o = {};
  for (const r of app.multi) { const x = get(r); if (x) o[r.id] = { x: x.x, z: x.z, x1: x.x1, z1: x.z1, x2: x.x2, z2: x.z2 }; }
  return o;
}

// Long-press (touch): turn on "Select more" with the pressed object selected.
function cancelLong() { clearTimeout(longT); longT = null; }
function armLong(e) {
  cancelLong(); longAt = { x: e.clientX, y: e.clientY, pid: e.pointerId };
  longT = setTimeout(() => { longT = null; addMode = true; showProps(); hint(MORE_HINT); }, 550);
}
addEventListener('pointermove', e => { if (longT && e.pointerId === longAt.pid && Math.hypot(e.clientX - longAt.x, e.clientY - longAt.y) > 8) cancelLong(); });
addEventListener('pointerup', cancelLong); addEventListener('pointercancel', cancelLong);

// pointer.js onDown (Select tool). Returns false (not ours), true (handled) or a drag to start.
export function multiDown(e, ref) {
  cancelLong();
  const mod = e.shiftKey || e.ctrlKey || e.metaKey, at = { sx: e.clientX, sy: e.clientY };
  if (ref) {
    ref = norm(ref);
    if (e.pointerType !== 'mouse' && !mod) armLong(e);
    if (has(ref)) return { t: 'group', ...at, orig: snapshot(), tapToggle: mod || addMode ? ref : null };
    if (mod || addMode) { cancelLong(); toggle(ref); return true; }
    return false;
  }
  if (e.shiftKey && app.view === 'plan') return { t: 'rect', ...at };
  return false;
}

// pointer.js onMove. Returns true when the drag is ours.
export function multiMove(d, fp) {
  if (d.t === 'group') {
    const sx = snap(fp.x - d.fp0.x), sz = snap(fp.z - d.fp0.z);
    for (const r of app.multi) {
      const o = get(r), g = d.orig[r.id]; if (!o || !g) continue;
      if (r.t === 'wall') { o.x1 = g.x1 + sx; o.z1 = g.z1 + sz; o.x2 = g.x2 + sx; o.z2 = g.z2 + sz; }
      else { o.x = g.x + sx; o.z = g.z + sz; }
      refreshOne(r);
    }
    updateSel(); return true;
  }
  if (d.t === 'rect') {
    const a = d.fp0, y = .03, pts = [a.x, y, a.z, fp.x, y, a.z, fp.x, y, fp.z, a.x, y, fp.z];
    if (!box) box = new THREE.LineLoop(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: SEL_COLOR }));
    box.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    box.geometry.computeBoundingSphere();
    if (box.parent !== prev) prev.add(box);
    d.b = fp; return true;
  }
  return false;
}

// pointer.js onUp, after the drag has ended. Returns true when the drag was ours.
export function multiUp(d, e) {
  if (d.t !== 'group' && d.t !== 'rect') return false;
  const still = e.type === 'pointercancel' || Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 6;
  if (d.t === 'group') { if (still && d.tapToggle) toggle(d.tapToggle); else commit(); return true; }
  if (still || !d.b) return true;
  const x0 = Math.min(d.fp0.x, d.b.x), x1 = Math.max(d.fp0.x, d.b.x), z0 = Math.min(d.fp0.z, d.b.z), z1 = Math.max(d.fp0.z, d.b.z);
  const inside = (x, z) => x >= x0 && x <= x1 && z >= z0 && z <= z1, cur = current();
  for (const t of ['wall', 'item', 'light']) for (const o of app.S[t + 's'].filter(q => onFloor(q))) { // only the floor being edited
    const hit = t === 'wall' ? inside(o.x1, o.z1) && inside(o.x2, o.z2) : inside(o.x, o.z);
    if (hit && !cur.some(m => m.id === o.id)) cur.push({ t, id: o.id });
  }
  if (cur.length) setGroup(cur); else hint('Nothing inside the box. Walls need both ends inside.');
  return true;
}

// ---- properties panel ----
const moreBtn = () => `<button class="btn btn--sm btn--ghost more" data-a="more" aria-pressed="${addMode}">${icon('more')}Select more</button>`;

// ui.js showProps: puts the "Select more" capsule next to the close button of a single selection.
export function addMoreBtn(P) { const x = P.querySelector('.x'); if (x) x.insertAdjacentHTML('afterend', moreBtn()); }

// ui.js showProps: the group panel. Returns true when it drew it.
export function groupProps(P) {
  if (app.multi.length < 2) return false;
  const n = { wall: 0, item: 0, light: 0 };
  for (const r of app.multi) n[r.t]++;
  const what = [n.item && word(n.item, 'item'), n.light && word(n.light, 'light'), n.wall && word(n.wall, 'wall')].filter(Boolean).join(', ');
  P.innerHTML = `<button class="btn btn--icon btn--ghost x" data-a="close" aria-label="Close">${icon('x')}</button>` + moreBtn()
    + `<h2 class="panel-title">${app.multi.length} selected</h2><p class="small">${what}. Drag one of them to move them all.</p>`
    + `<div class="acts"><button class="btn btn--sm" data-a="g:dup">Duplicate</button>`
    + `<button class="btn btn--sm" data-a="g:rot"${n.item ? '' : ' disabled'}>Turn 90°</button>`
    + `<button class="btn btn--sm danger" data-a="g:del">Delete</button>`
    + `<button class="btn btn--sm" data-a="g:done">Done</button></div>`;
  P.hidden = false;
  return true;
}

// ui.js props click handler. Returns true when the button was ours.
export function groupAction(a) {
  if (a === 'more') {
    addMode = !addMode;
    if (!addMode && app.multi.length) hint(`${app.multi.length} selected.`); else hint(addMode ? MORE_HINT : '');
    showProps(); return true;
  }
  if (!a.startsWith('g:') || app.multi.length < 2) return false;
  if (a === 'g:done') select(null);
  else if (a === 'g:del') deleteGroup();
  else if (a === 'g:dup') duplicateGroup();
  else if (a === 'g:rot') turnGroup();
  return true;
}

export function deleteGroup() {
  if (app.multi.length < 2) return false;
  const n = app.multi.length;
  for (const r of app.multi) { const l = app.S[r.t + 's'], o = get(r); if (o) l.splice(l.indexOf(o), 1); }
  app.multi = []; app.sel = null; rebuild(); select(null); commit();
  hint(`Deleted ${n} things. Undo brings them back.`);
  return true;
}

function duplicateGroup() {
  const out = [];
  for (const r of app.multi) {
    const o = get(r); if (!o) continue;
    const c = JSON.parse(JSON.stringify(o)); c.id = uid();
    if (r.t === 'wall') { c.x1 += .3; c.z1 += .3; c.x2 += .3; c.z2 += .3; c.ops = (c.ops || []).map(q => ({ ...q, id: uid() })); }
    else { c.x += .3; c.z += .3; }
    app.S[r.t + 's'].push(c); out.push({ t: r.t, id: c.id });
  }
  rebuild(); setGroup(out); commit();
  hint(`Duplicated ${out.length} things. The copies are selected.`);
}

// Turns the items (not walls or lights) 90° around the centre of the items.
function turnGroup() {
  const its = app.multi.filter(r => r.t === 'item').map(get).filter(Boolean); if (!its.length) return;
  const xs = its.map(o => o.x), zs = its.map(o => o.z);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2, mm = v => Math.round(v * 1000) / 1000;
  for (const o of its) {
    const dx = o.x - cx, dz = o.z - cz;
    o.x = mm(cx + dz); o.z = mm(cz - dx); o.r = ((o.r || 0) + 90) % 360;
    refreshOne({ t: 'item', id: o.id });
  }
  updateSel(); commit();
}
