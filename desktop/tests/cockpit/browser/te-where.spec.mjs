// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { assertChartOrder } from '../chart-order.mjs';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';
import { edgeClock, teEdgeFixture } from '../te-edge-fixture.mjs';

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
  await expect(projects.locator('h2')).toHaveAttribute('aria-description', 'Listed sessions');

  expect(await receive('appearance', { ...appearance, showProjectNames: false })).toBe(true);
  await expect(page.locator('[data-role=te-screen]')).not.toContainText(/Shared workshop|Codex work/);
  await expect(projects).toContainText('Project name hidden');
  await page.keyboard.press('t');
  await page.keyboard.press('t');
  await expect(sessions).toContainText('No sessions recorded');
  await expect(projects).toContainText('No projects recorded');
});

test.use({ timezoneId: 'UTC' });

test('CKP-01: a history-only running session stops at its deadline with no new display', async ({ page }) => {
  await page.addInitScript(() => {
    window.deadlines = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => {
      const message = JSON.parse(raw);
      if (message.type === 'nextDeadline') window.deadlines.push(message.deadlineUnixMs);
    } } } };
  });
  const data = usageData();
  data.details.sessions = [];
  for (const row of data.projection.rows) {
    row.expiresAt = null;
    for (const account of row.accounts) Object.assign(account, { freshUntil: null, windows: [], activity: [] });
  }
  const { receive, sessions, projects } = await openWhere(page, data);
  const session = sessions.getByRole('row').filter({ hasText: 'Claude work' });
  const deadline = String(Date.parse(last) + 10 * 60_000);
  await expect(session.locator('.te-where-status i')).toHaveCount(1);
  await expect(projects.locator('h2')).toContainText('Today · 2 sessions');
  await expect(session.locator('.te-where-status')).toHaveText('Running');
  await expect.poll(() => page.evaluate(() => window.deadlines.at(-1))).toBe(deadline);

  await page.clock.setFixedTime(new Date(Number(deadline)));
  expect(await receive('tick', { nowUnixMs: deadline, reason: 'deadline' })).toBe(true);
  await expect(session.locator('.te-where-status i')).toHaveCount(0);
  await expect(session.locator('.te-where-status')).toHaveText('10m ago');
  await expect(projects.locator('h2')).toContainText('Today · 2 sessions');
  await expect(projects.locator('h2')).not.toContainText('running');
  await expect.poll(() => page.evaluate(() => window.deadlines.at(-1))).not.toBe(deadline);
});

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
  await expect(session).toContainText('7m ago', { timeout: 1500 });
  await expect(session.locator('.te-where-status i')).toHaveCount(0);
});

test('D712 Where uses effort codes, vendor marks, compact token units and scoped session counts', async ({ page }) => {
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
  await expect(codex.locator('.te-where-model')).toContainText(/Alpha\s*M/);
  await expect(claude.locator('.te-where-model .star')).toHaveText('★');
  await expect(claude.locator('.te-where-status')).toHaveText('Running');
  await expect(codex.locator('.te-where-status')).toContainText('2h ago');
  await expect(codex.locator('[role=rowheader] .te-vendor')).toHaveCSS('width', '14px');
  await expect(codex.locator('.te-where-reading')).toContainText('1K');
  await expect(codex.locator('.te-where-reading small')).toHaveCSS('font-size', '11px');
  data.details.publication.models[1].name = 'Claude Sonnet 4.6';
  expect(await receive('display', { data })).toBe(true);
  const model = claude.locator('.te-where-model');
  await expect(model).toHaveText(/Sonnet 4.6\s*★H/);
  await expect(model.locator('.te-name')).toHaveAttribute('title', 'Claude Sonnet 4.6');
  expect(await model.evaluate(cell => cell.scrollWidth <= cell.clientWidth)).toBe(true);
  const projects = page.locator('[data-role=te-where-projects]');
  await expect(projects.locator('h2')).toHaveText('Today · 2 sessions · 1 project');
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(projects.locator('h2')).toContainText('Today · 1 session · 1 project');
  await expect(projects.locator('h2 small')).toHaveText('Listed sessions');
  await expect(projects.locator('li small')).toHaveText('1 session');
});

test('MP1707-2 + Q20: the Where midnight tick clears both Today lists, with the new-day sentence, until the next delivery', async ({ page }) => {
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
  await expect(projects.locator('h2')).toHaveText('Today · 2 sessions · 1 project');

  expect(await receive('tick', { nowUnixMs: String(+midnight), reason: 'deadline' })).toBe(true);
  await expect(sessions).toContainText('Nothing recorded today yet');
  await expect(projects).toContainText('Nothing recorded today yet');
  await expect(projects.locator('h2')).toHaveText('Today · 0 sessions');

  // AUD-02: the kept reply, drawn again on the new day, is still yesterday's; so is one that does not say its day.
  await page.clock.setFixedTime(midnight);
  for (const calculatedOn of ['2026-11-04', undefined]) {
    expect(await receive('display', { data: { ...usageData(), calculatedOn } })).toBe(true);
    // D895 Q20/B1: both lists still show the full new-day sentence until a current reply arrives.
    await expect(sessions).toHaveText('Nothing recorded today yet');
    await expect(projects.getByText('Nothing recorded today yet', { exact: true })).toBeVisible();
    await expect(projects.locator('h2')).toHaveText('Today · 0 sessions');
  }

  const fresh = usageData();
  fresh.calculatedOn = '2026-11-05';
  fresh.history.usage.today.sessions[1].title = 'New day work';
  fresh.history.usage.today.projects[0].label = 'New day project';
  expect(await receive('display', { data: fresh })).toBe(true);
  await expect(sessions).toContainText('New day work');
  await expect(projects).toContainText('New day project');
  await expect(projects.locator('h2')).toHaveText('Today · 2 sessions · 1 project');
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

test('#3165 Where keeps the selected plan visible when the language changes', async ({ page }) => {
  const { receive } = await openWhere(page, usageData());
  await page.keyboard.press('1');
  const column = page.locator('.te-where-labels .te-last-column');
  const plan = column.locator('.te-column-plan');
  for (const [locale, name] of [['en', 'Synthetic plan'], ['zh-CN', '模拟方案'], ['en', 'Synthetic plan']]) {
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    await expect(plan).toHaveText(name);
    await expect(plan).toHaveAttribute('title', name);
    await expect(plan).toBeInViewport({ ratio: 1 });
    await expect(plan).toHaveCSS('text-overflow', 'ellipsis');
    await expect(column.locator('small').first()).toBeInViewport({ ratio: 1 });
  }
});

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
  await expect(sessions).toContainText('More not listed');
  await expect(sessions).not.toContainText('No sessions recorded');
  await expect(projects.locator('li b')).toHaveText('Shared workshop');
  await expect(projects.locator('li strong')).toHaveText('12K');
  await expect(projects.locator('li small')).toHaveText('3 sessions');
  await expect(projects.locator('h2')).toContainText('Today · 3 sessions');
  await expect(projects.locator('h2')).not.toHaveAttribute('aria-description', 'Listed sessions');
  const keys = page.locator('[data-role=te-model-key]');
  const dial = page.locator('[data-role=te-dial]');
  for (const name of ['Usage', 'Where']) {
    await page.getByRole('button', { name, exact: true }).click();
    await expect(keys.first()).toHaveAttribute('title', 'Bravo');
    await expect(keys.nth(1)).toHaveAttribute('title', 'Alpha');
    const plotted = await keys.evaluateAll(nodes => nodes.filter(node => !node.disabled)
      .map(node => ({ id: node.title, pos: node.getBoundingClientRect().x })));
    assertChartOrder(plotted, ['Bravo', 'Alpha'], name + ' capped subscription model keys');
    await expect(dial).toBeDisabled();
    await keys.nth(1).click();
    await expect(page.locator('[data-role=te-dot]')).toContainText('Alpha');
    await keys.first().click();
    await expect(page.locator('[data-role=te-dot]')).toContainText('Bravo');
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
    await expect(dial).toBeDisabled();
    await expect(page.locator('[data-role=te-dot]')).toContainText('Bravo');
  }
  await expect(page.locator('[data-role=te-where-sessions] .te-where-reading').first()).toContainText('10K');
  await page.getByRole('button', { name: '1 · Codex', exact: true }).click();
  await expect(keys.first()).toHaveAttribute('title', 'Alpha');
  await expect(keys.nth(1)).toBeDisabled();
  await expect(dial).toBeDisabled();

  // One session arrives through both slices. Its lifetime count must not replace or add to the range count.
  data.details.recentSessions = [{ source: codex.source, model: codex.model, effort: codex.effort,
    totalTokens: 80_000, subscriptionRef: codex.subscriptionRef, sessionRef: codex.sessionRef, projectLabel: null,
    lastObservedAt: codex.lastObservedAt }];
  expect(await receive('display', { data })).toBe(true);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await expect(keys.first()).toHaveAttribute('title', 'Bravo');
});

