// SPDX-License-Identifier: MIT
// #2068: the TE Alerts list reads as the signed design does, one line per sentence, in both languages.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { join } from 'node:path';
import { appearance, pageId, rawCommands, sampleWithDetails, shell } from '../fixture.mjs';
import { withQuotaDisplay } from '../quota-display-fixture.mjs';
import { teEdgeFixture } from '../te-edge-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const now = new Date('2026-11-04T12:30:00Z');
const later = hours => new Date(now.getTime() + hours * 3_600_000).toISOString().replace('.000Z', 'Z');

function listFixture() {
  const data = sampleWithDetails();
  const [codex, claude, cursor, antigravity] = data.projection.rows;
  for (const row of data.projection.rows) Object.assign(row, { state: 'fresh', consent: 'allowed', expiresAt: null });
  claude.name = { en: 'Claude', zh: 'Claude' };
  antigravity.name = { en: 'Antigravity', zh: 'Antigravity' };

  const account = codex.accounts[0];
  const seed = { ...account.windows[0], full: false, current: true, validUntil: later(1) };
  const week = { ...seed, id: 'week', role: 'weekly', durationSeconds: 604_800, label: { en: 'Weekly', zh: '每周' },
    remainingPercent: 40, resetsAt: later(125) };
  const session = { ...seed, id: 'five', role: 'session', durationSeconds: 18_000, label: { en: '5 hours', zh: '5 小时' },
    remainingPercent: 8, resetsAt: later(2) };
  Object.assign(account, { valueState: 'current', observedAt: later(-0.1), freshUntil: later(1), windows: [session, week] });
  data.details.forecasts = [{ source: 'codex', subscriptionRef: account.subscriptionRef, windowId: 'week',
    runsOutAt: later(53.2), pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
  data.details.subscriptions = [{ subscriptionRef: account.subscriptionRef, resetCounts: [], credits: null, today: [], resetCards: {
    state: 'complete', count: 1, items: [{ id: '1'.padStart(64, '0'), expiresAt: later(23) }],
    sources: [], truncated: false } }];

  Object.assign(claude, { state: 'failed' });
  Object.assign(claude.accounts[0], { valueState: 'none', observedAt: null, windows: [],
    lastFailure: { code: 'login_expired', at: later(-3) } });
  // A retained reading with no failure to name: age alone is not a reminder.
  Object.assign(cursor.accounts[0], { valueState: 'retained', observedAt: later(-0.1), lastFailure: null, windows: [] });
  Object.assign(antigravity.accounts[0], { valueState: 'current', observedAt: later(-0.1), freshUntil: later(1), windows: [] });
  data.details.resetEvents = [{ version: 1, id: 'reset', rowId: antigravity.id, provider: 'google', status: 'announced',
    publishedAt: later(-1), expiresAt: later(240), schedule: { from: '2026-11-06T20:42:00Z', through: '2026-11-06T20:42:00Z',
      precision: 'window' }, source: { kind: 'publication', publicationId: '0123456789abcdef01234567' } }];
  data.projection.unread = { records: [] };
  return data;
}

async function openDeck(page, data, locale, clock, range = '7d', theme = appearance.theme, negotiated = false) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(clock);
  await page.addInitScript(() => {
    window.posted = [];
    Object.defineProperty(window, 'webkit', { configurable: true, value: {
      messageHandlers: { cockpit: { postMessage: raw => window.posted.push(JSON.parse(raw)) } },
    } });
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  await page.waitForFunction(() => window.modelPlanCockpit);
  const send = rawCommands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  const display = (data, engineReasons = false) => {
    const reading = negotiated ? structuredClone(data) : withQuotaDisplay(data);
    // The original #2068 cases exercise the code-only wire format before causeFactsV1.
    if (!engineReasons) {
      for (const row of reading.projection.rows) for (const account of row.accounts) {
        if (account.lastFailure) {
          const { code, at } = account.lastFailure;
          account.lastFailure = { code, at };
        }
      }
    }
    return receive('display', { data: reading });
  };
  expect(await receive('load', { appearance: { ...appearance, locale, theme }, shell: { ...shell, range }, redBelow: 15 })).toBe(true);
  expect(await display(data)).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await page.evaluate(() => window.posted.map(message => message.type))).toEqual(expect.arrayContaining(['ready', 'rendered']));
  expect(await page.evaluate(id => window.modelPlanCockpit.state(id), pageId)).toBe('ready');
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  return display;
}

async function openList(page, data, locale, clock = now, theme = appearance.theme) {
  const display = await openDeck(page, data, locale, clock, '7d', theme);
  await page.locator('[data-role=te-alert]').press('Enter');
  const list = page.locator('[data-role=te-reminder-list]');
  await expect(list).toBeVisible();
  return { list, display };
}

// Every text node of the list, with the number of lines it is drawn on.
const wrapped = list => list.evaluate(root => {
  const found = [], walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent.trim()) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    const lines = new Set([...range.getClientRects()].filter(r => r.width > 0).map(r => Math.round(r.top)));
    if (lines.size > 1) found.push(node.textContent.trim());
  }
  return found;
});

