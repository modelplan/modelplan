// SPDX-License-Identifier: MIT
// P2-11: the TE parameter table (desktop/shared/te/params/params.json) is the one source of every timing, curve, threshold and shader
// constant of the TE shell (D833). TS and Swift are generated from it; a changed number moves the table and the generated files, nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, check, TABLE_FILE, OUTPUTS } from '../../../shared/te/params/generate.mjs';
import { readProtoParams, refreshDeclared } from '../fidelity/proto-params.mjs';
import { CONSTANTS, readConstant, readConstants, strokeTimes } from '../fidelity/tokens-lib.mjs';
import { DIR_ENV, assertApproved, readReference, recordedHashProblems, resolvePrototype } from '../fidelity/reference.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SNAPSHOT = resolve(here, '../fidelity/snapshot/d26-proto.html');
const table = () => JSON.parse(readFileSync(TABLE_FILE, 'utf8'));
const lines = s => s.split('\n');
const changedLines = (a, b) => { const x = lines(a), y = lines(b); assert.equal(x.length, y.length); return x.filter((l, i) => l !== y[i]).length; };

test('D833: generated TS, Swift and scene files match the table (--check)', () => {
  assert.deepEqual(check(), []);
});

test('D833: generation is deterministic: twice gives the same bytes', () => {
  const a = build(table()), b = build(table());
  for (const k of Object.keys(OUTPUTS)) assert.equal(a[k], b[k]);
});

test('D833: changing one number changes only that number in every generated file', () => {
  const t = table();
  const base = build(t);
  t.tok26.lamp.on = t.tok26.lamp.on + 7;
  const next = build(t);
  for (const k of Object.keys(OUTPUTS)) {
    const n = changedLines(base[k], next[k]);
    assert.ok(n <= 1, k + ': ' + n + ' lines changed');
  }
  assert.equal(changedLines(base.ts, next.ts), 1);
  assert.equal(changedLines(base.swift, next.swift), 1);
});

test('D833: Metal scenes read the shared light89 and LCD opening parameters', () => {
  const t = table();
  const initial = build(t);
  t.light89.cast = 3.5;
  t.lcdEdge.radii = [10, 7.6, 6.8, 4];
  const changed = build(t);
  for (const name of ['silverScene', 'blackScene']) {
    const before = JSON.parse(initial[name]);
    const after = JSON.parse(changed[name]);
    assert.equal(after.prototypeSHA256, t.sceneCapture.sha256);
    assert.deepEqual(Object.keys(after.params).sort(), Object.keys(before.params).sort());
    assert.deepEqual(after.params, { ...before.params, 'pocket.cast': 3.5 });
    const wp = before.uniforms.uWP;
    const outerLcd = wp.findIndex((_, i) => i % 4 === 0 && wp[i + 2] === 7 && wp[i + 3] > 3.5);
    assert.ok(outerLcd >= 0);
    assert.equal(wp[outerLcd], 9);
    const updated = wp.slice();
    updated[outerLcd] = 10;
    assert.deepEqual(after.uniforms, { ...before.uniforms, uWP: updated });
  }
});

const VISUALS = resolve(here, '../../../official-visuals/te-shell');
const SHELL = resolve(here, '../../../native/ModelPlanTEShell/Sources/ModelPlanTEShell');

test('both Metal scenes carry the aluminium hull and name the study it came from', () => {
  const captured = JSON.parse(readFileSync(resolve(VISUALS, 'deck-scene.source.json'), 'utf8')), hull = captured.hull;
  const out = build(table());
  for (const theme of ['silver', 'black']) {
    const scene = JSON.parse(out[theme + 'Scene']), finish = hull.finishes[theme];
    assert.deepEqual(scene.hull, { source: hull.source, pageSHA256: hull.pageSHA256, finishesSHA256: hull.finishesSHA256, deckSHA256: hull.deckSHA256, referenceSHA256: hull.referenceSHA256 });
    // The Deck pixels and the shadows that follow the height of the part come from this prototype (not in the repository).
    assert.equal(scene.hull.deckSHA256, '47f2e3656747a82c2cfdea94b0bd0b4f11b01f54886ee7d1829e2e98aab963b5');
    assert.equal(scene.uniforms.uMetal.length, 2);
    assert.ok(scene.uniforms.uMetal[0] > 0, theme + ' draws the aluminium hull');
    for (const [name, value] of Object.entries({ ...hull.uniforms, ...finish.uniforms })) assert.deepEqual(scene.uniforms[name], value, theme + ' ' + name);
    for (const [name, value] of Object.entries({ ...hull.params, ...finish.params })) assert.equal(scene.params[name], value, theme + ' ' + name);
    // Values the hull does not name stay the D26 capture.
    assert.deepEqual(scene.uniforms.uB, captured.uniforms.uB);
  }
});

