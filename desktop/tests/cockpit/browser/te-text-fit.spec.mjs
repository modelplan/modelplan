// SPDX-License-Identifier: MIT
// #2232: text that did not fit its key or field. Each test fails on the layout it replaced.
// For your own page: add a test here with open() and whole(), then `npm run test:webkit --prefix desktop/cockpit -- te-text-fit`.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { readFileSync } from 'node:fs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';
import { deck, session, whereData } from '../page-states-fixture.mjs';
import { PROVIDER_SCENARIOS } from '../fidelity/fixtures.mjs';
import { teEdgeFixture, unpublishedNames } from '../te-edge-fixture.mjs';
import { scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';

test.use({ timezoneId: 'UTC' });

const provider = id => {
  const scenario = PROVIDER_SCENARIOS[id], made = scenes[scenario.scene]();
  return { data: scenario.mut ? scenario.mut(made.data) : made.data, load: made.load };
};

async function open(page, { data, load = {} }, { locale = 'en' } = {}) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, locale, reduceMotion: true }, shell, ...load })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.evaluate(() => document.fonts.ready);
}

/** The element paints all of its own text. */
const whole = locator => locator.evaluate(node => node.scrollWidth <= node.clientWidth);

async function openComparison(page, fixture, locale) {
  await open(page, { data: teEdgeFixture(fixture) }, { locale });
  await page.locator('[data-role=te-page-key][data-act=page3]').click();
  await page.locator('[data-role=te-model-key][data-act=model0]').click();
  // #2098: the page rests on the comparison of models; the compare block unfolds while the knob is turned and held.
  const dial = page.locator('[data-role=te-dial]');
  await expect(dial).toBeEnabled();
  await dial.focus();
  await dial.press('ArrowRight');
  await page.keyboard.down('Space');
}

for (const locale of ['en', 'zh-CN']) {
  test(`compare captions of a provisional tier stay in their own column (${locale})`, async ({ page }) => {
    await openComparison(page, 'models-provisional', locale);
    const captions = page.locator('.te-comparison > div > small');
    await expect(captions).toHaveCount(3);
    const boxes = await captions.evaluateAll(nodes => nodes.map(node => {
      const box = node.getBoundingClientRect();
      return { left: box.left, right: box.right, title: node.title, text: node.textContent };
    }));
    expect(boxes[0].right).toBeLessThanOrEqual(boxes[1].left);
    expect(boxes[1].right).toBeLessThanOrEqual(boxes[2].left);
    for (const box of boxes) expect(box.title).toBe(box.text);
  });
}

test('a long model name gives way in the compare head, not the plate or the hint', async ({ page }) => {
  await openComparison(page, 'models-unlisted', 'en');
  const head = page.locator('.te-compare-head');
  const badge = head.locator('.te-badge'), name = head.locator('.te-compare-name'), hint = head.locator('small');
  const oneLine = () => badge.evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight &&
      new Set([...range.getClientRects()].map(box => Math.round(box.bottom / 6))).size === 1;
  });
  for (const note of ['Turn to compare · Models again = 3D', 'compare only, nothing changes']) {
    await expect(hint).toHaveText(note);
    expect(await whole(hint)).toBe(true);
    expect(await whole(name)).toBe(false);
    expect(await oneLine()).toBe(true);
    // A held knob takes no other key.
    await page.keyboard.up('Space');
    await page.locator('[data-role=te-dial]').press('End');
  }
});

for (const [locale, marker] of [['en', '· Unlisted'], ['zh-CN', '· 未收录']]) {
  test(`#2490 Usage capture keeps the effort and marker together (${locale})`, async ({ page }) => {
    await open(page, { data: teEdgeFixture('usage-unlisted-effort') }, { locale });
    await page.locator('[data-role=te-subscription]').first().click();
    await page.locator('[data-role=te-page-key][data-act=page1]').click();
    const rows = page.locator('[data-role=te-usage-rows]');
    for (const [index, name] of unpublishedNames.entries()) {
      const row = rows.getByRole('row').filter({ hasText: name });
      const detail = row.locator('.te-unlisted');
      await expect(detail).toHaveText('H ' + marker);
      expect(await whole(row.locator('.te-name'))).toBe(index === 0);
      expect(await whole(detail)).toBe(true);
      const label = await detail.boundingBox();
      const tokens = await row.locator('.te-value').boundingBox();
      expect(label.x + label.width).toBeLessThanOrEqual(tokens.x);
    }
  });

  test(`#2490 Models captures show the intact versions and the unlisted dot caption (${locale})`, async ({ page }) => {
    await open(page, { data: teEdgeFixture('models-key-break') }, { locale });
    await page.locator('[data-role=te-page-key][data-act=page3]').click();
    const keys = page.locator('[data-role=te-model-key]');
    const { deckPrint } = JSON.parse(readFileSync(new URL('../../../shared/te/params/params.json', import.meta.url), 'utf8'));
    for (const [index, lines] of [['GLM-5.3', 'Flash', ''], ['Nova', '4 Max', 'H']].entries()) {
      const key = keys.nth(index);
      const parts = key.locator('.te-model-window > span:first-child, .te-model-bottom > *');
      await expect(parts).toHaveText(lines);
      const widths = await parts.evaluateAll((nodes, tracking) => nodes.map(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        const width = range.getBoundingClientRect().width;
        return { width, box: node.getBoundingClientRect().width, tracked: width + node.textContent.length * tracking };
      }), deckPrint.modelInheritedTracking);
      for (const { width, box } of widths) expect(width).toBeLessThanOrEqual(box);
      const available = deckPrint.modelRight - deckPrint.modelLeft;
      expect(widths[0].tracked).toBeLessThanOrEqual(available);
      expect(widths[1].tracked + deckPrint.modelGap + widths[2].tracked).toBeLessThanOrEqual(available);
    }
    await expect(keys.nth(2)).toHaveAttribute('title', unpublishedNames[1]);
    await keys.nth(2).click();
    const dot = page.locator('.te-dot');
    const name = dot.locator('text.name').first();
    await expect(name).toHaveText(/^.+…$/);
    expect(await name.evaluate(node => node.getComputedTextLength())).toBeLessThanOrEqual(58);
    await expect(dot.locator('text.note')).toHaveText(marker);
    await expect(dot.locator('circle.on')).toHaveCount(0);
  });
}

