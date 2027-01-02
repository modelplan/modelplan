// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { teEdgeFixture, edgeClock } from '../te-edge-fixture.mjs';
import { withEffortComparisons } from '../te-comparison-fixture.mjs';
import { readCaptures } from '../../../../scripts/design-captures-plan.mjs';

linkCompiledStudy();
const src = '../../../cockpit/.tmp/compiled/src/';
const { createModelsPage } = await import(src + 'skins/te/pages/models.js');
const { quotaRows, modelKeys } = await import(src + 'skins/te/quota.js');
const { teLaunchWords } = await import(src + 'strings/te/launch.js');
const harness = readFileSync(new URL('../../../native/tools/ci/design-capture-pilot/DesignCapture4273.swift', import.meta.url), 'utf8');

function flightData(pick, change, scenario = 'models-nine') {
  const data = teEdgeFixture(scenario);
  const { publishedModels, recentSessions } = data.details;
  change(publishedModels, recentSessions);
  withEffortComparisons(data);
  const now = Date.parse(edgeClock);
  const rows = quotaRows(data, now);
  const chartModels = modelKeys(data, rows, '30d', now, true, true, true, false, true);
  const c = { screenPage: 3, preview: null, range: '30d', detected: [], chartModels,
    models: chartModels.filter(key => !key.unused), appearance: { locale: 'en' }, text: id => id };
  const page = createModelsPage();
  page.onReselect();
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  globalThis.window = {};
  try {
    const view = page.render(c, { ...c, model: { data }, rows, now, form: 'deck',
      modelKey: chartModels.find(key => key.model.id === pick) });
    const flight = window.flightData();
    page.onLeave();
    assert.equal(window.flightData, undefined);
    return { flight, header: view.header('') };
  } finally {
    delete globalThis.document;
    delete globalThis.window;
  }
}

test('flightData uses the selected tier for both axes, including a non-dollar reference', () => {
  const { flight } = flightData('comparison-1', models => {
    models[1].efforts[1].time = 60;
    models[2].efforts[1].time = 15;
    models[3].efforts[1].time = 180;
  });
  const row = id => flight.models.find(model => model.id === 'comparison-' + id);
  assert.deepEqual([row(1).cost, row(1).time], [1, 1]);
  assert.deepEqual([row(2).cost, 1 / row(2).time], [1.5, 4]);
  assert.deepEqual([row(3).cost, row(3).time], [2, 3]);
});

test('a missing reference time uses the fastest plotted time and keeps the missing value', () => {
  const { flight } = flightData('comparison-1', models => { models[1].efforts[1].time = null; });
  const pick = flight.models.find(row => row.id === 'comparison-1');
  assert.equal(pick.time, null);
  assert.equal(pick.cost, 1);
  assert.equal(flight.models.find(row => row.id === 'comparison-0').time, 30 / 24);
});

test('a selected flying model past the ninth place keeps its reference rocket', () => {
  const { flight } = flightData('comparison-9', () => {}, 'models-flight');
  const pick = flight.models.find(row => row.id === 'comparison-9');
  assert.deepEqual([pick.cost, pick.time], [1, 1]);
  assert.equal(flight.models.length, 9);
});

test('the settled count uses the Deck total before filtering and the actual hulls', async () => {
  const { flight, header } = flightData('comparison-1', () => {}, 'models-flight');
  assert.match(header, /data-role="te-model-count">[^<]*11/);
  assert.equal(flight.total, 11);
  assert.equal(flight.models.length, 9);
  assert.ok(flight.models.every(row => row.id !== 'comparison-10' && row.id !== 'comparison-11'));
  assert.equal(new Set(flight.models.map(row => row.maker)).size, 9);
  for (const [language, expected] of [['en', '9 of 11 models shown'], ['zh', '显示 11 个模型中的 9 个']]) {
    const { frames, notice, pointer, launch } = await page(false, { ...flight, language });
    assert.equal(notice.hidden, true);
    for (const time of [100, 3100]) frames.shift()(time);
    pointer('down', 100);
    assert.equal(notice.hidden, false);
    assert.equal(notice.textContent, expected);
    launch.back();
    assert.equal(notice.hidden, true);
  }
});

