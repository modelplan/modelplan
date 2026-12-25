#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// TE prototype vs build diff (D766 step 1). Renders the same named states in the pinned prototype (fidelity/snapshot/source.json, in the
// material it opens with, d26) and in the built TE cockpit
// (WebKit, silver and black, one language), compares per named part (a) element boxes and computed styles, (b) the same
// styles under hover / press / focus / selected, (c) a pixel diff per state, and writes a markdown report with a verdict.
//   node desktop/cockpit/tools/te-proto-diff.mjs [--proto <directory or file>] [--out <dir>] [--lang zh|en] [--themes silver,black]
//                                                [--states a,b] [--no-build] [--strict] [--dsf 1|2] [--trace]
// Exit: 0 report written (--strict: also needs ZERO-DIFF or EXPLAINED), 1 unexplained diffs under --strict or a render error,
// 3 prototype page not found (skip). Only the pinned prototype is read (fidelity/snapshot/source.json). Docs: desktop/cockpit/README.md.
import { webkit } from '../node_modules/playwright-core/index.mjs';
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';
import { REFERENCE_MATERIAL, STYLE_PROPS, comparedProps, diffBox, diffStyles, applyExplained, verdict, renderReport, interactionMissing } from './te-proto-diff-lib.mjs';
import { scenes, NOW } from './te-proto-diff-scenes.mjs';
import { DIR_ENV, readReference, resolvePrototype } from '../../tests/cockpit/fidelity/reference.mjs';
import { PROTO_VIEWPORT, assertFullSize } from '../../tests/cockpit/fidelity/harness.mjs';
import { appearance, commands, pageId, shell } from '../../tests/cockpit/fixture.mjs';
import { withEffortComparisons } from '../../tests/cockpit/te-comparison-fixture.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const cockpit = resolve(here, '..');
const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i >= 0 ? process.argv[i + 1] : fallback; };
const flag = (name) => process.argv.includes('--' + name);
// Only the pinned prototype is compared (#2640), as evidence, not the measure: found in --proto or $TE_PROTO_DIR, hash checked.
const FOUND = resolvePrototype(readReference(), arg('proto', process.env[DIR_ENV]));
const PROTO = FOUND.path;
const LANG = arg('lang', 'zh');
const THEMES = arg('themes', 'silver,black').split(',');
const OUT = resolve(arg('out', resolve(cockpit, '.tmp/te-proto-diff')));
const THEME = { silver: { proto: 's', impl: 'day' }, black: { proto: 'k', impl: 'night' } };
const PIXEL_THRESHOLD = 24;   // per-channel difference that counts as a different pixel
const PIXEL_TOLERANCE = 0.01; // share above which the report flags a pixel diff
const PAD = 6;
const DSF = Number(arg('dsf', '1'));   // device scale of the renders; 2 for crisp diff images, 1 keeps a loaded machine fast

// Named states: how to reach each one on either side. proto: D14 calls (keys are D14.key ids); impl: Playwright steps.
const STATES = {
  'quota-4plans': { proto: { steps: [] }, impl: { scene: 'default', steps: [] } },
  'quota-single': { proto: { steps: [{ keys: [5] }] }, impl: { scene: 'default', steps: [{ click: '[data-role=te-subscription]' }, { wait: 500 }] } },
  'usage-7d': {
    proto: { steps: [{ keys: [12, 1] }] },
    impl: { scene: 'default', steps: [{ key: 'Meta+2' }, { target: '[data-role=te-range-key][data-act="7d"]', key: 'Enter', wait: 500 }] },
  },
  'where-all': { proto: { steps: [{ keys: [13] }] }, impl: { scene: 'where', steps: [{ key: 'Meta+3' }, { wait: 500 }] } },
  'models-ladder': { proto: { steps: [{ keys: [14] }] }, impl: { scene: 'default', steps: [{ key: 'Meta+4' }, { wait: 600 }] } },
  'knob-preview': { proto: { steps: [{ eval: 'D14.knob(-1)' }] }, impl: { scene: 'default', steps: [{ hover: '[data-role=te-dial]' }, { key: 'ArrowLeft' }, { wait: 500 }] } },
  'quota-tape': { proto: { steps: [{ eval: 'D14.tapeTo(4)' }] }, impl: { scene: 'default', steps: [{ hover: '[data-role=quota-tape]' }, { key: 'ArrowRight' }, { key: 'ArrowRight' }, { key: 'ArrowRight' }, { wait: 300 }] } },
};
const INTERACTIONS = ['hover', 'press', 'focus'];

