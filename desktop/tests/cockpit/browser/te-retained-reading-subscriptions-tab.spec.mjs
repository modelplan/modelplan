// SPDX-License-Identifier: MIT
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { openDeck, scene, SEEN_0920, sub, win } from '../quota-states-fixture.mjs';

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });

test('#4117 Tab reaches Subscriptions beside Retry and then leaves the glass', async ({ page }) => {
  const failed = sub('codex', { failure: 'login_expired', observed: SEEN_0920,
    windows: [win('five', { left: 67 }), win('week', { left: 42 })] });
  await openDeck(page, scene([failed, sub('claude')]), 'en', { expect });
  const glass = page.locator('[data-role=te-screen]');
  const row = glass.locator('.te-quota-home-row').filter({ hasText: 'Codex' });
  const numbers = '[data-role=reading-number]';
  await expect(row.locator(numbers)).toHaveText(['67%', '42%']);
  await row.click();
  await expect(glass.locator('.te-lower h2')).toContainText('Sign-in expired');
  await expect(glass.locator('.te-lower h2')).toContainText('last ok 09:20');
  await page.evaluate(() => document.fonts.ready);

  const readings = glass.locator('.te-top[data-single=true]').locator(numbers);
  const retry = glass.locator('.te-lower button[data-act=retry]');
  const subscriptions = glass.locator('.te-lower button[data-act=retry] + button[data-act=subscriptions]');
  const quota = page.locator('[data-role=te-page-key][data-act=page0]');
  const checkReadingAndControls = async () => {
    await expect(readings).toHaveText(['67%', '42%']);
    for (const reading of await readings.all()) await expect(reading).toBeInViewport();
    await expect(retry).toHaveText('Retry ⏎');
    await expect(subscriptions).toHaveText('Subscriptions');
    for (const key of [retry, subscriptions, quota]) {
      await expect(key).toBeVisible();
      await expect(key).toBeEnabled();
    }
  };

  await glass.focus();
  await expect(glass).toBeFocused();
  await checkReadingAndControls();
  await page.keyboard.press('Tab');
  await checkReadingAndControls();
  const focused = await page.evaluate(() => document.activeElement?.outerHTML.split('>')[0]);
  await expect(subscriptions, 'Focus after Tab from the glass: ' + focused).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(quota).toBeFocused();
  await checkReadingAndControls();
});