test('the hosted launch and community dial studies declare every finish and locale', () => {
  const { scenarios } = readCaptures();
  for (const [id, names] of [
    ['4126-te-launch-flight', ['flight-ignition', 'flight-climb', 'flight-over', 'flight-rest',
      'flight-return', 'flight-makers', 'flight-partial']],
    ['4126-te-community-dial', ['community-dial']],
  ]) {
    const scene = scenarios[id];
    assert.ok(scene.npmBuild);
    const pictures = names.flatMap(name => ['silver', 'black'].flatMap(finish =>
      ['en-US', 'zh-CN'].map(locale => `${name}-${finish}-${locale}.png`)));
    assert.deepEqual(scene.outputs.slice().sort(), ['manifest.json', ...pictures].sort());
  }
});

test('the dial builds its community manifest before opening it on an official-only pictures runner', () => {
  const dial = harness.slice(harness.indexOf('func testHostedDesignCapture4126CommunityDial()'),
    harness.indexOf('private func communityDial('));
  assert.match(dial, /process\.arguments = \["node", root\.appendingPathComponent\("desktop\/cockpit\/build\.mjs"\)\.path\]/);
  assert.match(dial, /try process\.run\(\)[\s\S]*process\.waitUntilExit\(\)[\s\S]*process\.terminationStatus == 0[\s\S]*\.tmp\/community[\s\S]*bundle-manifest\.json/);
});