const TRACE = flag('trace');
const T0 = Date.now();
const trace = (m) => { if (TRACE) console.error('[' + ((Date.now() - T0) / 1000).toFixed(1) + 's] ' + m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((ok, no) => { const s = createServer(); s.once('error', no); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); }); });

// ---- in-page helpers (serialised into the page) ----
const FIND = ({ root, spec, props }) => {
  const r = document.querySelector(root);
  if (!r) return { noRoot: true };
  const rr = r.getBoundingClientRect();
  let el = null;
  if (spec.sel) {
    const list = [...r.querySelectorAll(spec.sel)].filter((e) => !spec.text || new RegExp(spec.text).test(e.textContent));
    el = list[spec.nth || 0] || null;
  }
  if (!el) return { root: { x: rr.x, y: rr.y, w: rr.width, h: rr.height }, found: false };
  const b = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    found: true, root: { x: rr.x, y: rr.y, w: rr.width, h: rr.height },
    abs: { x: b.x, y: b.y, w: b.width, h: b.height },
    box: { x: b.x - rr.x, y: b.y - rr.y, w: b.width, h: b.height },
    style: Object.fromEntries(props.map((p) => [p, cs[p]])),
  };
};
const PIXELS = async ({ a, b, thr }) => {
  const load = (s) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = 'data:image/png;base64,' + s; });
  const [x, y] = await Promise.all([load(a), load(b)]);
  const w = Math.max(x.width, y.width), h = Math.max(x.height, y.height);
  const read = (im) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d'); g.drawImage(im, 0, 0); return g.getImageData(0, 0, w, h); };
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

// ---- sides ----
// The prototype page is heavy to load, so one page serves every state; each state is re-applied from scratch through D14.
let protoPage = null;
async function protoSide(browser, state, theme) {
  if (!protoPage) {
    // the reference page floats the Deck with its right edge past x = 1500: a narrower viewport cuts it off and the pointer never reaches it
    protoPage = await browser.newPage({ deviceScaleFactor: DSF, viewport: PROTO_VIEWPORT });
    await protoPage.goto(pathToFileURL(PROTO).href);
    await protoPage.waitForFunction(() => document.body.hasAttribute('data-marks'), null, { timeout: 15000 });
    await protoPage.waitForTimeout(300);
    await assertFullSize(protoPage);
    await protoPage.evaluate(() => { document.querySelector('#fit').style.transform = 'none'; document.querySelector('#strip').style.position = 'static'; D14.S.rm = true; document.documentElement.classList.add('rm'); });
  }
  const page = protoPage;
  await page.mouse.up().catch(() => {});
  await page.evaluate(([lang, t, mat]) => {
    try { D14.menu(false); } catch {}
    const w = document.querySelector('#win24'); if (w) w.remove();
    D14.fxReset(); D14.tapeRelease(1); D14.gap(null);
    D14.S.rm = true; D14.S.occluded = false; D14.S.hinted22 = false; document.documentElement.classList.add('rm');
    D14.set({ scen: 'used', lang, theme: t, wsize: 'M', hc: false, mat, toprow: 'F', range: 'w' });
    D14.material(mat); D14.closeCard(true); D14.form('deck', { anchor: 'icon', noAnim: 1 }); D14.deckHome();
  }, [LANG, THEME[theme].proto, REFERENCE_MATERIAL]);
  await page.mouse.move(2, 2); await page.waitForTimeout(500);
  for (const s of STATES[state].proto.steps) {
    if (s.keys) for (const k of s.keys) { await page.evaluate((k) => D14.key(k), k); await page.waitForTimeout(150); }
    if (s.eval) { await page.evaluate(s.eval); await page.waitForTimeout(300); }
  }
  await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished.catch(() => 0))).then(() => 0));
  await page.waitForTimeout(250);
  return { page, root: '#deck .d6', side: 'proto' };
}

