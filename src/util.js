export const $ = s => document.querySelector(s);
export const uid = () => Math.random().toString(36).slice(2, 9);
export const snap = v => Math.round(v / .05) * .05;
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const len = w => Math.hypot(w.x2 - w.x1, w.z2 - w.z1);
