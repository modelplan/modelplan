// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { assertChartOrder } from '../chart-order.mjs';
import { appearance, commands, historyOfSessions, pageId, rawCommands, sampleWithDetails, shell } from '../fixture.mjs';
import { withQuotaDisplay } from '../quota-display-fixture.mjs';
import { withEffortComparisons } from '../te-comparison-fixture.mjs';
import { teEdgeFixture } from '../te-edge-fixture.mjs';
import { NOW, openDeck, scene, sub, win } from '../quota-states-fixture.mjs';
import { cutLines } from '../text-fit.mjs';

test.use({ timezoneId: 'UTC' });

const now = new Date('2026-11-04T12:00:00Z');

function readings() {
  const data = sampleWithDetails();
  const ref = data.subscriptions[0].subscriptionRef;
  data.details.recentSessions = [{ sessionRef: '00000000000000a1', subscriptionRef: ref, source: 'codex', model: 'model-a',
    effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T11:59:00Z', totalTokens: 1000 }];
  for (const [index, row] of data.projection.rows.entries()) {
    const stamp = '2026-11-04T11:55:00Z';
    row.expiresAt = null;
    row.state = 'fresh';
    for (const account of row.accounts) {
      account.observedAt = stamp;
      account.freshUntil = '2026-11-04T13:00:00Z';
      account.valueState = 'current';
      const seed = account.windows[0];
      account.windows = [
        { ...seed, id: 'five', role: 'session', durationSeconds: 18_000, label: { en: '5 hours', zh: '5 小时' } },
        { ...seed, id: 'week', role: 'weekly', durationSeconds: 604_800, label: { en: 'Week', zh: '周' } },
      ];
      for (const window of account.windows) {
        window.current = true;
        window.validUntil = account.freshUntil;
        window.resetsAt = account.freshUntil;
        window.remainingPercent = 79 - index * 19;
      }
    }
  }
  const codex = data.projection.rows[0].accounts[0];
  codex.windows.push({ ...codex.windows[0], id: 'extra', poolKey: 'models', remainingPercent: 0,
    label: { en: 'Extra model', zh: '专项模型' } });
  const gemini = data.projection.rows[3].accounts[0];
  gemini.windows = [{ ...gemini.windows[0], full: true, remainingPercent: 0 }];
  return data;
}

async function open(page, theme = 'day', load = {}, send = commands()) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, theme }, shell, ...load })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  return { receive, send };
}

async function settleDeck(page) {
  await page.locator('[data-role=te-deck]').evaluate(deck => {
    // The opening scale runs on the root. Skip looping lamps and timers with no keyframes.
    // Do not filter by playState: WebKit reads 'finished' from the clock while the last frame's scale is still applied (#4246).
    // Only the finished promise tells that the frame without it has come.
    const ending = deck.getAnimations({ subtree: true }).filter(animation =>
      animation.effect.getTiming().iterations !== Infinity && animation.effect.getKeyframes().length > 0);
    return Promise.all(ending.map(animation => animation.finished.catch(() => {})));
  });
}

const quotaHomeDesignFixture = () => {
  const data = readings();
  data.projection.rows[0].accounts[0].windows[2].remainingPercent = 100;
  for (const [index, row] of data.projection.rows.entries()) {
    const account = row.accounts[0];
    if (account.subscriptionRef) continue;
    const subscriptionRef = '00000000000000c' + index;
    account.subscriptionRef = subscriptionRef;
    data.subscriptions.push({ subscriptionRef, accounts: [{ tool: row.id, account }] });
  }
  const blank = { inputTokens: null, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null, eligibleRequests: 0,
    observedRequests: 0, generationTps: null, cacheHitRatio: null };
  const ranking = { attribution: 'source', measure: 'observed-output-tokens',
    recent7d: { entities: 0, top: [], totalObservedOutputTokens: 0 }, recent30d: { entities: 0, top: [], totalObservedOutputTokens: 0 } };
  // Go-shaped (D794): provenance is ["local-history"], bindings sit under subscriptions[].sources, and Go sends each
  // subscription's range usage with an explicit state. The page displays it without inferring anything.
  const measured = (tokens, estimatedUsd) => ({ state: 'measured', tokens, unit: 'total', ...(estimatedUsd === undefined ? {} : { estimatedUsd }) });
  const usages = [
    { today: measured(300_000_000, 30), recent7d: measured(3_900_000_000, 410), recent30d: measured(4_000_000_000, 420) },
    { today: measured(1_000_000_000, 90), recent7d: measured(1_000_000_000, 90), recent30d: measured(1_000_000_000, 90) },
    { today: measured(0), recent7d: measured(0), recent30d: measured(0) },
  ];
  const scopes = data.projection.rows.slice(0, 3).map((row, index) => ({
    subscriptionRef: row.accounts[0].subscriptionRef,
    sources: [{ source: row.id, bindingBasis: 'source-wide-current-binding', recent7d: blank, recent30d: blank }],
    usage: usages[index],
  }));
  data.history = {
    version: 1, coverage: 'local-history', dailyFrom: '2026-10-06', recordingSince: null, cycles: [],
    sources: ['local-history'], subscriptions: scopes,
    daily: [], hourly: [], models: ranking, tools: ranking, projects: { recent7d: [], recent30d: [] },
  };
  return data;
};

test('F02: a mixed-model recent session cannot outrank its scoped model totals', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true } });
  const data = quotaHomeDesignFixture();
  const [codex, claude] = data.history.subscriptions;
  const [alpha, bravo] = data.details.publication.models;
  const at = data.details.recentSessions[0].lastObservedAt;
  const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
  const other = { tokens: tokens(0), costUsd: null, costState: 'unpriced', count: 0, share: 0 };
  const scope = (subscriptionRef, model, count) => ({ subscriptionRef, sessionCount: 1, projects: [], otherProjects: 0,
    models: [{ model, tokens: count, effort: 'low', lastObservedAt: at }] });
  const mixed = { ...data.details.recentSessions[0], model: bravo.id, totalTokens: 300, effort: 'high' };
  const ranked = { ...mixed, tokens: tokens(300), projectRef: null, projectKind: 'none', projectState: 'none', modelApprox: false,
    title: null, firstObservedAt: at, running: false, share: 1, costUsd: null, costState: 'unpriced' };
  delete ranked.totalTokens;
  const empty = { tokens: tokens(0), costUsd: null, costState: 'unpriced', projectCount: 0, sessionCount: 0,
    projects: [], sessions: [], otherProjects: other, otherSessions: other, backgroundReview: null };
  const recent7d = { ...empty, tokens: tokens(300), sessionCount: 1, sessions: [ranked],
    subscriptionProjects: [scope(codex.subscriptionRef, alpha.id, 200)] };
  data.history.usage = { measure: 'total-tokens', today: empty, recent7d, recent30d: empty };
  data.details.recentSessions = [];

  const keys = page.locator('[data-role=te-model-key]:enabled');
  expect(await receive('display', { data })).toBe(true);
  await expect(keys).toHaveCount(1);
  await expect(keys.first()).toHaveAttribute('title', 'Alpha');

  data.details.recentSessions = [mixed, { ...mixed, sessionRef: '00000000000000a2', model: alpha.id, effort: 'medium',
    lastObservedAt: '2026-11-04T12:00:00Z', totalTokens: 200 }];
  expect(await receive('display', { data })).toBe(true);
  await expect(keys.first()).toHaveAttribute('title', 'Alpha');
  await expect(keys).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Effort preview' })).toBeDisabled();

  // Bravo can still rank when another verified scope actually reports its usage.
  recent7d.subscriptionProjects.push(scope(claude.subscriptionRef, bravo.id, 100));
  expect(await receive('display', { data })).toBe(true);
  await expect(keys).toHaveCount(2);
  const drawn = await keys.evaluateAll(nodes => nodes.map(node => ({ id: node.title, pos: node.getBoundingClientRect().x })));
  assertChartOrder(drawn, ['Alpha', 'Bravo'], 'TE Deck scoped model keys');
});

test.describe('Quota ranges in local time', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });

  test('F06 + Q20: D794 Deck clears today at local midnight and dates the 7 and 30 day figures until a new display', async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true }, shell: { ...shell, range: 'today' } });
    const data = quotaHomeDesignFixture();
    const { expected } = JSON.parse(readFileSync(new URL('../../../../testdata/cost-fixture/independent-cost.json', import.meta.url), 'utf8')).window;
    const scope = data.history.subscriptions[0];
    const measured = ({ tokens, usd }) => ({ state: 'measured', tokens, unit: 'total', estimatedUsd: usd });
    scope.usage = { today: measured(expected.today), recent7d: measured(expected.last7d), recent30d: measured(expected.last30d) };
    const midnight = new Date('2026-11-05T08:00:00Z');
    await page.clock.setFixedTime(new Date(midnight.getTime() - 60_000));
    expect(await receive('display', { data })).toBe(true);
    const reading = page.locator('[data-role=quota-home-usage]').first();
    await expect(reading).toContainText('561 K tokens');
    await expect(reading).toContainText('≈$1.1 est.');

    await page.clock.setFixedTime(midnight);
    expect(await receive('tick', { nowUnixMs: String(midnight.getTime()), reason: 'deadline' })).toBe(true);
    // D895 Q20, B1: "Nothing recorded" / "today yet" in the narrow Quota column.
    await expect(reading.locator('small')).toHaveText(['Nothing recorded', 'today yet']);
    await expect(reading).not.toContainText('Not reported');
    await expect(reading).not.toContainText('est.');
    // D895 Q20 keeps the old figures and B2 specifies "As of Nov 4" with the full date on hover.
    for (const [range, tokens] of [['7d', '691 K tokens'], ['30d', '851 K tokens']]) {
      await page.locator(`[data-role=te-range-key][data-act="${range}"]`).press('Enter');
      await expect(reading.locator('b')).toHaveText(tokens);
      const stamp = reading.locator('[data-role=quota-home-as-of]');
      await expect(stamp).toHaveText('As of Nov 4');
      await expect(stamp).toHaveAttribute('title', 'As of Nov 4, 2026');
      const lines = await reading.locator('b, [data-role=quota-home-as-of]').evaluateAll(nodes =>
        nodes.map(node => ({ id: node.textContent, pos: node.getBoundingClientRect().y })));
      assertChartOrder(lines, [tokens, 'As of Nov 4'], `Quota ${range} retained value and date`);
      await expect(reading).not.toContainText('Not reported');
      await expect(reading).not.toContainText('est.');
    }

    // AUD-02: yesterday's kept reply drawn again after midnight is still yesterday's, and a reply that does not say
    // its day (an older engine) is not known to be today's.
    expect(await receive('display', { data: { ...data, calculatedOn: '2026-11-04' } })).toBe(true);
    await expect(reading.locator('b')).toHaveText('851 K tokens');
    await expect(reading.locator('[data-role=quota-home-as-of]')).toHaveText('As of Nov 4');
    expect(await receive('display', { data: { ...data, calculatedOn: undefined } })).toBe(true);
    // D895 Q20 permits retained ranges with an as-of date. D794 still withholds undated figures.
    await expect(reading.locator('b')).toHaveCount(0);
    await expect(reading.locator('small')).toHaveText(['No record']);
    await expect(reading).not.toContainText('est.');
    await page.locator('[data-role=te-subscription]').first().press('Enter');
    const scopedReading = page.locator('[data-role=quota-home-single-usage][data-range="7d"] .te-home-usage-value');
    await expect(scopedReading.locator('b')).toHaveCount(0);
    await expect(scopedReading.locator('small')).toHaveText(['No record']);
    expect(await receive('display', { data: { ...data, calculatedOn: '2026-11-04' } })).toBe(true);
    await expect(scopedReading.locator('b')).toHaveText('691K');
    await expect(scopedReading.locator('[data-role=quota-home-as-of]')).toHaveText('As of Nov 4');
    await page.locator('[data-role=te-all]').press('Enter');

    await page.locator('[data-role=te-range-key][data-act=today]').press('Enter');
    for (const calculatedOn of ['2026-11-04', undefined]) {
      expect(await receive('display', { data: { ...data, calculatedOn } })).toBe(true);
      await expect(reading.locator('small')).toHaveText(['Nothing recorded', 'today yet']);
      await expect(reading.locator('b')).toHaveCount(0);
      await expect(reading).not.toContainText('est.');
    }

    scope.usage.today = measured({ tokens: 0, usd: 0 });
    data.calculatedOn = '2026-11-05';
    expect(await receive('display', { data })).toBe(true);
    await page.locator('[data-role=te-range-key][data-act="30d"]').press('Enter');
    await expect(reading).toContainText('851 K tokens');
    await expect(reading).toContainText('≈$1.7 est.');
    await page.locator('[data-role=te-range-key][data-act=today]').press('Enter');
    await expect(reading).toContainText('0 tokens');
    await expect(reading).toContainText('≈$0 est.');
  });
});

test.describe('D895 B1 and B2: the Quota usage column on a new day', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });

  const setup = async page => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true }, shell: { ...shell, range: 'today' } });
    const data = quotaHomeDesignFixture();
    const scope = data.history.subscriptions[0];
    const measured = ({ tokens, usd }) => ({ state: 'measured', tokens, unit: 'total', estimatedUsd: usd });
    scope.usage = { today: measured({ tokens: 1000, usd: 1 }), recent7d: measured({ tokens: 2000, usd: 2 }), recent30d: measured({ tokens: 3000, usd: 3 }) };
    const midnight = new Date('2026-11-05T08:00:00Z');
    await page.clock.setFixedTime(new Date(midnight.getTime() - 60_000));
    expect(await receive('display', { data })).toBe(true);
    await page.clock.setFixedTime(midnight);
    expect(await receive('tick', { nowUnixMs: String(midnight.getTime()), reason: 'deadline' })).toBe(true);
    return { receive };
  };

  test('B1: English splits "Nothing recorded" and "today yet" into two 11/500 #959592 lines, Chinese is one line', async ({ page }) => {
    const { receive } = await setup(page);
    const lines = () => page.locator('[data-role=quota-home-usage]').first().locator('small').evaluateAll(nodes =>
      nodes.map(node => { const s = getComputedStyle(node), r = node.getBoundingClientRect(); return { text: node.textContent, size: s.fontSize, weight: s.fontWeight, color: s.color, top: Math.round(r.top) }; }));
    const en = await lines();
    expect(en.map(line => line.text)).toEqual(['Nothing recorded', 'today yet']);
    for (const line of en) expect([line.size, line.weight, line.color]).toEqual(['11px', '500', 'rgb(149, 149, 146)']);
    expect(en[1].top).toBeGreaterThan(en[0].top);
    expect(await receive('appearance', { ...appearance, locale: 'zh-CN', reduceMotion: true })).toBe(true);
    expect((await lines()).map(line => line.text)).toEqual(['还没有今天的记录']);
  });

  test('B2: this column dates the 7 and 30 day figures without the year ("As of Nov 4", "截至 11月4日"); the hover text keeps it', async ({ page }) => {
    const { receive } = await setup(page);
    const stamp = page.locator('[data-role=quota-home-as-of]').first();
    for (const range of ['7d', '30d']) {
      await page.locator(`[data-role=te-range-key][data-act="${range}"]`).press('Enter');
      await expect(stamp).toHaveText('As of Nov 4');
      await expect(stamp).toHaveAttribute('title', 'As of Nov 4, 2026');
    }
    expect(await receive('appearance', { ...appearance, locale: 'zh-CN', reduceMotion: true, })).toBe(true);
    await expect(stamp).toHaveText('截至 11月4日');
    await expect(stamp).toHaveAttribute('title', /^截至 2026年11月4日$/);
  });
});

test.describe('AUD-02 after a change of time zone', () => {
  test.use({ timezoneId: 'Asia/Tokyo' });

  test('D794: a reply counted on the old zone’s day is not today’s', async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true }, shell: { ...shell, range: 'today' } });
    const data = quotaHomeDesignFixture();
    const reading = page.locator('[data-role=quota-home-usage]').first();
    // 09:00 on the 5th in Tokyo is still the 4th where the engine counted.
    await page.clock.setFixedTime(new Date('2026-11-05T00:00:00Z'));
    expect(await receive('display', { data })).toBe(true);
    // D895 Q20/B1 uses the new-day copy when the engine day does not match the local day.
    await expect(reading.locator('small')).toHaveText(['Nothing recorded', 'today yet']);
    await expect(reading.locator('b')).toHaveCount(0);
    data.calculatedOn = '2026-11-05';
    expect(await receive('display', { data })).toBe(true);
    await expect(reading).toContainText('300 M tokens');
  });

  test('D794: a drawn reply keeps its day when the clock moves to the day before', async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true }, shell: { ...shell, range: 'today' } });
    const data = quotaHomeDesignFixture();
    data.calculatedOn = '2026-11-05';
    const reading = page.locator('[data-role=quota-home-usage]').first();
    const now = Date.parse('2026-11-04T15:30:00Z'); // 00:30 on the 5th in Tokyo
    await page.clock.setFixedTime(new Date(now));
    expect(await receive('display', { data })).toBe(true);
    await expect(reading).toContainText('300 M tokens');
    // Los Angeles is 17 hours behind: 07:30 on the 4th. WebKit cannot change a page's zone, so its local dates are moved.
    expect(await page.evaluate(() => {
      const Local = Date, behind = 17 * 3_600_000;
      globalThis.Date = class extends Local {
        constructor(...parts) { super(...parts.length > 1 ? [new Local(...parts).getTime() + behind] : parts); Object.setPrototypeOf(this, new.target.prototype); }
        getFullYear() { return new Local(this.getTime() - behind).getFullYear(); }
        getMonth() { return new Local(this.getTime() - behind).getMonth(); }
        getDate() { return new Local(this.getTime() - behind).getDate(); }
        getDay() { return new Local(this.getTime() - behind).getDay(); }
        getHours() { return new Local(this.getTime() - behind).getHours(); }
      };
      const day = new Date();
      return [day.getMonth() + 1, day.getDate(), day.getHours(), new Date(2026, 10, 5).toISOString()];
    })).toEqual([11, 4, 7, '2026-11-05T08:00:00.000Z']);
    expect(await receive('tick', { nowUnixMs: String(now), reason: 'deadline' })).toBe(true);
    // D895 Q20/B1 also applies when the local day moves backward.
    await expect(reading.locator('small')).toHaveText(['Nothing recorded', 'today yet']);
    await expect(reading.locator('b')).toHaveCount(0);
  });
});

test('AUD-05: a hidden subscription never supplies the Deck model keys through the engine all-scope ranking', async ({ page }) => {
  const hidden = readings().subscriptions[0].subscriptionRef;
  const keys = page.locator('[data-role=te-model-key]:enabled');
  const { receive } = await open(page);
  expect(await receive('display', { data: withEffortComparisons(readings()) })).toBe(true);
  await expect(keys).toHaveCount(1);
  expect(await receive('appearance', { ...appearance, theme: 'day', hiddenMembers: [hidden] })).toBe(true);
  expect(await receive('display', { data: withEffortComparisons(readings()) })).toBe(true);
  await expect(keys).toHaveCount(0);
});

test('AUD-08 macrevb-1872-3: with the host subscription list, a drag in All goes on across refreshes, and ends only when the selected subscription goes', async ({ page }) => {
  const { receive } = await open(page);
  const build = () => {
    const data = quotaHomeDesignFixture();
    const [first, second] = data.subscriptions.map(subscription => subscription.subscriptionRef);
    data.details.recentSessions = [first, second].map((subscriptionRef, index) => ({ ...data.details.recentSessions[0], sessionRef: '00000000000000b' + index, subscriptionRef }));
    return data;
  };
  let data = build();
  const ids = data.subscriptions.map(subscription => subscription.subscriptionRef);
  expect(await receive('seen', { ids })).toBe(true);
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await expect(page.getByRole('table')).toHaveAccessibleName('Quota · All');
  const dial = page.locator('[data-role=te-dial]');
  await expect(dial).toBeEnabled();
  await settleDeck(page);
  const box = await dial.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const heading = page.getByRole('heading', { name: /^Preview / });
  // several detents in one gesture: the first preview must not drop the pointer
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 30, { steps: 3 });
  await expect(heading).toBeVisible();
  await page.mouse.move(x, y, { steps: 3 });
  await expect(heading).toHaveAccessibleName('Preview M Alpha compare only, nothing changes');
  await expect(heading.getByRole('link')).toHaveAccessibleName('Alpha · Models');
  await expect(page.locator('[data-role=comparison-value]')).toHaveText(['±0%', '×1.0', '—']);
  await expect(page.locator('[data-role=quota-tape]')).toHaveCount(0);
  await page.mouse.move(x, y + 30, { steps: 3 });
  await expect(heading).toBeVisible();
  await page.mouse.move(x, y, { steps: 3 });
  await expect(heading).toBeVisible();
  await page.mouse.up();
  await expect(heading).toHaveCount(0);

  // a compare hold survives the refreshes that follow it
  await dial.press('ArrowLeft');
  await expect(heading).toBeVisible();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(heading).toHaveCount(0);
  expect(await receive('tick', { nowUnixMs: String(now.getTime() + 1000), reason: 'deadline' })).toBe(true);
  expect(await receive('display', { data: withEffortComparisons(build()) })).toBe(true);
  await page.waitForTimeout(400);
  await expect(heading).toHaveCount(0);
  await page.mouse.up();
  await page.keyboard.press('Escape');

  // when the selected subscription disappears the gesture ends
  await page.keyboard.press('1');
  await expect(page.getByRole('table')).toHaveAccessibleName('Quota · Codex');
  await page.mouse.move(x, y);
  await page.mouse.down();
  data = build();
  data.projection.rows.shift();
  data.subscriptions.shift();
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await expect(page.getByRole('table')).toHaveAccessibleName('Quota · All');
  await page.mouse.move(x, y + 60, { steps: 4 });
  await page.mouse.up();
  await expect(heading).toHaveCount(0);
});

test('AUD-08: a number key switching subscriptions with the same model ends a held knob drag', async ({ page }) => {
  const { receive } = await open(page);
  const data = quotaHomeDesignFixture();
  const [first, second] = data.subscriptions.map(subscription => subscription.subscriptionRef);
  data.details.recentSessions = [first, second].map((subscriptionRef, index) => ({ ...data.details.recentSessions[0], sessionRef: '00000000000000b' + index, subscriptionRef }));
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await page.keyboard.press('1');
  await expect(page.getByRole('table')).toHaveAccessibleName('Quota · Codex');
  const dial = page.locator('[data-role=te-dial]');
  await expect(dial).toBeEnabled();
  await settleDeck(page);
  const box = await dial.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.keyboard.press('2');
  await expect(page.getByRole('table')).toHaveAccessibleName('Quota · Claude Code');
  await page.mouse.move(x, y + 60, { steps: 4 });
  await page.mouse.up();
  await expect(page.getByRole('heading', { name: /^Preview / })).toHaveCount(0);
  await expect(page.getByRole('table')).toHaveAccessibleName('Quota · Claude Code');
});

test('AUD-08: a knob drag ends when the range changes by keyboard, and one without a range change still previews', async ({ page }) => {
  const { receive } = await open(page);
  expect(await receive('display', { data: withEffortComparisons(readings()) })).toBe(true);
  const dial = page.locator('[data-role=te-dial]');
  await expect(dial).toBeEnabled();
  await settleDeck(page);
  const box = await dial.boundingBox();
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  const preview = page.getByRole('heading', { name: /^Preview / });
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 60, { steps: 4 });
  await expect(preview).toBeVisible();
  await page.mouse.up();
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);

  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.keyboard.press('t');
  await page.mouse.move(x, y + 60, { steps: 4 });
  await page.mouse.up();
  await expect(preview).toHaveCount(0);

  // cycling all three ranges back to the starting one while the knob is held still ends the gesture too
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let turn = 0; turn < 3; turn++) await page.keyboard.press('t');
  await page.mouse.move(x, y + 60, { steps: 4 });
  await page.mouse.up();
  await expect(preview).toHaveCount(0);
});

test('te-small-web-fixes-1215: an output figure reads "12.3 M output" with the whole text in the title', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true } });
  const data = quotaHomeDesignFixture();
  const figureUsage = { state: 'measured', tokens: 12_300_000, unit: 'output' };
  Object.assign(data.history.subscriptions[0].usage, { today: figureUsage, recent7d: figureUsage, recent30d: figureUsage });
  expect(await receive('display', { data })).toBe(true);
  const figure = page.locator('[data-role=quota-home-usage] b').first();
  await expect(figure).toHaveText('12.3 M output');
  await expect(figure).toHaveAttribute('title', '12.3 M output tokens');
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN', reduceMotion: true })).toBe(true);
  await expect(figure).toHaveText('12.3 M 输出');
  await expect(figure).toHaveAttribute('title', '12.3 M 输出 token');
});

test('F08: Deck share counts only subscriptions with measured usage', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true } });
  const data = quotaHomeDesignFixture();
  data.projection.rows = data.projection.rows.slice(0, 2);
  data.subscriptions = data.subscriptions.slice(0, 2);
  data.history.subscriptions = data.history.subscriptions.slice(0, 2);
  const other = data.history.subscriptions[1].usage;
  other.recent7d = { state: 'not-reported', tokens: 0, unit: 'total' };
  expect(await receive('display', { data })).toBe(true);
  await expect(page.locator('[data-role=quota-home-usage]').nth(1).locator('small')).toHaveText(['No record']);
  await page.locator('[data-role=te-subscription]').first().press('Enter');
  const detail = page.locator('[data-role=quota-home-single-usage][data-range="7d"]');
  // #3192: the only subscription with use would read 100%, so no share is drawn.
  await expect(detail).not.toContainText('100%');

  other.recent7d.state = 'measured';
  expect(await receive('display', { data })).toBe(true);
  await expect(detail).toContainText('100% of all subscriptions');
});

for (const locale of ['en', 'zh-CN']) {
  test(`#3295 scoped Quota opens Usage at the row range and restores its place in ${locale}`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
    expect(await receive('display', { data: quotaHomeDesignFixture() })).toBe(true);
    await page.keyboard.press('1');
    await page.keyboard.press('Meta+1');
    const screen = page.locator('.te-screen'), title = screen.locator('.te-screen-title b');
    const quota = await title.innerText();
    const list = screen.locator('[data-role=quota-home-window-scroll]');
    const rows = list.locator('[data-role=quota-home-single-usage]');
    const range = page.locator('[data-role=te-range-key][aria-pressed=true]');
    const back = screen.locator('[data-back]');
    for (const [index, target] of ['today', '7d'].entries()) {
      const row = rows.nth(index);
      await expect(row.locator('.te-home-window-label .te-lead-mark')).toBeVisible();
      // The list scrolls, so its quota readings come first and the two usage links last.
      await page.keyboard.press('End');
      if (!index) await page.keyboard.press('ArrowUp');
      await expect(row).toBeFocused();
      const offset = await list.evaluate(node => node.scrollTop);
      await page.keyboard.press('Enter');
      await expect(page.locator('[data-role=te-page-key][data-act=page1]')).toHaveAttribute('aria-pressed', 'true');
      await expect(title).toContainText('Codex');
      await expect(range).toHaveAttribute('data-act', target);
      await page.keyboard.press('Escape');
      await expect(title).toHaveText(quota);
      await expect(range).toHaveAttribute('data-act', '7d');
      await expect(row).toBeFocused();
      expect(await list.evaluate(node => node.scrollTop)).toBe(offset);
      await row.click({ position: { x: 350, y: 20 } });
      await expect(range).toHaveAttribute('data-act', target);
      await expect(title).toContainText('Codex');
      await back.click();
      await expect(row).toBeFocused();
      await expect(title).toHaveText(quota);
      await expect(range).toHaveAttribute('data-act', '7d');
    }
  });
}

test('Single Quota ranks each usage row by its own range and shows effort only for Today', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true } });
  const data = quotaHomeDesignFixture();
  const { subscriptionRef } = data.history.subscriptions[0];
  const [alpha, bravo] = data.details.publication.models;
  const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
  const none = { tokens: tokens(0), costUsd: null, costState: 'unpriced', count: 0, share: 0 };
  // Alpha leads today, Bravo the week and Alpha the month, there last at another effort.
  const leaders = { today: [alpha, bravo, 'medium'], recent7d: [bravo, alpha, 'medium'], recent30d: [alpha, bravo, 'low'] };
  const observed = ([first, second, effort]) => [[first, 200], [second, 100]].map(([model, count]) =>
    ({ model: model.id, tokens: count, effort: model === alpha ? effort : 'high', lastObservedAt: '2026-11-04T11:00:00Z' }));
  const range = leading => ({ tokens: tokens(300), costUsd: null, costState: 'unpriced', projectCount: 0, sessionCount: 0,
    projects: [], sessions: [], otherProjects: none, otherSessions: none, backgroundReview: null,
    subscriptionProjects: [{ subscriptionRef, sessionCount: 1, projects: [], otherProjects: 0, models: observed(leading) }] });
  data.history.usage = { measure: 'total-tokens' };
  for (const [id, leading] of Object.entries(leaders)) data.history.usage[id] = range(leading);
  data.details.recentSessions = [];
  // The engine's own ranking carries the efforts; an older snapshot without one still ranks the models.
  const ranked = structuredClone(data), ladders = new Map();
  for (const [id, leading] of Object.entries(leaders)) {
    const { effortComparisons } = withEffortComparisons(structuredClone(data), observed(leading).map(entry => ({ ...entry,
      subscriptionRef, source: 'codex', totalTokens: entry.tokens }))).details;
    for (const ladder of effortComparisons.ladders) ladders.set(ladder.model + ':' + ladder.current, ladder);
    ranked.details.effortComparisons = { ...effortComparisons, ...ranked.details.effortComparisons, [id]: effortComparisons[id] };
  }
  ranked.details.effortComparisons.ladders = [...ladders.values()];
  expect(await receive('display', { data })).toBe(true);
  await page.locator('[data-role=te-subscription]').first().press('Enter');
  const top = id => page.locator(`[data-role=quota-home-single-usage][data-range="${id}"] .te-home-usage-detail .te-home-line-one`);
  const leading = page.locator('[data-role=te-model-key]').first();
  for (const [shown, today] of [[data, 'Top model Alpha'], [ranked, 'Top model Alpha ★M']]) {
    expect(await receive('display', { data: shown })).toBe(true);
    for (const [lever, key] of [[0, 'Alpha'], [1, 'Bravo'], [2, 'Alpha']]) {
      await page.locator('[data-role=te-range-key]').nth(lever).press('Enter');
      // The model keys follow the lever; the two rows keep the range they name.
      await expect(leading).toHaveAttribute('title', key);
      await expect.soft(top('today')).toHaveText(new RegExp('^' + today + '\\s*$'));
      await expect.soft(top('7d')).toHaveText('Top model Bravo');
    }
  }
});

test('Signed Deck redesign: overview usage follows the range and distinguishes zero from no record', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale: 'zh-CN', reduceMotion: true } });
  const data = quotaHomeDesignFixture();
  data.projection.rows[0].accounts[0].windows = data.projection.rows[0].accounts[0].windows.filter(window => window.role === 'weekly');
  expect(await receive('display', { data })).toBe(true);
  const header = page.locator('[data-role=quota-home-usage-header]');
  const cells = page.locator('[data-role=quota-home-usage]');
  await expect(header).toHaveText('用量 · 7天');
  await expect(cells.nth(0)).toContainText('3.9 B token');
  const [labelBox, readBox] = await Promise.all([header.boundingBox(), cells.nth(0).boundingBox()]);
  expect(readBox.x).toBe(labelBox.x);
  await expect(cells.nth(0)).toContainText('≈$410 估算');
  await expect(cells.nth(2)).toContainText('0 token');
  await expect(cells.nth(2)).toContainText('本机未用');
  await expect(cells.nth(3).locator('small')).toHaveText(['没有记录']);
  await expect(cells.locator('.te-bar')).toHaveCount(0);
  await page.locator('[data-role=te-range-key][data-act=today]').press('Enter');
  await expect(header).toHaveText('用量 · 今天');
  await expect(cells.nth(0)).toContainText('300 M token');
  await page.locator('[data-role=te-range-key][data-act="30d"]').press('Enter');
  await expect(header).toHaveText('用量 · 30天');
  await expect(cells.nth(0)).toContainText('4 B token');

  const ambiguous = quotaHomeDesignFixture();
  // Go withholds a source bound to two subscriptions: its subscription is not reported, never a zero.
  ambiguous.history.subscriptions[0].usage = Object.fromEntries(['today', 'recent7d', 'recent30d'].map(key => [key, { state: 'not-reported', tokens: 0, unit: 'total' }]));
  expect(await receive('display', { data: ambiguous })).toBe(true);
  await expect(cells.nth(0)).toContainText('没有记录');
  await expect(cells.nth(1)).toContainText('1 B token');
});

