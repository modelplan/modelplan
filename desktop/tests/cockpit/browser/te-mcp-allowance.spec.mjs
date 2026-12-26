// SPDX-License-Identifier: MIT
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { after, openDeck, scene, SEEN_0920, sub, win } from '../quota-states-fixture.mjs';

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });

function zcodeQuota(remainingPercent, mcpRemaining, reading = {}) {
  const zcode = sub('zai', { ref: '0000000000000039', windows: [
    win('five'), win('week'), win('month', { left: remainingPercent }),
  ], ...reading });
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

const color = locator => locator.evaluate(node => getComputedStyle(node).color);
/** The colour of the words themselves: the innermost element of the row's name. */
const nameColor = label => label.evaluate(node => getComputedStyle(node.firstElementChild ?? node).color);

test('#3028 an old or kept MCP count takes the grey of its percentage', async ({ page }, testInfo) => {
  // The five hours are tighter than the MCP count, so the subscription stays fresh when only the count's window is old.
  const mcpOnly = zcodeQuota(30, 3);
  const [five, , kept] = mcpOnly.data.projection.rows[0].accounts[0].windows;
  five.remainingPercent = 20;
  Object.assign(kept, { observedAt: after(-12), current: false });
  const cases = [
    { name: 'fresh', fixture: zcodeQuota(30, 3), old: false },
    { name: 'window-old', fixture: mcpOnly, old: true },
    { name: 'reading-old', fixture: zcodeQuota(30, 3, { observed: after(-12), freshUntil: after(-1) }), old: true },
    { name: 'failed-kept', fixture: zcodeQuota(30, 3, { observed: SEEN_0920, failure: 'network' }), old: true },
    { name: 'sign-in-expired', fixture: zcodeQuota(30, 3, { observed: SEEN_0920, failure: 'login_expired' }), old: true },
  ];
  const { receive, settings } = await openDeck(page, cases[0].fixture, 'en', { expect });
  const deck = page.locator('[data-role=te-deck]');
  const rows = deck.locator('.te-home-window-row');
  const row = rows.filter({ hasText: 'MCP' });
  const label = row.locator('.te-home-window-label b');

  for (const [locale, wording] of [['en', 'MCP: 3 left'], ['zh-CN', 'MCP 剩 3 次']]) {
    await receive('appearance', { ...settings, locale });
    for (const reading of cases) {
      await receive('display', { data: reading.fixture.data });
      await expect(label).toHaveText(wording);
      // Names are not greyed with their readings: the first row's name is the fresh colour in every case.
      const names = await color(rows.first().locator('.te-home-window-label b'));
      // The MCP percentage is never the row's main reading, so it is the muted grey in every case.
      const muted = await color(row.locator('[data-role=reading-number]'));
      expect(muted, reading.name).not.toBe(names);
      expect(await nameColor(label), reading.name).toBe(reading.old ? muted : names);
      if (reading.name === 'window-old') {
        await expect(row.locator('.te-kept-line')).toBeVisible();
        expect(await color(rows.first().locator('[data-role=reading-number]')), 'the five hours stay fresh').not.toBe(muted);
      }
      await page.evaluate(() => document.fonts.ready);
      await deck.screenshot({ path: testInfo.outputPath(`te-quota-mcp-${reading.name}-${locale}.png`) });
    }
  }
});

test('#3028 a preview that projects another MCP allowance leaves the count out', async ({ page }) => {
  const what = zcodeQuota(30, 3);
  const zcode = what.data.projection.rows[0];
  what.data.details.forecasts = [{ source: zcode.id, subscriptionRef: zcode.accounts[0].subscriptionRef, windowId: 'mcp-month',
    runsOutAt: after(60), pace: 'tight', basis: 'recent-rate', observedAt: after(-1) }];
  await openDeck(page, what, 'en', { expect });
  const row = page.locator('[data-role=te-deck] .te-home-window-row').filter({ hasText: 'MCP' });
  const label = row.locator('.te-home-window-label b');
  const number = row.locator('[data-role=reading-number]');
  await expect(label).toHaveText('MCP: 3 left');
  await expect(number).toHaveText('30%');

  await page.locator('.te-lower [data-act=tape-next]').click();
  await expect(number).not.toHaveText('30%');
  await expect(label).toHaveText('MCP');

  await page.locator('.te-lower [data-act=tape-now]').click();
  await expect(number).toHaveText('30%');
  await expect(label).toHaveText('MCP: 3 left');
});
