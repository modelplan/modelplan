// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { assertChartOrder } from '../chart-order.mjs';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:30:00Z');
const start = '2026-11-04T10:01:00Z', last = '2026-11-04T12:25:00Z';
const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
const other = { tokens: tokens(0), costUsd: null, costState: 'unpriced', count: 0, share: 0 };
const ref2 = '0000000000000022';

function usageData() {
  const data = sampleWithDetails();
  const ref1 = data.subscriptions[0].subscriptionRef;
  data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef: ref2 });
  data.projection.rows[1].accounts[0].subscriptionRef = ref2;
  const entry = { projectRef: 'p1', projectKind: 'repo', projectState: 'named', projectLabel: 'Shared workshop',
    model: 'model-a', effort: 'medium', modelApprox: false, costUsd: null, costState: 'unpriced',
    firstObservedAt: start, lastObservedAt: last, running: false, share: 0.5 };
  const sessions = [
    { ...entry, title: 'Claude work', sessionRef: '00000000000000a1', source: 'claude', subscriptionRef: ref2, tokens: tokens(9_000), running: true },
    { ...entry, title: 'Codex work', sessionRef: '00000000000000a2', source: 'codex', subscriptionRef: ref1, tokens: tokens(1_000) },
  ];
  const project = { ref: 'p1', label: 'Shared workshop', kind: 'repo', tokens: tokens(10_000), share: 1,
    sessions: 2, running: true, firstObservedAt: start, lastObservedAt: last, model: 'model-a', modelApprox: false,
    effort: 'medium', costUsd: null, costState: 'unpriced', sources: ['codex', 'claude'], subscriptionRefs: [ref1, ref2] };
  const today = { tokens: tokens(10_000), costUsd: null, costState: 'unpriced', projectCount: 1, sessionCount: 2,
    projects: [project], sessions, otherProjects: other, otherSessions: other, backgroundReview: null };
  const blank = { ...today, tokens: tokens(0), projectCount: 0, sessionCount: 0, projects: [], sessions: [] };
  const entity = { entities: 0, top: [], totalObservedOutputTokens: 0 };
  const ranking = { attribution: 'source', measure: 'observed-output-tokens', recent7d: entity, recent30d: entity };
  data.history = { version: 1, coverage: 'local-history', dailyFrom: null, recordingSince: null, cycles: [], daily: [], hourly: [],
    sources: ['codex', 'claude'], tools: ranking, models: ranking, projects: { recent7d: [], recent30d: [] }, subscriptions: [],
    usage: { measure: 'total-tokens', today, recent7d: today, recent30d: blank } };
  return data;
}