const sentences = list => list.locator('li > span').evaluateAll(spans =>
  spans.map(span => {
    // The sentence is the text up to the first note; the name that opens the row is part of it.
    let text = '';
    for (const node of span.childNodes) {
      if (node instanceof Text || node.matches('[data-lead-action]')) text += node.textContent;
      else if (!node.matches('.te-lead-mark')) break;
    }
    return text.trim();
  }));

// WebKit counterpart of D3515ResetArrivalCaptureTests.testCaptureTheResetArrivalDeck.
for (const theme of ['day', 'night']) for (const locale of ['en', 'zh-CN']) {
  for (const state of ['arrived', 'both-waiting', 'different-plans', 'offset-key'])
  test(`#3956 the TE alert names the waiting account or the tool (${state}, ${theme}, ${locale})`, async ({ page }) => {
    const data = listFixture();
    const row = data.projection.rows[0], first = row.accounts[0], second = structuredClone(first);
    second.subscriptionRef = 'fedcba9876543210';
    second.accountLocator = second.subscriptionRef;
    first.plan.name = second.plan.name = { en: 'Pro 200', zh: 'Pro 200' };
    if (state === 'different-plans') second.plan.name = { en: 'Plus', zh: 'Plus' };
    for (const account of [first, second]) for (const window of account.windows) window.remainingPercent = 80;
    row.accounts = [first, second];
    const other = data.projection.rows[2];
    other.accounts = [{ ...structuredClone(first), subscriptionRef: '00000000000000ab', accountLocator: '00000000000000ab' }];
    data.projection.rows = state === 'offset-key' ? [other, row] : [row];
    data.subscriptions = data.projection.rows.flatMap(tool => tool.accounts.map(account => ({
      subscriptionRef: account.subscriptionRef, accounts: [{ tool: tool.id, account: structuredClone(account) }],
    })));
    data.details.subscriptions = [];
    data.details.forecasts = [];
    data.details.resetEvents = [{ version: 1, id: 'reset', rowId: row.id, provider: 'openai', kind: 'direct_reset',
      status: 'announced', publishedAt: later(-1), expiresAt: later(24),
      schedule: { from: later(-1), through: later(1), precision: 'window' },
      arrivals: [{ subscriptionRef: first.subscriptionRef, state: 'arrived', arrivedAt: later(-1/6) },
        { subscriptionRef: second.subscriptionRef, state: 'not_arrived' }],
      source: { kind: 'publication', publicationId: '0123456789abcdef01234567' } }];
    if (state === 'both-waiting') data.details.resetEvents[0].arrivals[0] = { subscriptionRef: first.subscriptionRef, state: 'not_arrived' };
    const { list } = await openList(page, data, locale, now, theme);
    const alert = list.locator('[data-news]');
    await expect(alert).toHaveCount(1);
    const key = await page.locator('[data-role=te-subscription] b').nth(state === 'offset-key' ? 2 : 1).innerText();
    const name = state === 'both-waiting' ? 'Codex' : state === 'different-plans' ? 'Codex Plus' : 'Codex Pro 200 ' + key;
    const sentence = locale === 'en' ? name + ' announced reset ~12:30' : name + ' 官方公告约 12:30 重置';
    await expect(alert.locator(':scope > span')).toHaveText(sentence);
    const link = alert.getByRole('link');
    await expect(link).toHaveText(name);
    await expect(link.locator('+ .te-lead-mark')).toHaveCount(1);
    expect(await wrapped(list)).toEqual([]);
    await page.locator('[data-role=te-alert]').press('Enter');
    const rows = page.locator('.te-quota-home-row .te-reading-name').filter({ hasText: 'Codex' });
    const lanes = page.locator('[data-role=tape-lane] > span').filter({ hasText: 'Codex' });
    const keys = await page.locator('[data-role=te-subscription] b').allInnerTexts();
    const numbers = keys.slice(state === 'offset-key' ? 1 : 0, state === 'offset-key' ? 3 : 2);
    if (state === 'different-plans') {
      await expect(rows).toHaveText(['Codex', 'Codex']);
      await expect(lanes).toHaveText(['Codex Pro 200', 'Codex Plus']);
    } else {
      await expect(rows).toHaveText(numbers.map(number => 'Codex ' + number));
      await expect(lanes).toHaveText(numbers.map(number => 'Codex 200 ' + number));
      for (const label of [...await rows.all(), ...await lanes.all()]) {
        expect(await label.evaluate(node => node.scrollWidth <= node.clientWidth &&
          [...node.children].every(part => part.scrollWidth <= part.clientWidth))).toBe(true);
      }
    }
    const directory = process.env.MODELPLAN_ROCKET_RESET_CAPTURE_OUT;
    const suffix = (theme === 'day' ? 'silver' : 'black') + '-' + (locale === 'en' ? 'en-US' : locale);
    if (directory && (state === 'arrived' || state === 'both-waiting')) {
      const file = view => join(directory, '3515-te-reset-arrival-deck', view + '-' + state + '-' + suffix + '.png');
      await page.screenshot({ path: file('quota') });
      await page.locator('[data-role=te-alert]').press('Enter');
      await expect(alert).toBeVisible();
      await page.screenshot({ path: file('alerts') });
    }
  });
}

