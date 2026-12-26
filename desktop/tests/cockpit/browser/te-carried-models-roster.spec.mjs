// SPDX-License-Identifier: MIT
// D86 / D98 and D637 carried to the TE Deck (#3354): which published models the Models page weighs under All, and how
// it places a model that has no ★. Built page through its normal bridge; synthetic data only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const NOW = new Date('2026-11-04T12:30:00Z');
const effort = (name, ability, cost, star = false) => ({ effort: name, label: name === 'low' ? 'Low' : 'High', star, ability, cost, time: 30 });
const model = (id, developerId, ability, cost) => ({ id, name: 'Synthetic ' + id, developerId, recommended: 'high',
  efforts: [effort('low', ability - 8, cost / 3), effort('high', ability, cost, true)] });
/** In id order, as the engine publishes them. */
const mixed = () => [model('claude-a', 'anthropic', 60, 0.5), model('google-a', 'google', 55, 0.4),
  model('gpt-a', 'openai', 50, 0.3), model('gpt-b', 'openai', 45, 0.2)];

/** The given tools' subscriptions only, no sessions and no history: what is listed comes from what the plans carry. */
function fixture(tools, published = mixed()) {
  const data = sampleWithDetails();
  data.projection.rows = data.projection.rows.filter(row => tools.includes(row.id));
  const first = data.subscriptions[0];
  // The publication list is capped at three; the full published list is its own field.
  data.details.publication.models = published.slice(0, 3);
  data.details.publishedModels = published;
  data.subscriptions = data.projection.rows.map((row, index) => {
    const subscriptionRef = index ? String(index).padStart(16, '0') : first.subscriptionRef;
    Object.assign(row, { state: 'fresh', consent: 'allowed', expiresAt: null });
    Object.assign(row.accounts[0], { subscriptionRef, valueState: 'current' });
    return { ...first, subscriptionRef };
  });
  return data;
}

async function open(page, data) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(NOW);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await expect(page.locator('[data-role=te-effort-map]')).toBeVisible();
}

/** The models the chart draws, by the names its marks give a screen reader. */
const drawn = page => page.locator('[data-role=te-effort-map]').evaluate(svg => [...new Set(
  [...svg.querySelectorAll('[aria-label]')].filter(node => node !== svg)
    .flatMap(node => /Synthetic ([a-z]+-[a-z]+)/.exec(node.getAttribute('aria-label'))?.[1] ?? []))].sort());

/** A Codex subscription on the `plus` plan, whose published list names gpt-a; `reported` is what the tool itself lists. */
function onPlan(reported) {
  const data = fixture(['codex']);
  data.projection.rows[0].accounts[0].plan = { id: 'plus' };
  data.details.planModels = [{ planId: 'openai-plus', basis: 'access', modelIds: ['gpt-a'] }];
  if (reported) data.details.subscriptions = [{ subscriptionRef: data.subscriptions[0].subscriptionRef, resetCounts: [],
    credits: null, today: [], reportedModels: reported }];
  return data;
}

test('CKP-PORT-04 D86 two subscriptions: All is the union of both and nothing else', async ({ page }) => {
  await open(page, fixture(['codex', 'claude']));
  await expect.poll(() => drawn(page)).toEqual(['claude-a', 'gpt-a', 'gpt-b']);
});

test('CKP-PORT-04 D86 a published plan model list narrows All to the models that plan lists', async ({ page }) => {
  await open(page, onPlan());
  await expect.poll(() => drawn(page)).toEqual(['gpt-a']);
});

test('CKP-FAD-25 D98 without a reported list the published plan list still decides', async ({ page }) => {
  // The same plan with a reported list is decided by that list, so the reading above is the plan's and not an accident.
  const reported = onPlan(['gpt-b']);
  await open(page, reported);
  await expect.poll(() => drawn(page)).toEqual(['gpt-b']);
  await open(page, onPlan());
  await expect.poll(() => drawn(page)).toEqual(['gpt-a']);
});

test('D637 a model without a ★ shows no fake ★ and its highest effort (website effortFor parity)', async ({ page }) => {
  const level = (name, label, ability, cost) => ({ effort: name, label, star: false, ability, cost, time: 10 });
  const unstarred = { id: 'gpt-n', name: 'Synthetic gpt-n', developerId: 'openai', recommended: '',
    efforts: [level('low', 'Low', 20, 0.1), level('medium', 'Med', 28, 0.4), level('high', 'High', 33, 0.9)] };
  await open(page, fixture(['codex'], [unstarred]));
  const screen = page.locator('.te-screen');
  // The point stands at the highest effort's ability, and the lower half names that effort as the reference.
  await expect(screen.locator('[data-role=te-model-point][data-model-id=gpt-n]')).toHaveAttribute('aria-label', /Ability ↑ 33 /);
  await expect(screen).toContainText('vs Synthetic gpt-n H');
  await expect(screen).not.toContainText('★');
  await expect(page.locator('[data-role=te-model-key]').filter({ hasText: '★' })).toHaveCount(0);
});

test('D640 a model with our score but no ★ is placed at its highest-ability effort, labelled with that effort only', async ({ page }) => {
  // Max is stronger but has no cost, so it cannot be placed: High is the highest effort that can.
  const level = (name, label, ability, cost) => ({ effort: name, label, star: false, ability, cost, time: null });
  const unstarred = { id: 'gpt-n', name: 'Synthetic gpt-n', developerId: 'openai', recommended: '',
    efforts: [level('low', 'Low', 40, 0.1), level('high', 'High', 52, 0.4), level('max', 'Max', 55, null)] };
  await open(page, fixture(['codex'], [unstarred]));
  const screen = page.locator('.te-screen');
  const marks = screen.locator('[data-model-id=gpt-n]');
  await expect(marks).toHaveCount(1);
  await expect(marks).toHaveAttribute('aria-label', /Ability ↑ 52 /);
  await expect(screen).toContainText('vs Synthetic gpt-n H');
  await expect(screen).not.toContainText(/gpt-n (L|MAX)\b|★/);
  await expect(screen.locator('[data-role=te-tier-label]')).toHaveCount(0);
});
