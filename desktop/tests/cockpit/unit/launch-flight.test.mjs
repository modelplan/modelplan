// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the whole page adapter with a deterministic browser clock. The mock
// behaves like the supplied module, including its perpetual rest frame request.
async function page(reducedMotion = false, { safeTop = 0, width = 1440, height = 900, rockets = 1 } = {}) {
  const source = readFileSync(new URL('../../../cockpit/web/flight.js', import.meta.url), 'utf8');
  const events = [], frames = [], handlers = {};
  const button = { style: {}, hidden: true, offsetWidth: 80, offsetHeight: 36 };
  let settled, returned;
  const window = {
    webkit: { messageHandlers: { flight: { postMessage: value => events.push(value) } } },
    addEventListener(type, listener) { handlers[type] = listener; },
    requestAnimationFrame(callback) { return frames.push(callback); },
  };
  const loop = () => window.requestAnimationFrame(loop);
  const renderer = {
    onSettled(fn) { settled = fn; }, onReturned(fn) { returned = fn; },
    rocketBoxes: () => Array.from({ length: rockets }, (_, i) => ({
      x: (i + 1) * width / (rockets + 1), y: i === 0 ? 220 : 15, w: 50, h: 80,
    })),
    ignite() { if (reducedMotion) settled(); else loop(); },
    skip() { settled(); loop(); },
    back() { window.requestAnimationFrame(returned); },
    dispose() { events.push('disposed'); },
  };
  const document = {
    baseURI: 'https://example.invalid/', fonts: {}, body: { setPointerCapture() {} }, documentElement: { style: { setProperty(key, value) { this[key] = value; } } },
    querySelector: name => name === 'button' ? button : { addEventListener() {} },
  };
  vm.runInNewContext(source.replace(/^import .*$/gm, ''), {
    createLaunchFlight: () => renderer, window, document, URL, innerWidth: width, innerHeight: height,
    teLaunchWords: { en: { back: 'Return' }, 'zh-CN': { back: '返回' } },
  });
  await window.launch.prepare({ safeTop, language: reducedMotion ? 'zh' : 'en', reducedMotion });
  window.launch.ignite();
  const pointer = (type, x, y = 400) => handlers['pointer' + type]({ pointerId: 1, button: 0, clientX: x, clientY: y });
  return { events, frames, button, pointer, rootStyle: document.documentElement.style, launch: window.launch };
}