const shaderText = () => readFileSync(resolve(VISUALS, 'Sources/ModelPlanTEShellVisuals/TEShellVisuals.swift'), 'utf8');
/** Body of one shader function. */
const shaderFunction = (shader, name) => {
  const start = shader.search(new RegExp('^static float\\d? ' + name + '\\(', 'm'));
  assert.ok(start >= 0, 'no shader function ' + name);
  return shader.slice(start, shader.indexOf('\n}\n', start));
};

test('#2981: silver and black draw the plate, edge, keys, knob and screens with one construction; only values differ', () => {
  const hull = JSON.parse(readFileSync(resolve(VISUALS, 'deck-scene.source.json'), 'utf8')).hull, { silver, black } = hull.finishes;
  assert.deepEqual(Object.keys(silver.params).sort(), Object.keys(black.params).sort(), 'both finishes set the same values');
  assert.deepEqual(Object.keys(silver.uniforms).sort(), Object.keys(black.uniforms).sort());
  for (const name of Object.keys(silver.params)) assert.ok(!(name in hull.params), name + ' is either shared or per finish');
  // The edge has one line, one cut and one soft run; the finish moves their strength and never their width.
  for (const width of ['line', 'crestWidth', 'glowRun', 'cornerRun', 'shadeRun', 'rimWidth']) assert.ok(hull.params['edge.' + width] > 0, 'edge.' + width);
  const shader = shaderText();
  for (const name of ['lampLight', 'toLamp', 'offLamp', 'lampTone', 'anodised', 'lampReach', 'outerEdge', 'mouthTurn', 'screenFrame', 'shoulder', 'partShade', 'knobRing', 'knobCap']) {
    assert.doesNotMatch(shaderFunction(shader, name), /uNight/, name + ' has no branch per finish');
  }
});

