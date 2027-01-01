// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the whole page adapter with a deterministic browser clock. The mock
// behaves like the supplied module, including its perpetual rest frame request.
async function page(reducedMotion = false) {
  const source = readFileSync(new URL('../../../cockpit/web/flight.js', import.meta.url), 'utf8');
  const events = [], frames = [], handlers = {};
  const button = { style: {}, hidden: true, offsetWidth: 80 };
  let settled, returned;
  const window = {
    webkit: { messageHandlers: { flight: { postMessage: value => events.push(value) } } },
    addEventListener(type, listener) { handlers[type] = listener; },
    requestAnimationFrame(callback) { return frames.push(callback); },
  };
  const loop = () => window.requestAnimationFrame(loop);
  const renderer = {
    onSettled(fn) { settled = fn; }, onReturned(fn) { returned = fn; },
    rocketBoxes: () => [{ x: 500, y: 220, w: 50, h: 80 }],
    ignite() { if (reducedMotion) settled(); else loop(); },
    skip() { settled(); loop(); },
    back() { window.requestAnimationFrame(returned); },
    dispose() { events.push('disposed'); },
  };
  const document = {
    baseURI: 'https://example.invalid/', fonts: {}, body: { setPointerCapture() {} }, documentElement: {},
    querySelector: name => name === 'button' ? button : { addEventListener() {} },
  };
  vm.runInNewContext(source.replace(/^import .*$/gm, ''), {
    createLaunchFlight: () => renderer, window, document, URL, innerWidth: 1440, innerHeight: 900,
    teLaunchWords: { en: { back: 'Return' }, 'zh-CN': { back: '返回' } },
  });
  await window.launch.prepare({ language: reducedMotion ? 'zh' : 'en', reducedMotion });
  window.launch.ignite();
  const pointer = (type, x, y = 400) => handlers['pointer' + type]({ pointerId: 1, button: 0, clientX: x, clientY: y });
  return { events, frames, button, pointer, launch: window.launch };
}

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

test('inspection stays folded and idle until requested, scopes search and restores the original fleet', () => {
  const source = readFileSync(new URL('../../../cockpit/web/flight-inspection.js', import.meta.url), 'utf8');
  const events = [], frames = [], updates = [];
  let now = 0, draws = 0;
  function element() {
    return {
      hidden: true, value: '', children: [], classList: { add() {}, remove() {} },
      setAttribute(key, value) { this[key] = value; },
      append(child) { this.children.push(child); },
      replaceChildren() { this.children = []; },
    };
  }
  const stage = element(), toggle = element(), menu = element(), search = element(), list = element();
  const reset = element(), status = element();
  menu.querySelector = selector => ({ input: search, section: list, button: reset, output: status })[selector];
  const document = {
    baseURI: 'https://example.invalid/', createElement: element,
    querySelector: selector => ({ '#inspection': stage, '#models': toggle, aside: menu })[selector],
  };
  const catalogue = Array.from({ length: 12 }, (_, index) => ({
    id: String(index), name: 'Model ' + index, developerId: 'maker',
  }));
  const models = catalogue.slice(0, 9).map(row => ({ ...row, ability: 1, time: 1, cost: 1 }));
  const context = {
    window: { addEventListener() {} }, document, URL, AbortController, cancelAnimationFrame() {},
    performance: { now: () => now }, fuelGrades: () => new Map(),
    windowModel: item => ({ ...item, sel: ['Low', 1, 1, 1], e: [] }),
    createLaunchField() {
      now += 3000;
      function draw() { draws++; inspector.schedule(draw); }
      inspector.schedule(draw);
      return { update: data => updates.push(data), setSelection() {}, dispose() {} };
    },
  };
  const create = vm.runInNewContext(source.replace(/^import .*$/gm, '').replace('export function', 'function') + '\ninspection', context);
  const inspector = create({ catalogue: catalogue.map(item => ({ ...item, efforts: [] })), models, language: 'en' },
    value => events.push(value), callback => frames.push(callback));
  inspector.show();
  assert.ok(menu.hidden && !toggle.hidden && !inspector.active());
  let focuses = 0;
  search.focus = () => { focuses++; };
  toggle.onclick();
  assert.equal(focuses, 0);
  search.onpointerdown();
  assert.equal(events.pop(), 'search');
  inspector.focusSearch();
  assert.equal(focuses, 1);
  toggle.onclick();
  inspector.focusSearch();
  assert.ok(menu.hidden);
  assert.equal(focuses, 1, 'ignore a late host reply after folding');
  toggle.onclick();
  assert.equal(list.children.length, 12);
  assert.ok(list.children[9].disabled);
  list.children[0].onclick();
  assert.equal(updates.at(-1).shown.length, 8);
  assert.equal(frames.length, 1, 'schedule after cold setup');
  now += 2000;
  frames.shift()(now);
  assert.equal(draws, 1);
  assert.equal(frames.length, 0);
  search.value = 'model 11';
  search.oninput();
  assert.equal(list.children.length, 1);
  list.children[0].onclick();
  assert.equal(updates.at(-1).shown.at(-1), '11');
  reset.onclick();
  assert.deepEqual([...updates.at(-1).shown], models.map(row => row.id));
  inspector.inspect('3');
  inspector.back();
  assert.equal(events.length, 0);
  inspector.back();
  assert.deepEqual(events, ['back']);
  inspector.dispose();
});
