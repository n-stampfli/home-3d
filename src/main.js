import '../design/tokens.css';
import './kit.css';
import './style.css';
import { app, initStore } from './model/store.js';
import { initSync } from './model/sync.js';
import { createControls, startLoop } from './scene/scene.js';
import { attachPointer, isBusy } from './tools/pointer.js';
import { initUI, applyLight, setView, hint, showSync, onLoaded } from './ui/ui.js';
import { fillIcons } from './ui/icons.js';
import { initModels } from './feature/models.js';
import { restorePending } from './feature/model-upload.js';
import { initWalk } from './scene/walk.js';
import { initRooms } from './scene/rooms.js';
import { initFloors } from './ui/floors.js';
import { initBlinds } from './feature/blinds.js';
import { initSun } from './ui/sun.js';
import { initSmartHome } from './feature/smarthome.js';
import { initFit } from './feature/fit.js';
import { TV, initTV } from './feature/tv.js';
import { CONTROL, initControl, attachControlPointer } from './feature/control.js';

app.readOnly = TV || CONTROL; // ?tv=1 TV mode, ?control=1 lamps as switches: view-only, never save (feature/tv.js, control.js)
const EDIT = !TV && !CONTROL;

initStore();
// 3D models chosen before a reload that never reached the server (IndexedDB); before the first build
restorePending(new Set([...app.S.items, ...(app.S.lights || [])].map(i => i.model).filter(Boolean)), app.readOnly);
fillIcons();
if (EDIT) attachPointer();   // before the orbit controls, see scene.js
else if (CONTROL) attachControlPointer(); // tap a lamp = switch the real lamp
createControls();
initUI();
initModels();
initWalk();
initRooms();
if (EDIT) { initFloors(); initBlinds(); initSun(); initFit(); } // editing extras: not in the TV or control view
initSmartHome(); // live light states also on the TV (read-only GETs)
applyLight();
setView('3d');
if (TV) initTV(); // before the first frame (pixel ratio, shadow map)
else if (CONTROL) initControl();
startLoop();

// Load the project from the server (falls back to the copy in this browser).
if (EDIT) initSync({ status: showSync, loaded: onLoaded }, isBusy).then(how => {
  if (how === 'loaded') onLoaded(app.S.walls.length ? 'Loaded your project from the server.' : 'Empty project. Open File to import a floor plan, or draw walls.');
  else if (how === 'conflict') onLoaded('Loaded the newer version from the server. Changes made here while offline were not kept.');
  else if (how === 'offline') hint('The server is not answering. Working on the copy in this browser.');
  else if (app.fresh) hint('This is a sample flat. Drag furniture around, or open File to import your own floor plan.');
});
