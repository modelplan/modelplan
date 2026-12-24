#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// TE fidelity run (D815): the six scenarios on the prototype snapshot and on the built TE skin, a state-trace comparison, fixed virtual-clock
// frames (0/40/80/160 ms after the marked step) with a pixel diff, the design-token mismatches, and a markdown + HTML report.
//   /home/dev/.local/bin/heavy --exclusive node desktop/tests/cockpit/fidelity/run.mjs [--out dir] [--scenarios a,b] [--theme silver|black]
//                                                                          [--no-build] [--no-frames] [--strict]
// Exit 0 once every requested comparison ran; 1 when one failed or could not be made; --strict also exits 1 on a difference that
// planned-differences.json does not name; 3 = no prototype snapshot (skip).
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import * as H from './harness.mjs';
import { FIXTURES } from './fixtures.mjs';
import { SCENARIOS, FRAME_TIMES } from './scenarios.mjs';
import { compareToTokens, loadTokens, measureParts, readConstants, sha256 } from './tokens-lib.mjs';
import { renderMarkdown, renderHTML } from './report.mjs';
import { classify, differences, loadPlanned } from './classify.mjs';

const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i >= 0 ? process.argv[i + 1] : d; };
const flag = n => process.argv.includes('--' + n);
const OUT = resolve(arg('out', resolve(H.cockpit, '.tmp/te-fidelity')));
const THEME = arg('theme', 'silver');
const wanted = arg('scenarios', '') ? arg('scenarios', '').split(',') : SCENARIOS.map(s => s.id);
const PIXEL_THRESHOLD = 24, PIXEL_TOLERANCE = 0.02;
const LEVELS = ['L', 'M', 'H', 'XH', 'MAX'];

const PIXELS = async ({ a, b, thr }) => {
  const load = s => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = 'data:image/png;base64,' + s; });
  const [x, y] = await Promise.all([load(a), load(b)]);
  const w = Math.max(x.width, y.width), h = Math.max(x.height, y.height);
  const read = im => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.drawImage(im, 0, 0); return g.getImageData(0, 0, w, h); };
  const A = read(x), B = read(y), o = document.createElement('canvas'); o.width = w; o.height = h;
  const og = o.getContext('2d'), od = og.createImageData(w, h); let n = 0;
  for (let i = 0; i < A.data.length; i += 4) {
    const d = Math.max(Math.abs(A.data[i] - B.data[i]), Math.abs(A.data[i + 1] - B.data[i + 1]), Math.abs(A.data[i + 2] - B.data[i + 2]), Math.abs(A.data[i + 3] - B.data[i + 3]));
    const hit = d > thr; if (hit) n++;
    od.data[i] = hit ? 255 : 210 + (A.data[i] >> 3); od.data[i + 1] = hit ? 0 : 210 + (A.data[i + 1] >> 3); od.data[i + 2] = hit ? 60 : 210 + (A.data[i + 2] >> 3); od.data[i + 3] = 255;
  }
  og.putImageData(od, 0, 0);
  return { diffPixels: n, total: w * h, png: o.toDataURL('image/png').split(',')[1] };
};

/** Run a scenario's steps on one side. stopAfter: index of the last step to run (frames); returns the traces by label. */
async function play(side, scenario, stopAfter = Infinity) {
  const traces = {};
  for (const [i, step] of scenario.steps.entries()) {
    if (i > stopAfter) break;
    if (step.op === 'trace') { if (stopAfter === Infinity) traces[step.label] = await H.trace(side); continue; }
    await H.perform(side, step);
  }
  return traces;
}

const lvl = t => LEVELS.indexOf(t?.view);
const word = lit => (lit ? 'lit' : 'off');
/** Rest differences are fixture noise (the two sides start from similar, not identical, data) and are listed apart; every later step is
 *  compared as a change against its own rest state, so only behaviour differences remain. */
