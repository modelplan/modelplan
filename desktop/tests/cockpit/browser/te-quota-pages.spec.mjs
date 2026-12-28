// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { acceptanceFixture, NOW } from '../acceptance-fixture.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';

const now = Date.parse(NOW);
const role = (name) => `[data-role="${name}"]`;

async function open(page, scenario, theme, locale, edit, form = 'deck') {
  const { data, load } = acceptanceFixture(scenario);
  const payload = edit?.(data) ?? data;
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date(now));
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId + '&form=' + form);
  const send = commands();
  const receive = async (type, payload) => {
    const error = await page.evaluate(raw => window.modelPlanCockpit.receive(raw)
      ? null : window.modelPlanCockpit.reject(), send(type, payload));
    expect(error, type + ' rejected').toBeNull();
  };
  const settings = { ...appearance, theme, locale, reduceMotion: true };
  await receive('load', { shell, ...load, appearance: settings });
  await receive('visibility', { visible: true, occluded: false, key: true });
  await receive('display', { data: payload });
  return { receive, data: payload, settings };
}

test.use({ timezoneId: 'UTC' });

test('#3165 Quota All highlights the dash for the focused numbered key', async ({ page }) => {
  await open(page, 'normal', 'day', 'en');
  const rows = page.locator('.te-quota-home-row[data-lcd-key]');
  const ticks = rows.locator(role('quota-home-tick'));
  await expect(rows.first()).toBeVisible();
  await expect(ticks).toHaveCount(await rows.count());
  const key = page.locator('[data-role=te-subscription][data-act="0"]');
  const tick = page.locator('[data-lcd-key="0"]').locator(role('quota-home-tick'));
  await expect(tick).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await key.focus();
  await expect(tick).toHaveCSS('background-color', 'rgb(240, 240, 236)');
  await expect(ticks.nth(1)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('Q-10, #2990: a selected failure keeps the last valid numbers in grey, as All does', async ({ page }) => {
  await open(page, 'read-failed', 'day', 'zh-CN');
  const claude = page.locator('.te-quota-home-row').filter({ hasText: 'Claude Code' });
  await expect(claude.locator(role('reading-number'))).toHaveCount(2);
  await page.keyboard.press('2');
  await expect(page.locator('.te-lower')).toContainText('没有读取权限');
  await expect(page.locator('.te-lower')).toContainText('灰色数字是上次读到的');
  await expect(page.locator('.te-top .te-home-single.stale').locator(role('reading-number'))).toHaveCount(2);
  await expect(page.locator('.te-top [data-reading-value]')).toHaveCount(0);
});

test('Q-16 Enter opens the detected subscription disclosure', async ({ page }) => {
  const { receive } = await open(page, 'empty', 'day', 'zh-CN');
  await receive('detected', { tools: [['codex', 'Codex'], ['claude', 'Claude Code']].map(([id, name]) => ({
    id, name, detected: true, quotaSources: ['runtime'], quotaLocations: ['saved-login'],
  })) });
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-role=consent-title]')).toContainText('Codex');
  const actions = await page.evaluate(() => window.sent.filter(item => item.action).map(item => [item.action, item.key]));
  expect(actions).toEqual([]);
  await page.keyboard.press('Escape');
  await receive('seen', { ids: [] });
  await page.evaluate(() => { window.sent = []; });
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-role=consent-title]')).toContainText('Codex');
  expect(await page.evaluate(() => window.sent.filter(item => item.action))).toEqual([]);
  await page.getByRole('button', { name: '去设置里允许', exact: true }).click();
  expect(await page.evaluate(() => window.sent.filter(item => item.action).map(item => [item.action, item.key])))
    .toEqual([['openSettingsRow', 'codex']]);
});

test('Q-12 the waiting Deck gives numbered-key guidance', async ({ page }) => {
  await open(page, 'consent', 'day', 'zh-CN');
  await expect(page.locator('.te-lower')).toContainText('按「1」看要读什么');
});

test('Q-15 the empty Deck uses the bare Quota heading', async ({ page }) => {
  await open(page, 'empty', 'day', 'zh-CN');
  await expect(page.locator('.te-top .te-screen-title b')).toHaveText('额度');
});

test('Q-21 a locked page key temporarily replaces the conclusion', async ({ page }) => {
  await open(page, 'one', 'day', 'zh-CN');
  const key = page.locator(role('te-next'));
  const box = await key.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.te-lower h2')).toHaveText('订阅只有一页，不用翻页');
  await expect(page.locator('.te-lower h2')).not.toHaveText('订阅只有一页，不用翻页', { timeout: 4000 });
  await page.keyboard.press('Alt+ArrowDown');
  await expect(page.locator('.te-lower h2')).toHaveText('订阅只有一页，不用翻页');
  expect(await page.evaluate(() => window.sent.some(item => item.action === 'scopeSelect'))).toBe(false);
});

// CKP-10 (#2512): a message that is still on screen follows the application language when it changes.
for (const [from, to] of [['en', 'zh-CN'], ['zh-CN', 'en']]) {
  test(`CKP-10 a locked key hint follows the language from ${from} to ${to}`, async ({ page }) => {
    const words = { en: 'Only one page of subscriptions', 'zh-CN': '订阅只有一页，不用翻页' };
    const { receive, settings } = await open(page, 'one', 'day', from);
    await page.keyboard.press('Alt+ArrowDown');
    const hint = page.locator('.te-lower .te-lock-hint');
    await expect(hint).toHaveText(words[from]);
    await receive('appearance', { ...settings, locale: to });
    await expect(hint).toHaveText(words[to]);
  });

  test(`CKP-10 a reset mark note follows the language from ${from} to ${to}`, async ({ page }) => {
    // The sentence is the lane label, the word for a reset and the word for where it came from.
    const words = { en: 'Codex · Reset · publication', 'zh-CN': 'Codex · 重置 · 公告汇总' };
    const at = new Date(now + 3_600_000).toISOString();
    const { receive, settings } = await open(page, 'normal', 'day', from, data => ({ ...data, details: { ...data.details,
      resetEvents: [{ version: 1, id: 'note-language', rowId: 'codex', provider: 'openai', status: 'announced', kind: 'direct_reset',
        publishedAt: NOW, expiresAt: new Date(now + 7_200_000).toISOString(),
        schedule: { from: at, through: at, precision: 'deadline' },
        source: { kind: 'publication', publicationId: data.details.publication.publicationId } }] } }));
    await page.locator('[data-act=tape-note]').first().press('Enter');
    const note = page.locator('.te-lower .te-tape-note');
    await expect(note).toHaveText(words[from]);
    await receive('appearance', { ...settings, locale: to });
    await expect(note).toHaveText(words[to]);
  });
}

test('U-04 historical zero buckets remain measured zero', async ({ page }) => {
  await open(page, 'normal', 'day', 'zh-CN');
  await page.keyboard.press('Meta+2');
  await page.keyboard.press('t');
  const coveredZero = page.locator('.te-lower').locator(role('te-usage-bar') + '[data-height="0"]');
  expect(await coveredZero.count()).toBeGreaterThan(0);
  for (const bar of await coveredZero.all()) await expect(bar).toHaveAttribute('title', / · 0 token/);
});

test('W-01 the project shows the recorded activity span', async ({ page }) => {
  await open(page, 'where', 'day', 'zh-CN');
  await page.keyboard.press('Meta+3');
  const project = page.locator(role('te-where-projects')).locator('li').filter({ hasText: 'Workshop' });
  await expect(project).toContainText('1时54分');
});

test('TS-20 D895: the tape tour explains the push at the end', async ({ page }) => {
  const { receive, settings } = await open(page, 'normal', 'day', 'zh-CN');
  await receive('appearance', { ...settings, teTour: true });
  for (let step = 0; step < 3; step++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-tour-step]')).toContainText('到右端再往右推一下，看得更远');
});

test('S-08 failed subscriptions can be hidden and restored', async ({ page }) => {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) },
      tePanelReady: { postMessage() {} } } };
  });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  const cursor = { id: 'cursor', name: 'Cursor', plan: '', status: 'failed', attached: true,
    routes: ['local'], location: 'Local runtime interface', last: '', actions: ['dismiss'] };
  const settings = { version: 1, locale: 'zh-CN', theme: 'day', reduceMotion: true, appearance: 'system',
    motion: 'system', contrast: false, channel: 'stable', canUpdate: false, keySounds: false,
    haptics: true, selfTest: true, appVersion: '1.0.0-beta.5' };
  const show = tool => page.evaluate(snapshot => window.modelPlanTEPanel.receive(snapshot),
    { ...settings, subscriptionTools: [tool] });
  expect(await show(cursor)).toBe(true);
  const row = page.locator('[data-sub-row="cursor"]');
  await row.locator('.te-sub-summary').click();
  await page.getByRole('button', { name: '隐藏', exact: true }).click();
  expect(await page.evaluate(() => window.sent)).toContainEqual({ action: 'manage', key: 'cursor', value: 'dismiss' });
  expect(await show({ ...cursor, dismissed: true, actions: ['restore'] })).toBe(true);
  await expect(row).toHaveAttribute('data-hidden', 'true');
  await expect(row).toContainText('已隐藏 · 已停止读取');
  await row.getByRole('button', { name: '显示 Cursor' }).click();
  expect(await page.evaluate(() => window.sent)).toContainEqual({ action: 'manage', key: 'cursor', value: 'restore' });
});

