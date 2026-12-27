// SPDX-License-Identifier: MIT
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';
import { after, openDeck, openSubscriptions, panelTool, scene, SEEN_0920, sub, win } from '../quota-states-fixture.mjs';

async function expectGrey(readings) {
  for (const reading of await readings.all()) {
    await expect(reading).toBeInViewport();
    expect(await reading.evaluate(node => {
      const muted = node.closest('.te-top').querySelector('.te-home-window-label small');
      return getComputedStyle(node).color === getComputedStyle(muted).color;
    })).toBe(true);
  }
}

for (const theme of ['day', 'night']) for (const locale of ['en', 'zh-CN']) {
  test('#2914 failed-reading-user-must-act in Deck, ' + locale + ', ' + theme, async ({ page }, testInfo) => {
    const failed = sub('codex', { failure: 'login_expired', observed: SEEN_0920,
      windows: [win('five', { left: 67 }), win('week', { left: 42 })] });
    const what = scene([failed, sub('claude')]);
    what.theme = theme;
    await page.setViewportSize({ width: 580, height: 528 });
    await openDeck(page, what, locale, { expect });
    const deck = page.locator('[data-role=te-deck]');
    const finish = theme === 'day' ? 'silver' : 'black';
    await expect(deck).toHaveAttribute('data-finish', finish);
    const row = deck.locator('.te-quota-home-row').filter({ hasText: 'Codex' });
    const numbers = '[data-role=reading-number]';
    await expect(row.locator(numbers)).toHaveText(['67%', '42%']);
    await row.click();
    const top = deck.locator('.te-top[data-single=true]');
    const cause = deck.locator('.te-lower h2');
    await expect(cause).toContainText(locale === 'en' ? 'Sign-in expired' : '登录过期');
    await expect(cause).toContainText(locale === 'en' ? 'last ok 09:20' : '上次成功 09:20');
    const readings = top.locator(numbers);
    await expect(readings).toHaveText(['67%', '42%']);
    await expectGrey(readings);
    await page.evaluate(() => document.fonts.ready);
    await deck.screenshot({ path: testInfo.outputPath(`failed-${finish}-${locale}.png`) });
    await expect(deck.locator('[data-role=quota-tape], .te-warning, .te-bar .needle')).toHaveCount(0);
    await expect(top.locator('.te-home-window-row .te-value small')).toHaveCount(0);
  });
}

for (const locale of ['en', 'zh-CN']) for (const showUsed of [false, true]) {
  for (const failure of ['login_expired', 'network']) {
    test(`#2914 failed overage, ${failure}, ${locale}, ${showUsed ? 'used' : 'remaining'}`, async ({ page }) => {
      const failed = sub('codex', { failure, observed: SEEN_0920, windows: [win('five', { left: 0, full: true })] });
      await openDeck(page, scene([failed], { scope: failed.id, showUsed }), locale, { expect });
      const deck = page.locator('[data-role=te-deck]');
      const value = deck.locator('.te-top[data-single=true] .te-home-window-row .te-value');
      const number = value.locator('[data-role=reading-number]');
      await expect(number).toHaveText(showUsed ? '100%' : '0%');
      await expectGrey(number);
      const note = value.locator('small');
      await expect(note).toHaveText(locale === 'en' ? 'Overage' : '超额按量');
      await expect(note).toBeInViewport();
      await expect(deck.locator('[data-role=quota-tape], .te-warning, .te-bar .needle')).toHaveCount(0);
      await expect(deck.locator('.te-lower h2')).toContainText(locale === 'en' ? 'last ok 09:20' : '上次成功 09:20');
      await expect(deck.locator('.te-lower .te-badge')).toHaveCount(failure === 'login_expired' ? 1 : 0);
    });
  }
}

const instant = '2026-11-04T12:30:00Z';

function failedDisplay() {
  const data = sampleWithDetails();
  const [row] = data.projection.rows;
  const [account] = row.accounts;
  const expiresAt = '2026-11-04T13:00:00Z';
  row.expiresAt = expiresAt;
  account.freshUntil = expiresAt;
  account.windows = [{ ...account.windows[0], remainingPercent: 67, label: { en: '5 hours', zh: '5 小时' },
    durationSeconds: 18000, role: 'session', resetsAt: expiresAt, validUntil: expiresAt, displayUntil: expiresAt }];
  data.projection.rows = [row];
  data.subscriptions = data.subscriptions.filter(group => group.subscriptionRef === account.subscriptionRef);
  return data;
}

