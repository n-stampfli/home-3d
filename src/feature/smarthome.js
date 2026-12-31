// Optional link to a smart home, through our own server (server/src/home.rs):
// - Ceiling lights: `ent` = the name of a real light. A linked light shows the REAL on/off state and
//   brightness in 3D (the stored `on` stays the simulation of unlinked lights), and its panel switches
//   and dims the real light.
// - Rooms: optional `sensor` ('home' | 'printer') on the room entry; the room label shows the live
//   temperature, the room panel also the humidity.
// Devices are polled every 10 s and climate every 60 s, only while the page is visible and something
// needs them. Nothing here writes the project except picking a light or a sensor (normal undo steps).
import './smarthome.css';
import { app, commit } from '../model/store.js';
import { esc } from '../util.js';
import { refreshOne } from '../scene/build.js';
import { buildRooms } from '../scene/rooms.js';
import { showProps } from '../ui/ui.js';
import { isBusy } from '../tools/pointer.js';

const DEV_MS = 10000, CLIMATE_MS = 60000;
export const SENSORS = { home: 'Smart home sensor', printer: 'Printer sensor' };
const NO_SERVER = 'The Home 3D server is not answering. Real lights and sensors are not shown.';

// devices: last good list (null = never loaded); err: last error ('' = fine); at: time of the last good answer
export const sh = { devices: null, err: '', at: 0, tried: 0, busy: false, pending: '', climate: null, cErr: '', cTried: 0 };
let dirtyLights = false, levelDrag = false;

const hhmm = ms => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const visible = () => document.visibilityState !== 'hidden';
export const deviceOf = name => (name && sh.devices ? sh.devices.find(d => d.name === name) : null) || null;
const sel = () => app.sel && app.sel.t === 'light' ? (app.S.lights || []).find(l => l.id === app.sel.id) : null;
const selRoom = () => app.sel && app.sel.t === 'room' ? (app.S.rooms || []).find(r => r.id === app.sel.id) : null;

async function call(method, url, body) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 8000);
  let r;
  try {
    r = await fetch(url, { method, body: body ? JSON.stringify(body) : undefined, headers: body ? { 'Content-Type': 'application/json' } : {}, signal: ac.signal, cache: 'no-store' });
  } catch (_) { throw new Error(NO_SERVER); } finally { clearTimeout(t); }
  let d = null;
  try { d = await r.json(); } catch (_) { }
  if (!d) throw new Error(NO_SERVER); // e.g. the dev server without the API server
  if (!r.ok) throw new Error(d.error || d.detail || `The Home 3D server answered ${r.status}.`);
  return d;
}

// ---- lights ----

// For buildLight(): the real state of a linked light, or null (then the simulation `on` is used).
export function liveLight(l) {
  const d = deviceOf(l.ent); if (!d) return null;
  return { on: d.on && d.reachable, i: l.i * (d.level == null ? 100 : d.level) / 100 };
}

function setDevices(list) {
  const old = sh.devices ? new Map(sh.devices.map(d => [d.name, JSON.stringify(d)])) : null;
  sh.devices = list; sh.at = Date.now(); sh.err = '';
  const changed = new Set(list.filter(d => !old || old.get(d.name) !== JSON.stringify(d)).map(d => d.name));
  if (old) for (const n of old.keys()) if (!deviceOf(n)) changed.add(n); // a light that disappeared
  if ((app.S.lights || []).some(l => l.ent && changed.has(l.ent))) { dirtyLights = changed; redrawLights(); }
}

// Redraw the linked lights in 3D (later if a drag is going on, so the drag is not disturbed).
function redrawLights() {
  if (!dirtyLights) return;
  if (isBusy()) { setTimeout(redrawLights, 500); return; }
  const ch = dirtyLights; dirtyLights = false;
  for (const l of app.S.lights || []) if (l.ent && (ch === true || ch.has(l.ent))) refreshOne({ t: 'light', id: l.id });
}

export async function fetchDevices() {
  if (sh.busy) return;
  sh.busy = true; sh.tried = Date.now();
  const hadList = !!sh.devices;
  try { setDevices((await call('GET', './api/home/devices')).devices || []); }
  catch (e) { sh.err = e.message; }
  sh.busy = false;
  updateLightPanel(hadList !== !!sh.devices);
}

const needDevices = () => !!sel() || (app.S && (app.S.lights || []).some(l => l.ent));

