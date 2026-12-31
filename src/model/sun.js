// Sun position (pure maths, no three.js, no app state): NOAA / SunCalc low-precision formulas,
// good to about 0.1-0.3 degrees, which is plenty for shadows. Angles in degrees.
// Azimuth: from north, clockwise (90 = east, 180 = south). Elevation: above the horizon, without
// refraction. The clock is Europe/Zurich (summer time handled by the Intl API).
export const TZ = 'Europe/Zurich';
export const DEFAULT_SITE = { lat: 47.37, lon: 8.54, north: 0 };

const RAD = Math.PI / 180;
const mod = (a, n) => ((a % n) + n) % n;

// Sun azimuth and elevation at a moment (Date or ms) for a place.
export function sunPosition(when, lat, lon) {
  const n = +when / 86400000 + 2440587.5 - 2451545.0; // days since J2000.0
  const L = mod(280.460 + 0.9856474 * n, 360);          // mean longitude
  const g = mod(357.528 + 0.9856003 * n, 360) * RAD;   // mean anomaly
  const lam = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD; // ecliptic longitude
  const eps = (23.439 - 0.0000004 * n) * RAD;          // obliquity
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const gmst = mod(280.46061837 + 360.98564736629 * n, 360);
  const H = (gmst + lon) * RAD - ra;                   // hour angle
  const phi = lat * RAD;
  const el = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(-Math.sin(H) * Math.cos(dec), Math.sin(dec) * Math.cos(phi) - Math.cos(dec) * Math.sin(phi) * Math.cos(H));
  return { az: mod(az / RAD, 360), el: el / RAD };
}

// ---- Europe/Zurich clock ----
const FMT = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
// Local date and time in Zurich: {y, m, d, min} (m 1-12, min = minutes after midnight).
export function zurichParts(when = Date.now()) {
  const p = {}; for (const x of FMT.formatToParts(new Date(+when))) p[x.type] = +x.value;
  return { y: p.year, m: p.month, d: p.day, min: (p.hour % 24) * 60 + p.minute, sec: p.second };
}
const offsetMs = t => { const p = zurichParts(t); return Date.UTC(p.y, p.m - 1, p.d, 0, p.min, p.sec) - Math.floor(t / 1000) * 1000; };
// The moment of a Zurich wall-clock time. ymd = "YYYY-MM-DD", min = minutes after midnight.
export function zurichTime(ymd, min) {
  const [y, m, d] = ymd.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d, 0, min);
  let t = guess - offsetMs(guess);
  t = guess - offsetMs(t); // second pass: right across a summer-time switch
  return new Date(t);
}
export const ymdOf = p => `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
export const hhmm = min => { min = mod(Math.round(min), 1440); return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0'); };

// Sunrise and sunset (sun centre at -0.833 degrees, the usual definition) on a Zurich day,
// as minutes after local midnight, or null when the sun does not cross the horizon that day.
export function sunTimes(ymd, lat, lon, h0 = -0.833) {
  const start = +zurichTime(ymd, 0), end = +zurichTime(ymd, 1440);
  const f = t => sunPosition(t, lat, lon).el - h0;
  const toMin = t => { const p = zurichParts(t); return p.min + p.sec / 60; };
  let rise = null, set = null, t0 = start, v0 = f(t0);
  const step = 10 * 60000;
  for (let t1 = start + step; t0 < end; t1 = Math.min(t1 + step, end)) {
    const v1 = f(t1);
    if ((v0 < 0) !== (v1 < 0)) {
      let a = t0, b = t1, va = v0;
      for (let i = 0; i < 30 && b - a > 1000; i++) { const c = (a + b) / 2, vc = f(c); if ((vc < 0) === (va < 0)) { a = c; va = vc; } else b = c; }
      if (v0 < 0) rise ??= toMin(a); else set = toMin(a);
    }
    t0 = t1; v0 = v1;
    if (t1 >= end) break;
  }
  return { rise, set };
}

// Direction towards the sun in the scene (y up; on the plan, up on screen is -z and right is +x).
// `north` = the plan's rotation: the direction north points to on the plan, in degrees clockwise
// from up on the screen (0 = north is up, 90 = north is to the right).
export function sunVector(az, el, north = 0) {
  const th = (az + north) * RAD, e = el * RAD;
  return { x: Math.cos(e) * Math.sin(th), y: Math.sin(e), z: -Math.cos(e) * Math.cos(th) };
}

// For migrate(): a clean `site` object, or null if it is not one.
export function cleanSite(s) {
  if (!s || typeof s !== 'object') return null;
  const num = (v, d, lo, hi) => (Number.isFinite(+v) && v !== '' && v !== null ? Math.min(hi, Math.max(lo, +v)) : d);
  return { ...s, lat: num(s.lat, DEFAULT_SITE.lat, -90, 90), lon: num(s.lon, DEFAULT_SITE.lon, -180, 180), north: mod(num(s.north, 0, -3600, 3600), 360) };
}