test('macrevb-1775-1: Go-shaped history with a covered, unused, uniquely bound range shows 0 token and no use', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale: 'en', reduceMotion: true } });
  const data = quotaHomeDesignFixture();
  expect(data.history.sources).toEqual(['local-history']);
  expect(await receive('display', { data })).toBe(true);
  const cells = page.locator('[data-role=quota-home-usage]');
  await expect(cells.nth(2)).toContainText('0 token');
  const emptyLabel = cells.nth(2).locator('small');
  await expect(emptyLabel).toHaveText('None on this Mac');
  await expect(emptyLabel).toHaveAttribute('title', 'No use on this Mac in this range');
  // A subscription Go does not report stays unavailable, and the page never turns it into a zero.
  await expect(cells.nth(3)).toContainText('No record');
  await expect(cells.nth(3)).not.toContainText('0 token');
});

for (const [locale, label, title] of [
  ['en', 'Unassigned history', 'History can’t be linked to an account'],
  ['zh-CN', '记录未归到账号', '分不清历史属于哪个账号'],
]) {
  test(`#2609: unassigned history is not called unused on this Mac (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale, reduceMotion: true } });
    const data = quotaHomeDesignFixture();
    const [, claude] = data.history.subscriptions;
    claude.usage.recent7d = { state: 'measured', tokens: 0, unit: 'total' };
    const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
    const other = { tokens: tokens(0), costUsd: null, costState: 'unpriced', count: 0, share: 0 };
    const empty = { tokens: tokens(0), costUsd: null, costState: 'unpriced', projectCount: 0, sessionCount: 0,
      projects: [], sessions: [], otherProjects: other, otherSessions: other, backgroundReview: null };
    const recent7d = { ...empty, bindings: [{ source: 'claude-code', state: 'unbound', subscriptionRef: null, sessions: 2,
      reason: 'before_cutoff', pricedTokens: 0, tokens: tokens(12_000), costUsd: null }] };
    data.history.usage = { measure: 'total-tokens', today: empty, recent7d, recent30d: empty };
    expect(await receive('display', { data })).toBe(true);

    const check = async line => {
      await expect(line).toHaveText(label);
      await expect(line).toHaveAttribute('title', title);
      expect(await line.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)).toBe(true);
    };
    await check(page.locator('[data-role=quota-home-usage]').nth(1).locator('small'));
    expect(await receive('shell', { ...shell, scope: claude.subscriptionRef, scopeRevision: 1 })).toBe(true);
    const rows = page.locator('[data-role=quota-home-single-usage]');
    await check(rows.and(page.locator('[data-range="7d"]')).locator('.te-home-usage-value small'));
    // The history is in the seven days only, so the Today row says nothing of it.
    await expect(rows.and(page.locator('[data-range=today]'))).not.toContainText(label);
  });
}

for (const locale of ['en', 'zh-CN']) {
  test(`#2991: every local usage state fits the narrow usage column (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale, reduceMotion: true } });
    const data = quotaHomeDesignFixture();
    const tool = data.projection.rows[3].id;
    const cell = page.locator('[data-role=quota-home-usage]').nth(3);
    const seen = new Set();
    for (const availability of ['consent_required', 'empty', 'not_counted', 'not_offered', 'not_detected', 'not_supported_yet', 'partial', 'stale', 'denied', 'off', 'privacy_blocked']) {
      data.history.providerHistory = [{ tool, availability }];
      expect(await receive('display', { data })).toBe(true);
      const lines = cell.locator('small');
      await expect(lines.first()).toHaveAttribute('title', /.+/);
      seen.add(await cell.textContent());
      expect(await lines.evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)), availability).toBe(true);
    }
    // The last two are one state for the reader: off.
    expect(seen.size).toBe(10);
  });
}

test('Signed Deck redesign: use a tighter specialty in its own quota column and keep every window in detail', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', reduceMotion: true } });
  const data = quotaHomeDesignFixture();
  const [account] = data.projection.rows[0].accounts;
  const [session, week, extra] = account.windows;
  extra.remainingPercent = 100;
  account.windows.push(
    { ...session, id: 'daily-cap', role: 'daily', durationSeconds: 86400, poolKey: 'pool-a', label: { en: 'Credit pool', zh: '积分池' }, remainingPercent: 25 },
    { ...week, id: 'opus-week', poolKey: 'opus', label: { en: 'Opus weekly', zh: 'Opus 周' }, remainingPercent: 90 },
    { ...week, id: 'mcp-month', role: 'monthly', durationSeconds: 2592000, limitKey: 'mcp', poolKey: 'main', label: { en: 'MCP', zh: 'MCP' }, remainingPercent: 35 },
  );
  expect(await receive('display', { data })).toBe(true);
  const row = page.getByRole('row').filter({ hasText: 'Codex' });
  const quotas = row.locator('[data-role=quota-value]');
  await expect(quotas).toHaveCount(3);
  await expect(quotas.nth(0)).toHaveAttribute('data-reading', account.subscriptionRef + ':five');
  await expect(quotas.nth(1)).toHaveAttribute('data-reading', account.subscriptionRef + ':week');
  // #2607: the ZCode call count, as Go sends it, is tighter than the week and still never takes the column.
  await expect(row).not.toContainText('MCP');
  await expect(quotas.nth(1)).toHaveClass(/te-secondary/);
  await expect(quotas.nth(2)).toContainText('Credit pool');
  await expect(quotas.nth(2)).not.toHaveClass(/te-secondary/);
  // The tightest reading leads the row in white 19/600, also in the last column.
  await expect(quotas.nth(2).locator('b')).toHaveCSS('font-size', '19px');
  await expect(quotas.nth(2).locator('b')).toHaveCSS('color', 'rgb(240, 240, 236)');
  await expect(row).not.toContainText('Opus weekly');

  await page.locator('[data-role=te-subscription]').first().press('Enter');
  const windows = page.locator('[data-role=quota-home-window-scroll]');
  const usage = page.locator('[data-role=quota-home-single-usage]');
  await expect(windows.locator('.te-window-row')).toHaveCount(account.windows.length);
  await expect(windows).toContainText('Opus weekly');
  await expect(windows).toContainText('MCP');
  await expect(usage.locator('.te-home-usage-value b')).toHaveText(['300M', '3.9B']);
  expect(await usage.first().evaluate(row => row.offsetTop)).toBe(40 + 48 * account.windows.length);
  // More than four rows: the list scrolls without a system scroll bar in the glass, and Tab reaches it with a focus mark.
  expect(await windows.evaluate(node => [node.offsetWidth - node.clientWidth, node.scrollHeight > node.clientHeight])).toEqual([0, true]);
  expect(await windows.evaluate(node => getComputedStyle(node, '::-webkit-scrollbar').display)).toBe('none');
  await windows.focus();
  await expect(windows).toHaveCSS('outline-style', 'solid');
  // #3295: the arrows walk every reading of the list, down to the usage links and back, and each stands whole in the glass.
  await page.locator('[data-role=te-screen]').focus();
  const stops = windows.locator('[data-reading-row], [data-lead]');
  const count = await stops.count();
  expect(count).toBe(account.windows.length + 2);
  const whole = row => row.evaluate(node => {
    const list = node.closest('[data-role=quota-home-window-scroll]').getBoundingClientRect(), box = node.getBoundingClientRect();
    return box.top >= list.top - 1 && box.bottom <= list.bottom + 1;
  });
  for (let i = 0; i < count; i++) {
    await page.keyboard.press('ArrowDown');
    await expect(stops.nth(i)).toBeFocused();
    expect(await whole(stops.nth(i)), 'row ' + i).toBe(true);
  }
  await page.keyboard.press('Home');
  await expect(stops.first()).toBeFocused();
  await expect(stops.first()).toHaveCSS('outline-style', 'solid');
  expect(await whole(stops.first())).toBe(true);
});

// #3104: a one-time grant that has lapsed at the previewed instant is not chosen for the Usage column.
for (const [locale, words] of Object.entries({ en: { bonus: 'Bonus credits' }, 'zh-CN': { bonus: '赠送积分' } })) {
  test(`#3104: a preview past a one-time grant's expiry keeps the Usage column (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale, reduceMotion: true },
      shell: { ...shell, range: 'today' } });
    const data = quotaHomeDesignFixture();
    const [account] = data.projection.rows[0].accounts;
    const [session, week] = account.windows;
    for (const window of [session, week]) {
      window.remainingPercent = 80;
      window.resetsAt = '2026-11-10T12:00:00Z';
    }
    account.windows = [session, week, { ...week, id: 'bonus', role: 'other', poolKey: 'bonus', durationSeconds: null, resetsAt: null,
      label: { en: 'Bonus credits', zh: '赠送积分' }, remainingPercent: 10, expiresAt: '2026-11-04T13:00:00Z' }];
    expect(await receive('display', { data })).toBe(true);
    const row = page.getByRole('row').filter({ hasText: 'Codex' });
    const extra = row.locator('.te-home-usage-value');
    await expect(extra).toContainText(words.bonus);
    const tape = page.locator('[data-role=quota-tape]');
    for (let i = 0; i < 2; i++) await tape.press('Shift+ArrowRight');
    await expect(page.locator('.te-tape-preview .te-tape-plate')).toHaveText('14:00');
    await expect(row.locator('[data-role=quota-home-usage]')).toContainText('300');
    await expect(row).not.toContainText(words.bonus);
  });
}

for (const locale of ['en', 'zh-CN']) {
  test(`#4637: monthly credits fit the long column and leave the week and next row clear (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale, reduceMotion: true } }, rawCommands());
    await page.clock.setFixedTime(new Date(NOW));
    for (const [usedCredits, amount, mixed] of [
      [12.5, '12.5', false], [19614.375, '19,614', false], [1, '1', false],
      [12.5, '12.5', true], [19614.375, '19,614', true],
    ]) {
      const windows = mixed ? [win('five', { left: 9 }), win('week', { left: usedCredits === 12.5 ? 42 : 100 })] : [];
      const first = sub('codex', { windows });
      const display = withQuotaDisplay(scene(mixed ? [first, sub('claude')] : [first]).data);
      const shown = display.projection.rows[0].accounts[0];
      shown.windows.push({ id: 'month', role: 'monthly', durationSeconds: null, label: { en: 'Monthly', zh: '每月' },
        limitKey: 'credits', poolKey: 'main', remainingPercent: null, usedCredits, resetMode: 'fixed', current: true,
        observedAt: shown.observedAt, validUntil: shown.freshUntil, resetsAt: shown.freshUntil, displayUntil: shown.freshUntil });
      for (const verdict of shown.quotaDisplay) {
        verdict.windows.push({ id: 'month', state: 'normal' });
        if (!mixed) verdict.state = 'normal';
      }
      expect(await receive('display', { data: display })).toBe(true);
      const credits = page.locator('.te-monthly-credits');
      const unit = usedCredits === 1 ? 'credit' : 'credits';
      await expect(credits).toHaveText(locale === 'en' ? `${amount} ${unit} this month` : `本月 ${amount} 点数`);
      await page.evaluate(() => document.fonts.ready);
      expect(await cutLines(credits)).toEqual([]);
      const box = await credits.boundingBox();
      const row = await page.locator('.te-quota-home-row').first().boundingBox();
      expect(box.y).toBeGreaterThan(row.y);
      expect(box.y + box.height).toBeLessThanOrEqual(row.y + row.height);
      if (mixed) {
        const cell = credits.locator('..');
        const number = await cell.locator('[data-role=reading-number]').boundingBox();
        const bar = await cell.locator('.te-bar').boundingBox();
        const reset = await cell.locator('.te-value small').boundingBox();
        const next = await page.locator('.te-quota-home-row').nth(1).boundingBox();
        expect(box.x).toBeGreaterThanOrEqual(number.x + number.width);
        expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
        expect(bar.y + bar.height).toBeLessThanOrEqual(reset.y);
        expect(reset.y + reset.height).toBeLessThanOrEqual(next.y);
      }
    }
  });
}

// #2607, #2644: the monthly quota on the Deck Quota page.
const monthOf = (window, remainingPercent, resetsAt) => ({ ...window, id: 'month', role: 'monthly', durationSeconds: 2_592_000, limitKey: 'main',
  poolKey: 'main', label: { en: 'Monthly', zh: '每月' }, remainingPercent, resetsAt });

for (const [locale, words] of Object.entries({
  en: { both: 'Week / Month', month: 'Month', week: 'Week', short: '5h', small: 'mo · in 11d 20h', alone: 'In 11d 20h', unknown: 'mo · unknown' },
  'zh-CN': { both: '周 / 月', month: '月', week: '周', short: '5时', small: '月 · 11天20时后', alone: '11 天 20 小时后', unknown: '月 · 时间未知' },
})) {
  test(`#2644: a monthly quota shares the second Deck column with the week (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale, reduceMotion: true } });
    const data = quotaHomeDesignFixture();
    const [codex, claude] = data.projection.rows;
    const week = claude.accounts[0].windows[1];
    claude.accounts[0].windows = [monthOf(week, 72, '2026-11-16T08:00:00Z')];
    data.projection.rows = [codex, claude];
    const header = page.locator('.te-quota-home-labels small').nth(1);
    const short = page.locator('.te-quota-home-labels small').nth(0);
    const cell = page.locator('.te-quota-home-row').nth(1).locator('.te-home-quota-cell').nth(1);
    expect(await receive('display', { data })).toBe(true);
    await expect(header).toHaveText(words.both);
    await expect(short).toHaveText(words.short);
    await expect(cell.locator('[data-role=reading-number]')).toHaveText('72%');
    await expect(cell.locator('small')).toHaveText(words.small);
    expect(await cell.locator('small').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: testInfo.outputPath(`deck-week-month-${locale}.png`) });

    // The line ends where its bar ends, clear of the cost beside it.
    const past = () => cell.evaluate(node => {
      const range = document.createRange(); range.selectNodeContents(node.querySelector('small'));
      return range.getBoundingClientRect().right - node.querySelector('.te-bar').getBoundingClientRect().right;
    });
    expect(await past()).toBeLessThanOrEqual(0);
    claude.accounts[0].windows = [monthOf(week, 72, null)];
    expect(await receive('display', { data })).toBe(true);
    await expect(cell.locator('small')).toHaveText(words.unknown);
    expect(await past()).toBeLessThanOrEqual(0);

    // The ZCode call count beside a week leaves the column to the week.
    claude.accounts[0].windows = [week, { ...monthOf(week, 1, '2026-11-16T08:00:00Z'), limitKey: 'mcp', label: { en: 'MCP', zh: 'MCP' } }];
    expect(await receive('display', { data })).toBe(true);
    await expect(header).toHaveText(words.week);
    // #2607: the count takes neither quota column. #2086: nearly used up, it is the extra window that stands under Usage.
    for (const quota of await page.locator('.te-quota-home-row').nth(1).locator('.te-home-quota-cell').all()) await expect(quota).not.toContainText('MCP');
    await expect(page.locator('.te-quota-home-row').nth(1).locator('.te-home-usage-value')).toContainText('MCP');

    // All monthly: the title says it, so the small text does not.
    claude.accounts[0].windows = [monthOf(week, 72, '2026-11-16T08:00:00Z')];
    data.projection.rows = [claude];
    expect(await receive('display', { data })).toBe(true);
    await expect(header).toHaveText(words.month);
    await expect(page.locator('.te-quota-home-row .te-home-quota-cell').nth(1).locator('small')).toHaveText(words.alone);
    // #2733: no row has a 5-hour reading, so nothing titles that column, and the month keeps its place.
    await expect(short).toHaveText('');
    // The second column of the approved grid (#2501) stands at x 246.
    expect(Math.round((await header.boundingBox()).x - (await page.locator('.te-screen > .te-top').boundingBox()).x)).toBe(246);
    await page.screenshot({ path: testInfo.outputPath(`deck-all-month-${locale}.png`) });
  });

  test(`#2644: a monthly-only subscription takes the lever to 30 days and gives it back (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale, reduceMotion: true } });
    const data = quotaHomeDesignFixture();
    const [codex, claude] = data.projection.rows;
    claude.accounts[0].windows = [monthOf(claude.accounts[0].windows[1], 72, '2026-11-16T08:00:00Z')];
    data.projection.rows = [codex, claude];
    const range = page.locator('[data-role=te-range-key][aria-pressed=true]'), tape = page.locator('[data-role=quota-tape]');
    const subscription = page.locator('[data-role=te-subscription]');
    const stands = async value => { await expect(range).toHaveAttribute('data-act', value); await expect(tape).toHaveAttribute('data-range', value); };
    const sent = () => page.evaluate(() => window.sent.filter(message => message.action === 'rangeSelect').map(message => message.key));
    const at = scope => ({ ...shell, range: '7d', scope });
    expect(await receive('shell', at('all'))).toBe(true);
    expect(await receive('display', { data })).toBe(true);
    await stands('7d');
    const [week, month] = [codex, claude].map(row => row.accounts[0].subscriptionRef);

    await subscription.nth(1).press('Enter');
    await stands('30d');
    await expect(page.locator('.te-home-single .te-home-line-one').first()).toHaveText(words.month);
    await expect(tape.locator('[data-role=tape-lane]')).toHaveAttribute('aria-label', words.month);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: testInfo.outputPath(`deck-month-only-${locale}.png`) });
    // The host answers with the user's own range: no new choice, and it was never told of the 30 days.
    expect(await receive('shell', at(month))).toBe(true);
    await stands('30d');
    expect(await sent()).toEqual([]);

    await subscription.nth(0).press('Enter');
    expect(await receive('shell', at(week))).toBe(true);
    await stands('7d');

    // Another page is not a page of monthly quotas.
    await subscription.nth(1).press('Enter');
    await stands('30d');
    await page.locator('[data-role=te-page-key][data-act=page1]').press('Enter');
    await expect(range).toHaveAttribute('data-act', '7d');
    await page.locator('[data-role=te-page-key][data-act=page0]').press('Enter');
    await stands('30d');

    // The user's own choice there stays, and stays afterwards.
    await page.locator('[data-role=te-range-key][data-act=today]').press('Enter');
    await stands('today');
    expect(await sent()).toEqual(['today']);
    expect(await receive('shell', { ...at(month), range: 'today' })).toBe(true);
    await subscription.nth(0).press('Enter');
    await stands('today');
  });
}

for (const locale of ['en', 'zh-CN']) for (const count of [1, 2]) {
  const spare = locale === 'zh-CN' ? `可重置 ${count} 次` : count === 1 ? '1 spare reset' : '2 spare resets';
  const brief = locale === 'zh-CN' ? `可重置 ${count}` : `res. ${count}`;
  test(`#3543 Deck Quota All keeps Pro 200 and ${spare} visible (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
    const data = quotaHomeDesignFixture();
    const account = data.projection.rows[0].accounts[0];
    account.plan.name = { en: 'Pro 200', zh: 'Pro 200' };
    data.details.subscriptions.push({ subscriptionRef: account.subscriptionRef, credits: null, resetCounts: [], today: [],
      resetCards: { state: 'complete', count, truncated: false, sources: [],
        items: Array.from({ length: count }, (_, i) => ({ id: String(i + 1).padStart(64, '0'), expiresAt: '2026-11-04T15:00:00Z' })) } });
    expect(await receive('display', { data })).toBe(true);
    const line = page.locator('.te-quota-home-row').first().locator('strong small');
    await expect(line).toHaveAttribute('title', 'Pro 200 · ' + spare);
    await page.evaluate(() => document.fonts.ready);
    expect(await line.evaluate(node => node.clientWidth)).toBeGreaterThan(0);
    expect(await cutLines(line)).toEqual([]);
    await expect(line).toHaveText('Pro 200 · ' + (locale === 'en' ? brief : spare));
    account.plan.name = { en: 'Pro', zh: 'Pro' };
    expect(await receive('display', { data })).toBe(true);
    await expect(line).toHaveText('Pro · ' + spare);
    expect(await cutLines(line)).toEqual([]);
    account.plan.name = { en: 'Extended subscription plan', zh: 'Extended subscription plan' };
    expect(await receive('display', { data })).toBe(true);
    await expect(line).toHaveText(spare);
    await expect(line).toHaveAttribute('title', 'Extended subscription plan · ' + spare);
    expect(await cutLines(line)).toEqual([]);
  });
}

test('Deck Quota bounds a name and plan even when the 5-hour cell is empty', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', reduceMotion: true } });
  const data = quotaHomeDesignFixture();
  const [empty, full] = data.projection.rows;
  for (const row of [empty, full]) {
    row.name = { en: 'Antigravity Extended', zh: 'Antigravity Extended' };
    row.accounts[0].plan = { ...row.accounts[0].plan, name: { en: 'Pro 100 · reserve 1 time', zh: 'Pro 100 · 储备 1次' } };
  }
  empty.accounts[0].windows = empty.accounts[0].windows.filter(window => window.role === 'weekly');
  expect(await receive('display', { data })).toBe(true);
  const fits = row => row.locator('.te-reading-name, strong small').evaluateAll(nodes => nodes.map(node => node.scrollWidth <= node.clientWidth));
  const rows = page.locator('.te-quota-home-row');
  expect(await fits(rows.nth(0))).toEqual([false, false]);
  expect(await fits(rows.nth(1))).toEqual([false, false]);
  await expect(rows.nth(0).locator('.te-reading-name')).toHaveAttribute('title', 'Antigravity Extended');
});

test('Signed Deck redesign: the Chinese page-two title leaves 8 pt before the first column header', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale: 'zh-CN', reduceMotion: true } });
  const data = quotaHomeDesignFixture();
  const seed = data.projection.rows[0];
  for (const [index, id] of ['kimi', 'antigravity'].entries()) {
    const subscriptionRef = '000000000000001' + index;
    const row = structuredClone(seed);
    Object.assign(row, { id, vendorKey: id, name: { en: id, zh: id } });
    Object.assign(row.accounts[0], { subscriptionRef, accountLocator: null });
    data.projection.rows.push(row);
    data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef });
  }
  expect(await receive('display', { data })).toBe(true);
  await page.locator('[data-role=te-next]').click();
  const title = page.locator('.te-screen > .te-top > .te-screen-title b');
  await expect(title).toContainText('全部 6 个订阅');
  const [titleBox, headerBox] = await Promise.all([
    title.evaluate(node => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect().right; }),
    page.locator('.te-quota-home-labels small').first().boundingBox(),
  ]);
  expect(headerBox.x - titleBox).toBeGreaterThanOrEqual(8);
});

test('Signed Deck redesign: row ticks mirror the numbered key and arrow focus stays on the overview until Enter', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', reduceMotion: true } });
  expect(await receive('display', { data: readings() })).toBe(true);
  const ticks = page.locator('[data-role=quota-home-tick]');
  await expect(ticks).toHaveCount(4);
  const top = await page.locator('[data-role=te-screen]').boundingBox();
  const first = await ticks.first().boundingBox();
  expect([first.x - top.x, first.y - top.y, first.width, first.height]).toEqual([4, 67, 5, 1.5]);
  const target = page.getByRole('button', { name: '2 · Claude Code' });
  const rowBox = await page.locator('[data-lcd-key="1"]').boundingBox();
  await page.mouse.move(rowBox.x + 40, rowBox.y + 24);
  await expect(target).toHaveCSS('filter', 'brightness(1.06)');
  await expect(ticks.nth(1)).toHaveCSS('background-color', 'rgb(240, 240, 236)');
  const box = await target.boundingBox();
  await page.mouse.move(box.x + 20, box.y + 20);
  await expect(ticks.nth(1)).toHaveCSS('background-color', 'rgb(240, 240, 236)');
  await page.mouse.move(0, 0);
  await expect(ticks.nth(1)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('[data-lcd-key="1"]')).toBeFocused();
  await expect(ticks.nth(1)).toHaveCSS('background-color', 'rgb(240, 240, 236)');
  await expect(page.getByRole('table')).toHaveAccessibleName('Quota · All');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('table')).toHaveAccessibleName('Quota · Claude Code');
});

for (const locale of ['en', 'zh-CN']) {
  test(`#3295 keyboard reaches the quota timeline and returns to the rows in ${locale}`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
    expect(await receive('display', { data: readings() })).toBe(true);
    const screen = page.locator('.te-screen');
    const tape = screen.locator('[data-role=quota-tape]');
    const plate = screen.locator('.te-tape-preview .te-tape-plate');
    const conclusion = screen.locator('.te-quota-conclusion');
    await expect(screen.locator('[tabindex="0"]')).toHaveCount(0);
    await page.keyboard.press('End');
    await expect(conclusion).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(tape).toBeFocused();
    await expect(tape).toHaveCSS('outline', 'rgb(255, 241, 222) solid 1px');
    await page.keyboard.press('ArrowRight');
    await expect(plate).toHaveText('13:00');
    await expect(tape).toBeFocused();
    await page.keyboard.press('Shift+ArrowRight');
    await expect(plate).toHaveText('16:00');
    await expect(tape).toBeFocused();
    await page.keyboard.press('Shift+ArrowLeft');
    await expect(plate).toHaveText('13:00');
    await page.keyboard.press('Shift+ArrowRight');
    await expect(plate).toHaveText('16:00');
    await page.keyboard.press('ArrowLeft');
    await expect(plate).toHaveText('13:00');
    await page.keyboard.press('ArrowLeft');
    await expect(plate).toHaveCount(0);
    await page.keyboard.press('ArrowUp');
    await expect(conclusion).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(screen.locator('[data-back]')).toBeVisible();
    // The list of this subscription scrolls: its quota readings come first, then Today and 7 days.
    const readingRows = screen.locator('[data-reading-row]');
    await expect(readingRows).not.toHaveCount(0);
    for (const row of await readingRows.all()) {
      await page.keyboard.press('ArrowDown');
      await expect(row).toBeFocused();
    }
    for (const range of ['today', '7d']) {
      await page.keyboard.press('ArrowDown');
      await expect(screen.locator(`[data-role=quota-home-single-usage][data-range="${range}"]`)).toBeFocused();
    }
    await page.keyboard.press('ArrowDown');
    await expect(tape).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(plate).toHaveText('13:00');
    await expect(tape).toBeFocused();
  });
}

for (const [theme, locale, back] of [['day', 'en', 'Back to Quota · All'], ['night', 'zh-CN', '返回 额度 · 全部']]) {
  test(`#3295 Quota row, cancellation, keyboard and return in ${locale}`, async ({ page }, info) => {
    const { receive } = await open(page, theme, { appearance: { ...appearance, theme, locale, reduceMotion: true } });
    expect(await receive('display', { data: readings() })).toBe(true);
    const screen = page.locator('.te-screen'), row = screen.locator('[data-lcd-key="1"]');
    const title = screen.locator('.te-screen-title b'), button = screen.getByRole('button', { name: back });
    const overview = await title.innerText();
    const capture = async name => {
      const finish = theme === 'day' ? 'silver-en-US' : 'black-zh-CN';
      const path = info.outputPath(`quota-${name}-${finish}.png`);
      await page.locator('[data-role=te-deck]').screenshot({ animations: 'disabled', path });
      await info.attach(`${theme}-${name}`, { path, contentType: 'image/png' });
    };
    await expect(row.locator('.te-lead-mark')).toBeVisible();
    expect(await row.locator('.te-lead-mark').evaluate(node => getComputedStyle(node, '::after').content)).toBe('"›"');
    await expect(screen.locator('[tabindex="0"]')).toHaveCount(0);
    await expect(screen).toHaveAttribute('tabindex', '0');
    await page.mouse.move(0, 0);
    await capture('rest');
    await row.hover();
    await expect(row).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.075)');
    await expect(row.locator('.te-lead-name > :last-child')).toHaveCSS('color', 'rgb(255, 255, 255)');
    await capture('hover');
    await page.mouse.down();
    await expect(row).toHaveCSS('background-color', 'rgba(255, 255, 255, 0.17)');
    await expect(title).toHaveText(overview);
    await capture('pressed');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(title).toHaveText(overview);
    await page.mouse.down();
    await page.mouse.move(0, 0);
    await row.hover();
    await page.mouse.up();
    await expect(title).toHaveText(overview);
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowDown');
    await expect(row).toBeFocused();
    await expect(row).toHaveCSS('outline', 'rgb(255, 241, 222) solid 1px');
    await capture('focus');
    await page.keyboard.press('Enter');
    await expect(title).toContainText('Claude Code');
    await expect(button).toHaveText('‹');
    await expect(button).toHaveAttribute('title', back);
    // The sign is drawn as tall and as bright as the title, in a target of 24 by 24 points or more beside it.
    const sign = await button.boundingBox(), words = await title.boundingBox();
    expect(sign.width).toBeGreaterThanOrEqual(24);
    expect(sign.height).toBeGreaterThanOrEqual(24);
    expect(sign.x + sign.width).toBeLessThanOrEqual(words.x + 1);
    const colour = node => getComputedStyle(node).color;
    expect(await button.evaluate(colour)).toBe(await title.evaluate(colour));
    await capture('back');
    await button.click();
    await expect(title).toHaveText(overview);
    await expect(row).toBeFocused();
    await page.mouse.move(0, 0);
    await capture('returned');
    await row.click({ position: { x: 350, y: 30 } });
    await expect(title).toContainText('Claude Code');
    await page.keyboard.press('Escape');
    await expect(row).toBeFocused();
    await row.click();
    await page.keyboard.press('0');
    await expect(button).toHaveCount(0);
    await expect(title).toHaveText(overview);
    const conclusion = screen.locator('.te-quota-conclusion');
    await expect(conclusion.locator('.te-lead-mark')).toBeVisible();
    await expect(conclusion.locator('button')).toHaveCount(0);
    await conclusion.click({ position: { x: 260, y: 8 } });
    await expect(title).toContainText('Codex');
    await page.keyboard.press('Escape');
    await expect(conclusion).toBeFocused();
    const action = row.getByRole('link', { name: /Claude Code/ });
    await expect(action).toHaveAccessibleName(locale === 'en' ? 'Claude Code · Quota' : 'Claude Code · 额度');
    await action.press('Enter');
    await expect(title).toContainText('Claude Code');
    await page.keyboard.press('Escape');
    await expect(row).toBeFocused();
    await expect(conclusion.getByRole('link')).toHaveCount(1);
    await page.keyboard.press('End');
    await expect(conclusion).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(title).toContainText('Codex');
    await button.click();
    await expect(conclusion).toBeFocused();
  });
}

