// SPDX-License-Identifier: MIT
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';
import { after, openDeck, openSubscriptions, panelTool, scene, SEEN_0920, sub, win } from '../quota-states-fixture.mjs';
import { causeWords } from '../quota-display-fixture.mjs';
import { cutLines } from '../text-fit.mjs';
import { readFileSync } from 'node:fs';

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
    await page.evaluate(() => document.fonts.ready);
    const status = row.locator('strong small');
    await expect(status).toHaveAttribute('title', locale === 'en' ? "Can't read · last read 09:20" : '读不到 · 上次成功 09:20');
    await expect(status).toContainText('09:20');
    expect(await cutLines(status)).toEqual([]);
    await row.click();
    const top = deck.locator('.te-top[data-single=true]');
    const cause = deck.locator('.te-lower h2');
    await expect(cause).toContainText(locale === 'en' ? 'Sign-in expired' : '登录过期');
    await expect(cause).toContainText(locale === 'en' ? 'last ok 09:20' : '上次成功 09:20');
    await expect(deck.locator('.te-lower p').last()).toHaveText(locale === 'en' ? 'Sign in to Codex again' : '重新登录 Codex 后再读');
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
    await expect(screen.locator('.te-quota-home-row strong small')).toHaveAttribute('title', "Can't read · last read 11:52");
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
    await expect(screen.locator('[title*="11:52"]')).toHaveCount(0);
    await expect(screen).not.toContainText(/greyed numbers|67%|11:52|12:29|available:|runs? out|at current pace|at this pace/i);
  } finally {
    await page.close();
  }
});

// #3543: less than a pixel too wide is cut too. The letters are spaced so that the long words are that much wider than the
// column, or exactly as wide, whatever font the machine draws; the scale stands for a Deck drawn smaller or larger.
for (const scale of [1, 0.85, 1.25]) {
  test(`#3543 a failed line under a pixel too wide takes the short dated words (zh-CN, scale ${scale})`, async ({ page }) => {
    const long = '读不到 · 上次成功 10/29', short = '读不到 · 10/29';
    await page.clock.setFixedTime(new Date(instant));
    await page.goto('/?skin=te&pageId=' + pageId);
    const send = commands();
    const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
    expect(await receive('load', { appearance: { ...appearance, locale: 'zh-CN', reduceMotion: true }, shell })).toBe(true);
    expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
    const failedAt = observedAt => {
      const data = failedDisplay();
      const account = data.projection.rows[0].accounts[0];
      data.projection.rows[0].state = 'failed';
      Object.assign(account, { observedAt, valueState: 'retained', lastFailure: { code: 'network', at: '2026-11-04T12:29:00Z' } });
      for (const window of account.windows) Object.assign(window, { current: false, displayUntil: '2026-11-05T00:00:00Z' });
      return data;
    };
    const status = page.locator('.te-quota-home-row').filter({ hasText: 'Codex' }).locator('strong small');
    expect(await receive('display', { data: failedAt('2026-11-03T09:20:00Z') })).toBe(true);
    await page.evaluate(() => document.fonts.ready);
    // The long words as this machine draws them, and the column, both in the line's own pixels.
    const [drawn, column] = await status.evaluate((node, words) => {
      const probe = node.cloneNode();
      probe.textContent = words;
      node.after(probe);
      const text = document.createRange();
      text.selectNodeContents(probe);
      const widths = [text.getBoundingClientRect().width, probe.getBoundingClientRect().width];
      probe.remove();
      return widths;
    }, long);
    await page.evaluate(() => {
      const sheet = new CSSStyleSheet();
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      window.fitSheet = sheet;
    });
    const space = over => page.evaluate(([spacing, scale]) => window.fitSheet.replaceSync(
      `.te-quota-home-row strong small { letter-spacing: ${spacing}px } [data-role=te-deck] { transform: scale(${scale}); transform-origin: 0 0 }`),
      [(column + over - drawn) / [...long].length, scale]);

    await space(0.4);
    expect(await receive('display', { data: failedAt('2026-10-29T09:20:00Z') })).toBe(true);
    await expect(status).toHaveAttribute('title', long);
    // The premise: whole pixels call the long words whole in this column.
    expect(await status.evaluate((node, words) => {
      const probe = node.cloneNode();
      probe.textContent = words;
      node.after(probe);
      const whole = probe.scrollWidth <= probe.clientWidth;
      probe.remove();
      return whole;
    }, long)).toBe(true);
    expect(await cutLines(status, long)).toEqual([long]);
    await expect(status).toHaveText(short);
    expect(await cutLines(status)).toEqual([]);

    // Exactly as wide as the column fits. Another day in between, so the line is drawn and measured again.
    await space(0);
    expect(await receive('display', { data: failedAt('2026-11-03T09:20:00Z') })).toBe(true);
    expect(await receive('display', { data: failedAt('2026-10-29T09:20:00Z') })).toBe(true);
    await expect(status).toHaveText(long);
    expect(await cutLines(status)).toEqual([]);
  });
}