test('MP1707-1 / B2: failed quota preserves scoped Where and Usage history while Quota offers Retry', async ({ page }) => {
  const data = usageData();
  const row = data.projection.rows[0];
  const subscriptionRef = row.accounts[0].subscriptionRef;
  const sums = { inputTokens: null, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null,
    eligibleRequests: 0, observedRequests: 0, generationTps: null, cacheHitRatio: null };
  data.history.subscriptions = [{ subscriptionRef, sources: [{ source: 'codex',
    bindingBasis: 'source-wide-current-binding', recent7d: sums, recent30d: sums }] }];
  data.history.cost = { basis: 'api-list-price', currency: 'USD', pricesAsOf: null,
    models: { today: [], recent7d: [], recent30d: [] }, daily: [], hourly: [{ at: '2026-11-04T12:00:00Z',
      source: 'codex', pricedTokens: 1000, unpricedTokens: 0, estimatedUsd: 0.01 }] };
  row.state = 'failed';
  Object.assign(row.accounts[0], { valueState: 'retained',
    lastFailure: { code: 'network', at: '2026-11-04T12:26:00Z' } });
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell: { ...shell, range: 'today' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.getByRole('button', { name: 'Where', exact: true }).click();
  const sessions = page.locator('[data-role=te-where-sessions]');
  const projects = page.locator('[data-role=te-where-projects]');
  await expect(projects.locator('li strong')).toHaveText('10K');
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(sessions).toContainText('Codex work');
  await expect(sessions).not.toContainText('Claude work');
  await expect(projects.locator('li')).toHaveCount(1);
  await expect(projects.locator('li')).toContainText('Shared workshop');
  await expect(projects.locator('li strong')).toHaveText('1K');
  await expect(projects).not.toContainText('10K');
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  await expect(page.locator('[data-role=te-usage-chart]')).toContainText('1K');
  await expect(page.locator('[data-role=te-usage-bar]')).toHaveCount(24);
  await page.getByRole('button', { name: 'Quota', exact: true }).click();
  await expect(page.getByRole('button', { name: /Retry/ })).toBeVisible();
});

test('TE Where shows sessions above projects and never gives the selected subscription the combined project total', async ({ page }) => {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell: { ...shell, range: 'today' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data: usageData() })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  const key = page.getByRole('button', { name: 'Where' });
  await expect(key).toBeEnabled({ timeout: 2500 });
  await key.click();
  const sessions = page.locator('[data-role=te-where-sessions]');
  const projects = page.locator('[data-role=te-where-projects]');
  await expect(sessions).toContainText('Claude work');
  await expect(sessions).toContainText('Codex work');
  await expect(projects).toContainText('Shared workshop');
  await expect(projects).toContainText('10K');

  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(sessions).toContainText('Codex work');
  await expect(sessions).not.toContainText('Claude work');
  await expect(projects).toContainText('1K');
  await expect(projects).not.toContainText('10K');
  await expect(projects.locator('h2')).toHaveAttribute('aria-description', 'From the listed sessions');

  expect(await receive('appearance', { ...appearance, showProjectNames: false })).toBe(true);
  await expect(page.locator('[data-role=te-screen]')).not.toContainText(/Shared workshop|Codex work/);
  await expect(projects).toContainText('Project name hidden');
  await page.keyboard.press('t');
  await page.keyboard.press('t');
  await expect(sessions).toContainText('No sessions recorded');
  await expect(projects).toContainText('No projects recorded');
});

test.use({ timezoneId: 'UTC' });

test('Where clears the running marker when verified activity expires without a new display', async ({ page }) => {
  const data = usageData();
  const active = data.history.usage.today.sessions[0];
  const row = data.projection.rows[1];
  row.expiresAt = null;
  row.state = 'fresh';
  const account = row.accounts[0];
  account.freshUntil = '2026-11-04T13:00:00Z';
  account.observedAt = last;
  account.valueState = 'current';
  const expiresAt = '2026-11-04T12:32:00Z';
  account.activity = [{ subscriptionRef: ref2, sessionRef: active.sessionRef,
    bindingVerified: true, phase: 'model', recordAt: last, expiresAt }];
  data.details.sessions = [{ subscriptionRef: ref2, sessionRef: active.sessionRef, source: active.source,
    model: active.model, effort: active.effort, rate: null, state: 'running', projectLabel: null, lastObservedAt: last }];
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell: { ...shell, range: 'today' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.getByRole('button', { name: 'Where' }).click();
  const session = page.getByRole('row').filter({ hasText: 'Claude work' });
  await expect(session).toContainText('Running');
  expect(await receive('tick', { nowUnixMs: String(Date.parse(expiresAt)), reason: 'deadline' })).toBe(true);
  await expect(session).toContainText('Last seen 7m ago', { timeout: 1500 });
  await expect(session.locator('.te-where-status i')).toHaveCount(0);
});

test('D712 Where uses effort codes, duration, vendor marks, compact token units and scoped session counts', async ({ page }) => {
  const data = usageData();
  const sessions = data.history.usage.today.sessions;
  sessions[0].model = 'model-b'; sessions[0].effort = 'high';
  sessions[0].firstObservedAt = '2026-11-04T12:18:00Z';
  sessions[1].lastObservedAt = '2026-11-04T10:30:00Z';
  data.details.publication.models[0].efforts[1].star = false;
  data.details.publication.models[0].recommended = 'low';
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell: { ...shell, range: 'today' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.getByRole('button', { name: 'Where' }).click();
  const codex = page.getByRole('row').filter({ hasText: 'Codex work' });
  const claude = page.getByRole('row').filter({ hasText: 'Claude work' });
  await expect(codex.getByRole('cell', { name: 'Alpha M', exact: true })).toBeVisible({ timeout: 2000 });
  await expect(claude.locator('.te-where-model .star')).toHaveText('★');
  await expect(claude.locator('.te-where-status')).toContainText('12 min');
  await expect(codex.locator('.te-where-status')).toContainText('2h ago');
  await expect(codex.locator('[role=rowheader] .te-vendor')).toHaveCSS('width', '16px');
  await expect(codex.locator('sup')).toHaveText('K');
  await expect(codex.locator('sup')).toHaveCSS('font-size', '11px');
  data.details.publication.models[1].name = 'Claude Sonnet 4.6';
  expect(await receive('display', { data })).toBe(true);
  const model = claude.locator('.te-where-model');
  await expect(model).toHaveText('Claude Sonnet 4.6 ★H');
  expect(await model.evaluate(cell => cell.scrollWidth <= cell.clientWidth)).toBe(true);
  const projects = page.locator('[data-role=te-where-projects]');
  await expect(projects.locator('h2')).toContainText('Today · 2 sessions · 1 running');
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(projects.locator('h2')).toContainText('Today · 1 session');
  await expect(projects.locator('li small')).toHaveText('1 session');
});

test('MP1707-2: the Where midnight tick clears both Today lists until the next delivery', async ({ page }) => {
  const beforeMidnight = new Date('2026-11-04T23:59:00Z');
  const midnight = new Date('2026-11-05T00:00:00Z');
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(beforeMidnight);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell: { ...shell, range: 'today' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data: usageData() })).toBe(true);
  await page.getByRole('button', { name: 'Where' }).press('Enter');
  const sessions = page.locator('[data-role=te-where-sessions]');
  const projects = page.locator('[data-role=te-where-projects]');
  await expect(sessions).toContainText('Codex work');
  await expect(projects).toContainText('Shared workshop');
  await expect(projects.locator('h2 small')).toHaveText('Today · 2 sessions');

  expect(await receive('tick', { nowUnixMs: String(+midnight), reason: 'deadline' })).toBe(true);
  await expect(sessions).toContainText('No sessions recorded');
  await expect(projects).toContainText('No projects recorded');
  await expect(projects.locator('h2 small')).toHaveText('Today · 0 sessions');

  const fresh = usageData();
  fresh.history.usage.today.sessions[1].title = 'New day work';
  fresh.history.usage.today.projects[0].label = 'New day project';
  await page.clock.setFixedTime(midnight);
  expect(await receive('display', { data: fresh })).toBe(true);
  await expect(sessions).toContainText('New day work');
  await expect(projects).toContainText('New day project');
  await expect(projects.locator('h2 small')).toHaveText('Today · 2 sessions');
});

