// SPDX-License-Identifier: MIT
// #4063: the title of Quota, Usage, Where and Models carries the sign of its own key, in the column of the brand marks,
// and the way back takes its place. The pictures are of the page as the app loads it (`hardware=native`): the page draws
// the screen and the app draws the keys. The words and subscriptions are synthetic, on a fixed clock.
import { readFileSync } from 'node:fs';
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { pageId, sessionId } from '../fixture.mjs';
import { openDeck, scene, sub, win } from '../quota-states-fixture.mjs';

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });

const ICONS = JSON.parse(readFileSync(new URL('../../../shared/te/params/params.json', import.meta.url), 'utf8')).deckPrint.icons;
const PAGES = ['quota', 'usage', 'where', 'models'];
const CONTEXT = [pageId, sessionId, '41', 'epoch-z'].join('/');
const usual = () => scene([sub('codex'), sub('claude')], { history: true });

/** Opens the deck; `key` presses a page key the way the app's own keys do in native mode, and by clicking it otherwise. */
async function open(page, what, locale, { finish = 'silver', native = true } = {}) {
  what.theme = finish === 'silver' ? 'day' : 'night';
  const deck = await openDeck(page, what, locale, { expect, query: native ? '&hardware=native' : '' });
  await expect(page.locator('[data-role=te-deck]')).toHaveAttribute('data-finish', finish);
  let pointerGen = 0;
  const key = async index => native ?
    deck.receive('hardware', { visible: true, occluded: false, key: true, input: { context: CONTEXT, viewRevision: 3,
      event: { kind: 'commit', partId: 'key-page-' + PAGES[index], pointerGen: ++pointerGen } } }) :
    page.locator(`[data-role=te-page-key][data-act=page${index}]`).click();
  return { ...deck, key };
}

const title = page => page.locator('.te-top .te-screen-title');
const name = page => title(page).locator('b');
const sign = page => title(page).locator('.te-title-sign');
const back = page => title(page).locator('[data-back]');

/** The title's text is whole in its box, at x 30 of the glass, and at most 112 px wide where the first column is near. */
async function expectTitleWhole(page, index) {
  const measured = await name(page).evaluate(line => {
    const text = document.createRange();
    text.selectNodeContents(line);
    const box = line.getBoundingClientRect(), glass = line.closest('.te-top').getBoundingClientRect();
    return { over: text.getBoundingClientRect().width - box.width, width: box.width, left: box.left - glass.left };
  });
  expect(measured.over, 'the title is cut').toBeLessThanOrEqual(0.001);
  expect(measured.left).toBeCloseTo(30, 1);
  if (index === 1 || index === 2) expect(measured.width).toBeLessThanOrEqual(112);
}

/** The sign stands at x 8-22 of the glass, on the title's middle line, in the title's ink. */
async function expectSign(page, index) {
  await expect(sign(page)).toBeVisible();
  await expect(sign(page)).toHaveAttribute('data-page', String(index));
  const measured = await sign(page).evaluate(node => {
    const box = node.getBoundingClientRect(), glass = node.closest('.te-top').getBoundingClientRect();
    const line = node.parentElement.querySelector('b'), text = line.getBoundingClientRect();
    return { left: box.left - glass.left, right: box.right - glass.left,
      middle: (box.top + box.bottom) / 2 - (text.top + text.bottom) / 2,
      ink: getComputedStyle(node).color, textInk: getComputedStyle(line).color };
  });
  expect(measured.left).toBeCloseTo(8, 1);
  expect(measured.right).toBeCloseTo(22, 1);
  expect(Math.abs(measured.middle)).toBeLessThanOrEqual(0.5);
  expect(measured.ink).toBe(measured.textInk);
}

/** The centres of the brand marks on the glass, so the sign's column is checked against the rows themselves. */
const markCentres = page => page.locator('.te-top .te-vendor').evaluateAll(nodes => nodes.map(node => {
  const box = node.getBoundingClientRect();
  return box.left + box.width / 2 - node.closest('.te-top').getBoundingClientRect().left;
}));

/** Rows are the way to a page with ‹: a row of a subscription narrows the page to it, a model's row opens Models. */
async function follow(page, key, index) {
  const memberRow = () => page.locator('.te-top [data-lead][data-member]').first();
  if (index === 3) {
    // Where, narrowed to one subscription, lists its sessions with the model each ran on.
    await key(2);
    await memberRow().locator('[role=rowheader]').click();
    await page.locator('.te-top .te-where-session[data-model]').first().locator('[role=rowheader]').click();
  } else {
    await key(index);
    // A Quota row's name cell is its `strong`; the other pages mark theirs as the row header.
    await memberRow().locator(index === 0 ? 'strong' : '[role=rowheader]').first().click();
  }
  await expect(back(page)).toBeVisible();
}