test('PA-10 keeps the last successful reading dated and never forecasts a failed read', async ({ browser }) => {
  const page = await browser.newPage({ timezoneId: 'UTC' });
  try {
    await page.clock.setFixedTime(new Date(instant));
    await page.goto('/?skin=te&pageId=' + pageId);
    const send = commands();
    const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
    expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell })).toBe(true);
    expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
    const data = failedDisplay();
    const [row] = data.projection.rows;
    const [account] = row.accounts;
    data.projection.rows = [row];
    row.state = 'failed';
    Object.assign(account, { observedAt: '2026-11-04T11:52:00Z', valueState: 'retained',
      lastFailure: { code: 'network', at: '2026-11-04T12:29:00Z' } });
    Object.assign(account.windows[0], { current: false, displayUntil: '2026-11-04T13:00:00Z' });
    expect(await receive('display', { data })).toBe(true);
    const screen = page.locator('[data-role=te-screen]');
    await expect(screen).toContainText('67%');
    await expect(screen).toContainText('11:52');
    await expect(screen).not.toContainText(/12:29|available:|runs? out|at current pace|at this pace/i);
    await expect(screen.locator('.te-warning')).toHaveCount(0);
    // #2837: the lane keeps the grey band and the reset mark of the value the row still shows.
    const lane = screen.locator('[data-role=tape-lane]');
    await expect(lane.locator('.te-tape-retained')).toBeVisible();
    await expect(lane.locator('.te-tape-retained-reset')).toBeVisible();

    // D943: with no value left only a cause the user must act on keeps the place.
    row.state = 'needs_action';
    Object.assign(account, { route: 'unknown', observedAt: null, valueState: 'none', windows: [],
      lastFailure: { code: 'login_expired', at: '2026-11-04T12:29:00Z' } });
    expect(await receive('display', { data })).toBe(true);
    await expect(screen).toContainText(/can't read/i);
    // With no last value the lane itself says so, in one line inside the strip.
    const unread = lane.locator('.te-tape-unread');
    await expect(unread).toHaveText("Can't read");
    await expect(unread).toBeVisible();
    const [word, box] = [await unread.boundingBox(), await lane.boundingBox()];
    expect(word.height).toBeLessThanOrEqual(box.height);
    expect(word.x + word.width).toBeLessThanOrEqual(box.x + box.width);
    // The "now" line must not run through the words.
    const line = await screen.locator('.te-tape-now').boundingBox();
    expect(word.x).toBeGreaterThanOrEqual(line.x + line.width);
    await expect(lane.locator('.te-tape-retained, .te-tape-retained-reset')).toHaveCount(0);
    await expect(screen).not.toContainText(/greyed numbers|67%|11:52|12:29|available:|runs? out|at current pace|at this pace/i);
  } finally {
    await page.close();
  }
});

// #2512 CKP-08: the All rows are narrow. The time or day of a failed reading must not be cut off there; the account header and
// the detail keep the long words.
const failedDays = [
  { name: 'earlier today', observedAt: '2026-11-04T09:00:00Z', en: ["Can't read · 09:00", "Can't read · last read 09:00", '09:00'],
    'zh-CN': ['读不到 · 09:00', '读不到 · 上次成功 09:00', '09:00'] },
  { name: 'yesterday', observedAt: '2026-11-03T09:00:00Z', en: ["Can't read · yday", "Can't read · last read yesterday", 'yesterday'],
    'zh-CN': ['读不到 · 昨天', '读不到 · 上次成功 昨天', '昨天'] },
  { name: '10/29', observedAt: '2026-10-29T09:00:00Z', en: ["Can't read · 10/29", "Can't read · last read 10/29", '10/29'],
    'zh-CN': ['读不到 · 10/29', '读不到 · 上次成功 10/29', '10/29'] },
];

