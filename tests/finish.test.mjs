// Finishes of model parts (src/feature/finish.js): small unlit / emissive / light-metal parts (handles)
// become the dark metal, other unlit parts become lit, bulbs and big emissive parts stay as authored.
//   node tests/finish.test.mjs
import * as THREE from 'three';
import { fixFinish, DARK_METAL } from '../src/feature/finish.js';

let bad = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) bad++; };
const part = (name, sx, sy, sz, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), mat); m.name = name; m.position.set(x, y, z); return m; };

// a 1.2 x 2.0 x 0.6 m wardrobe
const white = () => new THREE.MeshBasicMaterial({ color: 0xf0f0e8 });
const glow = () => new THREE.MeshStandardMaterial({ color: 0xeeeeee, emissive: 0xdddddd, emissiveIntensity: 1 });
const root = new THREE.Group();
const body = part('body', 1.2, 2, .6, new THREE.MeshStandardMaterial({ color: 0x8a6a4a }), 0, 1, 0);
const hUnlit = part('handle1', .02, .04, .02, white(), -.1, 1, .31);
const hGlow = part('handle2', .02, .04, .02, glow(), .1, 1, .31);
const hMetal = part('knob', .03, .03, .03, new THREE.MeshStandardMaterial({ color: 0xe8e8e8, metalness: .9, roughness: .2 }), 0, .3, .31);
const panel = part('panel', 1, 1.8, .01, white(), 0, 1, .305);         // big unlit part
const screen = part('screen', .5, .3, .01, glow(), 0, 1.6, .31);        // big emissive part
const bulb = part('bulb1', .05, .05, .05, glow(), 0, 2.1, 0);           // small, glows on purpose
const darkSmall = part('foot', .05, .05, .05, new THREE.MeshStandardMaterial({ color: 0x222222 }), .5, 0, .25);
const multi = part('hinge', .02, .06, .02, [white(), new THREE.MeshStandardMaterial({ color: 0x555555 })], .55, 1.5, .3);
root.add(body, hUnlit, hGlow, hMetal, panel, screen, bulb, darkSmall, multi);
const bodyMat = body.material, screenMat = screen.material, bulbMat = bulb.material, footMat = darkSmall.material;

const n = fixFinish(root);
ok(hUnlit.material === DARK_METAL, 'small unlit handle -> dark metal');
ok(hGlow.material === DARK_METAL, 'small emissive handle -> dark metal');
ok(hMetal.material === DARK_METAL, 'small light-coloured metal knob -> dark metal');
ok(DARK_METAL.isMeshStandardMaterial && DARK_METAL.emissive.getHex() === 0 && DARK_METAL.metalness > 0 && DARK_METAL.roughness > .3, 'dark metal is lit, not emissive, brushed (metalness and roughness set)');
ok((DARK_METAL.color.r + DARK_METAL.color.g + DARK_METAL.color.b) / 3 < .35, 'dark metal has a low albedo');
ok(panel.material.isMeshStandardMaterial && panel.material.color.getHex() === 0xf0f0e8 && panel.material.emissive.getHex() === 0, 'big unlit panel -> lit material, same colour');
ok(screen.material === screenMat, 'big emissive screen left as authored');
ok(bulb.material === bulbMat, 'bulb left glowing');
ok(body.material === bodyMat && darkSmall.material === footMat, 'normal lit parts untouched');
ok(multi.material[0] === DARK_METAL && multi.material[1].color.getHex() === 0x555555, 'multi-material small part: unlit slot -> dark metal, lit slot kept');
ok(n === 5, `5 parts changed (got ${n})`);
ok(fixFinish(root) === 0, 'running it again changes nothing');
console.log(bad ? `${bad} FAILED` : 'all ok');
process.exit(bad ? 1 : 0);