test('the menu clears the menu bar and Return stays on screen at both fleet sizes', async () => {
  const html = readFileSync(new URL('../../../cockpit/web/flight.html', import.meta.url), 'utf8');
  assert.ok(html.includes('#models{top:var(--controls-top,48px)'));
  assert.ok(html.includes('aside.lfw-menu{top:calc(var(--controls-top,48px) + 56px)'));
  for (const [width, height, safeTop, top] of [[1440, 900, 0, 48], [1280, 800, 38, 48], [960, 600, 48, 58]]) {
    for (const rockets of [2, 9, 10]) {
      const { button, rootStyle } = await page(true, { width, height, safeTop, rockets });
      assert.equal(rootStyle['--controls-top'], top + 'px');
      const x = parseFloat(button.style.left), y = parseFloat(button.style.top);
      assert.ok(x >= 0 && x + button.offsetWidth <= width);
      assert.ok(y >= top && y + button.offsetHeight <= height);
    }
  }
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

test('only the flight module draws after settling, including near, drag and reset', async () => {
  const source = readFileSync(new URL('../../../cockpit/web/flight-inspection.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /launch-field|createLaunchField|requestAnimationFrame/);
  const events = [], updates = [];
  function element() {
    return {
      hidden: true, value: '', children: [],
      setAttribute(key, value) { this[key] = value; },
      append(child) { this.children.push(child); },
      replaceChildren() { this.children = []; },
    };
  }
  const toggle = element(), menu = element(), search = element(), list = element();
  const reset = element(), status = element();
  menu.getBoundingClientRect = () => ({ right: 330 });
  menu.querySelector = selector => ({ input: search, section: list, button: reset, output: status })[selector];
  const document = {
    body: { dataset: {} }, createElement: element,
    querySelector: selector => ({ '#models': toggle, aside: menu })[selector],
  };
  const level = { ability: 1, time: 1, cost: 1, effort: 'medium' };
  const catalogue = Array.from({ length: 12 }, (_, index) => ({
    id: String(index), name: 'Model ' + index, developerId: 'maker', efforts: [level],
  }));
  const models = catalogue.slice(0, 9).map(row => ({ ...row, ...level }));
  const context = {
    window: { addEventListener() {}, removeEventListener() {} }, document, innerWidth: 1440,
    teLaunchWords: { en: { untickFirst: 'Untick one first' } },
  };
  const create = vm.runInNewContext(source.replace(/^import .*$/gm, '').replace('export function', 'function') + '\ninspection', context);
  const inspector = create({ catalogue, models, language: 'en' }, value => events.push(value),
    { async updateRest(view) { updates.push(view); } });
  inspector.show();
  assert.ok(menu.hidden && !toggle.hidden && !updates.length);
  let focuses = 0;
  search.focus = () => { focuses++; };
  toggle.onclick();
  await Promise.resolve();
  assert.equal(updates.at(-1).left, 354);
  assert.equal(focuses, 0);
  search.onpointerdown();
  assert.equal(events.pop(), 'search');
  inspector.focusSearch();
  assert.equal(focuses, 1);
  search.value = 'model 11';
  search.oninput();
  assert.equal(list.children.length, 1);
  list.children[0].onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updates.at(-1).models.length, 10);
  assert.equal(updates.at(-1).models.at(-1).id, '11');
  assert.equal(status.textContent, 'Untick one first');
  search.value = '';
  search.oninput();
  assert.ok(list.children[10].disabled);
  list.children[1].onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updates.at(-1).models.length, 9);
  assert.ok(!list.children[10].disabled);
  reset.onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updates.at(-1).models, models);
  toggle.onclick();
  inspector.drag(-180);
  inspector.inspect('3');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(updates.at(-1).turn, -12.5);
  assert.equal(updates.at(-1).focus, '3');
  assert.equal(updates.at(-1).left, 0);
  inspector.back();
  assert.equal(inspector.focused(), null);
  assert.equal(events.length, 0);
  inspector.back();
  assert.deepEqual(events, ['back']);
  await inspector.dispose();
  assert.equal(document.body.dataset.busy, 'false');
});

// Exercise the actual course on Linux without a GPU. These aliases are private
// to the pinned 0.1.0 build. The WebGL companion (launch-rest.mjs) also checks
// pixels so a transparent hull cannot pass on geometry alone.
test('the flight projects one hull and scored plate per choice clear of the open menu', async () => {
  const source = readFileSync(new URL('../../../official-visuals/runtime/launch-flight/launch-flight.js', import.meta.url), 'utf8');
  const expose = '\nexport { _d as course, bd as rows, Ri as rest, yd as viewport, settledFrame };';
  const { course, rows, rest, viewport, settledFrame } = await import('data:text/javascript;base64,' +
    Buffer.from(source + expose).toString('base64'));
  const screen = viewport({ w: 960, h: 600 });
  for (const count of [2, 8, 9, 10]) {
    const models = Array.from({ length: count }, (_, i) => ({
      name: 'Model ' + (i + 1), id: String(i), maker: 'openai', ability: 10 + 5 * i, time: 30, cost: i + 1,
    }));
    const flight = course(rows(models));
    const before = flight.hulls(flight.frame(rest));
    for (const turn of [-22, 0, 38]) for (const focus of [null, '0']) {
      const frame = settledFrame(flight, rest, rest, { turn, left: 354, focus }, screen);
      const { hulls, names } = flight.nameLayout(frame);
      assert.equal(hulls.length, count);
      assert.equal(names.length, count);
      for (const [index, model] of flight.models.entries()) {
        const hull = hulls[index], label = names[index];
        assert.ok(hull.w > 0 && hull.h > 0);
        assert.equal(label.text, model.name + ' ' + model.ability);
        assert.ok(screen.x + Math.min(hull.x, label.x) * screen.k > 342);
        for (const other of names.slice(index + 1)) {
          assert.ok(label.x + label.w <= other.x || other.x + other.w <= label.x ||
            label.y + label.h <= other.y || other.y + other.h <= label.y, label.text + ' over ' + other.text);
        }
      }
    }
    assert.deepEqual(flight.hulls(flight.frame(rest)), before);
  }
});