// Switch / dim the real light of a linked light. Also used by control mode (feature/control.js).
// Resolves true when the smart home took it (sh.err holds the reason otherwise), false when busy.
export async function switchLight(l, body) {
  if (sh.pending) return false;
  let ok = false;
  sh.pending = body.on === undefined ? 'Setting brightness…' : body.on ? 'Switching on…' : 'Switching off…';
  updateLightPanel();
  try { setDevices((await call('POST', './api/home/light', { name: l.ent, ...body })).devices || []); ok = true; }
  catch (e) { sh.err = e.message; }
  sh.pending = '';
  updateLightPanel();
  return ok;
}

function statusText(l) {
  if (sh.pending) return sh.pending;
  const d = deviceOf(l.ent);
  if (sh.err) return sh.devices && d ? `${sh.err} Showing the state from ${hhmm(sh.at)}.` : sh.err;
  if (!sh.devices) return 'Looking for the smart home…';
  if (!l.ent) return 'Not linked: this light is only simulated. Pick a real light to show and switch it.';
  if (!d) return `The smart home has no light called "${l.ent}".`;
  if (!d.reachable) return `${d.label}: not reachable`;
  return `${d.label}: ${d.on ? 'on' : 'off'}${d.on && d.dimmable ? `, ${d.level} %` : ''}`;
}