const expected = {
  en: {
    // 17:42 is rounded down as a forecast; the announced 20:42 is quoted as announced.
    lines: ['At this pace, Codex weekly runs out ~Fri 17:30', 'Codex: 1 spare reset · expires in 23h',
      'Claude signed out, quota unreadable', 'Antigravity announced reset Fri 20:42'],
    low: 'Codex 5-hour quota down to 8% · resets in 2h', hide: 'Press Alerts again to close', banked: 'banked reset',
  },
  'zh-CN': {
    lines: ['按当前速度，Codex 每周额度约 周五 17:30 用完', 'Codex 可重置 1 次 · 23时后到期',
      'Claude 登录过期，读不到额度', 'Antigravity 官方公告 周五 20:42 重置'],
    low: 'Codex 5时额只剩 8% · 2时后恢复', hide: '再按「提醒」收起', banked: '额外重置',
  },
};

for (const [locale, want] of Object.entries(expected)) {
  test(`#2068: the ${locale} list says what the design says and nothing wraps`, async ({ page }, info) => {
    const data = listFixture();
    const { list, display } = await openList(page, data, locale);
    await page.screenshot({ path: info.outputPath(`reminders-${locale}.png`) });
    const got = await sentences(list);
    expect.soft([...got].sort()).toEqual([...want.lines, want.low].sort());
    await expect.soft(list.getByRole('heading').locator('small')).toHaveText(want.hide);
    await expect(list.locator('.te-alert-note')).toHaveCount(0);
    await expect.soft(list).not.toContainText(locale === 'en' ? 'reading from' : '前的读数');
    // The reserve has its own row, so no quota row repeats it under another name.
    await expect.soft(list).not.toContainText(want.banked);
    expect(await wrapped(list)).toEqual([]);

    // With causeFactsV1, the engine supplies the words for both failed and retained readings.
    data.projection.rows[2].accounts[0].lastFailure = { code: 'network', at: later(-0.1) };
    expect(await display(data, true)).toBe(true);
    await expect.poll(() => sentences(list)).toEqual(expect.arrayContaining(locale === 'en'
      ? ['Claude: Sign-in expired', "Cursor: Can't reach the service"]
      : ['Claude：登录过期', 'Cursor：连不上服务']));

  });
}