test('both hosted flights wait for the same live renderer before stepping the film', () => {
  const film = harness.slice(harness.indexOf('private func flightPictures('), harness.indexOf('private func launchPictures('));
  assert.match(film, /g1Wait\("the flight renderer[^\n]*\n\s*mount\.launch\.flight === flight && flight\.renderer != nil/);
  assert.match(film, /XCTUnwrap\(flight\.renderer\)[\s\S]*window\.flightPending\(\)[\s\S]*window\.flightStep\(time\)/);
  assert.match(film, /try await waitForFrame\(8_300\)[\s\S]*window\.flightStep\(8300\)/);
});

// Exercise the whole page adapter with a deterministic browser clock. The mock
// behaves like the supplied module, including its perpetual rest frame request.
async function page(reducedMotion = false, options = {}, clock) {
  const source = readFileSync(new URL('../../../cockpit/web/flight.js', import.meta.url), 'utf8');
  const events = [], frames = [], handlers = {};
  const button = { style: {}, hidden: true, offsetWidth: 80 };
  const notice = { hidden: true };
  let settled, returned;
  const window = {
    webkit: { messageHandlers: { flight: { postMessage: value => events.push(value) } } },
    addEventListener(type, listener) { handlers[type] = listener; },
    requestAnimationFrame(callback) { return frames.push(callback); },
  };
  const loop = time => time >= 6200 ? settled() : window.requestAnimationFrame(loop);
  const renderer = {
    onSettled(fn) { settled = fn; }, onReturned(fn) { returned = fn; },
    rocketBoxes: () => (options.models ?? [{}]).filter(model => model.time !== null)
      .map(() => ({ x: 500, y: 220, w: 50, h: 80 })),
    ignite() { if (reducedMotion) settled(); else loop(); },
    skip() { settled(); loop(); },
    back() { window.requestAnimationFrame(returned); },
    dispose() { events.push('disposed'); },
  };
  const document = {
    baseURI: 'https://example.invalid/', fonts: {}, body: { setPointerCapture() {} }, documentElement: {},
    querySelector: name => name === 'button' ? button : name === 'output' ? notice : { addEventListener() {} },
  };
  if (clock) vm.runInNewContext(clock, { window });
  vm.runInNewContext(source.replace(/^import .*$/gm, ''), {
    createLaunchFlight: options => { renderer.options = options; return renderer; },
    window, document, URL, innerWidth: 1440, innerHeight: 900, devicePixelRatio: 2,
    teLaunchWords,
  });
  await window.launch.prepare({ language: reducedMotion ? 'zh' : 'en', reducedMotion, ...options });
  window.launch.ignite();
  const pointer = (type, x, y = 400) => handlers['pointer' + type]({ pointerId: 1, button: 0, clientX: x, clientY: y });
  return { events, frames, button, notice, pointer, launch: window.launch, renderer, window };
}

test('the hosted clock holds the film across presentation frames and stops at rest', async () => {
  const clock = harness.match(/private var flightClock: String \{\s*"""([\s\S]*?)"""/)[1];
  const { window, frames, events, launch } = await page(false, {}, clock);
  const step = async time => {
    assert.ok(window.flightPending());
    const drawn = window.flightStep(time);
    frames.shift()(time + 16);
    frames.shift()(time + 32);
    assert.equal(await drawn, true);
    assert.equal(frames.length, 0);
  };
  for (const time of [0, 1000, 2000, 3000, 3060, 3950, 5550]) await step(time);
  assert.deepEqual(events, ['loaded', '3', '2', '1', '0']);
  await step(6200);
  assert.equal(events.at(-1), 'settled');
  assert.equal(window.flightPending(), false);
  launch.back();
  await step(7000);
  assert.equal(events.at(-1), 'returned');
});

test('flight passes the display scale to the renderer', async () => {
  const { renderer } = await page();
  assert.equal(renderer.options.scale, 2);
});

test('a complete fleet needs no count on the settled chart', async () => {
  const { notice } = await page(true, { total: 1 });
  assert.equal(notice.hidden, true);
});

test('the settled notice excludes a row without a hull even below the nine-model limit', async () => {
  const { notice } = await page(true, { language: 'en', total: 2, models: [{ time: 1 }, { time: null }] });
  assert.equal(notice.textContent, '1 of 2 models shown');
});

test('the App flight keeps the approved duration spacing and feathers the trail', async () => {
  const { deckFlight } = await import('../../../cockpit/flight-build.mjs');
  const source = readFileSync(new URL('../../../official-visuals/runtime/launch-flight/launch-flight.js', import.meta.url), 'utf8');
  const app = deckFlight(source);
  const { bd, ld, P0 } = await import('data:text/javascript;base64,' + Buffer.from(app + '\nexport {bd,ld,P0};').toString('base64'));
  const { flight } = flightData('comparison-1', models => {
    models[1].efforts[1].time = 60;
    models[2].efforts[1].time = 15;
    models[3].efforts[1].time = 180;
  });
  const rows = bd(flight.models).filter(row => row.flies);
  const { time } = ld(rows, 1);
  assert.equal(time.length, 5);
  assert.equal(new Set(time.map(([position]) => position)).size, 5);
  assert.ok(time.every(([position]) => position > 0 && position < 1));
  assert.ok(rows.every(row => row.pad.v > 0 && row.pad.v < 1));
  const lines = time => ld([{ ability: 50, ratio: 1, time }], 1).grid.time;
  assert.equal(lines(.5).length, 16);
  assert.ok(lines(3).length <= 18);
  assert.match(app, /float a=\(glow\+smoke\)\*k\*pow\(vR,1\.4\)\*smoothstep\(0\.,\.\d+,vR\)/);
  assert.match(app, /vR=dot\(normalize/);
  assert.match(P0('void main(){ float a=vR; }'), /clamp\(abs\(vR\),0\.,1\.\)/);
});

test('a second press cancels the countdown', async () => {
  const { frames, events, pointer } = await page();
  frames.shift()(100);
  pointer('down', 100);
  assert.deepEqual(events, ['loaded', '3', 'cancel']);
});

test('one clock, skip, stationary rest, drag reversal and the exact margin', async () => {
  const { frames, events, button, pointer, launch } = await page();
  for (const t of [500, 1499, 1500, 2500, 3500]) frames.shift()(t);
  pointer('down', 100);
  assert.deepEqual(events, ['loaded', '3', '2', '1', '0', 'settled']);
  assert.equal(button.textContent, 'Return');
  frames.splice(0).forEach(frame => frame(3600));
  assert.equal(frames.length, 0);
  pointer('down', 46); pointer('up', 46);
  pointer('down', 45); pointer('move', 50); pointer('up', 45);
  assert.equal(events.at(-1), 'settled');
  pointer('down', 45); pointer('up', 49);
  assert.equal(events.at(-1), 'back');
  launch.back();
  frames.shift()(3700);
  launch.dispose();
  assert.deepEqual(events.slice(-2), ['returned', 'disposed']);
});

test('Reduce Motion bypasses the count and exposes the localized way back', async () => {
  const { events, button } = await page(true);
  assert.equal(button.hidden, false);
  assert.equal(button.textContent, '返回');
  button.onclick();
  assert.deepEqual(events, ['loaded', '0', 'settled', 'back']);
});
