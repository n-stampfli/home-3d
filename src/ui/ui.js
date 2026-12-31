// Panels, buttons, dialogs and keyboard.
import { app, get, commit, save, sample, migrate, BGKEY } from '../model/store.js';
import { K, HINT } from '../model/catalog.js';
import { $, uid, snap, esc, len } from '../util.js';
import { ctl, oc, pc, grid, setDayNight } from '../scene/scene.js';
import { rebuild, refreshOne, updateSel, setBgImage, placeBg } from '../scene/build.js';
import { icon } from './icons.js';
import { sync, newBg, removeBg } from '../model/sync.js';
import { modelRow } from '../feature/models.js';
import { initLayouts } from './layouts.js';
import { setWalk } from '../scene/walk.js';
import { warnText } from '../tools/snap.js';
import { roomPanel } from '../scene/rooms.js';
import { stampFloor } from '../model/floors.js';
import { measurePanel } from '../tools/measure.js';
import { resetMulti, groupProps, groupAction, addMoreBtn, deleteGroup } from '../tools/multiselect.js';
import { redo, offerRedo } from './redo.js';
import { blindRow } from '../feature/blinds.js';
import { lightRow } from '../feature/smarthome.js';
import { fitPanel, fitAction } from '../feature/fit.js';

export const hint = t => { $('#hint').textContent = t; };

export function select(ref) {
  resetMulti(ref); app.sel = ref; updateSel(); showProps();
  if (ref) $('#pal').hidden = true;
}

export function undo() {
  if (!app.hist.length) { hint('Nothing to undo.'); return; }
  app.redo.push(app.last);
  app.last = app.hist.pop(); app.S = JSON.parse(app.last); app.sel = null; app.multi = [];
  rebuild(); save(); showProps(); offerRedo('Undone.');
}

// ---- properties panel ----
const fmt = (v, u) => u === '°' ? Math.round(v) + '°' : u === 'm' ? (+v).toFixed(2) + ' m' : (+v).toFixed(1);
const rg = (l, k, mn, mx, st, v, u = '') => `<label class="f-row"><span>${l}</span><input type="range" data-k="${esc(k)}" data-u="${u}" min="${mn}" max="${mx}" step="${st}" value="${+v}"><output class="num">${fmt(v, u)}</output></label>`;
const col = (l, k, v) => `<label class="f-row"><span>${l}</span><input type="color" data-k="${k}" value="${esc(v)}"></label>`;
const acts = a => `<div class="acts">${a.map(([k, t]) => `<button class="btn btn--sm${k === 'del' ? ' danger' : ''}" data-a="${k}">${t}</button>`).join('')}</div>`;