test('#2068: each sentence only says what is known', async ({ page }) => {
  const data = listFixture();
  const [codex, , cursor] = data.projection.rows;
  codex.accounts[0].windows[1].resetsAt = null;
  const cards = data.details.subscriptions[0].resetCards;
  cards.count = 2;
  cards.items.push({ id: '2'.padStart(64, '0'), expiresAt: later(40) });
  // A retained reading that does name its cause stays, in the cause's own words.
  cursor.accounts[0].lastFailure = { code: 'network', at: later(-0.1) };
  delete data.details.resetEvents[0].schedule;
  const { list, display } = await openList(page, data, 'en');
  await expect.poll(() => sentences(list)).toEqual(expect.arrayContaining([
    'Codex: 2 spare resets · first expires in 23h',
    'Cursor network problem, quota unreadable',
    'Antigravity official reset · time TBA',
  ]));
  // With no reset time the row names no reset, and Go claims no run-out without one: only what is left.
  const weekly = (await sentences(list)).filter(sentence => sentence.startsWith('Codex weekly'));
  expect(weekly).toEqual(['Codex weekly quota down to 40%']);
  await expect(list.locator('li').filter({ hasText: 'Cursor' }).getByRole('button', { name: 'Retry' })).toBeVisible();
  expect(await wrapped(list)).toEqual([]);
  cursor.accounts[0].lastFailure.code = 'login_expired';
  expect(await display(data)).toBe(true);
  await expect.poll(() => sentences(list)).toContain('Cursor signed out, quota unreadable');
  await expect(row(list, 'Cursor').getByRole('button', { name: 'Retry' })).toBeVisible();

  cards.state = 'partial';
  cursor.accounts[0].lastFailure.code = 'not_signed_in';
  expect(await display(data)).toBe(true);
  await expect.poll(() => sentences(list)).toEqual(expect.arrayContaining([
    'Codex · some resets expire within 48 hours',
    'Cursor not signed in, quota unreadable',
  ]));

  // The design's dated sentence is for a direct reset on a published day: not banked resets, not a deadline.
  const day = { from: '2026-11-06T12:00:00Z', through: '2026-11-06T12:00:00Z' };
  for (const [kind, precision, start] of [['reset_credit', 'window', 'Antigravity official banked reset'],
    ['direct_reset', 'deadline', 'Antigravity official reset']]) {
    Object.assign(data.details.resetEvents[0], { kind, schedule: { ...day, precision } });
    expect(await display(data)).toBe(true);
    await expect(list.locator('li > span').filter({ hasText: start })).toHaveCount(1);
    await expect(list).not.toContainText('announced reset');
  }
  // With only the day known, only the date is shown.
  Object.assign(data.details.resetEvents[0], { kind: 'direct_reset', schedule: { ...day, precision: 'date' } });
  expect(await display(data)).toBe(true);
  await expect.poll(() => sentences(list)).toContain('Antigravity announced reset Nov 6');
  // A date-only schedule over several days shows its first one, marked.
  data.details.resetEvents[0].schedule = { from: day.from, through: '2026-11-08T12:00:00Z', precision: 'date' };
  expect(await display(data)).toBe(true);
  await expect.poll(() => sentences(list)).toContain('Antigravity announced reset ~Nov 6');
});

// One published day in the publisher's zone: unmarked there; where it straddles two local days, the first is marked.
for (const [zone, want] of [['Asia/Shanghai', 'Antigravity announced reset Nov 6'],
  ['America/Los_Angeles', 'Antigravity announced reset ~Nov 5'], ['Pacific/Kiritimati', 'Antigravity announced reset ~Nov 6']]) {
  test(`#2068: a published day reads by the local calendar in ${zone}`, async ({ browser }) => {
    const page = await browser.newPage({ timezoneId: zone });
    try {
      const data = listFixture();
      data.details.resetEvents[0].schedule = { from: '2026-11-06T00:00:00+08:00', through: '2026-11-06T23:59:00+08:00', precision: 'date' };
      const { list } = await openList(page, data, 'en');
      await expect.poll(() => sentences(list)).toContain(want);
    } finally {
      await page.close();
    }
  });
}

for (const theme of ['day', 'night']) for (const locale of ['en', 'zh-CN']) {
  for (const variant of ['today', 'tomorrow', 'today-quiet', 'today-30d']) {
    test(`#4142 capture ready: ${variant} ${theme} ${locale}`, async ({ page }) => {
      const clock = '2026-12-30T10:00:00Z';
      const range = variant === 'today-30d' ? '30d' : '7d';
      const data = teEdgeFixture('date-reset-' + variant, clock);
      await openDeck(page, data, locale, new Date(clock), range, theme);
      await expect(page.locator('[data-role=te-deck]')).toHaveAttribute('data-finish', theme === 'day' ? 'silver' : 'black');
      await expect(page.locator('[data-role=te-all]')).toHaveAttribute('aria-pressed', 'true');
      const tape = page.locator('[data-role=quota-tape]');
      await expect(tape).toHaveAttribute('data-range', range);
      const mark = tape.locator('.te-tape-announced');
      const at = variant === 'tomorrow' ? '2026-12-31T00:00:00Z' : clock;
      await expect(mark).toHaveAttribute('data-tape-event', String(Date.parse(at)));
      await expect(page.locator('[data-act=tape-previous]')).toBeDisabled();
      await expect(page.locator('[data-act=tape-next]')).toBeEnabled();
      if (variant === 'today-quiet') {
        const heading = page.locator('.te-quota-conclusion');
        await expect(heading).toContainText('Codex');
        // #4288: the capture day is a Wednesday, which the strip's seventh day is too.
        await expect(tape.locator('.te-tape-days > *').last()).toHaveText(locale === 'en' ? 'Wed' : '三');
        await expect(heading.locator('[data-announced]')).toHaveText(locale === 'en' ?
          'announced reset today (unconfirmed)' : '官方公告 今天 重置（待确认）');
        expect(await heading.evaluate(line => line.scrollWidth <= line.clientWidth)).toBe(true);
        await page.locator('[data-role=te-deck]').screenshot({ path: test.info().outputPath(
          `date-reset-today-${theme === 'day' ? 'silver' : 'black'}-${locale}.png`) });
        await page.locator('[data-act=tape-next]').click();
        await expect(page.locator('.te-tape-preview .te-tape-plate')).toContainText('10:00');
      } else {
        await expect(page.locator('[data-role=deck-run-out]')).toContainText('16:00');
      }
      if (variant === 'today-30d') {
        await expect(mark.locator('svg path')).toHaveCount(1);
        await expect.poll(() => mark.evaluate(button => {
          const lane = button.closest('.te-tape-lane'), box = button.getBoundingClientRect();
          const line = button.closest('.te-time').querySelector('.te-tape-now').getBoundingClientRect();
          const bounds = lane.getBoundingClientRect();
          return box.left >= Math.max(line.right, lane.querySelector('span').getBoundingClientRect().right) &&
            box.right <= bounds.right && box.top >= bounds.top && box.bottom <= bounds.bottom;
        })).toBe(true);
      }
      if (variant === 'today') {
        await page.locator('[data-role=te-alert]').press('Enter');
        const list = page.locator('[data-role=te-reminder-list]');
        await expect.poll(() => sentences(list)).toContain(locale === 'en' ?
          'Codex announced reset ~Dec 30' : 'Codex 官方公告约 12月30日 重置');
      }
    });
  }
}

