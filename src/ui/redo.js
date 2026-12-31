// Redo. The undo stack (app.hist) and the redo stack (app.redo) hold JSON snapshots; commit() clears
// the redo stack, a load from the server (adopt) clears both (see model/store.js).
// The top bar has no room for a Redo button at 375 px, so after an undo the hint capsule says
// "Undone." with a small Redo button for a few seconds. Keyboard: Ctrl+Y or Ctrl+Shift+Z.
import { app, save } from '../model/store.js';
import { rebuild } from '../scene/build.js';
import { showProps } from './ui.js';

const SHOW_MS = 5000;
let timer = null;

// Hint with a Redo button (after an undo or a redo while more steps can be redone).
export function offerRedo(text) {
  const h = document.querySelector('#hint');
  h.textContent = text;
  clearTimeout(timer);
  if (!app.redo.length) return;
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'hint-act'; b.textContent = 'Redo';
  b.addEventListener('click', redo);
  h.append(' ', b);
  timer = setTimeout(() => { if (h.contains(b)) h.textContent = ''; }, SHOW_MS);
}

export function redo() {
  if (!app.redo.length) { offerRedo('Nothing to redo.'); return; }
  app.hist.push(app.last);
  app.last = app.redo.pop(); app.S = JSON.parse(app.last); app.sel = null; app.multi = [];
  rebuild(); save(); showProps();
  offerRedo('Redone.');
}
