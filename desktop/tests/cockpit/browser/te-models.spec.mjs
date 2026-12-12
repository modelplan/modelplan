// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:30:00Z');

test('D697 and D698: the Models key opens the effort ladder, toggles its wireframe, and previews without applying an effort', async ({ page }) => {
  const data = sampleWithDetails();
  const ref = data.subscriptions[0].subscriptionRef;
  const [alpha, bravo] = data.details.publication.models;
  alpha.efforts[0].time = 60;
  alpha.efforts[1].time = 120;
  bravo.efforts[0].time = 90;
  data.details.recentSessions = [
    { sessionRef: '00000000000000a1', subscriptionRef: ref, source: 'codex', model: alpha.id,
      effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T12:25:00Z', totalTokens: 4000 },
    { sessionRef: '00000000000000a2', subscriptionRef: ref, source: 'codex', model: bravo.id,
      effort: 'high', projectLabel: null, lastObservedAt: '2026-11-04T12:20:00Z', totalTokens: 3000 },
  ];
  data.details.publishedModels = ['Charlie', 'Delta'].map((name, index) => ({ ...bravo, id: 'extra-' + index, name }));
  for (const [index, model] of data.details.publishedModels.entries()) {
    data.details.recentSessions.push({ ...data.details.recentSessions[1], sessionRef: '00000000000000b' + index,
      model: model.id, totalTokens: 2000 - index * 1000 });
  }
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, theme: 'day', reduceMotion: true }, shell })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  const key = page.getByRole('button', { name: 'Models', exact: true });
  await expect(key).toBeEnabled({ timeout: 2500 });
  await key.click({ force: true });
  const map = page.locator('[data-role=te-effort-map]');
  await expect(map).toHaveAttribute('data-view', 'ladder');
  await expect(map.locator('[data-role=te-recommended-point]')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Current ★M Alpha' })).toBeVisible();
  expect(await map.locator('.model-name').evaluateAll(labels => {
    const boxes = labels.map(label => label.getBBox());
    return boxes.length === 4 && boxes.every((a, index) => boxes.slice(index + 1).every(b =>
      a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y));
  })).toBe(true);
  await expect(page.locator('[data-role=te-model-key]').first()).toContainText('Alpha');
  await key.click({ force: true });
  await expect(map).toHaveAttribute('data-view', 'wireframe');

  const messageCount = await page.evaluate(() => window.sent.length);
  await page.getByRole('button', { name: 'Effort preview' }).press('ArrowLeft');
  await expect(map.locator('[data-role=te-preview-point]')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Preview L Alpha' })).toBeVisible();
  await expect(page.locator('.te-comparison + p')).toContainText('API price');
  await expect(page.locator('.te-comparison + p')).toHaveCSS('white-space', 'nowrap');
  await expect(page.locator('[data-role=comparison-value]')).toHaveText(['−25%', '0.50×', '2.00×']);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Current ★M Alpha' })).toBeVisible();
  const more = page.getByRole('button', { name: 'More +1' });
  await expect(more).toBeEnabled();
  await expect(more.locator('.te-model-window')).toHaveCSS('background-color', 'rgb(10, 10, 11)');
  await more.click({ force: true });
  await expect(page.getByRole('button', { name: 'Delta' })).toBeVisible();
  expect(await page.evaluate(from => window.sent.slice(from).filter(message => message.type === 'action'), messageCount)).toEqual([]);
});

test('TE-03: failed quota keeps the current comparison and its read-only preview', async ({ page }) => {
  const data = sampleWithDetails();
  const row = data.projection.rows[0];
  const [alpha] = data.details.publication.models;
  alpha.efforts[0].time = 60;
  alpha.efforts[1].time = 120;
  const account = row.accounts[0];
  row.state = 'failed';
  Object.assign(account, { valueState: 'retained',
    lastFailure: { code: 'network', at: '2026-11-04T12:26:00Z' } });
  data.details.recentSessions = [{
    sessionRef: '00000000000000a1', subscriptionRef: account.subscriptionRef, source: 'codex', model: alpha.id,
    effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T12:25:00Z', totalTokens: 4000,
  }];
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  await page.getByRole('button', { name: '1 · Codex' }).click();
  const retry = page.getByRole('button', { name: /Retry now/ });
  await expect(retry).toBeVisible();
  await page.getByRole('button', { name: 'Models', exact: true }).click({ force: true });
  const comparison = page.locator('[data-role=comparison-value]');
  await expect(page.getByRole('heading', { name: 'Current ★M Alpha' })).toBeVisible({ timeout: 2000 });
  await expect(comparison).toHaveText(['±0%', '1.00×', '1.00×']);
  const before = await page.evaluate(() => window.sent.length);
  await page.getByRole('button', { name: 'Effort preview' }).press('ArrowLeft');
  await expect(comparison).toHaveText(['−25%', '0.50×', '2.00×']);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Current ★M Alpha' })).toBeVisible();
  await expect(comparison).toHaveText(['±0%', '1.00×', '1.00×']);
  expect(await page.evaluate(start => window.sent.slice(start).filter(message => message.type === 'action'), before)).toEqual([]);
  await page.getByRole('button', { name: 'Quota', exact: true }).click();
  await expect(retry).toBeVisible();
});