test('D698-2 and D698-3: both pages use each observed configuration below the shared session cap', async ({ page }) => {
  const data = usageData();
  const { requests } = JSON.parse(readFileSync(new URL('../../../../testdata/cost-fixture/independent-cost.json', import.meta.url), 'utf8'));
  const { outputOnly: alpha, cacheWrite: bravo } = requests;
  const ref1 = data.subscriptions[0].subscriptionRef;
  const usage = data.history.usage;
  const [claude, codex] = usage.today.sessions;
  const mixed = alpha.totalTokens + bravo.totalTokens;
  const modelAlpha = { model: 'model-a', tokens: alpha.totalTokens, effort: 'low', lastObservedAt: start };
  const modelBravo = { model: 'model-b', tokens: bravo.totalTokens, effort: 'high', lastObservedAt: '2026-11-03T12:00:00Z' };
  data.details.recentSessions = [];
  data.details.sessions = [];
  usage.recent7d = { ...usage.today, sessions: [claude], tokens: tokens(9_000 + mixed), projectCount: 1,
    otherSessions: { ...other, count: 1, tokens: tokens(mixed) },
    subscriptionProjects: [{ subscriptionRef: ref1, sessionCount: 1, otherProjects: 0,
      projects: [{ kind: 'repo', label: 'Mixed model work', tokens: mixed, sessions: 1 }],
      models: [modelBravo, modelAlpha] }] };
  const oldTokens = { ...tokens(0), output: alpha.output, complete: false };
  usage.today = { ...usage.today, sessions: [claude], otherSessions: { ...other, count: 1, tokens: oldTokens },
    tokens: { ...claude.tokens, output: oldTokens.output, complete: false },
    subscriptionProjects: [{ subscriptionRef: ref1, sessionCount: 0, projects: [], otherProjects: 0,
      models: [{ ...modelAlpha, tokens: 0 }] }] };

  const { receive, sessions, projects } = await openWhere(page, data);
  await page.getByRole('button', { name: '1 · Codex' }).click();
  const keys = page.locator('[data-role=te-model-key]');
  const dial = page.locator('[data-role=te-dial]');
  const go = name => page.getByRole('button', { name, exact: true }).click();
  await expect(sessions.getByRole('row')).toHaveCount(0);
  await expect(projects.locator('li')).toHaveCount(0);
  await expect(projects.locator('h2')).toContainText('0 sessions');
  for (const name of ['Usage', 'Where']) {
    await go(name);
    await expect(keys.first()).toHaveAttribute('title', 'Alpha');
    await expect(keys.nth(1)).toBeDisabled();
    await expect(dial).toBeDisabled();
  }

  await go('7 days');
  for (const name of ['Usage', 'Where']) {
    await go(name);
    await expect(keys.first()).toHaveAttribute('title', 'Bravo');
    await expect(keys.nth(1)).toHaveAttribute('title', 'Alpha');
    const plotted = await keys.evaluateAll(nodes => nodes.filter(node => !node.disabled)
      .map(node => ({ id: node.title, pos: node.getBoundingClientRect().x })));
    assertChartOrder(plotted, ['Bravo', 'Alpha'], name + ' mixed-session keys in own-token order');
    await keys.first().click();
    await keys.nth(1).click();
    await expect(page.locator('[data-role=te-dot]')).toContainText('Alpha');
    await keys.first().click();
    await expect(page.locator('[data-role=te-dot]')).toContainText('Bravo');
  }
  await expect(sessions.getByRole('row')).toHaveCount(0);

  // With the thread listed, its representative model and effort still describe the whole session.
  usage.recent7d.sessions.push({ ...codex, effort: 'medium', tokens: tokens(mixed) });
  usage.recent7d.otherSessions = other;
  expect(await receive('display', { data })).toBe(true);
  await expect(sessions.getByRole('row')).toHaveCount(1);
  await keys.nth(1).click();
  await expect(page.locator('[data-role=te-dot]')).toContainText('Alpha');
});

test('MP1707-4 Where labels the selected project subtotal from capped legacy sessions', async ({ page }) => {
  const data = usageData();
  const today = data.history.usage.today;
  today.sessionCount = 4;
  today.otherSessions = { ...other, count: 2, tokens: tokens(20_000) };
  today.projects = [{ ...today.projects[0], tokens: tokens(30_000), sessions: 4 }];
  today.tokens = tokens(30_000);
  const { sessions, projects } = await openWhere(page, data);
  await expect(projects.locator('li strong')).toHaveText('30K');
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(sessions.getByRole('row')).toHaveCount(1);
  await expect(sessions).toContainText('Codex work');
  await expect(projects.locator('li b')).toHaveText('Shared workshop');
  await expect(projects.locator('li strong')).toHaveText('1K');
  await expect(projects.getByText('Listed sessions', { exact: false })).toBeVisible();
});

const independentCost = JSON.parse(readFileSync(new URL('../../../../testdata/cost-fixture/independent-cost.json', import.meta.url), 'utf8'));

function projectProvenanceData(current, capped, noProject) {
  const data = usageData();
  const today = data.history.usage.today;
  const [claude, codex] = today.sessions;
  const shared = today.projects[0];
  const codexTotal = capped ? 12_000 : codex.tokens.total;
  const sharedTotal = claude.tokens.total + codexTotal;
  today.sessions = capped ? [claude] : [claude, codex];
  if (capped) today.otherSessions = { ...other, count: 3, tokens: tokens(codexTotal) };
  today.projects = [{ ...shared, tokens: tokens(sharedTotal), sessions: capped ? 4 : 2 }];
  const independent = independentCost.requests.outputOnly;
  const bucket = { kind: 'none', label: null, tokens: independent.totalTokens, sessions: 1 };
  if (noProject) {
    today.sessions.push({ ...claude, sessionRef: '00000000000000a3', title: 'No project work', projectRef: null,
      projectKind: 'none', projectState: 'none', projectLabel: null, running: false,
      tokens: { ...tokens(bucket.tokens), input: independent.input, output: independent.output },
      costUsd: independent.expectedUsd, costState: 'priced' });
    today.projects.push({ ...shared, ref: 'unattributed', kind: bucket.kind, label: null,
      tokens: tokens(bucket.tokens), sessions: 1, subscriptionRefs: [claude.subscriptionRef], sources: ['claude'] });
  }
  today.projectCount = today.projects.length;
  today.sessionCount = today.sessions.length + today.otherSessions.count;
  today.tokens = tokens(sharedTotal + (noProject ? bucket.tokens : 0));
  if (current) today.subscriptionProjects = [
    { subscriptionRef: codex.subscriptionRef, sessionCount: capped ? 3 : 1, otherProjects: 0,
      projects: [{ kind: 'repo', label: shared.label, sessions: capped ? 3 : 1, tokens: codexTotal }] },
    { subscriptionRef: claude.subscriptionRef, sessionCount: noProject ? 2 : 1, otherProjects: 0,
      projects: [{ kind: 'repo', label: shared.label, sessions: 1, tokens: claude.tokens.total }, ...(noProject ? [bucket] : [])] },
  ];
  return data;
}

test('MP1707-5 every Where subtotal identifies the listed-session fallback', async ({ page }) => {
  const cases = [
    { current: false, capped: false }, { current: false, capped: true },
    { current: true, capped: false }, { current: true, capped: true },
  ];
  const { receive, projects } = await openWhere(page, projectProvenanceData(false, false, false));
  const label = projects.getByText('Listed sessions', { exact: false });
  const row = name => projects.locator('li').filter({ hasText: name }).locator('strong');
  const independentTokens = `${independentCost.requests.outputOnly.totalTokens / 1000}K`;
  for (const { current, capped } of cases) {
    await test.step(`${current ? 'current' : 'older'} engine with ${capped ? 'capped' : 'uncapped'} sessions`, async () => {
      await page.getByRole('button', { name: 'All', exact: true }).click();
      expect(await receive('display', { data: projectProvenanceData(current, capped, false) })).toBe(true);
      await expect(row('Shared workshop')).toHaveText(capped ? '21K' : '10K');
      await expect(label).toHaveCount(0);

      expect(await receive('display', { data: projectProvenanceData(current, capped, true) })).toBe(true);
      await expect(row('Shared workshop')).toHaveText(capped ? '9K' : '10K');
      await expect(row('No project')).toHaveText(independentTokens);
      await expect(projects.locator('h2')).toContainText('1 project');
      await expect(projects.locator('h2')).not.toContainText('2 projects');
      await expect.soft(label).toBeVisible({ timeout: 750 });
      if (capped) {
        const positions = await projects.locator('li').evaluateAll(rows => rows.map(row => ({
          id: row.querySelector('b').textContent, pos: row.getBoundingClientRect().top,
        })));
        assertChartOrder(positions, ['No project', 'Shared workshop'], 'Where listed-session project order');
      }

      await page.getByRole('button', { name: '1 · Codex' }).click();
      if (!current && capped) {
        await expect(projects).toContainText('Project totals unavailable');
        await expect(projects.locator('li')).toHaveCount(0);
      } else {
        await expect(row('Shared workshop')).toHaveText(current && capped ? '12K' : '1K');
      }
      if (!current && !capped) await expect.soft(label).toBeVisible({ timeout: 750 });
      else await expect(label).toHaveCount(0);

      await page.getByRole('button', { name: '2 · Claude Code' }).click();
      await expect(row('Shared workshop')).toHaveText('9K');
      await expect(row('No project')).toHaveText(independentTokens);
      if (current) await expect(label).toHaveCount(0);
      else await expect.soft(label).toBeVisible({ timeout: 750 });
    });
  }
});

