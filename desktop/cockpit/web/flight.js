// SPDX-License-Identifier: MIT
import { createLaunchFlight } from './deck-flight.js';
import { teLaunchWords } from './src/strings/te/launch.js';

const post = value => window.webkit.messageHandlers.flight.postMessage(value);
const button = document.querySelector('button');
const notice = document.querySelector('output');
let words, total;
const canvas = document.querySelector('canvas');
let flight, phase = 'loading', start, count, press, chart;
const frame = window.requestAnimationFrame.bind(window);

// The module runs a plume loop after settling. This document is exclusively its
// clock. Stop scheduling after the last draw. back() starts a new clock itself.
window.requestAnimationFrame = callback => {
  if (phase === 'rest' || phase === 'gone') return 0;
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
  button.style.top = Math.max(16, chart.top) + 'px';
  if (boxes.length < total) {
    notice.textContent = words.modelsShown(boxes.length, total);
    notice.hidden = false;
  }
  post('settled');
}

canvas.addEventListener('webglcontextlost', () => {
  if (phase !== 'gone') post('failed');
});
button.onclick = () => post('back');
window.addEventListener('pointerdown', event => {
  if (event.button !== 0 || event.target === button) return;
  if (phase === 'loading' || phase === 'count') return post('cancel');
  if (phase === 'flying') return flight.skip();
  if (phase !== 'rest') return;
  press = { id: event.pointerId, x: event.clientX, y: event.clientY };
  document.body.setPointerCapture(event.pointerId);
});
function movement(event) {
  if (press?.id === event.pointerId && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 4) press = null;
}
window.addEventListener('pointermove', movement);
window.addEventListener('pointercancel', () => { press = null; });
window.addEventListener('pointerup', event => {
  movement(event);
  if (press?.id !== event.pointerId) return;
  const { x, y } = press;
  press = null;
  if (x < chart.left - 54 || x > chart.right + 54 || y < chart.top - 54 || y > chart.bottom + 54) post('back');
});

window.launch = {
  async prepare(options) {
    document.documentElement.lang = options.language;
    words = teLaunchWords[options.language === 'en' ? 'en' : 'zh-CN'];
    total = options.total;
    button.textContent = words.back;
    await document.fonts.ready;
    if (phase === 'gone') return;
    flight = createLaunchFlight({ ...options, canvas, size: { w: innerWidth, h: innerHeight },
      scale: Math.min(2, options.scale ?? devicePixelRatio),
      assetBase: new URL('./flight-assets/', document.baseURI).href });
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
  back() {
    phase = 'returning';
    button.hidden = true;
    notice.hidden = true;
    flight.back();
  },
  dispose() {
    phase = 'gone';
    flight?.dispose();
    flight = null;
  },
};
post('loaded');
