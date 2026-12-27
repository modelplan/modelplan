// SPDX-License-Identifier: MIT
// #2232: text that did not fit its key or field. Each test fails on the layout it replaced.
// For your own page: add a test here with open() and whole(), then `npm run test:webkit --prefix desktop/cockpit -- te-text-fit`.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';
import { PROVIDER_SCENARIOS } from '../fidelity/fixtures.mjs';
import { splitKeyNames, teEdgeFixture, unpublishedNames } from '../te-edge-fixture.mjs';
import { scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';

test.use({ timezoneId: 'UTC' });

const provider = id => {
  const scenario = PROVIDER_SCENARIOS[id], made = scenes[scenario.scene]();
  return { data: scenario.mut ? scenario.mut(made.data) : made.data, load: made.load };
};

async function open(page, { data, load = {} }, { locale = 'en', theme = appearance.theme } = {}) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, locale, theme, reduceMotion: true }, shell, ...load })).toBe(true);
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

test('a model key breaks before a version such as M2.7', async ({ page }) => {
  await open(page, provider('provider-minimax-bound'));
  const window = page.locator('[data-role=te-model-key][data-act=model0] .te-model-window');
  const family = window.locator(':scope > span').first(), version = window.locator('.te-model-bottom > span');
  await expect(family).toHaveText('MiniMax');
  await expect(version).toHaveText('M2.7');
  expect(await whole(family)).toBe(true);
  expect(await whole(version)).toBe(true);
});

for (const [group, names] of Object.entries(splitKeyNames)) {
  for (const [mark, detail] of [['h', 'H'], ['xh', '★XH']]) {
    test(`#2490 both key lines fit beside ${detail} (${group})`, async ({ page }) => {
      await open(page, { data: teEdgeFixture(`keys-split-${group}-${mark}`) });
      const keys = page.locator('[data-role=te-model-key]');
      for (const [index, name] of names.entries()) {
        const key = keys.nth(index);
        await expect(key).toHaveAttribute('title', name);
        await expect(key.locator('.te-model-bottom b')).toHaveText(detail);
        const lines = await key.evaluate(node => {
          const [top, bottom] = node.querySelectorAll('.te-model-window > span');
          const [rest, mark] = bottom.children;
          return {
            text: [top.textContent, rest.textContent],
            widths: [top, rest, mark].map(line => [line.scrollWidth, line.clientWidth]),
            gap: mark.getBoundingClientRect().left - rest.getBoundingClientRect().right,
          };
        });
        const version = name.match(/\d+\.\d+|V4/)[0];
        expect(lines.text.some(line => line.includes(version)), name).toBe(true);
        for (const [width, room] of lines.widths)
          expect(width, `${name} ${detail} ${lines.text.join(' / ')}`).toBeLessThanOrEqual(room);
        expect(lines.gap, name).toBeGreaterThanOrEqual(0);
      }
    });
  }
}

test('#2490 the dot condenses a slightly long unlisted name and shortens a very long one', async ({ page }) => {
  await open(page, { data: teEdgeFixture('unlisted-effort') });
  await page.getByRole('button', { name: /^1 · / }).click();
  await page.locator('[data-role=te-page-key][data-act=page3]').click();
  const keys = page.locator('[data-role=te-model-key]');
  const caption = page.locator('[data-role=te-dot] text.name').first();
  await keys.and(page.getByTitle('Aurora Labs 3', { exact: true })).click();
  await expect(caption).toHaveText('Aurora Labs 3');
  await expect(caption).toHaveAttribute('textLength', '58');
  const width = await caption.evaluate(node => node.getComputedTextLength());
  expect(width).toBeGreaterThan(58);
  expect(width).toBeLessThanOrEqual(72);
  expect(await caption.evaluate(node => node.getBBox().width)).toBeLessThanOrEqual(58.5);
  await keys.and(page.getByTitle(unpublishedNames[1], { exact: true })).click();
  await expect(caption).toHaveText(/^.+…$/);
  expect(await caption.evaluate(node => node.getComputedTextLength())).toBeLessThanOrEqual(58);
});

for (const [locale, detail] of [['en', 'H · Unlisted'], ['zh-CN', 'H · 未收录']]) {
  for (const theme of ['day', 'night']) {
    test(`#2490 Usage keeps the unlisted effort on one line (${locale}, ${theme})`, async ({ page }) => {
      await open(page, { data: teEdgeFixture('unlisted-effort') }, { locale, theme });
      await page.getByRole('button', { name: /^1 · / }).click();
      await page.locator('[data-role=te-page-key][data-act=page1]').click();
      const rows = page.locator('[data-role=te-usage-rows] .te-usage-row');
      const row = rows.filter({ hasText: unpublishedNames[1] });
      const name = row.locator('.te-name');
      const marker = row.locator('.te-unlisted');
      await expect(marker).toHaveText(detail);
      await expect(marker).toHaveCSS('white-space', 'nowrap');
      expect(await whole(marker)).toBe(true);
      await expect(name).toHaveCSS('text-overflow', 'ellipsis');
      expect(await whole(name)).toBe(false);
      const grid = node => [node.offsetHeight, ...Array.from(node.children, cell => cell.offsetLeft)];
      expect(await row.evaluate(grid)).toEqual(await rows.first().evaluate(grid));
      expect(await row.evaluate(node => node.offsetHeight)).toBe(48);
    });
  }
}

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

test('both ways of connecting fit on the Add card', async ({ page }) => {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  await page.waitForFunction(() => window.modelPlanTEPanel);
  expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), {
    version: 1, locale: 'en', theme: 'day', reduceMotion: true, appearance: 'system', motion: 'system', contrast: false,
    channel: 'stable', canUpdate: true, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
    subscriptionTools: [{ id: 'zai', name: 'ZCode / GLM', plan: '', status: 'waiting', attached: false,
      routes: ['local', 'key'], location: '~/.zcode/config.json', last: '', actions: ['allow', 'key'] }],
  })).toBe(true);
  await page.getByRole('button', { name: 'Add…' }).click();
  await page.evaluate(() => document.fonts.ready);
  const ways = page.locator('.te-sub-grid button small');
  await expect(ways).toHaveText('Local sign-in / API key');
  expect(await whole(ways)).toBe(true);
});