test('#4142 the next event key passes today and the previous key returns to the date marker', async ({ page }) => {
  const clock = '2026-12-30T10:00:00Z';
  const { list } = await openList(page, teEdgeFixture('date-reset-today', clock), 'en', new Date(clock));
  await expect.poll(() => sentences(list)).toContain('Codex announced reset ~Dec 30');
  await page.locator('[data-role=te-alert]').press('Enter');
  const tape = page.locator('[data-role=quota-tape]');
  await expect(tape).toHaveAttribute('data-range', '7d');
  const mark = tape.locator('.te-tape-announced');
  await expect(mark).toHaveAttribute('data-tape-event', String(Date.parse(clock)));
  await expect(tape.locator('.te-tape-empty-rail')).toHaveCount(1);
  await expect(page.locator('[data-role=deck-run-out]')).toContainText('16:00');
  const next = page.locator('[data-act=tape-next]'), previous = page.locator('[data-act=tape-previous]');
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();
  await expect.poll(() => mark.evaluate(button => {
    const lane = button.closest('.te-tape-lane'), box = button.getBoundingClientRect();
    const label = lane.querySelector('span').getBoundingClientRect();
    const line = button.closest('.te-time').querySelector('.te-tape-now').getBoundingClientRect();
    const bounds = lane.getBoundingClientRect();
    return box.left >= Math.max(line.right, label.right) && box.right <= bounds.right &&
      box.top >= bounds.top && box.bottom <= bounds.bottom;
  })).toBe(true);
  await next.click();
  await expect(page.locator('.te-tape-preview .te-tape-plate')).toHaveText('16:00');
  await expect(previous).toBeEnabled();
  await previous.click();
  await expect(page.locator('.te-tape-preview')).toHaveCount(0);
  await expect(previous).toBeDisabled();
  await expect(mark).toHaveAttribute('data-tape-event', String(Date.parse(clock)));
});