test('a model key breaks before a version such as M2.7', async ({ page }) => {
  await open(page, provider('provider-minimax-bound'));
  const window = page.locator('[data-role=te-model-key][data-act=model0] .te-model-window');
  const family = window.locator(':scope > span').first(), version = window.locator('.te-model-bottom > span');
  await expect(family).toHaveText('MiniMax');
  await expect(version).toHaveText('M2.7');
  expect(await whole(family)).toBe(true);
  expect(await whole(version)).toBe(true);
});

test('the dot matrix ends a long model name in an ellipsis and keeps its version', async ({ page }) => {
  await open(page, provider('provider-deepseek-bound'));
  const name = page.locator('[data-role=te-dot] text.name').first();
  await expect(name).toHaveText(/^.+… V4 Pro$/);
  expect(await name.evaluate(node => node.getComputedTextLength())).toBeLessThanOrEqual(58);
});

test('the dot matrix condenses a name that is a little too long and keeps every letter', async ({ page }) => {
  await open(page, provider('provider-minimax-bound'));
  const name = page.locator('[data-role=te-dot] text.name').first();
  await expect(name).toHaveText('MiniMax M2.7');
  // The painted box: WebKit's getComputedTextLength ignores textLength.
  expect(await name.evaluate(node => node.getBBox().width)).toBeLessThanOrEqual(58.5);
});

test('a window label gives way before "Time unknown"', async ({ page }) => {
  await open(page, provider('provider-copilot-local-counts'));
  const line = page.locator('[data-role=quota-value] small').filter({ hasText: 'Time unknown' });
  await expect(line).toHaveAttribute('title', 'Other limit · Time unknown');
  expect(await line.evaluate(node => {
    const time = node.querySelector('.te-label-time').getBoundingClientRect(), own = node.getBoundingClientRect();
    return time.left >= own.left && time.right <= own.right;
  })).toBe(true);
});

// #3289: beside an empty 5-hour cell the line runs into it, so that Copilot's one window keeps its name.
for (const [locale, name, time] of [['en', 'Other limit', 'Time unknown'], ['zh-CN', '其他额度', '时间未知']]) {
  test(`the name of Copilot's window is whole beside the unknown time (${locale})`, async ({ page }) => {
    await open(page, provider('provider-copilot-production-quota-only'), { locale });
    const cell = page.locator('.te-quota-home-row .te-home-quota-cell').nth(1), line = cell.locator('small.te-label-reset');
    await expect(line).toHaveText(`${name} · ${time}`);
    expect(await whole(line.locator('.te-label-name'))).toBe(true);
    const [own, column, usage] = await Promise.all([line, cell, page.locator('.te-quota-home-row .te-home-usage-value')]
      .map(locator => locator.boundingBox()));
    expect(own.x + own.width).toBeLessThanOrEqual(column.x + column.width);
    expect(column.x + column.width).toBeLessThanOrEqual(usage.x);
  });
}

for (const locale of ['en', 'zh-CN']) {
  test(`Where keeps the date, heading note, speed and two-line details inside the glass (${locale})`, async ({ page }) => {
    const d = deck(page, locale, { expect });
    const project = 'Workshop '.repeat(14).trim();
    const data = whereData(ref => [session('a', 3_600_000, { ref, project }),
      session('b', 16_400_000, { ref: null, project: 'Atlas' })], { unbound: true, running: { 0: 41 }, usual: { 0: 86 } });
    await d.open({ data, page: 'where' });
    await page.evaluate(() => document.fonts.ready);
    const row = d.session('3.6');
    await expect(row.locator('[data-session-title]')).toContainText('09:10');
    expect(await whole(row.locator('[data-session-title]'))).toBe(true);
    expect(await whole(row.locator('.te-where-status > span'))).toBe(true);
    for (const note of await page.locator('.te-where-projects h2 small').all()) expect(await whole(note)).toBe(true);
    await row.locator('[data-session-title]').click();
    const details = page.locator('[data-role=te-where-details]');
    await expect(details.locator('h2')).toContainText(project);
    const title = await details.locator('h2').boundingBox();
    expect(title.height).toBeGreaterThan(24);
    expect(title.height).toBeLessThanOrEqual(40);
    const bottom = await details.locator('dd').last().boundingBox();
    const glass = await page.locator('[data-role=te-screen]').boundingBox();
    expect(bottom.y + bottom.height).toBeLessThanOrEqual(glass.y + glass.height);
    for (const cell of await details.locator('dl:last-child dd').all()) expect(await whole(cell)).toBe(true);
  });
}
