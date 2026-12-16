// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { assertChartOrder } from '../chart-order.mjs';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';
import { withEffortComparisons, withoutCurrentEfforts } from '../te-comparison-fixture.mjs';
import { scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';

const now = new Date('2026-11-04T12:30:00Z');
const independentCost = JSON.parse(readFileSync(new URL('../../../../testdata/cost-fixture/independent-cost.json', import.meta.url), 'utf8'));

test('K3: the knob uses the Go comparison even when the published index falls', async ({ page }) => {
  const { data, models } = ownerModels();
  const [model, other] = models;
  model.recommended = 'max';
  model.efforts.find(tier => tier.effort === 'xhigh').ability = 50.2;
  model.efforts.find(tier => tier.effort === 'max').ability = 48.79;
  data.details.recentSessions[0].effort = 'xhigh';
  const current = { effort: 'xhigh', basis: 'live', source: 'codex', observedAt: '2026-11-04T12:20:00Z' };
  const target = {
    effort: 'max', abilityBaseline: 46, abilityTarget: 47.58, abilityDelta: 1.58,
    abilityRelative: 1.58 / 46, abilityPercent: 3, costCurrent: 2, costTarget: 4, costRatio: 2,
    timeCurrent: 60, timeTarget: 120, speedRatio: 0.5,
  };
  const ref = data.subscriptions[0].subscriptionRef;
  const ranked = { model: model.id, tokens: 40_000, current };
  const secondary = { model: other.id, tokens: independentCost.requests.outputOnly.totalTokens, current: null };
  const scopes = [
    { scope: 'all', models: [ranked, secondary], otherModels: 0 },
    { scope: ref, models: [{ ...ranked, current: null }], otherModels: 0 },
  ];
  const reverse = { ...target, effort: 'xhigh', abilityBaseline: 47.58, abilityTarget: 46, abilityDelta: -1.58,
    abilityRelative: -1.58 / 47.58, abilityPercent: -3, costCurrent: 4, costTarget: 2, costRatio: 0.5,
    timeCurrent: 120, timeTarget: 60, speedRatio: 2 };
  data.details.effortComparisons = {
    publicationId: data.details.publication.publicationId,
    today: [{ ...scopes[0], models: [{ ...ranked, current: { ...current, effort: 'max' } }] }],
    recent7d: scopes, recent30d: scopes,
    ladders: [
      { model: model.id, current: 'xhigh', efforts: ['xhigh', 'max'], targets: [target] },
      { model: model.id, current: 'max', efforts: ['xhigh', 'max'], targets: [reverse] },
    ],
    truncated: false,
  };
  data.details.recentSessions[1].totalTokens = 90_000;
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  const receive = await openOwnerModels(page, data);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const chart = page.locator('[data-role=te-effort-map]');
  const keys = page.locator('[data-role=te-model-key]');
  await expect(keys.nth(0)).toHaveAttribute('title', model.name);
  await expect(keys.nth(1)).toHaveAttribute('title', other.name);
  assertChartOrder(await keys.evaluateAll(nodes => nodes.filter(node => !node.disabled)
    .map(node => ({ id: node.title, pos: node.getBoundingClientRect().left }))), [model.name, other.name], 'Go model order');
  await expect(chart.locator('circle.current')).toHaveCount(1);
  await expect(chart.locator('[data-role=te-recommended-point]')).toHaveText('★MAX');
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const messageCount = await page.evaluate(() => window.sent.length);
  await dial.press('ArrowRight');
  const values = page.locator('[data-role=comparison-value]');
  await expect(values).toHaveText(['+3%', '2.00×', '0.50×']);
  const abilityBar = values.first().locator('..').locator('.te-bar i');
  expect(await abilityBar.evaluateAll(segments => segments.findLastIndex(segment => segment.classList.contains('lit'))))
    .toBeGreaterThanOrEqual(await abilityBar.evaluateAll(segments => segments.findIndex(segment => segment.classList.contains('needle'))));
  target.abilityBaseline = target.abilityTarget = target.abilityDelta = target.abilityRelative = target.abilityPercent = null;
  expect(await receive('display', { data })).toBe(true);
  await expect(values).toHaveText(['—', '2.00×', '0.50×']);
  await dial.press('ArrowLeft');
  await dial.press('ArrowRight');
  await dial.press('Enter');
  expect(await page.evaluate(from => window.sent.slice(from).filter(message => message.type === 'action'), messageCount)).toEqual([]);

  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(values).toHaveText(['—', '—', '—']);
  await expect(dial).toBeDisabled();
  await expect(chart.locator('circle.current')).toHaveCount(0);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await dial.press('ArrowLeft');
  await expect(values).toHaveText(['−3%', '0.50×', '2.00×']);
  const maxLine = page.locator('.te-lower p');
  await expect(maxLine).toContainText('MAX · same task · API price');
  expect(await maxLine.evaluate(line => line.scrollWidth - line.clientWidth)).toBeLessThanOrEqual(0);

  expect(await receive('shell', { ...shell, range: '30d' })).toBe(true);
  await expect(page.locator('.te-lower h2')).toHaveText('Current XH ' + model.name);
  await expect(values).toHaveText(['—', '—', '—']);
  const comparisons = data.details.effortComparisons;
  delete data.details.effortComparisons;
  data.details.recentSessions[1].totalTokens = 1000;
  expect(await receive('display', { data })).toBe(true);
  await expect(values).toHaveText(['—', '—', '—']);
  await expect(chart.locator('circle.current')).toHaveCount(0);

  data.details.effortComparisons = comparisons;
  expect(await receive('display', { data })).toBe(true);
  await expect(dial).toBeEnabled();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  expect(await receive('tick', { nowUnixMs: String(+midnight), reason: 'deadline' })).toBe(true);
  await expect(values).toHaveText(['—', '—', '—']);
  await expect(dial).toBeDisabled();

  // AUD-02: the ranking and the current effort belong to the day the engine counted, not to the reply's arrival.
  await page.clock.setFixedTime(midnight);
  for (const calculatedOn of [data.calculatedOn, undefined]) {
    expect(await receive('display', { data: { ...data, calculatedOn } })).toBe(true);
    await expect(values).toHaveText(['—', '—', '—']);
    await expect(dial).toBeDisabled();
  }
  data.calculatedOn = '2026-11-05';
  expect(await receive('display', { data })).toBe(true);
  await expect(dial).toBeEnabled();
});

test('D791: with no known current effort the knob turns from the recommended one, and nothing is marked current', async ({ page }) => {
  const { data, models } = ownerModels();
  const live = { model: models[2].id, tokens: 0, current: null };
  withoutCurrentEfforts(data);
  const comparisons = data.details.effortComparisons;
  comparisons.recent30d = comparisons.recent30d.map(scope => scope.scope === 'all' ? { ...scope, liveModels: [live] } : scope);
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  const receive = await openOwnerModels(page, data);
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const detents = page.locator('[data-role=te-detent]'), detentKeys = page.locator('[data-role=te-detent-key]');
  const display = page.locator('[data-role=te-dot]');
  const heading = page.locator('.te-lower h2'), values = page.locator('[data-role=comparison-value]');
  const map = page.locator('[data-role=te-effort-map]');
  const pointer = () => detents.evaluateAll(labels => labels.findIndex(label => label.classList.contains('current')));
  // D-knob review A: the previewed effort lights its lamp white; no orange arc; XH and MAX start at x 542.
  const previewLamps = async (preview, observed) => {
    expect(await page.locator('.te-dial-lamp.preview').evaluateAll(l => l.map(n => n.dataset.level))).toEqual(preview);
    expect(await page.locator('.te-dial-lamp.observed').evaluateAll(l => l.map(n => n.dataset.level))).toEqual(observed);
    for (const key of await detentKeys.all()) await expect(key).toHaveCSS('box-shadow', 'none');
    for (const code of ['XH', 'MAX']) {
      expect(await page.locator('[data-role=te-detent]', { hasText: new RegExp('^' + code + '$') }).evaluate(n => n.getBBox().x)).toBeCloseTo(542, 1);
    }
  };
  const unmarked = async () => {
    await expect(page.locator('.te-deck .observed')).toHaveCount(0);
    await expect(map.locator('circle.current')).toHaveCount(0);
    await expect(page.locator('[data-role=te-rocket], .te-dot .cur')).toHaveCount(0);
    await expect(page.locator('[data-role=te-screen]')).not.toContainText(/current|now/i);
    expect(await display.getAttribute('aria-label')).not.toMatch(/now/i);
  };
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  // The first model is in the ranking; the third has only a live record and follows it.
  const keys = page.locator('[data-role=te-model-key]');
  expect(await keys.evaluateAll(nodes => nodes.slice(0, 3).map(node => node.title)))
    .toEqual([...comparisons.recent30d[0].models.map(entry => models.find(model => model.id === entry.model).name), models[2].name]);
  await expect(keys.first().locator('b')).toHaveText('—');
  const { name } = models.find(model => model.id === comparisons.recent30d[0].models[0].model);

  await expect(dial).toBeEnabled();
  expect(await pointer()).toBe(1);
  await expect(heading).toHaveText('Recommended ★M ' + name);
  await expect(values).toHaveText(['±0%', '1.00×', '1.00×']);
  await expect(page.locator('.te-lower p')).toContainText('relative to recommended M');
  await expect(display).toHaveAttribute('aria-label', name + ' Recommended M');
  expect(await page.locator('.te-lower p').evaluate(line => line.scrollWidth - line.clientWidth)).toBeLessThanOrEqual(0);
  expect(await display.locator('text.name').first().evaluate(caption => caption.getBBox().x + caption.getBBox().width)).toBeLessThanOrEqual(64);
  await unmarked();

  const from = await page.evaluate(() => window.sent.length);
  await dial.press('ArrowRight');
  expect(await pointer()).toBe(2);
  await expect(heading).toHaveText('Preview H ' + name);
  const high = comparisons.fallbackLadders.find(ladder => ladder.model === comparisons.recent30d[0].models[0].model).targets[2];
  await expect(values).toHaveText([`+${high.abilityPercent}%`, high.costRatio.toFixed(2) + '×', high.speedRatio.toFixed(2) + '×']);
  await expect(page.locator('.te-lower p')).toContainText('relative to recommended M');
  await expect(display).toHaveAttribute('aria-label', `Preview ${name} H · Recommended M`);
  await expect(display.locator('text.note')).toHaveCount(0);
  await detentKeys.nth(4).hover();
  await expect(detentKeys.nth(4)).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(detents.nth(4)).toHaveCSS('fill', 'rgb(28, 29, 31)');
  await previewLamps(['H'], []);
  await unmarked();
  // Held still, the knob shows the recommended effort again (A/B); let go, the preview is back.
  const box = await dial.boundingBox(), centre = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(...centre);
  await page.mouse.down();
  await page.clock.runFor(300);
  await expect(heading).toHaveText('Recommended ★M ' + name);
  await page.mouse.up();
  await expect(heading).toHaveText('Preview H ' + name);
  await dial.press('Enter');
  await expect(heading).toHaveText('Recommended ★M ' + name);
  await previewLamps([], []);
  // A drag, a detent and the 3D view.
  await page.mouse.down();
  await page.mouse.move(centre[0], centre[1] - 78, { steps: 6 });
  await page.mouse.up();
  await expect(heading).toHaveText('Preview MAX ' + name);
  await previewLamps(['MAX'], []);
  await detentKeys.nth(0).click();
  await expect(heading).toHaveText('Preview L ' + name);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await expect(map).toHaveAttribute('data-view', 'wireframe');
  await unmarked();
  expect(await page.evaluate(at => window.sent.slice(at).filter(message => message.type === 'action'), from)).toEqual([]);

  // The live-only model turns too.
  await keys.nth(2).click();
  await expect(keys.nth(2)).toHaveAttribute('aria-pressed', 'true');
  // An incomplete delivery omits this model’s comparison ladder.
  comparisons.fallbackLadders = comparisons.fallbackLadders.filter(ladder => ladder.model !== models[2].id);
  expect(await receive('display', { data })).toBe(true);
  await expect(dial).toBeDisabled();
  await keys.first().click();
  await expect(dial).toBeEnabled();

  // A request with an effort arrives: the same knob now has a current effort and says so.
  const known = ownerModels().data;
  expect(await receive('display', { data: withEffortComparisons(known) })).toBe(true);
  await expect(heading).toHaveText(/^Current H /);
  await expect(page.locator('[data-role=te-detent].observed')).toHaveText('H');
});

test('P1 hidden member leaves the visible model’s recommended preview available', async ({ page }) => {
  const { data, models, session } = ownerModels();
  const hidden = '1122334455667788';
  const claude = data.projection.rows.find(row => row.id === 'claude');
  claude.accounts[0].subscriptionRef = hidden;
  claude.accounts[0].accountLocator = hidden;
  data.subscriptions.push({ subscriptionRef: hidden, accounts: [{ tool: 'claude', account: claude.accounts[0] }] });
  data.details.recentSessions.push({ ...session(models[3].id, 3, '2026-11-04T12:18:00Z', 'max', 500), subscriptionRef: hidden, source: 'claude' });
  withoutCurrentEfforts(data);
  const receive = await openOwnerModels(page, data);
  const dial = page.getByRole('button', { name: 'Effort preview' });
  await expect(dial).toBeEnabled();
  await expect(page.getByTitle(models[3].name, { exact: true })).toBeVisible();
  expect(await receive('appearance', { ...appearance, theme: 'day', reduceMotion: true, hiddenMembers: [hidden] })).toBe(true);
  await expect(page.getByTitle(models[3].name, { exact: true })).toHaveCount(0);
  await expect(page.getByTitle(models[0].name, { exact: true })).toBeVisible();
  await expect(dial).toBeEnabled();
  await dial.press('ArrowRight');
  await expect(page.locator('.te-lower h2')).toHaveText('Preview H ' + models[0].name);
  await expect(page.locator('.te-lower p')).toContainText('relative to recommended M');
  await expect(page.locator('.te-dial-lamp.observed')).toHaveCount(0);
});

test('P1 published detents work without a recommendation in All, a subscription, and More', async ({ page }) => {
  const { data, models, session } = ownerModels();
  for (const [i, model] of models.entries()) {
    model.recommended = '';
    model.efforts = model.efforts.filter(level => ['low', 'high'].includes(level.effort));
    model.efforts.forEach(level => { level.star = false; });
    if (i > 1) data.details.recentSessions.push(session(model.id, i, '2026-11-04T12:18:00Z', '', 500 - i));
  }
  withoutCurrentEfforts(data);
  data.details.effortComparisons.fallbackLadders = models.map(model => ({
    model: model.id, current: '', efforts: ['low', 'high'], targets: [],
  }));
  await openOwnerModels(page, data);
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const keys = page.locator('[data-role=te-detent-key]');
  for (const scope of ['All', 'subscription']) {
    if (scope === 'subscription') await page.locator('[data-role=te-subscription]').first().click();
    await expect(dial).toBeEnabled();
    await expect(keys.nth(1)).toBeDisabled();
    await keys.nth(2).click();
    await expect(page.locator('.te-lower h2')).toHaveText('Preview H ' + models[0].name);
    await expect(page.locator('[data-role=comparison-value]')).toHaveText(['—', '—', '—']);
    await expect(page.locator('.te-dial-lamp.observed')).toHaveCount(0);
    await expect(page.locator('.te-dial-lamp.preview')).toHaveAttribute('data-level', 'H');
  }
  await page.locator('[data-role=te-model-key]').last().click();
  await page.getByRole('button', { name: models[3].name, exact: true }).click();
  await expect(dial).toBeEnabled();
  await dial.press('ArrowLeft');
  await expect(page.locator('.te-lower h2')).toHaveText('Preview L ' + models[3].name);
  await expect(page.locator('[data-role=comparison-value]')).toHaveText(['—', '—', '—']);
});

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
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  const key = page.getByRole('button', { name: 'Models', exact: true });
  await expect(key).toBeEnabled({ timeout: 2500 });
  await key.click({ force: true });
  const map = page.locator('[data-role=te-effort-map]');
  await expect(map).toHaveAttribute('data-view', 'ladder');
  await expect(map.locator('[data-role=te-recommended-point]')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Current ★M Alpha' })).toBeVisible();
  // Bravo, Charlie and Delta share one endpoint, so none of those series can own a name there.
  await expect(map.locator('.model-name')).toHaveText(['Alpha']);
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
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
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
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  const key = page.getByRole('button', { name: 'Models', exact: true });
  await key.click({ force: true });
  const map = page.locator('[data-role=te-effort-map]');
  await expect(map.locator('[data-role=te-tier-label]')).toHaveText(['L', 'M', '★H', 'XH', 'MAX'], { timeout: 2000 });
  await expect(map.locator('.model-name')).toHaveText(['Alpha']);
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
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await expect(map).toHaveAttribute('data-view', 'ladder');
  await expect(map.locator('[data-role=te-recommended-point]')).toHaveText('★H');
  await expect(map.locator('circle.current')).toHaveCount(1);
  await expect(page.locator('.te-screen-title')).toContainText('Some tiers lack published speed');
  await expect(page.locator('.te-map-header')).toHaveText('Some tiers lack published speed · showing flat view · Turn to compare');
  await expect(page.getByRole('heading', { name: 'Current M Alpha' })).toBeVisible();

  for (const model of [alpha, bravo]) for (const effort of model.efforts) effort.time = null;
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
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
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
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

async function openOwnerModels(page, data, theme = 'day', range = '30d') {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw) || window.modelPlanCockpit.reject(), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, theme, reduceMotion: true }, shell: { ...shell, range } })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  return receive;
}

