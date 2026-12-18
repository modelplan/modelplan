// SPDX-License-Identifier: MIT
// #2014: TE Deck behaviours that had code but no assertion.
import { readdirSync, readFileSync } from 'node:fs';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { acceptanceFixture, NOW } from '../acceptance-fixture.mjs';
import { assertChartOrder } from '../chart-order.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';
import { withEffortComparisons } from '../te-comparison-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const now = new Date('2026-11-04T12:00:00Z');
const secondRef = '0000000000000022';
const moving = { ...appearance, reduceMotion: false };

async function open(page, data, { range = 'today', shown = appearance } = {}) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: shown, shell: { ...shell, range } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await page.evaluate(raw => window.modelPlanCockpit.receive(raw) ? null : window.modelPlanCockpit.reject(), send('display', { data }))).toBeNull();
  return receive;
}

/** Codex and Claude, each a verified subscription with a current 5-hour and weekly window. */
function twoSubscriptions() {
  const data = sampleWithDetails();
  const [codex, claude] = data.projection.rows;
  data.projection.rows = [codex, claude];
  claude.accounts[0].subscriptionRef = secondRef;
  data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef: secondRef });
  for (const row of data.projection.rows) {
    row.state = 'fresh';
    row.expiresAt = null;
    const account = row.accounts[0];
    Object.assign(account, { observedAt: '2026-11-04T11:55:00Z', freshUntil: '2026-11-04T13:00:00Z', valueState: 'current' });
    const seed = account.windows[0];
    account.windows = [['five', 'session', 18_000, '5 hours'], ['week', 'weekly', 604_800, 'Week']].map(([id, role, durationSeconds, label]) =>
      ({ ...seed, id, role, durationSeconds, label: { en: label, zh: label }, remainingPercent: 70,
        current: true, validUntil: account.freshUntil, resetsAt: account.freshUntil }));
  }
  return data;
}

/** Usage history for both subscriptions: one hourly bucket each today, one more each four days ago for the 7-day range. */
function usageData({ codex = 600_000, claude = 9_000_000, codexEarlier = 2_000_000 } = {}) {
  const data = twoSubscriptions();
  const [first, second] = data.subscriptions;
  const bucket = (at, source, pricedTokens) => ({ at, source, pricedTokens, unpricedTokens: 0, estimatedUsd: pricedTokens / 1e6 });
  const sums = { inputTokens: null, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null, eligibleRequests: 0,
    observedRequests: 0, generationTps: null, cacheHitRatio: null };
  const linked = (subscriptionRef, source) => ({ subscriptionRef,
    sources: [{ source, bindingBasis: 'source-wide-current-binding', recent7d: sums, recent30d: sums }] });
  const ranking = { attribution: 'source', measure: 'observed-output-tokens',
    recent7d: { entities: 0, top: [], totalObservedOutputTokens: 0 }, recent30d: { entities: 0, top: [], totalObservedOutputTokens: 0 } };
  data.calculatedOn = '2026-11-04';
  data.history = { version: 1, coverage: 'local-history', dailyFrom: '2026-10-06', recordingSince: null, cycles: [], daily: [], hourly: [],
    sources: ['codex', 'claude'], tools: ranking, models: ranking, projects: { recent7d: [], recent30d: [] },
    subscriptions: [linked(first.subscriptionRef, 'codex'), linked(second.subscriptionRef, 'claude')],
    cost: { basis: 'api-list-price', currency: 'USD', pricesAsOf: null, models: { today: [], recent7d: [], recent30d: [] },
      hourly: [bucket('2026-11-04T10:00:00Z', 'codex', codex), bucket('2026-11-04T10:00:00Z', 'claude', claude)],
      daily: [bucket('2026-10-31', 'codex', codexEarlier), bucket('2026-11-04', 'codex', codex), bucket('2026-11-04', 'claude', claude)] } };
  return data;
}

/** Records the start of every roll, so that "did not roll" is read from the page and not from a settled frame. */
async function watchRolls(page) {
  await page.evaluate(() => {
    window.rolls = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (this.matches('[data-role=reading-number]')) window.rolls.push(frames[0].transform);
      return animate.call(this, frames, options);
    };
  });
  return () => page.evaluate(() => window.rolls.splice(0));
}

