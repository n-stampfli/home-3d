// Sun capsule (glass, bottom right of the view) and the Sun sheet: real sun on/off, Now, date,
// time slider, sunrise/sunset, and the place (lat, lon, north) with a compass preview.
import './sun.css';
import { app, commit } from '../model/store.js';
import { sunState, saveSunState, applySun, initSun3d, sunHooks, sunNow, site } from '../scene/sun3d.js';
import { sunTimes, hhmm, cleanSite } from '../model/sun.js';
import { select } from './ui.js';
import { icon } from './icons.js';
import { $, esc } from '../util.js';

let btn, sheet, placeOpen = false;
const T0 = 5 * 60, T1 = 22 * 60; // slider range 05:00-22:00
const DIRS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const dir = az => DIRS[Math.round(az / 45) % 8];
const dayName = ymd => { const [y, m, d] = ymd.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }).replace(',', ''); };

function renderBtn() {
  const on = sunState.on;
  btn.innerHTML = icon('sun') + (on ? `<span class="num">${hhmm(sunState.min)}</span>` : '');
  btn.setAttribute('aria-label', on ? `Sun, ${sunState.live ? 'now' : dayName(sunState.ymd)} ${hhmm(sunState.min)}` : 'Sun');
  btn.setAttribute('aria-expanded', String(!sheet.hidden));
  btn.classList.toggle('on', on);
}

// The parts that change while the time slider moves (no full re-render, so the drag keeps going).
function renderLive() {
  if (sheet.hidden) return;
  const p = sunNow(), s = site(), t = sunTimes(sunState.ymd, s.lat, s.lon);
  const where = p.el > -0.833 ? `${Math.round(p.el)}° high in the ${dir(p.az)}` : 'below the horizon';
  const q = (sel, v) => { const e = sheet.querySelector(sel); if (e) e.textContent = v; };
  q('.sun-when', `${dayName(sunState.ymd)}, ${hhmm(sunState.min)}${sunState.live ? ' (now)' : ''}`);
  q('.sun-where', app.night && sunState.on ? `Sun ${where}. Night is on, so the scene stays dark.` : `Sun ${where}`);
  q('.sun-times', t.rise === null ? (p.el > 0 ? 'The sun does not set that day' : 'The sun does not rise that day') : `Sunrise ${hhmm(t.rise)}, sunset ${hhmm(t.set)}`);
  q('.sun-time output', hhmm(sunState.min));
  sheet.querySelector('.sun-compass')?.replaceWith(compass(p, s.north));
}

function compass(p, north) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '-50 -50 100 100'); svg.setAttribute('class', 'sun-compass'); svg.setAttribute('aria-hidden', 'true');
  let h = `<circle r="44" class="c-ring"/><g transform="rotate(${north})"><path d="M0 -22 L6 4 L0 -1 L-6 4 Z" class="c-north"/><text y="-33" x="0" class="c-n" transform="rotate(${-north} 0 -33)">N</text></g>`;
  if (p.el > -0.833) { const r = 40 * (1 - Math.max(0, p.el) / 90), a = (p.az + north) * Math.PI / 180; h += `<line x1="0" y1="0" x2="${(r * Math.sin(a)).toFixed(1)}" y2="${(-r * Math.cos(a)).toFixed(1)}" class="c-ray"/><circle r="5" cx="${(r * Math.sin(a)).toFixed(1)}" cy="${(-r * Math.cos(a)).toFixed(1)}" class="c-sun"/>`; }
  svg.innerHTML = h + `<circle r="2" class="c-mid"/>`;
  return svg;
}