function diffTraces(scenario, p, s) {
  const rows = [], rest = [];
  for (const id of Object.keys(p.rest.keys)) {
    const x = p.rest.keys[id], y = s.rest.keys[id];
    if (!x || !y) { if (!!x !== !!y) rest.push({ scenario: scenario.id, step: 'rest', aspect: 'key ' + id, proto: x ? 'present' : 'absent', skin: y ? 'present' : 'absent', note: '' }); continue; }
    if (x.lit !== y.lit) rest.push({ scenario: scenario.id, step: 'rest', aspect: 'lamp ' + id, proto: word(x.lit), skin: word(y.lit), note: '' });
  }
  if (p.rest.view !== s.rest.view) rest.push({ scenario: scenario.id, step: 'rest', aspect: 'effort', proto: p.rest.view, skin: s.rest.view, note: '' });
  for (const label of Object.keys(p).filter(l => l !== 'rest')) {
    const a = p[label], b = s[label];
    const synthetic = scenario.steps.some(x => x.op === 'cancel') ? 'pointercancel is synthetic here (untrusted): confirm on a real cancel (MacCI) before treating as a defect' : '';
    const add = (aspect, proto, skin, note = '') => rows.push({ scenario: scenario.id, step: label, aspect, proto, skin, note: note || (aspect.startsWith('pressed') ? synthetic : '') });
    for (const id of Object.keys(a.keys)) {
      const x = a.keys[id], y = b.keys[id], x0 = p.rest.keys[id], y0 = s.rest.keys[id];
      if (!x || !y || !x0 || !y0) continue;
      if ((x.lit !== x0.lit) !== (y.lit !== y0.lit)) add('lamp ' + id + ' (change vs rest)', word(x0.lit) + ' -> ' + word(x.lit), word(y0.lit) + ' -> ' + word(y.lit));
      if (x.pressed !== y.pressed) add('pressed ' + id, x.pressed ? 'pressed' : 'up', y.pressed ? 'pressed' : 'up');
    }
    const dP = lvl(a) - lvl(p.rest), dS = lvl(b) - lvl(s.rest);
    if (dP !== dS) add('effort change vs rest (detents)', dP, dS, 'prototype ' + p.rest.view + ' -> ' + a.view + ', skin ' + s.rest.view + ' -> ' + b.view);
    if ((a.lcd !== p.rest.lcd) !== (b.lcd !== s.rest.lcd)) add('small LCD changed vs rest', a.lcd !== p.rest.lcd, b.lcd !== s.rest.lcd, 'prototype "' + a.lcdRaw + '", skin "' + b.lcdRaw + '"');
    if ((a.tape ?? null) !== (b.tape ?? null) && (a.tape == null || b.tape == null || Math.abs(a.tape - b.tape) > 0.005)) add('time slider position (share of span)', a.tape, b.tape);
  }
  // a state scenario's rest IS the result (the fixture is the subject), so its rest differences are real rows
  if (scenario.restIsResult) { rows.unshift(...rest); rest.length = 0; }
  return { rows, rest };
}