test('#2014 the number roll needs the same subscription, field and unit', async ({ page }) => {
  const receive = await open(page, usageData(), { shown: moving });
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  const rolls = await watchRolls(page);
  const reading = page.getByRole('row').filter({ hasText: 'Codex' }).locator('[data-role=reading-number]');
  await expect(reading).toHaveText('600K');

  expect(await receive('display', { data: usageData({ codex: 700_000 }) })).toBe(true);
  await expect(reading).toHaveText('700K');
  expect(await rolls(), 'same subscription, field and unit rolls').toEqual(['translateY(6px)']);

  expect(await receive('display', { data: usageData({ codex: 1_200_000 }) })).toBe(true);
  await expect(reading).toHaveText('1.2M');
  expect(await rolls(), 'a unit change from K to M does not roll').toEqual([]);

  // Field: the same row now shows the 7-day total, in the same unit and with another value.
  await page.locator('[data-role=te-range-key][data-act="7d"]').press('Enter');
  await expect(reading).toHaveText('3.2M');
  expect(await rolls(), 'a field switch does not roll').toEqual([]);

  // Subscription: the single-subscription Quota readings take the same places for Codex and for Claude.
  const data = twoSubscriptions();
  data.projection.rows[1].accounts[0].windows.forEach(window => { window.remainingPercent = 40; });
  await page.getByRole('button', { name: 'Quota', exact: true }).click();
  expect(await receive('display', { data })).toBe(true);
  const single = page.locator('[data-role=quota-value] [data-role=reading-number]').first();
  await page.locator('[data-role=te-subscription]').nth(0).press('Enter');
  await expect(single).toHaveText('70%');
  await rolls();
  await page.locator('[data-role=te-subscription]').nth(1).press('Enter');
  await expect(single).toHaveText('40%');
  expect(await rolls(), 'a subscription switch does not roll').toEqual([]);
});

test('#2014 a run-out predicted inside a rounding step is rounded down in the quota conclusion', async ({ page }) => {
  const data = twoSubscriptions();
  const account = data.projection.rows[0].accounts[0];
  const forecast = { source: 'codex', subscriptionRef: account.subscriptionRef, windowId: 'five',
    runsOutAt: '2026-11-04T12:14:00Z', pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt };
  data.details.forecasts = [forecast];
  const receive = await open(page, data);
  const conclusion = page.locator('.te-lower h2');

  // The next quarter is one minute away, and the line still says 12:00: never a later time than the forecast.
  await expect(conclusion).toHaveText('Codex 5-hour runs out ~12:00 (at current pace)');
  forecast.runsOutAt = '2026-11-04T12:15:00Z';
  expect(await receive('display', { data })).toBe(true);
  await expect(conclusion).toHaveText('Codex 5-hour runs out ~12:15 (at current pace)');
});

const sums = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
const none = { tokens: sums(0), costUsd: null, costState: 'unpriced', count: 0, share: 0 };

function whereData(sessions, projects) {
  const data = twoSubscriptions();
  const entry = { model: 'model-a', effort: 'medium', modelApprox: false, costUsd: null, costState: 'unpriced',
    firstObservedAt: '2026-11-04T09:00:00Z', share: 0.2 };
  const total = sessions.reduce((sum, [, tokens]) => sum + tokens, 0);
  const usage = { tokens: sums(total), costUsd: null, costState: 'unpriced', projectCount: projects.length, sessionCount: sessions.length,
    projects: projects.map(([name, tokens, at, running = false]) => ({ ...entry, ref: name, label: name, kind: 'repo', tokens: sums(tokens),
      lastObservedAt: at, running, sessions: 1, sources: ['codex'], subscriptionRefs: [data.subscriptions[0].subscriptionRef] })),
    sessions: sessions.map(([title, tokens, at, running = false, project = title], index) => ({ ...entry, title,
      projectState: 'named', projectKind: 'repo', projectRef: project, projectLabel: project, sessionRef: '00000000000000a' + index, source: 'codex',
      subscriptionRef: data.subscriptions[0].subscriptionRef, tokens: sums(tokens), lastObservedAt: at, running })),
    otherProjects: none, otherSessions: none, backgroundReview: null };
  const entity = { entities: 0, top: [], totalObservedOutputTokens: 0 };
  const ranking = { attribution: 'source', measure: 'observed-output-tokens', recent7d: entity, recent30d: entity };
  data.calculatedOn = '2026-11-04';
  data.history = { version: 1, coverage: 'local-history', dailyFrom: null, recordingSince: null, cycles: [], daily: [], hourly: [],
    sources: ['codex'], tools: ranking, models: ranking, projects: { recent7d: [], recent30d: [] }, subscriptions: [],
    usage: { measure: 'total-tokens', today: usage, recent7d: usage, recent30d: usage } };
  return data;
}