async function openWhere(page, data, instant = now) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(instant);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell: { ...shell, range: 'today' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.getByRole('button', { name: 'Where' }).click();
  return {
    receive,
    sessions: page.locator('[data-role=te-where-sessions]'),
    projects: page.locator('[data-role=te-where-projects]'),
  };
}

test('MP-07 and D698: capped subscriptions retain project totals, model order and observed effort', async ({ page }) => {
  const data = usageData();
  const ref1 = data.subscriptions[0].subscriptionRef;
  const today = data.history.usage.today;
  today.sessions = [today.sessions[0]];
  today.sessionCount = 4;
  today.otherSessions = { ...other, count: 3, tokens: tokens(12_000) };
  today.projects = [{ ...today.projects[0], tokens: tokens(21_000), sessions: 4 }];
  today.tokens = tokens(21_000);
  const costFixture = JSON.parse(readFileSync(new URL('../../../../testdata/cost-fixture/independent-cost.json', import.meta.url), 'utf8'));
  const modelTokens = costFixture.requests.outputOnly.totalTokens;
  today.subscriptionProjects = [
    { subscriptionRef: ref1, sessionCount: 3, otherProjects: 0,
      projects: [{ kind: 'repo', label: 'Shared workshop', tokens: 12_000, sessions: 3 }],
      models: [
        { model: 'model-b', tokens: modelTokens, effort: 'high', lastObservedAt: last },
        { model: 'model-a', tokens: 12_000 - modelTokens, effort: 'low', lastObservedAt: last },
      ] },
    { subscriptionRef: ref2, sessionCount: 1, otherProjects: 0,
      projects: [{ kind: 'repo', label: 'Shared workshop', tokens: 9_000, sessions: 1 }] },
  ];
  data.details.recentSessions = [];
  data.details.sessions = [];
  const { receive, sessions, projects } = await openWhere(page, data);
  await expect(projects.locator('li strong')).toHaveText('21K');
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(sessions.getByRole('row')).toHaveCount(0);
  await expect(sessions).toContainText('More sessions fall outside this list');
  await expect(sessions).not.toContainText('No sessions recorded');
  await expect(projects.locator('li b')).toHaveText('Shared workshop');
  await expect(projects.locator('li strong')).toHaveText('12K');
  await expect(projects.locator('li small')).toHaveText('3 sessions');
  await expect(projects.locator('h2')).toContainText('Today · 3 sessions');
  await expect(projects.locator('h2')).not.toHaveAttribute('aria-description', 'From the listed sessions');
  const keys = page.locator('[data-role=te-model-key]');
  const dial = page.locator('[data-role=te-dial]');
  for (const name of ['Usage', 'Where']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(keys.first()).toHaveAttribute('title', 'Bravo');
    await expect(keys.nth(1)).toHaveAttribute('title', 'Alpha');
    const plotted = await keys.evaluateAll(nodes => nodes.filter(node => !node.disabled)
      .map(node => ({ id: node.title, pos: node.getBoundingClientRect().x })));
    assertChartOrder(plotted, ['Bravo', 'Alpha'], name + ' capped subscription model keys');
    await expect(dial).toBeEnabled();
    await expect(page.locator('[data-role=te-detent].current')).toHaveText('H');
    await keys.nth(1).click();
    await expect(page.locator('[data-role=te-detent].current')).toHaveText('L');
    await keys.first().click();
  }
  expect(await receive('appearance', { ...appearance, showProjectNames: false })).toBe(true);
  await expect(projects.locator('li b')).toHaveText('Project name hidden');
  await expect(projects.locator('li strong')).toHaveText('12K');

  delete today.subscriptionProjects;
  expect(await receive('display', { data })).toBe(true);
  await expect(projects).toContainText('Project totals unavailable');
  await expect(projects.locator('li')).toHaveCount(0);
});


