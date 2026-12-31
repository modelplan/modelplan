// SPDX-License-Identifier: MIT
// #2640: one pinned prototype. A wrong hash fails, old values carrying the new hash fail, a missing comparison is incomplete and
// a planned difference does not fail (the nightly side of the last two is in te-audit-nightly.test.mjs). No browser and no prototype: the
// tests use their own stand-in files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TABLE_FILE } from '../../../shared/te/params/generate.mjs';
import { REFERENCE_FILE, assertApproved, readReference, recordTable, recordedHashProblems, resolvePrototype, valuesDigest } from '../fidelity/reference.mjs';
import { classify, differences, fidelityVerdict, loadPlanned, validatePlanned } from '../fidelity/classify.mjs';
import { PARTS, assertFullSize, dragArea, locate } from '../fidelity/harness.mjs';
import { MEASURE } from '../fidelity/tokens-lib.mjs';
import { renderHTML, renderMarkdown } from '../fidelity/report.mjs';

const root = fileURLToPath(new URL('../../../../', import.meta.url));
const table = () => JSON.parse(readFileSync(TABLE_FILE, 'utf8'));
const temp = () => mkdtempSync(resolve(tmpdir(), 'te-ref-'));
const sha = text => createHash('sha256').update(text).digest('hex');
const node = (script, ...args) => spawnSync('node', [resolve(root, script), ...args], { encoding: 'utf8', env: { ...process.env, TE_PROTO_DIR: '' } });

test('#2640: source.json names prototype v5 by version, file name, sha256 and pinning issue, without a local path', () => {
  const ref = readReference();
  assert.deepEqual([ref.version, ref.file, ref.sha256, ref.issue], [5, 'd26-final-v5.html', '722465b733c294c980ae1feef9f04b6b088868f42314ceaf22cefddb7597645a', 2640]);
  assert.ok(!/[\\/]/.test(readFileSync(REFERENCE_FILE, 'utf8')), 'no path of any kind');
  const bad = resolve(temp(), 'source.json');
  for (const change of [{ file: '/somewhere/d26-final-v5.html' }, { from: 'x' }, { sha256: 'abc' }]) {
    writeFileSync(bad, JSON.stringify({ ...ref, ...change }));
    assert.throws(() => readReference(bad), /pinned prototype/);
  }
});

test('#2640: a wrong hash fails, in the resolver and in the snapshot, diff and lamp capture tools', () => {
  const ref = readReference(), dir = temp(), file = resolve(dir, ref.file);
  writeFileSync(file, 'not the approved page');
  assert.equal(resolvePrototype(ref, dir).problem.code, 'wrong-hash');
  assert.equal(resolvePrototype(ref, file).problem.code, 'wrong-hash');
  assert.throws(() => assertApproved(file), /wrong hash/);
  const snapshot = resolve(root, 'desktop/tests/cockpit/fidelity/snapshot/d26-proto.html');
  const before = existsSync(snapshot) ? sha(readFileSync(snapshot)) : null;
  for (const [script, args] of [['desktop/tests/cockpit/fidelity/snapshot.mjs', [dir]], ['desktop/cockpit/tools/te-proto-diff.mjs', ['--proto', file, '--no-build']],
    ['desktop/native/ModelPlanTEShell/tools/capture-lamps.mjs', [file, resolve(dir, 'out')]]]) {
    const r = node(script, ...args);
    assert.equal(r.status, 1, script + ': ' + r.stdout + r.stderr);
    assert.match(r.stderr, /wrong hash/, script);
  }
  assert.equal(existsSync(snapshot) ? sha(readFileSync(snapshot)) : null, before, 'a refused file is never copied');
});