async function captureOwnerModels(page, receive, testInfo, name) {
  const localized = ['ladder', 'wireframe', 'history'].includes(name);
  for (const locale of localized ? ['en', 'zh-CN'] : ['en']) {
    for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
      expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
      const screen = page.locator('[data-role=te-screen]');
      await screen.evaluate(async node => {
        await document.fonts.ready;
        const finite = node.getAnimations({ subtree: true }).filter(animation =>
          Number.isFinite(animation.effect?.getComputedTiming().endTime));
        await Promise.allSettled(finite.map(animation => animation.finished));
      });
      await expect(screen).toHaveCSS('opacity', '1');
      if (localized) await expect(screen.locator('[data-role=te-effort-map]')).toBeVisible();
      const suffix = locale === 'zh-CN' ? '-zh' : '';
      await page.screenshot({ path: testInfo.outputPath(`parity-${finish}-${name}${suffix}.png`), scale: 'css', animations: 'disabled' });
    }
  }
  if (localized) expect(await receive('appearance', { ...appearance, theme: 'night', reduceMotion: true })).toBe(true);
}

async function expectLocalChartLabels(chart) {
  const findings = await chart.evaluate(svg => {
    const labels = [...svg.querySelectorAll('.model-name, [data-role=te-tier-label]')];
    const findings = [];
    for (const label of labels) {
      const tier = label.getAttribute('data-role') === 'te-tier-label';
      const series = label.closest('g.focus, g.secondary');
      const owner = tier ? label.closest('g:has(> circle)')?.querySelector(':scope > circle') :
        Array.from(series.querySelectorAll(':scope > g > circle')).at(-1);
      if (!owner) { findings.push(label.textContent + ' has no point'); continue; }
      const x = owner.cx.baseVal.value, y = owner.cy.baseVal.value;
      const box = label.getBBox();
      const distance = Math.hypot(Math.max(box.x - x, x - box.x - box.width, 0),
        Math.max(box.y - y, y - box.y - box.height, 0));
      if (distance > 12.5) findings.push(`${label.textContent} is ${distance.toFixed(1)} px from its point`);
    }
    return findings;
  });
  expect(findings).toEqual([]);
}

