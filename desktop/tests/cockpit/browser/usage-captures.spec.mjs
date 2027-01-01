// SPDX-License-Identifier: MIT
// #4258 The hosted Deck covers local counts and unpublished models. Capture the exact table states here.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { deck, LOCALES, NOW, readTable, usageData, wordsOf } from '../page-states-fixture.mjs';
import { teEdgeFixture } from '../te-edge-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const table = readTable('usage');
const models = [['model-a', 400_000, 0.4], ['model-b', 600_000, 0.6]];
const counts = () => teEdgeFixture('local-counts', NOW);
const scenes = [
  ['usage-share', () => usageData(models), { subscription: 1 }],
  ['usage-no-price', () => usageData(models.map(([model, total]) => [model, total, null])), { subscription: 1 }],
  ['usage-no-daily-tools', counts, {}],
  ['usage-not-allowed', () => usageData([], { waiting: ['codex'] }), { subscription: 1 }],
];

for (const locale of LOCALES) for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  test(`Usage shares, prices and reasons in ${locale} on ${finish}`, async ({ page }, info) => {
    const d = deck(page, locale, { expect });
    const root = page.locator('[data-role=te-deck]');
    for (const [state, data, options] of scenes) {
      await d.open({ page: 'usage', data: data(), appearance: { theme }, ...options });
      await expect(root).toHaveAttribute('data-finish', finish);
      await expect(page.locator('.te-ghost')).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      const [sentence] = wordsOf(table, state, locale);
      const chart = page.locator('[data-role=te-usage-chart]');
      const target = state === 'usage-share' ? page.locator('.te-usage-caption').filter({ hasText: sentence }) :
        state === 'usage-no-price' ? chart.locator('h2') : chart.getByText(sentence, { exact: true });
      await expect(target).toBeVisible();
      await expect(target).toContainText(sentence);
      await expect(target).toBeInViewport({ ratio: 1 });
      expect(await target.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
      const id = `${state}-${finish}-${locale}`;
      const path = info.outputPath(id + '.png');
      await root.screenshot({ path, animations: 'disabled' });
      await info.attach(id, { path, contentType: 'image/png' });
    }
  });
}