test('#2050: Where lists running sessions first, then by recent activity, never by token count', async ({ page }) => {
  const data = usageData();
  const today = data.history.usage.today;
  const [claude, codex] = today.sessions;
  const session = (base, title, id, total, lastObservedAt, running = false) => ({ ...base, title, running, lastObservedAt,
    sessionRef: `00000000000000c${id}`, tokens: tokens(total) });
  today.sessions = [
    session(claude, 'Ended long ago', 1, 15_000_000, '2026-10-19T12:00:00Z'),
    session(claude, 'Ended yesterday', 2, 12_400_000, '2026-11-03T12:00:00Z'),
    session(claude, 'Running in history', 3, 6_000, '2026-11-04T12:21:00Z', true),
    // The live detail decides over the history flag, in both directions.
    session(claude, 'Running live', 4, 2_000, '2026-11-04T12:22:00Z'),
    session(claude, 'Idle live', 5, 40_000_000, '2026-11-04T12:24:00Z', true),
    // A history flag this old no longer counts as running.
    session(claude, 'Expired flag', 6, 50_000_000, '2026-11-04T11:00:00Z', true),
    session(codex, 'Other subscription', 7, 90_000_000, '2026-11-04T12:25:00Z'),
  ];
  today.sessionCount = today.sessions.length;
  data.details.sessions = [['4', 'running'], ['5', 'idle']].map(([id, state]) => ({ subscriptionRef: ref2,
    sessionRef: `00000000000000c${id}`, source: 'claude', model: 'model-a', effort: 'medium', rate: null, state,
    projectLabel: null, lastObservedAt: last }));
  const { receive, sessions, projects } = await openWhere(page, data);
  const names = sessions.locator('[role=rowheader] b');
  const summary = projects.locator('h2');
  const own = ['Running live', 'Running in history', 'Idle live', 'Expired flag', 'Ended yesterday', 'Ended long ago'];

  await expect(names).toHaveText([...own.slice(0, 2), 'Other subscription', ...own.slice(2)]);
  await expect(summary).toHaveText('Today · 7 sessions · 1 project');
  await expect(sessions.locator('.te-where-running')).toHaveCount(2);

  await page.getByRole('button', { name: '2 · Claude Code' }).click();
  await expect(names).toHaveText(own);
  await expect(summary).toContainText('Today · 6 sessions · 1 project');
  await expect(sessions.locator('.te-where-running')).toHaveCount(2);
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN' })).toBe(true);
  await expect(summary).toContainText('今天 6 个会话 · 1 个项目');
  await page.getByRole('button', { name: '全部', exact: true }).click();
  await expect(summary).toContainText('今天 7 个会话 · 1 个项目');
});

function pagedWhereData() {
  const data = usageData();
  const providers = [['cursor', 'Cursor'], ['gemini', 'Gemini CLI'], ['antigravity', 'Antigravity'], ['kimi', 'Kimi']];
  const today = data.history.usage.today;
  const seed = structuredClone(data.projection.rows[0]);
  const project = today.projects[0];
  const independent = independentCost.requests.outputOnly;
  for (const [index, [id, name]] of providers.entries()) {
    const subscriptionRef = `000000000000003${index}`;
    const row = { ...structuredClone(seed), id, vendorKey: id, name: { en: name, zh: name }, state: 'fresh', expiresAt: null,
      accounts: [{ ...seed.accounts[0], subscriptionRef }] };
    const existing = data.projection.rows.findIndex(row => row.id === id);
    if (existing === -1) data.projection.rows.push(row);
    else data.projection.rows[existing] = row;
    data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef });
    if (index < 2) continue;
    const total = id === 'kimi' ? independent.totalTokens : 4_000;
    today.sessions.push({ ...today.sessions[1], title: `${name} work`, sessionRef: `00000000000000b${index}`,
      source: id, subscriptionRef, lastObservedAt: id === 'kimi' ? '2026-11-04T12:26:00Z' : last, tokens: id === 'kimi' ? { ...tokens(total), input: independent.input, output: independent.output } : tokens(total),
      costUsd: id === 'kimi' ? independent.expectedUsd : null, costState: id === 'kimi' ? 'priced' : 'unpriced' });
    project.subscriptionRefs.push(subscriptionRef);
    project.sources.push(id);
    project.tokens = tokens(project.tokens.total + total);
    project.sessions++;
  }
  today.tokens = project.tokens;
  today.sessionCount = today.sessions.length;
  return data;
}

test('D732 Where pages the listed sessions while keeping the full six-subscription scope', async ({ page }) => {
  const data = pagedWhereData();
  const { receive, sessions, projects } = await openWhere(page, data);
  const title = page.locator('.te-screen > .te-top > .te-screen-title b');
  const bank = page.locator('[data-role=page-index]');
  const names = sessions.locator('[role=rowheader] b');
  const next = page.locator('[data-role=te-next]');
  await expect.soft(title).toHaveText('Where · All 6', { timeout: 1500 });
  await expect(bank).toHaveText('1/2');
  await expect.soft(names).toHaveText(['Claude work', 'Codex work'], { timeout: 1500 });
  await expect(projects.locator('li strong')).toHaveText('24K');
  await expect(projects.locator('h2')).toHaveText('Today · 4 sessions · 1 project');

  await next.click();
  await expect(bank).toHaveText('2/2');
  await expect.soft(names).toHaveText(['Kimi work', 'Antigravity work'], { timeout: 1500 });
  if (await names.count() === 2) {
    const positions = await names.evaluateAll(rows => rows.map(row => ({ id: row.textContent, pos: row.getBoundingClientRect().top })));
    assertChartOrder(positions, ['Kimi work', 'Antigravity work'], 'Where second-bank session order');
  }
  await expect(projects.locator('li strong')).toHaveText('24K');
  await expect(projects.locator('h2')).toHaveText('Today · 4 sessions · 1 project');
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN' })).toBe(true);
  await expect.soft(title).toHaveText('去向 · 全部 6 个', { timeout: 1500 });

  const today = data.history.usage.today;
  today.sessions = today.sessions.slice(0, 2);
  today.otherSessions = { ...other, count: 2, tokens: tokens(14_000) };
  expect(await receive('display', { data })).toBe(true);
  await expect.soft(sessions).toContainText('可能还有会话没列出', { timeout: 1500 });
  await expect(sessions).not.toContainText('没有会话记录');
  await expect.soft(names).toHaveCount(0, { timeout: 1500 });
  await expect(bank).toHaveText('2/2');
  await expect(projects.locator('li strong')).toHaveText('24K');
});

test('F06 / D732: Where distinguishes capped and empty banks across six subscriptions', async ({ page }, testInfo) => {
  const data = pagedWhereData();
  const today = data.history.usage.today;
  const [claude, codex, antigravity, kimi] = today.sessions;
  const scope = session => ({
    subscriptionRef: session.subscriptionRef, sessionCount: 1, otherProjects: 0,
    projects: [{ kind: 'repo', label: today.projects[0].label, tokens: session.tokens.total, sessions: 1 }],
  });
  const setRanking = (listed, omitted) => {
    today.sessions = listed;
    today.otherSessions = { ...other, count: omitted.length, tokens: tokens(omitted.reduce((sum, row) => sum + row.tokens.total, 0)) };
  };
  today.subscriptionProjects = [claude, codex, antigravity, kimi].map(scope);
  setRanking([claude, codex], [antigravity, kimi]);
  const { receive, sessions, projects } = await openWhere(page, data);
  const banks = page.locator('[data-role=page-index]');
  const names = sessions.locator('[role=rowheader] b');
  const next = page.locator('[data-role=te-next]');
  const projectTotal = `${(claude.tokens.total + codex.tokens.total + antigravity.tokens.total +
    independentCost.requests.outputOnly.totalTokens) / 1000}K`;

  await expect(names).toHaveText(['Claude work', 'Codex work']);
  assertChartOrder(await names.evaluateAll(rows => rows.map(row => ({ id: row.textContent, pos: row.getBoundingClientRect().top }))),
    ['Claude work', 'Codex work'], 'Where first-bank session order');
  await expect(sessions.getByText(/not listed|unlisted|fall outside/)).toHaveCount(0);
  await expect(projects.locator('li strong')).toHaveText(projectTotal);

  await next.click();
  await expect(banks).toHaveText('2/2');
  await expect(sessions).toContainText('2 not listed', { timeout: 1500 });
  await expect(sessions).not.toContainText('No sessions recorded');
  await expect(names).toHaveCount(0);
  await expect(projects.locator('li strong')).toHaveText(projectTotal);
  await expect(projects.locator('h2')).toHaveText('Today · 2 sessions listed · 1 project');
  const capture = async name => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: testInfo.outputPath(`f06-${name}.png`), scale: 'css' });
  };
  expect(await receive('appearance', { ...appearance, theme: 'day' })).toBe(true);
  await capture('silver-capped');
  expect(await receive('appearance', { ...appearance, theme: 'night', locale: 'zh-CN' })).toBe(true);
  await expect(sessions).toContainText('2 个会话未列出');
  await expect(projects.locator('h2')).toHaveText('今天 已列出 2 个会话 · 1 个项目');
  await capture('black-capped');
  expect(await receive('appearance', appearance)).toBe(true);

  setRanking([claude, codex, kimi], [antigravity]);
  expect(await receive('display', { data })).toBe(true);
  await expect(names).toHaveText(['Kimi work']);
  await expect(sessions).toContainText('1 not listed');
  await capture('black-partial');

  // An omitted session from page one says nothing about an empty page two.
  const codexScope = scope(codex);
  codexScope.sessionCount = 2;
  codexScope.projects[0].sessions = 2;
  codexScope.projects[0].tokens *= 2;
  today.subscriptionProjects = [scope(claude), codexScope];
  today.sessionCount = 3;
  today.projects = [{ ...today.projects[0], sessions: 3, tokens: tokens(11_000),
    subscriptionRefs: [claude.subscriptionRef, codex.subscriptionRef], sources: ['claude', 'codex'] }];
  today.tokens = today.projects[0].tokens;
  setRanking([claude, codex], [{ ...codex, sessionRef: '00000000000000c1' }]);
  expect(await receive('display', { data })).toBe(true);
  await expect(names).toHaveCount(0);
  await expect(sessions).toContainText('No sessions recorded');
  await expect(sessions).not.toContainText('not listed');
  await capture('black-empty');
});