test('D698: Models includes unbound and unscored session models without attributing them to another subscription', async ({ page }, testInfo) => {
  const { data, models, session } = ownerModels();
  const ref = data.subscriptions[0].subscriptionRef;
  const older = '2026-10-21T12:19:00Z';
  const recent = '2026-11-04T12:19:00Z';
  const unboundTokens = independentCost.requests.outputOnly.totalTokens;
  data.details.recentSessions = [
    session(models[0].id, 0, recent, 'high', 6000),
    { ...session(models[1].id, 1, recent, 'high', unboundTokens), subscriptionRef: null },
  ];
  const receive = await openOwnerModels(page, data);
  const modelsPage = page.getByRole('button', { name: 'Models', exact: true });
  await modelsPage.click();
  const map = page.locator('[data-role=te-effort-map]');
  await expect(map.locator('title').first()).toBeAttached();
  await expect(page.getByTitle(models[1].name, { exact: true })).toBeVisible();
  await expect(map.locator('title').filter({ hasText: models[1].name }).first()).toBeAttached();

  const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
  const ranked = (index, model, modelDisplay, total, subscriptionRef) => ({
    sessionRef: '00000000000000b' + index, source: 'codex', subscriptionRef, model, modelDisplay,
    modelApprox: false, effort: 'medium', projectRef: null, projectKind: 'none', projectLabel: null,
    projectState: 'unnamed', title: null, firstObservedAt: older, lastObservedAt: older, running: false,
    tokens: tokens(total), share: 0.1, costUsd: null, costState: 'unpriced',
  });
  const seed = data.history.usage.today;
  data.history.coverage = 'local-history';
  data.history.usage.measure = 'total-tokens';
  data.history.usage.recent30d = {
    ...seed, projects: [], sessions: [
      ranked(1, null, 'Unlisted Foreign', 22_000, 'ffffffffffffffff'),
      { ...ranked(2, models[2].id, undefined, 11_000, null), modelApprox: true },
    ], sessionCount: 4, tokens: tokens(49_000),
    unboundModels: [
      { model: 'unknown', modelDisplay: 'Unscored Aurora', effort: null, lastObservedAt: older, tokens: 12_000 },
      { model: models[1].id, effort: 'high', lastObservedAt: recent, tokens: unboundTokens },
    ],
    subscriptionProjects: [{ subscriptionRef: ref, projects: [], otherProjects: 0, sessionCount: 1, models: [
      { model: models[0].id, effort: 'high', lastObservedAt: recent, tokens: 6000 },
      { model: 'unknown', modelDisplay: 'Unscored Nova', effort: 'high', lastObservedAt: older, tokens: 5000 },
    ] }],
  };
  expect(await receive('display', { data })).toBe(true);
  const unscored = page.getByTitle('Unscored Aurora', { exact: true });
  await expect(unscored).toBeVisible();
  await expect(page.getByRole('button', { name: 'More +1', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'More +1', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Unscored Nova', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unlisted Foreign', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: models[2].name, exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await unscored.click();
  await expect(page.locator('.te-lower h2')).toHaveText('Unscored Aurora');
  await expect(page.getByText('No published scores', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Effort preview' })).toBeDisabled();
  await expect(page.locator('.te-map-header')).not.toContainText('Turn to compare');
  await expect(map.locator('title').filter({ hasText: 'Unscored Aurora' })).toHaveCount(0);
  await captureOwnerModels(page, receive, testInfo, 'unscored');

  await page.locator('[data-role=te-subscription]').first().click();
  await expect(unscored).toHaveCount(0);
  await expect(page.getByTitle(models[1].name, { exact: true })).toHaveCount(0);
  await page.getByTitle('Unscored Nova', { exact: true }).click();
  await expect(page.locator('.te-lower h2')).toHaveText('Unscored Nova');
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(page.getByTitle('Unscored Nova', { exact: true })).toHaveCount(0);
  await expect(page.getByTitle('Unlisted Foreign', { exact: true })).toHaveCount(0);
  await expect(page.getByTitle(models[2].name, { exact: true })).toHaveCount(0);
});

test('AUD-02: the legacy ranking uses the engine\'s aggregates only on the day it counted', async ({ page }) => {
  const { data, models } = ownerModels();
  const ref = data.subscriptions[0].subscriptionRef;
  const recent = '2026-11-04T11:00:00Z';
  data.details.recentSessions = [];
  data.history.coverage = 'local-history';
  data.history.usage.measure = 'total-tokens';
  data.history.usage.today = { ...data.history.usage.today, projects: [], sessions: [],
    subscriptionProjects: [{ subscriptionRef: ref, projects: [], otherProjects: 0, sessionCount: 1, models: [
      { model: 'unknown', modelDisplay: 'Unscored Zulu', effort: 'high', lastObservedAt: recent, tokens: 5000 },
    ] }] };
  const receive = await openOwnerModels(page, data, 'day', 'today');
  const zulu = page.getByTitle('Unscored Zulu', { exact: true });
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await page.locator('[data-role=te-subscription]').first().click();
  await expect(zulu).toBeVisible();
  for (const calculatedOn of ['2026-11-05', '2026-11-03', undefined]) {
    expect(await receive('display', { data: { ...data, calculatedOn } })).toBe(true);
    await expect(zulu).toHaveCount(0);
  }
  expect(await receive('display', { data })).toBe(true);
  await expect(zulu).toBeVisible();
  void models;
});

function ownerModels() {
  const data = sampleWithDetails();
  const ref = data.subscriptions[0].subscriptionRef;
  const [seed] = data.details.publication.models;
  const tiers = ['low', 'medium', 'high', 'xhigh', 'max'];
  const names = ['GPT-6 Luna', 'GPT-6.2 Sol', 'GPT-6.2 Astra', 'GPT-6.1 Sol'];
  const models = names.map((name, index) => ({ ...seed, id: 'owner-' + index, name, recommended: 'medium',
    efforts: tiers.map((effort, rank) => ({ effort, label: effort, ability: [10, 18, 21, 23, 26][rank] + index * 15,
      cost: [0.125, 0.55, 1, 1.9, 2.5][rank] * (index ? 2 + index : 1), time: 60 + rank * 20, star: rank === 1 })) }));
  const session = (model, index, date, effort, totalTokens) => ({
    sessionRef: '00000000000000a' + index, subscriptionRef: ref, source: 'codex', model, effort, projectLabel: null,
    lastObservedAt: date, totalTokens,
  });
  data.details.publication.models = models.slice(0, 1);
  data.details.publishedModels = models;
  data.details.recentSessions = [
    session(models[0].id, 0, '2026-11-04T12:20:00Z', 'high', 40_000),
    session(models[1].id, 1, '2026-11-04T12:19:00Z', 'high', independentCost.requests.outputOnly.totalTokens),
  ];
  return { data, models, session };
}

test('D766: keyboard focus shows on the effort controls and clears on pointer input', async ({ page }) => {
  const { data } = ownerModels();
  await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const low = page.getByRole('button', { name: 'L', exact: true });
  await dial.focus();
  await expect(dial).toHaveCSS('outline-width', '0px');
  await page.locator('[data-role=te-model-key]:enabled').last().focus();
  await page.keyboard.press('Tab');
  await expect(dial).toBeFocused();
  await expect(dial).toHaveCSS('outline-width', '2px');
  await expect(dial).toHaveCSS('outline-color', 'rgb(223, 96, 76)');
  await page.keyboard.press('Tab');
  await expect(low).toBeFocused();
  await expect(low).toHaveCSS('outline-width', '2px');
  await dial.click();
  await dial.focus();
  await expect(dial).toHaveCSS('outline-width', '0px');
});

test('b14-owner-17 / D771 and D772: D24 dial hit zones, wheel and effort detent actions', async ({ page }, testInfo) => {
  const { data } = ownerModels();
  const receive = await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const comparison = page.locator('.te-lower h2');
  await expect(comparison).toHaveText('Current H GPT-6 Luna');
  const deck = await page.locator('[data-role=te-deck]').boundingBox();
  const hitZones = [
    ['L', 444.15, 479.8], ['M', 444.15, 433.8], ['H', 484, 410.8],
    ['XH', 523.85, 433.8], ['MAX', 523.85, 479.8],
  ];
  for (const [name, x, y] of hitZones) {
    const zone = await page.getByRole('button', { name, exact: true }).boundingBox();
    expect(Math.abs(zone.x - deck.x - x)).toBeLessThan(0.02);
    expect(Math.abs(zone.y - deck.y - y)).toBeLessThan(0.02);
    expect([zone.width, zone.height]).toEqual([32, 30]);
  }
  await dial.click({ position: { x: 36, y: 14 } });
  await expect(comparison).toHaveText('Preview XH GPT-6 Luna', { timeout: 1500 });
  await dial.click({ position: { x: 36, y: 58 } });
  await expect(comparison).toHaveText('Current H GPT-6 Luna');
  await page.getByRole('button', { name: 'MAX', exact: true }).hover();
  await page.mouse.down();
  await expect(comparison).toHaveText('Preview MAX GPT-6 Luna');
  await page.mouse.up();
  await expect(page.locator('.te-dial-index')).toHaveCSS('transform', 'matrix(-0.5, 0.866025, -0.866025, -0.5, 0, 0)');
  await expect(page.locator('.te-dial-lamp.observed')).toHaveAttribute('data-level', 'H');
  await expect(page.locator('.te-dial-lamp.preview')).toHaveAttribute('data-level', 'MAX');
  await expect(page.locator('.te-dial-lamp.preview')).toHaveCSS('background-image', /radial-gradient/);
  for (const key of await page.locator('[data-role=te-detent-key]').all()) await expect(key).toHaveCSS('box-shadow', 'none');
  expect(await page.locator('[data-role=te-detent]', { hasText: /^MAX$/ }).evaluate(n => n.getBBox().x)).toBeCloseTo(542, 1);
  expect(await page.locator('[data-role=te-effort-map]').evaluate(svg => {
    const ticks = [...svg.querySelectorAll('[data-role=te-ability-tick]')].map(tick => tick.getBBox());
    const left = Math.max(...ticks.map(box => box.x + box.width));
    return [...svg.querySelectorAll('[data-role=te-tier-label], .model-name')].every(label => label.getBBox().x > left);
  })).toBe(true);
  await page.mouse.move(2, 2);
  await captureOwnerModels(page, receive, testInfo, 'effort');
  await page.getByRole('button', { name: 'M', exact: true }).press('Space');
  await expect(comparison).toHaveText('Preview M GPT-6 Luna');
  await dial.click();
  await expect(comparison).toHaveText('Current H GPT-6 Luna');
  await page.getByRole('button', { name: 'L', exact: true }).click();
  await page.getByRole('button', { name: 'H', exact: true }).click();
  await expect(comparison).toHaveText('Current H GPT-6 Luna');

  await dial.hover();
  await page.mouse.wheel(0, -1);
  await page.mouse.wheel(0, -20);
  await expect(comparison).toHaveText('Current H GPT-6 Luna');
  // The tiny delta and half-threshold movement never advance a detent.
  await page.mouse.wheel(0, -40);
  await expect(comparison).toHaveText('Preview XH GPT-6 Luna');
  await page.mouse.wheel(0, -30);
  await expect(comparison).toHaveText('Preview XH GPT-6 Luna');
  await dial.press('Enter');
  await expect(comparison).toHaveText('Current H GPT-6 Luna');

  const { x, y, width, height } = await dial.boundingBox();
  const center = [x + width / 2, y + height / 2];
  await page.mouse.move(...center);
  await page.mouse.down();
  await page.mouse.move(center[0] + 26, center[1]);
  await page.mouse.up();
  await expect(comparison).toHaveText('Preview XH GPT-6 Luna');
  await page.mouse.down();
  await expect(comparison).toHaveText('Current H GPT-6 Luna');
  await page.mouse.up();
  await expect(comparison).toHaveText('Preview XH GPT-6 Luna');
  await page.keyboard.press('Escape');
  await expect(comparison).toHaveText('Current H GPT-6 Luna');
});

test('b14-owner-29 / D771: crowded effort and model labels never overlap', async ({ page }, testInfo) => {
  const { data, models } = ownerModels();
  for (let i = 0; i < 8; i++) models.push({ ...structuredClone(models[2]),
    id: 'owner-extra-' + i, name: 'GPT-6.2 Astra Extended Reasoning ' + i });
  for (const [index, model] of models.entries()) {
    for (const [rank, effort] of model.efforts.entries()) {
      effort.ability = 50 + rank * 0.05;
      effort.cost = rank < 2 ? 1 + rank * 0.2 : 90 + rank * 0.1;
    }
    data.details.recentSessions.push({ ...data.details.recentSessions[0], model: model.id,
      sessionRef: '00000000000000c' + index.toString(16), effort: 'low' });
  }
  const receive = await openOwnerModels(page, withEffortComparisons(data), 'night');
  const modelsKey = page.getByRole('button', { name: 'Models', exact: true });
  const chart = page.locator('[data-role=te-effort-map]');
  await modelsKey.click();
  for (const view of ['ladder', 'wireframe']) {
    await expect(chart).toHaveAttribute('data-view', view);
    await page.evaluate(() => document.fonts.ready);
    await expectLocalChartLabels(chart);
    await expect(chart.locator('[data-role=te-recommended-point] [data-role=te-tier-label]')).toHaveText('★M');
    await expect(chart.locator('g:has(> circle.current) [data-role=te-tier-label]')).toBeVisible();
    await expect(chart.locator('.secondary .model-name')).toHaveCount(0);
    const labels = chart.locator('.model-name, [data-role=te-tier-label]');
    expect(await labels.evaluateAll(nodes => {
      const boxes = nodes.map(node => node.getBBox());
      return boxes.length >= 2 && boxes.every((a, i) => boxes.slice(i + 1).every(b =>
        a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y));
    }), view).toBe(true);
    expect(await chart.evaluate(svg => {
      const boxes = [...svg.querySelectorAll('.model-name, [data-role=te-tier-label]')].map(label => label.getBBox());
      const lines = svg.querySelectorAll('g.focus > polyline, g.secondary > polyline, [data-role=te-frontier] polyline:first-child');
      return [...lines].every(line => {
        const length = line.getTotalLength();
        for (let i = 0; i <= length; i += 1) {
          const point = line.getPointAtLength(i);
          if (boxes.some(box => point.x > box.x && point.x < box.x + box.width &&
            point.y > box.y && point.y < box.y + box.height)) return false;
        }
        return true;
      });
    }), view + ' traces clear of labels').toBe(true);
    await captureOwnerModels(page, receive, testInfo, view);
    if (view === 'ladder') await modelsKey.click();
  }
});

test('b14-owner-28 / D771: Where and Models retain published 30-day observations when a thread changes model', async ({ page }, testInfo) => {
  const { data, models, session } = ownerModels();
  const [luna, sol, astra, oldSol] = models;
  const sums = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
  const ranked = (model, thread, date, effort, total) => ({
    sessionRef: '00000000000000a' + thread, subscriptionRef: data.subscriptions[0].subscriptionRef,
    source: 'codex', model, effort, lastObservedAt: date, projectRef: null, projectKind: 'none',
    projectState: 'none', projectLabel: null, title: model, modelApprox: false, firstObservedAt: date,
    tokens: sums(total), costState: 'unpriced', costUsd: null, running: false, share: 0.25,
  });
  const sessions = [
    ranked(astra.id, 0, '2026-10-20T12:00:00Z', 'medium', 90_400_000),
    ranked(oldSol.id, 2, '2026-10-21T12:00:00Z', 'high', 185_300),
    ranked(luna.id, 3, '2026-10-24T12:00:00Z', 'medium', 247_500),
  ];
  const seed = data.history.usage.today;
  const empty = { ...seed, sessions: [], projects: [], sessionCount: 0, projectCount: 0, tokens: sums(0) };
  const thirty = { ...empty, sessions, sessionCount: sessions.length, tokens: sums(90_832_800) };
  delete thirty.subscriptionProjects;
  data.history = { ...data.history, coverage: 'local-history', usage: {
    measure: 'total-tokens', today: empty, recent7d: empty, recent30d: thirty,
  } };
  // A newer live reading of the same session currently uses Luna.
  data.details.recentSessions = [session(luna.id, 0, '2026-11-04T12:20:00Z', 'high', 40_000),
    session(sol.id, 1, '2026-11-04T12:19:00Z', 'high', independentCost.requests.outputOnly.totalTokens)];
  const receive = await openOwnerModels(page, data);
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await page.getByRole('button', { name: 'Where', exact: true }).click();
  const where = page.locator('[data-role=te-where-sessions]');
  await expect(where).toContainText(astra.name);
  await expect(where).toContainText(oldSol.name);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const chart = page.locator('[data-role=te-effort-map]');
  await expect(chart.locator('title').filter({ hasText: astra.name }).first()).toBeAttached({ timeout: 1500 });
  await expect(chart.locator('title').filter({ hasText: oldSol.name }).first()).toBeAttached();
  const keys = page.locator('[data-role=te-model-key]');
  await expect(keys.nth(0)).toHaveAttribute('title', luna.name);
  await expect(keys.nth(1)).toHaveAttribute('title', oldSol.name);
  await expect(keys.nth(2)).toHaveAttribute('title', sol.name);
  expect(independentCost.requests.outputOnly.totalTokens).toBeLessThan(sessions[1].tokens.total);
  assertChartOrder(await keys.evaluateAll(nodes => nodes.slice(0, 3).map(node =>
    ({ id: node.title, pos: node.getBoundingClientRect().left }))), [luna.name, oldSol.name, sol.name], 'Model key order');
  await page.getByRole('button', { name: 'More +1' }).click();
  await page.getByRole('button', { name: astra.name }).click();
  await expect(page.locator('.te-lower h2')).toHaveText('GPT-6.2 Astra');
  await expectLocalChartLabels(chart);
  await expect(chart.locator('[data-role=te-recommended-point] [data-role=te-tier-label]')).toHaveText('★M');
  await captureOwnerModels(page, receive, testInfo, 'history');
});

test('b15-owner-15 (D26 map3d19): the 3D view sets a small rocket on the top of each model\'s pole, at its current tier', async ({ page }) => {
  const { data, models } = ownerModels();
  data.details.recentSessions[1].model = models[0].id;
  await openOwnerModels(page, withEffortComparisons(data));
  const key = page.getByRole('button', { name: 'Models', exact: true });
  await key.click();
  const map = page.locator('[data-role=te-effort-map]');
  await expect(map.locator('[data-role=te-rocket]')).toHaveCount(0);
  await key.click();
  await expect(map).toHaveAttribute('data-view', 'wireframe');
  const rockets = map.locator('[data-role=te-rocket]');
  await expect(rockets).toHaveCount(await map.locator('g.focus, g.secondary').count());
  // The signed glyph: two paths, scaled .9, centred on the pole and standing on its top.
  await expect(rockets.first().locator('path')).toHaveCount(2);
  await expect(rockets.first()).toHaveAttribute('transform', /scale\(\.9\)$/);
  const ring = await map.locator('circle.current').boundingBox();
  const glyph = await map.locator('g.focus [data-role=te-rocket]').boundingBox();
  expect(Math.abs(glyph.x + glyph.width / 2 - (ring.x + ring.width / 2))).toBeLessThan(1);
  expect(glyph.y + glyph.height).toBeLessThanOrEqual(ring.y + ring.height / 2 + 1);
  // White for the selected model, grey for the others.
  const ink = locator => locator.evaluate(node => getComputedStyle(node.querySelector('path')).stroke);
  expect(await ink(map.locator('g.focus [data-role=te-rocket]'))).toBe(await map.locator('g.focus polyline').first().evaluate(node => getComputedStyle(node).stroke));
});

test('te-small-web-fixes-1215: the Models page with no subscription is the Quota page\'s empty block under a bare title', async ({ page }) => {
  const made = scenes.empty();
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell, ...(made.load ?? {}) })).toBe(true);
  expect(await receive('display', { data: made.data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await expect(page.locator('.te-screen-title b')).toHaveText('Models · All');
  await expect(page.locator('.te-lower h2')).toHaveText('No subscriptions yet');
  await expect(page.locator('.te-lower [data-primary]')).toHaveAttribute('data-act', 'subscriptions');
  // Nothing to compare: no legend or hint on the title line and nothing drawn above.
  await expect(page.locator('.te-map-header')).toHaveCount(0);
  await expect(page.locator('[data-role=te-effort-map]')).toHaveCount(0);
  await expect(page.locator('.te-top')).not.toContainText('转旋钮比较');
  // While the engine is still reading it says so, as the Quota page does, and never claims there is no subscription.
  expect(await receive('shell', { ...shell, busy: true })).toBe(true);
  await expect(page.locator('[data-role=te-engine-busy]')).toBeVisible();
  await expect(page.locator('.te-lower')).not.toContainText('No subscriptions yet');
  expect(await receive('shell', { ...shell, busy: false })).toBe(true);
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN', reduceMotion: true })).toBe(true);
  await expect(page.locator('.te-screen-title b')).toHaveText('模型 · 全部');
  await expect(page.locator('.te-top')).not.toContainText('转旋钮比较');
});