test('D698: the rich history-only fixture orders and enables scoped model keys on Usage and Where', async ({ page }) => {
  const data = usageData();
  const independent = JSON.parse(readFileSync(new URL('../../../../testdata/cost-fixture/independent-cost.json', import.meta.url), 'utf8'));
  const priced = independent.requests.outputOnly;
  const [claude, codex] = data.history.usage.today.sessions;
  claude.model = 'model-b';
  claude.effort = 'high';
  claude.tokens = { ...tokens(priced.totalTokens), input: priced.input, output: priced.output };
  claude.costState = 'priced';
  claude.costUsd = priced.expectedUsd;
  data.details.recentSessions = [];
  data.details.sessions = [];
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell: { ...shell, range: 'today' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  const keys = page.locator('[data-role=te-model-key]');
  const dial = page.locator('[data-role=te-dial]');
  for (const name of ['Usage', 'Where']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(keys.first()).toHaveAttribute('title', 'Bravo');
    await expect(keys.nth(1)).toHaveAttribute('title', 'Alpha');
    const plotted = await keys.evaluateAll(nodes => nodes.filter(node => !node.disabled)
      .map(node => ({ id: node.title, pos: node.getBoundingClientRect().x })));
    assertChartOrder(plotted, ['Bravo', 'Alpha'], name + ' model keys');
    await expect(dial).toBeEnabled();
    await expect(page.locator('[data-role=te-dot]')).toContainText('Bravo');
  }
  await expect(page.locator('[data-role=te-where-sessions] [data-reading]').first()).toHaveText('10K');
  await page.getByRole('button', { name: '1 · Codex', exact: true }).click();
  await expect(keys.first()).toHaveAttribute('title', 'Alpha');
  await expect(keys.nth(1)).toBeDisabled();
  await expect(dial).toBeEnabled();

  // One session arrives through both slices. Its lifetime count must not replace or add to the range count.
  data.details.recentSessions = [{ source: codex.source, model: codex.model, effort: codex.effort,
    totalTokens: 80_000, subscriptionRef: codex.subscriptionRef, sessionRef: codex.sessionRef, projectLabel: null,
    lastObservedAt: codex.lastObservedAt }];
  expect(await receive('display', { data })).toBe(true);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(keys.first()).toHaveAttribute('title', 'Bravo');
});