for (const form of ['deck']) {
  test(`D772: ${form} suppresses browser chrome while preserving text input and keyboard focus`, async ({ page }) => {
    const { receive } = await open(page);
    expect(await receive('display', { data: readings() })).toBe(true);
    const instrument = page.locator('[data-role=te-deck]');
    const title = instrument.locator('.te-screen-title');
    const key = instrument.locator('[data-role=te-subscription]').first();
    await expect(title).toHaveCSS('-webkit-user-select', 'none');
    await settleDeck(page);
    const caption = await title.locator('b').boundingBox();
    await page.mouse.move(caption.x + 4, caption.y + 4);
    await page.mouse.down();
    await page.mouse.move(caption.x + caption.width - 4, caption.y + 4, { steps: 4 });
    await page.mouse.up();
    expect(await page.evaluate(() => getSelection().toString())).toBe('');
    await expect(instrument.locator('.te-top')).toHaveCSS('overscroll-behavior', 'none');
    await expect(page.locator('html')).toHaveCSS('overscroll-behavior', 'none');
    await expect(key).toHaveCSS('cursor', 'default');
    await key.focus();
    await expect(key).toBeFocused();
    await expect(key).toHaveCSS('outline-style', 'none');
    expect(await title.evaluate(node => ['contextmenu', 'dragstart'].map(type =>
      node.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }))))).toEqual([false, false]);
    expect(await instrument.evaluate(root => {
      const field = root.appendChild(document.createElement('input'));
      field.value = 'Typed text';
      field.focus();
      field.select();
      return [getComputedStyle(field).getPropertyValue('-webkit-user-select'), field.selectionEnd];
    })).toEqual(['text', 10]);
  });
}

for (const theme of ['day', 'night']) {
  test(`D772: ${theme} uses the D24 shell layers and a single moving range indicator`, async ({ page }) => {
    const { receive } = await open(page, theme);
    expect(await receive('display', { data: readings() })).toBe(true);
    const face = page.locator('.te-face');
    await expect(face).toHaveCSS('background-image', /radial-gradient\(150% 110% at 22% -8%/);
    const range = page.locator('.te-range');
    const thumb = range.locator('.te-range-thumb');
    await expect(thumb).toHaveCount(1);
    await expect(thumb).toHaveCSS('height', '20px');
    await expect(thumb).toHaveCSS('transition-duration', '0.15s');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(thumb).toHaveCSS('transition-duration', '0s');
    await expect(thumb).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 80, 0)');
    const seven = range.getByRole('button', { name: '7 days' });
    await expect(seven).toHaveCSS('color', theme === 'day' ? 'rgb(242, 242, 238)' : 'rgb(185, 187, 190)');
    await expect(seven).toHaveCSS('border-radius', '0px');
    const thirty = range.getByRole('button', { name: '30 days' });
    const box = await thirty.boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect(thirty).toHaveAttribute('aria-pressed', 'true');
    await expect(thirty).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(thumb).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 160, 0)');
    await page.mouse.up();
    const changes = () => page.evaluate(() => window.sent.filter(m => m.action === 'rangeSelect').map(m => m.key));
    expect(await changes()).toEqual(['30d']);
    await range.getByRole('button', { name: 'Today', exact: true }).press('Enter');
    await expect(thumb).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
    expect(await changes()).toEqual(['30d', 'today']);
  });
}

for (const theme of ['day', 'night']) {
  test(`D766: Deck frame, disabled pager and dial hit region match D24 (${theme})`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const { receive } = await open(page, theme, { appearance: { ...appearance, theme, teMotionOff: true } });
    expect(await receive('display', { data: readings() })).toBe(true);
    const deck = page.locator('[data-role=te-deck]');
    await deck.evaluate(root => root.getAnimations().forEach(animation => animation.finish()));
    await expect(deck).toHaveAttribute('data-reduce-motion', 'false');
    const dial = page.getByRole('button', { name: 'Effort preview' });
    expect(await dial.boundingBox()).toEqual({ x: 460, y: 432, width: 80, height: 80 });
    await expect(deck.locator('.te-dial-well')).toHaveCSS('width', '72px');
    await page.mouse.move(461, 472);
    expect(await dial.evaluate(button => document.elementFromPoint(461, 472) === button)).toBe(true);
    await expect(page.locator('[data-role=te-next]')).toHaveCSS('opacity', '0.3');
    await expect(page.locator('[data-role=te-screen]')).toHaveCSS('box-shadow',
      theme === 'day' ? 'rgba(0, 0, 0, 0.95) 0px 1px 1.5px 0px inset, rgba(0, 0, 0, 0.5) 0px 0px 0px 0.5px' :
        'rgba(255, 255, 255, 0.1) 0px 0px 0px 0.5px');
    expect(await deck.locator('.te-dial-index').evaluate(node => {
      const style = getComputedStyle(node);
      return [style.transitionDuration, style.transitionTimingFunction];
    })).toEqual(['0.116s', 'cubic-bezier(0.2, 0.84, 0.3, 1)']);
  });
}

test('D772: the 30-day strip ports D24 weekly fills and recovery markers', async ({ page }) => {
  const { receive } = await open(page, 'day', { shell: { ...shell, range: '30d' } });
  const data = readings();
  const [codex, claude, cursor] = data.projection.rows.map(row => row.accounts[0]);
  const at = days => new Date(now.valueOf() + days * 86_400_000).toISOString();
  Object.assign(codex.windows[1], { remainingPercent: 0, resetMode: 'fixed', resetsAt: at(2) });
  Object.assign(claude.windows[1], { resetMode: 'fixed', resetsAt: at(5) });
  Object.assign(cursor.windows[1], { resetMode: 'rolling', resetsAt: at(3) });
  claude.subscriptionRef = '0000000000000b15';
  data.subscriptions.push({ subscriptionRef: claude.subscriptionRef, accounts: [{ tool: 'claude', account: claude }] });
  data.details.forecasts = [{ source: 'claude', subscriptionRef: claude.subscriptionRef, windowId: 'week',
    runsOutAt: at(2), pace: 'tight', basis: 'recent-rate', observedAt: now.toISOString() }];
  expect(await receive('display', { data })).toBe(true);
  const tape = page.locator('[data-role=quota-tape]');
  await expect(tape.locator('[data-role=tape-day]')).toHaveText(['30d', '11/09', '11/16', '11/23', '11/30']);
  const codexLane = tape.locator('[data-role=tape-lane]').filter({ hasText: 'Codex' });
  const claudeLane = tape.locator('[data-role=tape-lane]').filter({ hasText: 'Claude Code' });
  const cursorLane = tape.locator('[data-role=tape-lane]').filter({ hasText: 'Cursor' });
  await expect(codexLane.locator('.te-tape-unavailable')).not.toHaveAttribute('stroke-dasharray', /./);
  await expect(codexLane.locator('.te-tape-available')).toHaveAttribute('x', '22.5');
  await expect(codexLane.locator('.te-tape-reset')).toHaveCount(4);
  await expect(claudeLane.locator('.te-tape-available')).toHaveCount(2);
  await expect(claudeLane.locator('.te-tape-unavailable')).toHaveAttribute('x', '23');
  await expect(claudeLane.locator('.te-tape-unavailable')).toHaveAttribute('stroke-dasharray', '1 2');
  await expect(cursorLane.locator('.te-tape-reset')).toHaveCount(1);
  const reset = at(1);
  data.details.resetEvents = [{ version: 1, id: 'published-reset', rowId: 'codex', provider: 'openai', status: 'announced',
    kind: 'direct_reset', planIds: [codex.plan.id], publishedAt: now.toISOString(), expiresAt: at(2),
    schedule: { from: reset, through: reset, precision: 'deadline' },
    source: { kind: 'publication', publicationId: data.details.publication.publicationId } }];
  expect(await receive('display', { data })).toBe(true);
  await expect(codexLane.locator('.te-tape-announced path')).toHaveCount(1);
  await expect(codexLane.locator('.te-tape-available')).toHaveAttribute('x', '11.3');
  await expect(codexLane.locator('.te-tape-reset')).toHaveCount(3);
  await expect(codexLane.locator('.te-tape-reset').first()).toHaveAttribute('data-tip', /Reset \(projected\)/);
  await page.getByRole('button', { name: /1 · Codex/ }).press('Enter');
  await expect(tape.locator('[data-role=tape-lane]')).toHaveText(['Week']);
});

test('D772: the 30-day vendor lane keeps every plan-wide outage', async ({ page }) => {
  const { receive } = await open(page, 'day', { shell: { ...shell, range: '30d' } });
  const data = readings();
  const [codex] = data.projection.rows;
  const account = codex.accounts[0];
  const at = hours => new Date(now.valueOf() + hours * 3_600_000).toISOString();
  Object.assign(account.windows[0], { remainingPercent: 0, resetsAt: at(2) });
  Object.assign(account.windows[1], { resetsAt: at(120) });
  Object.assign(account.windows[2], { resetsAt: at(240) }); // The exhausted model-only pool does not stop the plan.
  const forecast = { source: 'codex', subscriptionRef: account.subscriptionRef, windowId: 'week',
    runsOutAt: at(24), pace: 'tight', basis: 'recent-rate', observedAt: now.toISOString() };
  data.details.forecasts = [forecast];
  expect(await receive('display', { data })).toBe(true);

  const lane = page.locator('[data-role=tape-lane]').filter({ hasText: 'Codex' });
  const gaps = lane.locator('.te-tape-unavailable');
  const bands = lane.locator('.te-tape-available');
  await expect(gaps).toHaveCount(2);
  expect(Number(await gaps.first().getAttribute('width'))).toBeGreaterThan(0);
  await expect(gaps.last()).toHaveAttribute('x', '11.8');
  await expect(bands).toHaveCount(2);
  await expect(bands.first()).toHaveAttribute('x', '0.9');
  await expect(bands.last()).toHaveAttribute('x', '56.3');
  await expect(lane.locator('.te-tape-reset')).toHaveAttribute('x1', '0.9');

  forecast.runsOutAt = at(1);
  expect(await receive('display', { data })).toBe(true);
  await expect(gaps).toHaveCount(2);
  await expect(gaps.first()).not.toHaveAttribute('stroke-dasharray', /./);
  await expect(gaps.last()).toHaveAttribute('stroke-dasharray', '1 2');
  await expect(bands).toHaveAttribute('x', '56.3');
});

function grokFixture(history=false){
 const ref='000000000000000f';
 const wallet=sub('grok',{name:'Grok Build',ref,api:true,windows:[],credits:{balance:12.34,currency:'USD'}});
 const what=scene(['codex','claude','cursor','gemini'].map(id=>sub(id)).concat(wallet,sub('kimi',{name:'Spare'})));
 const {data}=what,account=data.projection.rows[4].accounts[0];
 account.plan={id:'grok',name:{en:'X Subscription',zh:'X 订阅'}};
 account.windows=[{source:'saved_login',id:'other:unknown:other:other',role:'other',durationSeconds:null,label:{en:'Other limit',zh:'其他限额'},limitKey:'other',poolKey:'other',resetMode:'unknown',remainingPercent:null,resetsAt:null,observedAt:account.observedAt,current:true,validUntil:account.freshUntil}];
 // macrev2-925-1: a verified Grok subscription whose local history has a recorded day, so the Overview draws its chart.
 if(history){
  account.accountLocator=ref;
  const sums={inputTokens:null,outputTokens:200,cacheReadTokens:null,cacheWriteTokens:null,cacheHitRatio:null,generationTps:null,observedRequests:1,eligibleRequests:1};
  data.history=historyOfSessions([{sessionRef:'0000000000000001',subscriptionRef:ref,source:'grok',model:'model-a',effort:'medium',lastObservedAt:account.observedAt,totalTokens:200}]);
  const measured={state:'measured',unit:'output',tokens:200};
  data.history.subscriptions=[{subscriptionRef:ref,sources:[{source:'grok',bindingBasis:'source-wide-current-binding',recent7d:sums,recent30d:sums}],usage:{today:measured,recent7d:measured,recent30d:measured}}];
  data.history.daily=[{at:what.now.slice(0,10),source:'grok',origin:'live',observedOutputTokens:200}];
 }
 return what;
}
async function openGrok(page,locale,history=false){
 await page.setViewportSize({width:580,height:528});
 await openDeck(page,grokFixture(history),locale,{expect});
 const rows=page.locator('.te-quota-home-row');
 await expect(rows).toHaveCount(4);
 await page.locator('[data-role=te-next]').click();
 await expect(rows).toHaveCount(2);
 return rows.filter({hasText:'Grok Build'});
}

for(const locale of ['zh-CN','en'])test(`G3-109 six subscriptions: no raw key, no overflow (${locale})`,async({page})=>{
 await openGrok(page,locale);
 const rows=page.locator('.te-quota-home-row');
 for(const count of [2,4]){
  await expect(rows).toHaveCount(count);
  const texts=await rows.locator('.te-reading-clip, .te-reading-name, .te-home-usage-value small').evaluateAll(list=>list.map(e=>{
   const col=e.closest('[role=cell], strong').getBoundingClientRect(),r=e.getBoundingClientRect();
   return {text:e.textContent,fits:e.scrollWidth<=e.clientWidth+1,inside:r.left>=col.left-1&&r.right<=col.right+1};
  }));
  expect(texts.length).toBeGreaterThan(0);
  for(const x of texts){expect(x.text).not.toMatch(/\b(?:extra|eng)\.[a-z.]+/);expect(x,JSON.stringify(x)).toMatchObject({fits:true,inside:true});}
  if(count===2)await page.locator('[data-role=te-next]').click();
 }
});

async function openedGrok(page,locale,history){
 const grok=await openGrok(page,locale,history);
 await expect(grok.locator('.te-payg-copy small')).toHaveText(locale==='en'?'No reset cycle':'不设重置');
 await grok.click();
 const view=page.locator('[data-role=quota-home-window-scroll]');
 const wallet=view.locator('[data-role=quota-home-balance]');
 await expect(wallet.locator('.te-payg-value b')).toHaveText('$12.34');
 await expect(wallet.locator('.te-payg-value small')).toHaveText(locale==='en'?'Pay as you go':'按量付费');
 await expect(view.locator('[data-role=quota-value]')).toHaveCount(0);
 return view;
}

for(const locale of ['en','zh-CN'])
 test(`G3-109 Quota for a balance-only subscription shows its balance (${locale})`,async({page})=>{
  const overview=await openedGrok(page,locale,false);
  await expect(overview.locator('[data-role=quota-home-single-usage]')).toHaveCount(2);
  await expect(overview.locator('.te-home-usage-value').first()).toContainText(locale==='en'?'No record':'没有记录');
 });

// macrev2-925-1: recorded token history stays visible alongside the wallet and its note.
for(const locale of ['en','zh-CN'])
 test(`G3-109 Quota for a balance-only subscription with token history shows its balance and the history (${locale})`,async({page})=>{
  const overview=await openedGrok(page,locale,true);
  const total=overview.locator('[data-role=quota-home-single-usage][data-range="7d"] .te-home-usage-value b');
  await expect(total).toHaveAttribute('title',/200/);
  await expect(total).toContainText('200');
 });

for(const [locale,label] of [['en','Wallet balance'],['zh-CN','钱包余额']])
 test(`G3-109 the Quota list shows a money balance in its currency (${locale})`,async({page})=>{
  const row=await openGrok(page,locale);
  const wallet=row.locator('.te-payg-value').first();
  await expect(wallet.locator('small')).toHaveText(label);
  await expect(wallet.locator('b')).toHaveText('$12.34');
  const shown=await wallet.locator('.te-reading-clip').evaluate(e=>({text:e.textContent,fits:e.scrollWidth<=e.clientWidth+1}));
  expect(shown).toEqual({text:'$12.34',fits:true});
 });

test('D712/F05: a PAYG DeepSeek row shows its verified wallet, not an unattributable spend', async ({ page }) => {
  const data = readings();
  const row = data.projection.rows[0];
  row.id = 'deepseek'; row.name = { en: 'DeepSeek', zh: 'DeepSeek' }; row.vendorKey = 'deepseek';
  row.state = 'fresh'; row.expiresAt = null;
  Object.assign(row.accounts[0], { kind: 'api', route: 'api_key_api', credits: { balance: 10, unit: 'money', currency: 'USD' }, windows: [] });
  data.projection.rows = [row];
  data.subscriptions = data.subscriptions.filter(subscription => subscription.subscriptionRef === row.accounts[0].subscriptionRef);
  // Production shape: the engine emits no DeepSeek cost bucket or binding (cockpit_history.go), so none is injected here.
  const { receive } = await open(page, 'day', { appearance: { ...appearance, locale: 'zh-CN' } });
  expect(await receive('display', { data })).toBe(true);
  const deepseek = page.locator('.te-reading').filter({ hasText: 'DeepSeek' });
  await expect(deepseek.locator('.te-payg-value b')).toHaveText(['$10.00', '按量付费']);
  await expect(deepseek).toContainText('钱包余额');
  await expect(deepseek).not.toContainText('今天');
  await expect(deepseek).not.toContainText('7天');
  await expect(deepseek).toContainText('不设重置');
});

test('an unavailable model key or More key is blank: no print, no window, no lamp', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale: 'zh-CN' } });
  expect(await receive('display', { data: readings() })).toBe(true);
  const keys = page.locator('[data-role=te-model-key]'), more = keys.nth(3);
  const lamps = () => keys.evaluateAll(buttons => buttons.map(button => [button.disabled, getComputedStyle(button, '::after').content === 'none']));
  await expect(more).toBeDisabled();
  await expect(more).toHaveText('');
  await expect(more.locator('.te-model-window')).toHaveCount(0);
  await expect(more).toHaveCSS('opacity', '1');
  const drawn = await lamps();
  expect(drawn.some(([disabled]) => !disabled)).toBe(true);
  for (const [disabled, dark] of drawn) expect(dark).toBe(disabled);
});

for (const [locale, name, reason, moreReason, more, shown] of [
  ['zh-CN', '模型 3', '这个位置还没有模型', '没有更多模型', '更多模型', ' · 中 · 推荐档'],
  ['en', 'Models 3', 'No model in this slot yet', 'No more models', 'More models', ' · Medium · Recommended'],
]) {
  test(`a blank model key or More key keeps a name and a disabled reason in the accessibility tree (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale } });
    const data = readings();
    data.details.publication.models[0].name = 'GPT-6 Astra';
    expect(await receive('display', { data })).toBe(true);
    const keys = page.locator('[data-role=te-model-key]');
    const blank = keys.nth(2), enabled = keys.nth(0);
    await expect(blank).toBeDisabled();
    await expect(blank).toHaveText('');
    await expect(blank).toHaveAccessibleName(name);
    await expect(blank).toHaveAccessibleDescription(reason);
    await expect(keys.nth(3)).toBeDisabled();
    await expect(keys.nth(3)).toHaveText('');
    await expect(keys.nth(3)).toHaveAccessibleName(more);
    await expect(keys.nth(3)).toHaveAccessibleDescription(moreReason);
    await expect(enabled).toBeEnabled();
    await expect(enabled.locator('b')).toHaveText('★M');
    await expect(enabled).toHaveAccessibleName('GPT-6 Astra' + shown);
  });
}

for (const theme of ['day', 'night']) {
  test(`D700: GRIDALL and GRID22 at 1x (${theme})`, async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const { receive } = await open(page, theme);
    expect(await receive('display', { data: readings() })).toBe(true);
    const deck = page.locator('[data-role=te-deck]');
    await expect(deck).toHaveAttribute('data-finish', theme === 'day' ? 'silver' : 'black');
    const title = deck.locator('.te-screen-title > b');
    await expect(title).toHaveCSS('font-size', '11px');
    await expect(title).toHaveCSS('font-weight', '700');
    const geometry = await deck.evaluate(root => {
      const { left, top, width, height } = root.getBoundingClientRect();
      const edges = node => {
        const rect = node.getBoundingClientRect();
        return [rect.left - left, rect.top - top, rect.right - left, rect.bottom - top];
      };
      const boxes = [...root.querySelectorAll('[data-grid]:not([data-role=te-range-key])')].map(edges);
      const rangeKeys = [...root.querySelectorAll('[data-role=te-range-key]')].map(edges);
      const mark = root.querySelector('[data-role=wordmark]');
      const baseline = mark.ownerSVGElement.getBoundingClientRect().top + Number(mark.getAttribute('y'));
      const logo = root.querySelector('.te-brand').getBoundingClientRect();
      const titleRow = { size: getComputedStyle(mark).fontSize, gap: mark.ownerSVGElement.getBoundingClientRect().left - logo.right,
        above: logo.bottom - baseline };
      return { width, height, boxes, rangeKeys, titleRow, wordmarkBottom: baseline - top };
    });
    expect([geometry.width, geometry.height]).toEqual([580, 528]);
    expect(geometry.boxes).toHaveLength(21);
    for (const edges of geometry.boxes) for (const edge of edges) expect(edge % 4).toBe(0);
    // D24 divides the grid-aligned 244 pt track into three equal hit areas.
    expect(geometry.rangeKeys).toHaveLength(3);
    for (const [index, [left, top, right, bottom]] of geometry.rangeKeys.entries()) {
      expect([top, bottom]).toEqual([20, 44]);
      expect(left).toBeCloseTo(188 + index * 244 / 3, 1);
      expect(right).toBeCloseTo(188 + (index + 1) * 244 / 3, 1);
    }
    expect(geometry.wordmarkBottom).toBe(44);
    // TE-D26-156: a 13 pt wordmark, 8 pt after the logo, its baseline 4 pt above the logo box.
    expect(geometry.titleRow.size).toBe('13px');
    expect(geometry.titleRow.gap).toBeCloseTo(8, 1);
    expect(geometry.titleRow.above).toBeCloseTo(4, 1);
    const centers = role => deck.locator(role).evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect();
      return rect.top + rect.height / 2 - node.closest('#cockpit').getBoundingClientRect().top;
    }));
    const rowCenters = [120, 168, 216, 264];
    expect(await centers('[data-role=te-subscription]')).toEqual(rowCenters);
    expect(await centers('.te-top > .te-reading')).toEqual(rowCenters);
    const bbox = async role => page.locator(`[data-role=${role}]`).boundingBox();
    const [all, alert, screen] = await Promise.all(['te-all', 'te-alert', 'te-screen'].map(bbox));
    expect(all.y).toBe(screen.y);
    expect(alert.y + alert.height).toBe(screen.y + screen.height);
    const dial = await bbox('te-dial');
    const labels = await deck.locator('[data-role=te-detent]').evaluateAll(nodes => Object.fromEntries(nodes.map(node => {
      const svg = node.ownerSVGElement.getBoundingClientRect();
      return [node.textContent, [svg.x + node.x.baseVal.getItem(0).value, svg.y + node.y.baseVal.getItem(0).value]];
    })));
    const frame = await deck.boundingBox();
    expect([dial.x - frame.x, dial.y - frame.y, dial.width, dial.height]).toEqual([460, 432, 80, 80]);
    const prototypeLabels = { L: [455.8, 501.1], M: [455.8, 450.1], H: [500, 424.6],
      // XH and MAX start at x 542 (design review A: left edge clear of the lamps); the others are centred.
      XH: [542, 450.1], MAX: [542, 501.1] };
    expect(Object.keys(labels)).toEqual(Object.keys(prototypeLabels));
    for (const [code, [x, y]] of Object.entries(prototypeLabels)) {
      expect(labels[code][0] - frame.x).toBeCloseTo(x, 2);
      expect(labels[code][1] - frame.y).toBeCloseTo(y, 2);
    }
    await expect(deck.locator('[data-role=tape-lane]')).toHaveText(['Codex', 'Claude Code', 'Cursor', 'Gemini CLI']);
    await page.screenshot({ path: testInfo.outputPath(`te-deck-${theme}-1x.png`), scale: 'css' });
  });
}

test('D700: an exhausted model-scoped window leaves the subscription available', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const [codex] = data.projection.rows;
  codex.accounts[0].lastFailure = null;
  data.projection.rows = [codex];
  expect(await receive('display', { data })).toBe(true);
  await expect(page.locator('[data-role=tape-lane]').filter({ hasText: 'Codex' }).locator('.te-tape-available').first()).toBeVisible();
});

test('D700: a full window that allows overage leaves the subscription available', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const copilot = data.projection.rows[3];
  copilot.id = 'copilot';
  copilot.name.en = 'Copilot';
  copilot.accounts[0].lastFailure = null;
  data.projection.rows = [copilot];
  expect(await receive('display', { data })).toBe(true);
  await expect(page.locator('[data-role=tape-lane]').filter({ hasText: 'Copilot' }).locator('.te-tape-metered').first()).toBeVisible();
  // #2501: where the whole sentence is wider than the line, the short form stands and the hover keeps the rest.
  await expect(page.locator('.te-quota-conclusion')).toContainText('back within quota 13:00');
  await expect(page.locator('.te-quota-conclusion')).toHaveAttribute('title', /back within quota 13:00 \(pay-as-you-go now\)$/);
});

test('D712: quota shows the complete overage reset beneath 0% on one line when there is room', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const row = data.projection.rows[0];
  const account = row.accounts[0];
  account.windows = [{ ...account.windows[0], full: true, remainingPercent: 0 }];
  data.projection.rows = [row];
  expect(await receive('display', { data })).toBe(true);
  const cell = page.locator('[data-role=quota-value]');
  await expect(cell.locator('[data-role=reading-number]')).toHaveText('0%');
  const reset = cell.locator('small');
  async function expectCompleteLine(text) {
    await expect(reset).toHaveText(text);
    expect(await reset.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const line = range.getBoundingClientRect();
      return range.getClientRects().length === 1 && line.right <= node.getBoundingClientRect().right + 1;
    })).toBe(true);
  }
  await expectCompleteLine('Overage · resets in 1h');
  expect(await receive('appearance', { ...appearance, theme: 'night', locale: 'zh-CN', reduceMotion: true })).toBe(true);
  await expectCompleteLine('超额按量 · 1 小时后恢复');
});

test('D712: shared keys show dim unlit lamps and the inverted-square reminders mark', async ({ page }) => {
  const { receive } = await open(page);
  expect(await receive('display', { data: readings() })).toBe(true);
  const keys = page.locator('button.te-key:not([aria-pressed=true])');
  expect(await keys.evaluateAll(buttons => buttons.every(button => {
    const lamp = getComputedStyle(button, '::after');
    return lamp.width === '3px' && lamp.height === '3px' && lamp.backgroundColor === 'rgba(0, 0, 0, 0.1)';
  }))).toBe(true);
  const alert = page.locator('[data-role=te-alert]');
  await expect(alert.locator('svg rect')).toHaveAttribute('fill', 'currentColor');
  await expect(alert.locator('svg path')).toHaveAttribute('d', 'M8 4.6v4.6M8 11v.6');
});

test('D692: a consent state shows no quota and clear erases the previous delivery', async ({ page }) => {
  const { receive, send } = await open(page);
  const data = readings();
  const pending = { ...data.projection.rows[0], id: 'test-consent', name: { en: 'Pending Test', zh: '待同意测试' },
    consent: 'unset', state: 'needs_consent', accounts: [], vendorKey: null };
  data.projection.rows = [pending, ...data.projection.rows];
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  const row = page.getByRole('row').filter({ hasText: 'Pending Test' });
  await expect(row).toContainText(/waiting for consent|等你同意/i);
  await expect(row.locator('.te-consent-link small')).toHaveCount(0);
  await expect(row.locator('[data-role=quota-value]')).toHaveCount(0);
  // #3329: this consent row, where the user decides, names the reading place.
  expect(await receive('detected', { tools: [{ id: 'test-consent', name: 'Pending Test', detected: true, quotaLocations: ['runtime'] }] })).toBe(true);
  const place = row.locator('.te-consent-link small');
  await expect(place).toHaveText('The tool’s local runtime interface');
  await expect(place).toBeVisible();
  await expect(page.locator('[data-role=quota-value]').first()).toBeVisible();
  await expect(page.locator('.te-reading .te-bar .lit').first()).toBeVisible();
  await page.locator('[data-role=te-dial]').press('ArrowLeft');
  await expect(page.locator('[data-role=comparison-value]').first()).toBeVisible();
  const raw = send('clear', { generation: '51', viewRevision: '5' });
  expect(await page.evaluate(value => window.modelPlanCockpit.clear(value), raw)).toBe(true);
  await expect(page.getByText('Pending Test')).toHaveCount(0);
  await expect(page.locator('[data-role=quota-value], .te-reading .te-bar .lit, [data-role=comparison-value]')).toHaveCount(0);
});


test('TE-02: a model pool does not take a column from the plan’s own window and does not set plan-wide availability', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const [codex] = data.projection.rows;
  data.projection.rows = [codex];
  const account = codex.accounts[0];
  account.lastFailure = null;
  const [five, week] = account.windows;
  const pools = [five, week].map(window => ({ ...window, id: window.id + '-model', poolKey: 'models', remainingPercent: 10,
    label: { en: 'Model ' + window.label.en, zh: '专项 ' + window.label.zh } }));
  account.windows = [...pools, { ...five, remainingPercent: 80 }, { ...week, remainingPercent: 60 }];
  const row = page.getByRole('row').filter({ hasText: 'Codex' });
  const displayed = row.locator('[data-role=quota-value]');
  expect(await receive('display', { data })).toBe(true);
  await expect(displayed).toHaveCount(2);
  // #2501 design review: the 5-hour and week columns hold the plan's own windows while it has them.
  await expect(displayed.nth(0)).toHaveAttribute('data-reading', /:five$/);
  await expect(displayed.nth(1)).toHaveAttribute('data-reading', /:week$/);
  await expect(page.locator('[data-role=tape-lane]').filter({ hasText: 'Codex' }).locator('.te-tape-available').first()).toBeVisible();
  account.windows = pools;
  expect(await receive('display', { data })).toBe(true);
  await expect(displayed).toHaveCount(0);
});

async function lcdRowCentres(locator) {
  return locator.evaluateAll(elements => elements.map(element => {
    const { top, height } = element.getBoundingClientRect();
    return top + height / 2;
  }));
}

test('Build 15: first-run LCD rows share the number-key centres and open only disclosure', async ({ page }, testInfo) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true } });
  const tools = [['codex', 'Codex'], ['claude', 'Claude Code'], ['cursor', 'Cursor'], ['gemini', 'Gemini CLI']]
    .map(([id, name]) => ({ id, name, detected: true, quotaSources: ['runtime'] }));
  expect(await receive('detected', { tools })).toBe(true);

  const rows = page.getByRole('row');
  await expect(rows).toHaveCount(4);
  const keys = page.locator('[data-role=te-subscription]');
  expect(await lcdRowCentres(keys)).toEqual([120, 168, 216, 264]);
  expect(await lcdRowCentres(rows)).toEqual(await lcdRowCentres(keys));

  await page.screenshot({ path: testInfo.outputPath('first-run-silver-1x.png'), scale: 'css' });
  expect(await receive('appearance', { ...appearance, theme: 'night', reduceMotion: true })).toBe(true);
  expect(await lcdRowCentres(rows)).toEqual(await lcdRowCentres(keys));
  await page.screenshot({ path: testInfo.outputPath('first-run-black-1x.png'), scale: 'css' });

  const hint = rows.filter({ hasText: 'Claude Code' }).getByText(/Sign-in found/);
  const box = await hint.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await expect(page.getByRole('button', { name: '2 · Claude Code' })).toHaveAttribute('data-down', 'true');
  await page.mouse.up();
  await expect(page.getByRole('table')).toHaveAccessibleName('Quota · Claude Code');
  await expect(page.locator('[data-role=consent-title]')).toBeVisible();
  expect(await page.evaluate(() => window.sent.filter(message => message.action === 'deckConsent'))).toEqual([]);
});

test('TE-03: detection alone offers a keyboard handoff to Subscriptions without a read', async ({ page }, testInfo) => {
  const { receive } = await open(page);
  expect(await receive('detected', { tools: [{ id: 'codex', name: 'Codex', detected: true }] })).toBe(true);
  await expect(page.getByRole('row')).toContainText('Source not identified');
  await expect(page.getByRole('row')).not.toContainText(/Sign-in found|waiting for consent/i);
  await expect(page.locator('[data-role=quota-value]')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('te-detection-1x.png'), scale: 'css' });
  await page.getByRole('row').getByRole('button', { name: 'Codex', exact: true }).press('Enter');
  const review = page.getByRole('button', { name: 'Subscriptions', exact: true });
  await expect(review).toBeVisible();
  const before = await page.evaluate(() => window.sent.length);
  await review.focus();
  await page.keyboard.press('Enter');
  expect(await page.evaluate(start => window.sent.slice(start).map(({ action, key }) => ({ action, key })), before))
    .toEqual([{ action: 'openSettingsRow', key: 'codex' }]);
  await expect(page.locator('[data-role=quota-value]')).toHaveCount(0);
});

test('#4486: the first-run row distinguishes detection alone from pending consent', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const pending = { ...data.projection.rows[0], consent: 'unset', state: 'needs_consent', accounts: [] };
  const tool = { id: pending.id, name: pending.name.en, detected: true };
  expect(await receive('detected', { tools: [tool] })).toBe(true);
  const banner = page.locator('.te-first-row > span');
  await expect(banner).toHaveText('Source not identified');
  expect(await receive('display', { data: { ...data, projection: { ...data.projection, rows: [pending] } } })).toBe(true);
  await expect(banner).toHaveText('Waiting for consent');
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN', reduceMotion: true })).toBe(true);
  await expect(banner).toHaveText('等你同意');
  expect(await receive('detected', { tools: [{ ...tool, quotaLocations: ['runtime'] }] })).toBe(true);
  await expect(banner).toContainText('等你同意');
  await expect(banner.locator('small')).toHaveText('该工具的本机运行时接口');
});

test('CR-4503a: a lone phrase keeps the row text, and the title follows the row after the number key', async ({ page }) => {
  const { receive } = await open(page);
  // The app's Deck manages its subscriptions, which keeps the engine's consent row out of the Deck's list.
  expect(await receive('seen', { ids: [] })).toBe(true);
  const data = readings();
  data.projection.rows = [{ ...data.projection.rows[0], id: 'zai', vendorKey: 'zai', name: { en: 'ZCode', zh: 'ZCode' },
    consent: 'unset', state: 'needs_consent', accounts: [] }];
  data.subscriptions = [];
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('detected', { tools: [{ id: 'zai', name: 'ZCode', detected: true },
    { id: 'gemini', name: 'Gemini CLI', detected: true }] })).toBe(true);
  const rows = page.locator('.te-first-row');
  const style = node => {
    const { color, fontFamily, fontSize, fontWeight, letterSpacing, lineHeight } = getComputedStyle(node);
    return { color, fontFamily, fontSize, fontWeight, letterSpacing, lineHeight };
  };
  for (const [locale, waiting, unknown] of [['en', 'Waiting for consent', 'Source not identified'],
    ['zh-CN', '等你同意', '尚未识别本机额度读取位置']]) {
    for (const teTour of [false, true]) {
      expect(await receive('appearance', { ...appearance, locale, reduceMotion: true, teTour })).toBe(true);
      await expect(page.locator('.te-tour')).toHaveCount(teTour ? 1 : 0);
      await expect(rows.locator('> span')).toHaveText([waiting, unknown]);
      await expect(rows.locator('small')).toHaveCount(0);
      expect(await rows.nth(1).locator('> span > span').evaluate(style))
        .toEqual(await rows.nth(0).locator('> span').evaluate(style));
    }
  }
  expect(await receive('appearance', { ...appearance, reduceMotion: true })).toBe(true);
  await expect(page.locator('.te-tour')).toHaveCount(0);
  const title = page.locator('.te-screen-title');
  const review = page.locator('[data-role=consent-title]');
  await page.locator('[data-role=te-page-key]').nth(1).click();
  await page.keyboard.press('2');
  await expect(review).toContainText('Gemini CLI · We ask before reading');
  await expect(title).toContainText('Usage · Gemini CLI');
  await expect(title).not.toContainText(/waiting for consent/i);
  await page.keyboard.press('Escape');
  await expect(review).toHaveCount(0);
  await page.keyboard.press('1');
  await expect(review).toContainText('ZCode · We ask before reading');
  await expect(title).toContainText('Usage · ZCode waiting for consent');
});

test('TE-04: an app-owned Quota Gauges selection supersedes a local consent selection', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const [codex] = data.projection.rows;
  data.projection.rows = [codex, { ...codex, id: 'test-consent', vendorKey: null, consent: 'unset', state: 'needs_consent',
    accounts: [], name: { en: 'Pending Test', zh: '待同意测试' } }];
  expect(await receive('display', { data })).toBe(true);
  await page.getByRole('button', { name: /Pending Test/ }).press('Enter');
  await expect(page.getByRole('heading', { name: 'We ask before reading' })).toBeVisible();
  expect(await receive('shell', { ...shell, refreshing: true })).toBe(true);
  await expect(page.getByRole('heading', { name: 'We ask before reading' })).toBeVisible();
  expect(await receive('shell', { ...shell, scope: codex.accounts[0].subscriptionRef })).toBe(true);
  await expect(page.getByRole('table')).toHaveAccessibleName(/Quota.*Codex/);
  await expect(page.getByRole('button', { name: '1 · Codex' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: /Pending Test/ }).press('Enter');
  await expect(page.getByRole('heading', { name: 'We ask before reading' })).toBeVisible();
  expect(await receive('shell', { ...shell, scope: codex.accounts[0].subscriptionRef, scopeRevision: 1 })).toBe(true);
  await expect(page.getByRole('button', { name: '1 · Codex' })).toHaveAttribute('aria-pressed', 'true');
});

for (const locale of ['en', 'zh-CN']) {
  test(`TE-05: label used percentages and keep the quota bar and tick on what is left (${locale})`, async ({ page }, testInfo) => {
    const deckAppearance = { ...appearance, locale, theme: 'day' };
    const { receive } = await open(page, 'day', { appearance: deckAppearance, showUsedPercent: true });
    const data = readings();
    const [codex] = data.projection.rows;
    const [session, week, extra] = codex.accounts[0].windows;
    session.remainingPercent = 80;
    codex.accounts[0].windows = [session, week, extra];
    data.projection.rows = [codex];
    expect(await receive('display', { data })).toBe(true);
    const values = page.locator('[data-role=quota-value]');
    const fiveHours = values.first();
    const assertBasis = async (amount, basis) => {
      await expect(fiveHours.locator('b')).toHaveText(amount + '%');
      await expect(fiveHours.locator('.te-bar .lit')).toHaveCount(10);
      // One hour left in a five-hour window puts the tick on the third cell.
      await expect(fiveHours.locator('.te-bar i:nth-child(3).needle')).toHaveCount(1);
      await expect(values).toHaveCount(3);
      const labels = values.locator('.te-used-percent');
      if (amount === 20) {
        await expect(labels).toHaveText(Array(3).fill(locale === 'en' ? 'used' : '已用'));
        await expect(values.filter({ hasText: '100%' }).locator('.te-bar .lit')).toHaveCount(0);
      } else {
        await expect(labels).toHaveCount(0);
        await expect(values.locator('.te-used-up')).toHaveText(locale === 'en' ? 'Used' : '用完');
      }
      if (basis) await page.screenshot({ path: testInfo.outputPath(`quota-${locale}-${basis}.png`), animations: 'disabled' });
    };
    await expect(page.getByRole('row').filter({ hasText: 'Codex' }).locator('[data-role=quota-value]')).toHaveCount(3);
    await assertBasis(20, 'used');
    expect(await receive('appearance', { ...deckAppearance, showUsedPercent: false })).toBe(true);
    await assertBasis(80, 'remaining');
    expect(await receive('appearance', { ...deckAppearance, showUsedPercent: true })).toBe(true);
    await assertBasis(20);
    await page.locator('[data-role=te-subscription]').first().click();
    await expect(page.locator('.te-home-window-row [data-role=quota-value]')).toHaveCount(3);
    await assertBasis(20);
    expect(await receive('appearance', { ...deckAppearance, showUsedPercent: false })).toBe(true);
    await assertBasis(80);
  });
}

test('D696 and D697: knob preview requests detent feedback only with motion enabled', async ({ page }) => {
  const { receive } = await open(page);
  expect(await receive('display', { data: withEffortComparisons(readings()) })).toBe(true);
  const dial = page.locator('[data-role=te-dial]');
  await expect(dial).toBeEnabled();
  const duration = () => page.locator('.te-dial-index').evaluate(node => getComputedStyle(node).transitionDuration);
  await expect.poll(duration).toBe('0.116s');
  const before = await page.evaluate(() => window.sent.length);
  await dial.press('ArrowLeft');
  await expect(page.getByText(/compare only, nothing changes/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Preview L Alpha' })).toBeVisible();
  await dial.press('Escape');
  await expect(page.getByText(/compare only, nothing changes/)).toHaveCount(0);
  expect(await page.evaluate(start => window.sent.slice(start).map(message => message.action), before))
    .toEqual(['deckDetent']);

  expect(await receive('appearance', { ...appearance, theme: 'day', reduceMotion: true })).toBe(true);
  await expect.poll(duration).toBe('0s');
  const reducedStart = await page.evaluate(() => window.sent.length);
  await dial.press('ArrowLeft');
  await expect(page.getByRole('heading', { name: 'Preview L Alpha' })).toBeVisible();
  expect(await page.evaluate(start => window.sent.slice(start).filter(message => message.type === 'action'), reducedStart))
    .toEqual([]);
});

for (const [theme, locale, finish] of [['day', 'en', 'silver'], ['night', 'zh-CN', 'black']]) {
  for (const count of [4, 5, 8]) {
    test(`#3296 ${count} subscriptions on Quota, Usage and Where in ${locale}`, async ({ page }, info) => {
      const { receive } = await open(page, theme, { appearance: { ...appearance, theme, locale, reduceMotion: false } });
      const data = quotaHomeDesignFixture();
      for (const id of ['kimi', 'antigravity', 'copilot', 'zai'].slice(0, count - 4)) {
        const row = structuredClone(data.projection.rows[0]);
        const subscriptionRef = '000000000000001' + data.projection.rows.length;
        Object.assign(row, { id, vendorKey: id, name: { en: id, zh: id } });
        Object.assign(row.accounts[0], { subscriptionRef, accountLocator: null });
        data.projection.rows.push(row);
        data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef });
      }
      expect(await receive('display', { data })).toBe(true);
      const top = page.locator('.te-screen > .te-top');
      const position = top.locator('.te-screen-title [data-role=te-subscription-position]');
      const rail = top.locator('[data-role=te-subscription-rail]');
      const next = page.locator('[data-role=te-next]');
      for (const [index, view] of ['quota', 'usage', 'where'].entries()) {
        await page.keyboard.press('Meta+' + (index + 1));
        await settleDeck(page);
        if (count === 4) {
          await expect(position).toHaveCount(0);
          await expect(rail).toHaveCount(0);
          continue;
        }
        await expect(position).toHaveText(`1–4 / ${count}`);
        await expect(rail.locator('i')).toHaveCount(count);
        await expect(rail.locator('i[data-visible]')).toHaveCount(4);
        await expect(rail).toHaveCSS('width', '3px');
        expect(await rail.evaluate(node => node.getBoundingClientRect().right -
          node.parentElement.getBoundingClientRect().right)).toBeCloseTo(0);
        const header = await top.locator('.te-screen-title').boundingBox();
        await page.evaluate(() => {
          const animate = Element.prototype.animate;
          window.turns = [];
          Element.prototype.animate = function (frames, options) {
            if (this.parentElement?.matches('.te-top')) window.turns.push([this.className, options.duration]);
            return animate.call(this, frames, options);
          };
        });
        await next.click();
        const turns = await page.evaluate(() => window.turns);
        expect(turns.some(([, duration]) => duration === 120)).toBe(true);
        expect(turns.some(([name]) => name.includes('title') || name.includes('rail'))).toBe(false);
        await expect(position).toHaveText(`5–${count} / ${count}`);
        await expect(rail.locator('i[data-visible]')).toHaveCount(count - 4);
        await settleDeck(page);
        const firstColumn = top.locator('.te-column-labels, .te-usage-labels, .te-where-labels').locator('small').first();
        const rangeBox = await position.boundingBox();
        expect(rangeBox.x + rangeBox.width).toBeLessThan((await firstColumn.boundingBox()).x);
        expect(await top.locator('.te-screen-title').boundingBox()).toEqual(header);
        await rail.hover();
        await expect(rail).toHaveCSS('width', '5px');
        if (count === 8) {
          const state = `3296-${view}-${finish}-second`;
          const path = info.outputPath(state + '.png');
          await page.locator('[data-role=te-deck]').screenshot({ animations: 'disabled', path });
          await info.attach(state, { path, contentType: 'image/png' });
        }
        await next.click();
        await expect(position).toHaveText(`1–4 / ${count}`);
        await settleDeck(page);
        await top.hover();
        await page.mouse.wheel(0, 2000);
        await expect(position).toHaveText(`5–${count} / ${count}`);
        await page.mouse.wheel(0, -2000);
        await expect(position).toHaveText(`1–4 / ${count}`);
        await settleDeck(page);
      }
    });
  }
}