test('#2640: only the approved bytes resolve; no directory and no file are told apart', () => {
  const dir = temp(), ref = { ...readReference(), file: 'page.html', sha256: sha('approved') };
  assert.equal(resolvePrototype(ref, '').problem.code, 'no-directory');
  assert.equal(resolvePrototype(ref, dir).problem.code, 'not-found');
  writeFileSync(resolve(dir, 'page.html'), 'approved');
  assert.equal(resolvePrototype(ref, dir).path, resolve(dir, 'page.html'));
  const r = node('desktop/tests/cockpit/fidelity/snapshot.mjs');
  assert.equal(r.status, 3, r.stderr);
});

test('#2640: the recorded hashes of the parameter table hold against the reference', () => {
  assert.deepEqual(recordedHashProblems(table(), readReference()), []);
  // the values read from version 2, and those read from the older look inside the version 5 file, stay listed as void
  assert.deepEqual(readReference().voidValuesSha256, ['d85864635affd51daab8228adb631785c9256040df3ea699b23484d7b6739afb', 'bdb5cabfe959677134d82c8b5c63b2bcf1fc52120fa5e554ccd43ee65d56ae5a']);
});

test('#2640: old values carrying the new hash fail', () => {
  const old = table(), ref = { ...readReference(), voidValuesSha256: [valuesDigest(old)] };
  old.source.sha256 = old.declared.sha256 = ref.sha256;
  assert.ok(recordedHashProblems(old, ref).length, 'the hash alone was changed');
  const forced = { ...ref, parameterTable: { sha256: ref.sha256, valuesSha256: valuesDigest(old) } };
  assert.match(recordedHashProblems(old, forced).join('\n'), /values are void/, 'the record was changed with it');
  const fresh = structuredClone(old);
  fresh.tok26.lamp.on += 1;
  assert.match(recordedHashProblems(fresh, forced).join('\n'), /differ from the recorded extraction/, 'a value edited by hand');
  assert.deepEqual(recordedHashProblems(fresh, { ...ref, parameterTable: { sha256: ref.sha256, valuesSha256: valuesDigest(fresh) } }), []);
});

test('#2640: the parameter table is read from v5 in the look the page opens with, and void values fail under its hash', () => {
  const ref = readReference(), t = table();
  assert.equal(t.source.sha256, ref.sha256);
  assert.equal(t.declared.sha256, ref.sha256);
  assert.equal(ref.parameterTable.sha256, ref.sha256);
  assert.ok(!ref.voidValuesSha256.includes(valuesDigest(t)));
  // d26 prints the wordmark in these colours; the older look in the same file has 43 44 45 and 185 187 190
  assert.deepEqual(['silver', 'black'].map(theme => t.themes[theme].wordmark.style.color), ['rgb(65, 66, 68)', 'rgb(201, 203, 206)']);
  assert.equal(t.constants['time-slider.return-ms'].proto, 60000);
  assert.ok(!('knob.centre-press-radius-px' in t.constants), 'the whole knob returns to the current effort: there is no radius');
  const KIND = { 'key-sub': 'dark', 'key-page': 'light', 'key-model': 'model' };
  for (const [theme, parts] of Object.entries(t.themes)) for (const [id, part] of Object.entries(parts).filter(([id]) => id.startsWith('key-') && !id.startsWith('key-range-'))) {
    const [down, up] = t.tok26.press[KIND[id.split('-').slice(0, 2).join('-')] ?? 'grey'];
    assert.deepEqual([part.pressed.transitionMs, part.style.transitionMs], [String(down), String(up)], theme + ' ' + id);
  }
  for (const id of ['knob', 'screen', 'key-all']) assert.ok(!('boxShadow' in t.themes.silver[id].style), id + ': its surface is drawn on a canvas, a computed style of it is not a design value');
  // one void value brought back is caught by the recorded digest
  t.themes.silver.wordmark.style.color = 'rgb(43, 44, 45)';
  assert.match(recordedHashProblems(t, ref).join('\n'), /differ from the recorded extraction/);
  assert.match(recordedHashProblems(t, { ...ref, parameterTable: { sha256: ref.sha256, valuesSha256: valuesDigest(t) }, voidValuesSha256: [...ref.voidValuesSha256, valuesDigest(t)] }).join('\n'), /values are void/);
});

