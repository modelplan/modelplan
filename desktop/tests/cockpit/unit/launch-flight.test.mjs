// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { assertChartOrder } from '../chart-order.mjs';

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
    createLaunchFlight: options => { renderer.options = options; return renderer; },
    window, document, URL, innerWidth: width, innerHeight: height, devicePixelRatio: 2,
    teLaunchWords: { en: { back: 'Return' }, 'zh-CN': { back: '返回' } },
  });
  await window.launch.prepare({ safeTop, language: reducedMotion ? 'zh' : 'en', reducedMotion });
  window.launch.ignite();
  const pointer = (type, x, y = 400) => handlers['pointer' + type]({ pointerId: 1, button: 0, clientX: x, clientY: y });
  return { events, frames, button, pointer, rootStyle: document.documentElement.style, launch: window.launch, renderer };
}

test('the menu clears the menu bar and Return stays on screen at both fleet sizes', async () => {
  const html = readFileSync(new URL('../../../cockpit/web/flight.html', import.meta.url), 'utf8');
  assert.ok(html.includes('#models{top:var(--controls-top,48px)'));
  assert.ok(html.includes('aside.lfw-menu{top:calc(var(--controls-top,48px) + 56px)'));
  for (const [width, height, safeTop, top] of [[1440, 900, 0, 48], [1280, 800, 38, 48], [960, 600, 48, 58]]) {
    for (const rockets of [2, 9]) {
      const { button, rootStyle } = await page(true, { width, height, safeTop, rockets });
      assert.equal(rootStyle['--controls-top'], top + 'px');
      const x = parseFloat(button.style.left), y = parseFloat(button.style.top);
      assert.ok(x >= 0 && x + button.offsetWidth <= width);
      assert.ok(y >= top && y + button.offsetHeight <= height);
    }
  }
});

test('flight passes the display scale to the renderer', async () => {
  const { renderer } = await page();
  assert.equal(renderer.options.scale, 2);
});