// Panel rows for a ceiling light (ui.js showProps): the real-light picker, switch, dimmer and status.
export function lightRow(l) {
  if (Date.now() - sh.tried > DEV_MS) setTimeout(fetchDevices); // fresh list for the picker
  let pick;
  if (sh.devices) {
    const opts = [['', 'Not linked'], ...sh.devices.map(d => [d.name, d.label])];
    if (l.ent && !deviceOf(l.ent)) opts.push([l.ent, `${l.ent} (not found)`]);
    pick = `<select class="input" data-k="ent" aria-label="Real light">${opts.map(([v, t]) => `<option value="${esc(v)}"${v === (l.ent || '') ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  } else {
    // smart home list not available: free text (the light's name in the smart home)
    pick = `<input class="input" type="text" data-k="ent" value="${esc(l.ent || '')}" placeholder="Name in the smart home" aria-label="Real light">`;
  }
  let h = `<label class="f-row sh-pick"><span>Real light</span>${pick}</label>`;
  if (l.ent) {
    const d = deviceOf(l.ent), can = d && d.reachable && !sh.pending;
    h += `<div class="acts sh-acts"><button class="btn btn--sm" data-sh="toggle"${can ? '' : ' disabled'}>${d && d.on ? 'Switch off' : 'Switch on'}</button></div>`;
    if (!d || d.dimmable) {
      const v = d && d.level != null ? d.level : 100;
      h += `<label class="f-row"><span>Dimmer</span><input type="range" data-sh="level" min="1" max="100" step="1" value="${v}"${can ? '' : ' disabled'}><output class="num">${v} %</output></label>`;
    }
  }
  return h + `<p class="small sh-status${sh.err ? ' sh-err' : ''}" data-sh="status" role="status">${esc(statusText(l))}</p>`;
}

// Update the open light panel in place (no rebuild, so a slider or text field keeps focus).
function updateLightPanel(structural = false) {
  const l = sel(), P = document.querySelector('#props'); if (!l || !P || P.hidden) return;
  const typing = P.contains(document.activeElement) && document.activeElement.type === 'text';
  if (structural && !typing && !levelDrag) { showProps(); return; }
  const st = P.querySelector('[data-sh="status"]');
  if (st) { st.textContent = statusText(l); st.classList.toggle('sh-err', !!sh.err); }
  const d = deviceOf(l.ent), can = !!(d && d.reachable && !sh.pending);
  const b = P.querySelector('[data-sh="toggle"]');
  if (b) { b.textContent = d && d.on ? 'Switch off' : 'Switch on'; b.disabled = !can; }
  const r = P.querySelector('[data-sh="level"]');
  if (r) {
    r.disabled = !can;
    if (!levelDrag && d && d.level != null) { r.value = d.level; r.nextElementSibling.textContent = d.level + ' %'; }
  }
}

// ---- room climate ----

const climateOf = room => room && SENSORS[room.sensor] && sh.climate ? sh.climate[room.sensor] || null : null;
const fmtT = v => `${(+v).toFixed(1)} °C`;

// For the room label in rooms.js: "   21.4 °C" when the room has a sensor with a reading.
export function climateLabel(roomId) {
  const c = climateOf((app.S.rooms || []).find(r => r.id === roomId));
  return c && Number.isFinite(c.temp) ? `   ${fmtT(c.temp)}` : '';
}

function climateStatus(room) {
  const s = room.sensor, c = climateOf(room), name = SENSORS[s].toLowerCase();
  if (sh.cErr) return sh.cErr;
  if (!sh.climate) return 'Reading the sensor…';
  const st = sh.climate.status && sh.climate.status[s];
  if (st === 'not answering') return s === 'home' ? 'The smart home is not answering, so its sensor cannot be read.' : 'The 3D printer dashboard is not answering, so its sensor cannot be read.';
  if (!c) return `The ${name} is not set up yet.`;
  const when = c.updated ? ` at ${hhmm(c.updated * 1000)}` : '';
  return c.online ? `Measured${when}.` : `The ${name} is offline. Last reading${when}.`;
}

// Panel rows for a room (rooms.js roomPanel).
export function climateRow(room) {
  const s = SENSORS[room.sensor] ? room.sensor : '';
  if (s && Date.now() - sh.cTried > CLIMATE_MS) setTimeout(fetchClimate);
  let h = `<label class="f-row sh-pick"><span>Climate sensor</span><select class="input" data-room-sensor aria-label="Climate sensor">`
    + [['', 'None'], ...Object.entries(SENSORS)].map(([v, t]) => `<option value="${v}"${v === s ? ' selected' : ''}>${t}</option>`).join('') + `</select></label>`;
  if (!s) return h;
  const c = climateOf(room);
  h += `<div class="f-row"><span>Temperature</span><output class="num sh-val" data-shc="temp">${c ? fmtT(c.temp) : '–'}</output></div>`
    + `<div class="f-row"><span>Humidity</span><output class="num sh-val" data-shc="hum">${c && c.humidity != null ? Math.round(c.humidity) + ' %' : '–'}</output></div>`;
  return h + `<p class="small sh-status${sh.cErr ? ' sh-err' : ''}" data-shc="status" role="status">${esc(climateStatus(room))}</p>`;
}

const needClimate = () => !!(app.S && (app.S.rooms || []).some(r => SENSORS[r.sensor]));

export async function fetchClimate() {
  if (sh.cBusy) return;
  sh.cBusy = true; sh.cTried = Date.now();
  const before = JSON.stringify(sh.climate);
  try { sh.climate = await call('GET', './api/home/climate'); sh.cErr = ''; }
  catch (e) { sh.cErr = e.message; }
  sh.cBusy = false;
  if (JSON.stringify(sh.climate) !== before) buildRooms();
  const room = selRoom(), P = document.querySelector('#props');
  if (room && SENSORS[room.sensor] && P && !P.hidden) {
    const c = climateOf(room), set = (k, v) => { const e = P.querySelector(`[data-shc="${k}"]`); if (e) e.textContent = v; };
    set('temp', c ? fmtT(c.temp) : '–');
    set('hum', c && c.humidity != null ? Math.round(c.humidity) + ' %' : '–');
    set('status', climateStatus(room));
    const st = P.querySelector('[data-shc="status"]'); if (st) st.classList.toggle('sh-err', !!sh.cErr);
  }
}

// ---- start ----

export function initSmartHome() {
  const P = document.querySelector('#props');
  P.addEventListener('click', e => {
    const b = e.target.closest('[data-sh="toggle"]'), l = sel(); if (!b || !l) return;
    const d = deviceOf(l.ent); if (d) switchLight(l, { on: !d.on });
  });
  P.addEventListener('input', e => {
    if (e.target.dataset.sh !== 'level') return;
    levelDrag = true; e.target.nextElementSibling.textContent = e.target.value + ' %';
  });
  P.addEventListener('change', e => {
    const l = sel(), t = e.target;
    if (t.dataset.sh === 'level' && l) { levelDrag = false; switchLight(l, { level: +t.value }); return; }
    if (t.dataset.k === 'ent' && l) { // linked or unlinked (ui.js already stored it and made an undo step)
      if (t.tagName === 'INPUT' && t.value !== t.value.trim()) { t.value = t.value.trim(); l.ent = t.value; refreshOne(app.sel); commit(); }
      showProps(); fetchDevices(); return;
    }
    if ('roomSensor' in t.dataset) {
      const room = selRoom(); if (!room) return;
      if (t.value) room.sensor = t.value; else delete room.sensor;
      buildRooms(); commit(); showProps();
      if (t.value) fetchClimate();
    }
  });
  const tick = () => {
    if (!visible()) return;
    if (needDevices() && Date.now() - sh.tried >= DEV_MS - 500) fetchDevices();
    if (needClimate() && Date.now() - sh.cTried >= CLIMATE_MS - 500) fetchClimate();
  };
  setInterval(tick, 2000);
  document.addEventListener('visibilitychange', () => {
    if (!visible()) return;
    if (needDevices()) fetchDevices();
    if (needClimate()) fetchClimate();
  });
  // after a project load or undo, linked lights are rebuilt from the known state by rebuild()
  setTimeout(tick, 1500);
}
