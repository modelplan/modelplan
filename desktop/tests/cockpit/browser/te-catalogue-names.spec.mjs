// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { classify, KNOWN } from '../audit/known.mjs';
import { openState, SCENARIOS } from '../audit/open.mjs';
import { providerNameViolations, snapshot } from '../audit/invariants.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:00:00Z');
const mimo = {
  en: 'MiMo Token Plan Standard (personal; international; monthly)',
  zh: 'MiMo Token Plan Standard（个人版；国际版；按月订阅）',
};
const copilot = 'GitHub Copilot';

async function open(page, form, locale, name, secondBank = false, otherWindows = false, left = 80) {
  const data = sampleWithDetails();
  const seed = structuredClone(data.projection.rows[0]);
  const reading = seed.accounts[0];
  Object.assign(seed, { state: 'fresh', consent: 'allowed', expiresAt: null, name, id: 'kimi', vendorKey: 'kimi' });
  Object.assign(reading, { observedAt: '2026-11-04T11:55:00Z', freshUntil: '2026-11-04T13:00:00Z', valueState: 'current' });
  const week = { ...reading.windows[0], id: 'week', role: 'weekly', durationSeconds: 604800,
    current: true, remainingPercent: left, resetsAt: '2026-11-04T13:00:00Z', validUntil: reading.freshUntil,
    label: { en: 'Week', zh: '周' } };
  reading.plan.name = name;
  reading.windows = otherWindows ? [week, { ...week, id: 'five', role: 'session', durationSeconds: 18000 }] : [week];
  data.projection.rows = secondBank ? [...data.projection.rows, seed] : [seed];
  reading.subscriptionRef = '00000000000000ae';
  data.subscriptions = [...data.subscriptions, { subscriptionRef: reading.subscriptionRef, accounts: [{ tool: seed.id, account: reading }] }];
  await page.setViewportSize(form === 'glance' ? { width: 368, height: 424 } : { width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&form=' + form + '&pageId=' + pageId);
  const send = commands();
  for (const [type, payload] of [
    ['load', { appearance: { ...appearance, locale, reduceMotion: true }, shell }],
    ['display', { data }],
    ['visibility', { visible: true, occluded: false, key: true }],
  ]) {
    expect(await page.evaluate(raw => window.modelPlanCockpit.receive(raw) ? null : window.modelPlanCockpit.reject(),
      send(type, payload)), type).toBeNull();
  }
  await page.locator('[data-role=te-deck]').evaluate(root => root.getAnimations().forEach(animation => animation.cancel()));
}

async function bounded(label, name, next, cut = true) {
  await expect(label).toHaveAttribute('title', name);
  await expect(label).toHaveCSS('text-overflow', 'ellipsis');
  await expect(label).toHaveCSS('overflow-x', 'hidden');
  await expect(label).toHaveText(name);
  expect(await label.ariaSnapshot()).toContain(name);
  const { width, content, right } = await label.evaluate(node => ({
    width: node.clientWidth, content: node.scrollWidth, right: node.getBoundingClientRect().right,
  }));
  if (next) expect(right).toBeLessThanOrEqual((await next.boundingBox()).x + 1);
  if (cut) expect(content).toBeGreaterThan(width);
  else expect(content).toBeLessThanOrEqual(width);
}

test('Catalogue 1 Deck Usage bank two bounds names and plan labels', async ({ page }) => {
  for (const locale of ['en', 'zh-CN']) {
    await open(page, 'deck', locale, mimo, true);
    await page.keyboard.press('Meta+2');
    await page.locator('[data-role=te-next]').press('Enter');
    await expect(page.locator('.te-screen > .te-top [data-role=page-index]')).toHaveText('2/2');
    const row = page.locator('.te-screen > .te-top .te-usage-row');
    const name = locale === 'en' ? mimo.en : mimo.zh;
    const next = row.locator('[role=cell]').first();
    await bounded(row.locator('.te-usage-name b'), name, next);
    await bounded(row.locator('.te-usage-name small'), name, next);
    const clipped = await page.evaluate(snapshot);
    expect(clipped.clipped.filter(text => text.includes('MiMo Token Plan Standard'))).toEqual([]);
  }
});

test('Catalogue 2 Glance rows, strip and conclusion expose the full name', async ({ page }) => {
  for (const locale of ['en', 'zh-CN']) {
    // Its week is used up, so its return is the news of the conclusion line.
    await open(page, 'glance', locale, mimo, true, false, 0);
    const line = page.locator('[data-role=glance-conclusion]'), name = locale === 'en' ? mimo.en : mimo.zh;
    const row = page.locator('.te-glance-row').filter({ hasText: name });
    await bounded(row.locator('.te-reading-name'), name, row.locator('[data-column=long]'));
    await bounded(page.locator('[data-role=tape-lane] > span').filter({ hasText: name }), name);
    await expect(line.locator('button')).toHaveAttribute('title', name);
    await expect(line.locator('b')).toHaveText(name);
    await expect(line.locator('b')).toHaveCSS('text-overflow', 'ellipsis');
    // The time stays whole on the line; the name gives way.
    expect(await line.evaluate(node => { const detail = node.querySelector('[data-estimate]'); return detail.getBoundingClientRect().right <= node.getBoundingClientRect().right + 1; })).toBe(true);
  }
});

test('Catalogue 3 Quota shows Copilot in full in the 120 point name column', async ({ page }) => {
  for (const locale of ['en', 'zh-CN']) {
    for (const occupied of [true, false]) {
      await open(page, 'deck', locale, { en: copilot, zh: copilot }, false, occupied);
      const row = page.locator('.te-screen > .te-top .te-quota-home-row');
      await bounded(row.locator('.te-reading-name'), copilot, row.locator('.te-home-quota-cell').first(), false);
    }
  }
});

test('Provider model names fit the Usage row and key and retain the published name', async ({ page, baseURL }) => {
  const scenario = 'provider-codex-bound';
  const { provider } = SCENARIOS[scenario];
  const { modelName } = provider;
  await openState(page, baseURL, scenario, { lang: 'en' });
  await page.locator('[data-role=te-subscription]').first().press('Enter');
  await page.locator('[data-role=te-page-key]').nth(1).press('Enter');
  const usage = page.locator('[data-role=te-usage-rows] .te-usage-name b');
  const key = page.locator('[data-role=te-model-key]').first();
  await expect(usage).toHaveAttribute('title', modelName);
  await expect(key).toBeEnabled();
  await expect(key).toHaveAttribute('title', modelName);
  const { providerNames } = await page.evaluate(snapshot);
  const names = providerNames.filter(name => name.full === modelName);
  expect(names).toHaveLength(2);
  const violations = providerNameViolations(names, provider).map(detail => ({
    invariant: 'provider-name-fits', scenario, view: { kind: 'deck', page: 1, scope: 0 }, detail,
  }));
  const { unexpected, flipped } = classify(violations, new Set([scenario]), {
    full: true, known: KNOWN.filter(entry => entry.invariant === 'provider-name-fits' && entry.scenario === scenario),
  });
  expect(unexpected).toEqual([]);
  expect(flipped.map(entry => entry.id)).toEqual([]);
});