for (const locale of ['en', 'zh-CN']) for (const finish of ['silver', 'black']) {
  const language = locale === 'en' ? 'en-US' : locale;
  for (const [index, id] of PAGES.entries()) {
    test(`#4063 picture: ${id} title, ${finish}, ${language}`, async ({ page }, testInfo) => {
      const { key } = await open(page, usual(), locale, { finish });
      const screen = page.locator('[data-role=te-screen]');
      await key(index);
      await expectSign(page, index);
      await expectTitleWhole(page, index);
      await expect(back(page)).toHaveCount(0);
      if (index < 3) {
        const centres = await markCentres(page);
        expect(centres.length).toBeGreaterThan(0);
        for (const centre of centres) expect(centre).toBeCloseTo(15, 0);
      }
      await screen.screenshot({ path: testInfo.outputPath(`title-sign-${id}-${finish}-${language}.png`) });

      await follow(page, key, index);
      await expect(sign(page)).toBeHidden();
      await expectTitleWhole(page, index);
      await screen.screenshot({ path: testInfo.outputPath(`title-sign-${id}-back-${finish}-${language}.png`) });

      // Pressing a page key ends the way back, and the sign is there again.
      await key(index);
      await expect(back(page)).toHaveCount(0);
      await expectSign(page, index);
    });
  }
}

/** The sign's shapes as numbers: what each element is, where it stands and how wide its line is. */
const shapes = page => sign(page).locator('svg > *').evaluateAll(nodes => nodes.map(node => {
  const read = names => names.map(name => Number(node.getAttribute(name)));
  if (node.localName === 'polyline') return ['polyline', node.getAttribute('points').split(' ').map(Number), ...read(['stroke-width'])];
  if (node.localName === 'circle') return ['circle', read(['cx', 'cy']), ...read(['r'])];
  return ['rect', read(['x', 'y', 'width', 'height']), ...read(['stroke-width'])];
}));
const groups = (numbers, size) => Array.from({ length: numbers.length / size }, (_, index) => numbers.slice(size * index, size * index + size));
const DRAWINGS = [
  [...groups(ICONS.quotaBars, 4).map(box => ['rect', box, 0]), ['rect', ICONS.quotaOutline, ICONS.outline]],
  groups(ICONS.usageBars, 4).map(box => ['rect', box, 0]),
  [ICONS.branchUp, ICONS.branchDown].map(points => ['polyline', points, ICONS.normal]),
  [['polyline', ICONS.modelPath, ICONS.thin], ...groups(ICONS.modelPath, 2).map(point => ['circle', point, ICONS.dotRadius])],
];

for (const native of [true, false]) {
  test(`#4063 the sign is the drawing of the native page key, ${native ? 'inside the app' : 'in the web body'}`, async ({ page }) => {
    const { key } = await open(page, usual(), 'en', { native });
    for (const [index, drawing] of DRAWINGS.entries()) {
      await key(index);
      await expectSign(page, index);
      expect(await shapes(page)).toEqual(drawing);
    }
  });
}

for (const locale of ['en', 'zh-CN']) {
  test(`#4063 the sign keeps the title's middle line where the title bar has two lines, ${locale}`, async ({ page }) => {
    const six = ['codex', 'claude', 'cursor', 'gemini', 'kimi', 'antigravity'].map(id => sub(id));
    const { key } = await open(page, scene(six, { history: true }), locale);
    await expectSign(page, 0);
    await expectTitleWhole(page, 0);
    // Models a second time is the 3D view, whose note and legend can take a line of their own.
    await key(3);
    await key(3);
    await expect(page.locator('.te-top svg[data-view=wireframe]')).toBeVisible();
    await expectSign(page, 3);
  });
}

test('#4063 a title that names no page, and the empty screen, carry no sign', async ({ page }) => {
  // The empty screen's title starts at the screen's own edge, where there is no column for a sign.
  const { receive, settings, key } = await open(page, scene([]), 'en');
  for (const index of [0, 1, 2]) {
    await key(index);
    await expect(page.locator('.te-top .te-empty-state')).toBeVisible();
    await expect(sign(page)).toHaveCount(0);
  }
  // The first run with the tour calls itself by no page's name.
  await key(0);
  await receive('appearance', { ...settings, teTour: true });
  const what = scene([sub('codex', { consent: true, windows: [win('five')] })], { detected: ['codex'], seen: null });
  await receive('detected', { tools: [{ id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'],
    quotaLocations: ['saved-login'] }] });
  await receive('display', { data: what.data });
  await expect(name(page)).toHaveText('First run');
  await expect(sign(page)).toHaveCount(0);
  // Without the tour the same first run is titled by its page, on Usage too, and carries that page's sign.
  await receive('appearance', { ...settings, teTour: false });
  await expectSign(page, 0);
  await key(1);
  await expect(name(page)).toHaveText('Usage · All');
  await expectSign(page, 1);
});