test('Q-01 Q-04 Q-05 plan quota stays visible beside an exhausted specialty', async ({ page }) => {
  for (const [scenario, expected] of [['normal', '79%'], ['warning', '12%'], ['unknown-reset', '12%']]) {
    await open(page, scenario, 'day', 'zh-CN');
    const row = page.locator('.te-quota-home-row').filter({ hasText: 'Codex' });
    const five = row.locator('[data-reading$=":five"]');
    await expect(five.locator(role('reading-number'))).toHaveText(expected);
    await expect(row.locator('[data-reading$=":week"]').locator(role('reading-number'))).toHaveText('79%');
    await expect(five.locator('.te-warning')).toHaveCount(scenario === 'warning' ? 1 : 0);
    if (scenario === 'unknown-reset') {
      await expect(five).toContainText('时间未知');
      await expect(five).not.toContainText(/恢复(?!时间)/);
      await expect(five.locator('.needle')).toHaveCount(0);
    }
  }
  await page.keyboard.press('1');
  await expect(page.locator(role('quota-home-window-scroll'))).toContainText('专项型号');
});

test('#2712 single Quota shows the visible rows only when the list scrolls', async ({ page }) => {
  const { data, receive } = await open(page, 'normal', 'day', 'en');
  const account = data.projection.rows[0].accounts[0];
  const extra = account.windows.pop();
  await receive('display', { data });
  await page.keyboard.press('1');
  const list = page.locator(role('quota-home-window-scroll'));
  const title = page.locator('.te-screen-title');
  const position = title.locator(role('te-quota-position'));
  await expect(list.locator('[role=row]')).toHaveCount(4);
  await expect(position).toHaveCount(0);

  account.windows.push(extra);
  account.plan.name.en = 'Extended subscription plan for a very long account name';
  await receive('display', { data });
  await expect(list.locator('[role=row]')).toHaveCount(5);
  await expect(position).toHaveText(/^Extended .*… · 1–4 \/ 5$/);
  await expect(position).toBeVisible();
  expect(await position.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  const [header, range] = await Promise.all([title.boundingBox(), position.boundingBox()]);
  expect(range.x + range.width).toBeCloseTo(header.x + header.width, 0);
  await expect(position).toHaveAttribute('title', account.plan.name.en);
  // WebKit can report a negative offset during rubber-band scrolling.
  await list.evaluate(node => {
    Object.defineProperty(node, 'scrollTop', { value: -node.firstElementChild.offsetHeight, configurable: true });
    node.dispatchEvent(new Event('scroll'));
    delete node.scrollTop;
  });
  await expect(position).toHaveText(/^Extended .*… · 1–4 \/ 5$/);
  await list.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await expect(position).toHaveText(/^Extended .*… · 2–5 \/ 5$/);
  account.plan.name.en = 'Short plan';
  await receive('display', { data });
  await expect(position).toHaveText('Short plan · 2–5 / 5');
  await list.evaluate(node => { node.scrollTop = 0; });
  await expect(position).toHaveText('Short plan · 1–4 / 5');
});

for (const [observedAt, time] of [['2026-11-04T09:20:00Z', '09:20'], ['2026-11-03T09:20:00Z', 'yesterday']]) {
  test('#2712 a narrow Quota title keeps ' + time + ' whole for old and failed readings', async ({ page }) => {
    const { data, receive } = await open(page, 'normal', 'day', 'en', data => {
      const account = data.projection.rows[0].accounts[0];
      account.observedAt = observedAt;
      account.valueState = 'retained';
      for (const window of account.windows) window.observedAt = observedAt;
    });
    // Leave room for the time, range and ellipsis using the browser's own title font.
    await page.evaluate(time => {
      const probe = document.createElement('small');
      probe.className = 'te-home-plan';
      probe.textContent = '… ' + time + ' · 1–4 / 5';
      document.querySelector('.te-screen-title').append(probe);
      const width = Math.ceil(probe.getBoundingClientRect().width);
      probe.remove();
      const sheet = document.styleSheets[0];
      sheet.insertRule(`.te-screen-title .te-home-plan { max-width: ${width}px !important }`, sheet.cssRules.length);
    }, time);
    await page.keyboard.press('1');
    const position = page.locator(role('te-quota-position'));
    await expect(position).toHaveAttribute('title', 'Last ' + time);
    await expect(position).toHaveText('… ' + time + ' · 1–4 / 5');
    const row = data.projection.rows[0];
    row.state = 'failed';
    row.accounts[0].lastFailure = { code: 'network', at: NOW };
    await receive('display', { data });
    await expect(position).toHaveAttribute('title', "Can't read · last read " + time);
    await expect(position).toHaveText('… ' + time + ' · 1–4 / 5');
    expect(await position.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  });
}

for (const [locale, busy] of [['en', 'Reading quotas…'], ['zh-CN', '正在读取额度…']]) {
  test('#2712 Quota separates the label from the six-row range in ' + locale, async ({ page }) => {
    const { receive, data } = await open(page, 'normal', 'day', locale, data => {
      const account = data.projection.rows[0].accounts[0];
      account.plan.name = { en: 'Pro 200', zh: 'Pro 200' };
      data.details.subscriptions.push({ subscriptionRef: account.subscriptionRef, credits: null, resetCounts: [], today: [],
        resetCards: { state: 'complete', count: 1, truncated: false, sources: [],
          items: [{ id: '1'.padStart(64, '0'), expiresAt: '2026-11-04T15:00:00Z' }] } });
    });
    await page.keyboard.press('1');
    const position = page.locator(role('te-quota-position'));
    await expect(position).toHaveText('Pro 200 · 1–4 / 6');
    const scope = data.projection.rows[0].accounts[0].subscriptionRef;
    await receive('shell', { ...shell, scope, scopeRevision: 1, refreshing: true });
    await expect(position).toHaveText(busy + ' · 1–4 / 6');

    // The six-row capture uses the full Deck width and a failed read from yesterday.
    await receive('shell', { ...shell, scope, scopeRevision: 1, refreshing: false });
    const row = data.projection.rows[0];
    const account = row.accounts[0];
    row.state = 'failed';
    account.valueState = 'retained';
    account.observedAt = '2026-11-03T09:20:00Z';
    account.lastFailure = { code: 'network', at: NOW };
    for (const window of account.windows) window.observedAt = account.observedAt;
    await receive('display', { data });
    await expect(position).toHaveText(locale === 'en' ? /last ok yesterday · 1–4 \/ 6$/ : '读不到 · 上次成功 昨天 · 1–4 / 6');
    expect(await position.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  });
}

// #3113: the picture of the plan's daily window kept in its column, with the model's daily window under Usage.
test('#3113 Quota All keeps the daily plan window beside the model window under Usage', async ({ page }, testInfo) => {
  await open(page, 'normal', 'day', 'en', data => {
    const account = data.projection.rows[0].accounts[0];
    const [five, week, extra] = account.windows;
    const daily = { role: 'daily', durationSeconds: 86_400, resetsAt: new Date(now + 9 * 3_600_000).toISOString() };
    account.windows = [{ ...five, ...daily, id: 'daily', label: { en: 'Daily', zh: '每日' }, remainingPercent: 80 }, week,
      { ...extra, ...daily, id: 'model-daily', label: { en: 'Pro daily', zh: 'Pro 每日' }, remainingPercent: 10 }];
    return data;
  });
  await expect(page.locator('.te-quota-home-labels small')).toHaveText(['5h', 'Week', 'Usage · Today']);
  const row = page.locator('.te-quota-home-row').filter({ hasText: 'Codex' });
  for (const [cell, id, number, title] of [
    [row.locator('.te-home-quota-cell').nth(0), 'daily', '80%', 'Daily'],
    [row.locator('.te-home-quota-cell').nth(1), 'week', '79%', ''],
    [row.locator('.te-home-usage-value'), 'model-daily', '10%', 'Pro daily'],
  ]) {
    await expect(cell.locator('[data-reading$=":' + id + '"]')).toBeVisible();
    await expect(cell.locator(role('reading-number'))).toHaveText(number);
    await expect(cell.locator('small')).toContainText(title);
    // The title is whole, not cut with an ellipsis.
    expect(await cell.locator('small, small *').evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth))).toBe(true);
  }
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: testInfo.outputPath('te-quota-all-daily-slot.png') });
});