test('TE Quota names the full six subscriptions while its rows and tape are paged', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', reduceMotion: true } });
  const data = readings();
  const seed = data.projection.rows[0];
  for (const [index, [id, name]] of [['kimi', 'Kimi'], ['antigravity', 'Antigravity']].entries()) {
    const subscriptionRef = '000000000000001' + index;
    const row = structuredClone(seed);
    Object.assign(row, { id, vendorKey: id, name: { en: name, zh: name } });
    Object.assign(row.accounts[0], { subscriptionRef, accountLocator: null });
    data.projection.rows.push(row);
    data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef });
  }
  data.details.recentSessions.push({ ...data.details.recentSessions[0], sessionRef: '00000000000000a2',
    subscriptionRef: data.subscriptions.at(-1).subscriptionRef, model: 'model-b', effort: 'high', totalTokens: 3000 });
  data.history = historyOfSessions(data.details.recentSessions);
  expect(await receive('display', { data })).toBe(true);

  const header = page.locator('.te-screen-title');
  const heading = header.locator('b');
  const pageIndex = header.locator('[data-role=page-index]');
  const rows = page.getByRole('row');
  const lanes = page.locator('[data-role=tape-lane]');
  const topModel = page.locator('[data-role=te-model-key]').first();
  const conclusion = page.locator('.te-lower h2');
  await expect(heading).toHaveText('Quota · All 6');
  await expect(pageIndex).toHaveText('1/2');
  await expect(rows).toHaveCount(4);
  await expect(rows.filter({ hasText: 'Antigravity' })).toHaveCount(0);
  await expect(lanes).toHaveText(['Codex', 'Claude Code', 'Cursor', 'Gemini CLI']);
  // P2-49: the conclusion is the next event of any subscription; it names the page only when the event is on another one.
  await expect(conclusion).toContainText('Codex');
  await expect(conclusion).not.toContainText('(page');
  await expect(topModel).toHaveAttribute('title', 'Bravo');

  await page.locator('[data-role=te-next]').press('Enter');
  await expect(heading).toHaveText('Quota · All 6');
  await expect(pageIndex).toHaveText('2/2');
  await expect(rows).toHaveCount(2);
  await expect(lanes).toHaveText(['Kimi', 'Antigravity']);
  await expect(conclusion).toContainText('Codex');
  await expect(conclusion).toContainText('(page 1)');
  await expect(topModel).toHaveAttribute('title', 'Bravo');

  const secondRow = rows.filter({ hasText: 'Antigravity' });
  const box = await secondRow.boundingBox();
  const selections = () => page.evaluate(() => window.sent.filter(message => message.action === 'scopeSelect').map(message => message.key));
  await page.mouse.click(box.x + box.width - 8, box.y + box.height / 2);
  await expect(heading).toHaveText('Quota · Antigravity');
  const rowSelection = (await selections()).at(-1);
  await page.locator('[data-role=te-all]').press('Enter');
  await page.getByRole('button', { name: '2 · Antigravity' }).press('Enter');
  await expect(heading).toHaveText('Quota · Antigravity');
  expect((await selections()).slice(-3)).toEqual([rowSelection, 'all', rowSelection]);
  await page.locator('[data-role=te-all]').press('Enter');

  expect(await receive('appearance', { ...appearance, locale: 'zh-CN', theme: 'day', reduceMotion: true })).toBe(true);
  await expect(heading).toHaveText('额度 · 全部 6 个订阅');
  await expect(pageIndex).toHaveText('2/2');
  await page.locator('[data-role=te-next]').press('Enter');
  await expect(heading).toHaveText('额度 · 全部 6 个订阅');
  await expect(pageIndex).toHaveText('1/2');

  expect(await receive('display', { data: readings() })).toBe(true);
  await expect(heading).toHaveText('额度 · 全部');
  await expect(pageIndex).toHaveCount(0);
  await page.locator('[data-role=te-subscription]').first().press('Enter');
  await expect(heading).toHaveText('额度 · Codex');
});

test.describe('signed D24 shared controls', () => {
  test.use({ timezoneId: 'UTC' });

  test('uses midnight Chinese tape days and parks the empty dial upright', async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale: 'zh-CN', reduceMotion: true } });
    const data = readings();
    data.details.recentSessions = [];
    expect(await receive('display', { data })).toBe(true);
    await page.locator('[data-role=te-range-key][data-act="7d"]').press('Enter');
    const days = page.locator('[data-role=tape-day]:not(:first-child)');
    await expect(days).toHaveText(['四', '五', '六', '日', '一', '二', '三']);
    expect(await days.evaluateAll(nodes => nodes.map(node => Number.parseFloat(node.dataset.tapeLeft))))
      .toEqual([7.143, 21.429, 35.714, 50, 64.286, 78.571, 92.857]);
    const dial = page.locator('[data-role=te-dial]');
    await expect(dial).toBeDisabled();
    await expect(page.locator('[data-role=te-detent].current')).toHaveCount(0);
    await expect(page.locator('.te-dial-index')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 0, 0)');
  });
});

test('D703: the quota tape uses vendor lanes, follows paging and can be scrubbed back to now', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  data.projection.rows.push({ ...data.projection.rows[0], id: 'test-consent', vendorKey: null, consent: 'unset',
    state: 'needs_consent', accounts: [], name: { en: 'Pending Test', zh: '待同意测试' } });
  expect(await receive('display', { data })).toBe(true);
  await expect(page.locator('[data-role=tape-lane]')).toHaveCount(4);
  await expect(page.locator('[data-role=tape-day]').first()).toBeVisible();
  const width = await page.locator('.te-tape-available').first().evaluate(node => node.getBoundingClientRect().width);
  expect(width).toBeGreaterThan(0);
  await expect(page.locator('[data-role=te-screen]')).toHaveCSS('font-family', /DM Sans/);
  const tape = page.locator('[data-role=quota-tape]');
  await tape.hover({ position: { x: 150, y: 24 } });
  await expect(page.locator('[data-role=tape-handle]')).toBeVisible();
  await tape.press('Shift+ArrowRight');
  await expect(page.getByRole('button', { name: 'Back to now' })).toBeVisible();
  const widgetTimes = () => page.evaluate(() => window.sent.filter(message => message.action === 'deckTape').map(message => message.key));
  const preview = String(now.getTime() + 3 * 3600_000);
  await expect.poll(widgetTimes).toEqual([preview]);
  await tape.press('Escape');
  await expect(page.getByRole('button', { name: 'Back to now' })).toHaveCount(0);
  await expect.poll(widgetTimes).toEqual([preview, 'now']);
  await tape.press('Shift+ArrowRight');
  await expect.poll(widgetTimes).toEqual([preview, 'now', preview]);
  // Verify the idle timer and let its real finish handler run without waiting on the headless compositor.
  const timerDuration = await page.locator('[data-role=te-screen]').evaluate(screen => {
    const timer = screen.getAnimations().find(animation => animation.effect?.getTiming().duration === 60_000);
    if (!timer) return null;
    const duration = timer.effect.getTiming().duration;
    timer.finish();
    return duration;
  });
  expect(timerDuration).toBe(60_000);
  await expect.poll(widgetTimes).toEqual([preview, 'now', preview, 'now']);
  await expect(page.getByRole('button', { name: 'Back to now' })).toHaveCount(0);
  await tape.press('Shift+ArrowRight');
  await expect.poll(widgetTimes).toEqual([preview, 'now', preview, 'now', preview]);
  expect(await receive('visibility', { visible: true, occluded: false, key: false })).toBe(true);
  await expect.poll(widgetTimes).toEqual([preview, 'now', preview, 'now', preview, 'now']);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  await page.getByRole('button', { name: 'Next', exact: true }).press('Enter');
  await expect(page.locator('[data-role=tape-lane]')).toHaveText('Pending Test');
  await expect(page.locator('[data-role=page-index]')).toHaveText('2/2');
  await page.getByRole('button', { name: 'Next', exact: true }).press('Enter');
  await page.getByRole('button', { name: /^1 · Codex/ }).press('Enter');
  await expect(page.locator('[data-role=tape-lane]')).toHaveCount(3);
});

test('D710 N1: a single subscription reads down its windows with their cadence and pace', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  data.projection.rows[0].accounts[0].windows[0].remainingPercent = 10;
  expect(await receive('display', { data })).toBe(true);
  await page.getByRole('button', { name: '1 · Codex', exact: true }).press('Enter');

  const windows = page.getByRole('table', { name: 'Quota · Codex' }).getByRole('row')
    .filter({ has: page.locator('[data-role=quota-value]') });
  await expect(windows).toHaveCount(3);
  await expect(windows.nth(0)).toContainText(/5 hours.*10%.*In 1h.*Above even pace/s);
  await expect(windows.nth(0)).not.toContainText('Every 5 hours');
  await expect(windows.nth(1)).toContainText(/Week.*Every 7 days.*79%.*Below even pace/s);
  await expect(windows.nth(2)).toContainText(/Extra model.*Used.*Wait for the reset/s);
  const tops = await windows.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().top));
  expect(tops[0]).toBeLessThan(tops[1]);
  expect(tops[1]).toBeLessThan(tops[2]);
});

test('D710 N2 and N3: All emphasizes the limiting window and the run-out conclusion', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const account = data.projection.rows[0].accounts[0];
  account.windows[0].remainingPercent = 30;
  account.windows[2].remainingPercent = 100;
  data.details.forecasts = [{ source: 'codex', subscriptionRef: account.subscriptionRef, windowId: 'week',
    runsOutAt: '2026-11-04T12:35:00Z', pace: 'tight', basis: 'recent-rate', observedAt: '2026-11-04T11:55:00Z' }];
  expect(await receive('display', { data })).toBe(true);
  const values = page.getByRole('row').filter({ hasText: 'Codex' }).locator('[data-role=quota-value]');
  await expect(values.nth(0)).toHaveCSS('color', 'rgb(149, 149, 146)');
  await expect(values.nth(1)).toHaveCSS('color', 'rgb(240, 240, 236)');
  await expect(values).toHaveCount(2);
  const conclusion = page.locator('.te-lower h2');
  await expect(conclusion).toContainText(/At this pace, Codex weekly runs out ~\d\d:\d\d/);
  // D756: the warning states the fact only; it never recommends another subscription.
  await expect(conclusion).not.toContainText(/ first|then |PAYG/);
  const badge = values.nth(1).locator('.te-warning');
  await expect(badge).toHaveText('!');
  await expect(badge).toHaveCSS('background-color', 'rgb(240, 240, 236)');
  await expect(badge).toHaveCSS('color', 'rgb(10, 10, 11)');
});

test('D703: stale values keep their place; unread values explain remediation', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true } });
  const data = readings();
  const [codex, claude] = data.projection.rows;
  codex.accounts[0].observedAt = '2026-11-04T11:35:00Z';
  const account = claude.accounts[0];
  Object.assign(account, { valueState: 'retained', lastFailure: { code: 'file_unreadable', at: '2026-11-04T11:58:00Z' } });
  claude.state = 'failed';
  expect(await receive('display', { data })).toBe(true);
  await expect(page.getByRole('row').filter({ hasText: 'Codex' })).toContainText('25m ago');
  expect(await lcdRowCentres(page.getByRole('row'))).toEqual(await lcdRowCentres(page.locator('[data-role=te-subscription]')));
  await expect(page.locator('[data-role=tape-lane]').filter({ hasText: 'Codex' }).locator('.te-tape-retained')).toBeVisible();
  await page.getByRole('button', { name: /Claude Code/ }).click();
  await expect(page.getByRole('heading', { name: 'No permission to read' })).toBeVisible();
  await expect(page.getByText(/Full Disk Access/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Subscriptions', exact: true })).toBeVisible();
});

test('D703: an unavailable Keychain reading links to its existing consent settings', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const claude = data.projection.rows[1];
  claude.state = 'failed';
  claude.accounts[0].valueState = 'retained';
  claude.accounts[0].lastFailure = { code: 'keychain_denied', at: '2026-11-04T11:58:00Z' };
  expect(await receive('display', { data })).toBe(true);
  await page.getByRole('button', { name: /Claude Code/ }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Keychain access needed' })).toBeVisible();
  await expect(page.getByText(/Review this tool’s Keychain access in Subscriptions/)).toBeVisible();
  const before = await page.evaluate(() => window.sent.length);
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).click();
  expect(await page.evaluate(start => window.sent.slice(start).map(message => message.action), before))
    .toEqual(['openSettingsSubscriptions']);
});

test('D703: comparison uses signed ability, cost and speed, and a dot display', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  for (const [i, effort] of data.details.publication.models[0].efforts.entries()) effort.time = 5 + i * 5;
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await page.locator('[data-role=te-dial]').press('ArrowLeft');
  await expect(page.locator('[data-role=comparison-value]')).toHaveText(['−25%', '×0.5', '×2.0']);
  const speed = page.locator('[data-role=comparison-value]').last().locator('..');
  const segments = await speed.locator('.te-bar i').evaluateAll(items => items.map(item => item.className));
  // Ruling 1216 A2: the scale is the largest ratio over the ladder (here the previewed ×2.0, so 12 cells) and the frame stands at the current tier's own cell (×1 -> 6).
  expect(segments.filter(classes => classes.includes('lit'))).toHaveLength(12);
  expect(segments.findIndex(classes => classes.includes('needle'))).toBe(5);
  await expect(page.locator('[data-role=te-dot] svg')).toBeVisible();
  await expect(page.locator('[data-role=te-dot]')).toHaveAccessibleName(/Preview/);
});

test('D712: the low and medium recommendations clear the labels and lamps', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const publication = data.details.publication.models[0];
  const label = page.locator('[data-role=te-detent].recommended');
  const star = page.locator('[data-role=te-detent].recommended + .te-recommended-star');
  for (const theme of ['day', 'night']) {
    expect(await receive('appearance', { ...appearance, theme })).toBe(true);
    for (const [effort, code] of [['low', 'L'], ['medium', 'M']]) {
      const lamp = page.locator(`.te-dial-lamp[data-level=${code}]`);
      publication.recommended = effort;
      for (const tier of publication.efforts) tier.star = tier.effort === effort;
      expect(await receive('display', { data })).toBe(true);
      await expect(label).toHaveText(code);
      await expect(star).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const textBox = item => item.evaluate(node => {
        const box = node.getBBox();
        const transform = node.getScreenCTM();
        const topLeft = new DOMPoint(box.x, box.y).matrixTransform(transform);
        const bottomRight = new DOMPoint(box.x + box.width, box.y + box.height).matrixTransform(transform);
        return { x: topLeft.x, y: topLeft.y, width: bottomRight.x - topLeft.x, height: bottomRight.y - topLeft.y };
      });
      const [starBox, labelBox, lampBox] = await Promise.all([textBox(star), textBox(label), lamp.boundingBox()]);
      expect(starBox.x).toBeGreaterThan(labelBox.x + labelBox.width);
      expect(starBox.x > lampBox.x + lampBox.width || starBox.x + starBox.width < lampBox.x ||
        starBox.y > lampBox.y + lampBox.height || starBox.y + starBox.height < lampBox.y).toBe(true);
    }
  }
});

test('D712: the comparison denominator names the current tier code and zero has a neutral sign', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale: 'zh-CN' } });
  const data = readings();
  const [low, medium] = data.details.publication.models[0].efforts;
  medium.label = 'Med';
  low.ability = medium.ability;
  low.time = 5;
  medium.time = 10;
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await page.locator('[data-role=te-dial]').press('ArrowLeft');
  await expect(page.locator('[data-role=comparison-value]')).toHaveText(['±0%', '×0.5', '×2.0']);
  await expect(page.getByText(/比 M · 编程任务得分/)).toBeVisible();
});

test('TE-08: first-run All links to individual disclosures and never grants in bulk', async ({ page }) => {
  const { receive } = await open(page);
  expect(await receive('detected', { tools: [
    { id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'] },
    { id: 'claude', name: 'Claude Code', detected: true, quotaSources: ['status'] },
  ] })).toBe(true);
  const grants = () => page.evaluate(() => window.sent.filter(message => message.action === 'deckConsent')
    .map(({ key, sources }) => ({ key, sources })));
  await expect(page.getByRole('button', { name: /Allow/ })).toHaveCount(0);
  await page.getByRole('row').filter({ hasText: 'Codex' }).getByRole('button', { name: 'Codex', exact: true }).press('Enter');
  await expect(page.getByRole('heading', { name: /Codex/ })).toBeVisible();
  await expect(page.getByText('Quota windows', { exact: true })).toBeVisible();
  await expect(page.getByText('The tool’s local runtime interface')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('row').getByRole('button', { name: 'Codex', exact: true })).toBeFocused();
  expect(await grants()).toEqual([]);
  await page.getByRole('row').filter({ hasText: 'Claude Code' }).getByRole('button', { name: 'Claude Code', exact: true }).focus();
  await page.keyboard.down('Enter');
  await expect(page.getByText('The tool’s status-line readings')).toBeVisible();
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await grants()).toEqual([]);
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).press('Enter');
  expect(await page.evaluate(() => window.sent.filter(message => message.action === 'openSettingsRow').at(-1)?.key))
    .toBe('claude');
  expect(await grants()).toEqual([]);
  await page.getByRole('button', { name: /Allow and read/ }).press('Enter');
  expect(await grants()).toEqual([{ key: 'claude', sources: ['status'] }]);
  expect(await receive('detected', { tools: [
    { id: 'cursor', name: 'Cursor', detected: true },
  ] })).toBe(true);
  await page.getByRole('button', { name: /1 · Cursor/ }).press('Enter');
  await expect(page.getByRole('button', { name: /Allow and read/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Subscriptions', exact: true })).toBeVisible();
});

for (const key of ['Enter', 'Space']) {
  test(`TE-09: holding Enter on the disclosure heading cannot grant; ${key} on Allow and read can`, async ({ page }) => {
    const { receive } = await open(page);
    expect(await receive('detected', { tools: [
      { id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'] },
    ] })).toBe(true);
    const grants = () => page.evaluate(() => window.sent.filter(message => message.action === 'deckConsent')
      .map(({ key, sources }) => ({ key, sources })));
    await page.getByRole('button', { name: '1 · Codex', exact: true }).press('Enter');
    const heading = page.getByRole('heading', { name: /Codex/ });
    await expect(heading).toBeFocused();
    await expect(page.getByText('The tool’s local runtime interface')).toBeVisible();

    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    expect(await grants()).toEqual([]);

    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: /Allow and read/ })).toBeFocused();
    await page.keyboard.press(key);
    expect(await grants()).toEqual([{ key: 'codex', sources: ['runtime'] }]);
  });
}

test('D703: only verified recent activity lights a steady lamp in Reduce Motion', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const { receive } = await open(page, 'day');
  const data = readings();
  const account = data.projection.rows[0].accounts[0];
  account.activity = [{ subscriptionRef: account.subscriptionRef, sessionRef: '00000000000000a1',
    bindingVerified: true, phase: 'model', recordAt: '2026-11-04T11:58:00Z', expiresAt: '2026-11-04T12:09:00Z' }];
  expect(await receive('display', { data })).toBe(true);
  const key = page.getByRole('button', { name: /1 · Codex/ });
  await expect(key).toHaveAttribute('data-running', 'true');
  expect(await key.locator('.te-running-lamp').evaluate(node => getComputedStyle(node).animationName)).toBe('te-breathe');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await receive('appearance', { ...appearance, reduceMotion: true })).toBe(true);
  expect(await key.locator('.te-running-lamp').evaluate(node => getComputedStyle(node).animationName)).toBe('none');
});