async function main() {
  if (!existsSync(H.SNAPSHOT)) { console.log('te-fidelity: SKIP no prototype snapshot (npm run fidelity:snapshot --prefix desktop/cockpit)'); return 3; }
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: H.here, encoding: 'utf8' }).trim();
  const snapshot = sha256(H.SNAPSHOT);
  mkdirSync(resolve(OUT, 'frames'), { recursive: true });
  const env = await H.start({ build: !flag('no-build') });
  const result = { meta: { when: new Date().toISOString(), theme: THEME, revision, snapshot, frameTimes: FRAME_TIMES }, scenarios: [], tokens: [], gaps: [], errors: [], missing: [] };
  for (const id of wanted) if (!SCENARIOS.some(x => x.id === id)) result.missing.push('unknown scenario: ' + id);
  if (flag('no-frames')) result.missing.push('frames not compared (--no-frames)');
  const pixelPage = await env.browser.newPage(); await pixelPage.goto('about:blank');
  // one fresh prototype page per run: a knob preview or a held time slider left by one scenario would block the next one (the page's own state machine)
  const freshProto = async fixture => { const p = await H.protoSide(env, { theme: THEME }); await p.reset(fixture); return p; };
  try {
    for (const scenario of SCENARIOS.filter(x => wanted.includes(x.id))) {
      const fixture = FIXTURES[scenario.fixture], entry = { id: scenario.id, title: scenario.title, fixture: scenario.fixture, rows: [], rest: [], frames: [] };
      result.scenarios.push(entry);
      try {
        if (!fixture.proto) { result.gaps.push({ scenario: scenario.id, note: 'the prototype has no state for fixture ' + scenario.fixture }); continue; }
        const proto = await freshProto(fixture);
        const skin = await H.skinSide(env, fixture, { theme: THEME });
        try {
          const [p, s] = [await play(proto, scenario), await play(skin, scenario)];
          ({ rows: entry.rows, rest: entry.rest } = diffTraces(scenario, p, s));
          entry.traces = { proto: Object.fromEntries(Object.entries(p).map(([k, v]) => [k, { view: v.view, lcd: v.lcdRaw, tape: v.tape }])), skin: Object.fromEntries(Object.entries(s).map(([k, v]) => [k, { view: v.view, lcd: v.lcdRaw, tape: v.tape }])) };
        } finally { await skin.close(); await proto.page.close(); }
        const frameStep = scenario.steps.findIndex(x => x.frame);
        if (!flag('no-frames') && frameStep >= 0) {
          for (const T of FRAME_TIMES) {
            const proto2 = await freshProto(fixture);
            const skin2 = await H.skinSide(env, fixture, { theme: THEME });
            try {
              await play(proto2, scenario, frameStep); await play(skin2, scenario, frameStep);
              await H.advance(proto2, T); await H.advance(skin2, T);
              const a = await H.cropPart(proto2, scenario.frameCrop), b = await H.cropPart(skin2, scenario.frameCrop, a.size);
              const r = await pixelPage.evaluate(PIXELS, { a: a.png.toString('base64'), b: b.png.toString('base64'), thr: PIXEL_THRESHOLD });
              const base = 'frames/' + scenario.id + '-t' + T;
              writeFileSync(resolve(OUT, base + '-proto.png'), a.png); writeFileSync(resolve(OUT, base + '-skin.png'), b.png); writeFileSync(resolve(OUT, base + '-diff.png'), Buffer.from(r.png, 'base64'));
              entry.frames.push({ t: T, crop: scenario.frameCrop, diffPixels: r.diffPixels, total: r.total, ratio: r.diffPixels / r.total, over: r.diffPixels / r.total > PIXEL_TOLERANCE, images: { proto: base + '-proto.png', skin: base + '-skin.png', diff: base + '-diff.png' } });
            } finally { await skin2.close(); await proto2.page.close(); }
          }
        }
      } catch (e) { result.errors.push(scenario.id + ': ' + String(e.message).split('\n')[0]); }
    }
    // design tokens: the stored tokens against a fresh skin measurement of both finishes
    try {
      const tokens = loadTokens(), skin = {};
      result.meta.tokensMatchSnapshot = tokens.source.sha256 === sha256(H.SNAPSHOT);
      // a table read from another reference holds that reference's values: comparing against them would report old design as truth
      if (!result.meta.tokensMatchSnapshot) result.missing.push('design tokens not compared: params.json was not read from the approved reference (regenerate it)');
      else {
        for (const theme of Object.keys(tokens.themes)) { const side = await H.skinSide(env, FIXTURES.normal, { theme }); skin[theme] = await measureParts(side); await side.close(); }
        result.tokens = compareToTokens(tokens, skin, readConstants({ proto: false }));
      }
    } catch (e) { result.errors.push('tokens: ' + String(e.message).split('\n')[0]); }
  } finally { await env.close(); }
  writeFileSync(resolve(OUT, 'report.json'), JSON.stringify(result, null, 1) + '\n');
  writeFileSync(resolve(OUT, 'report.md'), renderMarkdown(result) + '\n');
  writeFileSync(resolve(OUT, 'report.html'), renderHTML(result));
  const n = result.scenarios.reduce((t, x) => t + x.rows.length, 0), f = result.scenarios.reduce((t, x) => t + x.frames.filter(y => y.over).length, 0);
  console.log('te-fidelity: ' + n + ' trace differences, ' + f + ' frames over ' + PIXEL_TOLERANCE * 100 + '%, ' + result.tokens.length + ' token mismatches, ' + result.errors.length + ' errors -> ' + OUT + '/report.md');
  for (const e of result.errors) console.error('  error: ' + e);
  for (const m of result.missing) console.error('  not compared: ' + m);
  if (result.errors.length || result.missing.length) return 1;
  return flag('strict') && classify(differences(result), loadPlanned(resolve(H.here, 'planned-differences.json'))).fresh.length ? 1 : 0;
}
process.exit(await main());