test('ghglm-1709-8: Where names models supplied by either published list', async ({ page }) => {
  const data = usageData();
  const [current] = data.details.publication.models;
  data.details.publishedModels = [{ ...current, name: 'Old Alpha' }, { ...current, id: 'extra-0', name: 'Charlie' }];
  data.history.usage.today.sessions[0].model = 'extra-0';
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell: { ...shell, range: 'today' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.getByRole('button', { name: 'Where' }).click();
  const sessions = page.locator('[data-role=te-where-sessions]');
  await expect(sessions).toContainText('Charlie', { timeout: 2000 });
  await expect(sessions).toContainText('Alpha');
  await expect(sessions).not.toContainText('Old Alpha');
});

test('Projects ellipsizes rows and Alerts uses a three-pixel thumb', async ({ page }) => {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell: { ...shell, range: 'today' } })).toBe(true);
  expect(await receive('display', { data: usageData() })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  await page.keyboard.press('Meta+3');
  const name = page.locator('.te-where-session > span > b').first();
  await expect(name.locator('.te-name')).toHaveCSS('overflow-x', 'hidden', { timeout: 1500 });
  await expect(name.locator('.te-name')).toHaveCSS('text-overflow', 'ellipsis');
  await expect(page.locator('.te-where-status').last()).toHaveText('5m ago');
  await page.keyboard.press('l');
  expect(await page.locator('.te-screen > .te-lower').evaluate(node => getComputedStyle(node, '::-webkit-scrollbar').width)).toBe('3px');
});

function manySessions(count) {
  const data = usageData();
  const today = data.history.usage.today;
  const base = today.sessions[1];
  today.sessions = Array.from({ length: count }, (_, index) => ({ ...base, title: 'Work ' + (index + 1),
    sessionRef: '00000000000000b' + index, tokens: tokens(9_000 - index * 1_000) }));
  today.sessionCount = count;
  data.history.usage.recent7d = data.history.usage.recent30d = today;
  return data;
}
const box = locator => locator.evaluate(node => {
  const { x, y, width, height } = node.getBoundingClientRect();
  return { x, y, width, height };
});
const scrolled = list => list.evaluate(node => node.scrollTop);