test('#2608 line 3: the steady activity lamp choice stops the running lamp from breathing, and breathing brings it back', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const { receive } = await open(page, 'day');
  const data = readings();
  const account = data.projection.rows[0].accounts[0];
  account.activity = [{ subscriptionRef: account.subscriptionRef, sessionRef: '00000000000000a1',
    bindingVerified: true, phase: 'model', recordAt: '2026-11-04T11:58:00Z', expiresAt: '2026-11-04T12:09:00Z' }];
  expect(await receive('display', { data })).toBe(true);
  const lamp = page.getByRole('button', { name: /1 · Codex/ }).locator('.te-running-lamp');
  const animation = () => lamp.evaluate(node => getComputedStyle(node).animationName);
  expect(await animation()).toBe('te-breathe');
  expect(await receive('appearance', { ...appearance, teSteadyLamp: true })).toBe(true);
  expect(await animation()).toBe('none');
  expect(await lamp.evaluate(node => getComputedStyle(node).opacity)).toBe('1');
  expect(await receive('appearance', { ...appearance, teSteadyLamp: false })).toBe(true);
  expect(await animation()).toBe('te-breathe');
});

test('TE empty quota offers the real Subscriptions action', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  data.projection.rows = [];
  expect(await receive('display', { data })).toBe(true);
  await expect(page.locator('.te-top')).not.toContainText('No readings');
  await expect(page.getByRole('heading', { name: 'No subscriptions yet' })).toBeVisible();
  const add = page.getByRole('button', { name: 'Subscriptions ⏎', exact: true });
  await expect(add).toBeVisible({ timeout: 1500 });
  await add.click();
  expect(await page.evaluate(() => window.sent.at(-1).action)).toBe('openSettingsSubscriptions');
  await expect(page.locator('[data-role=te-next]')).toBeDisabled();
});

test('TE D712 a retained reading remains available through one hour and never after a failure', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  data.projection.rows = data.projection.rows.slice(0, 1);
  const [row] = data.projection.rows;
  row.accounts[0].observedAt = '2026-11-04T11:50:01Z';
  expect(await receive('display', { data })).toBe(true);
  await expect(page.locator('[data-role=tape-lane]').filter({ hasText: 'Codex' }).locator('.te-tape-available').first()).toBeVisible();
  row.accounts[0].observedAt = '2026-11-04T11:50:00Z';
  expect(await receive('display', { data })).toBe(true);
  await expect(page.locator('.te-reading.stale')).toContainText('10m ago');
  await expect(page.locator('[data-role=quota-value]').first()).toBeVisible();
  const lane = page.locator('[data-role=tape-lane]').filter({ hasText: 'Codex' });
  await expect(lane.locator('.te-tape-retained')).toBeVisible();
  row.state = 'stale';
  Object.assign(row.accounts[0], { observedAt: '2026-11-04T11:00:00Z', valueState: 'retained' });
  expect(await receive('display', { data })).toBe(true);
  await expect(lane.locator('.te-tape-retained')).toBeVisible();
  expect(await receive('tick', { nowUnixMs: String(+now + 1), reason: 'deadline' })).toBe(true);
  await expect(lane.locator('.te-tape-available')).toHaveCount(0);
  row.state = 'failed';
  Object.assign(row.accounts[0], { observedAt: '2026-11-04T11:50:00Z', lastFailure: { code: 'network', at: '2026-11-04T11:59:00Z' } });
  expect(await receive('display', { data })).toBe(true);
  await expect(lane.locator('.te-tape-available')).toHaveCount(0);
});

test('b15-design-followups #1771: a subscription with only a 5-hour window keeps its lane on the 30-day tape', async ({ page }) => {
  const data = readings();
  data.projection.rows[0].accounts[0].windows = data.projection.rows[0].accounts[0].windows.filter(window => window.id === 'five');
  const { receive } = await open(page, 'day', { shell: { ...shell, range: '30d' } });
  expect(await receive('display', { data })).toBe(true);
  await page.keyboard.press('1');
  const lanes = page.locator('[data-role=quota-tape] [data-role=tape-lane]');
  await expect(lanes).toHaveCount(1);
  await expect(lanes.first().locator('.te-tape-track .te-tape-available')).toHaveCount(0);
});

test('#3295 glass keys reach View gap without switching subscriptions', async ({ page }) => {
  const { receive } = await open(page, 'day', { shell: { ...shell, range: 'today' } });
  const data = readings();
  const window = data.projection.rows[0].accounts[0].windows[0];
  Object.assign(window, { remainingPercent: 0, resetsAt: '2026-11-04T15:00:00Z' });
  expect(await receive('display', { data })).toBe(true);
  await page.locator('.te-screen').press('Home');
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('button', { name: 'View gap · Codex · 5 hours · Used' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('[data-lcd-key="0"]')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-role=te-quota-gap]')).toContainText('Codex');
  await expect(page.locator('[data-role=te-all]')).toHaveAttribute('aria-pressed', 'true');
});

test('TE an exhausted window opens its gap without switching the subscription', async ({ page }) => {
  const { receive } = await open(page, 'day', { shell: { ...shell, range: 'today' } });
  const data = readings();
  const [codex, , , gemini] = data.projection.rows;
  Object.assign(gemini.accounts[0].windows[0], { full: false, remainingPercent: 22 });
  codex.accounts[0].windows[0].remainingPercent = 0;
  codex.accounts[0].windows[0].resetsAt = '2026-11-04T15:00:00Z';
  expect(await receive('display', { data })).toBe(true);
  const reading = page.getByRole('button', { name: 'View gap · Codex · 5 hours · Used' });
  await expect(reading).toBeVisible();
  await reading.focus();
  await expect(reading).toBeFocused();
  await page.keyboard.press('Enter');
  const gap = page.locator('[data-role=te-quota-gap]');
  await expect(gap).toContainText('Gap');
  await expect(gap).toContainText('Codex');
  const resetTime = await page.evaluate(() => new Date('2026-11-04T15:00:00Z')
    .toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hour12: false }));
  await expect(gap.locator('h2')).toContainText(`Codex · 5 hours used up · resets at ${resetTime}`);
  await expect(gap.locator('h2 small')).toHaveText('Gap 3h');
  // Q23: the fixture has no forecasts, so nobody can be called either way: "not enough readings", never "none cover".
  await expect(gap).toContainText('Not enough readings to estimate yet');
  const lanes = gap.locator('[data-role=tape-lane]');
  await expect(lanes).toHaveCount(4);
  await expect(lanes.filter({ hasText: 'Codex' }).locator('.te-tape-gap')).toHaveAttribute('data-tape-right', '87.5%');
  await expect(lanes.filter({ hasText: 'Claude Code' }).locator('.te-tape-gap')).toHaveCount(0);
  await expect(page.locator('[data-role=te-all]')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(gap).toHaveCount(0);
});

// #2624: Esc first leaves an inner level; with none left it asks the app to close the Deck.
test('Esc leaves the inner level first, then closes the Deck, and a held Esc stops at the level', async ({ page }) => {
  const { receive } = await open(page);
  expect(await receive('display', { data: readings() })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(deck => Promise.all(deck.getAnimations().map(animation => animation.finished)));
  const closes = () => page.evaluate(() => window.sent.filter(message => message.action === 'close').length);
  const list = page.locator('[data-role=te-reminder-list]');
  await page.keyboard.press('l');
  await expect(list).toBeVisible();
  await page.keyboard.down('Escape');
  await expect(list).toHaveCount(0);
  await page.keyboard.down('Escape'); // The same key, still held: an auto-repeat.
  await page.keyboard.up('Escape');
  await page.waitForTimeout(400); // Longer than the page's own closing motion.
  expect(await closes()).toBe(0);
  await page.keyboard.press('Escape');
  await expect.poll(closes).toBe(1);
});

test('SOL-1715-3: an app-owned scope change closes a different subscription gap', async ({ page }) => {
  const { receive } = await open(page, 'day', { shell: { ...shell, range: 'today' } });
  const data = readings();
  const [codex, claude, , gemini] = data.projection.rows;
  const subscriptionRef = '00000000000000c1';
  const [account] = claude.accounts;
  account.subscriptionRef = subscriptionRef;
  data.subscriptions.push({ subscriptionRef, accounts: [{ tool: claude.id, account }] });
  Object.assign(gemini.accounts[0].windows[0], { full: false, remainingPercent: 22 });
  codex.accounts[0].windows[0].remainingPercent = 0;
  codex.accounts[0].windows[0].resetsAt = '2026-11-04T15:00:00Z';
  expect(await receive('display', { data })).toBe(true);
  await page.getByRole('button', { name: 'View gap · Codex · 5 hours · Used' }).click();
  await expect(page.locator('[data-role=te-quota-gap]')).toContainText('Codex');
  await expect(page.locator('.te-screen-title b')).toHaveText('Quota · All');

  expect(await receive('shell', { ...shell, scope: subscriptionRef, scopeRevision: 1 })).toBe(true);
  await expect(page.getByRole('table')).toHaveAccessibleName(/Quota.*Claude Code/);
  await expect(page.locator('[data-role=te-quota-gap]')).toHaveCount(0);
  await expect(page.locator('.te-gap-reading[aria-pressed="true"]')).toHaveCount(0);
  await expect(page.locator('.te-lower h2')).toHaveText(/^Weekly resets \d\d:\d\d$/);
  await expect(page.locator('.te-lower h2')).not.toContainText('Codex');
  await expect(page.locator('.te-lower [data-role=tape-lane]')).toHaveText(['5 hours', 'Week']);
});

test('TE a needed update is checked for only when the host can do so, and a changed vendor format offers a retry', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const [row] = data.projection.rows;
  row.state = 'failed';
  Object.assign(row.accounts[0], { valueState: 'retained',
    lastFailure: { code: 'update_required', at: '2026-11-04T11:59:00Z' } });
  expect(await receive('display', { data })).toBe(true);
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(page.getByRole('button', { name: /Check for updates/ })).toHaveCount(0, { timeout: 1500 });
  expect(await receive('appearance', { ...appearance, teCanUpdate: true })).toBe(true);
  await page.getByRole('button', { name: /Check for updates/ }).click();
  expect(await page.evaluate(() => window.sent.at(-1).action)).toBe('teCheckUpdates');
  // #2990: the owner's words for a changed format: the retry, nothing else, and no "?".
  row.accounts[0].lastFailure.code = 'schema_changed';
  expect(await receive('display', { data })).toBe(true);
  await expect(page.locator('.te-lower button')).toHaveText(['Retry now']);
  await expect(page.locator('.te-lower .te-badge')).toHaveCount(0);
});

for (const locale of ['en', 'zh-CN']) {
  test(`TE D712 long availability stays on one line with all tape lanes (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale } });
    const data = readings();
    const seed = data.projection.rows[0];
    for (const [id, name] of [['kimi', 'Kimi Extended Workspace'], ['antigravity', 'Antigravity Extended Workspace']]) {
      const row = structuredClone(seed);
      Object.assign(row, { id, name: { en: name, zh: name } });
      Object.assign(row.accounts[0], { subscriptionRef: null, accountLocator: null });
      data.projection.rows.push(row);
    }
    for (const [i, row] of data.projection.rows.entries()) {
      if (i < 4) row.name = { en: row.name.en + ' Workspace Plus', zh: row.name.zh + ' Workspace Plus' };
    }
    expect(await receive('display', { data })).toBe(true);
    const heading = page.locator('.te-lower h2').first();
    await expect(heading.locator('.te-tape-event-name')).toHaveCount(1);
    expect(await heading.evaluate(el => el.scrollWidth <= el.clientWidth && el.offsetHeight < 22)).toBe(true);
    const lastLane = page.locator('[data-role=tape-lane]').last();
    await expect(lastLane).toContainText('Gemini CLI');
    expect(await lastLane.evaluate(el => el.getBoundingClientRect().bottom <= el.closest('.te-lower').getBoundingClientRect().bottom)).toBe(true);
  });
}

for (const locale of ['en', 'zh-CN']) {
  test(`SOL-1715-1 abbreviation keeps the paid API provider and all tape lanes visible (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
    const data = readings();
    const seed = data.projection.rows[0];
    const regular = structuredClone(seed);
    regular.id = 'kimi';
    Object.assign(regular.accounts[0], { subscriptionRef: null, accountLocator: null });
    data.projection.rows.push(regular);
    for (const [i, row] of data.projection.rows.entries()) {
      const name = ['Codex', 'Claude Code', 'Cursor', 'Gemini CLI', 'Kimi'][i] + ' Extended Workspace Plus';
      row.name = { en: name, zh: name };
    }
    const deepseek = structuredClone(seed);
    const ref = '0123456789abcde0';
    Object.assign(deepseek, { id: 'deepseek', vendorKey: 'deepseek', name: { en: 'DeepSeek', zh: 'DeepSeek' } });
    Object.assign(deepseek.accounts[0], { kind: 'api', route: 'api_key_api', subscriptionRef: ref, accountLocator: ref,
      windows: [], credits: { balance: 20, unit: 'money', currency: 'USD' } });
    data.projection.rows.push(deepseek);
    data.subscriptions.push({ subscriptionRef: ref, accounts: [{ tool: deepseek.id, account: deepseek.accounts[0] }] });

    expect(await receive('display', { data })).toBe(true);
    const conclusion = page.locator('.te-quota-conclusion');
    await expect(conclusion.locator('.te-tape-event-name')).toHaveCount(1);
    await expect(conclusion).not.toContainText('DeepSeek');
    expect(await conclusion.evaluate(el => el.scrollWidth <= el.clientWidth && el.offsetHeight < 22)).toBe(true);
    const lanes = page.locator('[data-role=tape-lane]');
    await expect(lanes).toHaveCount(4);
    expect(await lanes.evaluateAll(items => items.every(el => {
      const lane = el.getBoundingClientRect(), panel = el.closest('.te-lower').getBoundingClientRect();
      return lane.height > 0 && lane.top >= panel.top && lane.bottom <= panel.bottom;
    }))).toBe(true);
  });
}

for (const locale of ['en', 'zh-CN']) {
  test(`TE D712 lists verified pay-as-you-go last with its billing label (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale } });
    const data = readings();
    const [codex, claude] = data.projection.rows;
    const deepseek = structuredClone(codex);
    Object.assign(deepseek, { id: 'deepseek', vendorKey: 'deepseek', name: { en: 'DeepSeek', zh: 'DeepSeek' } });
    Object.assign(deepseek.accounts[0], { kind: 'api', route: 'api_key_api', subscriptionRef: null,
      accountLocator: null, windows: [], credits: { balance: 20, unit: 'money', currency: 'USD' } });
    data.projection.rows = [deepseek, codex, claude];
    expect(await receive('display', { data })).toBe(true);
    await expect(page.locator('.te-quota-conclusion')).not.toContainText('DeepSeek');
    await expect(page.locator('[data-role=tape-lane]').filter({ hasText: 'DeepSeek' }).locator('.te-tape-metered')).toBeVisible();
  });
}

// D712 set the ellipsis and the gutter; the approved grid of #2600 widened its column to 120 pt.
test('TE D712 quota labels truncate inside a 100 px column with an 8 px gutter', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true } });
  const data = readings();
  const label = 'Claude Code Extended Workspace Plus';
  data.projection.rows[1].name = { en: label, zh: label };
  expect(await receive('display', { data })).toBe(true);
  const row = page.getByRole('row').filter({ hasText: label });
  const name = row.getByText(label, { exact: true });
  await expect(name).toHaveAttribute('title', label);
  const geometry = await row.evaluate(el => {
    const columns = getComputedStyle(el).gridTemplateColumns.split(' ').map(Number.parseFloat);
    const label = el.querySelector('strong span[title]');
    const reading = el.querySelector('[data-role=quota-value]');
    const mark = label.nextElementSibling;
    return { columns, gap: reading.getBoundingClientRect().left - mark.getBoundingClientRect().right, overflow: getComputedStyle(label).textOverflow,
      markerGap: mark.getBoundingClientRect().left - label.getBoundingClientRect().right,
      clips: label.scrollWidth > label.clientWidth };
  });
  // The approved grid: columns at glass x 150, 246 and 342, right edge 442, and an 8 px label gutter.
  expect(geometry.columns).toEqual([120, 96, 96, 100]);
  expect(geometry).toMatchObject({ overflow: 'ellipsis', clips: true });
  expect(geometry.gap).toBeCloseTo(8, 1);
  expect(geometry.markerGap).toBeCloseTo(3, 1);
});

test('D712: the empty dot matrix shows a muted Model legend with no lit dots', async ({ page }) => {
  const theme = 'day';
  const { receive } = await open(page, theme, { appearance: { ...appearance, theme, locale: 'zh-CN' } });
  const dot = page.locator('[data-role=te-dot]');
  const legend = dot.getByText('模型', { exact: true });
  await expect(legend).toBeVisible();
  await expect(legend).toHaveCSS('fill', 'rgb(149, 149, 146)');
  await expect(dot.locator('circle.on, circle.star, rect.on, rect.cur')).toHaveCount(0);
  expect(await receive('detected', { tools: [{ id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'] }] })).toBe(true);
  await expect(legend).toBeVisible();
  await expect(dot.locator('circle.on, circle.star, rect.on, rect.cur')).toHaveCount(0);
  expect(await receive('appearance', { ...appearance, theme: 'night', locale: 'en' })).toBe(true);
  await expect(dot.getByText('Model', { exact: true })).toBeVisible();
});

test('D712: the plan is ellipsized with its full text available beside a reading', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const plan = 'Pro 100 · Extended subscription with a long plan name';
  data.projection.rows[0].accounts[0].plan.name = { en: plan, zh: plan };
  expect(await receive('display', { data })).toBe(true);
  const row = page.getByRole('row').filter({ has: page.getByText('Codex', { exact: true }) });
  const summary = row.getByText(plan, { exact: true });
  await expect(summary).toHaveAttribute('title', plan);
  await expect(summary).toHaveCSS('text-overflow', 'ellipsis');
  await expect(summary).toHaveCSS('white-space', 'nowrap');
  const [width, scroll] = await summary.evaluate(async node => {
    await document.fonts.ready;
    return [node.clientWidth, node.scrollWidth];
  });
  expect(width).toBeLessThan(scroll);
  await settleDeck(page);
  const gap = await row.evaluate(node => {
    const summary = node.querySelector('strong small').getBoundingClientRect();
    const reading = node.querySelector('.te-value').getBoundingClientRect();
    return reading.left - summary.right;
  });
  expect(gap).toBeGreaterThanOrEqual(8);
  await expect(row.locator('strong')).toHaveCSS('width', '120px');
});

test('D712: the preview dot matrix names the current tier and clears the legend at rest', async ({ page }) => {
  const theme = 'day';
  const { receive } = await open(page, theme, { appearance: { ...appearance, theme, locale: 'zh-CN' } });
  const data = readings();
  data.details.publication.models[0].efforts.push({ effort: 'high', label: 'High', star: false, ability: 50, cost: 3, time: 12 },
    { effort: 'max', label: 'Max', star: false, ability: 60, cost: 5, time: 18 });
  const current = data.details.recentSessions[0];
  current.effort = 'high';
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  const dial = page.locator('[data-role=te-dial]');
  const dot = page.locator('[data-role=te-dot]');
  await expect(dot.getByText('当前 H', { exact: true })).toHaveCount(0);
  await dial.press('ArrowLeft');
  await expect(dot.getByText('当前 H', { exact: true })).toBeVisible();
  current.effort = 'max';
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  const currentLabel = dot.getByText('当前 MAX', { exact: true });
  await expect(currentLabel).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const [previewRight, currentLeft] = await Promise.all([
    dot.getByText('预演', { exact: true }).evaluate(node => { const box = node.getBBox(); return box.x + box.width; }),
    currentLabel.evaluate(node => node.getBBox().x),
  ]);
  expect(previewRight).toBeLessThan(currentLeft);
  await page.keyboard.press('Escape');
  await expect(currentLabel).toHaveCount(0);
});

test('D692 audit: the managed consent status fits and Enter opens Subscriptions without granting', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  data.projection.rows = data.projection.rows.slice(0, 2).map(row =>
    ({ ...row, accounts: [], consent: 'unset', state: 'needs_consent' }));
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('detected', { tools: [{ id: 'codex', name: 'Codex', detected: true }] })).toBe(true);
  await page.getByRole('button', { name: '1 · Codex', exact: true }).press('Enter');
  // #2501: the review below is the whole statement; no line points to a window that is not there.
  await expect(page.locator('[data-role=consent-title]')).toBeVisible();
  await expect(page.locator('.te-top .te-focused-consent')).toHaveCount(0);
  const manage = page.getByRole('button', { name: 'Subscriptions', exact: true });
  await expect.soft(manage).toHaveText('Subscriptions ⏎');
  await expect.soft(manage).toHaveAttribute('data-primary', '');
  await expect.soft(page.locator('.te-lower [data-primary]')).toHaveCount(1);
  const actionCount = await page.evaluate(() => window.sent.length);
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await page.evaluate(start => window.sent.slice(start).filter(message => message.type === 'action')
    .map(({ action, key }) => ({ action, key })), actionCount)).toEqual([{ action: 'openSettingsRow', key: 'codex' }]);
});

test('D692 audit: first-run and review disclose the concrete managed and eligible reader sources', async ({ page }) => {
  const { receive } = await open(page);
  const tools = [
    { id: 'codex', name: 'Codex', detected: true, quotaLocations: ['saved-login'] },
    { id: 'claude', name: 'Claude Code', detected: true, quotaLocations: ['saved-login', 'status'], quotaSources: ['status'] },
    { id: 'antigravity', name: 'Antigravity', detected: true, quotaLocations: ['runtime'] },
    { id: 'cursor', name: 'Cursor', detected: true, quotaLocations: ['saved-login'] },
  ];
  expect(await receive('detected', { tools })).toBe(true);
  const rows = page.locator('.te-first-row');
  await expect(rows.filter({ hasText: 'Codex' })).toContainText('~/.codex/auth.json');
  await expect(rows.filter({ hasText: 'Claude Code' })).toContainText('The tool’s status-line readings');
  await expect(rows.filter({ hasText: 'Claude Code' })).toContainText('macOS Keychain');
  await expect(rows.filter({ hasText: 'Claude Code' })).toContainText('.credentials.json');
  await expect(rows.filter({ hasText: 'Antigravity' })).toContainText('The tool’s local runtime interface');
  const cursorLocation = rows.filter({ hasText: 'Cursor' }).locator('small');
  await expect(cursorLocation).toContainText('/state.vscdb');
  expect(await cursorLocation.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.getByRole('button', { name: '1 · Codex', exact: true }).click();
  await expect(page.locator('.te-consent dd').nth(1)).toHaveText('~/.codex/auth.json');
  await expect(page.getByRole('button', { name: /Allow and read/ })).toHaveCount(0);
  expect(await receive('detected', { tools: [{ ...tools[0], quotaLocations: ['/Users/synthetic/private.json'] }] })).toBe(false);
  await expect(page.locator('.te-consent dd').nth(1)).toHaveText('~/.codex/auth.json');

  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '2 · Claude Code', exact: true }).click();
  await expect(page.locator('.te-consent dd').nth(1)).toHaveText('The tool’s status-line readings');
  await page.getByRole('button', { name: 'Subscriptions', exact: true }).click();
  const intents = action => page.evaluate(name => window.sent.filter(message => message.action === name), action);
  expect(await intents('openSettingsRow')).toContainEqual(expect.objectContaining({ key: 'claude' }));
  expect(await intents('deckConsent')).toEqual([]);
  await page.getByRole('button', { name: /Allow and read/ }).click();
  expect(await intents('deckConsent')).toEqual([expect.objectContaining({ key: 'claude', sources: ['status'] })]);
});

test('macrevb-1756-1: the host opens a tool\'s consent disclosure over another page; a tool not pending is ignored', async ({ page }) => {
  const { receive } = await open(page);
  expect(await receive('display', { data: readings() })).toBe(true);
  expect(await receive('detected', { tools: [
    { id: 'kimi', name: 'Kimi', detected: true, quotaSources: ['runtime'] },
    { id: 'grok', name: 'Grok', detected: true, quotaSources: ['status'] },
  ] })).toBe(true);
  const pageKey = page.locator('[data-role=te-page-key]').nth(1);
  if (await pageKey.isEnabled()) await pageKey.click();
  const grants = () => page.evaluate(() => window.sent.filter(message => message.action === 'deckConsent'));
  expect(await receive('consentReview', { tool: 'grok' })).toBe(true);
  await expect(page.getByRole('heading', { name: /Grok/ })).toBeVisible();
  await expect(page.getByText('The tool’s status-line readings')).toBeVisible();
  await expect(page.getByRole('button', { name: /Allow and read/ })).toBeVisible();
  expect(await grants()).toEqual([]);
  expect(await receive('consentReview', { tool: 'codex' })).toBe(true);
  await expect(page.getByRole('heading', { name: /Grok/ })).toBeVisible();
  await page.getByRole('button', { name: /Allow and read/ }).click();
  expect((await grants()).map(({ key, sources }) => ({ key, sources }))).toEqual([{ key: 'grok', sources: ['status'] }]);
});

test('#2976 a waiting row pressed in the Glance opens that tool\'s consent on the official Deck, which leads on to it', async ({ page }) => {
  const { receive } = await open(page);
  // `seen` is sent by the official build: its consent is given in the app's own window, not on the Deck.
  expect(await receive('seen', { ids: [] })).toBe(true);
  expect(await receive('detected', { tools: ['kimi', 'grok'].map(id => (
    { id, name: id === 'kimi' ? 'Kimi' : 'Grok', detected: true, quotaSources: ['runtime'] })) })).toBe(true);
  expect(await receive('consentReview', { tool: 'grok' })).toBe(true);
  await expect(page.locator('[data-role=consent-title]')).toContainText('Grok');
  await expect(page.getByRole('button', { name: /Allow and read/ })).toHaveCount(0);
  // Enter on the heading opens nothing; Tab reaches the key, and Enter there is the choice.
  const settings = page.getByRole('button', { name: 'Allow in Settings' });
  await page.locator('[data-role=consent-title]').focus();
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.sent.filter(message => message.action === 'openSettingsRow'))).toEqual([]);
  await page.keyboard.press('Tab');
  await expect(settings).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.sent.filter(message => message.action === 'openSettingsRow').map(message => message.key))).toEqual(['grok']);
});

for (const [theme, finish, ink] of [
  ['day', 'silver', 'rgb(65, 66, 68)'],
  ['night', 'black', 'rgb(185, 187, 190)'],
]) {
  test(`b14-owner-41: the ${finish} Deck draws its library ring, whose ink is the wordmark's`, async ({ page }, testInfo) => {
    const { receive } = await open(page, theme, { appearance: { ...appearance, theme, reduceMotion: true } });
    expect(await receive('display', { data: withEffortComparisons(readings()) })).toBe(true);
    await page.evaluate(() => document.fonts.ready);

    const deck = page.locator('[data-role=te-deck]');
    const mark = deck.locator('.te-brand');
    const wordmark = deck.locator('[data-role=wordmark]');
    await expect(deck).toHaveAttribute('data-finish', finish);
    await deck.screenshot({ path: testInfo.outputPath(`deck-${finish}-1x.png`), scale: 'css' });
    await page.screenshot({ clip: { x: 16, y: 12, width: 124, height: 40 }, path: testInfo.outputPath(`header-${finish}-1x.png`), scale: 'css' });

    await expect(wordmark).toHaveCSS('fill', ink);
    await expect(mark).toHaveCSS('background-image', new RegExp('assets/te/logo/ring-' + finish + '-ink-32\\.svg'));
    await expect(mark).toHaveCSS('mask-image', 'none');
    const ring = readFileSync(new URL('../../../official-visuals/te/logo/ring-' + finish + '-ink-32.svg', import.meta.url), 'utf8').match(/style="color:([^"]+)"/)[1];
    expect(ring).toBe(finish === 'silver' ? '#414244' : '#b9bbbe');
    if (finish === 'silver') await expect(deck.locator('.te-dial-scale text.observed')).toHaveCSS('fill', ink);
    await deck.evaluate(root => root.style.setProperty('--te-wordmark-ink', 'rgb(127, 127, 127)'));
    await expect(wordmark).toHaveCSS('fill', 'rgb(127, 127, 127)');
  });
}

test('D771 b14-owner-39: the Deck shows the widget’s seen subscriptions and leaves pending tools to Subscriptions', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  const data = readings();
  const [codex, claude, cursor, gemini] = data.projection.rows;
  claude.state = 'failed';
  claude.accounts[0].valueState = 'none';
  cursor.state = 'needs_consent'; cursor.consent = 'unset'; cursor.accounts = [];
  gemini.surfaces = ['settings']; gemini.accounts = [];
  expect(await receive('load', { appearance, shell })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('seen', { ids: [] })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('detected', { tools: [{ id: 'cursor', name: 'Cursor', detected: true }] })).toBe(true);
  const screen = page.locator('[data-role=te-screen]');
  const subscriptionKey = name => page.getByRole('button', { name: new RegExp(' · ' + name + '$') });
  await expect(subscriptionKey('Codex')).toBeVisible();
  await expect(screen.getByText('Cursor', { exact: true })).toHaveCount(0);
  await expect(screen.getByText('Claude Code', { exact: true })).toHaveCount(0);
  await expect(screen.getByText('Gemini CLI', { exact: true })).toHaveCount(0);
  expect(await receive('seen', { ids: ['claude#' + claude.accounts[0].route] })).toBe(true);
  await expect(screen.getByText('Claude Code', { exact: true })).toHaveCount(0);
  claude.accounts[0].valueState = 'retained';
  expect(await receive('display', { data })).toBe(true);
  await expect(subscriptionKey('Claude Code')).toBeVisible();
});

for (const theme of ['day', 'night']) for (const locale of ['en', 'zh-CN']) {
  test(`#1849 (${theme}, ${locale}): a labelled window writes its reset time whole and only the label gives way`, async ({ page }) => {
    const { receive } = await open(page, theme, { appearance: { ...appearance, theme, locale, reduceMotion: true } });
    for (const [ms, en, zh] of [[(4 * 60 + 59) * 60_000, '4h 59m', '4 小时 59 分'], [(6 * 24 + 23) * 3_600_000, '6d 23h', '6 天 23 小时']]) {
      const data = quotaHomeDesignFixture();
      const account = data.projection.rows[0].accounts[0];
      const extra = account.windows.find(window => window.id === 'extra');
      const primary = account.windows[ms <= 5 * 3_600_000 ? 0 : 1];
      // Let this specialty win its engine-selected column without replacing Usage.
      account.windows.find(window => window !== primary && window !== extra).remainingPercent = 10;
      Object.assign(extra, {
        role: primary.role, durationSeconds: primary.durationSeconds, remainingPercent: 12,
        label: { en: 'Extra model capacity for extended workloads', zh: '专项模型可用额度适用于扩展工作负载' },
      });
      // #2501, #3113: the column keeps a model's window only where the plan has no reading of that column's kind.
      primary.remainingPercent = null;
      extra.resetsAt = extra.validUntil = new Date(now.valueOf() + ms).toISOString();
      expect(await receive('display', { data })).toBe(true);
      const line = page.locator('.te-top [data-lcd-key="0"] [data-reading$=":extra"] .te-label-reset');
      const time = locale === 'en' ? en : zh.replaceAll(' ', '').replace('小时', '时');
      await expect(line.locator('.te-label-time')).toHaveText(locale === 'en' ? `· In ${time}` : `· ${time}后`);
      const label = locale === 'en' ? extra.label.en : extra.label.zh;
      await expect(line).toHaveAttribute('title', locale === 'en' ? `${label} · In ${time}` : `${label} · ${zh}后`);
      const box = await line.evaluate(node => {
        const time = node.querySelector('.te-label-time');
        const label = node.querySelector('.te-label-name');
        const next = node.closest('.te-home-quota-cell').nextElementSibling;
        return {
          labelEllipsis: getComputedStyle(label).textOverflow,
          right: time.getBoundingClientRect().right,
          lineRight: node.getBoundingClientRect().right,
          nextLeft: next.getBoundingClientRect().left,
        };
      });
      expect(box.labelEllipsis).toBe('ellipsis');
      expect(await cutLines(line.locator('.te-label-name'))).toHaveLength(1);
      expect(await cutLines(line.locator('.te-label-time'))).toEqual([]);
      expect(box.right).toBeLessThanOrEqual(box.lineRight + 0.5);
      expect(box.right + 8).toBeLessThanOrEqual(box.nextLeft + 0.5);
    }
  });
}