test.describe('#4122 Shanghai date announcements', () => {
  test.use({ timezoneId: 'Asia/Shanghai' });
  const start = '2026-12-29T16:00:00+08:00', end = '2026-12-30T16:00:00+08:00';
  for (const [label, clock, from, through, date, until] of [
    ['tomorrow', '2026-12-29T18:00:00+08:00', start, end, '~Dec 30'],
    ['today', '2026-12-30T09:00:00+08:00', start, end, '~Dec 30'],
    ['last minute', '2026-12-30T15:59:00+08:00', start, end, '~Dec 30'],
    ['through', end, start, end, null],
    ['past midpoint', '2026-12-30T01:00:00+08:00', '2026-12-29T00:00:00+08:00', '2026-12-30T06:00:00+08:00', '~Dec 30'],
    ['local midnight to midnight', '2026-12-29T12:00:00+08:00', '2026-12-30T00:00:00+08:00', '2026-12-31T00:00:00+08:00', 'Dec 30'],
    ['one local day', '2026-12-29T12:00:00+08:00', '2026-12-30T08:00:00+08:00', end, 'Dec 30'],
    ['several days', '2026-12-28T12:00:00+08:00', start, '2027-01-01T16:00:00+08:00', '~Dec 29', '2027-01-01T16:00:00+08:00'],
  ]) {
    test(label, async ({ page }) => {
      const data = listFixture(), time = new Date(clock);
      const [codex, , , antigravity] = data.projection.rows;
      data.projection.rows = [antigravity];
      const freshUntil = new Date(+time + 3_600_000).toISOString();
      const observedAt = new Date(+time - 60_000).toISOString();
      const window = { ...codex.accounts[0].windows[0], validUntil: freshUntil, resetsAt: '2027-01-03T12:00:00+08:00' };
      Object.assign(antigravity.accounts[0], { observedAt, freshUntil, windows: [window] });
      data.details.forecasts = [];
      data.details.subscriptions = [];
      const event = data.details.resetEvents[0];
      Object.assign(event, { kind: 'direct_reset', publishedAt: observedAt,
        expiresAt: '2027-01-04T00:00:00+08:00', schedule: { from, through, precision: 'date' } });
      const { list } = await openList(page, data, 'en', time);
      const calendar = await page.evaluate(async data => {
        const { calendarFromCockpit } = await import('/src/calendar-data.js');
        return calendarFromCockpit(data, Date.now()).spans.filter(span => span.kind === 'announced')
          .map(span => [new Date(span.to).getDate(), new Date(span.to).getHours()]);
      }, data);
      const mark = page.locator('.te-tape-announced');
      // The calendar places it on the local day itself (midnight), the first one of a range.
      expect(calendar).toEqual(date ? [[until ? 29 : 30, 0]] : []);
      if (date) await expect.poll(() => sentences(list)).toContain('Antigravity announced reset ' + date);
      else await expect(list).not.toContainText('announced reset');
      await page.locator('[data-role=te-alert]').press('Enter');
      await expect(page.locator('[data-role=quota-tape]')).toBeAttached();
      if (!date) return expect(mark).toHaveCount(0);
      // #4288: a date of today is named today; its weekday would read as next week.
      const today = ['today', 'last minute', 'past midpoint'].includes(label);
      await expect(mark).toHaveAttribute('data-tip', today ? / · today · / : until ? / · Tue · / : / · Wed · /);
      await expect(mark).not.toHaveAttribute('data-tip', /\d:\d\d/);
      if (label === 'today') {
        await expect(mark).toHaveAttribute('data-tape-event', String(+time));
        await expect(page.locator('[data-act=tape-next]')).toBeDisabled();
        await expect(page.locator('[data-announced]')).toContainText('announced reset today');
      }
    });
  }

  for (const [through, want] of [[end, 'Antigravity 官方公告约 12月30日 重置'],
    ['2026-12-30T00:00:00+08:00', 'Antigravity 官方公告 12月29日 重置']]) {
    test('#4142 ' + want, async ({ page }) => {
      const data = listFixture(), time = new Date('2026-12-29T18:00:00+08:00');
      Object.assign(data.details.resetEvents[0], { kind: 'direct_reset', publishedAt: time.toISOString(),
        expiresAt: '2027-01-04T00:00:00+08:00', schedule: { from: start, through, precision: 'date' } });
      const { list } = await openList(page, data, 'zh-CN', time);
      await expect.poll(() => sentences(list)).toContain(want);
    });
  }
});

// #2988: a name that says 额 already, or is numbered, takes no second one, and a number keeps a space before 约.
test('#2068: the zh-CN list never doubles 额 in a window name', async ({ page }) => {
  const data = listFixture();
  const [session, week] = data.projection.rows[0].accounts[0].windows;
  session.label = { en: 'Other limit', zh: '其他额度' };
  week.label = { en: 'Weekly 2', zh: '每周 2' };
  const { list, display } = await openList(page, data, 'zh-CN');
  const codex = async (...lines) => expect.poll(() => sentences(list)).toEqual(expect.arrayContaining(lines));
  await codex('Codex 其他额度只剩 8% · 2时后恢复', '按当前速度，Codex 每周 2 约 周五 17:30 用完');
  Object.assign(session, { remainingPercent: 0, resetsAt: null });
  Object.assign(week, { remainingPercent: 0, resetsAt: null });
  expect(await display(data)).toBe(true);
  await codex('Codex 其他额度已用完', 'Codex 每周 2 已用完');
  expect(await wrapped(list)).toEqual([]);
});

const row = (list, name) => list.locator('li').filter({ hasText: name });