export function showProps() {
  const P = $('#props'), o = get(app.sel);
  if (groupProps(P)) return; // multi-select
  if (!o) { P.hidden = true; return; }
  const sel = app.sel, S = app.S;
  let h = '';
  if (sel.t === 'room') h = roomPanel(o);
  else if (sel.t === 'measure') h = measurePanel(o);
  else if (sel.t === 'item' && o.trial) h = fitPanel(o); // "Does it fit?" trial piece
  else if (sel.t === 'item') {
    const k = K[o.k] || { n: 'Object' };
    h = `<h2 class="panel-title">${esc(o.name || k.n)}</h2>` + rg('Width', 'w', .1, 5, .05, o.w, 'm') + rg('Depth', 'd', .1, 5, .05, o.d, 'm') + rg('Height', 'h', .01, 3, .01, o.h, 'm') + rg('Rotation', 'r', 0, 355, 5, o.r || 0, '°') + col('Colour', 'c', o.c) + modelRow(o) + acts([['rot', 'Turn 90°'], ['dup', 'Duplicate'], ['del', 'Delete']]);
  } else if (sel.t === 'light') {
    h = `<h2 class="panel-title">Ceiling light</h2>` + rg(o.ent ? 'Glow in 3D' : 'Brightness', 'i', 0, 3, .1, o.i) + rg('Height', 'y', .2, S.wallH, .05, o.y, 'm') + col('Colour', 'c', o.c)
      + lightRow(o) // real light picker, switch and dimmer (feature/smarthome.js)
      + acts([...(o.ent ? [] : [['toggle', o.on ? 'Switch off' : 'Switch on']]), ['dup', 'Duplicate'], ['del', 'Delete']]);
  } else {
    const L = len(o);
    h = `<h2 class="panel-title">Wall</h2>` + rg('Length', 'len', .2, 20, .05, L, 'm') + rg('Thickness', 't', .05, .5, .01, o.t, 'm') + rg('Room height', 'H', 2, 4, .05, S.wallH, 'm');
    for (const op of o.ops || []) {
      h += `<div class="op"><span>${op.type === 'door' ? 'Door' : 'Window'}</span><button class="btn btn--sm btn--ghost" data-a="rmop:${esc(op.id)}">Remove</button></div>`
        + rg('Width', `op:${op.id}:w`, .4, 4, .05, op.w, 'm') + rg('Position', `op:${op.id}:pos`, 0, Math.max(L, .1), .05, op.pos, 'm')
        + (op.type === 'window' ? rg('Sill height', `op:${op.id}:b`, 0, 1.8, .05, op.b, 'm') : '')
        + blindRow(op); // Storen (feature/blinds.js)
    }
    if (!(o.ops || []).length) h += `<p class="small">Use the Door or Window tool and tap this wall to add openings. Drag the green dots to move its ends.</p>`;
    h += acts([['dup', 'Duplicate'], ['del', 'Delete']]);
  }
  P.innerHTML = `<button class="btn btn--icon btn--ghost x" data-a="close" aria-label="Close">${icon('x')}</button>` + h;
  addMoreBtn(P);
  P.hidden = false;
}

function setProp(k, v) {
  const o = get(app.sel); if (!o) return;
  if (k === 'H') { app.S.wallH = v; rebuild(); return; }
  if (k === 'len') { const dx = o.x2 - o.x1, dz = o.z2 - o.z1, L = Math.hypot(dx, dz) || 1; o.x2 = o.x1 + dx / L * v; o.z2 = o.z1 + dz / L * v; }
  else if (k.startsWith('op:')) { const [, id, f] = k.split(':'), op = (o.ops || []).find(q => q.id === id); if (op) op[f] = v; }
  else o[k] = v;
  refreshOne(app.sel);
  if (app.sel.t === 'item') { const w = warnText(o, app.S); if (w) hint(w); else if (/^(Overlaps|Crosses)/.test($('#hint').textContent)) hint(''); }
}

// ---- tools and views ----
export function setTool(t) {
  if (t === 'furn') { $('#pal').hidden = !$('#pal').hidden; select(null); t = 'select'; }
  else $('#pal').hidden = true;
  app.tool = t;
  document.querySelectorAll('.tool').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.t === t)));
  hint(t === 'select' ? HINT.select + (app.view === 'plan' ? ' Drag empty space to pan, pinch to zoom.' : ' Drag empty space to orbit.') : HINT[t]);
}

export function setView(v) {
  app.view = v; oc.enabled = v === '3d'; pc.enabled = v === 'plan'; grid.visible = v === 'plan';
  $('#vPlan').setAttribute('aria-pressed', String(v === 'plan'));
  $('#v3d').setAttribute('aria-pressed', String(v === '3d'));
  $('#vWalk').setAttribute('aria-pressed', String(v === 'walk'));
  if (v === 'walk') { select(null); $('#pal').hidden = true; }
  setTool(app.tool);
  setWalk(v === 'walk');
}

export function applyLight() {
  setDayNight(app.night); rebuild();
  const b = $('#night');
  b.innerHTML = icon(app.night ? 'sun' : 'moon') + `<span class="lbl">${app.night ? 'Day' : 'Night'}</span>`;
  b.setAttribute('aria-label', app.night ? 'Day' : 'Night');
  b.setAttribute('aria-pressed', String(app.night));
}