for (const locale of ['en', 'zh-CN']) {
  test(`#1849 (${locale}): a narrow overage line writes PAYG and its time whole, 8 pt clear of the next column`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale, reduceMotion: true } });
    for (const [column, ms, en, zh] of [[0, (4 * 60 + 59) * 60_000, 'PAYG · in 4h 59m', '按量 · 4时59分后'], [1, (6 * 24 + 23) * 3_600_000, 'PAYG · in 6d 23h', '按量 · 6天23时后']]) {
      const data = quotaHomeDesignFixture();
      const account = data.projection.rows[0].accounts[0];
      account.windows = account.windows.filter(window => window.id !== 'extra');
      const window = account.windows[column];
      Object.assign(window, { full: true, remainingPercent: 0, resetsAt: new Date(now.valueOf() + ms).toISOString() });
      window.validUntil = window.resetsAt;
      expect(await receive('display', { data })).toBe(true);
      const line = page.locator('[data-lcd-key="0"] .te-home-quota-cell').nth(column).locator('.te-overage-reset');
      await expect(line).toHaveText(locale === 'en' ? en : zh);
      expect(await line.getAttribute('title')).toBe(locale === 'en' ? en.replace('PAYG · in ', 'Overage · resets in ') : zh.replace('按量 · ', '超额按量 · ') + '恢复');
      const box = await line.evaluate(node => {
        const range = document.createRange(); range.selectNodeContents(node);
        const next = node.closest('.te-home-quota-cell').nextElementSibling;
        return { cut: node.scrollWidth > node.clientWidth, right: range.getBoundingClientRect().right, nextLeft: next.getBoundingClientRect().left };
      });
      expect(box.cut).toBe(false);
      expect(box.right + 8).toBeLessThanOrEqual(box.nextLeft + 0.5);
    }
  });
}

test('#1849: an overage line with an empty right cell keeps the whole sentence, and the single-window row too', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', reduceMotion: true } });
  const data = quotaHomeDesignFixture();
  expect(await receive('display', { data })).toBe(true);
  await expect(page.locator('.te-overage-reset').last()).toHaveText('Overage · resets in 1h');
});

test('D791 P2-58: Deck stays open and shows the engine’s readers-off message', async ({ page }) => {
  const texts = { en: 'Tool readers are disabled', zh: '工具读取器已停用' };
  const data = readings();
  data.projection.rows = [];
  data.projection.rowsSummary = { state: 'readers_off', reason: { code: 'readers_off', text: texts }, text: texts, nextStep: null };
  data.subscriptions = [];
  data.details.recentSessions = [];

  const empty = structuredClone(data);
  empty.projection.rowsSummary = { ...empty.projection.rowsSummary, state: 'empty',
    reason: { code: 'no_dock_rows', text: { en: 'No Dock reading', zh: '尚无 Dock 读数' } } };
  for (const [locale, disabled, catalogued, noSubscriptions] of [
    ['en', texts.en, 'Reading is off', 'No subscriptions yet'],
    ['zh-CN', texts.zh, '读取已关闭', '还没有订阅'],
  ]) {
    await test.step(locale, async () => {
      const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
      const heading = page.getByRole('heading', { name: disabled, exact: true });
      const ownHeading = page.getByRole('heading', { name: catalogued, exact: true });
      const emptyHeading = page.getByRole('heading', { name: noSubscriptions, exact: true });
      expect(await receive('display', { data })).toBe(true);
      await expect(heading).toBeVisible();
      await expect(emptyHeading).toHaveCount(0);

      expect(await receive('display', { data: empty })).toBe(true);
      await expect(emptyHeading).toBeVisible();
      expect(await receive('shell', { ...shell, readersOff: true })).toBe(true);
      await expect(ownHeading).toBeVisible();
      expect(await receive('shell', shell)).toBe(true);
      await expect(emptyHeading).toBeVisible();
      expect(await receive('display', { data: readings() })).toBe(true);
      await expect(page.locator('[data-role=reading-number]').first()).toBeVisible();
      await expect(heading).toHaveCount(0);
      await expect(emptyHeading).toHaveCount(0);
    });
  }
});

// #2919: previewing an announced reset, the plate says when; the line keeps the name. It gives up "(unconfirmed)",
// "(page 2)" and "reset" before the word "Preview", which only a long name such as "Claude Code" takes. A very short name
// ("AI") shows that the note goes on its own where that is enough.
for (const theme of ['day', 'night']) {
  test(`#2919: the Deck preview of an announced reset keeps the subscription name (${theme})`, async ({ browser }, testInfo) => {
    const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL, timezoneId: 'UTC' });
    try {
      const { receive } = await open(page, theme);
      const conclusion = page.locator('.te-lower h2');
      const thu = ['2026-11-05T20:42:00Z', 'Thu 20:42'], mon = ['2026-11-09T00:00:00Z', 'Mon 00:00'];
      for (const [name, bank, [at, plate], sentence, preview] of [
        ['Codex', 1, thu, 'announced', true], ['Codex', 1, mon, 'announced', true], ['Claude Code', 1, mon, 'announced', false],
        ['Codex', 2, thu, 'announced', true], ['AI', 2, thu, 'announced reset', true], ['Claude Code', 2, mon, 'announced', false]]) {
        const state = `${name}, ${plate}, page ${bank}`;
        const data = readings();
        data.projection.rows[0].name = { en: name, zh: name };
        for (const row of data.projection.rows) for (const account of row.accounts) {
          for (const window of account.windows) window.resetsAt = '2026-11-10T12:00:00Z';
        }
        data.details.forecasts = [];
        data.details.resetEvents = [{ version: 1, id: 'announced', rowId: 'codex', provider: 'openai', kind: 'direct_reset',
          status: 'announced', publishedAt: now.toISOString(), expiresAt: '2026-11-11T00:00:00Z',
          schedule: { from: at, through: at, precision: 'deadline' },
          source: { kind: 'publication', publicationId: data.details.publication.publicationId } }];
        // A fifth row ahead of the announced one puts it on the second page; the preview stays on the first.
        if (bank === 2) {
          const filler = structuredClone(data.projection.rows[1]);
          Object.assign(filler, { id: 'filler', vendorKey: 'filler', name: { en: 'Filler', zh: 'Filler' } });
          data.projection.rows.push(filler, data.projection.rows.shift());
        }
        expect(await receive('display', { data })).toBe(true);
        await page.locator('[data-act=tape-next]').click();
        await expect(page.locator('.te-tape-preview .te-tape-plate')).toHaveText(plate);
        await expect(conclusion.locator('[data-compact]'), state).toHaveText(sentence);
        await expect(conclusion).toHaveAttribute('title',
          new RegExp(`${name} announced reset \\(unconfirmed\\)${bank === 2 ? ' \\(page 2\\)' : ''}$`));
        const word = page.locator('[data-role=tape-preview-word]');
        await expect(word, state).toBeVisible({ visible: preview });
        const label = conclusion.locator('.te-tape-event-name');
        await expect(label).toHaveText(name);
        expect(await label.evaluate(node => node.scrollWidth <= node.clientWidth), state).toBe(true);
        expect(await conclusion.evaluate(node => node.scrollWidth <= node.clientWidth), state).toBe(true);
        await page.locator('[data-act=tape-now]').click();
        await expect(page.locator('.te-tape-preview')).toHaveCount(0);
      }
    } finally {
      await page.close();
    }
  });
}

function runOutReadings() {
  const data = quotaHomeDesignFixture();
  const [codex, claude] = data.projection.rows;
  const account = codex.accounts[0];
  account.windows[0].remainingPercent = 12;
  account.windows[2].remainingPercent = 100;
  claude.accounts[0].windows[0].resetsAt = null;
  data.details.forecasts = [{ source: codex.id, subscriptionRef: account.subscriptionRef, windowId: 'five',
    runsOutAt: '2026-11-04T12:37:00Z', pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
  return data;
}

test.describe('P2-58 Deck forecasts', () => {
  test.use({ timezoneId: 'UTC', deviceScaleFactor: 2 });

  async function captureDeck(page, path) {
    await page.bringToFront();
    await page.evaluate(async () => {
      await document.fonts.ready;
      for (const animation of document.getAnimations()) {
        if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
      }
    });
    await expect(page.locator('[data-role=te-deck]')).toHaveCSS('opacity', '1');
    await page.screenshot({ animations: 'disabled', path });
  }

  test('D759 Q-04: the Deck conclusion is one clock-time sentence', async ({ page, browser }, testInfo) => {
    const captureDir = process.env.DECK_FACTS_CAPTURE_DIR;
    if (captureDir) test.setTimeout(120_000);
    const data = runOutReadings();
    const { expected } = JSON.parse(readFileSync(new URL('../../../../testdata/cost-fixture/independent-cost.json', import.meta.url), 'utf8')).window;
    data.history.subscriptions[0].usage.today = { state: 'measured', unit: 'total', tokens: expected.today.tokens, estimatedUsd: expected.today.usd };
    const { receive } = await open(page, 'day', { shell: { ...shell, range: 'today' } });
    expect(await receive('display', { data })).toBe(true);
    const conclusion = page.locator('.te-lower h2');
    await expect(conclusion).toHaveText('At this pace, Codex 5-hour runs out ~12:30');
    await expect(page.locator('.te-lower .te-tape-note')).toHaveCount(0);
    await expect(conclusion.locator('.te-badge')).toHaveCount(0);
    await expect(conclusion.locator('i[aria-hidden="true"]')).toBeVisible();
    await expect(conclusion.locator('small')).toHaveCSS('font-size', '11px');
    await expect(conclusion.locator('[data-role=deck-run-out]')).toHaveCSS('font-size', '14px');
    const parts = await conclusion.locator('.te-tape-event-name, :scope > [data-role=deck-run-out], :scope > small').evaluateAll(nodes =>
      nodes.map(node => ({
        id: node.matches('.te-tape-event-name') ? 'name' : node.matches('small') ? 'basis' : 'event',
        pos: node.getBoundingClientRect().left,
      })));
    assertChartOrder(parts, ['basis', 'name', 'event'], 'D759 run-out line');
    const usage = page.getByRole('row').filter({ hasText: 'Codex' }).locator('[data-role=quota-home-usage]');
    await expect(usage).toContainText('561 K tokens');
    await expect(usage).toContainText('≈$1.1 est.');

    const longName = structuredClone(data);
    longName.projection.rows[0].name.en = 'Codex ' + 'Workspace '.repeat(12).trim();
    expect(await receive('display', { data: longName })).toBe(true);
    await expect(conclusion.locator('[data-role=deck-run-out]')).toHaveText('runs out ~12:30');
    await expect(conclusion.locator('[data-role=pace-lead]')).toBeHidden();

    expect(await receive('display', { data })).toBe(true);
    expect(await receive('appearance', { ...appearance, locale: 'zh-CN' })).toBe(true);
    await expect(conclusion).toHaveText('按当前速度，Codex 5 小时额度约 12:30 用完');

    if (!captureDir) return;
    for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
      for (const [locale, language] of [['zh-CN', 'zh'], ['en', 'en']]) {
        const capture = await browser.newPage({ baseURL: testInfo.project.use.baseURL, deviceScaleFactor: 2, timezoneId: 'UTC' });
        try {
          const host = await open(capture, theme, { appearance: { ...appearance, theme, locale, reduceMotion: true },
            shell: { ...shell, range: 'today' } });
          expect(await host.receive('display', { data })).toBe(true);
          await expect(capture.locator('.te-lower h2')).toContainText('12:30');
          await expect(capture.getByText(language === 'zh' ? '时间未知' : 'Time unknown', { exact: true })).toBeVisible();
          await captureDeck(capture, `${captureDir}/${finish}-${language}@2x.png`);
        } finally {
          await capture.close();
        }
      }
    }
  });

  // #3026: the background row and the printed data-mark were both drawn, and read as "::::".
  for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
    for (const locale of ['en', 'zh-CN']) {
      test(`#3026: the Deck run-out line draws its mark once (${finish}, ${locale})`, async ({ page }) => {
        const { receive } = await open(page, theme, { appearance: { ...appearance, theme, locale },
          shell: { ...shell, range: 'today' } });
        expect(await receive('display', { data: runOutReadings() })).toBe(true);
        const mark = page.locator('.te-lower h2.te-run-out-conclusion > i.te-tape-event-mark');
        await expect(mark).toBeVisible();
        const drawn = await mark.evaluate(node => {
          const read = i => ({ background: getComputedStyle(i).backgroundImage, width: getComputedStyle(i).width,
            text: getComputedStyle(i, '::before').content, data: i.dataset.mark });
          // The page wipe shows the old lower panel as a clone under the snapshot class.
          const panel = node.closest('.te-lower'), snapshot = panel.cloneNode(true);
          snapshot.classList.replace('te-lower', 'te-snapshot-lower');
          panel.after(snapshot);
          const result = { live: read(node), snapshot: read(snapshot.querySelector('h2 > i.te-tape-event-mark')) };
          snapshot.remove();
          return result;
        });
        for (const panel of [drawn.live, drawn.snapshot]) {
          expect(panel).toMatchObject({ background: 'none', width: '12px', data: '····' });
          // Engines report the generated text either resolved or as the attr() it came from.
          expect(['"····"', 'attr(data-mark)']).toContain(panel.text);
        }
      });
    }
  }

  for (const [locale, badge, runsOut, left] of [['en', 'Preview', 'runs out', 'Resets in 2h 22m'], ['zh-CN', '预演', '用完', '2 小时 22 分后恢复']]) {
  test(`D759 #2629: a preview on a forecast reads it down to the quarter hour; an exact reset keeps its minutes (${locale})`, async ({ page }) => {
    const data = runOutReadings();
    data.details.forecasts[0].runsOutAt = '2026-11-04T14:52:00Z';
    data.projection.rows[0].accounts[0].windows[0].resetsAt = '2026-11-04T17:07:00Z';
    const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale, reduceMotion: true },
      shell: { ...shell, range: 'today' } });
    expect(await receive('display', { data })).toBe(true);
    const plate = page.locator('.te-tape-preview .te-tape-plate'), ruler = page.locator('.te-tape-ruler-plate');
    const conclusion = page.locator('.te-lower h2'), voice = page.locator('[data-role=te-tape-voice]');
    const step = async name => page.locator(`[data-act=tape-${name}]`).click();
    const codex = page.getByRole('row').filter({ hasText: 'Codex' });
    // The plate's time and the row's countdown add up to the real reset.
    const addsUpToReset = async () => {
      await expect.soft(codex).toContainText(left);
      const [, hour, minute] = (await plate.textContent()).match(/^(\d\d):(\d\d)$/);
      const [, hours, minutes] = (await codex.textContent()).match(/(\d+)(?:h | 小时 )(\d+)(?:m| 分后恢复)/);
      expect.soft((+hour + +hours) * 60 + +minute + +minutes).toBe(17 * 60 + 7);
    };
    for (let count = 0; count < 8 && !(await conclusion.textContent()).includes(badge); count++) await step('next');
    for (let count = 0; count < 8 && !(await conclusion.textContent()).includes(runsOut); count++) await step('next');
    await expect(conclusion).toContainText(runsOut);
    await expect.soft(plate).toHaveText('14:45');
    await expect.soft(ruler).toHaveText('14:45');
    await expect.soft(conclusion).toHaveAttribute('title', new RegExp(`^${badge} 14:45 `));
    await expect.soft(voice).toContainText('14:45');
    await addsUpToReset();

    await step('next');
    await expect(plate).toHaveText('17:07');
    await expect(voice).toContainText('17:07');

    // A held drag that snaps to the forecast reads the same.
    await page.keyboard.press('Escape');
    await expect(plate).toHaveCount(0);
    const band = await page.locator('.te-tape-overlay').boundingBox();
    await page.mouse.move(band.x + band.width * (172 / 1440), band.y + 12);
    await page.mouse.down();
    await expect(conclusion).toContainText(runsOut);
    await expect.soft(plate).toHaveText('14:45');
    await addsUpToReset();
    await page.mouse.up();
    await expect.soft(plate).toHaveText('14:45');
    await expect.soft(voice).toContainText('14:45');
    await addsUpToReset();
  });
  }

  for (const [locale, badge, left] of [['en', 'Preview', 'Resets in 3h 8m'], ['zh-CN', '预演', '3 小时 8 分后恢复']]) {
    test(`D759 #2629: a forecast less than a quarter hour ahead keeps its own minute in the preview (${locale})`, async ({ page }) => {
      // The fixture's readings, moved so that they are still current at 14:50.
      const data = JSON.parse(JSON.stringify(runOutReadings())
        .replaceAll('2026-11-04T11:55:00Z', '2026-11-04T14:45:00Z')
        .replaceAll('2026-11-04T13:00:00Z', '2026-11-04T18:00:00Z'));
      data.details.forecasts[0].runsOutAt = '2026-11-04T14:52:00Z';
      const { receive } = await open(page, 'day', { appearance: { ...appearance, theme: 'day', locale, reduceMotion: true },
        shell: { ...shell, range: 'today' } });
      await page.clock.setFixedTime(new Date('2026-11-04T14:50:00Z'));
      expect(await receive('display', { data })).toBe(true);
      await page.locator('[data-act=tape-next]').click();
      const conclusion = page.locator('.te-lower h2');
      await expect(conclusion.locator('[data-role=deck-run-out]')).toHaveCount(1);
      // Rounded down it would read 14:45, which has already passed.
      await expect.soft(page.locator('.te-tape-preview .te-tape-plate')).toHaveText('14:52');
      await expect.soft(page.locator('.te-tape-ruler-plate')).toHaveText('14:52');
      await expect.soft(conclusion).toHaveAttribute('title', new RegExp(`^${badge} 14:52 `));
      await expect.soft(page.locator('[data-role=te-tape-voice]')).toContainText('14:52');
      await expect.soft(page.getByRole('row').filter({ hasText: 'Codex' })).toContainText(left);
    });
  }

  for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
    for (const [locale, language] of [['zh-CN', 'zh'], ['en', 'en']]) {
      test(`D895 x51: weekly run-out and empty usage fit (${finish}, ${language})`, async ({ page }) => {
        const captureDir = process.env.RULINGS_TEXT_CAPTURE_DIR;
        if (captureDir) test.setTimeout(120_000);
        const data = quotaHomeDesignFixture();
        const account = data.projection.rows[0].accounts[0];
        const week = account.windows[1];
        week.resetsAt = '2026-11-11T12:00:00Z';
        account.windows[2].remainingPercent = 100;
        data.calculatedOn = '2026-11-04';
        data.history.subscriptions[0].usage.recent7d = { state: 'measured', unit: 'total', tokens: 0 };
        const forecast = { source: 'codex', subscriptionRef: account.subscriptionRef, windowId: week.id,
          runsOutAt: '2026-11-05T04:07:00Z', pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt };
        data.details.forecasts = [forecast];

        const { receive } = await open(page, theme, {
          appearance: { ...appearance, theme, locale, reduceMotion: true }, shell: { ...shell, range: '7d' },
        });
        expect(await receive('display', { data })).toBe(true);
        const emptyText = language === 'zh' ? '本机未用' : 'None on this Mac';
        const title = language === 'zh' ? '本机在此范围内未用' : 'No use on this Mac in this range';
        const allUsage = page.locator('[data-role=quota-home-usage]').first();
        await expect(allUsage.locator('b')).toHaveText(language === 'zh' ? /0/ : '0 tokens');
        const emptyLabel = allUsage.locator('small');
        await expect.soft(emptyLabel).toHaveText(emptyText, { timeout: 2000 });
        await expect.soft(emptyLabel).toHaveAttribute('title', title);

        const fits = locator => locator.evaluate(node => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight);
        expect.soft(await fits(emptyLabel)).toBe(true);
        const capture = async name => {
          if (!captureDir) return;
          await page.evaluate(async () => {
            await document.fonts.ready;
            for (const animation of document.getAnimations()) {
              if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
            }
          });
          await expect(page.locator('[data-role=te-deck]')).toHaveCSS('opacity', '1');
          await page.screenshot({ animations: 'disabled', path: `${captureDir}/${name}-${finish}-${language}@2x.png` });
        };
        await capture('empty-usage');

        expect(await receive('shell', { ...shell, range: '7d', scope: account.subscriptionRef, scopeRevision: 1 })).toBe(true);
        const note = page.getByRole('row').filter({ hasText: language === 'zh' ? '每 7 天' : 'Every 7 days' }).locator('.te-home-window-note');
        // The run-out stands on the first line and its basis under it.
        const singleUsage = page.locator('[data-role=quota-home-single-usage][data-range="7d"] .te-home-usage-value small');
        await expect.soft(singleUsage).toHaveText(emptyText, { timeout: 2000 });
        expect(await fits(singleUsage)).toBe(true);
        await expect(note).toHaveText(language === 'zh' ? '约 周四 04:00 用完 按当前速度' : 'Out ~Thu 04:00 at current pace', { timeout: 2000 });
        for (const line of await note.locator('small').all()) expect(await fits(line)).toBe(true);
        await capture('weekly-run-out');

        for (const [at, en, zh] of [
          ['2026-11-04T12:37:00Z', 'Runs out ~12:30 at current pace', '约 12:30 用完 按当前速度'],
          ['2026-11-05T00:07:00Z', 'Out ~Thu 00:00 at current pace', '约 周四 00:00 用完 按当前速度'],
          ['2026-11-10T04:07:00Z', 'Out ~Tue 04:00 at current pace', '约 周二 04:00 用完 按当前速度'],
          ['2026-11-11T04:07:00Z', 'Out ~Nov 11 04:00 at current pace', '约 11月11日 04:00 用完 按当前速度'],
        ]) {
          forecast.runsOutAt = at;
          expect(await receive('display', { data })).toBe(true);
          await expect(note).toHaveText(language === 'zh' ? zh : en);
          for (const line of await note.locator('small').all()) expect(await fits(line)).toBe(true);
        }
      });
    }
  }

  test('D759 Q-05: a Deck forecast needs a known future reset', async ({ page }) => {
    const captureDir = process.env.DECK_FACTS_CAPTURE_DIR;
    const shown = { ...appearance, theme: 'day', reduceMotion: true };
    const data = runOutReadings();
    const [codex] = data.projection.rows;
    codex.accounts[0].windows[0].resetsAt = null;
    const { receive } = await open(page, 'day', { appearance: shown });
    expect(await receive('display', { data })).toBe(true);
    const value = page.getByRole('row').filter({ hasText: 'Codex' }).locator('[data-role=quota-value]').first();
    await expect(value.locator('.te-warning')).toHaveCount(0);
    await expect(value.getByText('Time unknown', { exact: true })).toBeVisible();
    await expect(value.locator('.te-gap-reading, .needle')).toHaveCount(0);
    await expect(page.locator('.te-lower')).not.toContainText(/runs out|out in|12:30/);
    if (captureDir) await captureDeck(page, `${captureDir}/q05-silver-en@2x.png`);

    expect(await receive('appearance', { ...shown, locale: 'zh-CN' })).toBe(true);
    await expect(value.getByText('恢复时间未知', { exact: true })).toBeVisible();
    if (captureDir) await captureDeck(page, `${captureDir}/q05-silver-zh@2x.png`);
    await page.getByRole('button', { name: '1 · Codex', exact: true }).click();
    const single = page.getByRole('row').filter({ hasText: '5 小时' }).first();
    await expect(single.getByText('恢复时间未知', { exact: true })).toBeVisible();
    await expect(single).not.toContainText(/0分后|恢复(?!时间)|用完/);
  });
});

for (const [start, end, reduceMotion, restarted, count, weekly = 79, preview = false] of [
  [7, 100, false, true, 11], [7, 62, false, true, 6], [7, 100, false, false, 0],
  [0, 100, false, true, 12], [0, 100, true, true, 0],
  [7, 100, false, true, 11, 0], [40, 100, false, true, 7],
  [7, 100, false, true, 0, 79, true],
]) {
  test(`#3798 refill ${start} to ${end}, restart ${restarted}, reduced motion ${reduceMotion}, weekly ${weekly}%, preview ${preview}`, async ({ page }, testInfo) => {
    const theme = start ? 'day' : 'night';
    const { receive } = await open(page, theme, { appearance: { ...appearance, theme, reduceMotion } });
    const data = readings();
    const [windowReading, week] = data.projection.rows[0].accounts[0].windows;
    windowReading.remainingPercent = start;
    week.remainingPercent = weekly;
    const show = async () => expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
    await show();
    await page.locator('[data-role=te-subscription]').first().press('Enter');
    const bar = page.locator('[data-reading$=":five"] .te-bar');
    const dot = page.locator('.te-dot');
    const oldCells = Math.round(start * 12 / 100);
    await expect(bar.locator('.lit')).toHaveCount(oldCells);
    if (preview) {
      await page.locator('[data-role=te-dial]').press('ArrowLeft');
      await expect(dot).toHaveAccessibleName(/Preview/);
    }
    const effort = await dot.innerHTML();
    // Hold the actual animations at their start so the frame can be inspected without a wall-clock race.
    await page.evaluate(() => {
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        const animation = animate.call(this, frames, options);
        if (this.matches('.te-bar i, .te-dot')) animation.pause();
        return animation;
      };
    });
    windowReading.remainingPercent = end;
    if (restarted) windowReading.resetsAt = '2026-11-04T17:00:00Z';
    await show();
    const cells = await bar.locator('i').evaluateAll(nodes => nodes.flatMap((node, index) =>
      node.getAnimations().map(animation => [index, animation.effect.getTiming().delay])));
    expect(cells).toEqual(Array.from({ length: count }, (_, index) => [oldCells + index, index * 30]));
    if (weekly === 0) {
      await expect(page.locator('[data-reading$=":week"]')).toHaveAttribute('data-remaining', '0');
      await expect(bar.locator('.lit')).toHaveCount(12);
      await expect(dot).toHaveAccessibleName(/Alpha M$/);
    }
    if (!count || end !== 100 || weekly === 0) {
      expect(await dot.innerHTML()).toBe(effort);
      if (preview) {
        await page.keyboard.press('Escape');
        await show();
        await expect(dot).toHaveAccessibleName(/Alpha M$/);
        expect(await bar.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
      }
      return;
    }
    await expect(dot).toHaveAccessibleName('100 FULL');
    await expect(dot.locator('text')).toHaveText(['Codex', 'FULL']);
    await expect(dot.locator('text.name')).not.toHaveAttribute('textLength');
    expect(await dot.locator('text').evaluateAll(nodes => nodes.map(node => [
      node.getAttribute('x'), node.getAttribute('y'), getComputedStyle(node).fontSize,
    ]))).toEqual([['5', '13', '10px'], ['5', '56', '10px']]);
    await expect(dot.locator('.star, .slot, rect.on')).toHaveCount(0);
    await expect(dot.locator('svg')).toHaveAttribute('viewBox', '0 0 68 80');
    await expect(dot.locator('text.name')).toHaveCSS('font-weight', '500');
    await expect(dot.locator('text').last()).toHaveCSS('font-weight', '700');
    await expect(dot.locator('text').last()).toHaveCSS('font-family', 'monospace');
    await expect(dot.locator('text.name')).toHaveCSS('fill', 'rgb(240, 240, 236)');
    await expect(dot.locator('text').last()).toHaveCSS('fill', 'rgb(240, 240, 236)');
    await expect(dot.locator('circle.on').first()).toHaveCSS('fill', 'rgb(240, 240, 236)');
    await expect(dot.locator('circle.off').first()).toHaveCSS('fill', 'rgb(30, 30, 29)');
    await expect(dot.locator('circle.on').first()).toHaveAttribute('r', '1.33');
    await expect(dot.locator('circle.off').first()).toHaveAttribute('r', '0.86');
    await dot.screenshot({ path: testInfo.outputPath(`refill-${theme}.png`) });
    const readGlyphs = () => dot.locator('circle').evaluateAll(circles => {
      const rows = Array.from({ length: 3 }, () => Array(7).fill(''));
      for (const circle of circles) {
        const col = Math.round((circle.cx.baseVal.value - 5.2) / 3.6);
        const row = Math.round((circle.cy.baseVal.value - 21) / 3.6);
        if (col % 6 !== 5) rows[Math.floor(col / 6)][row] += circle.classList.contains('on') ? '#' : '.';
      }
      return rows.map(lines => lines.join(' '));
    });
    const zero = '.###. #...# #..## #.#.# ##..# #...# .###.';
    expect(await readGlyphs()).toEqual(['..#.. .##.. ..#.. ..#.. ..#.. ..#.. .###.', zero, zero]);
    data.details.recentSessions[0].effort = 'low';
    await show();
    await expect(dot.locator('text')).toHaveText(['Codex', 'FULL']);
    const durations = await dot.evaluate(node => {
      const animations = node.getAnimations();
      animations.forEach(animation => animation.finish());
      return animations.map(animation => animation.effect.getTiming().duration);
    });
    expect(durations).toEqual([1000]);
    await expect(dot).toHaveAccessibleName(/Alpha L$/);
    await expect(dot.locator('rect.on')).toHaveCount(1);
    expect((await readGlyphs())[0]).toBe('#.... #.... #.... #.... #.... #.... #####');
  });
}

// One second of the refill display, held: every animation of the cells and the display stays at its start.
async function holdRefill(page) {
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches('.te-bar i, .te-dot')) animation.pause();
      return animation;
    };
  });
}

for (const [subscription, whole] of [['GitHub Copilot', true], ['GitHub Copilot Enterprise', false]]) {
  test(`#3798 refill display ${whole ? 'keeps the whole' : 'shortens the'} name ${subscription}`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: false } });
    const data = readings();
    const [row] = data.projection.rows;
    row.name = { en: subscription, zh: subscription };
    const [five] = row.accounts[0].windows;
    five.remainingPercent = 7;
    const show = async () => expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
    await show();
    await page.locator('[data-role=te-subscription]').first().press('Enter');
    await expect(page.locator('[data-reading$=":five"] .te-bar .lit')).toHaveCount(1);
    await holdRefill(page);
    five.remainingPercent = 100;
    five.resetsAt = '2026-11-04T17:00:00Z';
    await show();
    const dot = page.locator('.te-dot');
    await expect(dot).toHaveAccessibleName('100 FULL');
    const name = dot.locator('text.name');
    if (whole) {
      await expect(name).toHaveText(subscription);
      await expect(name).toHaveAttribute('textLength', '58');
      await expect(name).toHaveAttribute('lengthAdjust', 'spacingAndGlyphs');
    } else {
      await expect(name).toHaveText(/^GitHub.*…$/);
      await expect(name).not.toHaveAttribute('textLength');
    }
    // The drawn box: WebKit's getComputedTextLength leaves textLength out.
    expect(await name.evaluate(node => node.getBBox().x + node.getBBox().width)).toBeLessThanOrEqual(63.5);
    await dot.screenshot({ path: testInfo.outputPath('refill-name.png') });
  });
}

