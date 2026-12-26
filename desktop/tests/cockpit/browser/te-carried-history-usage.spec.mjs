// SPDX-License-Identifier: MIT
// D36, D59, D515 and D656 carried to the TE Deck (#3354): what the Usage page makes of each range and scope. Built page
// through its normal bridge; synthetic data only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

test.use({ timezoneId: 'UTC' });

const NOW = new Date('2026-11-04T12:30:00Z');
const measured = tokens => ({ state: 'measured', tokens, unit: 'total' });
/** The engine's word for a range its history does not cover (cockpit_subscription_usage.go). */
const unknown = { state: 'not-reported', tokens: 0, unit: 'total' };

/** Two bound subscriptions whose seven days are measured; `today` gives each one its Today. */
function fixture(today) {
  const data = sampleWithDetails();
  data.calculatedOn = '2026-11-04';
  const [codex, claude] = data.projection.rows;
  const first = data.subscriptions[0];
  claude.accounts[0].subscriptionRef = '0000000000000022';
  data.subscriptions.push({ ...first, subscriptionRef: claude.accounts[0].subscriptionRef });
  for (const row of [codex, claude]) {
    Object.assign(row, { state: 'fresh', consent: 'allowed', expiresAt: null });
    Object.assign(row.accounts[0], { valueState: 'current', observedAt: '2026-11-04T12:25:00Z',
      freshUntil: '2026-11-04T13:00:00Z' });
  }
  const blank = { inputTokens: null, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null, eligibleRequests: 0,
    observedRequests: 0, generationTps: null, cacheHitRatio: null };
  const entity = { entities: 0, top: [], totalObservedOutputTokens: 0 };
  const ranking = { attribution: 'source', measure: 'observed-output-tokens', recent7d: entity, recent30d: entity };
  const linked = (row, source, value) => ({ subscriptionRef: row.accounts[0].subscriptionRef,
    sources: [{ source, bindingBasis: 'source-wide-current-binding', recent7d: blank, recent30d: blank }],
    usage: { today: value, recent7d: measured(600_000), recent30d: measured(600_000) } });
  data.history = { version: 1, coverage: 'local-history', dailyFrom: '2026-10-06', recordingSince: null, cycles: [],
    daily: [], hourly: [], sources: ['codex', 'claude'], tools: ranking, models: ranking,
    projects: { recent7d: [], recent30d: [] },
    subscriptions: [linked(codex, 'codex', today[0]), linked(claude, 'claude', today[1])],
    cost: { basis: 'api-list-price', currency: 'USD', pricesAsOf: null, hourly: [], daily: [],
      models: { today: [], recent7d: [], recent30d: [] } } };
  return data;
}

async function open(page, data) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(NOW);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell: { ...shell, range: '7d' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  const today = async () => expect(await receive('shell', { ...shell, range: 'today' })).toBe(true);
  return { today };
}
const heading = page => page.locator('[data-role=te-usage-chart] h2');
const readings = page => page.locator('[data-role=te-usage-rows] [data-role=reading-number]');

test('D36 an unknown Today stays unknown beside the history', async ({ page }) => {
  const { today } = await open(page, fixture([unknown, unknown]));
  await expect(heading(page)).toContainText('7 days 1.2M tokens');
  await today();
  await expect(heading(page)).toHaveText(/^Today\s*$/);
  await expect(readings(page)).toHaveCount(0);
  await expect(page.locator('[data-role=te-usage-rows]')).toContainText('No record');
});

test('D36 an observed zero Today stays zero', async ({ page }) => {
  const { today } = await open(page, fixture([measured(0), measured(0)]));
  await expect(heading(page)).toContainText('7 days 1.2M tokens');
  await today();
  await expect(heading(page)).toContainText('Today 0 tokens');
  await expect(readings(page)).toHaveText(['0', '0']);
});

test('D59 / CKP-SHELL-50 the range key switches the usage block between the 7- and 30-day records', async ({ page }) => {
  const data = fixture([measured(0), measured(0)]);
  data.history.subscriptions[0].usage.recent30d = measured(48_000_000);
  await open(page, data);
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(heading(page)).toContainText('7 days 600K tokens');
  await page.getByRole('button', { name: '30 days', exact: true }).click();
  await expect(heading(page)).toContainText('30 days 48M tokens');
  await expect(page.locator('[data-role=te-usage-chart]')).toHaveAttribute('data-range', '30d');
  await page.getByRole('button', { name: '7 days', exact: true }).click();
  await expect(heading(page)).toContainText('7 days 600K tokens');
});

test('D656 Today under 全部: hourly bars are tokens too, read from the cost buckets', async ({ page }) => {
  // The dearer hour has a quarter of the tokens: bars of ≈$ would stand the other way round.
  const data = fixture([measured(1_000), measured(4_000)]);
  const hour = (at, source, pricedTokens, estimatedUsd) => ({ at, source, pricedTokens, unpricedTokens: 0, estimatedUsd });
  data.history.cost.hourly = [hour('2026-11-04T09:00:00Z', 'codex', 1_000, 9), hour('2026-11-04T11:00:00Z', 'claude', 4_000, 0.01)];
  const { today } = await open(page, data);
  await today();
  await expect(heading(page)).toContainText('Today 5K tokens');
  const bars = page.locator('[data-role=te-usage-bar]');
  await expect(bars).toHaveCount(24);
  await expect(bars.nth(9)).toHaveAttribute('title', '09:00 · 1K tokens');
  await expect(bars.nth(11)).toHaveAttribute('title', '11:00 · 4K tokens');
  const height = async index => Number(await bars.nth(index).getAttribute('data-height'));
  expect(await height(11)).toBeGreaterThan(0);
  expect(Math.abs(await height(9) - await height(11) / 4)).toBeLessThanOrEqual(1);
});

test('b8-owner-21 D515: a subscription scope reads only that subscription\'s own sources (rows of another source are not counted)', async ({ page }) => {
  const data = fixture([measured(0), measured(0)]);
  for (const binding of data.history.subscriptions) delete binding.usage;
  const row = (source, pricedTokens, estimatedUsd) => ({ model: 'model-a', source, pricedTokens, unpricedTokens: 0, estimatedUsd });
  const models = [row('codex', 1_200_000_000, 278), row('claude', 5_000_000_000, 999)];
  data.history.cost.models = { today: models, recent7d: models, recent30d: models };
  await open(page, data);
  const rows = page.locator('[data-role=te-usage-rows] .te-usage-row');
  for (const [name, tokens, price] of [['1 · Codex', '1.2B', '278'], ['2 · Claude Code', '5B', '999']]) {
    await page.getByRole('button', { name }).click();
    await expect(rows).toHaveCount(1);
    await expect(rows.locator('[data-role=reading-number]')).toHaveText(tokens);
    await expect(rows.locator('.te-usage-price')).toContainText(price);
  }
});
