// Saved layout presets ("Normal", "Party"): named furniture arrangements.
// A preset stores per item id only x, z and r. Walls, lights and the room are not part of it.
// project.layouts = [{ id, name, items: { <itemId>: { x, z, r } } }]  (optional field)
import { app, commit } from '../model/store.js';
import { $, uid, esc } from '../util.js';
import { rebuild, updateSel, objs } from '../scene/build.js';
import { icon } from './icons.js';
import { hint, closeDlgs, showProps } from './ui.js';

const EPS = 1e-4, DUR = 400;
const sameTurn = (a, b) => { const d = (((+a || 0) - (+b || 0)) % 360 + 360) % 360; return d < EPS || d > 360 - EPS; };
const list = () => app.S.layouts || [];
let editing = null; // { id, mode: 'rename' | 'delete' }

const snapshot = () => Object.fromEntries(app.S.items.map(i => [i.id, { x: i.x, z: i.z, r: i.r || 0 }]));

// True when every saved item that still exists stands exactly where the preset says.
function matches(l) {
  let n = 0;
  for (const it of app.S.items) {
    const p = l.items[it.id]; if (!p) continue;
    if (Math.abs(p.x - it.x) > EPS || Math.abs(p.z - it.z) > EPS || !sameTurn(p.r, it.r)) return false;
    n++;
  }
  return n > 0;
}

function nextName() {
  const names = new Set(list().map(l => l.name));
  let n = list().length + 1; while (names.has('Layout ' + n)) n++;
  return 'Layout ' + n;
}

const done = () => { commit(); $('#json').value = JSON.stringify(app.S); };
const msg = t => { $('#lMsg').textContent = t; };

function render() {
  const L = list();
  $('#lList').innerHTML = L.length ? L.map(l => {
    const e = editing && editing.id === l.id ? editing.mode : '';
    if (e === 'rename') return `<div class="lay-row" data-id="${esc(l.id)}">
      <input class="input lay-name-in" type="text" value="${esc(l.name)}" aria-label="New name" maxlength="40">
      <button class="btn btn--sm btn--primary" data-la="renameOk">Save</button>
      <button class="btn btn--sm btn--ghost" data-la="cancel">Cancel</button></div>`;
    if (e === 'delete') return `<div class="lay-row" data-id="${esc(l.id)}">
      <span class="lay-name">Delete “${esc(l.name)}”?</span>
      <button class="btn btn--sm danger" data-la="delOk">Delete</button>
      <button class="btn btn--sm btn--ghost" data-la="cancel">Cancel</button></div>`;
    const cur = matches(l);
    return `<div class="lay-row" data-id="${esc(l.id)}">
      <span class="lay-name">${esc(l.name)}</span>${cur ? '<span class="tag tag--current"><i></i>Current</span>' : ''}
      <button class="btn btn--sm" data-la="apply"${cur ? ' disabled' : ''}>Apply</button>
      <button class="btn btn--sm btn--icon btn--ghost" data-la="rename" aria-label="Rename ${esc(l.name)}">${icon('pencil')}</button>
      <button class="btn btn--sm btn--icon btn--ghost" data-la="del" aria-label="Delete ${esc(l.name)}">${icon('trash')}</button></div>`;
  }).join('') : `<p class="small">No saved layouts yet. Save the current arrangement below, move the furniture, then save it again under another name to switch between them.</p>`;
  const inp = $('#lList .lay-name-in'); if (inp) { inp.focus(); inp.select(); }
}

function open() { editing = null; $('#lName').value = nextName(); msg(''); render(); }

function saveCurrent() {
  const name = $('#lName').value.trim() || nextName();
  if (!app.S.items.length) { msg('There is no furniture to save yet.'); return; }
  if (!app.S.layouts) app.S.layouts = [];
  const old = app.S.layouts.find(l => l.name.toLowerCase() === name.toLowerCase());
  if (old) old.items = snapshot(); else app.S.layouts.push({ id: uid(), name, items: snapshot() });
  done(); editing = null; $('#lName').value = nextName(); render();
  msg(old ? `Replaced “${old.name}” with the current arrangement.` : `Saved “${name}”.`);
}