async function implSide(browser, base, state, theme) {
  const j = STATES[state].impl;
  const ctx = await browser.newContext({ viewport: { width: 580, height: 528 }, deviceScaleFactor: DSF });
  const page = await ctx.newPage();
  const sc = scenes[j.scene]();
  const data = sc.data.details?.publication ? withEffortComparisons(sc.data) : sc.data;
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(() => { window.sent = []; window.webkit = { messageHandlers: { cockpit: { postMessage: (r) => window.sent.push(JSON.parse(r)) } } }; });
  await page.goto(base + '/?skin=te&pageId=' + pageId);
  const send = commands();
  const rc = (t, p) => page.evaluate((r) => window.modelPlanCockpit.receive(r), send(t, p));
  await rc('load', { appearance: { ...appearance, theme: THEME[theme].impl, locale: LANG === 'zh' ? 'zh-CN' : 'en' }, shell, ...(sc.load || {}) });
  await rc('visibility', { visible: true, occluded: false, key: true });
  await rc('display', { data });
  await page.waitForTimeout(600);
  for (const s of j.steps) {
    if (s.click) await page.locator(s.click).first().click({ timeout: 3000 });
    else if (s.target) {
      const target = page.locator(s.target);
      await target.press(s.key, { timeout: 3000 });
      await target.blur({ timeout: 3000 });
    }
    else if (s.key) await page.keyboard.press(s.key);
    else if (s.hover) await page.locator(s.hover).first().hover({ timeout: 3000 });
    await page.waitForTimeout(s.wait ?? 200);
  }
  await page.mouse.move(2, 2); await page.waitForTimeout(250);
  return { page, ctx, root: '[data-role=te-deck]', side: 'impl' };
}

const find = (s, spec, props = STYLE_PROPS) => s.page.evaluate(FIND, { root: s.root, spec, props });
const shot = async (s, rootInfo, clip) => (await s.page.screenshot({ clip: { x: rootInfo.x + clip.x, y: rootInfo.y + clip.y, width: clip.w, height: clip.h } })).toString('base64');
const clamp = (c, root) => { const x = Math.max(0, c.x - PAD), y = Math.max(0, c.y - PAD); return { x, y, w: Math.min(root.w - x, c.w + 2 * PAD), h: Math.min(root.h - y, c.h + 2 * PAD) }; };