test('#3798 a model window that restarts lights its cells and leaves the effort on the display', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: false } });
  const data = readings();
  const windows = data.projection.rows[0].accounts[0].windows;
  const five = windows.find(window => window.id === 'five'), model = windows.find(window => window.id === 'extra');
  five.remainingPercent = 20;
  model.remainingPercent = 40;
  const show = async () => expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await show();
  await page.locator('[data-role=te-subscription]').first().press('Enter');
  const bar = page.locator('[data-reading$=":extra"] .te-bar');
  await expect(bar.locator('.lit')).toHaveCount(5);
  const dot = page.locator('.te-dot');
  await expect(dot).toHaveAccessibleName(/Alpha M$/);
  const effort = await dot.innerHTML();
  await holdRefill(page);
  model.remainingPercent = 100;
  model.resetsAt = '2026-11-04T17:00:00Z';
  await show();
  const cells = await bar.locator('i').evaluateAll(nodes => nodes.flatMap((node, index) =>
    node.getAnimations().map(animation => [index, animation.effect.getTiming().delay])));
  expect(cells).toEqual(Array.from({ length: 7 }, (_, index) => [5 + index, index * 30]));
  await expect(page.locator('[data-reading$=":five"]')).toHaveAttribute('data-remaining', '20');
  await expect(dot).toHaveAccessibleName(/Alpha M$/);
  expect(await dot.innerHTML()).toBe(effort);
});

// The Mac capture of the refill, played here: its data, motion settings, waits and the step before the picture. A hosted
// Mac runs with Reduce Motion on, which the page follows unless the settings say that motion was chosen (teMotionOff).
// scripts/tests/design-captures-plan.test.mjs holds the capture harness to the same settings and expressions.
for (const [theme, locale, scene] of ['day', 'night'].flatMap(theme =>
  [[theme, 'en', 'refill'], [theme, 'zh-CN', 'refill'], [theme, 'en', 'refill-long-name']])) {
  test(`#3798 the capture scene ${scene} shows FULL on a Mac with Reduce Motion, ${theme} ${locale}`, async ({ page }) => {
    const tool = scene === 'refill' ? null : { id: 'copilot', name: { en: 'GitHub Copilot', zh: 'GitHub Copilot' } };
    const shown = expression => expect.poll(() => page.evaluate(expression), { message: expression }).toBe(true);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const { receive } = await open(page, theme, { appearance: { ...appearance, theme, locale, reduceMotion: false, teMotionOff: true } });
    const show = async name => expect(await receive('display', { data: teEdgeFixture(name, now.toISOString(), tool) })).toBe(true);
    expect(await receive('seen', { ids: [] })).toBe(true);
    await show(scene);
    await page.locator('[data-role=te-subscription]').first().press('Enter');
    await shown(`document.querySelector('[data-remaining="7"] .te-bar .lit') !== null`);
    await holdRefill(page);
    await show(scene.replace('refill', 'refilled'));
    const full = `document.querySelector('.te-dot svg text[y="56"]')?.textContent === 'FULL'`;
    await shown(full);
    if (tool) await shown(`document.querySelector('.te-dot svg text.name')?.textContent === 'GitHub Copilot'`);
    // Before the picture every other finite animation ends; the held display and cells stay.
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.allSettled(document.getAnimations().filter(animation => animation.playState !== 'paused' &&
        Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished));
    });
    await shown(full);
  });
}

test('TE-INT-018 rolls in both directions and replaces on context changes', async ({ page }) => {
  const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: false } });
  const data = readings();
  const [codex] = data.projection.rows;
  codex.accounts[0].windows = codex.accounts[0].windows.slice(0, 2);
  data.projection.rows = [codex];
  const reading = page.locator('[data-role=quota-value] [data-role=reading-number]').first();
  await page.evaluate(() => {
    window.readingMotions = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (this.matches('[data-role=reading-number]')) window.readingMotions.push({ frames, duration: options.duration });
      return animate.call(this, frames, options);
    };
  });
  const windowReading = data.projection.rows[0].accounts[0].windows[0];
  const show = async (remaining, text) => {
    windowReading.remainingPercent = remaining;
    expect(await receive('display', { data })).toBe(true);
    await expect(reading).toHaveText(text);
    return page.evaluate(() => window.readingMotions.splice(0));
  };
  const starts = (motions) => motions.map(({ frames, duration }) => [frames[0].transform, duration]);
  expect(await show(79, '79%')).toEqual([]);
  expect(starts(await show(84, '84%'))).toEqual([['translateY(6px)', 150]]);
  expect(starts(await show(76, '76%'))).toEqual([['translateY(-6px)', 150]]);
  windowReading.resetsAt = '2026-11-05T13:00:00Z';
  expect(await show(100, '100%')).toEqual([]);
  codex.state = 'failed';
  codex.accounts[0].valueState = 'none';
  expect(await receive('display', { data })).toBe(true);
  await expect(reading).toHaveCount(0);
  expect(await page.evaluate(() => window.readingMotions.splice(0))).toEqual([]);
  codex.state = 'fresh';
  codex.accounts[0].valueState = 'current';
  expect(await show(93, '93%')).toEqual([]);
  expect(await receive('appearance', { ...appearance, reduceMotion: false, showUsedPercent: true })).toBe(true);
  expect(await page.evaluate(() => window.readingMotions.splice(0))).toEqual([]);
});

for (const finish of ['silver', 'black']) for (const locale of ['en', 'zh-CN']) {
  test(`TE-D26-128 borrows the fallback conclusion for the knob hint (${finish}, ${locale})`, async ({ page }) => {
    test.setTimeout(90_000);
    const theme = finish === 'silver' ? 'day' : 'night';
    const deckAppearance = { ...appearance, theme, locale };
    const { receive } = await open(page, theme, { appearance: deckAppearance });
    const english = locale === 'en';
    const previewHeading = english ? /^Preview / : /^预演 /;
    expect(await receive('display', { data: withEffortComparisons(readings()) })).toBe(true);
    const level = page.locator('[data-act="effort:low"]');
    const dial = page.locator('[data-role=te-dial]');
    const lower = page.locator('.te-lower');
    const conclusion = lower.locator('.te-quota-conclusion');
    const hint = conclusion.locator('[data-role=te-knob-hint]');
    const anyHint = page.locator('[data-role=te-knob-hint]');
    const original = await conclusion.textContent();
    expect(await page.locator('.te-deck').evaluate(deck =>
      [window.innerWidth, window.innerHeight, deck.offsetWidth, deck.offsetHeight]
    )).toEqual([580, 528, 580, 528]);
    await expect(level).toBeEnabled();

    await level.hover();
    await expect(hint).toHaveCount(0);
    await expect(hint).toHaveText(english ? 'L · Low · click to preview' : /^L · .+ · 点一下预演$/);
    const box = await hint.boundingBox();
    const lowerBox = await lower.boundingBox();
    expect(box.x - lowerBox.x).toBeCloseTo(30);
    expect(box.y - lowerBox.y).toBeCloseTo(7);
    await expect(conclusion).toHaveCSS('color', 'rgba(0, 0, 0, 0)');
    await expect(hint).toHaveCSS('font-size', '11px');
    await expect(hint).toHaveCSS('font-weight', '500');
    await expect(hint).toHaveCSS('color', 'rgb(240, 240, 236)');
    await expect(level).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(page.locator('[data-role=te-detent][data-effort=low]')).toHaveCSS('fill', finish === 'silver' ? 'rgb(28, 29, 31)' : 'rgb(242, 242, 238)');
    await expect(level).toHaveAttribute('aria-description', english ? 'L · Low · click to preview' : /^L · .+ · 点一下预演$/);

    await page.mouse.move(300, 300);
    await expect(hint).toHaveCount(0, { timeout: 250 });
    await expect(conclusion).toHaveText(original);
    await dial.hover();
    await expect(hint).toContainText(english ? 'Turn the edge' : '沿旋钮边缘转');
    await page.mouse.down();
    await expect(hint).toHaveCount(0, { timeout: 250 });
    await expect(conclusion).toHaveText(original);
    await page.mouse.up();

    await level.hover();
    await expect(hint).toBeVisible();
    const animation = await hint.evaluate(node => {
      const effect = node.getAnimations()[0].effect;
      return { duration: effect.getTiming().duration, offsets: effect.getKeyframes().map(frame => frame.computedOffset) };
    });
    expect(animation).toEqual({ duration: 3000, offsets: [0, 0.03, 0.97, 1] });
    await expect(hint).toHaveCount(0, { timeout: 8000 });
    await expect(conclusion).toHaveText(original);
    await level.click();
    await expect(page.getByRole('heading', { name: previewHeading })).toBeVisible();
    const withoutHint = async target => {
      await target.hover();
      await page.waitForTimeout(400);
      await expect(anyHint).toHaveCount(0);
    };
    await withoutHint(dial);
    await page.mouse.down();
    try {
      await expect(page.getByRole('heading', { name: previewHeading })).toHaveCount(0);
      await page.waitForTimeout(400);
      await expect(anyHint).toHaveCount(0);
    } finally {
      await page.mouse.up();
    }
    await page.keyboard.press('Escape');

    const tape = page.locator('[data-role=quota-tape]');
    await tape.hover();
    await page.mouse.wheel(0, 80);
    await expect(page.locator('.te-tape-preview')).toBeVisible();
    await withoutHint(level);
    await page.locator('[data-act=tape-now]').click();

    const alerts = page.locator('[data-role=te-alert]');
    await alerts.click();
    await expect(alerts).toHaveAttribute('aria-pressed', 'true');
    await withoutHint(level);
    await alerts.click();

    await page.locator('[data-act=page3]').click();
    const modelNote = lower.locator('.te-compare-head small');
    const noteBox = await modelNote.boundingBox();
    await level.hover();
    await expect(anyHint).toBeVisible();
    expect(await modelNote.boundingBox()).toEqual(noteBox);
    await expect(modelNote).toHaveCSS('opacity', '1');
    expect(await receive('appearance', { ...deckAppearance, teTour: true })).toBe(true);
    await expect(page.locator('.te-deck[data-tour-step]')).toBeVisible();
    await expect(anyHint).toHaveCount(0);

    expect(await receive('appearance', { ...deckAppearance, teTour: false })).toBe(true);
    await page.locator('[data-act=page0]').click();
    const data = withEffortComparisons(readings());
    const reset = new Date(+now + 3_600_000).toISOString();
    data.details.resetEvents = [{ version: 1, id: 'hint-reason', rowId: 'codex', provider: 'openai', status: 'announced',
      kind: 'direct_reset', planIds: [data.projection.rows[0].accounts[0].plan.id], publishedAt: now.toISOString(),
      expiresAt: new Date(+now + 7_200_000).toISOString(), schedule: { from: reset, through: reset, precision: 'deadline' },
      source: { kind: 'publication', publicationId: data.details.publication.publicationId } }];
    expect(await receive('display', { data })).toBe(true);
    await page.locator('[data-act=tape-note]').first().press('Enter');
    const reason = lower.locator('.te-tape-note');
    await expect(reason).toContainText('Codex');
    await withoutHint(level);
    await expect(reason).toContainText('Codex');
  });
}

test.describe('#2086 Deck Quota layout', () => {
  test.use({ deviceScaleFactor: 2, timezoneId: 'UTC' });

  test('single quota packs weekly, 5-hour and both usage rows on the signed grid', async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale: 'zh-CN', reduceMotion: true } });
    const data = quotaHomeDesignFixture();
    const { accounts: [account] } = data.projection.rows[0];
    account.windows.length = 2;
    account.plan.name = { en: 'Pro 200', zh: 'Pro 200' };
    data.history.subscriptions[0].usage.today = { state: 'measured', tokens: 550_000_000, unit: 'total', estimatedUsd: 58 };
    expect(await receive('display', { data })).toBe(true);
    await page.locator('[data-role=te-subscription]').first().press('Enter');
    const glass = page.locator('.te-screen');
    if (process.env.DECK_LAYOUT_CAPTURE_DIR) await glass.screenshot({ path: process.env.DECK_LAYOUT_CAPTURE_DIR + '/quota-single.png' });
    const title = glass.locator('.te-screen-title b');
    const rows = glass.getByRole('row');
    await expect(rows.getByRole('rowheader').locator('b')).toHaveText(['5 小时', '周', '今天', '7天']);
    const grid = await rows.evaluateAll(nodes => nodes.map(row => {
      const glass = row.closest('.te-top').getBoundingClientRect();
      return Array.from(row.children, cell => [cell.getBoundingClientRect().x - glass.x, cell.getBoundingClientRect().y - glass.y]);
    }));
    expect(grid).toEqual([40, 88, 136, 184].map(y => [[30, y], [150, y], [246, y]]));
    const origin = await glass.locator('.te-top').boundingBox();
    expect((await title.boundingBox()).x - origin.x).toBe(30);
    await expect(rows.nth(2).getByRole('rowheader').locator('small')).toHaveText('用量');
    await expect(rows.nth(2).getByRole('cell').first().locator('b')).toHaveText('550M');
    await expect(rows.nth(2).getByRole('cell').first().locator('small')).toHaveText('≈$58');
    await expect(glass.locator('.te-home-plan')).toHaveText('Pro 200');
    await expect(glass.locator('.te-home-plan')).toHaveCSS('font-size', '11px');
    account.windows[0].resetsAt = '2026-11-07T12:00:00Z';
    account.windows[1].resetsAt = '2026-11-08T12:00:00Z';
    data.details.forecasts = [{ source: 'codex', subscriptionRef: account.subscriptionRef, windowId: 'week',
      runsOutAt: '2026-11-06T08:00:00Z', pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
    expect(await receive('display', { data })).toBe(true);
    const conclusion = glass.locator('.te-quota-conclusion');
    await expect(conclusion).toHaveText('按当前速度，每周额度约 周五 08:00 用完');
    const marker = conclusion.locator('.te-tape-event-mark');
    const copy = conclusion.locator('[data-role=deck-run-out]');
    expect((await marker.boundingBox()).x - origin.x).toBe(30);
    // #3192: the pace opens the line where the sentence stood, and the sentence follows it.
    const lead = await conclusion.locator('[data-role=pace-lead]').boundingBox();
    expect(lead.x - origin.x).toBe(46);
    expect(Math.abs((await copy.boundingBox()).x - (lead.x + lead.width))).toBeLessThan(1);
    await expect(conclusion.locator('small')).toHaveCSS('font-weight', '500');

    const selected = { ...shell, range: '7d', scope: account.subscriptionRef, scopeRevision: 1 };
    expect(await receive('shell', { ...selected, refreshing: true })).toBe(true);
    await expect(glass.locator('.te-home-plan')).toHaveText('正在读取额度…');
    expect(await receive('shell', { ...selected, refreshing: false })).toBe(true);
    await expect(glass.locator('.te-home-plan')).toHaveText('Pro 200');

    account.windows.shift();
    expect(await receive('display', { data })).toBe(true);
    await expect(rows.getByRole('rowheader').locator('b')).toHaveText(['周', '今天', '7天']);
    expect(await rows.evaluateAll(nodes => nodes.map(row => row.offsetTop))).toEqual([40, 88, 136]);
    data.details.subscriptions.push({ subscriptionRef: account.subscriptionRef, credits: null, resetCounts: [], today: [],
      resetCards: { state: 'complete', count: 1, truncated: false, sources: [],
        items: [{ id: '1'.padStart(64, '0'), expiresAt: '2026-11-04T15:00:00Z' }] } });
    expect(await receive('display', { data })).toBe(true);
    await expect(rows.getByRole('rowheader').locator('b')).toHaveText(['周', '可重置', '今天', '7天']);
    await expect(rows.nth(1).getByRole('cell').first()).toHaveText('1 次');
  });

  test('#3543 Chinese Quota All spells out the named countdown when the whole line fits', async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale: 'zh-CN', reduceMotion: true } });
    const data = quotaHomeDesignFixture();
    const windows = data.projection.rows[0].accounts[0].windows;
    const reset = new Date(now.valueOf() + 2 * 3_600_000).toISOString();
    windows[0].resetsAt = reset;
    Object.assign(windows[2], { remainingPercent: 0, resetsAt: reset });
    expect(await receive('display', { data })).toBe(true);
    const codex = page.locator('.te-quota-home-row').filter({ hasText: 'Codex' });
    const line = codex.locator('.te-home-usage-value .te-label-reset');
    await page.evaluate(() => document.fonts.ready);
    await expect(codex.locator('.te-home-quota-cell').first().locator('small')).toHaveText('2 小时后');
    await expect(line).toHaveText('专项模型 · 2 小时后');
    await expect(line.locator('.te-label-name')).toHaveText('专项模型');
    expect(await cutLines(line)).toEqual([]);
    expect(await cutLines(line.locator(':scope > span'))).toEqual([]);
  });

  test('fourth overview column replaces usage only for the strictly most used extra window or an exhausted extra', async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale: 'zh-CN', reduceMotion: true } });
    const data = quotaHomeDesignFixture();
    const [codex, zcode] = data.projection.rows;
    zcode.name = { en: 'ZCode', zh: 'ZCode' };
    const main = zcode.accounts[0].windows[1];
    zcode.accounts[0].windows.push({ ...main, id: 'mcp', poolKey: 'mcp', remainingPercent: 0,
      label: { en: 'MCP', zh: 'MCP' }, resetsAt: '2026-11-08T08:00:00Z' });
    codex.accounts[0].windows[2].remainingPercent = 90;
    expect(await receive('display', { data })).toBe(true);
    const glass = page.locator('.te-screen');
    if (process.env.DECK_LAYOUT_CAPTURE_DIR) await glass.screenshot({ path: process.env.DECK_LAYOUT_CAPTURE_DIR + '/quota-all.png' });
    await expect(glass.locator('[data-role=quota-home-usage-header]')).toHaveText('用量 · 7天');
    const labelColumns = await glass.locator('.te-quota-home-labels small').evaluateAll(columns => {
      const x = columns[0].closest('.te-top').getBoundingClientRect().x;
      return columns.map(column => column.getBoundingClientRect().x - x);
    });
    expect(labelColumns).toEqual([150, 246, 342]);
    const fourth = name => glass.getByRole('row').filter({ hasText: name }).getByRole('cell').nth(2);
    await expect(fourth('ZCode').locator('[data-role=reading-number]')).toHaveText('用完');
    await expect(fourth('ZCode').locator('.te-bar i')).toHaveCount(12);
    await expect(fourth('ZCode').locator('.te-bar i.lit')).toHaveCount(0);
    const mcp = fourth('ZCode').locator('.te-label-name');
    await expect(mcp).toHaveText('MCP');
    await page.evaluate(() => document.fonts.ready);
    expect(await mcp.evaluate(node => node.clientWidth)).toBeGreaterThan(0);
    expect(await cutLines(mcp)).toEqual([]);
    await expect(fourth('ZCode')).toContainText('MCP · 3天20时后');
    const line = fourth('ZCode').locator('.te-label-reset');
    await expect(line).toHaveAttribute('title', 'MCP · 3 天 20 小时后恢复');
    expect(await cutLines(line.locator('.te-label-time'))).toEqual([]);
    expect(await line.evaluate(node => node.querySelector('.te-label-time').getBoundingClientRect().right <= node.getBoundingClientRect().right)).toBe(true);
    await expect(fourth('Codex')).toHaveAttribute('data-role', 'quota-home-usage');
    const extra = zcode.accounts[0].windows[2];
    extra.remainingPercent = main.remainingPercent;
    expect(await receive('display', { data })).toBe(true);
    await expect(fourth('ZCode')).toHaveAttribute('data-role', 'quota-home-usage');
    extra.remainingPercent -= 1;
    expect(await receive('display', { data })).toBe(true);
    await expect(fourth('ZCode')).toContainText('MCP');
  });
});

