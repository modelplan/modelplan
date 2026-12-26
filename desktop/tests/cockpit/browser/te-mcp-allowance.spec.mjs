// SPDX-License-Identifier: MIT
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { openDeck, scene, sub, win } from '../quota-states-fixture.mjs';

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });

function zcodeQuota(remainingPercent, mcpRemaining) {
  const zcode = sub('zai', { ref: '0000000000000039', windows: [
    win('five'), win('week'), win('month', { left: remainingPercent }),
  ] });
  const what = scene([zcode], { scope: zcode.id });
  const mcp = what.data.projection.rows[0].accounts[0].windows[2];
  Object.assign(mcp, { id: 'mcp-month', limitKey: 'mcp', label: { en: 'MCP', zh: 'MCP' } });
  if (mcpRemaining !== undefined) mcp.mcpRemaining = mcpRemaining;
  return what;
}

test('#3028 ZCode MCP calls left and percentage fallback fit on the Deck Quota page', async ({ page }, testInfo) => {
  const cases = [
    { name: 'three', fixture: zcodeQuota(30, 3), en: 'MCP: 3 left', zh: 'MCP 剩 3 次' },
    { name: 'zero', fixture: zcodeQuota(0, 0), en: 'MCP: 0 left', zh: 'MCP 剩 0 次' },
    { name: 'percentage', fixture: zcodeQuota(30), en: 'MCP', zh: 'MCP' },
  ];
  const { receive, settings } = await openDeck(page, cases[0].fixture, 'en', { expect });
  const deck = page.locator('[data-role=te-deck]');
  const row = deck.locator('.te-home-window-row').filter({ hasText: 'MCP' });
  const label = row.locator('.te-home-window-label b');

  for (const locale of ['en', 'zh-CN']) {
    await receive('appearance', { ...settings, locale });
    for (const reading of cases) {
      await receive('display', { data: reading.fixture.data });
      await expect(label).toHaveText(locale === 'en' ? reading.en : reading.zh);
      await expect(label).toBeInViewport({ ratio: 1 });
      if (reading.name === 'percentage') {
        await expect(row.locator('[data-role=reading-number]')).toHaveText('30%');
      }
      await page.evaluate(() => document.fonts.ready);
      const size = await label.evaluate(node => ({
        width: node.scrollWidth, availableWidth: node.clientWidth,
        height: node.scrollHeight, availableHeight: node.clientHeight,
      }));
      expect(size.width).toBeLessThanOrEqual(size.availableWidth);
      expect(size.height).toBeLessThanOrEqual(size.availableHeight);
      await deck.screenshot({ path: testInfo.outputPath(`te-quota-mcp-${reading.name}-${locale}.png`) });
    }
  }
});