for (const theme of ['day', 'night']) for (const locale of ['en', 'zh-CN']) for (const day of failedDays) {
  test(`CKP-08: a failed reading from ${day.name} keeps its whole time or day in Quota All and Usage All: ${locale}, ${theme}`, async ({ browser }) => {
    const [short, long, when] = day[locale];
    const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });
    try {
      await page.clock.setFixedTime(new Date(instant));
      await page.goto('/?skin=te&pageId=' + pageId);
      const send = commands();
      const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
      expect(await receive('load', { appearance: { ...appearance, theme, locale, reduceMotion: true }, shell })).toBe(true);
      expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
      const data = sampleWithDetails();
      for (const row of data.projection.rows.slice(0, 2)) {
        row.state = 'failed';
        Object.assign(row.accounts[0], { observedAt: day.observedAt, valueState: 'retained',
          lastFailure: { code: 'network', at: '2026-11-04T12:29:00Z' } });
        for (const window of row.accounts[0].windows) Object.assign(window, { current: false, displayUntil: '2026-11-05T00:00:00Z' });
      }
      expect(await receive('display', { data })).toBe(true);
      expect(await page.locator('[data-role=te-deck]').getAttribute('data-finish')).toBe(theme === 'day' ? 'silver' : 'black');
      await page.evaluate(() => document.fonts.ready);
      const uncut = async statuses => {
        await expect(statuses).toHaveText([short, short]);
        for (const [scroll, client] of await statuses.evaluateAll(nodes => nodes.map(node => [node.scrollWidth, node.clientWidth]))) {
          expect(client).toBeGreaterThan(0);
          expect(scroll).toBeLessThanOrEqual(client);
        }
      };
      const names = /Codex|Claude Code/;
      await uncut(page.locator('.te-quota-home-row').filter({ hasText: names }).locator('small.te-name'));
      await page.getByRole('button', { name: locale === 'en' ? 'Usage' : '用量', exact: true }).click();
      const usageRows = page.locator('[data-role=te-usage-rows]');
      await uncut(usageRows.getByRole('row').filter({ hasText: names }).locator('.te-usage-name small'));

      // One account: the header says it in the long words, and so does the last successful read below.
      await page.getByRole('button', { name: locale === 'en' ? 'Quota' : '额度', exact: true }).click();
      await page.getByRole('button', { name: /Codex/ }).first().click();
      await expect(page.locator('.te-home-plan')).toHaveText(long);
      await expect(page.locator('[data-role=te-screen]')).toContainText((locale === 'en' ? 'last ok ' : '上次成功 ') + when);
    } finally {
      await page.close();
    }
  });
}

// #2883: Kiro's update cause is the longest heading a kept reading can have, so the time moves under it.
for (const locale of ['en', 'zh-CN']) {
  test('#2883 Kiro kept reading from yesterday shows the whole cause, time and button, ' + locale, async ({ page }) => {
    const failed = sub('kiro', { name: 'Kiro', ref: '0000000000000036', failure: 'schema_changed', observed: after(-1440) });
    await page.setViewportSize({ width: 580, height: 528 });
    await openDeck(page, scene([failed, sub('claude')]), locale, { expect });
    const deck = page.locator('[data-role=te-deck]');
    await deck.locator('.te-quota-home-row').filter({ hasText: 'Kiro' }).click();
    const lower = deck.locator('.te-lower');
    await expect(lower.locator('h2')).toContainText(locale === 'en'
      ? 'Answer format changed; needs a ModelPlan update' : '返回格式变了，需更新 ModelPlan');
    await expect(lower.locator('h2 small')).toContainText(locale === 'en' ? 'last ok yesterday' : '上次成功 昨天');
    await page.evaluate(() => document.fonts.ready);
    expect(await lower.evaluate(node => {
      const box = node.getBoundingClientRect();
      return [...node.querySelectorAll('h2, h2 small, button')].every(part => {
        const own = part.getBoundingClientRect();
        return own.right <= box.right && own.bottom <= box.bottom;
      }) && node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight;
    })).toBe(true);
  });

  test('#2883 Kiro in Subscriptions says the short status and the sentence in the opened row, ' + locale, async ({ page }) => {
    const kiro = panelTool('codex', { id: 'kiro', tool: 'kiro', name: 'Kiro', status: 'failed',
      reason: 'schema_changed', last: '09:20', actions: ['update', 'dismiss'] });
    await openSubscriptions(page, [kiro], locale, { expect });
    const status = page.locator('.te-sub-status');
    await expect(status).toContainText(locale === 'en' ? 'Needs update' : '需更新');
    expect(await status.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.getByRole('button', { name: /Kiro/ }).first().click();
    await expect(page.locator('.te-sub-cause')).toHaveText(locale === 'en'
      ? 'Answer format changed; needs a ModelPlan update' : '返回格式变了，需更新 ModelPlan');
    await expect(page.locator('.te-sub-cause')).toBeInViewport({ ratio: 1 });
  });
}