test('#2640: a change to the parameter table alone runs the hash checks in CI, on a PR and in the queue', () => {
  const workflow = readFileSync(resolve(root, '.github/workflows/u11-cockpit.yml'), 'utf8');
  const changed = 'desktop/shared/te/params/params.json';
  assert.match(changed, new RegExp(/QUEUE_PATHS: (.+)$/m.exec(workflow)[1]));
  // #3336: no push run. A paths filter on pull_request would decide before QUEUE_PATHS does, so there must be none.
  assert.doesNotMatch(/^  pull_request:\n((?:    .*\n)+)/m.exec(workflow)[1], /paths/);
});

test('#2640: a table behind the reference may only hold the void values it was recorded with', () => {
  const t = table(), other = 'a'.repeat(64);
  t.source.sha256 = t.declared.sha256 = other;
  const ref = { ...readReference(), parameterTable: { sha256: other, valuesSha256: valuesDigest(t) }, voidValuesSha256: [] };
  assert.match(recordedHashProblems(t, ref).join('\n'), /behind the pinned prototype/);
});

test('#2640: the extraction tools record the table only when it was read from the pinned prototype', () => {
  const file = resolve(temp(), 'source.json');
  copyFileSync(REFERENCE_FILE, file);
  const t = table(), ref = readReference(file);
  t.source.sha256 = 'b'.repeat(64);
  assert.throws(() => recordTable(t, file), /not read from the pinned prototype/);
  t.source.sha256 = t.declared.sha256 = ref.sha256;
  t.tok26.lamp.on += 1;
  recordTable(t, file);
  assert.deepEqual(recordedHashProblems(t, readReference(file)), []);
});