function render() {
  renderBtn();
  if (sheet.hidden) return;
  const d = sheet.querySelector('.sun-place'); if (d) placeOpen = d.open;
  const on = sunState.on, s = site(), dis = on ? '' : ' disabled';
  const north = Math.round(s.north);
  const nWord = north === 0 ? 'North is up on the plan.' : `North points ${north}° clockwise from up on the plan.`;
  sheet.innerHTML = `<div class="pal-head"><h2 class="panel-title">Sun</h2><button class="btn btn--icon btn--ghost" data-a="close" aria-label="Close">${icon('x')}</button></div>`
    + `<button class="sun-switch" role="switch" aria-checked="${on}" data-a="toggle"><span>Real sun</span><i aria-hidden="true"></i></button>`
    + (on ? `<p class="sun-when num"></p><p class="small sun-where"></p>`
      : `<p class="small sun-off">Off: the fixed light as before. Turn it on to see where the sun shines in for a date and time.</p>`)
    + `<div class="sun-date"><input class="input num" type="date" data-k="ymd" value="${esc(sunState.ymd)}" aria-label="Date"${dis}>`
    + `<button class="btn btn--sm" data-a="now" aria-pressed="${on && sunState.live}"${dis}>Now</button></div>`
    + `<label class="f-row sun-time"><span>Time</span><input type="range" data-k="min" min="${T0}" max="${T1}" step="15" value="${Math.min(T1, Math.max(T0, sunState.min))}"${dis}><output class="num"></output></label>`
    + `<p class="small sun-times num"></p>`
    + `<details class="sun-place"${placeOpen ? ' open' : ''}><summary>Place and north</summary>`
    + `<div class="sun-place__body"><div class="sun-place__fields">`
    + `<label class="f-row"><span>Latitude</span><input class="input num" type="number" data-s="lat" value="${s.lat}" step=".01" min="-90" max="90" inputmode="decimal"></label>`
    + `<label class="f-row"><span>Longitude</span><input class="input num" type="number" data-s="lon" value="${s.lon}" step=".01" min="-180" max="180" inputmode="decimal"></label>`
    + `<label class="f-row"><span>North</span><input class="input num" type="number" data-s="north" value="${north}" step="5" inputmode="numeric"><output>°</output></label>`
    + `</div><svg class="sun-compass"></svg></div>`
    + `<p class="small">${nWord} Set it so the sun comes in through the right windows. Saved with the project.</p></details>`
    + `<p class="small sun-note">The Night button still wins: it shows the night look at any time.</p>`;
  renderLive();
}

function openSheet(open) {
  sheet.hidden = !open;
  if (open) {
    select(null); $('#pal').hidden = true;
    const f = $('#floors'); if (f && !f.hidden) f.querySelector('[data-a=close]')?.click();
  }
  render();
}

function changed() { saveSunState(); applySun(); renderBtn(); renderLive(); }

export function initSun() {
  const main = document.querySelector('main');
  btn = document.createElement('button'); btn.id = 'sunbtn'; btn.setAttribute('aria-haspopup', 'dialog');
  sheet = document.createElement('section'); sheet.id = 'sunsheet'; sheet.className = 'sheet'; sheet.hidden = true; sheet.setAttribute('aria-label', 'Sun');
  main.append(btn, sheet);
  initSun3d();

  btn.addEventListener('click', () => openSheet(sheet.hidden));
  sheet.addEventListener('click', e => {
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (a === 'close') openSheet(false);
    else if (a === 'toggle') { sunState.on = !sunState.on; saveSunState(); applySun(); render(); }
    else if (a === 'now') { sunState.live = true; changed(); render(); }
  });
  sheet.addEventListener('toggle', e => { if (e.target.matches('details')) placeOpen = e.target.open; }, true);
  sheet.addEventListener('input', e => {
    const k = e.target.dataset.k;
    if (k === 'min') { sunState.min = +e.target.value; sunState.live = false; changed(); sheet.querySelector('[data-a=now]')?.setAttribute('aria-pressed', 'false'); }
  });
  sheet.addEventListener('change', e => {
    const k = e.target.dataset.k, sk = e.target.dataset.s;
    if (k === 'ymd' && /^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) { sunState.ymd = e.target.value; sunState.live = false; changed(); render(); }
    else if (sk) {
      const v = e.target.value; if (v === '' || !isFinite(+v)) { render(); return; }
      app.S.site = cleanSite({ ...site(), ...(app.S.site || {}), [sk]: +v }); commit(); applySun(); render();
    }
  });

  // Only one sheet at a time: the properties panel, furniture palette or floors sheet closes this one.
  const mo = new MutationObserver(() => { if (!sheet.hidden && ['#props', '#pal', '#floors'].some(s => $(s) && !$(s).hidden)) openSheet(false); });
  for (const s of ['#props', '#pal', '#floors']) if ($(s)) mo.observe($(s), { attributes: true, attributeFilter: ['hidden'] });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !sheet.hidden && !e.target.closest('input,textarea')) openSheet(false); });

  sunHooks.changed = () => { renderBtn(); renderLive(); };
  render();
}
