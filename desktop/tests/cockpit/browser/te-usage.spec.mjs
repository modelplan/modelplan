// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:30:00Z');
const bucket = (at, source, pricedTokens, unpricedTokens = 0) => ({
  at, source, pricedTokens, unpricedTokens, estimatedUsd: pricedTokens / 1e6,
});

function usageSample() {
  const data = sampleWithDetails();
  const [codex, claude] = data.projection.rows;
  const first = data.subscriptions[0];
  const secondRef = '0000000000000022';
  claude.accounts[0].subscriptionRef = secondRef;
  data.subscriptions.push({ ...first, subscriptionRef: secondRef });
  const ranking = { attribution: 'source', measure: 'observed-output-tokens', recent7d: { entities: 0, top: [], totalObservedOutputTokens: 0 }, recent30d: { entities: 0, top: [], totalObservedOutputTokens: 0 } };
  const linked = (subscriptionRef, sources) => ({ subscriptionRef, sources: sources.map(source => ({
    source, bindingBasis: 'source-wide-current-binding', recent7d: blankSums, recent30d: blankSums,
  })) });
  const blankSums = { inputTokens: null, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null, eligibleRequests: 0,
    observedRequests: 0, generationTps: null, cacheHitRatio: null };
  const models = [
    { model: 'model-a', source: 'codex', pricedTokens: 600_000, unpricedTokens: 0, estimatedUsd: 0.6 },
    { model: 'model-b', source: 'codex', pricedTokens: 0, unpricedTokens: 200_000, estimatedUsd: null },
    { model: 'model-b', source: 'claude', pricedTokens: 9_000_000, unpricedTokens: 0, estimatedUsd: 9 },
  ];
  data.history = {
    version: 1, coverage: 'local-history', dailyFrom: '2026-10-06', recordingSince: null, cycles: [], daily: [], hourly: [],
    sources: ['codex', 'claude', 'cursor'], tools: ranking, models: ranking, projects: { recent7d: [], recent30d: [] },
    subscriptions: [linked(first.subscriptionRef, ['codex']), linked(secondRef, ['claude'])],
    cost: { basis: 'api-list-price', currency: 'USD', pricesAsOf: null, models: { today: models, recent7d: models, recent30d: models },
      hourly: [bucket('2026-11-04T02:00:00Z', 'codex', 600_000, 400_000), bucket('2026-11-04T12:00:00Z', 'claude', 9_000_000),
        bucket('2026-11-04T13:00:00Z', 'codex', 100_000_000), bucket('2026-11-04T12:00:00Z', 'cursor', 200_000_000)],
      daily: [bucket('2026-10-06', 'codex', 4_000_000), bucket('2026-11-03', 'codex', 2_000_000),
        bucket('2026-11-04', 'codex', 600_000, 400_000), bucket('2026-11-04', 'claude', 9_000_000)],
    },
  };
  // Synthetic readings with verified bindings and current quota.
  for (const row of [codex, claude]) {
    row.state = 'fresh';
    row.expiresAt = null;
    row.accounts[0].observedAt = '2026-11-04T12:25:00Z';
    row.accounts[0].freshUntil = '2026-11-04T13:00:00Z';
    row.accounts[0].valueState = 'current';
  }
  return data;
}

async function openUsage(page, data) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell: { ...shell, range: 'today' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(animation => animation.finished)));
  return receive;
}

test.use({ timezoneId: 'UTC' });

test('D712: Usage changes granularity and keeps model shares within the selected subscription', async ({ page }) => {
  await openUsage(page, usageSample());
  await page.getByRole('button', { name: 'Usage', exact: true }).click();

  const chart = page.locator('[data-role=te-usage-chart]');
  const ticks = chart.locator('[data-role=te-usage-bar]');
  await expect(ticks).toHaveCount(24);
  await expect(ticks.nth(12)).toHaveAttribute('data-current', 'true');
  await expect(ticks.nth(13)).toHaveAttribute('data-future', 'true');
  await expect(ticks.nth(12)).toHaveCSS('height', '66px');
  await expect(ticks.nth(13)).toHaveCSS('height', '1px');
  await expect(chart).toContainText('10M');
  await expect(chart).toContainText('Today · hourly');

  await page.getByRole('button', { name: '1 · Codex' }).click();
  const scope = page.locator('[data-role=te-usage-rows]');
  await expect(scope).toContainText('Alpha');
  await expect(scope).toContainText('Share 60%');
  await expect(scope).toContainText('Share 20%');
  await expect(chart).toContainText('1M');
  await page.keyboard.press('t');
  await expect(ticks).toHaveCount(7);
  await expect(chart).toContainText('3M');
  await page.keyboard.press('t');
  await expect(ticks).toHaveCount(5);
  await expect(chart).toContainText('7M');

  await page.keyboard.press('Meta+1');
  await expect(page.getByRole('button', { name: 'Quota', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Meta+2');
  await expect(page.getByRole('button', { name: 'Usage', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(chart).toContainText('7M');
});

test('Usage clears the previous tool history on a new display without its binding', async ({ page }) => {
  const data = usageSample();
  const receive = await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(page.getByText('Share 60%')).toBeVisible();
  data.history.subscriptions.shift();
  expect(await receive('display', { data })).toBe(true);
  await expect(page.getByText('Share 60%')).toHaveCount(0);
  await expect(page.getByText('No recorded usage')).toBeVisible();
});

test('ghglm-1709-8: Usage names recorded models from the supplemental published list', async ({ page }) => {
  const data = usageSample();
  const [current] = data.details.publication.models;
  data.details.publishedModels = [{ ...current, name: 'Old Alpha' }, { ...current, id: 'extra-0', name: 'Charlie' }];
  data.history.cost.models.today[1].model = 'extra-0';
  await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  await page.getByRole('button', { name: '1 · Codex' }).click();
  const rows = page.locator('[data-role=te-usage-rows]');
  await expect(rows).toContainText('Charlie', { timeout: 2000 });
  await expect(rows).toContainText('Alpha');
  await expect(rows).not.toContainText('Old Alpha');
});