// #2512 CKP-08: the All rows are narrow. Quota keeps the date visible and the full wording in the title.
const failedDays = [
  { name: 'earlier today', observedAt: '2026-11-04T09:20:00Z', en: ["Can't read · 09:20", "Can't read · last read 09:20", '09:20'],
    'zh-CN': ['读不到 · 09:20', '读不到 · 上次成功 09:20', '09:20'] },
  { name: 'yesterday', observedAt: '2026-11-03T09:20:00Z', en: ["Can't read · yday", "Can't read · last read yesterday", 'yesterday'],
    'zh-CN': ['读不到 · 昨天', '读不到 · 上次成功 昨天', '昨天'] },
  { name: '10/29', observedAt: '2026-10-29T09:20:00Z', en: ["Can't read · 10/29", "Can't read · last read 10/29", '10/29'],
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
        for (const client of await statuses.evaluateAll(nodes => nodes.map(node => node.clientWidth))) expect(client).toBeGreaterThan(0);
        expect(await cutLines(statuses)).toEqual([]);
      };
      const names = /Codex|Claude Code/;
      const quota = page.locator('.te-quota-home-row').filter({ hasText: names }).locator('small.te-name');
      await expect(quota).toHaveCount(2);
      for (const status of await quota.all()) {
        await expect(status).toHaveAttribute('title', long);
        const fits = !(await cutLines(status, long)).length;
        await expect(status).toHaveText(fits ? long : short);
        expect(await cutLines(status)).toEqual([]);
      }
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

const { causes } = JSON.parse(readFileSync(new URL('../../shared/cause-words.json', import.meta.url)));
const longest = causes.reduce((a, b) => a.text.en.length > b.text.en.length ? a : b);
const retired = causes.find(cause => cause.code === 'unsupported_client' && cause.tools.includes('gemini'));
for (const [cause, kept] of [[retired, false], [longest, false], [retired, true]]) {
  test('the whole English cause wraps inside the glass for ' + cause.code + (kept ? ' with a kept reading' : ''), async ({ page }) => {
    const failed = sub('gemini', { failure: cause.code, state: kept ? 'stale' : 'needs_action',
      reason: kept ? 'stale_reading' : cause.code, placeholder: !kept });
    const what = scene([failed, sub('claude')]);
    const row = what.data.projection.rows[0];
    const reason = { code: cause.code, class: cause.class, text: cause.text };
    if (kept) row.reason.class = 'reading';
    else row.reason = reason;
    row.nextStep = { action: kept ? 'refresh' : 'none', text: cause.nextStep };
    Object.assign(row.accounts[0].lastFailure, { ...reason, action: 'none', nextStep: cause.nextStep });
    await page.setViewportSize({ width: 580, height: 528 });
    await openDeck(page, what, 'en', { expect });
    await page.locator('.te-quota-home-row').filter({ hasText: 'Gemini' }).click();
    const lower = page.locator('.te-lower');
    const heading = lower.locator('h2');
    await expect(heading).toContainText(cause.text.en);
    if (kept) {
      await expect(heading.locator('.te-badge')).toHaveCount(0);
      await expect(heading.locator('small')).toHaveText(/^last ok .+/);
    } else {
      await expect(heading.locator('.te-badge')).toHaveText('?');
    }
    await expect(lower.locator('p')).toHaveText(cause.nextStep.en);
    await expect(lower.locator('[data-act=retry]')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready);
    expect(await heading.evaluate(node => {
      const glass = node.parentElement.getBoundingClientRect();
      const text = document.createRange();
      text.selectNodeContents(node);
      const lines = [...text.getClientRects()].filter(rect => rect.width > 0);
      const lineHeight = parseFloat(getComputedStyle(node).lineHeight);
      return node.parentElement.scrollWidth <= node.parentElement.clientWidth &&
        node.offsetHeight > lineHeight && node.offsetHeight <= 2 * lineHeight + 1 &&
        lines.every(rect => rect.right <= glass.right && rect.bottom <= glass.bottom);
    })).toBe(true);
  });
}

// #4292: GLM was read with the earlier key, so its last figures stay beside the reason, the step and the button.
for (const [locale, language] of [['en', 'en'], ['zh-CN', 'zh']]) {
  test('#4292 an unconfirmed key save names itself and its step on the Deck, uncut, ' + locale, async ({ page }) => {
    const cause = causeWords('zai', 'key_save_unconfirmed');
    const what = scene([sub('zai', { name: 'GLM', ref: '0000000000000036', failure: 'key_save_unconfirmed', observed: after(-80) }), sub('claude')]);
    const row = what.data.projection.rows[0];
    row.reason = { code: 'key_save_unconfirmed', class: 'user_must_act', text: cause.text };
    row.nextStep = { action: 'open_settings_consent', text: cause.nextStep };
    await page.setViewportSize({ width: 580, height: 528 });
    await openDeck(page, what, locale, { expect });
    const deck = page.locator('[data-role=te-deck]');
    await deck.locator('.te-quota-home-row').filter({ hasText: 'GLM' }).click();
    const lower = deck.locator('.te-lower');
    await expect(lower.locator('h2')).toContainText(cause.text[language]);
    await expect(lower.locator('p').last()).toHaveText(cause.nextStep[language]);
    await expect(lower.locator('.te-badge')).toHaveText('?');
    await expect(lower).not.toContainText(/Keychain|钥匙串/);
    await expect(lower.locator('[data-act=retry]')).toHaveCount(0);
    await expect(lower.locator('[data-primary][data-act=subscriptions]')).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await lower.evaluate(node => {
      const box = node.getBoundingClientRect();
      return [...node.querySelectorAll('h2, h2 small, p, button')].every(part => {
        const own = part.getBoundingClientRect();
        return own.right <= box.right && own.bottom <= box.bottom;
      }) && node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight;
    })).toBe(true);
  });
}