test('#4239 detail links return to the same selection and open Models at the recorded effort', async ({ page }) => {
  const data = manySessions(8);
  // Alpha recommends Medium. This session used Low.
  data.history.usage.today.sessions[7].effort = 'low';
  const { sessions } = await openWhere(page, data);
  const row = sessions.getByRole('row').last();
  const details = page.locator('[data-role=te-where-details]');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  const offset = await scrolled(sessions);
  await expect(details).toContainText('Work 8');
  await details.locator('[data-member]').click();
  await expect(page.locator('[data-act="0"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(details).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(row).toBeFocused();
  await expect(details).toContainText('Work 8');
  await details.locator('[data-model]').click();
  await expect(page.locator('[data-act=page3]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-role=te-detent-key][data-act="effort:low"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('[data-back]').click();
  await expect(row).toBeFocused();
  await expect(details).toContainText('Work 8');
  expect(await scrolled(sessions)).toBe(offset);
});

for (const [way, close] of [
  ['the same model key', page => page.locator('[data-role=te-model-key]').first().click()],
  ['Esc', page => page.keyboard.press('Escape')],
]) {
  test(`#4658 ${way} brings back what a model key comparison replaced`, async ({ page }) => {
    const clock = '2026-12-30T12:30:00Z';
    const { sessions } = await openWhere(page, teEdgeFixture('where-details', clock), new Date(clock));
    const key = page.locator('[data-role=te-model-key]').first();
    const details = page.locator('[data-role=te-where-details]');
    const comparison = page.locator('.te-compare-head');
    const projects = page.locator('[data-role=te-where-projects]');

    await key.click();
    await expect(comparison).toBeVisible();
    await close(page);
    await expect(comparison).toHaveCount(0);
    await expect(details).toHaveCount(0);
    await expect(projects).toBeVisible();

    await sessions.locator('[data-session-title]').nth(2).click();
    const title = await details.locator('h2 > span').first().innerText();
    await key.click();
    await expect(comparison).toBeVisible();
    await expect(details).toHaveCount(0);
    await close(page);
    await expect(comparison).toHaveCount(0);
    await expect(details.locator('h2 > span').first()).toHaveText(title);

    // The details are still remembered after a visit to Models from the comparison title.
    await key.click();
    await comparison.getByRole('link').click();
    await page.locator('[data-back]').click();
    await expect(comparison).toBeVisible();
    await close(page);
    await expect(details.locator('h2 > span').first()).toHaveText(title);
  });
}

for (const locale of ['en', 'zh-CN']) {
  test(`#4239 Where has separate destinations and Usage restores its row in ${locale}`, async ({ page }) => {
    const data = manySessions(8);
    const today = data.history.usage.today;
    today.bindings = [];
    today.subscriptionProjects = [{ subscriptionRef: data.subscriptions[0].subscriptionRef, sessionCount: 8, projects: [], otherProjects: 0,
      models: [{ model: 'model-a', effort: 'medium', lastObservedAt: last, tokens: 10000 }] }];
    const { receive, sessions } = await openWhere(page, data);
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    const title = page.locator('.te-screen-title b'), back = page.locator('[data-back]');
    const model = page.locator('[data-role=te-model-key][aria-pressed=true]');
    const rows = sessions.getByRole('row');
    const original = await title.innerText();
    const detail = page.locator('[data-role=te-where-details]');
    const links = rows.first().getByRole('link');
    await expect(links).toHaveCount(2);
    await expect(links.first()).toHaveAccessibleName(locale === 'en' ? /Where for Codex/ : /去向/);
    await expect(links.last()).toHaveAccessibleName(locale === 'en' ? /Models for Alpha, effort/ : /模型/);
    for (const [key, index] of [['Home', 0], ['PageDown', 4], ['ArrowDown', 5], ['PageUp', 1], ['End', 7], ['ArrowUp', 6]]) {
      await page.keyboard.press(key);
      await expect(rows.nth(index)).toBeFocused();
    }
    const row = rows.nth(6);
    const offset = await scrolled(sessions);
    expect(offset).toBeGreaterThan(0);
    await page.keyboard.press('Enter');
    await expect(detail).toContainText('Work 7');
    await expect(row.locator('[data-session-title]')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Tab');
    await expect(row.locator('[data-member]')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(title).toContainText('Codex');
    await expect(rows.first().locator('.te-where-model .te-lead-mark')).toBeVisible();
    await expect(rows.first().locator('.te-where-tool .te-lead-mark')).toHaveCount(0);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect(detail).toContainText('Work 8');
    await page.keyboard.press('Escape');
    await expect(detail).toHaveCount(0);
    await expect(rows.last()).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(rows.last().locator('[data-model]')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-act=page3]')).toHaveAttribute('aria-pressed', 'true');
    await expect(model).toHaveAttribute('title', 'Alpha');
    await back.click();
    await expect(rows.last()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(title).toHaveText(original);
    await expect(row).toBeFocused();
    expect(await scrolled(sessions)).toBe(offset);
    await expect(detail).toContainText('Work 7');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(row.locator('[data-model]')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-act=page3]')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(row).toBeFocused();
    await expect(detail).toContainText('Work 7');
    await page.keyboard.press('Enter');
    await expect(detail).toHaveCount(0);
    await expect(row).toBeFocused();

    await page.keyboard.press('Meta+2');
    const usage = page.locator('.te-usage-row[data-lead]');
    const codex = usage.filter({ hasText: 'Codex' });
    await expect(codex.getByRole('link')).toHaveAccessibleName(locale === 'en' ? 'Codex · Usage' : 'Codex · 用量');
    await codex.click();
    await expect(title).toContainText('Codex');
    await expect(usage.first().locator('.te-lead-mark')).toBeVisible();
    await usage.first().click();
    await expect(model).toHaveAttribute('title', 'Alpha');
    await back.click();
    await expect(usage.first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-act=page3]')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await page.keyboard.press('0');
    await page.keyboard.press('Home');
    await expect(codex).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(title).toContainText('Codex');
    await page.keyboard.press('Escape');
    await expect(codex).toBeFocused();
  });
}
// A row is reachable when it is drawn whole inside the list's window.
async function expectInList(list, row) {
  await expect.poll(async () => {
    const outer = await box(list), inner = await box(row);
    return inner.y >= outer.y && inner.y + inner.height <= outer.y + outer.height;
  }).toBe(true);
}

for (const [locale, count] of [['en', 5], ['en', 8], ['zh-CN', 5], ['zh-CN', 8]]) {
  test(`#2044: ${count} Where sessions in ${locale} keep the header, show the visible range and reach every row`, async ({ page }, info) => {
    const { receive, sessions } = await openWhere(page, manySessions(count));
    const theme = locale === 'en' ? 'day' : 'night';
    expect(await receive('appearance', { ...appearance, locale, theme })).toBe(true);
    // The Deck's opening scale must be over before anything is measured.
    await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
    const rows = sessions.getByRole('row');
    const header = page.locator('.te-where-labels'), more = page.locator('[data-role=te-where-position]');
    const rail = page.locator('[data-role=te-where-rail]');
    for (const range of ['today', '7d', '30d']) {
      expect(await receive('shell', { ...shell, range })).toBe(true);
      await expect(rows).toHaveCount(count);
      await expect(more).toHaveText(locale === 'en' ? `1–4/${count}` : `1–4 / ${count}`);
      await expect(rail.locator('i')).toHaveCount(count);
      await expect(rail.locator('i[data-visible]')).toHaveCount(4);
      await expect(rail).toHaveCSS('width', '3px');
      await rail.hover();
      await expect(rail).toHaveCSS('width', '5px');
      await expect(more).toBeInViewport();
      expect(await scrolled(sessions)).toBe(0);
      const top = await box(page.locator('[data-role=te-screen] .te-top'));
      const headerBox = await box(header);
      // The four visible rows fill the rest of the upper area, 48 px each.
      for (let index = 0; index < 4; index++) {
        const row = await box(rows.nth(index));
        expect([row.y - top.y, row.height]).toEqual([40 + index * 48, 48]);
      }
      await rows.first().hover();
      await page.mouse.wheel(0, 2000);
      await expectInList(sessions, rows.last());
      expect(await box(header)).toEqual(headerBox);
      expect(await page.locator('[data-role=te-screen] .te-top').evaluate(node => node.scrollTop)).toBe(0);
      await expect(more).toHaveText(locale === 'en' ? `${count - 3}–${count}/${count}` : `${count - 3}–${count} / ${count}`);
      await expect(rail.locator('i').first()).not.toHaveAttribute('data-visible');
      await expect(rail.locator('i').last()).toHaveAttribute('data-visible');
      if (count === 8 && range === 'today') {
        const state = locale === 'en' ? '3296-sessions-silver-end' : '3296-sessions-black-end';
        const path = info.outputPath(state + '.png');
        await page.locator('[data-role=te-deck]').screenshot({ animations: 'disabled', path });
        await info.attach(state, { path, contentType: 'image/png' });
      }
      await page.mouse.wheel(0, -2000);
      await expectInList(sessions, rows.first());

      await page.keyboard.press('End');
      await expectInList(sessions, rows.last());
      await page.keyboard.press('Home');
      await expectInList(sessions, rows.first());
      await page.keyboard.press('PageDown');
      await expect(rows.nth(4)).toBeFocused();
      await expectInList(sessions, rows.nth(4));
      await page.keyboard.press('PageUp');
      await expectInList(sessions, rows.first());
    }
  });
}

test('#2044: a focused Where list scrolls by arrows, keeps its place across repaints and starts over in a new scope', async ({ page }) => {
  const data = manySessions(8);
  const { receive, sessions } = await openWhere(page, data);
  const rows = sessions.getByRole('row');
  await sessions.focus();
  await page.keyboard.press('ArrowDown');
  await expect(rows.first()).toBeFocused();
  await expect.poll(() => scrolled(sessions)).toBe(0);
  // Arrows belong to the focused list: the deck does not select a subscription.
  await expect(page.getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('ArrowUp');
  await expect.poll(() => scrolled(sessions)).toBe(0);
  await page.keyboard.press('End');
  await expectInList(sessions, rows.last());
  const offset = await scrolled(sessions);
  data.history.usage.today.sessions[7].title = 'Renamed work';
  expect(await receive('display', { data })).toBe(true);
  await expect(rows.last()).toContainText('Renamed work');
  expect(await scrolled(sessions)).toBe(offset);
  await expect(rows.last()).toBeFocused();
  expect(await receive('shell', { ...shell, range: '7d' })).toBe(true);
  await expect.poll(() => scrolled(sessions)).toBe(0);
});

test('#2044: the wheel scrolls the Where list from the text of a row, not only from the space between', async ({ page }) => {
  const data = manySessions(8);
  Object.assign(data.history.usage.today.sessions[1], { running: true, lastObservedAt: last });
  const { sessions } = await openWhere(page, data);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  await page.evaluate(() => document.fonts.ready);
  const position = page.locator('[data-role=te-where-position]');
  // A clipping box that keeps the deck's `overscroll-behavior: none` stops the wheel before it reaches the list.
  expect(await sessions.evaluate(list => [...list.querySelectorAll('*')].filter(node => {
    const style = getComputedStyle(node);
    return style.overflowY === 'hidden' && style.overscrollBehaviorY !== 'auto';
  }).map(node => node.tagName + '.' + node.className))).toEqual([]);
  // Running and ended state cells are drawn differently. Running sessions sort first, so find that row by its title.
  const rows = sessions.getByRole('row');
  const running = rows.filter({ hasText: 'Work 2' });
  await expect(running.locator('.te-where-status')).toContainText('Running');
  for (const ended of [rows.nth(1), rows.nth(2)]) {
    await expect(ended.locator('.te-where-status')).toContainText('ago');
  }
  for (const [row, cell] of [[running, '.te-where-status'], [rows.nth(1), 'b'], [rows.nth(1), '.te-where-tool .te-name'],
    [rows.nth(1), '.te-where-status'], [rows.nth(2), '.te-where-status'], [rows.nth(1), '.te-where-model .te-name'],
    [rows.nth(1), 'strong']]) {
    await page.keyboard.press('Home');
    await expect.poll(() => scrolled(sessions)).toBe(0);
    await row.locator(cell).hover();
    await page.mouse.wheel(0, 2000);
    await expect(position, `${row} ${cell}`).toHaveText('5–8/8');
  }
});

test('#2044: four Where sessions show no count, and an unlisted-session notice stays in view with them', async ({ page }) => {
  const data = manySessions(4);
  const { receive, sessions } = await openWhere(page, data);
  const more = page.locator('[data-role=te-where-more]');
  await expect(sessions.getByRole('row')).toHaveCount(4);
  await expect(more).toHaveCount(0);
  await expect(page.locator('[data-role=te-where-position]')).toHaveCount(0);
  await expect(page.locator('[data-role=te-where-rail]')).toHaveCount(0);
  await expect(sessions).not.toHaveAttribute('tabindex', '0');
  const today = data.history.usage.today;
  today.otherSessions = { ...other, count: 3, tokens: tokens(12_000) };
  expect(await receive('display', { data })).toBe(true);
  await expect(more).toHaveText('More not listed');
  await expect(more).toBeInViewport();
  expect(await sessions.evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);
});

function withUnassignedSessions(data, sources) {
  const today = data.history.usage.today;
  const entries = today.sessions.slice(-sources.length);
  today.bindings = sources.map((source, index) => {
    const session = entries[index];
    Object.assign(session, { source, subscriptionRef: null });
    return { source, state: 'unbound', subscriptionRef: null, sessions: 1,
      reason: 'signed_out_at_read', pricedTokens: 0, tokens: session.tokens, costUsd: null };
  });
  return data;
}

test('Where names unassigned tools in both languages', async ({ page }) => {
  const data = manySessions(4);
  const [claude, codex] = usageData().history.usage.today.sessions;
  withUnassignedSessions(data, [codex.source, claude.source, 'claude-code', 'Unknown CLI']);
  const { receive, sessions } = await openWhere(page, data);
  for (const locale of ['en', 'zh-CN']) {
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    await expect(sessions.locator('.te-where-tool')).toHaveText(['Codex', 'Claude Code', 'Claude Code', 'Unknown CLI']);
  }
});

test('#4409 Where counts two projects and keeps the unassigned tokens in their own row', async ({ page }) => {
  const { receive, projects } = await openWhere(page, teEdgeFixture('where-no-project'), new Date(edgeClock));
  for (const [locale, heading, bucket] of [['en', '2 projects', 'No project'], ['zh-CN', '2 个项目', '没有项目']]) {
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    await expect(projects.locator('h2')).toContainText(heading);
    await expect(projects.locator('li strong')).toHaveText(['8K', '7K', '6K']);
    await expect(projects.locator('li').last()).toContainText(bucket);
  }
});

test('Where capture keeps all four tool names whole and clear of the status column', async ({ page }) => {
  const { receive, sessions, projects } = await openWhere(page, teEdgeFixture('where-unassigned'), new Date(edgeClock));
  const rows = sessions.getByRole('row');
  for (const theme of ['day', 'night']) {
    for (const locale of ['en', 'zh-CN']) {
      expect(await receive('appearance', { ...appearance, theme, locale, reduceMotion: true })).toBe(true);
      await expect(rows.locator('.te-where-tool')).toHaveText(['Codex', 'Claude Code', 'GitHub Copilot', 'local-cli']);
      await expect(rows.locator('.te-where-model .te-lead-mark')).toHaveCount(4);
      await expect(rows.locator('.te-where-tool .te-lead-mark')).toHaveCount(1);
      await expect(projects.locator('li strong')).toHaveText('8K');
      await expect(projects.locator('li small')).toHaveText(locale === 'en' ? '1 session' : '1 个会话');
      await page.evaluate(() => document.fonts.ready.then(() => true));
      const measurements = await rows.evaluateAll(nodes => nodes.map(row => {
        const title = row.querySelector('b');
        const tool = row.querySelector('.te-where-tool');
        const text = document.createRange();
        text.selectNodeContents(tool.querySelector('.te-name'));
        const bounds = text.getBoundingClientRect();
        return {
          mark: !!row.querySelector('.te-vendor'),
          titleLeft: title.getBoundingClientRect().left,
          toolLeft: bounds.left,
          lines: text.getClientRects().length,
          fits: bounds.right <= tool.getBoundingClientRect().right && tool.scrollWidth <= tool.clientWidth,
          clear: bounds.right < row.querySelector('.te-where-status').getBoundingClientRect().left,
        };
      }));
      expect(measurements.map(row => row.mark)).toEqual([true, true, true, true]);
      await expect(rows.locator('.te-where-tool [role=link]')).toHaveCount(1);
      for (const row of measurements) {
        expect(row.titleLeft).toBe(measurements[0].titleLeft);
        expect(row.toolLeft).toBe(row.titleLeft);
        expect(row.lines).toBe(1);
        expect(row.fits).toBe(true);
        expect(row.clear).toBe(true);
      }
    }
  }
});

test('Where aligns tool names for known and unknown accounts', async ({ page }) => {
  const data = manySessions(2);
  withUnassignedSessions(data, [data.history.usage.today.sessions[1].source]);
  const { receive, sessions } = await openWhere(page, data);
  const headers = sessions.getByRole('rowheader');
  for (const theme of ['day', 'night']) {
    expect(await receive('appearance', { ...appearance, theme, reduceMotion: true })).toBe(true);
    await expect(headers.first().locator('.te-vendor')).toHaveCount(1);
    await expect(headers.last().locator('.te-vendor')).toHaveCount(1);
    const edges = await headers.evaluateAll(nodes => nodes.map(header =>
      Array.from(header.querySelectorAll('.te-name'), text => text.getBoundingClientRect().left)));
    expect(edges[0]).toHaveLength(2);
    expect(edges[1]).toEqual(edges[0]);
  }
});

// #3293: the unconfirmed heading takes a row's height, so three sessions and the heading fill the list.
for (const locale of ['en', 'zh-CN']) {
  test(`#3293: a list filled by the unconfirmed heading keeps the unlisted notice in view (${locale})`, async ({ page }) => {
    const data = manySessions(3);
    // Two unconfirmed sessions the history does not list; two reasons give the longest reason sentence.
    data.history.usage.today.bindings = ['signed_out_at_read', 'two_accounts'].map(reason => ({ source: 'codex',
      state: 'unbound', subscriptionRef: null, sessions: 1, reason, pricedTokens: 0, tokens: tokens(4_000), costUsd: null }));
    const { receive, sessions } = await openWhere(page, data);
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    await page.getByRole('button', { name: '1 · Codex' }).click();
    await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
    await page.evaluate(() => document.fonts.ready.then(() => 0));
    await expect(sessions.getByRole('row')).toHaveCount(3);
    const heading = sessions.locator('.te-where-unconfirmed'), more = page.locator('[data-role=te-where-more]');
    await expect(more).toHaveText(locale === 'en' ? 'More not listed' : '还有会话未列出');
    await expect(more).toBeInViewport();
    expect(await sessions.evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);
    // The floating notice covers none of the heading's text.
    const notice = await box(more);
    const lines = await heading.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return [...range.getClientRects()].map(({ left, right, top, bottom }) => ({ left, right, top, bottom }));
    });
    expect(lines.filter(line => line.left < notice.x + notice.width && line.right > notice.x &&
      line.top < notice.y + notice.height && line.bottom > notice.y)).toEqual([]);
  });
}

// #3293: the unconfirmed group's heading takes a row's place, so the counter names the session rows really in view.
for (const [own, unconfirmed, top, bottom] of [[0, 5, '1–3/5', '2–5/5'], [2, 2, '1–3/4', '2–4/4'], [0, 4, '1–3/4', '1–4/4']]) {
  test(`#3293: ${own} confirmed and ${unconfirmed} unconfirmed sessions are counted as they are in view`, async ({ page }) => {
    const data = manySessions(own + unconfirmed);
    data.history.usage.today.sessions.slice(own).forEach(session => { session.subscriptionRef = null; });
    data.history.usage.today.bindings = [{ source: 'codex', state: 'unbound', subscriptionRef: null, sessions: unconfirmed,
      reason: 'signed_out_at_read', pricedTokens: 0, tokens: tokens(4_000), costUsd: null }];
    const { sessions } = await openWhere(page, data);
    await page.getByRole('button', { name: '1 · Codex' }).click();
    await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
    await expect(sessions.getByRole('row')).toHaveCount(own + unconfirmed);
    const position = page.locator('[data-role=te-where-position]');
    // The session rows drawn whole inside the list's box, by their place in the list.
    const inView = () => sessions.evaluate(list => {
      const view = list.getBoundingClientRect();
      const places = [...list.querySelectorAll('.te-where-session')].flatMap((row, index) => {
        const { top, bottom } = row.getBoundingClientRect();
        return top >= view.top - 1 && bottom <= view.bottom + 1 ? [index + 1] : [];
      });
      return `${places[0]}–${places.at(-1)}/${list.querySelectorAll('.te-where-session').length}`;
    });
    await expect(position).toHaveText(top);
    expect(await inView()).toBe(top);
    await sessions.evaluate(list => { list.scrollTop = list.scrollHeight; });
    await expect(position).toHaveText(bottom);
    expect(await inView()).toBe(bottom);
    await sessions.evaluate(list => { list.scrollTop = 0; });
    await expect(position).toHaveText(top);
  });
}

test('#2044: unassigned sessions count towards the visible range and can be reached', async ({ page }) => {
  const data = manySessions(6);
  const today = data.history.usage.today;
  today.sessions.slice(3).forEach(session => { session.subscriptionRef = null; });
  today.bindings = [{ source: 'claude', state: 'unbound', subscriptionRef: null, sessions: 3,
    reason: 'signed_out_at_read', pricedTokens: 0, tokens: tokens(12_000), costUsd: null }];
  const { sessions } = await openWhere(page, data);
  const rows = sessions.getByRole('row');
  await expect(rows).toHaveCount(6);
  await expect(page.locator('[data-role=te-where-position]')).toHaveText('1–4/6');
  // The account sentence stands alongside the count.
  await expect(page.locator('[data-role=te-where-more]')).toHaveCount(0);
  await expect(page.locator('[data-role=te-where-account]')).toContainText('3 more with an unknown account');
  await page.keyboard.press('End');
  await expectInList(sessions, rows.last());
  await expect(rows.last()).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-back]')).toHaveCount(0);
});

test('#3295: an unconfirmed session in a scoped Where opens nothing', async ({ page }) => {
  const data = manySessions(2);
  const { sessions: listed } = data.history.usage.today;
  listed[1].subscriptionRef = null;
  const { sessions } = await openWhere(page, data);
  await page.keyboard.press('1');
  const rows = sessions.getByRole('row');
  await expect(rows.first().locator('.te-where-model .te-lead-mark')).toBeVisible();
  await expect(rows.locator('.te-where-tool .te-lead-mark')).toHaveCount(0);
  await expect(sessions.locator(`[data-lead="${listed[1].sessionRef}"]`)).toHaveCount(0);
});

for (const how of ['number key', 'subscription key']) {
  test(`#2044: the page under a subscription wipe stays where the Where list was scrolled: ${how}`, async ({ page }) => {
    const { sessions } = await openWhere(page, manySessions(8));
    await page.keyboard.press('End');
    const offset = await scrolled(sessions);
    expect(offset).toBeGreaterThan(0);
    await page.locator('[data-role=te-screen]').evaluate(screen => new MutationObserver(() => {
      const old = screen.querySelector('.te-ghost .te-where-sessions');
      if (old) window.ghostOffset = old.scrollTop;
    }).observe(screen, { childList: true }));
    if (how === 'number key') await page.keyboard.press('1');
    else await page.locator('[data-act="0"]').click();
    await expect.poll(() => page.evaluate(() => window.ghostOffset)).toBe(offset);
  });
}

// Every piece of text and every vendor mark of the rows in view, against the floating notice.
const covered = list => list.evaluate(node => {
  const view = node.getBoundingClientRect(), notice = node.querySelector('[data-role=te-where-more]')
    ?? node.parentElement.querySelector('[data-role=te-where-more]');
  const box = notice.getBoundingClientRect(), hits = [];
  const meets = r => r.width > 0 && r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
  for (const row of node.querySelectorAll('.te-where-session')) {
    const own = row.getBoundingClientRect();
    if (own.bottom <= view.top + 1 || own.top >= view.bottom - 1) continue;
    for (const mark of row.querySelectorAll('.te-vendor')) if (meets(mark.getBoundingClientRect())) hits.push('mark');
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let text; (text = walker.nextNode());) {
      if (!text.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      // An ellipsized name draws only as far as its box.
      const clip = text.parentElement.getBoundingClientRect();
      for (const r of range.getClientRects()) {
        const right = Math.min(r.right, clip.right);
        if (meets({ left: r.left, right, top: r.top, bottom: r.bottom, width: right - r.left })) hits.push(text.textContent.trim());
      }
    }
  }
  return hits;
});

function noticeData(fixture) {
  const data = manySessions(fixture === 'unassigned' ? 6 : 8);
  const today = data.history.usage.today;
  today.sessions.slice(3, 6).forEach(session => { session.subscriptionRef = null; });
  today.bindings = ['signed_out_at_read', 'two_accounts', 'imported_without_session'].map(reason => ({ source: 'claude',
    state: 'unbound', subscriptionRef: null, sessions: 1, reason, pricedTokens: 0, tokens: tokens(4_000), costUsd: null }));
  if (fixture === 'running') {
    today.sessions.forEach(session => { session.running = true; session.lastObservedAt = '2026-11-04T12:21:00Z'; });
  }
  if (fixture !== 'unassigned') today.otherSessions = { ...other, count: 3, tokens: tokens(12_000) };
  return data;
}

for (const fixture of ['unlisted', 'running']) {
  for (const [theme, locale] of [['day', 'en'], ['day', 'zh-CN'], ['night', 'en'], ['night', 'zh-CN']]) {
    test(`#2044: the floating Where notice covers no row text: ${fixture}, ${theme}, ${locale}`, async ({ page }) => {
      const { receive, sessions } = await openWhere(page, noticeData(fixture));
      expect(await receive('appearance', { ...appearance, theme, locale, reduceMotion: true })).toBe(true);
      await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
      await page.evaluate(() => document.fonts.ready);
      const notice = page.locator('[data-role=te-where-more]');
      const labels = page.locator('[data-role=te-screen] .te-where-labels small');
      for (const step of ['Home', 'ArrowDown', 'End']) {
        if (step === 'ArrowDown') await sessions.focus();
        await page.keyboard.press(step);
        await expect.poll(() => covered(sessions)).toEqual([]);
      }
      const own = await box(notice), first = await box(labels.nth(0)), last = await box(labels.nth(2));
      expect(own.x).toBeGreaterThanOrEqual(first.x);
      // The notice fits beneath the last column's heading and above the first row.
      expect(own.y + own.height).toBeLessThanOrEqual((await box(sessions)).y);
      expect([own.x, own.x + own.width]).toEqual([last.x, last.x + 100]);
      // The full sentence stays one hover away, and a cut one says so.
      await expect(notice).toHaveAttribute('title', await notice.textContent());
      expect(await notice.evaluate(node => getComputedStyle(node).textOverflow)).toBe('ellipsis');
      await expect.poll(() => notice.evaluate(node => {
        const r = node.getBoundingClientRect();
        const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
        return hit === node ? 'notice' : hit?.outerHTML.slice(0, 120);
      })).toBe('notice');
      // The wheel over the notice still moves the list.
      await page.keyboard.press('Home');
      await notice.hover();
      await page.mouse.wheel(0, 2000);
      await expect.poll(() => scrolled(sessions)).toBeGreaterThan(0);
      // The three column names keep one baseline beside the range.
      const bottoms = await labels.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().bottom));
      expect(Math.max(...bottoms) - Math.min(...bottoms)).toBeLessThanOrEqual(1);
    });
  }
}

test('#2044: the page under a range wipe stays where the Where list was scrolled', async ({ page }) => {
  const { sessions } = await openWhere(page, manySessions(8));
  await page.keyboard.press('End');
  const offset = await scrolled(sessions);
  expect(offset).toBeGreaterThan(0);
  await page.locator('[data-role=te-screen]').evaluate(screen => new MutationObserver(() => {
    const old = screen.querySelector('.te-ghost .te-where-sessions');
    if (old) window.ghostOffset = old.scrollTop;
  }).observe(screen, { childList: true }));
  await page.keyboard.press('t');
  await expect.poll(() => page.evaluate(() => window.ghostOffset)).toBe(offset);
});

test('#2118 unpublished models keep their names and tokens on Where and Usage', async ({ page }, info) => {
  const data = usageData();
  const ref = data.subscriptions[0].subscriptionRef;
  const seed = data.history.usage.today.sessions[1];
  const named = { ...seed, model: 'unknown', modelDisplay: 'Aurora', tokens: tokens(3000) };
  const unreadable = { ...seed, sessionRef: '00000000000000a3', model: 'unknown', tokens: tokens(2000) };
  delete unreadable.modelDisplay;
  data.history.usage.today = { ...data.history.usage.today, bindings: [], sessions: [named, unreadable],
    subscriptionProjects: [{ subscriptionRef: ref, sessionCount: 2, projects: [], otherProjects: 0,
      models: [{ model: 'unknown', modelDisplay: 'Aurora', effort: null, lastObservedAt: last, tokens: 3000 }] }] };
  await openWhere(page, data);
  await page.getByRole('button', { name: '1 · Codex' }).click();
  const where = page.locator('[data-role=te-where-sessions]');
  for (const [name, count] of [['Aurora · Unlisted', '3K'], ['Unknown model', '2K']]) {
    const row = where.getByRole('row').filter({ hasText: name });
    await expect(row).toContainText(count);
    await expect(row.locator('.star')).toHaveCount(0);
    await expect(row).not.toHaveAttribute('data-lead');
    await expect(row.getByRole('button')).toHaveCount(1);
    await expect(row.getByRole('link')).toHaveCount(0);
  }
  await expect(where.getByText('unknown', { exact: true })).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  const model = where.getByRole('row').filter({ hasText: 'Aurora · Unlisted' }).locator('.te-where-model');
  const gap = await model.evaluate(node => {
    const [name, marker] = node.children;
    return marker.getBoundingClientRect().top - name.getBoundingClientRect().bottom;
  });
  expect(gap).toBe(8);
  await page.locator('[data-role=te-deck]').screenshot({ path: info.outputPath('where-unlisted.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  const usage = page.locator('[data-role=te-usage-rows]').getByRole('row').filter({ hasText: 'Aurora' });
  await expect(usage.getByTitle('Aurora · Unlisted', { exact: true })).toHaveText('Aurora');
  await expect(usage).not.toHaveAttribute('data-lead');
  await expect(usage).toHaveAccessibleName(/Read only$/);
  await expect(usage.locator('.te-unlisted')).toHaveText('· Unlisted');
  await expect(usage).toContainText('3K');
  await expect(usage.locator('.star')).toHaveCount(0);
});

for (const [locale, words] of Object.entries({
  en: { quota: 'Quota', usage: 'Usage', models: 'Models', where: 'Where', asOf: 'As of Nov 4', offer: 'History not allowed yet',
    allow: 'Allow history…', missing: 'Local history not found', unread: 'No readings yet',
    undated: ['12 sessions', 'Listed sessions'], dated: ['12 sessions listed', 'As of Nov 4'] },
  'zh-CN': { quota: '额度', usage: '用量', models: '模型', where: '去向', asOf: '截至 11月4日', offer: '尚未授权读取历史',
    allow: '允许读取历史…', missing: '没有找到本机历史', unread: '还没有读数',
    undated: ['12 个会话', '按列表中的会话统计'], dated: ['已列出 12 个会话', '截至 11月4日'] },
})) {
  const openLocalised = async (page, data, range, at = '2026-11-04T23:59:00Z') => {
    await page.addInitScript(() => {
      window.sent = [];
      window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
    });
    await page.setViewportSize({ width: 580, height: 528 });
    await page.clock.setFixedTime(new Date(at));
    await page.goto('/?skin=te&pageId=' + pageId);
    const send = commands();
    const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
    expect(await receive('load', { appearance: { ...appearance, locale }, shell: { ...shell, range } })).toBe(true);
    expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
    expect(await receive('display', { data })).toBe(true);
    await page.getByRole('button', { name: words.where, exact: true }).press('Enter');
    return { receive, lower: page.locator('[data-role=te-screen] > .te-lower'),
      sessions: page.locator('[data-role=te-where-sessions]'), projects: page.locator('[data-role=te-where-projects]') };
  };

  test(`CKP-03 ${locale}: a seven-day Where kept past midnight shows its counted day in full`, async ({ page }) => {
    const { receive, sessions, projects } = await openLocalised(page, usageData(), '7d');
    const retained = page.locator('[data-role=te-where-retained]');
    await expect(sessions).toContainText('Codex work');
    await expect(retained).toHaveCount(0);
    expect(await receive('tick', { nowUnixMs: String(Date.parse('2026-11-05T00:00:00Z')), reason: 'deadline' })).toBe(true);
    await expect(retained).toHaveText(words.asOf);
    await expect(sessions).toContainText('Codex work');
    await expect(projects).toContainText('Shared workshop');
    // The dated heading stays inside the screen.
    const [date, box] = await Promise.all([retained.boundingBox(), projects.boundingBox()]);
    expect(date.x + date.width).toBeLessThanOrEqual(box.x + box.width + 0.5);
    expect(await projects.locator('h2').evaluate(h => h.scrollWidth - h.clientWidth)).toBeLessThanOrEqual(0);
    expect(await projects.locator('h2 small').evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
  });

  for (const range of ['7d', '30d']) {
    test(`CKP-03 ${locale}: the dated ${range} heading of a selected subscription stays on one line`, async ({ page }) => {
      const data = usageData();
      const today = data.history.usage.today;
      const codex = today.sessions[1];
      const sessions = Array.from({ length: 12 }, (_, index) => ({ ...codex, sessionRef: `00000000000000b${index.toString(16)}`,
        running: index < 2, lastObservedAt: index < 2 ? '2026-11-04T23:58:00Z' : last }));
      data.history.usage.recent7d = data.history.usage.recent30d = { ...today, sessions, sessionCount: sessions.length };
      const { receive, projects } = await openLocalised(page, data, range);
      await page.getByRole('button', { name: '1 · Codex' }).click();
      // The count stands in the conclusion; activity and provenance stand at the right edge.
      const heading = projects.locator('h2'), edge = heading.locator('small');
      const project = projects.locator('li').first();
      await expect(heading).toContainText(words.undated[0]);
      await expect(edge).toHaveText(words.undated[1]);
      await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations({ subtree: true })
        .filter(animation => animation.effect?.getTiming().iterations !== Infinity).map(a => a.finished)));
      const height = () => projects.locator('h2').evaluate(h => h.offsetHeight);
      const before = { height: await height(), top: (await project.boundingBox()).y };
      expect(await receive('tick', { nowUnixMs: String(Date.parse('2026-11-05T00:00:00Z')), reason: 'deadline' })).toBe(true);
      await expect(heading).toContainText(words.dated[0]);
      await expect(edge).toHaveText(words.dated[1]);
      // The right edge ends in an ellipsis when too long, which would hide the date without changing the height.
      expect(await edge.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
      expect(await height()).toBe(before.height);
      expect((await project.boundingBox()).y).toBeCloseTo(before.top, 1);
      // One 20 px line (a second would make it 40), not merely the same two lines as before.
      expect(before.height).toBeLessThan(30);
    });
  }

  test(`CKP-05 ${locale}: Where offers the history permission and names unavailable history`, async ({ page }) => {
    // Only Antigravity's history is allowed separately from its quota (#2145).
    const fixtures = JSON.parse(readFileSync(new URL('../../shared/provider-surfaces.json', import.meta.url)));
    const data = fixtures['antigravity-quota-only'].display;
    const history = usageData().history;
    history.usage.today = history.usage.recent30d;
    data.history = { ...history, providerHistory: [{ tool: 'antigravity', availability: 'not_detected' }] };
    // Noon: the fixture's quota reading (60 % left) is still current.
    const { receive, lower, sessions, projects } = await openLocalised(page, data, 'today', '2026-11-04T12:00:00Z');
    await page.getByRole('button', { name: /Antigravity/ }).first().click();
    await expect(sessions).toHaveText(words.missing);
    await expect(projects.getByText(words.missing, { exact: true })).toBeVisible();

    expect(await receive('detected', { tools: [{ id: 'antigravity', name: 'Antigravity', detected: true, historyConsentPending: true }] })).toBe(true);
    await expect(lower.getByText(words.offer, { exact: true })).toBeVisible();
    await expect(sessions).toHaveCount(0);
    await lower.getByRole('button', { name: words.allow, exact: true }).click();
    expect(await page.evaluate(() => window.sent.filter(m => m.action === 'historyConsent').map(m => m.key))).toEqual(['antigravity']);

    // The quota of this subscription was read, so no page with the offer may say that nothing was.
    const top = page.locator('[data-role=te-screen] > .te-top');
    await page.getByRole('button', { name: words.quota, exact: true }).click();
    await expect(top).toContainText('60');
    for (const name of [words.usage, words.models, words.where]) {
      await page.getByRole('button', { name, exact: true }).click();
      await expect(top.locator('.te-screen-title')).toContainText(name);
      await expect(lower.getByText(words.offer, { exact: true })).toBeVisible();
      await expect(lower.getByRole('button', { name: words.allow, exact: true })).toBeVisible();
      await expect(page.locator('[data-role=te-screen]')).not.toContainText(words.unread);
    }
  });
}

// #2501 design review, item 4: the notice that the list is incomplete fits its 100 pt box in English.
for (const count of [1, 3, 12]) {
  test(`#2501: the English notice for ${count} unlisted sessions is not cut`, async ({ page }) => {
    const data = manySessions(4);
    data.history.usage.today.otherSessions = { ...other, count, tokens: tokens(count * 4_000) };
    const { sessions } = await openWhere(page, data);
    const more = page.locator('[data-role=te-where-more]');
    await expect(sessions.getByRole('row')).toHaveCount(4);
    await expect(more).toHaveText('More not listed');
    // The counted and unknown forms of All stand in the same box.
    for (const words of [null, `${count} not listed`, 'May not be all']) {
      if (words) await more.evaluate((node, text) => { node.textContent = text; }, words);
      expect(await more.evaluate(node => node.scrollWidth - node.clientWidth), words ?? 'More not listed').toBeLessThanOrEqual(0);
    }
  });
}

// #2501 design review, item 5: with more sessions than the page holds, the date of kept figures is still complete.
for (const range of ['7d', '30d']) {
  test(`#2501: a kept ${range} Where with over 100 sessions shows its whole day and month`, async ({ page }) => {
    const data = manySessions(4);
    Object.assign(data.history.usage.today, { sessionCount: 148, otherSessions: { ...other, count: 144, tokens: tokens(144_000) },
      otherProjects: { ...other, count: 14, tokens: tokens(14_000) } });
    const receive = await openWhere(page, data, '2026-11-14T23:59:00Z').then(opened => opened.receive);
    expect(await receive('shell', { ...shell, range })).toBe(true);
    expect(await receive('tick', { nowUnixMs: String(Date.parse('2026-11-15T12:00:00Z')), reason: 'deadline' })).toBe(true);
    const date = page.locator('[data-role=te-where-retained]');
    await expect(date).toHaveText(/^As of Nov \d+$/);
    await expect(date).toHaveAttribute('title', /^As of Nov \d+, 2026$/);
    const [own, grey] = await Promise.all([date.boundingBox(), page.locator('[data-role=te-where-projects] h2 small').boundingBox()]);
    expect(own.x + own.width).toBeLessThanOrEqual(grey.x + grey.width + 0.5);
  });
}

// #2501 design round 2: the account sentences have the whole note beside the count, whole, in both languages.
const accountWords = {
  en: { plain: '3 more with an unknown account', zcode: '3 more with an unknown account',
    reason: 'Two accounts used the same session', may: 'May not be all', more: 'More not listed' },
  'zh-CN': { plain: '另有 3 个会话账号不明', zcode: '另有 3 个会话账号不明',
    reason: '同一会话使用过两个账号', may: '可能还有会话没列出', more: '还有会话未列出' },
};
/** The line is whole, has no ellipsis to use, stands in the glass above the projects and covers none of them. */
async function expectWholeLine(page, line) {
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  await page.evaluate(() => document.fonts.ready.then(() => 0));
  expect(await line.evaluate(node => [node.scrollWidth - node.clientWidth, getComputedStyle(node).textOverflow])).toEqual([0, 'clip']);
  const own = await box(line), glass = await box(page.locator('[data-role=te-screen]'));
  const last = await box(page.locator('.te-where-projects li').last());
  expect(own.y + own.height).toBeLessThanOrEqual(last.y);
  expect(own.y + own.height).toBeLessThanOrEqual(glass.y + glass.height);
  expect(own.x + own.width).toBeLessThanOrEqual(glass.x + glass.width);
}
for (const [locale, words] of Object.entries(accountWords)) {
  for (const source of ['claude', 'zcode']) {
    test(`#2501: four listed sessions with unassigned ${source} history show the sentence whole (${locale})`, async ({ page }) => {
      const data = manySessions(4);
      data.history.usage.today.bindings = ['signed_out_at_read', 'two_accounts', 'imported_without_session'].map(reason => ({
        source: source === 'zcode' ? 'zcode' : 'claude', state: 'unbound', subscriptionRef: null, sessions: 1, reason,
        pricedTokens: 0, tokens: tokens(4_000), costUsd: null }));
      const { receive, sessions } = await openWhere(page, data);
      expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
      await expect(sessions.getByRole('row')).toHaveCount(4);
      await expect(page.locator('[data-role=te-where-more]')).toHaveCount(0);
      const line = page.locator('[data-role=te-where-account]');
      await expect(line).toHaveText(source === 'zcode' ? words.zcode : words.plain);
      await expect(line).toHaveAttribute('title', /Quota readings|额度读数/);
      await expectWholeLine(page, line);
      // With more sessions than the history lists, the box says only that and the sentence keeps its line.
      data.history.usage.today.otherSessions = { ...other, count: 3, tokens: tokens(12_000) };
      expect(await receive('display', { data })).toBe(true);
      const more = page.locator('[data-role=te-where-more]');
      await expect(more).toHaveText(words.more);
      expect(await more.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
      await expectWholeLine(page, line);
    });
  }

  test(`#2501: All over one page with an unknown count says "may" and keeps the account sentence whole (${locale})`, async ({ page }) => {
    const data = pagedWhereData();
    const today = data.history.usage.today;
    const codex = today.sessions[1];
    today.sessions.push(...[1, 2].map(index => ({ ...codex, sessionRef: '00000000000000c' + index })));
    today.otherSessions = { ...other, count: 2, tokens: tokens(14_000) };
    today.bindings = [{ source: 'claude', state: 'unbound', subscriptionRef: null, sessions: 3, reason: 'two_accounts',
      pricedTokens: 0, tokens: tokens(4_000), costUsd: null }];
    const { receive, sessions } = await openWhere(page, data);
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    await expect(page.locator('[data-role=page-index]')).toHaveText(/1\/2/);
    expect(await sessions.getByRole('row').count()).toBeGreaterThanOrEqual(4);
    const more = page.locator('[data-role=te-where-more]');
    await expect(more).toHaveText(words.may);
    expect(await more.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    const line = page.locator('[data-role=te-where-account]');
    await expect(line).toHaveText(words.plain);
    await expectWholeLine(page, line);
  });
}

// #2501 design round 3, item 2: with sessions missing from the list, the conclusion counts the listed ones and says so.
for (const [locale, listed, plain] of [['en', '4 sessions listed', '4 sessions'], ['zh-CN', '已列出 4 个会话', '4 个会话']]) {
  test(`#2501: All says "listed" only when sessions are missing from the list (${locale})`, async ({ page }) => {
    const data = manySessions(4);
    data.history.usage.today.otherSessions = { ...other, count: 2, tokens: tokens(8_000) };
    const { receive, projects } = await openWhere(page, data);
    expect(await receive('appearance', { ...appearance, locale })).toBe(true);
    const heading = projects.locator('h2');
    await expect(heading).toContainText(listed);
    expect(await heading.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    expect(await receive('display', { data: manySessions(4) })).toBe(true);
    await expect(heading).toContainText(plain);
    await expect(heading).not.toContainText(locale === 'en' ? '4 sessions listed' : '已列出');
  });
}