// #2501 design review, items 1 and 2.
test.describe('#2501 Quota All: the usage period and a used-up extra window', () => {
  test.use({ timezoneId: 'UTC' });
  test('the fourth heading names the period in all three ranges and both languages', async ({ page }) => {
    const { receive } = await open(page);
    expect(await receive('display', { data: quotaHomeDesignFixture() })).toBe(true);
    const header = page.locator('[data-role=quota-home-usage-header]');
    for (const [locale, names] of [['en', ['Usage · Today', 'Usage · 7 days', 'Usage · 30 days']], ['zh-CN', ['用量 · 今天', '用量 · 7天', '用量 · 30天']]]) {
      expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
      for (const [lever, name] of names.entries()) {
        await page.locator('[data-role=te-range-key]').nth(lever).click();
        await expect(header).toHaveText(name);
        expect(await header.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
      }
    }
  });

  for (const left of [0, 45]) {
    test(`an extra window with ${left} % left reads the same on All and on the subscription's own page`, async ({ page }) => {
      const { receive } = await open(page);
      const data = quotaHomeDesignFixture();
      const [five, week, extra] = data.projection.rows[0].accounts[0].windows;
      five.remainingPercent = 79;
      week.remainingPercent = 64;
      extra.remainingPercent = left;
      expect(await receive('display', { data })).toBe(true);
      for (const [locale, used] of [['en', 'Used'], ['zh-CN', '用完']]) {
        expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
        await page.locator('[data-role=te-all]').click();
        const read = async value => [await value.locator('[data-role=reading-number]').textContent(), await value.locator('.te-bar i.lit').count()];
        const overview = await read(page.getByRole('row').filter({ hasText: 'Codex' }).getByRole('cell').nth(2));
        await page.locator('[data-role=te-subscription]').first().click();
        const own = await read(page.locator('.te-home-window-row').filter({ hasText: extra.label[locale === 'en' ? 'en' : 'zh'] }));
        expect(overview).toEqual(own);
        expect(overview[0]).toBe(left ? left + '%' : used);
        expect(overview[1] > 0).toBe(left > 0);
      }
    });
  }
});

test.describe('#2087 Deck page details', () => {
  test.use({ deviceScaleFactor: 2, timezoneId: 'UTC' });
  const capture = (page, name) => process.env.DECK_PAGE_CAPTURE_DIR ?
    page.locator('.te-screen').screenshot({ path: process.env.DECK_PAGE_CAPTURE_DIR + '/' + name + '.png' }) : undefined;

  test('the lower section starts at glass y 236 with few or many rows', async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true } });
    const data = quotaHomeDesignFixture();
    for (const count of [4, 1]) {
      expect(await receive('display', { data: { ...data, projection: { ...data.projection, rows: data.projection.rows.slice(0, count) } } })).toBe(true);
      for (const id of [0, 1, 2, 3]) {
        await page.locator(`[data-role=te-page-key][data-act=page${id}]`).click();
        const top = await page.locator('.te-top').boundingBox();
        const lower = await page.locator('.te-lower').boundingBox();
        expect.soft(lower.y - top.y, 'page ' + id).toBe(236);
        expect.soft(lower.y + lower.height - top.y, 'page ' + id + ' glass bottom').toBe(352);
      }
    }
  });

  // Usage and Where data for the quota fixture: every subscription measured, six sessions in six projects.
  const gridFixture = () => {
    const data = quotaHomeDesignFixture();
    const at = '2026-11-04T11:59:00Z';
    const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
    const none = { tokens: tokens(0), costUsd: null, costState: 'unpriced', count: 0, share: 0 };
    const refs = data.projection.rows.map(row => row.accounts[0].subscriptionRef);
    const sources = data.projection.rows.map(row => row.id);
    const [alpha, bravo] = data.details.publication.models.map(model => model.id);
    const sessions = Array.from({ length: 6 }, (_, index) => ({ projectRef: 'p' + index, projectKind: 'repo', projectState: 'named',
      projectLabel: 'Project ' + index, title: null, model: index % 2 ? bravo : alpha, effort: 'medium', modelApprox: false, costUsd: null,
      costState: 'unpriced', firstObservedAt: '2026-11-04T11:40:00Z', lastObservedAt: at, running: index === 0, share: .1,
      sessionRef: '00000000000000d' + index, source: sources[index % 4], subscriptionRef: refs[index % 4], tokens: tokens(6_000 - index * 1_000 + 500) }));
    const range = { tokens: tokens(10_000_000), costUsd: null, costState: 'unpriced', projectCount: 6, sessionCount: 6, sessions,
      projects: sessions.map(session => ({ ref: session.projectRef, label: session.projectLabel, kind: 'repo', tokens: session.tokens, share: .1,
        sessions: 1, running: false, firstObservedAt: session.firstObservedAt, lastObservedAt: at, model: session.model, modelApprox: false,
        effort: 'medium', costUsd: null, costState: 'unpriced', sources: [session.source], subscriptionRefs: [session.subscriptionRef] })),
      otherProjects: none, otherSessions: none, backgroundReview: null,
      bindings: refs.map((subscriptionRef, index) => ({ source: sources[index], state: 'bound', subscriptionRef, sessions: 1,
        pricedTokens: (index + 1) * 1e6, tokens: tokens((index + 1) * 1e6), costUsd: index + 1 })),
      subscriptionProjects: refs.map((subscriptionRef, index) => ({ subscriptionRef, sessionCount: 1, otherProjects: 0,
        projects: [{ kind: 'repo', label: 'Project ' + index, sessions: 1, tokens: 1_000 }],
        models: [{ model: alpha, tokens: (index + 1) * 1e6, effort: 'medium', lastObservedAt: at }] })) };
    const models = refs.map((_, index) => ({ model: alpha, source: sources[index], pricedTokens: (index + 1) * 1e6, unpricedTokens: 0, estimatedUsd: index + 1 }));
    data.history.subscriptions = refs.map((subscriptionRef, index) => ({ ...data.history.subscriptions[Math.min(index, 1)], subscriptionRef,
      sources: [{ ...data.history.subscriptions[0].sources[0], source: sources[index] }] }));
    data.history.usage = { measure: 'total-tokens', today: range, recent7d: range, recent30d: range };
    data.history.cost = { basis: 'api-list-price', currency: 'USD', pricesAsOf: null, models: { today: models, recent7d: models, recent30d: models },
      hourly: [], daily: refs.map((_, index) => ({ at: '2026-11-04', source: sources[index], pricedTokens: (index + 1) * 1e6, unpricedTokens: 0, estimatedUsd: index + 1 })) };
    return data;
  };
  // Every text on the glass: where it starts, its baseline and its type, from the glass's top left corner.
  const glassText = page => page.locator('.te-screen').evaluate(screen => {
    const origin = screen.querySelector(':scope > .te-top').getBoundingClientRect(), texts = [];
    const walker = document.createTreeWalker(screen, NodeFilter.SHOW_TEXT), nodes = [];
    while (walker.nextNode()) if (walker.currentNode.textContent.trim()) nodes.push(walker.currentNode);
    for (const node of nodes) {
      const range = document.createRange(); range.selectNodeContents(node);
      const box = range.getBoundingClientRect(), style = getComputedStyle(node.parentElement);
      if (!box.width) continue;
      const probe = document.createElement('span');
      probe.style.cssText = 'display:inline-block!important;position:static!important;width:0!important;height:0!important;margin:0!important';
      node.before(probe);
      const baseline = probe.getBoundingClientRect().bottom - origin.y;
      probe.remove();
      texts.push({ text: node.textContent.trim(), x: box.x - origin.x, right: box.right - origin.x, baseline, type: parseFloat(style.fontSize) + '/' + style.fontWeight,
        lower: !!node.parentElement.closest('.te-lower'), title: !!node.parentElement.closest('.te-screen-title b'),
        badge: !!node.parentElement.closest('.te-badge'), tape: !!node.parentElement.closest('.te-time'),
        heading: !!node.parentElement.closest('h2'), opens: !node.previousSibling && !node.parentElement.matches('sup') && !node.parentElement.closest('.te-unlisted, .te-home-usage-detail button') });
    }
    return texts;
  });
  const near = (value, wanted) => wanted.some(number => Math.abs(value - number) <= .5);

  for (const locale of ['en', 'zh-CN']) {
    test(`Quota, Usage and Where stand on one grid with four type styles in ${locale}`, async ({ page }) => {
      const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true, showProjectNames: true }, shell: { ...shell, range: '7d' } });
      expect(await receive('display', { data: gridFixture() })).toBe(true);
      const settled = () => page.evaluate(() => Promise.all(document.getAnimations()
        .filter(animation => animation.effect.getTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => undefined))));
      const headers = [];
      for (const id of [0, 1, 2]) for (const scope of ['all', 'one']) {
        const at = ['quota', 'usage', 'where'][id] + ' ' + scope;
        await page.locator(`[data-role=te-page-key][data-act=page${id}]`).press('Enter');
        await (scope === 'all' ? page.locator('[data-role=te-all]') : page.locator('[data-role=te-subscription]').first()).press('Enter');
        await settled();
        const texts = await glassText(page);
        const title = texts.find(text => text.title);
        expect.soft([Math.round(title.x), Math.round(title.baseline), title.type], at + ' title').toEqual([30, 24, '11/700']);
        // Four styles: the title's own, and three for everything else (the "!" and "?" plates are marks).
        expect.soft([...new Set(texts.filter(text => !text.title && !text.badge).map(text => text.type))].filter(type => !['19/600', '14/700', '11/500'].includes(type)), at + ' type').toEqual([]);

        // Rows: 48 high from y 40; text starts on a column and stands on + 20 or + 42; rules run from 30 to 442 under each row.
        const rows = page.locator('.te-screen > .te-top').locator('.te-quota-home-row, .te-home-window-row, .te-usage-row, .te-where-session');
        expect(await rows.count(), at).toBeGreaterThan(0);
        const boxes = await rows.evaluateAll(nodes => nodes.map(node => {
          const origin = node.closest('.te-top').getBoundingClientRect(), own = node.getBoundingClientRect(), rule = getComputedStyle(node, '::after');
          return [own.y - origin.y, own.height, own.x - origin.x + parseFloat(rule.left), parseFloat(rule.width), parseFloat(rule.top), rule.backgroundColor];
        }));
        expect.soft(boxes, at + ' rows').toEqual(boxes.map((_, index) => [40 + 48 * index, 48, 30, 412, 48, 'rgb(34, 34, 33)']));
        const upper = texts.filter(text => !text.lower && !text.title && !text.badge && text.baseline > 40 && text.baseline < 232);
        expect.soft(upper.filter(text => ![20, 42].some(line => near((text.baseline - 40) % 48, [line]))), at + ' baselines').toEqual([]);
        expect.soft(upper.filter(text => text.opens && !near(text.x, [30, 150, 246, 342])).map(text => [text.text, text.x]), at + ' columns').toEqual([]);
        // A plan that does not fit beside the last column's name wraps out of the one-line header and is not drawn.
        const labels = texts.filter(text => !text.lower && !text.title && near(text.baseline, [24]) && !text.text.includes('/') && Math.abs(text.right - 442) > 1);
        // The plan of one subscription stands alone beside the row range. It names no column.
        if (labels.length > 1) headers.push(labels.map(text => Math.round(text.x)));
        const marks = await rows.locator('.te-vendor').evaluateAll(nodes => nodes.map(node => {
          const origin = node.closest('.te-top').getBoundingClientRect(), box = node.getBoundingClientRect();
          return box.x + box.width / 2 - origin.x;
        }));
        expect.soft(marks.length, at + ' marks').toBe(scope === 'all' ? boxes.length : 0);
        expect.soft(marks.filter(center => Math.abs(center - 15) > .5), at + ' marks at 8').toEqual([]);

        // The lower area: the page's answer on 253 in 14/700, the last line on 344, nothing past the right edge.
        const lower = texts.filter(text => text.lower);
        const answer = lower.filter(text => text.heading);
        expect.soft(answer.filter(text => !near(text.baseline, [253])), at + ' first line').toEqual([]);
        expect.soft(answer[0].type, at + ' first line').toBe('14/700');
        const last = Math.max(...lower.map(text => text.baseline));
        if (scope === 'all') expect.soft(near(last, [344]), at + ' last line ' + last).toBe(true);
        else expect.soft(last, at + ' last line').toBeLessThanOrEqual(344.5);
        expect.soft(texts.filter(text => text.right > 442.5).map(text => text.text), at + ' right edge').toEqual([]);

        // No system scroll bar, also where the content is longer than the glass.
        const bars = await page.locator('.te-screen').evaluate(screen => [screen, ...screen.querySelectorAll('*')]
          .filter(node => ['auto', 'scroll'].includes(getComputedStyle(node).overflowY))
          .filter(node => getComputedStyle(node, '::-webkit-scrollbar').display !== 'none' || node.offsetWidth !== node.clientWidth).map(node => node.className));
        expect.soft(bars, at + ' scroll bars').toEqual([]);
      }
      // Quota, Usage and Where name the same three columns.
      expect(headers.length).toBeGreaterThanOrEqual(5);
      for (const header of headers) expect.soft(header).toEqual([150, 246, 342]);
    });
  }

  test('Usage says each row\'s share and the lower area sums what it leaves out', async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale: 'zh-CN', reduceMotion: true, showProjectNames: true }, shell: { ...shell, range: '7d' } });
    const data = gridFixture();
    expect(await receive('display', { data })).toBe(true);
    await page.locator('[data-role=te-page-key][data-act=page1]').press('Enter');
    const rows = page.locator('[data-role=te-usage-rows] .te-usage-row');
    await expect(rows.locator('.te-usage-caption')).toHaveText(['占 10%', '占 20%', '占 30%', '占 40%']);
    expect(await rows.evaluateAll(nodes => nodes.map(row => row.querySelectorAll('.te-bar .lit').length))).toEqual([1, 2, 4, 5]);
    await expect(page.locator('[data-role=te-usage-rows]')).not.toContainText('7天');
    await expect(page.locator('[data-role=te-usage-chart] h2')).toHaveText('7天 10M token ≈$10 估算');
    await page.locator('[data-role=te-page-key][data-act=page2]').press('Enter');
    const projects = page.locator('[data-role=te-where-projects]');
    await expect(projects.locator('h2')).toHaveText('7天 6 个会话 · 6 个项目 运行中的 1 个排在前面');
    await expect(projects.locator('li')).toHaveCount(5);
    await expect(projects.locator('li').last()).toHaveText(/^其余 2 个项目2 个会话\s+4K$/);
    // The engine's own count of projects it left out is added; their unread sessions and tokens are not guessed.
    data.history.usage.recent7d.otherProjects = { ...data.history.usage.recent7d.otherProjects, count: 3 };
    expect(await receive('display', { data })).toBe(true);
    await expect(projects.locator('h2')).toContainText('9 个项目');
    await expect(projects.locator('li').last()).toHaveText('其余 5 个项目');
  });

  for (const [locale, all, waiting, names] of [
    ['zh-CN', '全部', 'Codex 等你同意', ['用量', '去向', '模型']],
    ['en', 'All', 'Codex waiting for consent', ['Usage', 'Where', 'Models']],
  ]) {
    test(`waiting titles and disclosure follow the page in ${locale}`, async ({ page }) => {
      const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
      expect(await receive('detected', { tools: [{ id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'] }] })).toBe(true);
      const title = page.locator('.te-screen-title b');
      expect(await page.locator('.te-screen > .te-lower').evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(0);
      await page.keyboard.press('1');
      const quotaCard = await page.locator('.te-consent').textContent();
      const quotaHeading = await page.locator('[data-role=consent-title]').innerText();
      await page.keyboard.press('Escape');
      for (const [index, name] of names.entries()) {
        await page.locator(`[data-role=te-page-key][data-act=page${index + 1}]`).click();
        expect.soft(await title.textContent()).toBe(name + ' · ' + all);
        await page.keyboard.press('1');
        await capture(page, ['usage', 'where', 'models'][index] + '-' + (locale === 'en' ? 'en' : 'zh'));
        expect.soft(await title.textContent()).toBe(name + ' · ' + waiting);
        await expect.soft(page.locator('[data-role=consent-title]')).toHaveText(quotaHeading);
        await expect.soft(page.locator('.te-consent')).toHaveText(quotaCard);
        await page.keyboard.press('Escape');
      }
    });

    test(`Deck help stays open across a new reading in ${locale}`, async ({ page }) => {
      const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
      const data = readings();
      expect(await receive('display', { data })).toBe(true);
      // The native Quota Bar Help command sends this synthetic key to the Deck.
      await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Alt' })));
      const help = page.locator('dialog.te-keyboard-help[open]');
      await expect(help.locator('h2')).toHaveText(locale === 'en' ? 'Keyboard shortcuts' : '按键说明');

      data.projection.rows[0].accounts[0].windows[0].remainingPercent = 65;
      expect(await receive('display', { data })).toBe(true);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await expect(help).toBeVisible();
      await expect(help.getByRole('button')).toBeFocused();
    });

    test(`key help fits inside the main glass in ${locale}`, async ({ page }) => {
      await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
      await page.keyboard.press('?');
      const help = page.getByRole('dialog');
      const bounds = await page.locator('.te-top').boundingBox();
      const bottom = await page.locator('.te-lower').boundingBox();
      const box = await help.boundingBox();
      expect.soft(box.y - bounds.y).toBeGreaterThanOrEqual(8);
      expect.soft(bottom.y + bottom.height - box.y - box.height).toBeGreaterThanOrEqual(8);
      expect.soft(box.x).toBeGreaterThanOrEqual(bounds.x + 8);
      expect.soft(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width - 8);
      expect(await help.evaluate(dialog => getComputedStyle(dialog, '::backdrop').backgroundColor)).toBe('rgba(0, 0, 0, 0)');
      await expect(help.getByRole('button')).not.toHaveCSS('cursor', 'pointer');
      await page.keyboard.press('Escape');
      await expect(help).toBeHidden();
      await page.locator('dialog').evaluate(node => { node.style.lineHeight = '44px'; });
      await page.keyboard.press('?');
      await expect(help).toHaveClass(/te-keyboard-help-columns/);
      const twoColumns = await help.boundingBox();
      expect(bottom.y + bottom.height - twoColumns.y - twoColumns.height).toBeGreaterThanOrEqual(8);
    });
  }

  for (const managed of [false, true]) {
    test(`the white consent key opens a disclosure without host actions (managed=${managed})`, async ({ page }) => {
      const { receive } = await open(page, 'day', { appearance: { ...appearance, locale: 'zh-CN', reduceMotion: true } });
      if (managed) {
        const data = readings();
        data.projection.rows = [];
        data.subscriptions = [];
        expect(await receive('seen', { ids: [] })).toBe(true);
        expect(await receive('display', { data })).toBe(true);
      }
      const tools = [{ id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'] }];
      expect(await receive('detected', { tools })).toBe(true);
      await page.keyboard.press('1');
      const card = await page.locator('.te-consent').textContent();
      await page.keyboard.press('Escape');
      const key = page.getByRole('button', { name: '先看 Codex 要读什么 ⏎', exact: true });
      for (const activate of [() => key.click(), () => key.press('Enter')]) {
        const actionCount = await page.evaluate(() => window.sent.length);
        await activate();
        await expect(page.locator('.te-consent')).toHaveText(card);
        await expect(page.locator('[data-act=consent]')).toHaveCount(managed ? 0 : 1);
        await expect(page.locator('[data-role=quota-value]')).toHaveCount(0);
        // The key itself, including a held Enter, sends neither Settings nor a grant.
        await page.keyboard.down('Enter');
        await page.keyboard.down('Enter');
        await page.keyboard.up('Enter');
        expect(await page.evaluate(start => window.sent.slice(start).filter(message => message.type === 'action'), actionCount)).toEqual([]);
        await page.keyboard.press('Escape');
      }
      if (managed) {
        const bank = [...tools, ...[['claude', 'Claude Code'], ['cursor', 'Cursor'], ['gemini', 'Gemini CLI'], ['kimi', 'Kimi']]
          .map(([id, name]) => ({ id, name, detected: true }))];
        expect(await receive('detected', { tools: bank })).toBe(true);
        await page.locator('[data-role=te-next]').click();
        const review = page.getByRole('button', { name: '先看 Kimi 要读什么 ⏎', exact: true });
        await expect(review).toBeVisible();
        await page.keyboard.press('1');
        await expect(page.locator('[data-role=consent-title]')).toContainText('Kimi');
        await page.keyboard.press('Escape');
        await review.click();
        await expect(page.locator('[data-role=consent-title]')).toContainText('Kimi');
        expect(await receive('detected', { tools: bank.slice(0, -1) })).toBe(true);
        await expect(page.locator('[data-role=consent-title]')).toHaveCount(0);
      }
    });
  }

  for (const [locale, none, unreported] of [['zh-CN', '没有记录', '不提供用量'], ['en', 'No record', 'Not reported']]) test(`no history distinguishes a vendor without usage from a supported subscription (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
    const name = row => row.name[locale === 'en' ? 'en' : 'zh'];
    // #2501: both sentences are whole where they stand.
    const whole = lines => lines.evaluateAll(nodes => nodes.map(node => node.scrollWidth - node.clientWidth));
    const data = quotaHomeDesignFixture();
    delete data.history;
    const [codexRow, , , walletRow] = data.projection.rows;
    const wallet = walletRow.accounts[0];
    const subscription = data.subscriptions.find(sub => sub.subscriptionRef === wallet.subscriptionRef);
    Object.assign(walletRow, { id: 'deepseek', vendorKey: 'deepseek', name: { en: 'DeepSeek', zh: 'DeepSeek' } });
    Object.assign(wallet, { kind: 'api', route: 'api_key_api', credits: null });
    subscription.accounts[0].tool = walletRow.id;
    expect(await receive('display', { data })).toBe(true);
    const codex = page.getByRole('row').filter({ hasText: name(codexRow) });
    const deepseek = page.getByRole('row').filter({ hasText: name(walletRow) });
    await expect.soft(codex.locator('[data-role=quota-home-usage] small')).toHaveText([none]);
    await expect.soft(deepseek.locator('[data-role=quota-home-usage] small')).toHaveText([none, unreported]);
    expect(await whole(deepseek.locator('[data-role=quota-home-usage] small')), 'All').toEqual([0, 0]);
    // #3192: the whole sentence names the tool; it does not fit the cell, so it is the cell's hover text.
    await expect(deepseek.locator('[data-role=quota-home-usage] small').nth(1))
      .toHaveAttribute('title', locale === 'en' ? 'DeepSeek does not report usage' : 'DeepSeek 不提供用量数据');
    await page.locator('[data-role=te-page-key][data-act=page1]').click();
    await expect.soft(codex.getByRole('cell').nth(1)).toHaveText(none);
    await expect(deepseek.getByRole('cell').nth(1)).toHaveText(none + unreported);
    // The vendor's own Quota page draws the same two sentences in its Today and 7 days rows.
    await page.locator('[data-role=te-page-key][data-act=page0]').click();
    await deepseek.click();
    const own = page.locator('[data-role=quota-home-single-usage] .te-home-usage-value small');
    await expect(own).toHaveText([none, unreported, none, unreported]);
    expect(await whole(own), 'own page').toEqual([0, 0, 0, 0]);
  });

  test('the Deck has no pointing-hand cursor and Esc leaves an unfocused strip alone', async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, reduceMotion: true } });
    expect(await receive('display', { data: readings() })).toBe(true);
    const pointerCount = target => target.locator('[data-role=te-deck]').evaluate(deck =>
      [deck, ...deck.querySelectorAll('*')].filter(node => getComputedStyle(node).cursor === 'pointer').length);
    for (const id of [0, 1, 2, 3]) {
      await page.locator(`[data-role=te-page-key][data-act=page${id}]`).click();
      expect(await pointerCount(page)).toBe(0);
    }
    await page.locator('[data-role=te-page-key][data-act=page0]').click();
    const tape = page.locator('.te-time[data-strip]');
    const before = await tape.innerHTML();
    const messages = await page.evaluate(() => window.sent.length);
    await page.keyboard.press('Escape');
    expect(await tape.innerHTML()).toBe(before);
    expect(await page.evaluate(() => window.sent.length)).toBe(messages);
  });

  for (const locale of ['en', 'zh-CN']) {
    test(`Usage keeps the approved 120 point name column and the full hover text in ${locale}`, async ({ page }) => {
      const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
      const data = readings();
      data.projection.rows[2].name = { en: 'GitHub Copilot', zh: 'GitHub Copilot' };
      data.projection.rows[3].name = { en: 'A very long synthetic subscription name', zh: '很长的测试订阅名字'.repeat(5) };
      expect(await receive('display', { data })).toBe(true);
      await page.locator('[data-role=te-page-key][data-act=page1]').click();
      for (const name of ['Claude Code', 'GitHub Copilot', data.projection.rows[3].name[locale === 'en' ? 'en' : 'zh']]) {
        const column = page.getByRole('rowheader').filter({ hasText: name });
        expect.soft((await column.boundingBox()).width).toBe(120);
        const label = column.locator('b');
        await expect(label).toHaveAttribute('title', name);
        await expect(label).toHaveCSS('text-overflow', 'ellipsis');
        if (name.length > 20) expect(await label.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
      }
    });
  }
});

// #2145: a readable quota does not admit independently scoped Antigravity history.
for (const locale of ['en', 'zh-CN']) {
  test(`#3295 history permission is reachable from the Deck keyboard in ${locale}`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
    const fixtures = JSON.parse(readFileSync(new URL('../../shared/provider-surfaces.json', import.meta.url)));
    expect(await receive('display', { data: fixtures['antigravity-quota-only'].display })).toBe(true);
    expect(await receive('detected', { tools: [{ id: 'antigravity', name: 'Antigravity', detected: true, historyConsentPending: true }] })).toBe(true);
    const requests = () => page.evaluate(() => window.sent.filter(m => m.action === 'historyConsent').map(m => m.key));
    const offer = page.locator('[data-act=history-consent]');
    await page.keyboard.press('1');
    for (const [index, key] of ['Meta+2', 'Meta+3', 'Meta+4'].entries()) {
      await page.keyboard.press(key);
      await expect(offer).toBeVisible();
      await expect(page.locator('.te-screen [tabindex="0"]')).toHaveCount(0);
      expect(await requests()).toHaveLength(index);
      await page.keyboard.press('Enter');
      expect(await requests()).toEqual(Array(index + 1).fill('antigravity'));
    }
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    expect(await requests()).toHaveLength(4);
  });
}

test('Antigravity unset history offers confirmation on Usage and Models', async ({ page }) => {
  const { receive } = await open(page);
  const fixtures = JSON.parse(readFileSync(new URL('../../shared/provider-surfaces.json', import.meta.url)));
  const data = fixtures['antigravity-quota-only'].display;
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('detected', { tools: [{ id: 'antigravity', name: 'Antigravity', detected: true, historyConsentPending: true }] })).toBe(true);
  await page.getByRole('button', { name: /Antigravity/ }).first().click();
  const panel = page.locator('[data-role=te-screen] > .te-lower');
  const requests = () => page.evaluate(() => window.sent.filter(m => m.action === 'historyConsent').map(m => m.key));
  const expected = [];
  for (const name of ['Usage', 'Models']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(panel.getByText('History not allowed yet', { exact: true })).toBeVisible();
    expect(await requests()).toEqual(expected);
    await panel.getByRole('button', { name: 'Allow history…', exact: true }).click();
    expected.push('antigravity');
    expect(await requests()).toEqual(expected);
  }
  // #2709: in both finishes the sentence stands 8 pt off its key, on one centre line.
  for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
    expect(await receive('appearance', { ...appearance, theme })).toBe(true);
    await expect(page.locator('[data-role=te-deck]')).toHaveAttribute('data-finish', finish);
    const [sentence, key] = await Promise.all(['p', 'button'].map(part => panel.locator('.te-focused-consent ' + part).boundingBox()));
    expect(key.x - sentence.x - sentence.width).toBeCloseTo(8, 0);
    expect(key.y + key.height / 2).toBeCloseTo(sentence.y + sentence.height / 2, 0);
  }
});

// #2709: "Allow local history in Settings" has a key that opens that tool's Settings row.
test('a history notice that names Settings opens Settings from Usage and Models', async ({ page }) => {
  const { receive } = await open(page);
  const fixtures = JSON.parse(readFileSync(new URL('../../shared/provider-surfaces.json', import.meta.url)));
  const data = fixtures['antigravity-quota-only'].display;
  const entity = { entities: 0, top: [], totalObservedOutputTokens: 0 };
  const ranking = { attribution: 'source', measure: 'observed-output-tokens', recent7d: entity, recent30d: entity };
  data.history = { version: 1, coverage: 'unavailable', dailyFrom: null, recordingSince: null, cycles: [], daily: [], hourly: [],
    sources: [], subscriptions: [], models: ranking, tools: ranking, projects: { recent7d: [], recent30d: [] },
    providerHistory: [{ tool: 'antigravity', availability: 'consent_required' }] };
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('detected', { tools: [{ id: 'antigravity', name: 'Antigravity', detected: true }] })).toBe(true);
  await page.getByRole('button', { name: /Antigravity/ }).first().click();
  const screen = page.locator('[data-role=te-screen]');
  let pressed = 0;
  for (const name of ['Usage', 'Models']) {
    await page.getByRole('button', { name, exact: true }).click();
    await screen.getByRole('button', { name: 'Subscriptions', exact: true }).click();
    pressed++;
    expect(await page.evaluate(() => window.sent.filter(m => m.action === 'openSettingsRow').map(m => m.key)))
      .toEqual(Array(pressed).fill('antigravity'));
  }
});

// #2501 design rounds 2 and 3: managed subscriptions name Settings on a line and a filled plate; otherwise the open review
// stands alone, with or without a source it can read.
for (const [locale, settings, plate] of [
  ['en', 'Waiting for consent · allow in Settings', 'Allow in Settings'],
  ['zh-CN', '等你同意 · 去设置里允许', '去设置里允许'],
]) {
  for (const [managed, known] of [[true, false], [false, false], [false, true]]) {
    test(`#2501: an open consent review says nothing untrue above it, ${managed ? 'managed' : known ? 'known source' : 'no source'} (${locale})`, async ({ page }) => {
      const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
      const data = readings();
      data.projection.rows = data.projection.rows.slice(0, 2).map(row =>
        ({ ...row, accounts: [], consent: 'unset', state: 'needs_consent' }));
      expect(await receive('display', { data })).toBe(true);
      expect(await receive('detected', { tools: [{ id: 'codex', name: 'Codex', detected: true, quotaLocations: ['saved-login'],
        ...(known ? { quotaSources: ['runtime'] } : {}) }] })).toBe(true);
      if (managed) expect(await receive('seen', { ids: [] })).toBe(true);
      for (const pageKey of ['page1', 'page0']) {
        await page.locator(`[data-role=te-page-key][data-act=${pageKey}]`).click();
        // The white key opens the review the All page offers.
        if (pageKey === 'page1') await page.locator('[data-act="consent-disclosure:codex"]').click();
        await expect(page.locator('[data-role=consent-title]')).toBeVisible();
        const line = page.locator('.te-top .te-focused-consent');
        if (managed) {
          await expect(line).toHaveText(settings);
          expect(await line.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
        } else {
          await expect(line).toHaveCount(0);
          await expect(page.locator('.te-top')).not.toContainText(locale === 'en' ? 'No readings yet' : '还没有读数');
          await expect(page.locator('.te-lower [data-primary]')).toContainText(known ?
            (locale === 'en' ? 'Allow and read' : '允许读取') : (locale === 'en' ? 'Subscriptions' : '订阅管理'));
        }
        // Exactly one scope key is pressed, and it is the waiting subscription's.
        const pressed = page.locator(':is([data-role=te-all], [data-role=te-subscription])[aria-pressed=true]');
        await expect(pressed).toHaveCount(1);
        await expect(page.locator('[data-role=te-subscription]').first()).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('[data-role=te-screen]')).not.toContainText(locale === 'en' ? 'select the key' : '按编号');
        if (managed) {
          const filled = page.locator('.te-lower button:not(.te-outline)');
          await expect(filled).toHaveText([plate]);
          await expect(filled).toHaveAttribute('data-act', 'subscriptions');
          await expect(page.locator('.te-lower [data-primary]')).toHaveCount(0);
          const sent = await page.evaluate(() => window.sent.length);
          await page.locator('[data-role=consent-title]').focus();
          await page.keyboard.press('Enter');
          expect(await page.evaluate(start => window.sent.slice(start).filter(message => message.type === 'action'), sent)).toEqual([]);
        }
      }
      await page.keyboard.press('Escape');
      await expect(page.locator('[data-role=te-all]')).toHaveAttribute('aria-pressed', 'true');
    });
  }
}

// #2501 design round 3, item 1: on a subscription's own page the overage and kept-window lines run into the empty note cell.
for (const [locale, fiveHours, kept] of [['en', '5 hours', 'No current reading'], ['zh-CN', '5 小时', '没有当前读数']]) {
  for (const [name, minutes] of [['1h', 60], ['4h 59m', 299], ['6d 23h', 6 * 1440 + 23 * 60], ['a kept window', null]]) {
    test(`#2501: the own page does not cut the line under ${name} (${locale})`, async ({ page }) => {
      const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
      const data = quotaHomeDesignFixture();
      const account = data.projection.rows[0].accounts[0], five = account.windows[0];
      account.freshUntil = '2026-11-20T00:00:00Z';
      for (const window of account.windows) window.validUntil = account.freshUntil;
      // Past its own deadline the value is kept; the week is tighter, so the row itself stays current.
      if (minutes === null) { five.validUntil = '2026-11-04T11:00:00Z'; account.windows[1].remainingPercent = 40; }
      else Object.assign(five, { full: true, remainingPercent: 0, resetsAt: new Date(now.getTime() + minutes * 60_000).toISOString() });
      expect(await receive('display', { data })).toBe(true);
      await page.locator('[data-role=te-subscription]').first().click();
      const line = page.locator('.te-home-window-row')
        .filter({ has: page.locator('.te-home-window-label b').getByText(fiveHours, { exact: true }) }).locator('.te-value > small');
      if (minutes === null) await expect(line).toHaveText(kept);
      else await expect(line).toHaveClass(/te-overage-reset/);
      expect(await line.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    });
  }
}

// #2501 design review: the 5-hour column of Quota All holds the plan's own window, not a model's that is still full.
for (const [locale, text, full] of [['en', 'PAYG · in ', 'Overage · resets in '], ['zh-CN', '按量 · ', '超额按量 · ']]) {
  for (const [name, minutes] of [['1h', 60], ['4h 59m', 299], ['6d 23h', 6 * 1440 + 23 * 60]]) {
    test(`#2501: Quota All shows the billed 5-hour window at 0 % beside a full model window, ${name} (${locale})`, async ({ page }) => {
      const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
      const data = quotaHomeDesignFixture();
      const account = data.projection.rows[0].accounts[0], five = account.windows[0];
      account.freshUntil = '2026-11-20T00:00:00Z';
      for (const window of account.windows) window.validUntil = account.freshUntil;
      Object.assign(five, { full: true, remainingPercent: 0, resetsAt: new Date(now.getTime() + minutes * 60_000).toISOString() });
      expect(await receive('display', { data })).toBe(true);
      const cell = page.getByRole('row').filter({ hasText: 'Codex' }).getByRole('cell').first();
      await expect(cell.locator('[data-role=quota-value]')).toHaveAttribute('data-reading', account.subscriptionRef + ':five');
      await expect(cell.locator('[data-role=reading-number]')).toHaveText('0%');
      const line = cell.locator('.te-value > small');
      await expect(line).toContainText(text);
      await expect(line).toHaveAttribute('title', new RegExp('^' + full));
      expect(await cell.evaluate(node => [...node.querySelectorAll('small, b, .te-reading-clip')]
        .filter(item => item.scrollWidth > item.clientWidth).map(item => item.textContent.trim()))).toEqual([]);
    });
  }
}

// #2501 design review: a kept window's line is whole in its Quota All cell, in either of the first two columns.
for (const [locale, read] of [['en', /^read /], ['zh-CN', / 读到$/]]) {
  for (const [column, name] of [[0, '5-hour'], [1, 'weekly']]) {
    test(`#2501: Quota All does not cut the line under a kept ${name} window (${locale})`, async ({ page }) => {
      const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
      const data = quotaHomeDesignFixture();
      const account = data.projection.rows[0].accounts[0];
      account.freshUntil = '2026-11-20T00:00:00Z';
      for (const window of account.windows) window.validUntil = account.freshUntil;
      // Past its own deadline the value is kept; the other window is tighter, so the row itself stays current.
      account.windows[column].validUntil = '2026-11-04T11:00:00Z';
      account.windows[1 - column].remainingPercent = 40;
      expect(await receive('display', { data })).toBe(true);
      const cell = page.getByRole('row').filter({ hasText: 'Codex' }).getByRole('cell').nth(column);
      const line = cell.locator('.te-value > small');
      await expect(line).toHaveText(read);
      expect(await line.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    });
  }
}

// A kept window says in every place that it has no current reading; with no second column, Quota All writes it in full too.
for (const [locale, words] of [['en', 'No current reading'], ['zh-CN', '没有当前读数']]) {
  test(`#2041: Quota All says "no current reading" whole under a kept window with no week beside it (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
    const data = quotaHomeDesignFixture();
    const account = data.projection.rows[0].accounts[0];
    account.freshUntil = '2026-11-20T00:00:00Z';
    account.windows = account.windows.filter(window => window.id !== 'week');
    for (const window of account.windows) window.validUntil = account.freshUntil;
    // A 5-hour window that is billed past its limit judges nothing, so the row stays current while its value is kept.
    Object.assign(account.windows[0], { full: true, remainingPercent: 0, validUntil: '2026-11-04T11:00:00Z' });
    expect(await receive('display', { data })).toBe(true);
    const cell = page.getByRole('row').filter({ hasText: 'Codex' }).getByRole('cell').first();
    await expect(cell.locator('[data-role=quota-value]')).toHaveAttribute('data-reading', account.subscriptionRef + ':five');
    const line = cell.locator('.te-value > small');
    await expect(line).toHaveText(words);
    expect(await line.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
  });
}

// #2501 design review, item 2: with the longest name, a later day and another page, the billed line still states the time
// and that use is paid now, and cuts nothing.
for (const [locale, paid, pageNote] of [['en', /PAYG/, '(page 2)'], ['zh-CN', /按量/, '（第 2 页）']]) {
  for (const [dated, paged] of [[false, false], [true, false], [false, true], [true, true]]) {
    test(`#2501: the ${locale} billed conclusion is whole for GitHub Copilot${dated ? ' on a later day' : ''}${paged ? ' on page 2' : ''}`, async ({ page }) => {
      const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
      const data = quotaHomeDesignFixture();
      for (const row of data.projection.rows) for (const window of row.accounts[0].windows) window.resetsAt = '2026-11-09T13:00:00Z';
      const full = data.projection.rows[3];
      let billed = full;
      if (paged) {
        for (const [index, id] of ['kimi', 'antigravity'].entries()) {
          const subscriptionRef = '000000000000001' + index;
          const row = structuredClone(data.projection.rows[0]);
          Object.assign(row, { id, vendorKey: id, name: { en: id, zh: id } });
          Object.assign(row.accounts[0], { subscriptionRef, accountLocator: null });
          data.projection.rows.push(row);
          data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef });
          billed = row;
        }
        billed.accounts[0].windows = [{ ...billed.accounts[0].windows[0], full: true, remainingPercent: 0 }];
        Object.assign(full.accounts[0].windows[0], { full: false, remainingPercent: 50 });
      }
      billed.name = { en: 'GitHub Copilot', zh: 'GitHub Copilot' };
      billed.accounts[0].windows[0].resetsAt = dated ? '2026-11-06T13:00:00Z' : '2026-11-04T13:00:00Z';
      expect(await receive('display', { data })).toBe(true);
      const heading = page.locator('.te-quota-conclusion'), member = heading.locator('.te-tape-event-name');
      await expect(member).toHaveText('GitHub Copilot');
      await expect(heading).toContainText(paid);
      await expect(heading).toContainText('13:00');
      if (paged) await expect(heading).toContainText(pageNote);
      expect(await member.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
      expect(await heading.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
      const [line, keys] = await Promise.all([heading.boundingBox(), page.locator('.te-tape-event-controls').boundingBox()]);
      expect(line.x + line.width).toBeLessThanOrEqual(keys.x);
    });
  }
}

// #2501: where the plan's month replaces a model's tighter window, the column and the cell say month.
for (const [locale, title, both, prefix] of [['en', 'Month', 'Week / Month', /mo · /], ['zh-CN', '月', '周 / 月', /月 · /]]) {
  test(`#2501: the plan's month put back in place of a model window is titled as a month (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', { appearance: { ...appearance, locale, reduceMotion: true } });
    const data = quotaHomeDesignFixture();
    const [codex, claude] = data.projection.rows;
    const account = claude.accounts[0], week = account.windows[1];
    const month = { ...week, id: 'month', role: 'monthly', durationSeconds: 2_592_000, limitKey: 'main', poolKey: 'main',
      label: { en: 'Monthly', zh: '每月' }, remainingPercent: 80, resetsAt: '2026-11-16T08:00:00Z' };
    const model = { ...month, id: 'model-month', poolKey: 'models', remainingPercent: 10, label: { en: 'Model', zh: '模型' } };
    account.windows = [month, model];
    data.projection.rows = [claude];
    expect(await receive('display', { data })).toBe(true);
    const header = page.locator('.te-quota-home-labels small').nth(1);
    const cell = page.locator('.te-quota-home-row .te-home-quota-cell').nth(1);
    await expect(cell.locator('[data-role=reading-number]')).toHaveText('80%');
    await expect(header).toHaveText(title);
    // Beside a week of another subscription the title names both, and this cell says it is the month.
    data.projection.rows = [codex, claude];
    expect(await receive('display', { data })).toBe(true);
    await expect(header).toHaveText(both);
    await expect(page.locator('.te-quota-home-row').nth(1).locator('.te-home-quota-cell').nth(1).locator('small')).toContainText(prefix);
  });
}

// #4225: every press on a quota reaches the page as the app's selection, a new scopeRevision: a Quota Bar cell, its hover
// card and a Glance row name the subscription; Glance's "+N" row gives the first subscription it left out. Which entry
// selects what is TEEntryRouterTests'. The page that was open last stays for every other open.
const quotaPresses = [
  ['a subscription (cell, hover card, Glance row)', ref => ({ scope: ref })],
  ['Glance "+N"', () => ({ scope: 'all', glanceOffset: 0 })],
];
for (const [from, key] of [['Usage', 'page1'], ['Where', 'page2'], ['Models', 'page3'], ['Alerts', 'alerts']]) {
  for (const [press, selection] of quotaPresses) {
    test(`#4225: ${press} pressed while ${from} is open opens Quota`, async ({ page }) => {
      const { receive } = await open(page);
      const data = readings();
      const ref = data.subscriptions[0].subscriptionRef;
      expect(await receive('display', { data })).toBe(true);
      const quota = page.locator('[data-role=te-page-key][data-act=page0]');
      const left = page.locator(`[data-grid][data-act=${key}]`);
      const today = page.locator('[data-role=te-range-key][data-act=today]');
      // The range is the one chosen before the press, as the app sends it back.
      await today.click();
      for (const scopeRevision of [1, 2]) {
        await left.click();
        if (key !== 'alerts') await expect(quota).toHaveAttribute('aria-pressed', 'false');
        expect(await receive('shell', { ...shell, range: 'today', ...selection(ref), scopeRevision })).toBe(true);
        await expect(quota).toHaveAttribute('aria-pressed', 'true');
        await expect(page.locator('[data-role=te-deck]')).not.toHaveAttribute('data-alerts-open', /.*/);
        await expect(page.getByRole('table')).toHaveAccessibleName(selection(ref).scope === ref ? /Quota.*Codex/ : /Quota/);
        await expect(today).toHaveAttribute('aria-pressed', 'true');
      }
    });
  }
}

test('#4225: an open that names no quota keeps the page that was open', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const ref = data.subscriptions[0].subscriptionRef;
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('shell', { ...shell, range: '7d', scope: ref, scopeRevision: 1 })).toBe(true);
  const usage = page.locator('[data-role=te-page-key][data-act=page1]');
  await usage.click();
  // The Deck's own command, key or menu selects nothing; the Quota Bar's top key and Glance's full panel key select All.
  for (const selection of [{ scope: ref, scopeRevision: 1 }, { scope: 'all', scopeRevision: 2 }, { scope: 'all', scopeRevision: 2, busy: true }]) {
    expect(await receive('shell', { ...shell, range: '7d', ...selection })).toBe(true);
    await expect(usage).toHaveAttribute('aria-pressed', 'true');
  }
});