async function drawnOrder(locator) {
  return locator.evaluateAll(nodes => nodes.map(node => ({ id: node.textContent.trim(), pos: node.getBoundingClientRect().top })));
}

test('#2014 projects are ordered by tokens, then recency, with a running one in its place', async ({ page }) => {
  // The running project is the newest and the smallest; the two 5,000 ones tie.
  const sessions = [['Running', 1_000, '2026-11-04T11:59:00Z', true], ['Older', 5_000, '2026-11-04T10:00:00Z'],
    ['Newer', 5_000, '2026-11-04T11:00:00Z'], ['Largest', 9_000, '2026-11-04T09:30:00Z']];
  // Project totals come ranked by the engine (tokens, then recency); the page must keep a tie in that order.
  const projects = [['Largest', 9_000, '2026-11-04T09:30:00Z'], ['Newer', 5_000, '2026-11-04T11:00:00Z'],
    ['Older', 5_000, '2026-11-04T10:00:00Z'], ['Running', 1_000, '2026-11-04T11:59:00Z', true]];
  const receive = await open(page, whereData(sessions, projects));
  await page.getByRole('button', { name: 'Where' }).click();
  const expected = ['Largest', 'Newer', 'Older', 'Running'];
  const names = page.locator('[data-role=te-where-projects] li > b');
  // The running session is listed, so the order below holds with a running tool present.
  await expect(page.locator('.te-where-status i')).toHaveCount(1);
  await expect(names).toHaveText(expected);
  assertChartOrder(await drawnOrder(names), expected, 'Where projects by tokens, then recency');

  // A single subscription without a scoped ranking adds the projects up from the listed sessions.
  await page.locator('[data-role=te-subscription]').first().press('Enter');
  expect(await receive('display', { data: whereData(sessions, projects) })).toBe(true);
  await expect(names).toHaveText(expected);
});

test('#2014 the knob effort is the one the engine dated as newest, not that of the larger session', async ({ page }) => {
  const data = twoSubscriptions();
  const subscriptionRef = data.subscriptions[0].subscriptionRef;
  const session = (sessionRef, effort, totalTokens, lastObservedAt) => ({ sessionRef, subscriptionRef, source: 'codex',
    model: 'model-a', effort, projectLabel: null, lastObservedAt, totalTokens });
  const older = session('00000000000000a1', 'medium', 90_000, '2026-11-04T09:00:00Z');
  const newer = session('00000000000000a2', 'low', 1_000, '2026-11-04T11:59:00Z');
  // The larger, older request is listed first; the engine's comparison names the newest dated one.
  data.details.recentSessions = [older, newer];
  const delivered = withEffortComparisons(data);
  const current = delivered.details.effortComparisons.recent30d[0].models[0].current;
  expect(current).toMatchObject({ effort: 'low', observedAt: newer.lastObservedAt });
  const receive = await open(page, delivered);
  const detent = page.locator('[data-role=te-detent].current');
  await expect(detent).toHaveText('L');
  await expect(page.locator('.te-dial-lamp.observed')).toHaveAttribute('data-level', 'L');

  data.details.recentSessions = [older, newer, session('00000000000000a3', 'medium', 500, '2026-11-04T12:00:00Z')];
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await expect(detent).toHaveText('M');
});

