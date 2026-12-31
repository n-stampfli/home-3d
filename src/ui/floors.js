// Floor switcher (glass capsule over the view) and the Floors sheet (add, rename, level, delete).
import './floors.css';
import { app, commit } from '../model/store.js';
import { floors, curFloor, getFloor, countOn, addFloor, editFloor, deleteFloor, stepFloor } from '../model/floors.js';
import { floorHooks } from '../scene/floors3d.js';
import { rebuild } from '../scene/build.js';
import { hint, select } from './ui.js';
import { icon } from './icons.js';
import { $, esc } from '../util.js';

let sw, sheet, askDel = null; // askDel = id of the floor waiting for the delete confirmation
const m2 = v => (+v).toFixed(2) + ' m';
const things = n => n === 1 ? '1 object' : n + ' objects';

function go(id) {
  if (!getFloor(id) || id === curFloor().id) return;
  app.floor = id; askDel = null; select(null); rebuild();
  const f = curFloor(), below = floors().indexOf(f) > 0;
  hint(`${f.name}, level ${m2(f.elev)}.${below ? ' Floors below are shown faded.' : ''}`);
}

function renderSwitch() {
  const list = floors(), f = curFloor(), up = stepFloor(1), dn = stepFloor(-1);
  sw.innerHTML = `<button class="fl-name" data-a="open" aria-haspopup="dialog" aria-expanded="${!sheet.hidden}" aria-label="Floors, now ${esc(f.name)}">${icon('layers')}<span>${esc(f.name)}</span></button>`
    + `<span class="fl-sep" aria-hidden="true"></span>`
    + `<button class="fl-step" data-a="dn" aria-label="Floor below"${dn ? '' : ' disabled'}>${icon('down')}</button>`
    + `<button class="fl-step" data-a="up" aria-label="Floor above"${up ? '' : ' disabled'}>${icon('up')}</button>`;
  sw.dataset.n = list.length;
}

function renderSheet() {
  if (sheet.hidden) return;
  const list = floors(), f = curFloor(), n = countOn(f.id);
  let h = `<div class="pal-head"><h2 class="panel-title">Floors</h2><button class="btn btn--icon btn--ghost" data-a="close" aria-label="Close">${icon('x')}</button></div>`;
  h += `<ul class="fl-list">` + [...list].reverse().map(x => `<li><button class="fl-row" data-go="${esc(x.id)}" aria-pressed="${x.id === f.id}"><span class="fl-row__name">${esc(x.name)}</span><span class="fl-row__desc num">Level ${m2(x.elev)}, ${things(countOn(x.id))}</span></button></li>`).join('') + `</ul>`;
  h += `<button class="btn btn--sm fl-add" data-a="add">${icon('plus')}Add floor on top</button>`;
  h += `<div class="fl-edit"><h3 class="fl-sub">This floor</h3>`
    + `<label class="f-row"><span>Name</span><input class="input" type="text" data-k="name" value="${esc(f.name)}" maxlength="40"></label>`
    + `<label class="f-row"><span>Level</span><input class="input num" type="number" data-k="elev" value="${+f.elev}" step=".05" min="-20" max="60" inputmode="decimal"><output>m</output></label>`;
  if (askDel === f.id) {
    h += `<p class="small fl-ask" role="alert">Delete ${esc(f.name)} and the ${things(n)} on it? Undo brings it back.</p>`
      + `<div class="acts"><button class="btn btn--sm btn--ghost" data-a="nodel">Cancel</button><button class="btn btn--sm danger" data-a="yesdel">Delete floor</button></div>`;
  } else {
    h += `<div class="acts"><button class="btn btn--sm danger" data-a="del"${list.length < 2 ? ' disabled' : ''}>Delete floor</button></div>`
      + (list.length < 2 ? `<p class="small">The only floor cannot be deleted.</p>` : '');
  }
  sheet.innerHTML = h + `</div>`;
}

function render() { renderSwitch(); renderSheet(); }

function openSheet(open) {
  sheet.hidden = !open; askDel = null;
  if (open) { select(null); $('#pal').hidden = true; }
  render();
}

function doDelete(id) {
  const f = getFloor(id); if (!f) return;
  if (deleteFloor(id)) { askDel = null; select(null); rebuild(); commit(); hint(`${f.name} deleted. Undo brings it back.`); }
}

export function initFloors() {
  const main = document.querySelector('main');
  sw = document.createElement('div'); sw.id = 'floorsw'; sw.setAttribute('role', 'group'); sw.setAttribute('aria-label', 'Floor');
  sheet = document.createElement('section'); sheet.id = 'floors'; sheet.className = 'sheet'; sheet.hidden = true; sheet.setAttribute('aria-label', 'Floors');
  main.append(sw, sheet);

  sw.addEventListener('click', e => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'open') openSheet(sheet.hidden);
    else if (a === 'up' || a === 'dn') { const f = stepFloor(a === 'up' ? 1 : -1); if (f) go(f.id); }
  });
  sheet.addEventListener('click', e => {
    const g = e.target.closest('[data-go]'); if (g) { go(g.dataset.go); return; }
    const a = e.target.closest('[data-a]')?.dataset.a, f = curFloor();
    if (a === 'close') openSheet(false);
    else if (a === 'add') { const n = addFloor(); select(null); rebuild(); commit(); hint(`${n.name} added at level ${m2(n.elev)}. Draw its walls with the Wall tool.`); }
    else if (a === 'del') { if (countOn(f.id)) { askDel = f.id; renderSheet(); } else doDelete(f.id); }
    else if (a === 'nodel') { askDel = null; renderSheet(); }
    else if (a === 'yesdel') doDelete(f.id);
  });
  sheet.addEventListener('change', e => {
    const k = e.target.dataset.k; if (!k) return;
    editFloor(curFloor().id, { [k]: e.target.value });
    rebuild(); commit();
  });

  // Only one sheet at a time: the properties panel or furniture palette closes this one.
  const mo = new MutationObserver(() => { if (!sheet.hidden && (!$('#props').hidden || !$('#pal').hidden)) openSheet(false); });
  for (const s of ['#props', '#pal']) mo.observe($(s), { attributes: true, attributeFilter: ['hidden'] });

  addEventListener('keydown', e => {
    if (e.target.closest('input,textarea')) return;
    if (e.key === 'Escape' && !sheet.hidden) openSheet(false);
    else if (e.key === 'PageUp' || e.key === 'PageDown') { const f = stepFloor(e.key === 'PageUp' ? 1 : -1); if (f) { e.preventDefault(); go(f.id); } }
  });

  floorHooks.changed = () => { if (askDel && askDel !== curFloor().id) askDel = null; render(); };
  render();
}