test('Q-25 retained numbers acquire the stale hint at ten minutes', async ({ page }) => {
  const { receive } = await open(page, 'normal', 'day', 'zh-CN', data => {
    const account = data.projection.rows[0].accounts[0];
    account.observedAt = new Date(now - 599_000).toISOString();
    account.valueState = 'retained';
    for (const window of account.windows) window.observedAt = account.observedAt;
  });
  const codex = page.locator('.te-quota-home-row').filter({ hasText: 'Codex' });
  await expect(codex).not.toHaveClass(/\bstale\b/);
  await expect(codex).not.toContainText('10 分钟前');
  await receive('tick', { nowUnixMs: String(now + 1000), reason: 'deadline' });
  await expect(codex).toHaveClass(/\bstale\b/);
  await expect(codex).toContainText(/10 ?分钟前/);
});

// P2-46 design review: one blank model key, one reason, on the screen and in its title.
for (const [locale, locked, slot, more] of [
  ['en', 'Shown after you allow reading', 'No model in this slot yet', 'No more models'],
  ['zh-CN', '同意读取后才显示', '这个位置还没有型号', '没有更多型号'],
]) {
  for (const [scenario, edit, reasons] of [
    ['consent', undefined, [locked, locked, locked, locked]],
    ['normal', data => { data.details.publication.models.splice(1); return data; }, [null, slot, slot, more]],
  ]) {
    test(`a blank model key gives the same reason on the screen and in its title (${scenario}, ${locale})`, async ({ page }) => {
      await open(page, scenario, 'day', locale, edit);
      const keys = page.locator(role('te-model-key'));
      for (const [index, reason] of reasons.entries()) {
        if (!reason) continue;
        const key = keys.nth(index);
        await expect(key).toBeDisabled();
        const box = await key.boundingBox();
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await expect(page.locator('.te-lock-hint')).toHaveText(reason);
        await expect(key).toHaveAttribute('title', reason);
      }
    });
  }
}