async function main() {
  if (FOUND.problem?.code === 'wrong-hash') { console.error('te-proto-diff: ' + FOUND.problem.message); return 1; }
  if (FOUND.problem) { console.log('te-proto-diff: SKIP prototype page not found: ' + FOUND.problem.message); return 3; }
  if (!flag('no-build')) {
    const b = spawnSync('node', ['build.mjs', '--official'], { cwd: cockpit, stdio: 'inherit' });
    if (b.status !== 0) { console.error('te-proto-diff: official build failed'); return 1; }
  }
  const official = resolve(cockpit, '.tmp/official');
  if (!existsSync(resolve(official, 'index.html'))) { console.error('te-proto-diff: no official build at ' + official); return 1; }
  const parts = JSON.parse(readFileSync(resolve(here, 'te-proto-diff-parts.json'), 'utf8'));
  const explained = JSON.parse(readFileSync(resolve(here, 'te-proto-diff-explained.json'), 'utf8')).explained;
  const wanted = arg('states', '') ? arg('states', '').split(',') : Object.keys(STATES);
  mkdirSync(resolve(OUT, 'states'), { recursive: true });

  const port = await freePort();
  const server = spawn('node', [resolve(cockpit, '../tests/cockpit/serve.mjs')], { env: { ...process.env, COCKPIT_TEST_ROOT: official, COCKPIT_TEST_PORT: String(port) }, stdio: 'ignore' });
  const base = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 50; i++) { try { if ((await fetch(base + '/index.html')).ok) break; } catch {} await sleep(100); }

  const browser = await webkit.launch();
  const pixelPage = await browser.newPage();
  await pixelPage.goto('about:blank');
  const diffs = [], pixels = [], missing = [], errors = [];
  const safe = (k) => k.replace(/[^a-z0-9-]+/gi, '_');

  async function pixelDiff(a, b, key, ctxInfo) {
    const r = await pixelPage.evaluate(PIXELS, { a, b, thr: PIXEL_THRESHOLD });
    const ratio = r.diffPixels / r.total;
    let image = null;
    if (r.diffPixels > 0 || ctxInfo.interaction === 'base') {
      const f = 'states/' + safe(key);
      writeFileSync(resolve(OUT, f + '-proto.png'), Buffer.from(a, 'base64'));
      writeFileSync(resolve(OUT, f + '-impl.png'), Buffer.from(b, 'base64'));
      writeFileSync(resolve(OUT, f + '-diff.png'), Buffer.from(r.png, 'base64'));
      image = f + '-diff.png';
    }
    pixels.push({ ...ctxInfo, diffPixels: r.diffPixels, total: r.total, ratio, image });
  }

  function compare(ctxInfo, p, i, spec) {
    if (!p.found || !i.found) return;
    for (const d of diffBox(p.box, i.box)) diffs.push({ ...ctxInfo, kind: 'box', ...d });
    for (const d of diffStyles(p.style, i.style, comparedProps(ctxInfo.part))) diffs.push({ ...ctxInfo, kind: 'style', ...d });
  }
  const applies = (list, state) => list === '*' || (Array.isArray(list) && list.includes(state));

  for (const state of wanted) {
    if (!STATES[state]) { errors.push('unknown state ' + state); continue; }
    for (const theme of THEMES) {
      const tag = state + '/' + theme;
      let P, I;
      try {
        P = await protoSide(browser, state, theme); trace(tag + ' proto ready');
        I = await implSide(browser, base, state, theme); trace(tag + ' impl ready');
        if (state === 'usage-7d') {
          const bars = await I.page.locator('[data-role=te-usage-chart] [data-role=te-usage-bar]').count();
          if (bars !== 7) throw new Error(`Expected seven daily usage bars before comparison, found ${bars}`);
        }
        // (a) + selected: boxes and computed styles of every mapped part
        for (const part of parts.parts.filter((x) => applies(x.states, state))) {
          const interaction = (part.selected || []).includes(state) ? 'selected' : 'base';
          const info = { part: part.id, state, theme, interaction };
          const regionOnly = !!part.proto.region;
          const [p, i] = await Promise.all([regionOnly ? { found: true, region: true } : find(P, part.proto), find(I, part.impl)]);
          if (!p.found) missing.push({ part: part.id, state: tag, side: 'prototype' });
          if (!i.found) missing.push({ part: part.id, state: tag, side: 'build' });
          if (!regionOnly) compare(info, p, i);
        }
        // (c) pixel diff of the whole state
        const pr = (await find(P, { sel: ':scope' })).root ?? (await find(P, {})).root;
        const ir = (await find(I, {})).root;
        const wholeP = await shot(P, pr, { x: 0, y: 0, w: pr.w, h: pr.h });
        const wholeI = await shot(I, ir, { x: 0, y: 0, w: ir.w, h: ir.h });
        trace(tag + ' parts compared, whole shots taken');
        await pixelDiff(wholeP, wholeI, tag + '/base', { state, theme, interaction: 'base', part: null });
        for (const part of parts.parts.filter((x) => (x.pixels !== false) && applies(x.states, state) && part_in(x, state))) {
          // per-part crops are taken for interaction parts only (below); selected parts get a crop of their selected look
          if (!(part.selected || []).includes(state)) continue;
          await cropDiff(P, I, part, state, theme, 'selected', pr, ir);
        }
      } catch (e) { errors.push(tag + ': ' + String(e.message).split('\n')[0]); }
      finally { await I?.ctx.close().catch(() => {}); }

      // (b) hover / press / focus on the interaction parts of this state
      for (const part of parts.parts.filter((x) => (x.interact || []).includes(state))) {
        for (const interaction of INTERACTIONS) {
          let P2, I2;
          try {
            trace(tag + '/' + part.id + '/' + interaction + ' start');
            P2 = await protoSide(browser, state, theme);
            I2 = await implSide(browser, base, state, theme);
            const info = { part: part.id, state, theme, interaction };
            const focusSel = (side) => (part.focus?.[side] ? { sel: part.focus[side] } : (side === 'proto' ? part.proto : part.impl));
            const regionOnly = !!part.proto.region;
            const pbase = regionOnly ? null : await find(P2, part.proto), ibase = await find(I2, part.impl);
            const aim = async (S, f) => { const c = { x: f.abs.x + f.abs.w / 2, y: f.abs.y + f.abs.h / 2 }; await S.page.mouse.move(c.x, c.y); await S.page.waitForTimeout(250); return c; };
            let pf = null, i2 = null;
            const fresh = (list) => list.filter((m) => !missing.some((x) => x.part === m.part && x.state === m.state && x.side === m.side));
            // a base lookup that finds nothing is recorded before any coordinate is derived from it
            const baseGone = fresh(interactionMissing({ part: part.id, tag, interaction, regionOnly, pbase, ibase, p2: { found: true }, i2: { found: true } }));
            if (baseGone.length) { missing.push(...baseGone); continue; }
            if (interaction === 'focus') {
              for (const [S, spec] of [[P2, regionOnly ? null : focusSel('proto')], [I2, focusSel('impl')]]) {
                if (!spec) continue;
                await S.page.keyboard.press('Shift');
                const ok = await S.page.evaluate(({ root, spec }) => {
                  const r = document.querySelector(root); const list = [...r.querySelectorAll(spec.sel)]; const el = list[spec.nth || 0];
                  if (!el) return false; el.focus(); return document.activeElement === el;
                }, { root: S.root, spec });
                if (!ok) missing.push({ part: part.id, state: tag + '/' + interaction, side: S.side === 'proto' ? 'prototype' : 'build' });
                await S.page.waitForTimeout(200);
              }
            } else {
              if (pbase) await aim(P2, pbase); else { const r = part.proto.region, pr0 = (await find(P2, {})).root; await P2.page.mouse.move(pr0.x + r[0] + r[2] / 2, pr0.y + r[1] + r[3] / 2); await P2.page.waitForTimeout(250); }
              await aim(I2, ibase);
              if (interaction === 'press') { await P2.page.mouse.down(); await I2.page.mouse.down(); await P2.page.waitForTimeout(250); }
            }
            const p2 = pbase ? await find(P2, interaction === 'focus' ? focusSel('proto') : part.proto) : { found: true };
            i2 = await find(I2, interaction === 'focus' ? focusSel('impl') : part.impl);
            // the real re-query after the settle: a target that took focus and then stopped matching is missing too
            const gone = interactionMissing({ part: part.id, tag, interaction, regionOnly, pbase, ibase, p2, i2 });
            missing.push(...fresh(gone));
            if (pbase && p2.found && i2.found) compare(info, p2, i2);
            if (!gone.length) await cropDiff(P2, I2, part, state, theme, interaction, (await find(P2, {})).root, (await find(I2, {})).root);
          } catch (e) { errors.push(tag + '/' + part.id + '/' + interaction + ': ' + String(e.message).split('\n')[0]); }
          finally { await I2?.ctx.close().catch(() => {}); }
        }
      }
    }
  }
  function part_in() { return true; }
  async function cropDiff(P, I, part, state, theme, interaction, pr, ir) {
    const ib = part.impl.sel ? await find(I, part.impl) : null;
    const box = ib?.found ? ib.box : { x: part.proto.region[0], y: part.proto.region[1], w: part.proto.region[2], h: part.proto.region[3] };
    const c = clamp(box, ir);
    const a = await shot(P, pr, c), b = await shot(I, ir, c);
    await pixelDiff(a, b, state + '/' + theme + '/' + interaction + '/' + part.id, { state, theme, interaction, part: part.id });
  }

  await browser.close();
  server.kill();
  const final = applyExplained(diffs, explained);
  const meta = { proto: PROTO, lang: LANG, themes: THEMES, when: new Date().toISOString() };
  const md = renderReport({ meta, diffs: final, pixels, missing, errors, pixelTolerance: PIXEL_TOLERANCE });
  writeFileSync(resolve(OUT, 'report.md'), md + '\n');
  writeFileSync(resolve(OUT, 'report.json'), JSON.stringify({ meta, verdict: verdict(final, missing), diffs: final, pixels, missing, errors }, null, 1) + '\n');
  const v = verdict(final, missing);
  console.log('te-proto-diff: ' + v + ' - ' + final.filter((d) => !d.explained).length + ' unexplained, ' + final.filter((d) => d.explained).length + ' explained, ' + missing.length + ' missing, ' + errors.length + ' error(s); report ' + resolve(OUT, 'report.md'));
  for (const e of errors) console.error('  error: ' + e);
  if (errors.length) return 1;
  return flag('strict') && (v === 'DIFFERENT' || v === 'INCOMPLETE') ? 1 : 0;
}

process.exit(await main());