// Move every item to its place in the preset. One undo step; the move is animated.
function apply(l) {
  const moves = [];
  for (const it of app.S.items) {
    const p = l.items[it.id]; if (!p) continue;
    if (it.x === +p.x && it.z === +p.z && sameTurn(it.r, p.r)) continue;
    moves.push({ id: it.id, x0: it.x, z0: it.z, a0: (it.r || 0) * Math.PI / 180 });
    it.x = +p.x; it.z = +p.z; if (!sameTurn(it.r, p.r)) it.r = +p.r || 0;
  }
  closeDlgs();
  if (!moves.length) { hint(`“${l.name}” is already the current layout.`); return; }
  // Data first (so a save or another change mid-animation sees the final state), then animate the 3D objects.
  rebuild(); commit(); showProps();
  hint(`Layout “${l.name}” applied. Undo puts the furniture back.`);
  for (const m of moves) {
    const it = app.S.items.find(i => i.id === m.id); m.x1 = it.x; m.z1 = it.z;
    let a1 = it.r * Math.PI / 180, d = a1 - m.a0; d = Math.atan2(Math.sin(d), Math.cos(d)); m.da = d;
  }
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const t0 = performance.now(), ease = t => 1 - Math.pow(1 - t, 3.2); // close to the design system's --ease-out
  const step = now => {
    const t = Math.min(1, (now - t0) / DUR), k = ease(t);
    for (const m of moves) {
      const g = objs[m.id]; if (!g) continue; // rebuilt meanwhile: it already stands at the end
      g.position.x = t < 1 ? m.x0 + (m.x1 - m.x0) * k : m.x1; g.position.z = t < 1 ? m.z0 + (m.z1 - m.z0) * k : m.z1;
      g.rotation.y = t < 1 ? m.a0 + m.da * k : m.a0 + m.da;
    }
    if (t < 1) requestAnimationFrame(step); else updateSel();
  };
  for (const m of moves) { const g = objs[m.id]; if (g) { g.position.x = m.x0; g.position.z = m.z0; g.rotation.y = m.a0; } }
  requestAnimationFrame(step);
}

export function initLayouts() {
  // Its own section in the File dialog (the top bar has no room for another button at 375 px).
  const proj = $('#json').closest('.dsec');
  proj.insertAdjacentHTML('beforebegin', `
    <section class="dsec" id="laySec">
      <h2 class="panel-title">Layouts</h2>
      <p class="small">A layout remembers where each piece of furniture stands and how it is turned, for example Normal and Party. Walls and lights stay as they are.</p>
      <div id="lList" class="lay-list"></div>
      <div class="lay-save">
        <input class="input" type="text" id="lName" maxlength="40" aria-label="Layout name">
        <button class="btn btn--sm" id="lSave">Save current layout</button>
      </div>
      <p class="small" id="lMsg" role="status"></p>
    </section>`);
  const d = $('#laySec');
  d.addEventListener('click', e => {
    const b = e.target.closest('[data-la]'); if (!b) return;
    const id = b.closest('.lay-row').dataset.id, l = list().find(q => q.id === id); if (!l) return;
    const a = b.dataset.la; msg('');
    if (a === 'apply') { apply(l); return; }
    if (a === 'rename' || a === 'del') editing = { id, mode: a === 'del' ? 'delete' : 'rename' };
    else if (a === 'cancel') editing = null;
    else if (a === 'renameOk') {
      const v = $('#lList .lay-name-in').value.trim();
      if (v && v !== l.name) { l.name = v; done(); }
      editing = null;
    } else if (a === 'delOk') {
      app.S.layouts = list().filter(q => q.id !== id); done(); editing = null; msg(`Deleted “${l.name}”.`);
    }
    render();
  });
  d.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    if (e.target.id === 'lName') { e.preventDefault(); saveCurrent(); }
    else if (e.target.classList.contains('lay-name-in')) { e.preventDefault(); d.querySelector('[data-la="renameOk"]').click(); }
  });
  $('#lSave').onclick = saveCurrent;
  $('#file').addEventListener('click', open); // ui.js fills the rest of the dialog
}