// A kept reading whose failure has no short cause still says the read failed, when that was and when it last worked.
for (const [locale, key, today, older] of [
  ['en', 'Subscriptions', "Cursor can't be read · last ok 10:42", "Cursor can't be read · last ok Oct 27 10:42"],
  ['zh-CN', '「订阅管理」', 'Cursor 读不到 · 上次成功 10:42', 'Cursor 读不到 · 上次成功 10月27日 10:42']]) {
  test(`#2068: the ${locale} list says a read without a short cause failed`, async ({ page }) => {
    const data = listFixture();
    const account = data.projection.rows[2].accounts[0];
    Object.assign(account, { observedAt: '2026-11-04T10:42:00Z', lastFailure: { code: 'file_unreadable', at: '2026-11-04T12:26:00Z' } });
    const { list, display } = await openList(page, data, locale);
    await expect.poll(() => sentences(list)).toContain(today);
    await expect(row(list, 'Cursor').locator('time')).toHaveText('12:26');
    await expect(row(list, 'Cursor').locator('[data-act=reminder-settings]')).toContainText(key);
    await expect(row(list, 'Cursor').locator('small')).toHaveCount(0);
    expect(await wrapped(list)).toEqual([]);
    // Eight days back a weekday would name the wrong week.
    account.observedAt = '2026-10-27T10:42:00Z';
    expect(await display(data)).toBe(true);
    await expect.poll(() => sentences(list)).toContain(older);
    expect(await wrapped(list)).toEqual([]);
  });
}

// A failed read with a short cause is dated by the failure; the line below dates the last good reading as Quota does.
for (const [locale, sentence, last] of [['en', 'Cursor network problem, quota unreadable', ['Last successful read 10:42', 'Last successful read yesterday']],
  ['zh-CN', 'Cursor 网络问题，读不到额度', ['上次成功 10:42', '上次成功 昨天']]]) {
  test(`#2068: the ${locale} list dates a failed read by the failure`, async ({ page }) => {
    const data = listFixture();
    const account = data.projection.rows[2].accounts[0];
    Object.assign(account, { observedAt: '2026-11-04T10:42:00Z', lastFailure: { code: 'network', at: '2026-11-04T12:26:00Z' } });
    const { list, display } = await openList(page, data, locale);
    for (const [index, observedAt] of ['2026-11-04T10:42:00Z', '2026-11-03T10:42:00Z'].entries()) {
      account.observedAt = observedAt;
      expect(await display(data)).toBe(true);
      await expect(row(list, 'Cursor').locator('small')).toHaveText(last[index]);
      await expect(row(list, 'Cursor').locator('time')).toHaveText('12:26');
      await expect.poll(() => sentences(list)).toContain(sentence);
      expect(await wrapped(list)).toEqual([]);
    }
  });
}

// An exact announced time is quoted to the minute; a middle of a range, or a time published as approximate, is marked.
// An exact moment (#2702) reads as a clock time; another single published time still counts "in …" to that minute.
const schedules = {
  range: { from: '2026-11-06T20:00:00Z', through: '2026-11-06T21:30:00Z', precision: 'window' },
  approximate: { from: '2026-11-06T20:42:00Z', through: '2026-11-06T20:42:00Z', precision: 'approximate' },
  // Today, so that "in …" shows the minutes that rounding would lose.
  exact: { from: '2026-11-04T20:42:00Z', through: '2026-11-04T20:42:00Z', precision: 'deadline' },
  roughly: { from: '2026-11-04T20:42:00Z', through: '2026-11-04T20:42:00Z', precision: 'approximate' },
  point: { from: '2026-11-04T20:42:00Z', through: '2026-11-04T20:42:00Z', precision: 'window' },
  later: { from: '2026-11-04T20:00:00Z', through: '2026-11-04T21:30:00Z', precision: 'window' },
};
for (const [locale, cases] of Object.entries({
  en: [['direct_reset', 'range', 'Antigravity announced reset ~Fri 20:30'],
    ['direct_reset', 'approximate', 'Antigravity announced reset ~Fri 20:42'],
    ['direct_reset', 'exact', 'Antigravity official reset · 20:42 · announced'],
    ['reset_credit', 'exact', 'Antigravity official banked reset · 20:42 · announced'],
    ['reset_credit', 'point', 'Antigravity official banked reset · in 8h12 · announced'],
    ['reset_credit', 'roughly', 'Antigravity official banked reset · ~in 8h12 · announced'],
    ['reset_credit', 'later', 'Antigravity official banked reset · ~in 8h30 · announced']],
  'zh-CN': [['direct_reset', 'range', 'Antigravity 官方公告约 周五 20:30 重置'],
    ['direct_reset', 'approximate', 'Antigravity 官方公告约 周五 20:42 重置'],
    ['direct_reset', 'exact', 'Antigravity 官方额度重置 · 20:42 · 已公告'],
    ['reset_credit', 'exact', 'Antigravity 官方额外重置 · 20:42 · 已公告'],
    ['reset_credit', 'point', 'Antigravity 官方额外重置 · 8h12后 · 已公告'],
    ['reset_credit', 'roughly', 'Antigravity 官方额外重置 · 约 8h12后 · 已公告'],
    ['reset_credit', 'later', 'Antigravity 官方额外重置 · 约 8h30后 · 已公告']],
})) {
  test(`#2068: the ${locale} list marks an announced time that was not announced as such`, async ({ page }) => {
    const data = listFixture();
    const { list, display } = await openList(page, data, locale);
    for (const [kind, schedule, sentence] of cases) {
      Object.assign(data.details.resetEvents[0], { kind, schedule: schedules[schedule] });
      expect(await display(data)).toBe(true);
      await expect.poll(() => sentences(list)).toContain(sentence);
      expect(await wrapped(list)).toEqual([]);
    }
  });
}