// #2883: the update cause and its step must fit alongside the date and button.
for (const locale of ['en', 'zh-CN']) {
  const language = locale === 'en' ? 'en' : 'zh';
  const cause = causeWords('kiro', 'schema_changed');
  const reason = cause.text[language];
  const step = cause.nextStep[language];
  test('#2883 Kiro kept reading from yesterday shows the whole cause, step, time and button, ' + locale, async ({ page }) => {
    const failed = sub('kiro', { name: 'Kiro', ref: '0000000000000036', failure: 'schema_changed', observed: after(-1440) });
    const what = scene([failed, sub('claude')]);
    const row = what.data.projection.rows[0];
    row.reason.class = 'nothing_to_do';
    row.accounts[0].lastFailure.action = 'update_cli';
    row.nextStep = { action: 'update_cli', text: { en: 'Update ModelPlan', zh: '更新 ModelPlan' } };
    await page.setViewportSize({ width: 580, height: 528 });
    const { receive, settings } = await openDeck(page, what, locale, { expect });
    const deck = page.locator('[data-role=te-deck]');
    await deck.locator('.te-quota-home-row').filter({ hasText: 'Kiro' }).click();
    const lower = deck.locator('.te-lower');
    await expect(lower.locator('h2')).toContainText(reason);
    await expect(lower.locator('h2 small')).toContainText(locale === 'en' ? 'last ok yesterday' : '上次成功 昨天');
    await expect(lower.locator('.te-badge, .te-muted')).toHaveCount(0);
    // #4288: the step is drawn only when the updater's button stands under it.
    for (const theme of ['day', 'night']) for (const teCanUpdate of [true, false]) {
      await receive('appearance', { ...settings, theme, teCanUpdate });
      await expect(deck).toHaveAttribute('data-finish', theme === 'day' ? 'silver' : 'black');
      await expect(lower.locator('p')).toHaveText(teCanUpdate ? [step] : []);
      await expect(lower.locator('button')).toHaveCount(1);
      await expect(lower.locator(`[data-act=${teCanUpdate ? 'update' : 'subscriptions'}]`)).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      expect(await lower.evaluate(node => {
        const box = node.getBoundingClientRect();
        return [...node.querySelectorAll('h2, h2 small, p, button')].every(part => {
          const own = part.getBoundingClientRect();
          return own.right <= box.right && own.bottom <= box.bottom;
        }) && node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight;
      })).toBe(true);
      await deck.screenshot({ path: test.info().outputPath(
        `kept-step-${teCanUpdate ? 'updater' : 'no-updater'}-${theme === 'day' ? 'silver' : 'black'}-${locale}.png`) });
    }
  });

  test('#2883 Kiro in Subscriptions wraps the engine cause and shows its step in the opened row, ' + locale, async ({ page }) => {
    const kiro = panelTool('kiro', { tool: 'kiro', name: 'Kiro', status: 'failed', reason: 'schema_changed',
      reasonLabel: reason, reasonStep: step, reasonClass: 'nothing_to_do', last: '09:20', actions: ['update', 'dismiss'] });
    await openSubscriptions(page, [kiro], locale, { expect });
    const status = page.locator('.te-sub-status');
    await expect(status).toContainText(reason);
    await page.evaluate(() => document.fonts.ready);
    expect(await status.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true);
    await page.getByRole('button', { name: /Kiro/ }).first().click();
    const disclosure = page.locator('.te-sub-disclosure');
    await expect(disclosure).not.toContainText(reason);
    const instruction = disclosure.locator('.te-sub-step');
    await expect(instruction).toHaveText(step);
    await expect(instruction).toBeInViewport({ ratio: 1 });
    const gap = await instruction.evaluate(node =>
      node.nextElementSibling.getBoundingClientRect().top - node.getBoundingClientRect().bottom);
    expect(gap).toBeCloseTo(6, 0);
    for (const [theme, reasonLabel, reasonStep] of [['night', '', step], ['day', '', undefined]]) {
      const accepted = await page.evaluate(({ tool, locale, theme }) => window.modelPlanTEPanel.receive({
        version: 1, locale, theme, reduceMotion: true, appearance: 'system', motion: 'system', contrast: false,
        channel: 'stable', canUpdate: true, keySounds: false, haptics: true, selfTest: true, appVersion: '1.0.0',
        subscriptionTools: [tool], subscriptionFocus: tool.id,
      }), { tool: { ...kiro, reasonLabel, reasonStep }, locale, theme });
      expect(accepted).toBe(true);
      await expect(page.locator('[data-sub-row=kiro] [data-sub-action=update]')).toBeVisible();
      await expect(disclosure.locator('dl > div').first()).toBeVisible();
      if (reasonStep) await expect(instruction).toHaveText(step);
      else await expect(disclosure.locator('p')).toHaveCount(0);
    }
  });

  test('#4288 Subscriptions without an updater leaves out the step that names it, ' + locale, async ({ page }) => {
    const kiro = panelTool('kiro', { tool: 'kiro', name: 'Kiro', status: 'failed', reason: 'schema_changed',
      reasonLabel: reason, reasonStep: step, reasonClass: 'nothing_to_do', last: '09:20', actions: ['dismiss'] });
    const checked = causeWords('codex', 'parse_error');
    const codex = panelTool('codex', { tool: 'codex', name: 'Codex', status: 'failed', reason: 'parse_error',
      reasonLabel: checked.text[language], reasonStep: checked.nextStep[language], reasonClass: checked.class,
      last: '09:20', actions: ['dismiss'] });
    await openSubscriptions(page, [kiro, codex], locale, { expect });
    for (const tool of [kiro, codex]) {
      await page.locator(`[data-sub-row="${tool.id}"] [data-sub-action=expand]`).click();
      const disclosure = page.locator('.te-sub-disclosure');
      await expect(disclosure.locator('dl > div').first()).toBeVisible();
      await expect(disclosure.locator('.te-sub-step')).toHaveCount(0);
      await expect(disclosure).not.toContainText(tool.reasonStep);
      await expect(page.locator(`[data-sub-row="${tool.id}"] [data-sub-action=update]`)).toHaveCount(0);
    }
  });

  test('signed-out subscriptions show the engine step once above the Retry answer, ' + locale, async ({ page }) => {
    const tools = ['kiro', 'cursor'].map(id => {
      const signedOut = causeWords(id, 'not_signed_in');
      return panelTool(id, { tool: id, name: id === 'kiro' ? 'Kiro' : 'Cursor', status: 'signed-out', reason: 'not_signed_in', reasonLabel: signedOut.text[language],
        reasonStep: signedOut.nextStep[language], reasonClass: signedOut.class, actions: ['retry'],
        notice: locale === 'en' ? 'Retries at 14:06' : '14:06 自动重试' });
    });
    await openSubscriptions(page, tools, locale, { expect });
    for (const tool of tools) {
      const row = page.locator(`[data-sub-row="${tool.id}"]`);
      const status = row.locator('.te-sub-status > span');
      await expect(status).toHaveText((locale === 'en' ? 'Signed out' : '未登录') + ' ' + tool.reasonStep + tool.notice);
      await expect(status.locator('small')).toHaveText([tool.reasonStep, tool.notice]);
      await row.locator('[data-sub-action=expand]').click();
      await expect(page.locator('.te-sub-disclosure')).not.toContainText(tool.reasonStep);
    }
  });
}