test('#2640: no path or version of an older prototype is left in tests, tools or the parameter table', () => {
  const r = spawnSync('git', ['-C', root, 'grep', '-n', '-E', 'd[0-9]{2}-final(-v[1-4])?\\.html|d[0-9]{2}-final-v[1-4]|te-final-[0-9]{4}|d14-proto|exchange/te-',
    '--', 'desktop', 'scripts', ':!desktop/official-visuals', ':!desktop/tests/cockpit/unit/te-reference.test.mjs'], { encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
});

test('#2640: a part outside the viewport fails the comparison instead of passing for a part that does not react', async () => {
  const side = box => ({ kind: 'proto', root: '#r', page: { viewportSize: () => ({ width: 1000, height: 900 }), evaluate: async () => ({ found: true, abs: box, root: box }) } });
  await assert.rejects(locate(side({ x: 980, y: 100, w: 76, h: 40 }), 'key-sub-2'), /key-sub-2 is outside the viewport/);
  await assert.rejects(locate(side({ x: 100, y: 920, w: 76, h: 40 }), 'key-sub-2'), /outside the viewport/);
  assert.equal((await locate(side({ x: 900, y: 100, w: 76, h: 40 }), 'key-sub-2')).found, true);
});

test('#2640, #4207: the prototype retains its measured range labels and the Deck uses the approved inks', () => {
  const t = table(), print = t.deckPrint;
  for (const theme of ['silver', 'black']) for (const [index, range] of ['today', '7d', '30d'].entries()) {
    const { box, style, pressed } = t.themes[theme]['key-range-' + range], on = range === '7d', name = theme + ' ' + range;
    assert.deepEqual(box, { x: print.rangeFirst + index * print.rangePitch - 40, y: 20, w: print.rangePitch, h: 24 }, name);
    const prototypeInk = on ? print.white : theme === 'silver' ? [74, 75, 77] : [193, 195, 198];
    assert.deepEqual([style.color, style.fontSize, style.fontWeight], ['rgb(' + prototypeInk.join(', ') + ')', print.rangeSize + 'px', on ? '600' : '500'], name);
    assert.ok(!pressed && !('transitionMs' in style), name + ': the switch slides, it is not pressed like a key');
  }
  assert.deepEqual([print.silver.range, print.silver.tier], [[54, 55, 58], [54, 55, 58]]);
  assert.deepEqual(print.black.range, [160, 162, 166]);
  assert.deepEqual(print.silver.rangeSelected, [26, 26, 26]);
  assert.deepEqual(print.black.rangeSelected, [255, 255, 255]);
  assert.deepEqual(print.silver.rangeContrast, print.silver.rangeSelected);
  assert.deepEqual(print.black.rangeContrast, [201, 203, 206]);
});

test('#2640: a part mapped to an element the page does not show fails the measuring step', () => {
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle };
  const measure = (visibility, width = 76) => {
    const el = { visibility, getBoundingClientRect: () => ({ x: 188, y: 20, width, height: 24 }) };
    const root = { getBoundingClientRect: () => ({ x: 0, y: 0 }), querySelectorAll: () => [el] };
    globalThis.document = { querySelector: () => root, getAnimations: () => [] };
    globalThis.getComputedStyle = node => ({ visibility: node.visibility, transitionDuration: '0s', transitionTimingFunction: 'ease', color: 'rgb(244, 244, 240)' });
    return MEASURE({ root: '#deck', spec: { sel: '.k7', nth: 0 }, id: 'key-range-today', props: ['color'], kind: 'proto', key: false });
  };
  try {
    assert.deepEqual(measure('visible'), { box: { x: 188, y: 20, w: 76, h: 24 }, style: { color: 'rgb(244, 244, 240)' } });
    assert.throws(() => measure('hidden'), /key-range-today is mapped to an element that is not shown \(visibility: hidden\)/);
    assert.throws(() => measure('visible', 0), /not shown \(no box\)/);
  } finally { Object.assign(globalThis, saved); }
});

test('#2640: the box of the time strip is the page\'s own drag area, and a mapped region the page does not confirm fails', async () => {
  const { region: [x, y, w, h] } = PARTS.parts.find(part => part.id === 'time-slider').proto;
  for (const theme of ['silver', 'black']) assert.deepEqual(table().themes[theme]['time-slider'].box, { x, y, w, h });
  // a page whose drag area is [left, right) x [top, bottom), with the Deck at 100, 50
  const side = ([left, top, right, bottom]) => {
    let at;
    const inside = () => at[0] >= 100 + left && at[0] < 100 + right && at[1] >= 50 + top && at[1] < 50 + bottom;
    return { kind: 'proto', root: '#deck', page: { viewportSize: () => ({ width: 1680, height: 1000 }), mouse: { move: async (px, py) => { at = [px, py]; } },
      evaluate: async (fn, arg) => Array.isArray(arg) ? inside() : { found: true, root: { x: 100, y: 50, w: 580, h: 528 } } } };
  };
  assert.deepEqual(await dragArea(side([x, y, x + w, y + h]), 'time-slider'), { x, y, w, h });
  await assert.rejects(dragArea(side([x + 4, y, x + w, y + h]), 'time-slider'), /the page offers the drag of time-slider at 216,/);
  await assert.rejects(dragArea(side([0, 0, 10, 10]), 'time-slider'), /offers no drag in the middle/);
});

test('#2640: the reference is measured at full size only', async () => {
  const page = zoom => ({ evaluate: async () => zoom });
  await assertFullSize(page('1'));
  await assert.rejects(assertFullSize(page('0.978125')), /runs at zoom 0.978125/);
});

test('#2640: the known differences hold no value the reference does not have', () => {
  const { known, snapshot } = JSON.parse(readFileSync(resolve(root, 'desktop/tests/cockpit/fidelity/known-mismatches.json'), 'utf8'));
  assert.equal(snapshot, readReference().sha256);
  assert.deepEqual(known.filter(e => ['transitionMs', 'transitionEasing', 'boxShadow', 'backgroundColor'].includes(e.prop) || ['time-slider.return-ms', 'knob.centre-press-radius-px'].includes(e.part)), []);
});

const reportOf = extra => ({ meta: { snapshot: 'abcabcabcabc', tokensMatchSnapshot: true }, errors: [], missing: [], gaps: [],
  scenarios: [{ id: 's1', rows: [{ scenario: 's1', step: 'down', aspect: 'pressed key-all', proto: 'pressed', skin: 'up' }],
    frames: [{ t: 40, crop: 'knob', over: true, ratio: 0.1 }, { t: 80, crop: 'knob', over: false, ratio: 0 }] }],
  tokens: [{ theme: 'silver', part: 'knob', kind: 'box', prop: 'w', proto: 76, impl: 72 }], ...extra });
const PLANNED = [
  { issue: 2635, section: 'trace', scenario: 's1', step: 'down', aspect: 'pressed key-all', proto: 'pressed', skin: 'up' },
  { issue: 2597, section: 'token', theme: 'silver', part: 'knob', kind: 'box', prop: 'w', proto: 76, skin: 72 },
  { issue: 2607, section: 'frame', scenario: 's1', t: 40, crop: 'knob', maxRatio: 0.1 },
];
const OPTIONS = { wanted: ['s1'], approved: 'abc'.repeat(21) + 'a' };

test('#3076: both fidelity reports identify the prototype as evidence and give the review order', () => {
  const report = reportOf({ scenarios: [] });
  report.meta.frameTimes = [];
  for (const render of [renderMarkdown, renderHTML]) {
    const output = render(report);
    assert.match(output, /Prototype evidence for pages without a state table/);
    assert.match(output, /state table, approved pictures and params\.json in that order/);
  }
});

test('#2640: planned and new differences are told apart, by exact values', () => {
  const all = classify(differences(reportOf()), validatePlanned(PLANNED));
  assert.deepEqual([all.planned.map(d => d.issue), all.fresh, all.unseen], [[2635, 2597, 2607], [], []]);
  const changed = reportOf({ tokens: [{ theme: 'silver', part: 'knob', kind: 'box', prop: 'w', proto: 76, impl: 60 }] });
  changed.scenarios[0].frames[0].ratio = 0.2;
  const some = classify(differences(changed), PLANNED);
  assert.deepEqual([some.planned.length, some.fresh.map(d => d.section), some.unseen.map(e => e.issue)], [1, ['token', 'frame'], [2597, 2607]]);
});

test('#2640: a planned entry names one of the listed issues and every field of one difference', () => {
  assert.throws(() => validatePlanned([{ ...PLANNED[0], issue: 2640 }]), /not one that brings/);
  assert.throws(() => validatePlanned([{ ...PLANNED[0], skin: undefined }]), /missing field skin/);
  assert.throws(() => validatePlanned([{ ...PLANNED[0], note: 'x' }]), /unknown field note/);
  loadPlanned(resolve(root, 'desktop/tests/cockpit/fidelity/planned-differences.json'));
});

test('#2640: a missing or failed comparison makes the run incomplete; a planned difference does not', () => {
  const ok = fidelityVerdict(reportOf(), PLANNED, OPTIONS);
  assert.deepEqual([ok.complete, ok.fresh.length, ok.planned.length], [true, 0, 3]);
  const lagging = reportOf();
  lagging.meta.tokensMatchSnapshot = false;
  for (const [report, why] of [[null, /no report/], [reportOf({ errors: ['s1: broke'] }), /s1: broke/], [reportOf({ missing: ['frames not compared'] }), /frames/],
    [reportOf({ scenarios: [] }), /scenario not compared: s1/], [lagging, /design tokens not compared/],
    [reportOf({ meta: { snapshot: 'ffffffffffff', tokensMatchSnapshot: true } }), /another snapshot/]]) {
    const verdict = fidelityVerdict(report, PLANNED, OPTIONS);
    assert.equal(verdict.complete, false, String(why));
    assert.match(verdict.reasons.join('\n'), why);
  }
});
