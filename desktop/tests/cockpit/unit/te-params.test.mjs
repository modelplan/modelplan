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
  t.light89.sunLo = -0.2;
  t.lcdEdge.radii = [10, 7.6, 6.8, 4];
  const changed = build(t);
  for (const name of ['silverScene', 'blackScene']) {
    const before = JSON.parse(initial[name]);
    const after = JSON.parse(changed[name]);
    assert.equal(after.prototypeSHA256, t.sceneCapture.sha256);
    assert.deepEqual(Object.keys(after.params).sort(), Object.keys(before.params).sort());
    assert.deepEqual(after.params, { ...before.params, 'light.edge0': -0.2 });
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
    // Retain the provenance of the geometry when replacing the finish.
    assert.equal(scene.hull.deckSHA256, '47f2e3656747a82c2cfdea94b0bd0b4f11b01f54886ee7d1829e2e98aab963b5');
    assert.deepEqual(scene.uniforms.uLight, [-0.42, -0.907]);
    // The approved silver picture at 1x and 2x sets the contrast ratio for both finishes.
    assert.equal(scene.params['grain.scale1x'], 1.96 / 3.24);
    assert.equal(scene.params['grain.sigma'], theme === 'silver' ? 3.24 : 1.5);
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
  assert.equal(hull.params['edge.width'], 1);
  assert.equal(hull.params['edge.shadeWidth'], 0.8);
  assert.equal(hull.params['tick.major'], 1.1);
  assert.equal(hull.params['tick.minor'], 0.65);
  const shader = shaderText();
  for (const name of ['lampLight', 'anodised', 'outerEdge', 'mouthTurn', 'screenFrame', 'shoulder', 'partShade', 'knobRing', 'knobCap']) {
    assert.doesNotMatch(shaderFunction(shader, name), /uNight/, name + ' has no branch per finish');
  }
  assert.match(shaderFunction(shader, 'knobRing'), /abs\(n\) <= 10\. && gmod\(abs\(n\), 5\.\) < \.5/, 'five major ticks');
});

