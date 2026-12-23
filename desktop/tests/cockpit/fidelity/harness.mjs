// SPDX-License-Identifier: MIT
// TE fidelity harness core (D815): one browser, two sides (the D26 prototype snapshot and the built TE skin), a virtual clock,
// scripted pointer operations and a canonical state trace. Pure browser plumbing; fixtures, scenarios and reports live beside it.
// Every browser run must go through /home/dev/.local/bin/heavy (D811/D812).
import { webkit } from '../../../cockpit/node_modules/playwright-core/index.mjs';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import { appearance, commands, pageId, shell } from '../fixture.mjs';
import { withEffortComparisons } from '../te-comparison-fixture.mjs';
import { scenes, mutators, NOW } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { REFERENCE_MATERIAL } from '../../../cockpit/tools/te-proto-diff-lib.mjs';
import { assertApproved } from './reference.mjs';

export const here = dirname(fileURLToPath(import.meta.url));
export const cockpit = resolve(here, '../../../cockpit');
export const SNAPSHOT = resolve(here, 'snapshot/d26-proto.html');
export const PARTS = JSON.parse(readFileSync(resolve(cockpit, 'tools/te-proto-diff-parts.json'), 'utf8'));
export const THEME = { silver: { proto: 's', impl: 'day' }, black: { proto: 'k', impl: 'night' } };
/** The reference page shrinks itself to fit the window; below full size its boxes and its pointer maths use different units and a drag lands elsewhere. */
export const PROTO_VIEWPORT = { width: 1680, height: 1000 };
export const assertFullSize = async page => {
  const zoom = await page.evaluate(() => document.querySelector('#fit').style.getPropertyValue('--z26'));
  if (Number(zoom) !== 1) throw new Error('the reference page runs at zoom ' + zoom + ', not 1: enlarge the viewport');
};
export const sleep = ms => new Promise(r => setTimeout(r, ms));
const freePort = () => new Promise((ok, no) => { const s = createServer(); s.once('error', no); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

/** Frozen animations are advanced by hand: Web Animations (the skin's after() timers, CSS transitions) ignore the Playwright clock. */
const FREEZE = () => {
  const seen = (window.__fz ??= new WeakSet());
  for (const a of document.getAnimations()) {
    if (a.playState === 'idle') continue;
    const end = a.effect?.getComputedTiming().endTime;
    if (!seen.has(a)) { seen.add(a); if (Number.isFinite(end) && (a.currentTime ?? 0) < 150) a.currentTime = 0; }
    a.pause();
  }
};
/** Advance every animation by ms. A finishing animation's callbacks run in the page's finish event, which needs a rendering update: our own
 *  listener (registered after the page's) re-freezes the animations the callbacks started, and resolves so the caller knows they have run. */
const ADVANCE_SRC = `async ms => {
  const freeze = ${FREEZE.toString()};
  const waits = [];
  for (const a of document.getAnimations()) {
    if (a.playState === 'idle') continue;
    const end = a.effect?.getComputedTiming().endTime;
    if (!Number.isFinite(end)) { a.pause(); continue; }
    const t = (a.currentTime ?? 0) + ms;
    a.pause();
    if (t >= end) { waits.push(new Promise(ok => a.addEventListener('finish', () => { freeze(); ok(); }, { once: true }))); a.finish(); } else a.currentTime = t;
  }
  await Promise.all(waits);
}`;

export async function start({ build = true } = {}) {
  if (!existsSync(SNAPSHOT)) throw Object.assign(new Error('no prototype snapshot at ' + SNAPSHOT + ' (run: npm run fidelity:snapshot --prefix desktop/cockpit)'), { code: 'NO_SNAPSHOT' });
  assertApproved(SNAPSHOT); // a snapshot left from another reference is refused
  const official = resolve(cockpit, '.tmp/official');
  if (build) {
    const done = await new Promise(ok => spawn('node', ['build.mjs', '--official'], { cwd: cockpit, stdio: 'inherit' }).on('close', ok));
    if (done !== 0) throw new Error('official build failed');
  }
  if (!existsSync(resolve(official, 'index.html'))) throw new Error('no official build at ' + official);
  const port = await freePort();
  const server = spawn('node', [resolve(cockpit, '../tests/cockpit/serve.mjs')], { env: { ...process.env, COCKPIT_TEST_ROOT: official, COCKPIT_TEST_PORT: String(port) }, stdio: 'ignore' });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/index.html')).ok) break; } catch {} await sleep(100); }
  const browser = await webkit.launch();
  return { browser, base, async close() { await browser.close(); server.kill(); } };
}

const clockUp = async page => {
  await page.clock.install({ time: new Date(NOW) });
};
// the clock runs while the page loads; pause it a little ahead of "now" (retry with a wider margin if the round trip was slower)
const clockPause = async page => {
  for (const margin of [50, 200, 1000, 5000]) {
    const now = await page.evaluate(() => Date.now());
    try { await page.clock.pauseAt(new Date(now + margin)); return; } catch (e) { if (!/past/.test(String(e))) throw e; }
  }
  throw new Error('could not pause the page clock');
};

/** The prototype page, reset to one fixture. One page per run: its load is heavy but state resets are cheap, so callers may reuse it via reset(). */
export async function protoSide(env, { theme = 'silver', lang = 'en' } = {}) {
  // a viewport that is too small also cuts the floating Deck off, and the pointer never reaches it
  const page = await env.browser.newPage({ deviceScaleFactor: 1, viewport: PROTO_VIEWPORT });
  await clockUp(page);
  await page.goto(pathToFileURL(SNAPSHOT).href);
  await page.waitForFunction(() => document.body.hasAttribute('data-marks'), null, { timeout: 20000 });
  await page.waitForTimeout(400);
  await page.evaluate(() => { document.querySelector('#fit').style.transform = 'none'; document.querySelector('#strip').style.position = 'static'; });
  await assertFullSize(page);
  const side = {
    kind: 'proto', page, root: '#deck .d6', theme, lang,
    async reset(fixture) {
      await page.mouse.up().catch(() => {});
      await page.clock.resume();
      await page.evaluate(([lang, t, scen, mat]) => {
        try { D14.menu(false); } catch {}
        document.querySelector('#win24')?.remove();
        D14.fxReset(); D14.tapeRelease(1); D14.gap(null);
        D14.S.rm = false; D14.S.occluded = false; D14.S.hinted22 = false; document.documentElement.classList.remove('rm');
        D14.set({ scen, lang, theme: t, wsize: 'M', hc: false, mat, toprow: 'F', range: 'w' });
        D14.material(mat); D14.closeCard(true); D14.form('deck', { anchor: 'icon', noAnim: 1 }); D14.deckHome();
      }, [lang, THEME[theme].proto, fixture.proto?.scen ?? 'normal', REFERENCE_MATERIAL]);
      await page.mouse.move(2, 2);
      await page.waitForTimeout(500);
      await clockPause(page);
      await page.evaluate(FREEZE);
    },
  };
  return side;
}

/** The built TE skin in a fresh context. */
export async function skinSide(env, fixture, { theme = 'silver', lang = 'en' } = {}) {
  const ctx = await env.browser.newContext({ viewport: { width: 580, height: 528 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  await clockUp(page);
  await page.addInitScript(() => { window.sent = []; window.webkit = { messageHandlers: { cockpit: { postMessage: r => window.sent.push(JSON.parse(r)) } } }; });
  const sc = scenes[fixture.skin.scene]();
  const delivery = fixture.skin.mut ? fixture.skin.mut(sc.data) : sc.data;
  const data = delivery.details?.publication ? withEffortComparisons(delivery) : delivery;
  await page.goto(env.base + '/?skin=te&pageId=' + pageId);
  const send = commands();
  const rc = (t, p) => page.evaluate(r => window.modelPlanCockpit.receive(r), send(t, p));
  await rc('load', { appearance: { ...appearance, theme: THEME[theme].impl, locale: lang === 'zh' ? 'zh-CN' : 'en' }, shell, ...(sc.load || {}) });
  await rc('visibility', { visible: true, occluded: false, key: true });
  if (await rc('display', { data }) !== true) throw new Error('skin rejected the fixture display payload (fixture is not valid wire data)');
  await page.waitForTimeout(600);
  // WebKit sometimes keeps a text box from the fallback font after the real one arrived (the wordmark: 17.8 px high instead of 17): lay out again
  await page.evaluate(async () => {
    await document.fonts.ready;
    const deck = document.querySelector('[data-role=te-deck]');
    if (deck) for (const family of ['serif', '']) { deck.style.fontFamily = family; deck.getBoundingClientRect(); }
  });
  await page.mouse.move(2, 2);
  await clockPause(page);
  await page.evaluate(FREEZE);
  return { kind: 'skin', page, ctx, root: '[data-role=te-deck]', theme, lang, async close() { await ctx.close(); } };
}

// ---- parts ----
const find = ({ root, spec }) => {
  const r = document.querySelector(root);
  if (!r) return null;
  const rr = r.getBoundingClientRect();
  const list = spec.sel ? [...r.querySelectorAll(spec.sel)] : [];
  const el = list[spec.nth || 0];
  if (!el) return { root: { x: rr.x, y: rr.y, w: rr.width, h: rr.height }, found: false };
  const b = el.getBoundingClientRect();
  return { found: true, root: { x: rr.x, y: rr.y, w: rr.width, h: rr.height }, abs: { x: b.x, y: b.y, w: b.width, h: b.height }, box: { x: b.x - rr.x, y: b.y - rr.y, w: b.width, h: b.height } };
};
export const partSpec = (side, id) => {
  const p = PARTS.parts.find(x => x.id === id);
  if (!p) throw new Error('unknown part ' + id);
  return side.kind === 'proto' ? p.proto : p.impl;
};
export async function locate(side, id) {
  const spec = partSpec(side, id);
  if (spec.region) {
    const root = await side.page.evaluate(find, { root: side.root, spec: { sel: ':scope' } });
    const r = root?.root ?? (await side.page.evaluate(find, { root: side.root, spec: {} })).root;
    const [x, y, w, h] = spec.region;
    return inView(side, id, { found: true, abs: { x: r.x + x, y: r.y + y, w, h }, root: r });
  }
  const f = await side.page.evaluate(find, { root: side.root, spec });
  if (!f?.found) throw new Error(side.kind + ': part ' + id + ' not found');
  return inView(side, id, f);
}
/** The box in which the page itself offers a drag: outward from the middle of the mapped region, one point at a time, as long as the page
 *  asks for the drag pointer (its own setting: a style rule of the page draws every pointer alike). The region in the part map only aims and
 *  crops; a region the page does not confirm fails. */
export async function dragArea(side, id) {
  const { region: [x, y, w, h], drag } = partSpec(side, id), { root } = await locate(side, id), mid = [Math.round(x + w / 2), Math.round(y + h / 2)];
  const offers = async (px, py) => {
    await side.page.mouse.move(root.x + px, root.y + py);
    return side.page.evaluate(([cx, cy, drag]) => { for (let el = document.elementFromPoint(cx, cy); el; el = el.parentElement) if (el.style.cursor) return el.style.cursor === drag; return false; }, [root.x + px, root.y + py, drag]);
  };
  if (!await offers(...mid)) throw new Error(side.kind + ': the page offers no drag in the middle of ' + id);
  const edge = async (dx, dy) => { let n = 0; while (await offers(mid[0] + dx * (n + 1), mid[1] + dy * (n + 1))) if (++n > 2000) throw new Error(side.kind + ': the drag area of ' + id + ' has no edge'); return n; };
  const left = mid[0] - await edge(-1, 0), right = mid[0] + await edge(1, 0), top = mid[1] - await edge(0, -1), bottom = mid[1] + await edge(0, 1);
  await side.page.mouse.move(2, 2);
  // both ends belong to it: the points 212 to 555 are a box from 212 that is 344 wide
  const box = { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
  if (String([box.x, box.y, box.w, box.h]) !== String([x, y, w, h])) throw new Error(side.kind + ': the page offers the drag of ' + id + ' at ' + [box.x, box.y, box.w, box.h] + ', the part map says ' + [x, y, w, h]);
  return box;
}
/** A part the pointer cannot reach would make every operation a silent no-op and report it as a difference in behaviour. */
function inView(side, id, f) {
  const view = side.page.viewportSize(), c = centre(f);
  if (c.x < 0 || c.y < 0 || c.x >= view.width || c.y >= view.height) throw new Error(side.kind + ': part ' + id + ' is outside the viewport');
  return f;
}
const centre = f => ({ x: f.abs.x + f.abs.w / 2, y: f.abs.y + f.abs.h / 2 });

// ---- trace ----
const KEY_IDS = PARTS.parts.filter(p => p.id.startsWith('key-')).map(p => p.id);
const PROTO_TRACE = ({ root, keys }) => {
  const r = document.querySelector(root);
  const out = { keys: {}, view: D14.S.view, lcd: '' };
  for (const k of keys) {
    const el = [...r.querySelectorAll(k.sel)][k.nth || 0];
    if (!el) { out.keys[k.id] = null; continue; }
    // the range switch has no lamp: its thumb stands under the cell that is on
    const cell = el.closest('.rsw17')?.querySelectorAll(':scope > b')[k.nth || 0];
    if (cell) { out.keys[k.id] = { lit: cell.classList.contains('on'), pressed: false }; continue; }
    const lamp = el.querySelector('.lp8');
    out.keys[k.id] = { lit: !!lamp && (lamp.classList.contains('lp9o') || lamp.classList.contains('on8')), pressed: el.classList.contains('pr7') || el.classList.contains('pr') };
  }
  out.lcd = [...r.querySelectorAll('.gl6.ss10 text, .gl6.ss10 tspan')].map(t => t.textContent).join(' ');
  const tape = D14.S.tape;
  out.tape = tape == null ? null : tape;
  return out;
};
const SKIN_TRACE = ({ root, keys }) => {
  const r = document.querySelector(root);
  const out = { keys: {}, view: null, lcd: '' };
  for (const k of keys) {
    const el = [...r.querySelectorAll(k.sel)][k.nth || 0];
    if (!el) { out.keys[k.id] = null; continue; }
    out.keys[k.id] = { lit: el.getAttribute('aria-pressed') === 'true' || el.dataset.running === 'true', pressed: el.dataset.down === 'true' };
  }
  out.view = r.querySelector('[data-role=te-detent].current')?.textContent ?? null;
  out.lcd = r.querySelector('[data-role=te-dot]')?.textContent || r.querySelector('[data-role=te-dot]')?.getAttribute('aria-label') || '';
  const h = r.querySelector('[data-role=tape-handle]');
  out.tape = h && !h.hidden && h.style.left ? parseFloat(h.style.left) / 100 : null;
  return out;
};
const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9★]+/g, '');
export async function trace(side) {
  const keys = KEY_IDS.map(id => ({ id, ...partSpec(side, id) }));
  const t = await side.page.evaluate(side.kind === 'proto' ? PROTO_TRACE : SKIN_TRACE, { root: side.root, keys });
  if (side.kind === 'proto') {
    const span = await side.page.evaluate(() => ({ d: 24, w: 168, mo: 720 }[D14.S.range]));
    t.tape = t.tape == null ? null : t.tape / span;
  }
  return { keys: t.keys, view: t.view, lcd: norm(t.lcd), lcdRaw: t.lcd.replace(/\s+/g, ' ').trim(), tape: t.tape == null ? null : Math.round(t.tape * 1000) / 1000 };
}

// ---- operations ----
export async function advance(side, ms) {
  if (ms > 0) await side.page.clock.runFor(ms);
  let done = false;
  const work = side.page.evaluate(`(${ADVANCE_SRC})(${Number(ms)})`).then(() => { done = true; }, () => { done = true; });
  // finish events fire at the next rendering update, which the paused page clock does not drive: keep forcing one (1x1 screenshots) until they ran
  const t0 = Date.now();
  while (!done && Date.now() - t0 < 4000) { await side.page.screenshot({ clip: { x: 0, y: 0, width: 1, height: 1 } }).catch(() => {}); await sleep(25); }
  if (!done) throw new Error(side.kind + ': animation finish events did not run within 4 s of the frame requests');
  await work;
  await side.page.evaluate(FREEZE);
}
/** One scripted step on one side. Returns nothing; read the result through trace(). Targets are part ids from te-proto-diff-parts.json. */
export async function perform(side, op) {
  const { page } = side;
  const freeze = () => page.evaluate(FREEZE);
  switch (op.op) {
    case 'down': { const c = centre(await locate(side, op.part)); await page.mouse.move(c.x, c.y); await page.mouse.down({ button: op.button ?? 'left' }); await freeze(); side.cursor = c; side.downPart = op.part; return; }
    case 'up': await page.mouse.up({ button: op.button ?? 'left' }); await freeze(); return;
    case 'click': { const c = centre(await locate(side, op.part)); await page.mouse.click(c.x, c.y, { button: op.button ?? 'left' }); await freeze(); return; }
    case 'cancel': await page.evaluate(({ part, sel }) => {
      const ev = new PointerEvent('pointercancel', { bubbles: true, pointerId: 1, pointerType: 'mouse' });
      const t = document.elementFromPoint(sel.x, sel.y) ?? document.body;
      t.dispatchEvent(ev); window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, pointerType: 'mouse' }));
    }, { part: side.downPart, sel: side.cursor }); await freeze(); return;
    case 'moveBy': { const c = side.cursor; const n = { x: c.x + (op.dx || 0), y: c.y + (op.dy || 0) }; await page.mouse.move(n.x, n.y, { steps: op.steps ?? 4 }); side.cursor = n; await freeze(); return; }
    case 'tapeDown': case 'tapeTo': {
      const f = await tapeFrame(side), x = f.x + op.at * f.w, y = f.y + f.h / 2;
      if (op.op === 'tapeDown') { await page.mouse.move(x, y); await page.mouse.down(); } else await page.mouse.move(x, y, { steps: 6 });
      side.cursor = { x, y }; await freeze(); return;
    }
    case 'advance': await advance(side, op.ms); return;
    default: throw new Error('unknown op ' + op.op);
  }
}
/** Pixel box of the time axis in client coordinates, so one fraction of the span means the same moment on both sides. */
async function tapeFrame(side) {
  if (side.kind === 'skin') {
    const f = await side.page.evaluate(() => { const o = document.querySelector('.te-tape-overlay')?.getBoundingClientRect(); return o ? { x: o.left, y: o.top, w: o.width, h: o.height } : null; });
    if (!f) throw new Error('skin: no tape overlay on this page');
    return f;
  }
  return side.page.evaluate(() => {
    // the main glass is the first .gl6 of the deck (the second one is the small LCD)
    const sv = [...document.querySelector('#deck .gl6').querySelectorAll(':scope > svg')].pop(), r = sv.getBoundingClientRect(), k = r.width / 448;
    // the prototype only takes a drag that starts in its bands (glass y 284..350), so aim at the middle of them
    return { x: r.left + 104 * k, y: r.top + 300 * k, w: (442 - 104) * k, h: 20 * k };
  });
}

/** Screenshot of one part with fixed padding and the prototype's size, centred on the part; for a region of the reference, the same window of the Deck on both sides. */
export async function cropPart(side, id, size) {
  const f = await locate(side, id), pad = 6;
  const w = Math.ceil(size?.w ?? f.abs.w + 2 * pad), h = Math.ceil(size?.h ?? f.abs.h + 2 * pad);
  const region = PARTS.parts.find(p => p.id === id).proto.region;
  const c = region ? { x: f.root.x + region[0] + region[2] / 2, y: f.root.y + region[1] + region[3] / 2 } : centre(f);
  const clip = { x: Math.max(0, Math.round(c.x - w / 2)), y: Math.max(0, Math.round(c.y - h / 2)), width: w, height: h };
  return { png: await side.page.screenshot({ clip }), size: { w, h }, natural: { w: f.abs.w + 2 * pad, h: f.abs.h + 2 * pad } };
}
