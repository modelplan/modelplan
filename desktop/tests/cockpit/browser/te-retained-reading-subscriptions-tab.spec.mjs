// SPDX-License-Identifier: MIT
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { openDeck, scene, SEEN_0920, sub, win } from '../quota-states-fixture.mjs';

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });

async function keyMetrics(key) {
  return key.evaluate(node => {
    const style = getComputedStyle(node);
    const { left, right, top, bottom } = node.getBoundingClientRect();
    const { outlineStyle, outlineColor, outlineWidth, outlineOffset } = style;
    return {
      outline: { outlineStyle, outlineColor, outlineWidth, outlineOffset },
      extent: Math.max(0, parseFloat(outlineWidth) + parseFloat(outlineOffset)),
      left, right, top, bottom, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth,
    };
  });
}

async function expectInsideGlass(node, extent = 0) {
  await expect(node).toBeVisible();
  const gaps = await node.evaluate((element, extent) => {
    const box = element.getBoundingClientRect();
    const glass = element.closest('[data-role=te-screen]').getBoundingClientRect();
    const clip = element.closest('.te-top, .te-lower').getBoundingClientRect();
    return {
      left: box.left - Math.max(glass.left, clip.left) - extent,
      right: Math.min(glass.right, clip.right) - box.right - extent,
      top: box.top - Math.max(glass.top, clip.top) - extent,
      bottom: Math.min(glass.bottom, clip.bottom) - box.bottom - extent,
    };
  }, extent);
  expect(Math.min(...Object.values(gaps)), JSON.stringify(gaps)).toBeGreaterThanOrEqual(0);
}

async function checkTab(page, testInfo, finish, locale) {
  const english = locale === 'en-US';
  const failed = sub('codex', { failure: 'login_expired', observed: SEEN_0920,
    windows: [win('five', { left: 67 }), win('week', { left: 42 })] });
  const what = scene([failed, sub('claude')]);
  what.theme = finish === 'silver' ? 'day' : 'night';
  await openDeck(page, what, english ? 'en' : 'zh-CN', { expect });
  const deck = page.locator('[data-role=te-deck]');
  await expect(deck).toHaveAttribute('data-finish', finish);
  const glass = page.locator('[data-role=te-screen]');
  const row = glass.locator('.te-quota-home-row').filter({ hasText: 'Codex' });
  const numbers = '[data-role=reading-number]';
  await expect(row.locator(numbers)).toHaveText(['67%', '42%']);
  await row.click();
  const heading = glass.locator('.te-lower h2');
  await expect(heading).toContainText(english ? 'Sign-in expired' : '登录过期');
  await expect(heading).toContainText(english ? 'last ok 09:20' : '上次成功 09:20');
  await page.evaluate(() => document.fonts.ready);

  const readings = glass.locator('.te-top[data-single=true]').locator(numbers);
  const retry = glass.locator('.te-lower button[data-act=retry]');
  const subscriptions = glass.locator('.te-lower button[data-act=retry] + button[data-act=subscriptions]');
  const quota = page.locator('[data-role=te-page-key][data-act=page0]');
  const checkReadingAndControls = async () => {
    await expect(readings).toHaveText(['67%', '42%']);
    for (const reading of await readings.all()) await expect(reading).toBeInViewport();
    await expect(retry).toHaveText(english ? 'Retry ⏎' : '重试 ⏎');
    await expect(subscriptions).toHaveText(english ? 'Subscriptions' : '订阅管理');
    for (const key of [retry, subscriptions, quota]) {
      await expect(key).toBeVisible();
      await expect(key).toBeEnabled();
    }
  };

  await glass.focus();
  await expect(glass).toBeFocused();
  await checkReadingAndControls();
  const unfocused = await keyMetrics(subscriptions);
  await page.keyboard.press('Tab');
  await checkReadingAndControls();
  const focused = await page.evaluate(() => document.activeElement?.outerHTML.split('>')[0]);
  await expect(subscriptions, 'Focus after Tab from the glass: ' + focused).toBeFocused();
  await deck.screenshot({ path: testInfo.outputPath(`deck-retained-subscriptions-focus-${finish}-${locale}.png`) });
  await expect(subscriptions).toBeFocused();
  await expect(glass.locator('button:focus-visible[data-act=subscriptions]')).toBeFocused();
  const key = await keyMetrics(subscriptions);
  const primary = await keyMetrics(retry);
  const metrics = JSON.stringify({ finish, locale, unfocused, key, primary });
  console.log(metrics);
  expect(key.outline, metrics).not.toEqual(unfocused.outline);
  expect(key.outline, metrics).not.toEqual(primary.outline);
  expect(key.outline.outlineStyle, metrics).toBe('solid');
  expect(parseFloat(key.outline.outlineWidth), metrics).toBeGreaterThan(0);
  expect(key.outline.outlineColor, metrics).not.toBe('rgba(0, 0, 0, 0)');
  expect(key.left - key.extent, metrics).toBeGreaterThan(primary.right);
  for (const button of [key, primary]) {
    expect(button.scrollWidth, metrics).toBeLessThanOrEqual(button.clientWidth);
  }
  await expectInsideGlass(subscriptions, key.extent);
  await expectInsideGlass(retry);
  await expect(heading.locator('small')).toContainText('09:20');
  await expectInsideGlass(heading.locator('small'));
  for (const reading of await readings.all()) await expectInsideGlass(reading);
  await page.keyboard.press('Tab');
  await expect(quota).toBeFocused();
  await checkReadingAndControls();
}

for (const locale of ['en-US', 'zh-CN']) for (const finish of ['silver', 'black']) {
  test.describe(`${finish} ${locale}`, () => {
    test.use({ locale });
    test('#4117 Tab reaches Subscriptions beside Retry and then leaves the glass',
      async ({ page }, testInfo) => checkTab(page, testInfo, finish, locale));
  });
}