for (const [id, failure, action] of [
  ['kiro', 'schema_changed', 'update_cli'], ['codex', 'parse_error', 'update_cli'],
  ['gemini', 'unsupported_client', 'none'], ['codex', 'network', 'refresh'],
]) {
  test('#4196 kept ' + failure + ' uses the account recovery with and without an updater', async ({ page }) => {
    const kept = sub(id, { name: id, ref: '0000000000000036', failure, state: 'stale', reason: 'stale_reading' });
    const what = scene([kept], { scope: id });
    const row = what.data.projection.rows[0];
    row.nextStep = { action: 'refresh', text: { en: 'Refresh', zh: '刷新' } };
    const cause = causeWords(id, failure);
    expect(cause.action).toBe(action);
    Object.assign(row.accounts[0].lastFailure, cause);
    const { receive, settings } = await openDeck(page, what, 'en', { expect });
    const lower = page.locator('.te-lower');
    for (const teCanUpdate of [false, true]) {
      await receive('appearance', { ...settings, teCanUpdate });
      await expect(lower.locator('h2')).toContainText(cause.text.en);
      await expect(lower.locator('.te-badge, .te-muted, .te-warning')).toHaveCount(0);
      await expect(lower.locator('button')).toHaveText(action === 'none' ? [] : [
        action === 'refresh' ? 'Retry now' : teCanUpdate ? 'Check for updates' : 'Subscriptions',
      ]);
      await expect(lower.locator('p')).toHaveText(action === 'update_cli' && !teCanUpdate ? [] : [cause.nextStep.en]);
    }
    if (action === 'update_cli') {
      await lower.locator('[data-act=update]').click();
      expect(await page.evaluate(() => window.sent.at(-1).action)).toBe('teCheckUpdates');
    }
  });
}