test('#2981: one light: every part reads the same direction and the same fall, and nothing of the earlier metal is left', () => {
  const shader = shaderText(), source = shader.split('shaderSource = #"""')[1];
  assert.equal([...source.matchAll(/^static float2 lampLight\(/gm)].length, 1);
  assert.equal([...source.matchAll(/= lampLight\(C, p\)/g)].length, 1, 'read once per pixel and handed to the plate, the keys and the knob');
  assert.match(source, /float2 lamp = lampLight\(C, p\); float light = lamp\.x \* lamp\.y;/);
  for (const name of ['toLamp', 'offLamp', 'mouthTurn']) assert.match(shaderFunction(shader, name), /facing89\(C, n\)/, name + ' turns with the one lamp');
  assert.doesNotMatch(source, /uCompactPlate|uPlateRR|uSheen\b|uSheenW|DEPTH89|\b(mill|lcd89|pocket89|keyPlateShade|blastSlopes|deckPlate|deckEdge|deckScreen)\(/);
  assert.doesNotMatch(shader, /"(deck|mill|lcd\.mill|pocket\.mill|hull\.(edge|cut))\./);
});

test('#2981: Glance, the edge widget and the Settings windows wear the metal of the Deck and change values only', () => {
  const hull = JSON.parse(readFileSync(resolve(VISUALS, 'deck-scene.source.json'), 'utf8')).hull, out = build(table());
  const allowed = { glance: ['fall.across', 'fall.depth', 'fall.reach'], widget: ['edge.cornerRun', 'edge.crestWidth', 'fall.across', 'fall.depth'],
    window: ['fall.across', 'fall.depth'] };
  for (const theme of ['silver', 'black']) {
    const scene = JSON.parse(out[theme + 'Scene']);
    assert.ok(!('compact' in scene));
    assert.deepEqual(Object.keys(scene.surfaces).sort(), ['glance', 'widget', 'window']);
    for (const [surface, values] of Object.entries(scene.surfaces)) {
      assert.deepEqual(values, hull.surfaces[surface][theme]);
      for (const [name, value] of Object.entries(values)) {
        assert.ok(allowed[surface].includes(name), surface + ' ' + name);
        assert.ok(name in scene.params, name + ' is a value of the Deck');
        assert.notEqual(value, scene.params[name], theme + ' ' + surface + ' ' + name + ' needs no entry');
      }
    }
    // Settings windows print small text all over the plate, so their light does not fall.
    assert.deepEqual(scene.surfaces.window, { 'fall.across': 0, 'fall.depth': 0 });
    const { glance, widget } = scene.surfaces, deck = scene.params;
    // The light falls over the size of the body, and a small body gets less of it.
    assert.ok(glance['fall.reach'] < deck['fall.reach'] && glance['fall.across'] < deck['fall.across'], theme);
    assert.ok(widget['fall.across'] < glance['fall.across'], theme);
    assert.ok(widget['edge.cornerRun'] < deck['edge.cornerRun'] / 2 && widget['edge.crestWidth'] < deck['edge.crestWidth'], theme);
  }
});

test('#2981: Glance without the Deck material draws the two keys its page writes on, where the page puts them and in the approved colours', () => {
  const native = name => readFileSync(resolve(here, '../../../native', name), 'utf8');
  const app = 'ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';
  const window = native(app + 'TEGlanceWindow.swift'), plate = native(app + 'TEGlanceGeometry.swift');
  const css = readFileSync(resolve(here, '../../../official-visuals/te/deck.css'), 'utf8');
  // The native page paints no face and no shadow on its keys: both are the plate's, with or without the material.
  assert.match(native('ModelPlanCockpitWeb/Sources/ModelPlanCockpitWeb/TEGlancePage.swift'), /\[data-form=glance\] > \.te-key \{ background:none; box-shadow:none \}/);
  const [, width] = css.match(/^\.te-deck \.te-key \{[^}]*width:(\d+)px/m);
  const placed = ['te-alert', 'te-expand'].map(role => {
    const [, x, y, height] = css.match(new RegExp(`\\[data-form=glance\\] \\[data-role=${role}\\] \\{ left:(\\d+)px; top:(\\d+)px; height:(\\d+)px`));
    return [x, y, width, height].map(Number);
  });
  const [, frames] = plate.match(/static let keys = \[(.*)\]$/m);
  const drawn = [...frames.matchAll(/CGRect\(x: (\d+), y: (\d+), width: (\d+), height: (\d+)\)/g)].map(m => m.slice(1).map(Number));
  assert.deepEqual(drawn, placed, 'the plate draws under the words');
  assert.match(window, /let keys = TEGlanceGeometry\.keys$/m);
  assert.match(window, /TEGlancePlate\.draw\(in: context, size: bounds\.size, finish: finish, keys: keys\)/, 'the key shadows');
  // The faces: black is written first, then silver. Both are the function key's colour (material 2) of the approved scene.
  const faces = [...window.matchAll(/NSColor\(srgbRed: (\d+) \/ 255, green: (\d+) \/ 255, blue: (\d+) \/ 255, alpha: 1\)/g)].map(m => m.slice(1).map(Number));
  assert.equal(faces.length, 2);
  const out = build(table()), luminance = rgb => rgb.map(v => v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  // The words are --te-function-text: the sheet's first value is silver's, its second black's.
  const inks = [...css.matchAll(/--te-function-text:#([0-9a-f]{6})/g)].map(m => m[1].match(/../g).map(v => parseInt(v, 16)));
  assert.equal(inks.length, 2);
  for (const [theme, face, ink] of [['silver', faces[1], inks[0]], ['black', faces[0], inks[1]]]) {
    assert.deepEqual(face, JSON.parse(out[theme + 'Scene']).uniforms.uCol.slice(6, 9).map(v => Math.round(v * 255)), theme);
    assert.ok((luminance(ink) + 0.05) / (luminance(face) + 0.05) >= 4.5, theme + ': the words on the face');
  }
  // The shadow is the page's own: offset, blur and the contact colour of each finish.
  assert.match(css, /--te-key-rest-shadow:0 1\.5px 2\.5px var\(--te-key-contact\)/);
  assert.match(plate, /setShadow\(offset: CGSize\(width: 0, height: -1\.5\), blur: 2\.5, color: contact\)/);
  const contacts = [...css.matchAll(/--te-key-contact:rgba\((\d+),(\d+),(\d+),([.\d]+)\)/g)].map(m => m.slice(1).map(Number));
  const [, sr, sa, br, ba] = plate.match(/contact = finish == \.silver \? color\(0x([0-9a-f]{6}), ([.\d]+)\) : color\(0x([0-9a-f]{6}), ([.\d]+)\)/);
  const rgba = (hex, alpha) => [...hex.match(/../g).map(v => parseInt(v, 16)), Number(alpha)];
  assert.deepEqual([rgba(sr, sa), rgba(br, ba)], contacts);
});

test('shadows follow the height of the part: the shader casts from heights and no longer reads the old shadow parameters', () => {
  const shader = readFileSync(resolve(VISUALS, 'Sources/ModelPlanTEShellVisuals/TEShellVisuals.swift'), 'utf8');
  const listed = shader.split('parameterNames: [String] = [')[1].split('\n  ]')[0];
  const names = [...listed.matchAll(/^\s+"([\w.]+)",$/gm)].map(match => match[1]);
  const source = shader.split('shaderSource = #"""')[1];
  for (const name of ['cast5', 'shade5', 'keyZ5']) assert.match(source, new RegExp('static float3? ' + name + '\\('), name);
  assert.doesNotMatch(source, /CAST89/);
  const parameter = name => {
    const index = names.indexOf('shadow.' + name);
    assert.ok(index >= 0, name + ' is in the table');
    return 'P[' + index + ']';
  };
  for (const part of ['glass.height', 'slider.thumbHeight', 'slider.lipHeight']) {
    assert.ok(source.includes('cast5(C, ' + parameter(part) + ')'), part);
  }
  for (const part of ['key.thumbHeight', 'key.ringHeight', 'key.lowHeight']) {
    assert.ok(source.includes('return ' + parameter(part) + ';'), part);
  }
  assert.ok(source.includes('23., ' + parameter('knob.capHeight') + ' - ' + parameter('knob.pressTravel') + ' * press)'));
  // The old parameters keep their scene value, and nothing reads them.
  const retired = names.map((name, i) => [name, i]).filter(([name]) => name === 'pocket.cast' || /^cast\./.test(name)
    || /^slot\.(contact|soft)/.test(name) || /^knob\.(cast|seat)/.test(name)).map(([, i]) => i);
  assert.equal(retired.length, 23);
  for (const index of retired) assert.doesNotMatch(source, new RegExp('P\\[' + index + '\\]'), names[index] + ' is read again');
  const out = build(table());
  for (const theme of ['silver', 'black']) {
    const scene = JSON.parse(out[theme + 'Scene']);
    for (const index of retired) assert.equal(typeof scene.params[names[index]], 'number', theme + ' ' + names[index] + ' keeps its value');
    assert.equal(Object.keys(scene.params).length, names.length);
  }
  const read = new Set([...source.matchAll(/P\[(\d+)\]/g)].map(match => Number(match[1])));
  assert.deepEqual([...Array(names.length).keys()].filter(i => !read.has(i)), retired);
});

test('the Metal uniform struct and the Swift packing agree on the hull slot and the block size', () => {
  const shader = readFileSync(resolve(VISUALS, 'Sources/ModelPlanTEShellVisuals/TEShellVisuals.swift'), 'utf8');
  const packing = readFileSync(resolve(SHELL, 'TEShellUniforms.swift'), 'utf8');
  const number = name => Number(new RegExp('static let ' + name + ' = (\\d+)').exec(packing)[1]);
  const fields = [...shader.split('struct TEUniforms {')[1].split('};')[0].matchAll(/^\s*float4 (\w+)(?:\[(\d+)\])?;/gm)];
  const scalars = fields.filter(field => !field[2]).map(field => field[1]);
  assert.equal(scalars.length, number('scalarSlots'));
  assert.equal(fields.reduce((sum, field) => sum + Number(field[2] ?? 1), 0), number('scalarSlots') + number('colorSlots') + 4 * number('partSlots'));
  const slot = Number(/s\("uMetal", (\d+), 0, 2\)/.exec(packing)[1]);
  assert.match(shader, new RegExp('#define uMetal \\(C\\.u->' + scalars[slot] + '\\.xy\\)'));
});

test('#2640: the Metal scenes are refused when the capture is not the one the table records', () => {
  const t = table();
  t.sceneCapture.sha256 = t.source.sha256;
  assert.throws(() => build(t), /different snapshots/);
});

test('#2640: every design constant is read from the skin code that runs today', () => {
  // the nightly reads these for its token comparison; a pattern left behind by a skin change makes every run incomplete
  assert.deepEqual(Object.fromEntries(Object.entries(readConstants({ proto: false })).map(([id, c]) => [id, c.skin])), {
    'key.press-hold-min-ms': 80, 'knob.px-per-detent': 26, 'knob.drag-start-px': 4, 'knob.hold-compare-ms': 260,
    'knob.detent-hysteresis': 0.56, 'time-slider.return-ms': 60000,
    'time-slider.unit-hours': '1,3,24', 'time-slider.drag-snaps-to-unit': false,
  });
});

test('#2640: a function the reference declares twice counts as declared last', () => {
  const hold = ms => 'S.tapeT=setTimeout(function(){if(S.tape)tapeRelease()},' + ms + ')', { proto } = CONSTANTS.find(c => c.id === 'time-slider.return-ms');
  assert.equal(readConstant('prototype', proto, hold(4000) + ';' + hold(60000)), 60000);
  assert.throws(() => readConstant('prototype', proto, 'nothing here'), /not found/);
});

test('#2640: key press and release times are those the reference draws, and must equal its timing table', () => {
  const src = 'var spec=m===1?[58,126,1.35]:m===2?[52,108,1.10]:m===4?[64,134,1.16]:m===-1?[72,146,1.18]:[60,120,1.28];', { press } = table().tok26;
  assert.deepEqual(strokeTimes(src, press), { dark: [58, 126], grey: [52, 108], model: [64, 134], light: [60, 120] });
  assert.throws(() => strokeTimes(src.replace('58,126', '70,90'), press), /draws dark keys with 70,90 ms but declares 58,126/);
  assert.throws(() => strokeTimes('', press), /pattern not found/);
});

test('#2640: the reference declares no CAST89; one that declares it again is not read in silence', () => {
  const page = shadows => 'window.TOK26={"lamp":{"on":40}}</script>float light89(vec2 n){return smoothstep(-.10,.96,facing89(n));}'
    + 'const float WALL89=2.4, SEAL89=.8, PRINT89=2.8;const float ' + shadows + ';const float LIP89=1.85;';
  const read = readProtoParams(page('SLOT89=2., DEPTH89=3.'));
  assert.deepEqual(read.light89, { sunLo: -0.1, sunHi: 0.96, slot: 2, depth: 3, lip: 1.85 });
  assert.equal(JSON.parse(refreshDeclared(table(), page('SLOT89=2., DEPTH89=3.'))).light89.cast, table().light89.cast, 'the declared cast is kept');
  assert.throws(() => readProtoParams(page('CAST89=3.32, SLOT89=2., DEPTH89=3.')), /prototype pattern not found: SLOT89/);
});

test('D833: the sections the shell needs are in the table and in both languages', () => {
  const t = table(), out = build(t);
  assert.deepEqual(Object.keys(t.tok26.wgHide).sort(), ['arrival', 'collapse', 'dwell', 'eventMs', 'leave', 'reveal', 'slackPt', 'slidePt', 'sliverPt', 'wakePt']);
  for (const key of ['light89', 'lcdEdge', 'knobAddendum', 'wgHide']) {
    assert.ok(out.ts.includes(key), 'TS lacks ' + key);
    assert.ok(out.swift.includes(key.charAt(0).toUpperCase() + key.slice(1)), 'Swift lacks ' + key);
  }
  assert.ok(Object.keys(t.themes).includes('silver') && Object.keys(t.themes).includes('black'));
});

test('D833: section 16 LCD edge: the contour widths add up and the corner radii step inward', () => {
  const e = table().lcdEdge;
  assert.equal(Math.round((e.wall + e.seal + e.print) * 1000) / 1000, e.total);
  assert.equal(e.total, 6);
  assert.equal(e.radii.length, 4);
  for (let i = 1; i < e.radii.length; i++) assert.ok(e.radii[i] < e.radii[i - 1]);
});

test('D833: knob addendum: the tune-on-device values are listed and exist', () => {
  const t = table(), k = t.knobAddendum;
  assert.ok(t.knobAddendum.tuneOnDevice.length > 0);
  for (const name of k.tuneOnDevice) assert.ok(name in k.values, 'unknown tuned value ' + name);
  assert.equal(k.values.detentDeg, 60);
  assert.equal(k.values.changeAtDetents, 0.56);
  assert.equal(k.values.backAtDetents, 0.44);
});

test('D833: the table records the sha256 of the frozen prototype, which is not in the repository', () => {
  const src = JSON.parse(readFileSync(resolve(here, '../fidelity/snapshot/source.json'), 'utf8'));
  // #2640: source.json is the approved reference; its parameterTable records what the table was read from (reference.mjs says when it may lag).
  assert.deepEqual(recordedHashProblems(table(), src), []);
  assert.equal(table().source.sha256, src.sha256, 'regenerate the table from the approved reference');
  assert.match(table().source.sha256, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(table()).includes('<html'));
});

// The approved file in TE_PROTO_DIR (hash checked), else the local snapshot. A directory that does not give the approved file fails, never skips.
const prototype = () => {
  if (!process.env[DIR_ENV]) return assertApproved(SNAPSHOT);
  const found = resolvePrototype(readReference(), process.env[DIR_ENV]);
  assert.ok(!found.problem, found.problem?.message);
  return found.path;
};
const skip = process.env[DIR_ENV] || existsSync(SNAPSHOT) ? false : 'no prototype (set TE_PROTO_DIR)';
test('D833: the declared sections equal the prototype (timing table, light89, section 16)', { skip }, () => {
  const src = readFileSync(prototype(), 'utf8');
  assert.equal(createHash('sha256').update(src).digest('hex'), table().source.sha256);
  const p = readProtoParams(src), t = table();
  assert.deepEqual(t.tok26, p.tok26);
  assert.deepEqual(t.light89, { ...p.light89, cast: t.light89.cast }); // cast is declared: v5 has no CAST89
  for (const k of ['wall', 'seal', 'print']) assert.equal(t.lcdEdge[k], p.lcdEdge[k]);
});

test('D833: reading the prototype twice gives byte-identical table text', { skip }, () => {
  const src = readFileSync(prototype(), 'utf8');
  assert.equal(refreshDeclared(table(), src), refreshDeclared(table(), src));
  assert.equal(refreshDeclared(table(), src), readFileSync(TABLE_FILE, 'utf8'));
});

test('D833: the declared sections carry the sha256 of the prototype they were read from, and it is the table source', () => {
  const x = table();
  assert.match(x.declared.sha256, /^[0-9a-f]{64}$/);
  assert.equal(x.declared.sha256, x.source.sha256, 'measured tokens and declared parameters come from different prototypes: run npm run fidelity:params');
});

test('D833: refreshing declared sections from another snapshot updates them and the stamp together', { skip }, () => {
  const src = readFileSync(prototype(), 'utf8').replace('lamp:{on:40,', 'lamp:{on:47,');
  const out = JSON.parse(refreshDeclared(table(), src));
  assert.equal(out.tok26.lamp.on, 47);
  assert.equal(out.declared.sha256, createHash('sha256').update(src).digest('hex'));
});

test('D833: every dagger-marked knob value is listed for device tuning, in both generated languages', () => {
  const t = table(), out = build(t);
  for (const k of ['changeAtDetents', 'grabInnerPt', 'dragStartPt', 'abHoldMs', 'snapMs', 'stopOutDeg', 'stopOutPt', 'wheelFirstPt', 'wheelNextPt', 'wheelGapMs']) {
    assert.ok(t.knobAddendum.tuneOnDevice.includes(k), k);
    assert.ok(out.ts.includes('"' + k + '"') && out.swift.includes('"' + k + '"'), k + ' missing from generated output');
  }
});
