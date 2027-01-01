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
    createLaunchFlight: options => { renderer.options = options; return renderer; },
    window, document, URL, innerWidth: 1440, innerHeight: 900, devicePixelRatio: 2,
    teLaunchWords: { en: { back: 'Return' }, 'zh-CN': { back: '返回' } },
  });
  await window.launch.prepare({ language: reducedMotion ? 'zh' : 'en', reducedMotion });
  window.launch.ignite();
  const pointer = (type, x, y = 400) => handlers['pointer' + type]({ pointerId: 1, button: 0, clientX: x, clientY: y });
  return { events, frames, button, pointer, launch: window.launch, renderer };
}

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
