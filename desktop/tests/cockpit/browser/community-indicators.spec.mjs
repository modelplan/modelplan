// SPDX-License-Identifier: MIT
// The community bundle carries no reserved stylesheet, so its own rules must draw what a page says without words: the
// remaining share on Quota and the columns on Usage. The other specs open the official bundle and cannot show this.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { mutators, scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';
import { edgeClock } from '../te-edge-fixture.mjs';

const project = fileURLToPath(new URL('../../../cockpit/', import.meta.url));
const bundle = project + '.tmp/community/';
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });

test.beforeAll(() => {
  // A private compile directory: the official bundle under test keeps the shared one.
  execFileSync(process.execPath, [project + 'build.mjs'],
    { stdio: 'pipe', env: { ...process.env, MODELPLAN_COCKPIT_COMPILED: project + '.tmp/community-compiled' } });
});

async function openCommunity(page) {
  await page.route('**/*', route => {
    const { pathname } = new URL(route.request().url());
    const file = bundle + (pathname === '/' ? 'index.html' : pathname.slice(1));
    return existsSync(file) ?
      route.fulfill({ contentType: types[extname(file)] ?? 'text/plain', body: readFileSync(file) }) :
      route.fulfill({ status: 404 });
  });
  await page.addInitScript(() => { window.webkit ??= { messageHandlers: { cockpit: { postMessage() {} } } }; });
  await page.clock.setFixedTime(new Date(edgeClock));
  await page.goto('/?skin=te&pageId=' + pageId);
  await page.waitForFunction(() => !!window.modelPlanCockpit);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, theme: 'night', reduceMotion: true }, shell, redBelow: 15 })).toBe(true);
  expect(await receive('seen', { ids: [] })).toBe(true);
  expect(await receive('display', { data: mutators.rich(scenes['edge-base']().data) })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
}

// What the reader sees of each mark: its painted size and its fill, and the ground it stands on.
const painted = marks => marks.evaluateAll(nodes => nodes.map(node => {
  const { width, height } = node.getBoundingClientRect();
  return { width, height, fill: getComputedStyle(node).backgroundColor, lit: node.classList.contains('lit'),
    share: Number(node.dataset.height ?? NaN), future: node.dataset.future === 'true' };
}));
const ground = page => page.locator('[data-role=te-screen]').evaluate(node => getComputedStyle(node).backgroundColor);
const clear = 'rgba(0, 0, 0, 0)';

test('the community Quota page draws each remaining share as lit and unlit segments', async ({ page }) => {
  await openCommunity(page);
  const bars = page.locator('.te-top .te-bar');
  expect(await bars.count()).toBeGreaterThan(3);
  const screen = await ground(page);
  for (const bar of await bars.all()) {
    const segments = await painted(bar.locator('> i'));
    expect(segments).toHaveLength(12);
    for (const segment of segments) {
      expect(segment.width).toBeGreaterThanOrEqual(3);
      expect(segment.height).toBeGreaterThanOrEqual(4);
      expect([clear, screen]).not.toContain(segment.fill);
    }
    const lit = new Set(segments.filter(segment => segment.lit).map(segment => segment.fill));
    const unlit = new Set(segments.filter(segment => !segment.lit).map(segment => segment.fill));
    expect([...lit].filter(fill => unlit.has(fill))).toEqual([]);
  }
  // A page of empty bars would pass the comparison above.
  expect(await bars.locator('> .lit').count()).toBeGreaterThan(0);
  expect(await bars.locator('> i:not(.lit)').count()).toBeGreaterThan(0);
});

test('the community Usage page draws its columns at the height of their amount', async ({ page }) => {
  await openCommunity(page);
  await page.locator('[data-act=page1]').press('Enter');
  const columns = page.locator('.te-lower [data-role=te-usage-bar]');
  await expect(columns.first()).toBeAttached();
  const screen = await ground(page);
  const bars = (await painted(columns)).filter(bar => !bar.future);
  expect(bars.length).toBeGreaterThan(1);
  for (const bar of bars) {
    expect(bar.width).toBeGreaterThanOrEqual(4);
    expect(bar.height).toBeGreaterThanOrEqual(1);
    expect([clear, screen]).not.toContain(bar.fill);
  }
  const tall = bars.reduce((a, b) => b.height > a.height ? b : a);
  const low = bars.reduce((a, b) => b.height < a.height ? b : a);
  expect(tall.height).toBeGreaterThanOrEqual(24);
  expect(low.height).toBeLessThan(tall.height);
  expect(tall.share).toBeGreaterThan(low.share);
});