test('D712 Models names each tier and shows one recommendation, one current ring and a complete 3D view', async ({ page }) => {
  const data = sampleWithDetails();
  const ref = data.subscriptions[0].subscriptionRef;
  const [alpha, bravo] = data.details.publication.models;
  alpha.efforts[0].time = 60; alpha.efforts[1].time = 120;
  alpha.efforts[0].ability = 50; alpha.efforts[1].ability = 60;
  bravo.efforts[0].time = 90; bravo.efforts[0].ability = 70;
  alpha.recommended = 'high';
  alpha.efforts[1].star = false;
  alpha.efforts.push(
    { effort: 'high', label: 'High', ability: 68, cost: 3.5, time: 160, star: true },
    { effort: 'xhigh', label: 'Extra high', ability: 72, cost: 6, time: 210, star: false },
    { effort: 'max', label: 'Max', ability: 76, cost: 12, time: 260, star: false },
  );
  data.details.recentSessions = [alpha, bravo].map((model, i) => ({
    sessionRef: '00000000000000a' + i, subscriptionRef: ref, source: 'codex', model: model.id,
    effort: i === 0 ? 'medium' : model.recommended, projectLabel: null, lastObservedAt: '2026-11-04T12:25:00Z', totalTokens: 4000 - i * 1000,
  }));
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  const key = page.getByRole('button', { name: 'Models', exact: true });
  await key.click({ force: true });
  const map = page.locator('[data-role=te-effort-map]');
  await expect(map.locator('[data-role=te-tier-label]')).toHaveText(['L', 'M', '★H', 'XH', 'MAX'], { timeout: 2000 });
  await expect(map.locator('.model-name')).toHaveCount(2);
  await expect(map.locator('circle.current')).toHaveCount(1);
  await expect(map.locator('[data-role=te-recommended-point]')).toHaveCount(1);
  const starColour = await map.locator('[data-role=te-recommended-point] .star').evaluate(el => getComputedStyle(el).fill);
  await expect(map.locator('circle.current')).toHaveCSS('stroke', starColour);
  await expect(map.locator('[data-role=te-cost-tick]')).toHaveText(['×0.5', '×1', '×2', '×4', '×8']);
  await expect(map.locator('[data-role=te-ability-tick]')).toContainText(['50', '60', '70']);
  await expect(map.locator('[data-role=te-frontier]')).toHaveCount(1);
  await expect(page.locator('.te-comparison').locator('..').getByRole('heading')).toContainText('Current M');
  await expect(page.locator('[data-role=comparison-value]').first()).toHaveCSS('font-size', '19px');
  await key.click({ force: true });
  await expect(map).toHaveAttribute('data-view', 'wireframe');
  await expect(map.locator('[data-role=te-tier-drop]')).toHaveCount(6);
  await expect(map.locator('[data-role=te-axis-label]')).toHaveText(['Ability ↑', 'Cost →', 'Speed ↗']);
  await expect(page.locator('.te-screen-title')).toContainText('Models · 3D');
  await expect(page.locator('.te-screen-title b')).toHaveCSS('white-space', 'nowrap');

  alpha.efforts.find(tier => tier.effort === 'high').time = null;
  expect(await receive('display', { data })).toBe(true);
  await expect(map).toHaveAttribute('data-view', 'ladder');
  await expect(map.locator('[data-role=te-recommended-point]')).toHaveText('★H');
  await expect(map.locator('circle.current')).toHaveCount(1);
  await expect(page.locator('.te-screen-title')).toContainText('Some tiers lack published speed');
  await expect(page.locator('.te-map-header')).toHaveText('Some tiers lack published speed · showing flat view · Turn to compare');
  await expect(page.getByRole('heading', { name: 'Current M Alpha' })).toBeVisible();

  for (const model of [alpha, bravo]) for (const effort of model.efforts) effort.time = null;
  expect(await receive('display', { data })).toBe(true);
  await expect(map).toHaveAttribute('data-view', 'ladder');
  await expect(page.locator('.te-screen-title')).toContainText('No published speed');
  await expect(page.locator('.te-map-header')).toHaveText('No published speed · showing flat view · Turn to compare');
});

test('D712 Models keeps the English heading, legend and hint aligned on one row', async ({ page }) => {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell })).toBe(true);
  const data = sampleWithDetails();
  data.projection.rows[0].name.en = 'Claude Code Workspace Plus';
  const ref = data.subscriptions[0].subscriptionRef;
  const [alpha] = data.details.publication.models;
  alpha.efforts.forEach((tier, index) => { tier.time = (index + 1) * 60; });
  data.details.recentSessions = [{ sessionRef: '00000000000000a1', subscriptionRef: ref, source: 'codex',
    model: alpha.id, effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T12:25:00Z', totalTokens: 4000 }];
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  await page.getByRole('button', { name: '1 · Claude Code Workspace Plus' }).click({ force: true });
  const key = page.getByRole('button', { name: 'Models', exact: true });
  await key.click({ force: true });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const header = page.locator('.te-screen-title');
  for (const [view, legend] of [['ladder', 'Ability × relative cost'], ['wireframe', /[Cc]ost × speed/]]) {
    await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', view);
    await expect(header.locator('small').first()).toContainText(legend);
    await expect(header.locator('small').first()).toHaveCSS('font-size', '11px');
    expect(await header.evaluate(node => {
      const [title, legend, hint] = [...node.querySelectorAll('b, small')].map(el => el.getBoundingClientRect());
      return Math.abs(title.y - legend.y) <= 1 && Math.abs(title.y - hint.y) <= 1 &&
        title.right <= legend.left && legend.right <= hint.left && hint.right <= node.getBoundingClientRect().right;
    })).toBe(true);
    if (view === 'ladder') await key.click();
  }
});