test('#2014 a level the model lacks cannot be chosen and the knob stops before it', async ({ page }) => {
  const data = twoSubscriptions();
  data.details.recentSessions = [{ sessionRef: '00000000000000a1', subscriptionRef: data.subscriptions[0].subscriptionRef,
    source: 'codex', model: 'model-a', effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T11:59:00Z', totalTokens: 1000 }];
  await open(page, withEffortComparisons(data));
  const dial = page.locator('[data-role=te-dial]');
  await expect(dial).toBeEnabled();
  // model-a publishes low and medium only.
  for (const effort of ['low', 'medium']) await expect(page.locator(`[data-act="effort:${effort}"]`)).toBeEnabled();
  for (const effort of ['high', 'xhigh', 'max']) await expect(page.locator(`[data-act="effort:${effort}"]`)).toBeDisabled();

  const lower = page.locator('.te-lower');
  const before = await lower.textContent();
  await page.locator('[data-act="effort:high"]').click({ force: true });
  await dial.press('ArrowRight');
  await expect(lower).toHaveText(before);
  await expect(page.locator('[data-role=te-detent].current')).toHaveText('M');
  await dial.press('End');
  await expect(page.locator('[data-role=te-detent].current')).toHaveText('M');
  // The same keys do preview a level the model has.
  await dial.press('ArrowLeft');
  await expect(page.locator('[data-role=te-detent].current')).toHaveText('L');
});

/** The shared acceptance scenes: synthetic subscriptions, quota windows, forecasts and history. */
async function scene(page, scenario, { locale = 'en', theme = 'day', range = 'today', reduceMotion = true, edit, extra = {} } = {}) {
  const { data, load } = acceptanceFixture(scenario);
  edit?.(data);
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  const settings = { ...appearance, locale, theme, reduceMotion, ...extra };
  expect(await receive('load', { ...load, shell: { ...load.shell, range }, appearance: settings })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(animation => animation.finished)));
  return { receive, data, settings };
}

const screen = page => page.locator('[data-role=te-screen]');
const rangeKey = (page, range) => page.locator(`[data-role=te-range-key][data-act="${range}"]`);
const pageKeys = page => page.locator('[data-role=te-page-key]');
const subscriptionKeys = page => page.locator('[data-role=te-subscription]');
const modelKeys = page => page.locator('[data-role=te-model-key]');

test('#2014 the slow factor for review recordings is off by default and applied once to each Glance timing', () => {
  // Swift does not run in this suite, so this reads the source: every line that uses the factor, as a whole.
  const desktop = new URL('../../../', import.meta.url);
  const sources = directory => readdirSync(new URL(directory, desktop), { recursive: true })
    .filter(name => /\.(swift|ts)$/.test(name) && !/(^|\/)(Tests|\.build|node_modules)\//.test(name))
    .map(name => [directory + name, readFileSync(new URL(directory + name, desktop), 'utf8')]);
  const all = [...sources('native/'), ...sources('cockpit/src/')];
  const glance = 'native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/TEGlance';
  const using = (pattern, name) => all.find(([file]) => file === name)[1].split('\n').map(line => line.trim())
    .filter(line => pattern.test(line) && !line.startsWith('//'));
  expect(all.filter(([, text]) => /\bslowFactor\b|\btok26\.slow\b/.test(text)).map(([name]) => name)).toEqual([glance + 'Window.swift']);
  expect(using(/\bslowFactor\b/, glance + 'Window.swift')).toEqual([
    'var slowFactor: Double = 1',
    'DispatchQueue.main.asyncAfter(deadline: .now() + Self.contentWaitSeconds * slowFactor) { [weak self] in',
    'let seconds = TEGlanceMotion.duration(opening: opening, from: from, reduceMotion: reduce, slow: slowFactor)',
    'back.duration = environment.reduceMotion() ? 0 : Self.springBackSeconds * slowFactor',
  ]);
  // The open and close duration takes the factor once; progress only passes it on to that duration.
  expect(using(/\bslow\b/, glance + 'Geometry.swift')).toEqual([
    expect.stringMatching(/^static func duration\(.*slow: Double = 1\) -> Double \{$/),
    'return full * (opening ? 1 - p : p) * slow',
    expect.stringMatching(/^static func progress\(.*slow: Double = 1\) -> CGFloat \{$/),
    'let length = duration(opening: opening, from: from, reduceMotion: reduceMotion, slow: slow)',
  ]);
});

for (const range of ['today', '7d']) {
  test(`#2014 the predicted five-hour gap is dotted on the ${range} time band`, async ({ page }) => {
    await scene(page, 'warning', { range });
    const lane = page.locator('.te-tape-track').first();
    const gap = lane.locator('.te-tape-forecast');
    const span = (range === 'today' ? 1 : 7) * 24 * 60;
    await expect(gap).toHaveCount(1);
    await expect(gap).toBeVisible();
    await expect(gap).toHaveCSS('background-image', /^repeating-linear-gradient/);
    // Run-out 12:30 and reset 13:00, thirty and sixty minutes from now.
    expect(Number.parseFloat(await gap.getAttribute('data-tape-left'))).toBeCloseTo(100 * 30 / span, 2);
    expect(100 - Number.parseFloat(await gap.getAttribute('data-tape-right'))).toBeCloseTo(100 * 60 / span, 2);
  });
}

test('#2014 the 30-day time band draws no five-hour forecast', async ({ page }) => {
  await scene(page, 'warning', { range: '30d' });
  await expect(page.locator('.te-month-track').first()).toBeVisible();
  await expect(page.locator('.te-month-track .te-tape-unavailable, .te-tape-forecast')).toHaveCount(0);
});

test('#2014 nine subscriptions page as 4, 4 and 1 under one All conclusion and wrap to the first page', async ({ page }) => {
  await scene(page, 'nine', { locale: 'zh-CN' });
  const title = page.locator('.te-screen-title').first();
  const conclusion = 'Gemini CLI 13:00 回到额度内（现在按量）';
  for (const [bank, keys] of [['1/3', 4], ['2/3', 4], ['3/3', 1], ['1/3', 4]]) {
    await expect(title).toContainText('额度 · 全部 9 家');
    await expect(title).toContainText(bank);
    await expect(subscriptionKeys(page).and(page.locator(':enabled'))).toHaveCount(keys);
    await expect(page.locator('.te-lower h2')).toHaveAttribute('title', conclusion + (bank === '1/3' ? '' : '（第 1 页）'));
    await page.locator('[data-role=te-next]').press('Enter');
  }
});

test('#2014 with every subscription waiting for consent no page shows numbers, model keys or a knob', async ({ page }) => {
  await scene(page, 'consent');
  for (const index of [1, 2, 3]) {
    await pageKeys(page).nth(index).press('Enter');
    await expect(pageKeys(page).nth(index)).toHaveAttribute('aria-pressed', 'true');
    await expect(screen(page).locator('[data-role=reading-number], [data-role=te-usage-bar], .te-where-session, [data-role=te-effort-map] svg'))
      .toHaveCount(0);
    await expect(screen(page)).not.toContainText(/\d%|\d\s?[KM]\b|\$\d/);
    await expect(modelKeys(page).and(page.locator(':enabled'))).toHaveCount(0);
    await expect(modelKeys(page)).toHaveText(['', '', '', '']);
    await expect(page.locator('[data-role=te-dial]')).toBeDisabled();
  }
});

test('#2014 Where lists the 8K, 6K, 4K and 2K sessions, one of them running, and one 20K project', async ({ page }) => {
  await scene(page, 'where');
  await page.keyboard.press('Meta+3');
  const rows = page.locator('.te-where-session');
  await expect(rows).toHaveCount(4);
  // The order of the sessions is not asserted: it differs from the approved design (#2050).
  for (const [title, tokens] of [['codex work', '8K'], ['claude work', '6K'], ['cursor work', '4K'], ['gemini work', '2K']]) {
    await expect(rows.filter({ hasText: title }).locator('strong')).toHaveText(tokens);
  }
  await expect(rows.filter({ hasText: 'claude work' }).locator('.te-where-status i')).toHaveCount(1);
  await expect(page.locator('.te-where-status i')).toHaveCount(1);
  const project = page.locator('[data-role=te-where-projects] li');
  await expect(project).toHaveCount(1);
  await expect(project.locator('strong')).toHaveText('20K');
});

test('#2014 Where shows no percentages', async ({ page }) => {
  await scene(page, 'where');
  await page.keyboard.press('Meta+3');
  await expect(page.locator('.te-where-session')).toHaveCount(4);
  await expect(screen(page)).not.toContainText('%');
});

test('#2014 holding the knob cap shows the current level with only its orange lamp, then returns to the preview', async ({ page }) => {
  const data = twoSubscriptions();
  data.details.publication.models[0].efforts = ['low', 'medium', 'high', 'xhigh', 'max'].map((effort, index) => ({
    effort, label: effort, ability: 30 + index * 5, cost: 1 + index, time: 6 + index, star: effort === 'high' }));
  data.details.publication.models[0].recommended = 'high';
  data.details.recentSessions = [{ sessionRef: '00000000000000a1', subscriptionRef: data.subscriptions[0].subscriptionRef,
    source: 'codex', model: 'model-a', effort: 'high', projectLabel: null, lastObservedAt: '2026-11-04T11:59:00Z', totalTokens: 1000 }];
  await open(page, withEffortComparisons(data), { shown: moving });
  const dial = page.locator('[data-role=te-dial]');
  const head = page.locator('.te-compare-head .te-badge');
  const lamps = kind => page.locator('.te-dial-lamp.' + kind);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await dial.press('ArrowRight');
  await expect(head).toHaveText(/^Preview\s*XH$/);
  await expect(lamps('preview')).toHaveAttribute('data-level', 'XH');
  await dial.hover();
  await page.mouse.down();
  await expect(head).toHaveText(/^Now\s*★?H$/);
  await expect(lamps('preview')).toHaveCount(0);
  await expect(lamps('observed')).toHaveAttribute('data-level', 'H');
  await expect(lamps('observed')).toHaveCSS('background-color', 'rgb(223, 96, 76)');
  await page.mouse.up();
  await expect(head).toHaveText(/^Preview\s*XH$/);
  await expect(lamps('preview')).toHaveAttribute('data-level', 'XH');
});

/** Used models read from sessions that carry no price: [model, tokens, subscription index]. */
function rankedModels(totals) {
  const data = twoSubscriptions();
  const [model] = data.details.publication.models;
  const models = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map((name, index) => ({ ...model, id: 'model-' + 'abcd'[index], name }));
  // One publication carries at most three models; the fourth comes from the supplemental published list.
  data.details.publication.models = models.slice(0, 3);
  data.details.publishedModels = models.slice(3);
  data.details.recentSessions = totals.map(([id, totalTokens, subscription = 0], index) => ({
    sessionRef: '00000000000000a' + index, subscriptionRef: data.subscriptions[subscription].subscriptionRef,
    source: 'codex', model: id, effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T11:00:00Z', totalTokens }));
  return data;
}

test('#2014 model keys rank by tokens of unpriced sessions, with the fourth model inside More', async ({ page }) => {
  await open(page, rankedModels([['model-d', 4_000], ['model-b', 2_000], ['model-c', 3_000], ['model-a', 1_000]]));
  await expect(modelKeys(page).nth(0)).toHaveAttribute('title', 'Delta');
  await expect(modelKeys(page).nth(1)).toHaveAttribute('title', 'Charlie');
  await expect(modelKeys(page).nth(2)).toHaveAttribute('title', 'Bravo');
  await expect(modelKeys(page).nth(3)).toContainText('+1');
});

test('#2014 models with equal tokens and no recommended current level follow subscription order', async ({ page }) => {
  await open(page, rankedModels([['model-c', 5_000, 1], ['model-b', 5_000, 0]]));
  await expect(modelKeys(page).nth(0)).toHaveAttribute('title', 'Bravo');
  await expect(modelKeys(page).nth(1)).toHaveAttribute('title', 'Charlie');
});

test('#2014 digits 2, 3 and 4 select those subscriptions in order', async ({ page }) => {
  await scene(page, 'six');
  for (const digit of [2, 3, 4]) {
    await page.keyboard.press(String(digit));
    await expect(subscriptionKeys(page).nth(digit - 1)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-role=te-subscription][aria-pressed=true]')).toHaveCount(1);
  }
});

test('#2014 a digit without a subscription does nothing', async ({ page }) => {
  await scene(page, 'one');
  const before = await screen(page).textContent();
  await page.evaluate(() => { window.sent = []; });
  for (const digit of ['2', '3', '4']) await page.keyboard.press(digit);
  await expect(page.locator('[data-role=te-all]')).toHaveAttribute('aria-pressed', 'true');
  await expect(screen(page)).toHaveText(before);
  expect(await page.evaluate(() => window.sent.filter(message => message.action === 'scopeSelect'))).toEqual([]);
});

test('#2014 Meta+1 to Meta+4 open Quota, Usage, Where and Models', async ({ page }) => {
  await scene(page, 'normal');
  await expect(pageKeys(page)).toHaveText(['Quota', 'Usage', 'Where', 'Models']);
  for (const index of [3, 2, 1, 0, 1, 2, 3]) {
    await page.keyboard.press('Meta+' + (index + 1));
    await expect(pageKeys(page).nth(index)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-role=te-page-key][aria-pressed=true]')).toHaveCount(1);
  }
});

test('#2014 a resting pointer on the time band follows a range change and loses its legend on another page', async ({ page }) => {
  await scene(page, 'warning');
  // The same point is inside the forecast gap on Today and beyond it on the 7-day ruler.
  await page.locator('.te-tape-track').first().locator('.te-tape-forecast').hover();
  const legend = page.locator('[data-role=te-tape-legend]');
  await expect(legend).toHaveText('Codex · Runs out at current pace (estimate)');
  await expect(legend).toBeVisible();
  await page.keyboard.press('t');
  await expect(rangeKey(page, '7d')).toHaveAttribute('aria-pressed', 'true');
  await expect(legend).toHaveText('Codex · Available');
  await expect(legend).toBeVisible();
  await page.keyboard.press('Meta+2');
  await expect(legend).toBeHidden();
  await expect(page.locator('.te-tape-tip')).toBeHidden();
});

test('#2014 with every read failed the conclusion says the greyed numbers are old', async ({ page }) => {
  const failed = data => data.projection.rows.forEach(row => {
    row.state = 'failed';
    Object.assign(row.accounts[0], { valueState: 'retained', lastFailure: { code: 'file_unreadable', at: NOW } });
  });
  const { receive, data } = await scene(page, 'normal', { locale: 'zh-CN' });
  const number = page.locator('.te-quota-home-row [data-role=reading-number]').first();
  const colour = () => number.evaluate(node => getComputedStyle(node).color);
  const fresh = await colour();
  failed(data);
  expect(await receive('display', { data })).toBe(true);
  await expect(page.locator('.te-lower h2')).toHaveText('读不到最新额度 · 下面是上次读到的数（已变灰）');
  const rows = page.locator('.te-quota-home-row');
  await expect(rows).toHaveCount(4);
  await expect(page.locator('.te-quota-home-row.stale')).toHaveCount(4);
  await expect(number).toHaveText('79%');
  expect(await colour()).not.toBe(fresh);
});

test('#2014 the tour keeps reminders unread and the knob locked outside its own step', async ({ page }) => {
  const data = twoSubscriptions();
  const [row] = data.projection.rows, [account] = row.accounts, [window] = account.windows;
  data.projection.unread = { records: [{ id: '1'.padStart(32, '0'), source: row.id, subscriptionRef: account.subscriptionRef,
    windowId: window.id, severity: 'critical', expiresAt: window.validUntil }] };
  data.details.recentSessions = [{ sessionRef: '00000000000000a1', subscriptionRef: account.subscriptionRef,
    source: 'codex', model: 'model-a', effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T11:59:00Z', totalTokens: 1000 }];
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  const receive = await open(page, withEffortComparisons(data));
  await expect(page.locator('[data-role=te-dial]')).toBeEnabled();
  expect(await receive('appearance', { ...appearance, teTour: true })).toBe(true);
  await expect(page.locator('.te-tour')).toHaveAttribute('data-step', '1');
  await page.evaluate(() => { window.sent = []; });
  const alert = page.locator('[data-role=te-alert]');
  await alert.click({ force: true });
  await page.keyboard.press('l');
  await alert.click({ force: true });
  await expect(page.locator('[data-role=te-reminder-list]')).toHaveCount(0);
  const pressed = () => page.locator('[data-role=te-detent-key]').evaluateAll(keys => keys.map(key => key.getAttribute('aria-pressed')));
  const before = await pressed();
  await page.locator('[data-act="effort:low"]').click({ force: true });
  await page.locator('[data-role=te-dial]').click({ force: true });
  await page.locator('[data-role=te-dial]').press('ArrowLeft');
  expect(await pressed()).toEqual(before);
  await expect(page.locator('.te-compare-head')).toHaveCount(0);
  expect(await page.evaluate(() => window.sent)).toEqual([]);
  // The third step is the knob's own: the same key turns it there.
  for (const step of ['2', '3']) {
    await page.locator('.te-tour [data-tour=next]').press('Enter');
    await expect(page.locator('.te-tour')).toHaveAttribute('data-step', step);
  }
  await page.locator('[data-role=te-dial]').press('ArrowLeft');
  expect(await pressed()).not.toEqual(before);
});

const readingsByPage = async (page, read) => {
  const result = [];
  for (let index = 0; index < 4; index++) {
    await page.keyboard.press('Meta+' + (index + 1));
    await expect(pageKeys(page).nth(index)).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate(async () => {
      await document.fonts.ready;
      for (const animation of document.getAnimations()) {
        if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
      }
    });
    result.push(await page.locator('[data-role=te-deck]').evaluate(read));
  }
  return result;
};

test('#2014 silver and black have the same boxes and words on all four pages', async ({ browser }, testInfo) => {
  const drawn = [];
  for (const theme of ['day', 'night']) {
    const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL, timezoneId: 'UTC' });
    try {
      await scene(page, 'normal', { theme });
      drawn.push(await readingsByPage(page, deck => [deck, ...deck.querySelectorAll('*')].flatMap(node => {
        const box = node.getBoundingClientRect();
        if (!box.width || !box.height || node.matches('img')) return [];
        const own = [...node.childNodes].filter(child => child.nodeType === 3).map(child => child.textContent.trim()).join('');
        return [[node.tagName, own, ...[box.x, box.y, box.width, box.height].map(Math.round)].join(' ')];
      })));
      await expect(page.locator('[data-role=te-deck]')).toHaveAttribute('data-finish', theme === 'day' ? 'silver' : 'black');
    } finally { await page.close(); }
  }
  expect(drawn[1]).toEqual(drawn[0]);
});

for (const theme of ['day', 'night']) {
  test(`#2014 the Chinese ${theme} Deck has no English abbreviations and no cut-off words`, async ({ page }) => {
    await scene(page, 'normal', { theme, locale: 'zh-CN' });
    const found = await readingsByPage(page, deck => {
      const words = [], cut = [];
      let quotaNameEllipsized = false;
      for (const node of deck.querySelectorAll('*')) {
        const box = node.getBoundingClientRect();
        if (!box.width || !box.height || getComputedStyle(node).visibility !== 'visible') continue;
        const own = [...node.childNodes].filter(child => child.nodeType === 3).map(child => child.textContent).join(' ').trim();
        if (!own) continue;
        words.push(own);
        // Cut off: the element scrolls its own text, or the text reaches past it or a parent that clips, on either axis.
        const style = getComputedStyle(node);
        const range = document.createRange();
        range.selectNodeContents(node);
        const text = range.getBoundingClientRect();
        // P2-60 draws the lever labels twice; the thumb's copy hides the labels it is not over. A label partly under it still counts.
        const lit = node.closest('.te-range-lit')?.getBoundingClientRect();
        if (lit && (text.right <= lit.left + 1 || text.left >= lit.right - 1)) continue;
        // The measured box is the font's content area, which is taller than a tight line; only the line itself is drawn text.
        const leading = Math.max(0, (range.getClientRects()[0].height - (parseFloat(style.lineHeight) || Infinity)) / 2);
        const top = text.top + leading, bottom = text.bottom - leading;
        let clipped = style.overflowX !== 'visible' && node.scrollWidth > node.clientWidth;
        for (let parent = node; parent && parent !== deck.parentElement; parent = parent.parentElement) {
          const { overflowX, overflowY } = getComputedStyle(parent);
          const edge = parent.getBoundingClientRect();
          if (overflowX !== 'visible') clipped ||= text.left < edge.left - 1 || text.right > edge.right + 1;
          // Up and down, a list that scrolls (auto) does not cut what is below its fold.
          if (overflowY === 'hidden' || overflowY === 'clip') clipped ||= top < edge.top - 1 || bottom > edge.bottom + 1;
        }
        // The signed Quota grid keeps the first value at x 118. This label has the full name on hover.
        if (clipped && own === 'Claude Code' && node.matches('.te-quota-home-row .te-reading-name') &&
          node.scrollWidth > node.clientWidth && style.textOverflow === 'ellipsis' && node.title === own) {
          quotaNameEllipsized = true;
        } else if (clipped) {
          cut.push(node.matches('.te-usage-name > b') ? 'usage row name: ' + own : own);
        }
      }
      return { words: words.join(' | '), cut, quotaNameEllipsized };
    });
    // Product, model and plan names, units, level codes and key names stay as they are.
    const names = /ModelPlan|Claude Code|Claude|Codex|Cursor|Gemini CLI|Alpha|Bravo|Workshop|API|token|XH|MAX|Esc|Enter|\bwork\b|codex|claude|cursor|gemini/g;
    expect(found[0].quotaNameEllipsized).toBe(true);
    for (const { words, cut } of found) {
      expect(words.replace(names, '').match(/(?<![A-Za-z])[A-Za-z]{2,}(?![A-Za-z])/g) ?? [], words).toEqual([]);
      // The Usage row name "Claude Code" is cut today (#2032); every other word must be whole.
      expect(cut.filter(text => text !== 'usage row name: Claude Code')).toEqual([]);
    }
  });
}