test('the App flight keeps the approved duration spacing and feathers the trail', async () => {
  const { deckFlight } = await import('../../../cockpit/flight-build.mjs');
  const source = readFileSync(new URL('../../../official-visuals/runtime/launch-flight/launch-flight.js', import.meta.url), 'utf8');
  const app = deckFlight(source);
  const { ld, P0 } = await import('data:text/javascript;base64,' + Buffer.from(app + '\nexport {ld,P0};').toString('base64'));
  const lines = time => ld([{ ability: 50, ratio: 1, time }], 1).grid.time;
  assert.equal(lines(.5).length, 16);
  assert.ok(lines(3).length <= 18);
  assert.match(app, /float a=\(glow\+smoke\)\*k\*pow\(vR,1\.4\)\*smoothstep\(0\.,\.\d+,vR\)/);
  assert.match(app, /vR=dot\(normalize/);
  assert.match(P0('void main(){ float a=vR; }'), /clamp\(abs\(vR\),0\.,1\.\)/);
});

test('the composited flame carries bloom outside the hull and the settled trail has no cone', async () => {
  const { deckFlight } = await import('../../../cockpit/flight-build.mjs');
  const source = readFileSync(new URL('../../../official-visuals/runtime/launch-flight/launch-flight.js', import.meta.url), 'utf8');
  const app = deckFlight(source);
  assert.ok(app.includes('max(c.a, max(rgb.r, max(rgb.g, rgb.b)))'), 'bloom must survive a transparent surface');
  assert.ok(app.includes('b.material.uniforms.k.value *= 1 - q.names'), 'fade the launch trail before rest');
});

test('the open picker lays out the real fleet against the projected ability ticks', async () => {
  const { deckFlight } = await import('../../../cockpit/flight-build.mjs');
  const { teEdgeFixture } = await import('../te-edge-fixture.mjs');
  const source = readFileSync(new URL('../../../official-visuals/runtime/launch-flight/launch-flight.js', import.meta.url), 'utf8');
  const app = deckFlight(source);
  const { bd, _d, Ri, td, Sd, yd } = await import('data:text/javascript;base64,' +
    Buffer.from(app + '\nexport {bd,_d,Ri,td,Sd,yd};').toString('base64'));
  const models = teEdgeFixture('models-launch').details.publishedModels.slice(0, 9).map(item => ({
    ...item.efforts.find(e => e.star), name: item.name, maker: item.developerId, id: item.id,
  }));
  const course = _d(bd(models));
  for (const width of [1024, 1280, 1440]) {
    const view = { yaw: 0, pitch: 0, width, height: 900, scale: width / 1440,
      insets: { left: 342, right: 0, top: 0, bottom: 0 } };
    const pose = course.frame(Ri, Ri, view);
    const axis = course.rulers.ability.map(([height]) => {
      const [x, y] = pose.project(pose.grid(0, 0).setY(height));
      return { x: x - 38, y: y - 9, w: 30, h: 18 };
    });
    const context = new Proxy({ measureText: text => ({ width: String(text).length * 8 }) },
      { get: (target, key) => target[key] ?? (() => {}) });
    const canvas = { getContext: () => context };
    Sd(canvas, course, yd({ w: width, h: 900 }), 1, 'zh').draw(pose);
    const { names } = pose.layout;
    assert.equal(pose.layout.axis.length, 3 + course.rulers.ability.length +
      course.rulers.cost.length + course.rulers.time.length);
    assert.equal(names.length, models.length);
    assertChartOrder(course.models.map((model, i) => ({ id: model.id, pos: course.hulls(pose)[i].y })),
      models.map(model => model.id).reverse(), 'ability from the highest rocket down');
    for (const [index, plate] of names.entries()) {
      for (const other of [...names.slice(0, index), ...axis, ...pose.layout.axis]) {
        assert.ok(!td(plate, other, 1), plate.text + ' overlaps ' + (other.text ?? 'Ability'));
      }
    }
  }
});

test('plate placement preserves the published cost ratios', async () => {
  const { deckFlight } = await import('../../../cockpit/flight-build.mjs');
  const source = readFileSync(new URL('../../../official-visuals/runtime/launch-flight/launch-flight.js', import.meta.url), 'utf8');
  const { bd, _d, Ri } = await import('data:text/javascript;base64,' +
    Buffer.from(deckFlight(source) + '\nexport {bd,_d,Ri};').toString('base64'));
  const { effortComparison } = JSON.parse(readFileSync(new URL('../../../../testdata/cost-fixture/independent-cost.json', import.meta.url)));
  const models = effortComparison.costs.map((cost, i) => ({
    id: String(i), name: String(i), maker: 'openai', cost, ability: 20+i*5, time: .5,
  }));
  const course = _d(bd(models, effortComparison.costs[1]));
  course.nameLayout(course.frame(Ri));
  assert.equal('×' + course.models[0].ratio.toFixed(1), effortComparison.maxVsRecommended);
  assertChartOrder(course.models.map(model => ({ id: model.id, pos: model.pad.cost })),
    models.map(model => model.id), 'cost along the base');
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

test('inspection stays folded and idle until requested, scopes search and restores the original fleet', async () => {
  const source = readFileSync(new URL('../../../cockpit/web/flight-inspection.js', import.meta.url), 'utf8');
  const events = [], frames = [], updates = [];
  let now = 0, draws = 0, field;
  function element() {
    return {
      hidden: true, style: {}, value: '', children: [], classList: { add() {}, remove() {} },
      setAttribute(key, value) { this[key] = value; },
      append(child) { this.children.push(child); },
      replaceChildren() { this.children = []; },
    };
  }
  const stage = element(), toggle = element(), menu = element(), search = element(), list = element();
  const reset = element(), status = element();
  const back = { offsetLeft: 1214, offsetTop: 104, offsetWidth: 86, offsetHeight: 38, style: {} };
  toggle.offsetTop = 48;
  let label = { left: 1066, right: 1222, width: 156, top: 112, bottom: 138 };
  let ready = false, visible = false;
  stage.classList.add = () => { visible = true; };
  stage.querySelector = () => null;
  stage.querySelectorAll = () => updates.at(-1).shown.map((id, index) => ({
    offsetWidth: 120, getBoundingClientRect: () => label,
    style: { opacity: index === 0 && !ready ? '0' : '1' },
  }));
  const maps = [];
  menu.offsetWidth = 300;
  function createElementNS() {
    const image = new EventTarget();
    maps.push(image);
    return image;
  }
  menu.querySelector = selector => ({ input: search, section: list, button: reset, output: status })[selector];
  const document = {
    baseURI: 'https://example.invalid/', createElement: element, createElementNS, body: { dataset: {} },
    querySelector: selector => ({ '#inspection': stage, '#models': toggle, '#return': back, aside: menu })[selector],
  };
  const catalogue = Array.from({ length: 12 }, (_, index) => ({
    id: String(index), name: 'Model ' + index, developerId: 'maker',
  }));
  const models = catalogue.slice(0, 9).map(row => ({ ...row, ability: 1, time: 1, cost: 1 }));
  const context = {
    window: { addEventListener() {} }, document, URL, AbortController, innerWidth: 1440, cancelAnimationFrame() {},
    FIELD_LIMIT: 10, teLaunchWords: { en: { untickFirst: 'Untick one first' } },
    performance: { now: () => now }, fuelGrades: () => new Map(),
    windowModel: item => ({ ...item, sel: ['Low', 1, 1, 1], e: [] }),
    mockField(options) {
      field = options;
      now += 3000;
      function draw() { draws++; field.onFrame(); field.schedule(draw); }
      field.schedule(draw);
      return {
        update(data) {
          if (!updates.length) this.ready = Promise.all(['512', 'mat'].map(suffix => new Promise(resolve => {
            const image = document.createElementNS('http://www.w3.org/1999/xhtml', 'img');
            image.src = data.assetBase + 'art/rockets/falcon9-' + suffix + '.webp';
            image.addEventListener('load', resolve);
          })));
          updates.push(data);
          return this.ready;
        },
        setSelection() {}, dispose() {},
      };
    },
  };
  const create = vm.runInNewContext(source.replace(/^import .*$/gm, '').replace('export function', 'function') + '\ninspection', context);
  const deckPicture = { bright: 'deck', rest: 'rest' };
  const deckRect = { x: 100, y: 100, w: 580, h: 528 };
  const inspector = create({ catalogue: catalogue.map(item => ({ ...item, efforts: [] })), models, language: 'en',
    theme: 'black', scale: 2, deckPicture, deckRect, assetBase: 'https://example.invalid/flight-assets/' },
    value => events.push(value), callback => frames.push(callback), context.mockField);
  inspector.show();
  assert.ok(menu.hidden && !toggle.hidden && !inspector.active());
  let focuses = 0;
  search.focus = () => { focuses++; };
  toggle.onclick();
  assert.equal(document.createElementNS, createElementNS);
  assert.equal(document.body.dataset.busy, 'true');
  assert.equal(frames.length, 0);
  now += 3000;
  maps[0].dispatchEvent(new Event('load'));
  assert.equal(frames.length, 0, 'the material map is still pending');
  maps[1].dispatchEvent(new Event('load'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(frames.length, 1, 'detached texture completion wakes a cold field');
  now += 2000;
  frames.shift()(now);
  assert.equal(visible, false, 'one of the name plates is still invisible');
  ready = true;
  frames.shift()(now);
  assert.equal(visible, true);
  assert.equal(document.body.dataset.busy, 'false');
  assert.equal(frames.length, 0, 'the settled field sleeps');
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
  assert.equal(updates.at(-1).shown.length, 9);
  assert.equal(list.children.length, 12);
  assert.ok(!list.children[9].disabled);
  list.children[9].onclick();
  assert.equal(status.textContent, 'Untick one first');
  assert.ok(list.children[10].disabled);
  list.children[9].onclick();
  assert.ok(!list.children[10].disabled);
  list.children[0].onclick();
  assert.equal(updates.at(-1).shown.length, 8);
  for (const scene of [updates[0], updates.at(-1)]) {
    assert.equal(scene.deckPicture, deckPicture);
    assert.equal(scene.deckRect, deckRect);
    assert.equal(scene.theme, 'black');
    assert.equal(scene.scale, 2);
    assert.equal(scene.language, 'en');
    assert.equal(scene.assetBase, 'https://example.invalid/flight-assets/');
  }
  assert.equal(field.insets().left, menu.offsetWidth + 42);
  field.onFrame();
  assert.equal(back.style.translate, '18px', 'nine-rocket label needs ten pixels of clearance');
  label.right = 1390;
  field.onFrame();
  assert.equal(back.style.translate, '0px -56px', 'use the safe top row when the right edge is full');
  label.right = 1170;
  field.onFrame();
  assert.equal(back.style.translate, '', 'return to the original anchor once clear');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(frames.length, 1, 'schedule after cold setup');
  now += 2000;
  frames.shift()(now);
  assert.equal(draws, 3);
  assert.equal(frames.length, 0);
  toggle.onclick();
  assert.equal(field.insets().left, 0);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(frames.length, 1, 'folding wakes the settled interactive field');
  toggle.onclick();
  assert.equal(field.insets().left, menu.offsetWidth + 42);
  assert.equal(updates.at(-1).shown.length, 8);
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