test('#4036: light is local to the window, with one lamp for the cuts, surfaces and shadows', () => {
  const shader = shaderText();
  assert.match(shader, /anodised\(C, p \/ uDevice, grain/);
  assert.match(shaderFunction(shader, 'blast'), /floor\(p \* uDpr\)/);
  assert.match(shaderFunction(shader, 'sun89'), /lampTurn\(C, C.u->light.xy\)/);
  assert.match(shaderFunction(shader, 'castShade'), /lampTurn\(C, offset\) \* height/);
  for (const name of ['outerEdge', 'shoulder', 'mouthTurn', 'knobRing', 'knobCap']) {
    assert.match(shaderFunction(shader, name), /facing89\(C, /, name);
  }
  assert.doesNotMatch(shader, /uCompactPlate|uPlateRR|uSheen\b|uSheenW|DEPTH89|\b(mill|lcd89|pocket89|keyPlateShade|blastSlopes|deckPlate|deckEdge|deckScreen)\(/);
});

test('#4036: every cast shadow follows the light direction within one degree', () => {
  const hull = JSON.parse(readFileSync(resolve(VISUALS, 'deck-scene.source.json'), 'utf8')).hull;
  const [lx, ly] = hull.uniforms.uLight.map(value => -value);
  const offsets = ['key', 'ring', 'cap', 'contact'].map(name =>
    [hull.params[`shadow.${name}.x`], hull.params[`shadow.${name}.y`]]);
  for (const finish of Object.values(hull.finishes)) offsets.push(...finish.shadow.map(([x, y]) => [x, y]));
  for (const [x, y] of offsets) {
    const angle = Math.abs(Math.atan2(x * ly - y * lx, x * lx + y * ly));
    assert.ok(angle <= Math.PI / 180, `shadow (${x}, ${y}) differs by ${angle * 180 / Math.PI} degrees`);
  }
});

test('#4036: system windows leave no separate Settings metal behind', () => {
  for (const file of ['TEWindowHostedFaces.swift', 'TEWindowMaterial.swift']) {
    assert.equal(existsSync(resolve(SHELL, file)), false, file);
  }
  assert.doesNotMatch(readFileSync(resolve(SHELL, 'TEShellRenderer.swift'), 'utf8'), /TEWindowMaterial/);
  assert.doesNotMatch(shaderText(), /TEWindowInk/);
  const frame = table().windowFrame;
  for (const field of ['plate', 'silver', 'black']) assert.ok(!Object.hasOwn(frame, field), field);
});

test('#4036: the floating rim follows the same light and transition as the cut', () => {
  const out = build(table());
  const { params, uniforms: { uLight: [x, y] } } = JSON.parse(out.silverScene);
  const gain = JSON.parse(out.aluminium.match(/rimGain: \[CGFloat\] = (\[.*\])/)[1]);
  const width = params['edge.rimTransition'], min = params['edge.rimMin'];
  assert.equal(gain.length, 4);
  for (const [i, facing] of [-y, x, y, -x].entries()) {
    const t = Math.max(0, Math.min(1, 0.5 + facing / (2 * width)));
    assert.ok(Math.abs(gain[i] - (min + (1 - min) * t ** 2 * (3 - 2 * t))) < 1e-12);
  }
});

test('#4207: both AppKit finishes pass memberwise arguments in Swift declaration order', () => {
  const { aluminium } = build(table());
  const properties = [...aluminium.matchAll(/^  public let (.+): (?:NSColor|Shadow)$/gm)]
    .flatMap(match => match[1].split(', '));
  assert.ok(properties.includes('grip'));
  for (const theme of ['silver', 'black']) {
    const initializer = aluminium.split('static let ' + theme + ' = TEAluminium(')[1].split(')\n')[0];
    const labels = [...initializer.matchAll(/\b(\w+): (?:NSColor|Shadow)\(/g)].map(match => match[1]);
    assert.deepEqual(labels, properties, theme);
  }
});

test('#4036: the compact plates, card, strip and CPU fallback share the approved Deck finish', () => {
  const out = build(table());
  const native = name => readFileSync(resolve(here, '../../../native', name), 'utf8');
  const app = 'ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';
  const window = native(app + 'TEGlanceWindow.swift'), plate = native(app + 'TEGlanceGeometry.swift');
  assert.match(native(app + 'TEGlanceFace.swift'), /static let keys = TEGlanceGeometry\.keys$/m);
  assert.match(window, /let keys = TEGlanceGeometry\.keys$/m);
  assert.match(window, /TEGlancePlate\.draw\(in: context, size: bounds\.size, finish: finish, keys: keys\)/);
  assert.match(window, /TEAluminium\.finish\(dark: finish == \.black\)\.grey/);
  assert.match(plate, /setShadow\(offset: CGSize\(width: cast.x, height: -cast.y\), blur: 2 \* cast.sigma, color: contact\)/);
  assert.match(native('ModelPlanDock/Native/DockTEStrip.swift'), /bodyColor: NSColor \{ metal.middle \}/);
  assert.match(native('ModelPlanDock/Native/DockCardView.swift'), /plate.image\(\.card,/);
  assert.match(readFileSync(resolve(SHELL, 'TECompactPlate.swift'), 'utf8'), /params: template.params\)/);
  const luminance = rgb => rgb.map(v => v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
    .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  for (const theme of ['silver', 'black']) {
    const scene = JSON.parse(out[theme + 'Scene']), u = scene.uniforms;
    assert.ok(!('surfaces' in scene) && !('compact' in scene));
    const dark = theme === 'black';
    assert.deepEqual(u.uMiddle, dark ? [48, 49, 52] : [213, 215, 217]);
    assert.equal(scene.params['fall.depth'], dark ? 6 : 0);
    assert.equal(scene.params['shadow.key.alpha'], dark ? 0.42 : 0.2);
    const fallback = out.aluminium.split('static let ' + theme + ' = ')[1].split('ambient:')[0];
    for (const [field, rgb] of Object.entries({ middle: u.uMiddle, grey: u.uGreyTop.map((v, i) => (v + u.uGreyBottom[i]) / 2) })) {
      assert.ok(fallback.includes(field + ': NSColor(srgbRed: ' + rgb[0] + ' / 255, green: ' + rgb[1] + ' / 255, blue: ' + rgb[2] + ' / 255,'), theme + ' ' + field);
    }
    assert.ok((luminance(table().deckPrint[theme].grey) + 0.05) / (luminance(u.uGreyTop) + 0.05) >= 4.5, theme);
  }
});

test('the shader reads every parameter, including both knob casts, and no retired values remain', () => {
  const shader = shaderText(), out = build(table());
  const listed = shader.split('parameterNames: [String] = [')[1].split('\n  ]')[0];
  const names = [...listed.matchAll(/^\s+"([\w.]+)",$/gm)].map(match => match[1]);
  const source = shader.split('shaderSource = #"""')[1];
  const read = new Set([...source.matchAll(/\bP\[(\d+)\]/g)].map(match => Number(match[1])));
  assert.deepEqual(read, new Set(names.keys()));
  const scale = names.indexOf('grain.scale1x');
  assert.ok(shaderFunction(shader, 'recorderScene').includes(
    'float grain = blast(C, p) * (uDpr == 1. ? P[' + scale + '] : 1.);'
  ), 'scale the common grain sample only at 1x');
  for (const name of names) assert.doesNotMatch(name, /^(pocket\.cast|cast\.|slot\.(contact|soft)|knob\.(cast|seat)|studio\.|lampMove\.)/);
  for (const [part, casts] of [['knobRing', ['cap', 'contact']], ['partShade', ['ring']], ['keyShade', ['key']]]) {
    for (const cast of casts) for (const field of ['x', 'y', 'alpha', 'sigma']) {
      const name = 'shadow.' + cast + '.' + field;
      assert.ok(shaderFunction(shader, part).includes('P[' + names.indexOf(name) + ']'), name);
    }
  }
  for (const theme of ['silver', 'black']) {
    const scene = JSON.parse(out[theme + 'Scene']);
    assert.deepEqual(Object.keys(scene.params).sort(), [...names].sort());
  }
});

test('the Metal uniform struct and Swift agree on every colour slot and the block size', () => {
  const shader = shaderText();
  const packing = readFileSync(resolve(SHELL, 'TEShellUniforms.swift'), 'utf8');
  const number = name => Number(new RegExp('static let ' + name + ' = (\\d+)').exec(packing)[1]);
  const fields = [...shader.split('struct TEUniforms {')[1].split('};')[0].matchAll(/^\s*float4 (\w+)(?:\[(\d+)\])?;/gm)];
  const colors = [...packing.split('let colors = [')[1].split(']')[0].matchAll(/"(\w+)"/g)].map(m => m[1]);
  assert.equal(colors.length, number('colorSlots'));
  assert.deepEqual(fields.filter(m => !m[2]).slice(number('scalarSlots'), -number('turnSlots')).map(m => m[1]), colors);
  assert.equal(fields.reduce((sum, field) => sum + Number(field[2] ?? 1), 0), number('scalarSlots') + number('colorSlots') + 4 * number('partSlots') + number('turnSlots'));
  assert.deepEqual(fields.slice(-number('turnSlots')).map(m => m[1]), ['turn', 'arcs']);
  const out = build(table());
  for (const key of ['silverScene', 'blackScene']) {
    const scene = JSON.parse(out[key]);
    const scalar = [...packing.matchAll(/s\("(u\w+)"/g)].map(m => m[1]).filter(n => !['uDock', 'uTrackLineOn', 'uTurn', 'uArcs'].includes(n));
    assert.deepEqual(scene.uniforms.uTrackLine, table().deckPrint[scene.theme].rangeLine);
    assert.deepEqual(Object.keys(scene.uniforms).sort(), [...scalar, ...colors, 'uB', 'uBP', 'uW', 'uWP'].sort());
    for (const name of colors) {
      assert.equal(scene.uniforms[name].length, 3);
      assert.ok(shader.includes('RGB(' + name + ')'), name + ' must be read');
    }
  }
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
  // #2640: source.json is the pinned prototype; its parameterTable records what the table was read from (reference.mjs says when it may lag).
  assert.deepEqual(recordedHashProblems(table(), src), []);
  assert.equal(table().source.sha256, src.sha256, 'regenerate the table from the pinned prototype');
  assert.match(table().source.sha256, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(table()).includes('<html'));
});

// The pinned file in TE_PROTO_DIR (hash checked), else the local snapshot. A directory that does not give the pinned file fails, never skips.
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
