// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { acceptanceFixture, NOW, seed } from '../acceptance-fixture.mjs';
import { assertChartOrder } from '../chart-order.mjs';
import { appearance, commands, pageId } from '../fixture.mjs';

test.use({ timezoneId: 'UTC' });

async function open(page, scenario, selection = {}) {
  const { data, load } = acceptanceFixture(scenario);
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(() => {
    window.cockpitMessages = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage(message) { window.cockpitMessages.push(message); } } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = async (type, payload) => {
    const rejection = await page.evaluate(raw => window.modelPlanCockpit.receive(raw)
      ? null : window.modelPlanCockpit.reject(), send(type, payload));
    expect(rejection, type + ' message rejection').toBe(null);
  };
  await receive('load', { ...load, shell: { ...load.shell, ...selection }, appearance: { ...appearance, reduceMotion: true } });
  await receive('visibility', { visible: true, occluded: false, key: true });
  await receive('display', { data });
  return receive;
}

test('#3844: four cached subscriptions keep the Glance page pending until nine arrive', async ({ page }) => {
  const receive = await open(page, 'normal', { scopeRevision: 1, glanceOffset: 7 });
  const keys = page.locator('[data-role=te-subscription]:not([disabled])');
  await expect(keys).toHaveCount(4);
  await expect(keys.first()).toHaveAccessibleName('1 · Codex');
  await receive('display', { data: acceptanceFixture('nine').data });
  await expect(page.locator('[data-role=page-index]')).toHaveText('2/3');
  await expect(keys.first()).toHaveAccessibleName(`1 · ${seed.accounts[4].name}`);
});

test('#3844: a new All selection cancels a pending Glance page', async ({ page }) => {
  const receive = await open(page, 'normal', { scopeRevision: 1, glanceOffset: 7 });
  const { load, data } = acceptanceFixture('nine');
  await receive('shell', { ...load.shell, scopeRevision: 2 });
  await receive('display', { data });
  await expect(page.locator('[data-role=page-index]')).toHaveText('1/3');
});

test('#3844: the Glance overflow opens All on the page containing the first omitted row', async ({ page }) => {
  const selection = { scopeRevision: 1, glanceOffset: 7 };
  const receive = await open(page, 'nine', selection);
  const bank = page.locator('[data-role=page-index]');
  await expect(bank).toHaveText('2/3');
  await expect(page.locator('[data-role=te-all]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-role=te-next]').click();
  await expect(bank).toHaveText('3/3');
  const { load } = acceptanceFixture('nine');
  await receive('shell', { ...load.shell, ...selection, busy: true });
  await expect(bank).toHaveText('3/3');
  await receive('shell', { ...load.shell, ...selection, scopeRevision: 2 });
  await expect(bank).toHaveText('2/3');
});

for (const scenario of ['normal', 'where', 'warning', 'unknown-reset', 'gap', 'exhausted', 'pay-as-you-go', 'refilled', 'read-failed',
  'stale', 'extra-reset', 'consent', 'reading', 'empty', 'readers-off', 'one', 'six', 'nine', 'alerts', 'hidden', 'keychain-denied']) {
  test(`acceptance display accepts ${scenario}`, async ({ page }) => {
    await open(page, scenario);
    await expect(page.locator('[data-role=te-deck]')).toBeVisible();
    if (scenario === 'normal') {
      const keys = page.locator('[data-role=te-subscription]:not([disabled])');
      await expect(keys).toHaveCount(4);
      assertChartOrder(await keys.evaluateAll(nodes => nodes.map(node => ({
        id: node.getAttribute('aria-label'), pos: node.getBoundingClientRect().y,
      }))), ['1 · Codex', '2 · Claude Code', '3 · Cursor', '4 · Gemini CLI'], 'acceptance subscription key order');
      await expect(page.getByRole('row').filter({ hasText: 'Codex' })).toContainText('79%');
    }
    if (scenario === 'hidden') {
      await expect(page.getByRole('button', { name: /Codex/ })).toHaveCount(0);
    }
  });
}

test('paged subscription keys select the manifest account and scope', async ({ page }) => {
  for (const scenario of ['five', 'six', 'nine']) {
    await open(page, scenario);
    const accounts = seed.accounts.slice(0, seed.cases[scenario].accountCount);
    const keys = page.locator('[data-role=te-subscription]');
    const next = page.locator('[data-role=te-next]');
    const pages = Math.ceil(accounts.length / 4);
    for (let bank = 0; bank < pages; bank++) {
      await expect(page.locator('[data-role=page-index]')).toHaveText(`${bank + 1}/${pages}`);
      const visible = accounts.slice(bank * 4, (bank + 1) * 4);
      for (const [index, account] of visible.entries()) {
        const key = keys.nth(index);
        await expect(key).toHaveAccessibleName(`${index + 1} · ${account.name}`);
        await key.click();
        await expect(key).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('.te-screen-title b')).toHaveText('Quota · ' + account.name);
        const scope = await page.evaluate(() => window.cockpitMessages
          .map(message => typeof message === 'string' ? JSON.parse(message) : message)
          .filter(message => message.action === 'scopeSelect').at(-1)?.key);
        expect(scope).toBe(account.ref);
      }
      for (let index = visible.length; index < 4; index++) await expect(keys.nth(index)).toBeDisabled();
      await next.click();
    }
    await expect(page.locator('[data-role=page-index]')).toHaveText(`1/${pages}`);
  }
});

test('normal renders today’s clock, ordered hours and per-subscription model usage', async ({ page }) => {
  await open(page, 'normal');
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  const bars = page.locator('[data-role=te-usage-bar]');
  await expect(bars).toHaveCount(24);
  await expect(bars.nth(12)).toHaveAttribute('data-current', 'true');
  await expect(bars.nth(13)).toHaveAttribute('data-future', 'true');
  assertChartOrder(await bars.evaluateAll(nodes => nodes.map((node, index) => ({
    id: String(index), pos: node.getBoundingClientRect().x,
  }))), Array.from({ length: 24 }, (_, index) => String(index)), 'today’s hour order');
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(page.locator('[data-role=te-usage-rows]')).toContainText('Alpha');
});

test('Where shows the four synthetic sessions and their 20K project', async ({ page }) => {
  await open(page, 'where');
  await page.getByRole('button', { name: 'Where', exact: true }).click();
  const sessions = page.locator('[data-role=te-where-sessions]');
  for (const name of ['codex', 'claude', 'cursor', 'gemini']) {
    await expect(sessions).toContainText(name + ' work');
  }
  await expect(page.locator('[data-role=te-where-projects]')).toContainText('20K');
});

test('the weekly reminder is unread on first open', async ({ page }) => {
  await open(page, 'alerts');
  const key = page.locator('[data-role=te-alert]');
  await expect(key).toHaveAttribute('data-unread', /^[1-9]\d*$/);
  await key.press('Enter');
  await expect(page.locator('[data-role=te-reminder-list]')).toContainText('Codex');
});