// ---- server sync status ----
const hhmm = s => new Date(s * 1000).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function showSync() {
  const s = sync.state;
  $('#sync').hidden = s !== 'offline';
  $('#syncInfo').textContent =
    s === 'offline' ? 'The server is not answering. Changes are kept in this browser and sent when it is back.'
      : s === 'saving' ? 'Saving to the server…'
        : s === 'saved' ? `Saved on the server${sync.updated ? ' at ' + hhmm(sync.updated) : ''}. Open Home 3D on another device to see the same project.`
          : 'Saved in this browser.';
}
export function onLoaded(msg) { app.sel = null; rebuild(); showProps(); hint(msg); }

// ---- dialogs ----
export function openDlg(s) { $(s).hidden = false; }
export function closeDlgs() { document.querySelectorAll('.dlg').forEach(d => { d.hidden = true; }); }
const fmsg = t => { $('#fMsg').textContent = t; };

function loadProject(txt) {
  let o = null;
  try { o = migrate(JSON.parse(txt)); } catch (_) { }
  if (!o) { fmsg('That is not a Home 3D project.'); return; }
  app.S = o; app.sel = null; rebuild(); commit(); showProps(); fmsg('Project loaded.');
}

export function initUI() {
  // properties panel
  $('#props').addEventListener('input', e => {
    const k = e.target.dataset.k; if (!k) return;
    const v = e.target.type === 'range' ? +e.target.value : e.target.value;
    setProp(k, v);
    const out = e.target.nextElementSibling;
    if (out && out.tagName === 'OUTPUT') out.textContent = fmt(v, e.target.dataset.u);
  });
  $('#props').addEventListener('change', e => { if (e.target.dataset.k) commit(); });
  $('#props').addEventListener('click', e => {
    const btn = e.target.closest('[data-a]'); if (!btn) return;
    const a = btn.dataset.a, o = get(app.sel);
    if (groupAction(a)) return; // multi-select
    if (fitAction(a, o)) return; // trial piece: Keep
    if (a === 'close' || !o) { select(null); return; }
    const t = app.sel.t, list = app.S[t + 's'];
    if (a === 'del') { list.splice(list.indexOf(o), 1); app.sel = null; rebuild(); commit(); showProps(); return; }
    if (a === 'dup') {
      const c = JSON.parse(JSON.stringify(o)); c.id = uid();
      if (t === 'wall') { c.x1 += .3; c.z1 += .3; c.x2 += .3; c.z2 += .3; c.ops = (c.ops || []).map(q => ({ ...q, id: uid() })); }
      else { c.x += .3; c.z += .3; }
      stampFloor(c); list.push(c); rebuild(); select({ t, id: c.id }); commit(); return;
    }
    if (a === 'rot') o.r = ((o.r || 0) + 90) % 360;
    if (a === 'toggle') o.on = !o.on;
    if (a.startsWith('rmop:')) o.ops = o.ops.filter(q => q.id !== a.slice(5));
    refreshOne(app.sel); commit(); showProps();
  });

  // tools and furniture palette
  document.querySelectorAll('.tool').forEach(b => b.addEventListener('click', () => setTool(b.dataset.t)));
  $('#pal').innerHTML = `<div class="pal-head"><h2 class="panel-title">Furniture</h2><button class="btn btn--icon btn--ghost" data-add="" aria-label="Close">${icon('x')}</button></div><div class="pal-grid">`
    + Object.keys(K).map(k => `<button class="btn btn--sm" data-add="${k}">${K[k].n}</button>`).join('') + `</div>`;
  $('#pal').addEventListener('click', e => {
    const b = e.target.closest('[data-add]'); if (!b) return;
    $('#pal').hidden = true; const k = b.dataset.add; if (!k) return;
    const c = ctl().target, d = K[k], it = stampFloor({ id: uid(), k, x: snap(c.x), z: snap(c.z), r: 0, w: d.w, d: d.d, h: d.h, c: d.c });
    app.S.items.push(it); rebuild(); select({ t: 'item', id: it.id }); commit();
    hint(`${d.n} added in the middle of the view. Drag it into place.`);
  });

  // top bar
  $('#vPlan').onclick = () => setView('plan');
  $('#v3d').onclick = () => setView('3d');
  $('#vWalk').onclick = () => setView('walk');
  $('#night').onclick = () => { app.night = !app.night; applyLight(); };
  $('#undo').onclick = undo;
  $('#reload').addEventListener('click', () => location.reload());
  initLayouts();
  $('#file').onclick = () => {
    $('#json').value = JSON.stringify(app.S);
    $('#bgOp').value = app.S.bg ? app.S.bg.op : .7; $('#bgOpO').textContent = (+$('#bgOp').value).toFixed(2);
    fmsg(''); showSync(); openDlg('#dFile');
  };

  // dialogs
  document.querySelectorAll('.dlg').forEach(d => d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) closeDlgs(); }));
  $('#fImg').onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => {
      const img = uid();
      app.bgData = r.result; app.S.bg = { w: 12, x: 0, z: 0, op: .7, a: 1, img };
      newBg(img); // uploaded to the server with the next save
      try { localStorage.setItem(BGKEY, app.bgData); } catch (_) { }
      setBgImage(); commit(); closeDlgs(); setView('plan'); setTool('calib');
      hint('Plan imported. Now drag along a wall whose real length you know.');
    };
    r.readAsDataURL(f); e.target.value = '';
  };
  $('#bCal').onclick = () => { if (!app.S.bg || !app.bgData) { fmsg('Import a floor plan image first.'); return; } closeDlgs(); setView('plan'); setTool('calib'); };
  $('#bRmBg').onclick = () => { app.S.bg = null; app.bgData = null; removeBg(); rebuild(); commit(); fmsg('Image removed.'); };
  $('#bgOp').oninput = e => { $('#bgOpO').textContent = (+e.target.value).toFixed(2); if (app.S.bg) { app.S.bg.op = +e.target.value; placeBg(); } };
  $('#bgOp').onchange = commit;
  $('#bCopy').onclick = () => { const ta = $('#json'); navigator.clipboard.writeText(ta.value).then(() => fmsg('Copied.')).catch(() => { ta.select(); fmsg('Text selected, copy it with your keyboard or long-press.'); }); };
  $('#bLoad').onclick = () => loadProject($('#json').value);
  $('#fJson').onchange = e => { const f = e.target.files[0]; if (!f) return; f.text().then(t => { $('#json').value = t; loadProject(t); }); e.target.value = ''; };
  $('#bNew').onclick = () => { app.S = { ...app.S, walls: [], items: [], lights: [], measures: [] }; app.sel = null; rebuild(); commit(); showProps(); closeDlgs(); setView('plan'); setTool('wall'); };
  $('#bSample').onclick = () => { const bg = app.S.bg; app.S = sample(); app.S.bg = bg; app.sel = null; rebuild(); commit(); showProps(); closeDlgs(); };
  $('#calOk').onclick = () => {
    const real = +$('#calIn').value, cl = app.calLine, b = app.S.bg;
    if (!(real > 0) || !cl || !b) return;
    const f = real / cl.L; b.w *= f; b.x = cl.a.x + (b.x - cl.a.x) * f; b.z = cl.a.z + (b.z - cl.a.z) * f;
    placeBg(); commit(); closeDlgs(); setTool('wall');
    hint(`Scale set, the plan is now ${b.w.toFixed(1)} m wide. Trace the walls with the Wall tool.`);
  };

  // keyboard
  addEventListener('keydown', e => {
    if (e.target.closest('input,textarea')) return;
    if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); return; }
    if (e.key === 'Escape') { select(null); closeDlgs(); return; }
    if ((e.key === 'Delete' || e.key === 'Backspace') && deleteGroup()) return; // multi-select
    const o = get(app.sel); if (!o) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { const l = app.S[app.sel.t + 's']; l.splice(l.indexOf(o), 1); app.sel = null; rebuild(); commit(); showProps(); }
    else if (e.key.toLowerCase() === 'r' && app.sel.t === 'item') { o.r = ((o.r || 0) + 15) % 360; refreshOne(app.sel); commit(); showProps(); }
  });
}