// Nothing left is "used up" with the time it returns; a little left never reads as 0%.
for (const [locale, want] of Object.entries({
  en: { today: 'Codex 5-hour used up · resets 14:30', dated: 'Codex weekly used up · resets Thu 12:42',
    unknown: 'Codex weekly used up', little: 'Codex 5-hour quota down to <1% · resets in 2h' },
  'zh-CN': { today: 'Codex 5时额已用完 · 14:30 恢复', dated: 'Codex 周额已用完 · 周四 12:42 恢复',
    unknown: 'Codex 周额已用完', little: 'Codex 5时额只剩 <1% · 2时后恢复' },
})) {
  test(`#2068: the ${locale} list words a used-up quota as used up`, async ({ page }) => {
    const data = listFixture();
    const [session, week] = data.projection.rows[0].accounts[0].windows;
    Object.assign(session, { remainingPercent: 0 });
    Object.assign(week, { remainingPercent: 0, resetsAt: '2026-11-05T12:42:00Z' });
    const { list, display } = await openList(page, data, locale);
    const codex = async (...lines) => {
      await expect.poll(() => sentences(list)).toEqual(expect.arrayContaining(lines));
      await expect(list.locator('li[data-forecast=true]')).toHaveCount(0);
      expect(await wrapped(list)).toEqual([]);
    };
    await codex(want.today, want.dated);
    week.resetsAt = null;
    session.remainingPercent = 0.4;
    expect(await display(data)).toBe(true);
    await codex(want.unknown, want.little);
  });
}

test('#2068: a list of nothing but old readings is empty', async ({ page }) => {
  const data = listFixture();
  const cursor = data.projection.rows[2];
  data.projection.rows = [cursor];
  data.subscriptions = [];
  Object.assign(data.details, { forecasts: [], subscriptions: [], resetEvents: [] });
  const { list } = await openList(page, data, 'en');
  await expect(list.getByRole('heading')).toContainText('No alerts');
  await expect(list.locator('li')).toHaveCount(0);
});

for (const locale of ['en', 'zh-CN']) {
  test('#4196 negotiated date in the Deck and Alerts ' + locale, async ({ page }) => {
    const clock = '2026-12-30T10:00:00Z';
    const data = teEdgeFixture('capture-date-reset-today', clock);
    // Keep the engine candidates intact, as the native capture does.
    await openDeck(page, data, locale, new Date(clock), '7d', 'day', true);
    const tape = page.locator('[data-role=quota-tape]');
    const mark = tape.locator('.te-tape-announced');
    await expect(mark).toHaveAttribute('data-tape-event', String(Date.parse(clock)));
    await expect(tape.locator('.te-tape-reset').first()).toBeAttached();
    await expect(page.locator('[data-act=tape-previous]')).toBeDisabled();
    await expect(page.locator('[data-act=tape-next]')).toBeEnabled({ timeout: 2000 });
    const heading = page.locator('.te-quota-conclusion');
    await expect(heading).toContainText('Codex');
    expect(await heading.evaluate(line => line.scrollWidth <= line.clientWidth)).toBe(true);
    await expect(page.locator('.te-quota-conclusion [data-announced]')).toHaveText(locale === 'en' ?
      'announced reset today (unconfirmed)' : '官方公告 今天 重置（待确认）');
    await page.locator('[data-role=te-alert]').press('Enter');
    await expect(page.locator('[data-role=te-reminder-list]')).toContainText(locale === 'en' ? '~Dec 30' : '约 12月30日');
  });
}
