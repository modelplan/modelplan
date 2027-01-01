// SPDX-License-Identifier: MIT
import { inspection } from './flight-inspection.js';
import { createLaunchFlight } from './launch-flight.js';
import { teLaunchWords } from './src/strings/te/launch.js';

const post = value => window.webkit.messageHandlers.flight.postMessage(value);
const button = document.querySelector('button');
const canvas = document.querySelector('canvas');
let inspector, flight, phase = 'loading', start, count, press, chart;
let controlsTop = 48;
const frame = window.requestAnimationFrame.bind(window);

// Count on the film clock. Input redraws the settled frame without a clock.
window.requestAnimationFrame = callback => {
  if (phase === 'rest') return 0;
  if (phase === 'gone') return 0;
  return frame(time => {
    if (phase === 'rest' || phase === 'gone') return;
    if (phase === 'count') {
      start ??= time;
      const remaining = Math.max(0, 3 - Math.floor((time - start) / 1000));
      if (remaining !== count) post(String(count = remaining));
      if (!remaining) phase = 'flying';
    }
    try { callback(time); }
    catch { phase = 'gone'; post('failed'); }
  });
};

function settled() {
  phase = 'rest';
  const boxes = flight.rocketBoxes();
  const scale = Math.min(innerWidth / 1440, innerHeight / 900);
  // Include the base plane and axis labels as well as the actual hulls.
  chart = {
    left: Math.min(innerWidth / 2 - 620 * scale, ...boxes.map(b => b.x)),
    right: Math.max(innerWidth / 2 + 580 * scale, ...boxes.map(b => b.x + b.w)),
    top: Math.min(innerHeight / 2 - 346 * scale, ...boxes.map(b => b.y)),
    bottom: innerHeight / 2 + 365 * scale,
  };
  button.hidden = false;
  button.style.left = Math.min(innerWidth - button.offsetWidth - 16, chart.right - button.offsetWidth) + 'px';
  button.style.top = Math.min(innerHeight - button.offsetHeight - 16, Math.max(controlsTop, chart.top)) + 'px';
  inspector?.show();
  post('settled');
}

canvas.addEventListener('webglcontextlost', () => {
  if (phase !== 'gone') post('failed');
});
function requestBack() {
  if (inspector) inspector.back();
  else post('back');
}
button.onclick = requestBack;
window.addEventListener('pointerdown', event => {
  if (event.button !== 0 || event.target === button || inspector?.ignores(event.target)) return;
  if (phase === 'loading' || phase === 'count') return post('cancel');
  if (phase === 'flying') return flight.skip();
  if (phase !== 'rest') return;
  press = { id: event.pointerId, x: event.clientX, y: event.clientY };
  if (event.isTrusted) document.body.setPointerCapture(event.pointerId);
});
function movement(event) {
  if (press?.id !== event.pointerId) return;
  const dx = event.clientX - press.x;
  if (press.dragged || Math.hypot(dx, event.clientY - press.y) > 4) {
    press.dragged = true;
    press.x = event.clientX;
    if (dx) inspector?.drag(dx);
  }
}
window.addEventListener('pointermove', movement);
window.addEventListener('pointercancel', () => { press = null; });
window.addEventListener('pointerup', event => {
  movement(event);
  if (press?.id !== event.pointerId) return;
  const { x, y, dragged } = press;
  press = null;
  if (dragged) return;
  const hit = flight.rocketBoxes().find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  if (hit) return inspector?.inspect(hit.id);
  if (x < chart.left - 54 || x > chart.right + 54 || y < chart.top - 54 || y > chart.bottom + 54) requestBack();
});

window.launch = {
  async prepare(options) {
    document.documentElement.lang = options.language;
    controlsTop = Math.max(48, (options.safeTop ?? 0) + 10);
    document.documentElement.style.setProperty('--controls-top', controlsTop + 'px');
    button.textContent = teLaunchWords[options.language === 'en' ? 'en' : 'zh-CN'].back;
    await document.fonts.ready;
    if (phase === 'gone') return;
    flight = createLaunchFlight({ ...options, canvas, size: { w: innerWidth, h: innerHeight },
      assetBase: new URL('./flight-assets/', document.baseURI).href });
    if (options.catalogue) inspector = inspection(options, post, flight);
    flight.onSettled(settled);
    flight.onReturned(() => post('returned'));
    await flight.ready;
    phase = options.reducedMotion ? 'fade' : 'armed';
  },
  ignite() {
    if (phase === 'armed') phase = 'count';
    else post('0');
    flight.ignite();
  },
  skip() { flight.skip(); },
  requestBack,
  rocketBoxes: () => flight.rocketBoxes(),
  focused: () => inspector?.focused() ?? null,
  focusSearch() { inspector?.focusSearch(); },
  async back() {
    button.hidden = true;
    const drawing = inspector?.dispose();
    if (drawing) await drawing;
    if (phase === 'gone') return;
    inspector = null;
    phase = 'returning';
    flight.back();
  },
  dispose() {
    phase = 'gone';
    inspector?.dispose();
    flight?.dispose();
    flight = null;
  },
};
post('loaded');
