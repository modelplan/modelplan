// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { assertChartOrder } from '../chart-order.mjs';
import { decodePng } from '../png-pixel.mjs';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';
import { deckTools, teEdgeFixture, unpublishedNames, edgeClock, modelsScoreScene } from '../te-edge-fixture.mjs';
import { withEffortComparisons, withoutCurrentEfforts } from '../te-comparison-fixture.mjs';
import { acceptanceFixture } from '../acceptance-fixture.mjs';
import { listedBindings, listedRange, withTodayModels } from '../te-capture-totals.mjs';
import { scenes, mutators } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';

const now = new Date('2026-11-04T12:30:00Z');
const independentCost = JSON.parse(readFileSync(new URL('../../../../testdata/cost-fixture/independent-cost.json', import.meta.url), 'utf8'));

// The chart and its type keep their native size while the rows take space from the plot.
async function expectChartScale(chart, height) {
  await expect(chart).toBeVisible();
  const plotWidth = await chart.getAttribute('data-view') === 'wireframe' ? 352 : 370;
  await expect.poll(() => chart.evaluate(svg => {
    const { a, d } = svg.getScreenCTM();
    const { width, height } = svg.getBoundingClientRect();
    const axis = svg.querySelector('polyline.axis');
    const plot = svg.dataset.view === 'wireframe' ? axis.nextElementSibling : axis;
    const labels = [...svg.querySelectorAll('[data-role=te-axis-label], [data-role=te-cost-tick], [data-role=te-ability-tick]')];
    return { a, d, width, height, labelSizes: [...new Set(labels.map(label => getComputedStyle(label).fontSize))],
      plotWidth: plot.getBBox().width };
  })).toEqual({ a: 1, d: 1, width: 413, height, labelSizes: ['11px'], plotWidth });
}

// The entry view: no name covers another name or any point.
async function expectEntryLabelsClear(chart) {
  await chart.evaluate(() => document.fonts.ready.then(() => undefined));
  const findings = await chart.evaluate(svg => {
    const touch = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    const names = [...svg.querySelectorAll('.model-name')];
    // A name's ink: its box without the line's spare leading.
    const box = node => { const { x, y, width, height } = node.getBBox(); return { x, y: y + 1.5, width, height: height - 3 }; };
    const points = [...svg.querySelectorAll('circle')].map(node => node.getBBox());
    // How far a box is from the centre of a point.
    const away = (b, p) => Math.hypot(Math.max(b.x - p.x - p.width / 2, 0, p.x + p.width / 2 - b.x - b.width),
      Math.max(b.y - p.y - p.height / 2, 0, p.y + p.height / 2 - b.y - b.height));
    const owned = names.flatMap(name => {
      const own = name.parentElement.querySelector('circle').getBBox(), mine = away(name.getBBox(), own);
      const nearer = points.filter(point => Math.hypot(point.x - own.x, point.y - own.y) > 1 && away(name.getBBox(), point) <= mine);
      return [...name.textContent.includes('…') ? [`${name.textContent} is cut`] : [],
        ...nearer.length ? [`${name.textContent} stands at another point`] : []];
    });
    return owned.concat(names.flatMap((name, i) => [
      ...names.slice(i + 1).filter(other => touch(box(name), box(other))).map(other => `${name.textContent} over ${other.textContent}`),
      ...points.filter(point => touch(box(name), point)).map(point => `${name.textContent} over the point at ${point.x},${point.y}`),
    ]));
  });
  expect(findings).toEqual([]);
}

// #2098: the flat page rests on the comparison of models. Turning the knob unfolds the lit model, and holding it then
// shows the current level: the reading these tests measure. The return lets go and folds the view again.
async function holdCurrentLevel(page, ...turns) {
  const dial = page.locator('[data-role=te-dial]');
  await expect(dial).toBeEnabled();
  await dial.focus();
  for (const turn of turns.length ? turns : ['ArrowRight']) await dial.press(turn);
  await page.keyboard.down('Space');
  return async () => {
    await page.keyboard.up('Space');
    await dial.press('Enter');
  };
}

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
  // On entry no model has a line; the knob unfolds the lit one.
  await expect(chart.locator('g.focus')).toHaveCount(0);
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const messageCount = await page.evaluate(() => window.sent.length);
  await dial.press('ArrowRight');
  await expect(chart.locator('circle.current')).toHaveCount(1);
  await expect(chart.locator('[data-role=te-recommended-point]')).toHaveText('★MAX');
  const values = page.locator('[data-role=comparison-value]');
  await expect(values).toHaveText(['+3%', '×2.0', '×0.5']);
  const abilityBar = values.first().locator('..').locator('.te-bar i');
  expect(await abilityBar.evaluateAll(segments => segments.findLastIndex(segment => segment.classList.contains('lit'))))
    .toBeGreaterThanOrEqual(await abilityBar.evaluateAll(segments => segments.findIndex(segment => segment.classList.contains('needle'))));
  target.abilityBaseline = target.abilityTarget = target.abilityDelta = target.abilityRelative = target.abilityPercent = null;
  expect(await receive('display', { data })).toBe(true);
  await expect(values).toHaveText(['—', '×2.0', '×0.5']);
  await dial.press('ArrowLeft');
  await dial.press('ArrowRight');
  await dial.press('Enter');
  expect(await page.evaluate(from => window.sent.slice(from).filter(message => message.type === 'action'), messageCount)).toEqual([]);

  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(dial).toBeDisabled();
  await expect(chart.locator('circle.current')).toHaveCount(0);
  // With nothing to turn to, the page rests on the comparison of models.
  await expect(page.locator('[data-role=te-verdict]')).toBeVisible();
  await expect(values).toHaveCount(0);
  await expect(page.locator('.te-dial-lamp.observed')).toHaveCount(0);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByRole('button', { name: 'Today', exact: true }).click();
  await dial.press('ArrowLeft');
  await expect(values).toHaveText(['−3%', '×0.5', '×2.0']);
  const maxCaption = page.locator('.te-comparison small').nth(1);
  await expect(maxCaption).toHaveText('vs MAX · API $/task');
  expect(await maxCaption.evaluate(line => line.getBoundingClientRect().width)).toBeLessThanOrEqual(131);

  expect(await receive('shell', { ...shell, range: '30d' })).toBe(true);
  const release = await holdCurrentLevel(page);
  await expect(page.locator('.te-lower h2')).toContainText('Now XH Luna 6');
  await expect(values).toHaveText(['—', '—', '—']);
  await release();
  const comparisons = data.details.effortComparisons;
  delete data.details.effortComparisons;
  data.details.recentSessions[1].totalTokens = 1000;
  expect(await receive('display', { data })).toBe(true);
  await expect(dial).toBeDisabled();
  await expect(values).toHaveCount(0);
  await expect(chart.locator('circle.current')).toHaveCount(0);

  data.details.effortComparisons = comparisons;
  expect(await receive('display', { data })).toBe(true);
  await expect(dial).toBeEnabled();
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  expect(await receive('tick', { nowUnixMs: String(+midnight), reason: 'deadline' })).toBe(true);
  await expect(dial).toBeDisabled();
  await expect(values).toHaveCount(0);
  await expect(page.locator('.te-dial-lamp.observed')).toHaveCount(0);

  // AUD-02: the ranking and the current effort belong to the day the engine counted, not to the reply's arrival.
  await page.clock.setFixedTime(midnight);
  for (const calculatedOn of [data.calculatedOn, undefined]) {
    expect(await receive('display', { data: { ...data, calculatedOn } })).toBe(true);
    await expect(dial).toBeDisabled();
    await expect(page.locator('.te-dial-lamp.observed')).toHaveCount(0);
  }
  data.calculatedOn = '2026-11-05';
  expect(await receive('display', { data })).toBe(true);
  await expect(dial).toBeEnabled();
});

test('D791: with no known current effort the knob turns from the recommended one, and nothing is marked current', async ({ page }) => {
  test.setTimeout(60000);
  const { data, models, session } = ownerModels();
  const live = { model: models[2].id, tokens: 0, current: null };
  const liveData = structuredClone(data);
  liveData.details.recentSessions = [session(live.model, 2, '2026-11-04T12:29:00Z', 'medium', 0)];
  const { fallbackLadders } = withoutCurrentEfforts(liveData).details.effortComparisons;
  withoutCurrentEfforts(data);
  const comparisons = data.details.effortComparisons;
  comparisons.fallbackLadders.push(...fallbackLadders);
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
  await expect(keys.first().locator('b')).toHaveText('★M');
  const { name } = models.find(model => model.id === comparisons.recent30d[0].models[0].model);
  const shortName = ({ 'GPT-6 Luna': 'Luna 6', 'GPT-6.2 Sol': 'Sol 6.2' })[name];

  await expect(dial).toBeEnabled();
  expect(await pointer()).toBe(1);
  await expect(page.locator('[data-role=te-verdict]')).toBeVisible();
  await expect(values).toHaveCount(0);
  await expect(display).toHaveAttribute('aria-label', name + ' Recommended M');
  expect(await display.locator('text.name').first().evaluate(caption => caption.getBBox().x + caption.getBBox().width)).toBeLessThanOrEqual(64);
  await unmarked();
  const release = await holdCurrentLevel(page);
  await expect(heading).toContainText('★M ' + shortName);
  await expect(values).toHaveText(['±0%', '×1.0', '×1.0']);
  await expect(page.locator('[data-role=comparison-now]')).toHaveText(Array(3).fill('Recommended ★M'));
  await unmarked();
  await release();
  await expect(page.locator('[data-role=te-verdict]')).toBeVisible();

  const from = await page.evaluate(() => window.sent.length);
  await dial.press('ArrowRight');
  expect(await pointer()).toBe(2);
  await expect(heading).toContainText('Preview H ' + shortName);
  await expect(values).toHaveText(['+17%', '×1.8', '×0.8']);
  await expect(page.locator('[data-role=comparison-now]')).toHaveText(Array(3).fill('Recommended ★M'));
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
  await expect(heading).toContainText('★M ' + shortName);
  await page.mouse.up();
  await expect(heading).toContainText('Preview H ' + shortName);
  await dial.press('Enter');
  await expect(page.locator('[data-role=te-verdict]')).toBeVisible();
  await previewLamps([], []);
  // A drag, a detent and a 3D request without plottable current tiers.
  await page.mouse.down();
  await page.mouse.move(centre[0], centre[1] - 78, { steps: 6 });
  await page.mouse.up();
  await expect(heading).toContainText('Preview MAX ' + shortName);
  await previewLamps(['MAX'], []);
  await detentKeys.nth(0).click();
  await expect(heading).toContainText('Preview L ' + shortName);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  // #3292: 3D opens all the same. With no current level there is no pole or rocket, and every line is still named.
  await expect(map).toHaveAttribute('data-view', 'wireframe');
  await expect(map.locator('.te-pole')).toHaveCount(0);
  await expect(map.locator('g.focus > .model-name')).toHaveAttribute('aria-label', 'GPT-6 Luna');
  await unmarked();
  expect(await page.evaluate(at => window.sent.slice(at).filter(message => message.type === 'action'), from)).toEqual([]);

  // The live-only model turns too.
  await keys.nth(2).click();
  await expect(keys.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(dial).toBeEnabled();
  await dial.press('ArrowRight');
  await expect(heading).toContainText('Preview H Astra 6.2');
  // An incomplete delivery omits this model’s comparison ladder.
  comparisons.fallbackLadders = comparisons.fallbackLadders.filter(ladder => ladder.model !== models[2].id);
  expect(await receive('display', { data })).toBe(true);
  await expect(dial).toBeDisabled();
  await keys.first().click();
  await expect(dial).toBeEnabled();

  // A request with an effort arrives: the same knob now has a current effort and says so.
  const known = ownerModels().data;
  expect(await receive('display', { data: withEffortComparisons(known) })).toBe(true);
  await expect(page.locator('[data-role=te-detent].observed')).toHaveText('H');
  await holdCurrentLevel(page);
  await expect(heading).toContainText(/^Now H /);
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
  await expect(page.locator('.te-lower h2')).toContainText('Preview H Luna 6');
  await expect(page.locator('[data-role=comparison-now]')).toHaveText(Array(3).fill('Recommended ★M'));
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
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await expect(page.locator('[data-role=te-model-key]').first().locator('b')).toHaveText('');
  await expect(page.locator('[data-role=te-dot]')).toHaveAttribute('aria-label', models[0].name);
  await expect(page.locator('[data-role=te-dot] circle.on, [data-role=te-dot] circle.star')).toHaveCount(0);
  const release = await holdCurrentLevel(page, 'ArrowLeft');
  await expect(page.locator('.te-effort-map .focus circle.unused')).toHaveCount(1);
  await expect(page.locator('.te-effort-map .focus .model-name')).toContainText('H');
  await expect(page.locator('.te-effort-map .focus')).not.toContainText('★');
  const comparison = page.locator('.te-compare-head');
  await expect(comparison.locator('.te-badge')).toHaveText('H');
  await expect(comparison.locator('.te-compare-name')).toHaveAttribute('aria-label', models[0].name);
  await release();
  for (const scope of ['All', 'subscription']) {
    if (scope === 'subscription') await page.locator('[data-role=te-subscription]').first().click();
    await expect(dial).toBeEnabled();
    await expect(keys.nth(1)).toBeDisabled();
    await keys.nth(2).click();
    await expect(page.locator('.te-lower h2')).toContainText('Preview H Luna 6');
    await expect(page.locator('[data-role=comparison-value]')).toHaveText(['—', '—', '—']);
    await expect(page.locator('.te-dial-lamp.observed')).toHaveCount(0);
    await expect(page.locator('.te-dial-lamp.preview')).toHaveAttribute('data-level', 'H');
  }
  await page.locator('[data-role=te-model-key]').last().click();
  await page.getByRole('button', { name: models[3].name, exact: true }).click();
  await expect(dial).toBeEnabled();
  await dial.press('ArrowLeft');
  await expect(page.locator('.te-lower h2')).toContainText('Preview L Sol 6.1');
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
  await expect(page.locator('[data-role=te-verdict]')).toBeVisible();
  // All four used models appear at their reference tier, the lit one larger, and no model has a line.
  await expect(map.locator('g.lit .model-name')).toHaveText('Alpha');
  await expect(map.locator('[data-role=te-model-point] circle.used-model')).toHaveCount(3);
  await expect(map.locator('g.focus, g.secondary > polyline:not(.te-label-leader)')).toHaveCount(0);
  await expect(page.locator('[data-role=te-model-key]').first()).toContainText('Alpha');
  await key.click({ force: true });
  await expect(map).toHaveAttribute('data-view', 'wireframe');

  const messageCount = await page.evaluate(() => window.sent.length);
  await page.getByRole('button', { name: 'Effort preview' }).press('ArrowLeft');
  await expect(map.locator('[data-role=te-preview-point]')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Preview L Alpha' })).toBeVisible();
  // D26 compare19: each column carries its caption ("每任务 API 价" / "API $/task"); there is no sentence under the columns.
  await expect(page.locator('.te-comparison small').nth(1)).toContainText('API $/task');
  await expect(page.locator('.te-comparison small').nth(1)).toHaveCSS('white-space', 'nowrap');
  await expect(page.locator('[data-role=comparison-value]')).toHaveText(['−25%', '×0.5', '×2.0']);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Now ★M Alpha' })).toBeVisible();
  const more = page.getByRole('button', { name: 'More +1' });
  await expect(more).toBeEnabled();
  await expect(more.locator('.te-model-window')).toHaveCSS('background-color', 'rgb(10, 10, 11)');
  await more.click({ force: true });
  await expect(page.getByRole('button', { name: 'Delta', exact: true })).toBeVisible();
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
  // One subscription with one model: its entry view is that model's levels.
  await expect(page.locator('[data-role=te-verdict]')).toBeVisible({ timeout: 2000 });
  const before = await page.evaluate(() => window.sent.length);
  await page.getByRole('button', { name: 'Effort preview' }).press('ArrowLeft');
  await expect(comparison).toContainText(['−25%', '×0.5', '×2.0']);
  await page.keyboard.down('Space');
  await expect(page.getByRole('heading', { name: 'Now ★M Alpha' })).toBeVisible();
  await expect(comparison).toContainText(['±0%', '×1.0', '×1.0']);
  await page.keyboard.up('Space');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-role=te-verdict]')).toBeVisible();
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
  let release = await holdCurrentLevel(page);
  await expect(map.locator('[data-role=te-tier-label]')).toHaveText(['L', 'M', '★H', 'XH', 'MAX'], { timeout: 2000 });
  await expect(map.locator('g.focus > .model-name')).toHaveText('Alpha');
  await expect(map.locator('[data-role=te-model-point] circle.used-model')).toHaveCount(1);
  await expect(map.locator('[data-role=te-selected-used-point]')).toHaveCount(1);
  await expect(map.locator('circle.current')).toHaveCount(1);
  await expect(map.locator('[data-role=te-recommended-point]')).toHaveCount(1);
  const starColour = await map.locator('[data-role=te-recommended-point] .star').evaluate(el => getComputedStyle(el).fill);
  await expect(map.locator('circle.current')).toHaveCSS('stroke', starColour);
  await expectChartScale(map, 192);
  await expect(map.locator('[data-role=te-cost-tick]')).toHaveText(['×0.5', '×1', '×2', '×4', '×8']);
  await expect(map.locator('[data-role=te-ability-tick]')).toContainText(['50', '60', '70']);
  await expect(map.locator('[data-role=te-frontier]')).toHaveCount(1);
  await expect(page.locator('.te-comparison').locator('..').getByRole('heading')).toContainText('Now M');
  await expect(page.locator('[data-role=comparison-value]').first()).toHaveCSS('font-size', '19px');
  await release();
  await key.click({ force: true });
  await expect(map).toHaveAttribute('data-view', 'wireframe');
  await expectChartScale(map, 192);
  // D26 map3d19: one pole per model at its current tier; there are no drop lines from every tier point.
  await expect(map.locator('[data-role=te-tier-drop]')).toHaveCount(0);
  expect(await map.locator('polyline.te-pole').count()).toBeGreaterThan(0);
  await expect(map.locator('[data-role=te-axis-label]')).toHaveText(['Ability ↑', 'Cost →', 'Speed ↗']);
  await expect(page.locator('.te-screen > .te-top > .te-screen-title')).toContainText('Models · 3D');
  await expect(page.locator('.te-screen > .te-top > .te-screen-title b')).toHaveCSS('white-space', 'nowrap');

  alpha.efforts.find(tier => tier.effort === 'high').time = null;
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await expect(map).toHaveAttribute('data-view', 'wireframe');
  await expect(map.locator('circle.no-speed')).toHaveCount(1);
  await expect(page.locator('.te-map-header small:first-child')).toHaveText('Floor: cost × speed · height: ability');
  await expect(page.locator('[data-role=te-entry-note]')).toHaveText('○ no speed');

  for (const model of [alpha, bravo]) for (const effort of model.efforts) effort.time = null;
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await expect(map).toHaveAttribute('data-view', 'wireframe');
  await expect(map.locator('circle.no-speed')).toHaveCount(alpha.efforts.length + bravo.efforts.length);
  await expect(page.locator('[data-role=te-entry-note]')).toHaveText('○ no speed');
  await expect(page.locator('[data-role=te-model-count]')).toHaveCount(0);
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
  const header = page.locator('.te-screen > .te-top > .te-screen-title');
  for (const [view, legend] of [['ladder', 'Ability × relative cost'], ['wireframe', /[Cc]ost × speed/]]) {
    await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', view);
    await expect(header.locator('.te-map-header small').first()).toContainText(legend);
    await expect(header.locator('.te-map-header small').first()).toHaveCSS('font-size', '11px');
    expect(await header.evaluate(node => {
      // The hint moved to the compare row (D26 compare19); the header carries the title and the legend only.
      const [title, legend] = [...node.querySelectorAll('b, .te-map-header small')].map(el => el.getBoundingClientRect());
      return Math.abs(title.y - legend.y) <= 1 && title.right <= legend.left && legend.right <= node.getBoundingClientRect().right;
    })).toBe(true);
    // The entry view's own hint on the flat chart; the knob's in 3D.
    await expect(page.locator('.te-compare-head small')).toContainText(view === 'ladder' ? /^turn = its levels/ : /Turn to compare/);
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
      // In 3D a model names itself beside the top of its pole (D26 map3d19), also the selected one, which draws tier points as well.
      const pole = !tier ? series?.querySelector('polyline.te-pole') : null;
      // Ruling 1216 A4: the selected model's name tries the line's tail first and then its other points from the back, so it stands beside the nearest of them.
      const owners = tier ? [label.closest('g:has(> circle)')?.querySelector(':scope > circle')] :
        pole ? [] : Array.from(series.querySelectorAll(':scope > g > circle'));
      if (!owners.filter(Boolean).length && !pole) { findings.push(label.textContent + ' has no point'); continue; }
      const spots = owners.filter(Boolean).length ? owners.filter(Boolean).map(owner => [owner.cx.baseVal.value, owner.cy.baseVal.value]) :
        [pole.getAttribute('points').split(' ').pop().split(',').map(Number)];
      const box = label.getBBox();
      const distance = Math.min(...spots.map(([x, y]) => Math.hypot(Math.max(box.x - x, x - box.x - box.width, 0),
        Math.max(box.y - y, y - box.y - box.height, 0))));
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
  await expect(page.getByRole('button').and(page.getByTitle(models[1].name, { exact: true }))).toBeVisible();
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
  await expect(page.getByRole('button', { name: 'Unscored Nova · Unlisted', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Unlisted Foreign/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: models[2].name, exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await unscored.click();
  await expect(page.locator('.te-lower h2')).toHaveText('Unscored Aurora');
  await expect(page.locator('.te-lower .te-unlisted')).toHaveText('Unlisted');
  await expect(page.getByText('No score yet; usage still counts', { exact: true })).toBeVisible();
  await expect(page.locator('.te-lower [data-role=comparison-value]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Effort preview' })).toBeDisabled();
  await expect(page.locator('.te-map-header')).not.toContainText('Turn to compare');
  await expect(map.locator('title').filter({ hasText: 'Unscored Aurora' })).toHaveCount(0);
  await captureOwnerModels(page, receive, testInfo, 'unscored');

  await page.locator('[data-role=te-subscription]').first().click();
  await expect(unscored).toHaveCount(0);
  await expect(page.getByTitle(models[1].name, { exact: true })).toHaveCount(0);
  await page.getByTitle('Unscored Nova', { exact: true }).click();
  await expect(page.locator('.te-lower h2')).toHaveText('Unscored Nova');
  await expect(page.locator('.te-lower .te-unlisted')).toHaveText('Unlisted');
  await expect(page.locator('.te-lower [data-role=comparison-value]')).toHaveCount(0);
  // A listed model awaiting a score explains the missing figures. Its usage still counts.
  const listed = { ...models[0], id: 'listed-unscored', name: 'Listed Nova', efforts: [], recommended: '' };
  data.details.publication.models.push(listed);
  data.history.usage.recent30d.subscriptionProjects[0].models[1].model = listed.id;
  expect(await receive('display', { data })).toBe(true);
  await page.getByTitle(listed.name, { exact: true }).click();
  await expect(page.locator('.te-lower h2 .te-compare-name')).toHaveText(listed.name);
  await expect(page.locator('.te-lower [data-role=te-no-score]')).toHaveText('No score yet; usage still counts');
  await expect(page.locator('.te-lower [data-role=comparison-value]')).toHaveCount(0);
  await expect(page.locator('[data-role=te-dial]')).toBeDisabled();
  await expect(page.locator('[data-role=te-dot] .star')).toHaveCount(0);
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
  const zuluKey = zulu.and(page.locator('[data-role=te-model-key]'));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await page.locator('[data-role=te-subscription]').first().click();
  await expect(zuluKey).toBeVisible();
  for (const calculatedOn of ['2026-11-05', '2026-11-03', undefined]) {
    expect(await receive('display', { data: { ...data, calculatedOn } })).toBe(true);
    await expect(zulu).toHaveCount(0);
  }
  expect(await receive('display', { data })).toBe(true);
  await expect(zuluKey).toBeVisible();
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

test('the dot caption repaints when a snapshot peer enters or leaves the model keys', async ({ page }) => {
  const { data, models } = ownerModels();
  models[0].name = 'Qwen 3 (0902)';
  models[1].name = 'Qwen 3 (1017)';
  const peer = data.details.recentSessions.pop();
  const receive = await openOwnerModels(page, withEffortComparisons(data));
  const dot = page.locator('[data-role=te-dot]');
  const caption = dot.locator('text.name').first();
  const label = 'Qwen 3 (0902) H';
  await expect(caption).toHaveText('Qwen 3');
  await expect(dot).toHaveAttribute('aria-label', label);

  data.details.recentSessions.push(peer);
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await expect(caption).toHaveText('Qwen 3 (0902)');
  await expect(dot).toHaveAttribute('aria-label', label);

  data.details.recentSessions.pop();
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await expect(caption).toHaveText('Qwen 3');
  await expect(dot).toHaveAttribute('aria-label', label);
});

for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  for (const locale of ['en', 'zh-CN']) {
    test(`TE display visual evidence: ${finish} ${locale}`, async ({ page }) => {
      const out = process.env.COCKPIT_TE_VISUAL_OUT;
      test.skip(!out, 'Run in the visual job to collect TE captures.');
      const { data, models, session } = ownerModels();
      mutators.rich(data);
      const [astra, sol] = models;
      Object.assign(astra, { id: 'model-a', name: 'GPT-6.3 Astra' });
      Object.assign(sol, { id: 'model-b', name: 'GPT-6.2 Sol' });
      data.details.publishedModels = [astra, sol];
      const today = data.history.usage.today;
      const [first, unlisted, unknown, last] = today.sessions;
      const longName = 'Aurora Frontier Research Preview Extended 2026';
      Object.assign(unlisted, { model: null, modelDisplay: longName, effort: null });
      Object.assign(unknown, { model: null, effort: null });
      last.model = sol.id;
      withTodayModels(data.history.cost, first.source, data.calculatedOn);
      data.details.recentSessions = [astra, sol].map((model, index) => ({
        ...session(model.id, index, '2026-11-04T12:20:00Z', 'high', 40_000 - index * 10_000),
        subscriptionRef: first.subscriptionRef,
      }));
      withEffortComparisons(data);
      data.details.effortComparisons.today[0].models.push({ model: 'unknown', modelDisplay: longName, tokens: 6_000, current: null });
      const receive = await openOwnerModels(page, data, theme, 'today');
      expect(await receive('appearance', { ...appearance, theme, locale, reduceMotion: true })).toBe(true);
      const deck = page.locator('[data-role=te-deck]');
      await expect(deck).toHaveAttribute('data-finish', finish);
      expect(await page.evaluate(() => devicePixelRatio)).toBe(1);
      await mkdir(out, { recursive: true });
      const capture = async view => {
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        await expect(page.locator('[data-role=te-screen]')).toHaveCSS('opacity', '1');
        await page.screenshot({ path: join(out, `${finish}-${locale}-${view}.png`), scale: 'css', animations: 'disabled' });
      };
      const marker = locale === 'en' ? 'Unlisted' : '未收录';
      await page.locator('[data-act=page3]').click();
      const keys = page.locator('[data-role=te-model-key]');
      await expect(keys.first()).toContainText('Astra 6.3');
      await expect(keys.nth(1)).toContainText('Sol 6.2');
      await expect(keys.nth(2).locator('.te-model-bottom b')).toContainText(marker);
      await expect(page.locator('[data-role=te-dot] text.name').first()).toHaveText('Astra 6.3');
      const chartNames = page.locator('[data-role=te-effort-map] .model-name');
      await expect(chartNames.filter({ hasText: 'Astra 6.3' })).toBeVisible();
      await expect(chartNames.filter({ hasText: 'Sol 6.2' })).toBeVisible();
      await capture('models');
      await page.locator('[data-role=te-dial]').press('ArrowRight');
      await expect(page.locator('.te-compare-name')).toHaveText('Astra 6.3');
      await expect(page.locator('[data-role=comparison-value]').first()).toHaveText('+10%');
      await capture('comparison');

      await page.locator('[data-act=page2]').click();
      const name = page.locator('.te-where-model .te-name').filter({ hasText: longName });
      const row = name.locator('..');
      await expect(row).toContainText(marker);
      await expect(page.locator('[data-role=te-where-sessions]')).toContainText(locale === 'en' ? 'Unknown model' : '未知模型');
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      expect(await name.evaluate(node => {
        const marker = node.nextElementSibling;
        return getComputedStyle(node).textOverflow === 'ellipsis' && node.scrollWidth > node.clientWidth &&
          marker.getBoundingClientRect().right <= node.parentElement.getBoundingClientRect().right;
      })).toBe(true);
      await capture('where');

      await page.locator('[data-role=te-subscription]').first().click();
      await page.locator('[data-act=page1]').click();
      await expect(page.locator('.te-usage-name').filter({ hasText: 'Astra 6.3' })).toBeVisible();
      await expect(page.locator('.te-usage-name').filter({ hasText: 'Sol 6.2' })).toBeVisible();
      // #4694: the rows add up to the total over the chart.
      await expect(page.locator('.te-usage-row [data-role=reading-number]')).toHaveText(['2M', '1M']);
      await expect(page.locator('[data-role=te-usage-chart] h2')).toContainText('3M');
      await capture('usage');

      data.history.usage.today = { ...today, sessions: [], sessionCount: 0, projects: [], projectCount: 0 };
      expect(await receive('display', { data })).toBe(true);
      await page.locator('[data-act=page2]').click();
      await expect(page.locator('.te-where-empty')).toHaveText(locale === 'en' ? 'No session details recorded' : '没有会话明细');
      await capture('where-unlinked');

      // #2044: more rows than the four in view, then the longest notice over three linked and three unassigned rows.
      await page.getByRole('button', { name: locale === 'en' ? 'All' : '全部', exact: true }).click();
      const listed = count => Array.from({ length: count }, (_, index) => ({ ...first, title: `Session ${index + 1}`,
        sessionRef: `00000000000000d${index}` }));
      const show = async (sessions, bindings) => {
        data.history.usage.today = { ...listedRange(today, sessions), ...(bindings && { bindings }) };
        expect(await receive('display', { data })).toBe(true);
        await expect(page.locator('.te-where-session')).toHaveCount(sessions.length);
      };
      await show(listed(8));
      await expect(page.locator('[data-role=te-where-position]')).toHaveText('1–4 / 8');
      // #4694: the project line counts all eight sessions of 8K.
      await expect(page.locator('[data-role=te-where-projects]')).toContainText('64K');
      await capture('where-overflow');
      const reasons = ['signed_out_at_read', 'two_accounts', 'imported_without_session'];
      const mixed = listed(6).map((entry, index) => index < 3 ? entry : { ...entry, subscriptionRef: null });
      await show(mixed, listedBindings(mixed, reasons));
      await expect(page.locator('[data-role=te-where-account]')).toBeVisible();
      await expect(page.locator('[data-role=te-where-projects]')).toContainText('48K');
      await capture('where-overflow-notice');
    });
  }
}

test('TE display visual evidence: provider contract model names', async ({ page }) => {
  const out = process.env.COCKPIT_TE_VISUAL_OUT;
  test.skip(!out, 'Run in the visual job to collect TE captures.');
  await mkdir(out, { recursive: true });
  test.setTimeout(60_000);
  const { data, models, session } = ownerModels();
  const shown = models.slice(0, 3);
  shown[0].name = 'GPT-6 Luna 1104';
  shown[2].name = 'Experimental Deep Reasoning Model Extended Preview 6.2';
  const expected = ['Luna 6', 'Sol 6.2', shown[2].name];
  const { history } = mutators.rich(scenes.default().data);
  const { today } = history.usage;
  const ref = data.subscriptions[0].subscriptionRef;
  data.details.recentSessions = shown.map((model, index) =>
    session(model.id, index, '2026-11-04T12:20:00Z', 'high', (3 - index) * 1000));
  const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
  const sessions = data.details.recentSessions.map(({ totalTokens, ...entry }, index) => ({ ...today.sessions[0], ...entry,
    projectRef: null, projectKind: 'none', projectState: 'none', title: `Session ${index + 1}`,
    tokens: tokens(totalTokens), share: totalTokens / 6000 }));
  data.history = { ...history, sources: ['codex'], subscriptions: [{ ...history.subscriptions[0], subscriptionRef: ref }],
    cost: { ...history.cost, models: { ...history.cost.models, today: sessions.map(entry => ({
      source: 'codex', model: entry.model, pricedTokens: 0, unpricedTokens: entry.tokens.total, estimatedUsd: 0,
    })) } },
    usage: { ...history.usage, today: { ...today, sessions, sessionCount: sessions.length,
      projects: [], projectCount: 0, tokens: tokens(6000) } },
  };
  const receive = await openOwnerModels(page, withEffortComparisons(data), 'day', 'today');
  await page.getByRole('button', { name: '1 · Codex' }).click();
  const deck = page.locator('[data-role=te-deck]');
  const pageKeys = deck.locator('[data-role=te-page-key]');
  expect(await page.evaluate(() => devicePixelRatio)).toBe(1);
  for (const [locale, labels] of [['en', ['Usage', 'Where', 'Models']], ['zh-CN', ['用量', '去向', '模型']]]) {
    for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
      expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
      await expect(deck).toHaveAttribute('data-finish', finish);
      for (const [index, surface, selector] of [
        [1, 'usage', '[data-role=te-usage-rows]'],
        [2, 'where', '[data-role=te-where-sessions]'],
        [3, 'model-keys', '[data-role=te-model-key]'],
      ]) {
        const pageKey = pageKeys.nth(index);
        await expect(pageKey).toHaveAccessibleName(labels[index - 1]);
        await pageKey.click();
        const area = deck.locator(selector);
        for (const [modelIndex, model] of shown.entries()) {
          const named = index === 3 ? area.and(page.getByTitle(model.name, { exact: true })).locator('.te-model-window > span:first-child') :
            area.getByTitle(model.name, { exact: true });
          await expect(named).toBeVisible();
          // A name too wide for its key moves the version to the second line, beside the effort.
          const wrapped = index === 3 && modelIndex === 2;
          await expect(named).toHaveText(wrapped ? model.name.replace(/ 6\.2$/, '') : expected[modelIndex]);
          if (wrapped) await expect(area.and(page.getByTitle(model.name, { exact: true })).locator('.te-model-bottom > span')).toHaveText('6.2');
        }
        await page.mouse.move(0, 0);
        await page.evaluate(() => document.fonts.ready);
        await expect(deck.locator('[data-role=te-screen]')).toHaveCSS('opacity', '1');
        await deck.screenshot({ path: join(out, `contract-${surface}-${finish}-${locale}-1x.png`), scale: 'css', animations: 'disabled' });
      }
    }
  }
});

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
  await expect(dial).toHaveCSS('outline-width', '1px');
  await expect(dial).toHaveCSS('outline-color', 'rgb(65, 66, 68)');
  await page.keyboard.press('Tab');
  await expect(low).toBeFocused();
  await expect(low).toHaveCSS('outline-width', '1px');
  await expect(low).toHaveCSS('outline-color', 'rgb(65, 66, 68)');
  await dial.click();
  await dial.focus();
  await expect(dial).toHaveCSS('outline-width', '0px');
});

test('Deck focus ring contrasts with the silver range plate and the black page-key plate', async ({ page }) => {
  const { data } = ownerModels();
  const receive = await openOwnerModels(page, withEffortComparisons(data));
  const luminance = rgb => rgb.reduce((sum, channel, i) => {
    const v = channel / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  }, 0);
  for (const [theme, selector, ink] of [
    ['day', '[data-act=today]', [65, 66, 68]],
    ['night', '[data-act=page0]', [255, 241, 222]],
  ]) {
    expect(await receive('appearance', { ...appearance, theme, reduceMotion: true })).toBe(true);
    const key = page.locator(selector);
    await page.keyboard.press('Tab');
    await key.focus();
    await expect(key).toHaveCSS('outline-color', `rgb(${ink.join(', ')})`);
    const { x, y, width } = await key.boundingBox();
    const image = decodePng(await page.screenshot({ scale: 'css' }));
    const rgb = (px, py) => [...image.data.subarray((py * image.width + px) * image.channels,
      (py * image.width + px) * image.channels + 3)];
    const middle = Math.floor(x + width / 2);
    const top = Math.floor(y) - 2;
    const ring = rgb(middle, top);
    const plate = rgb(middle, top - 1);
    const [dark, light] = [luminance(ring), luminance(plate)].sort((a, b) => a - b);
    expect((light + 0.05) / (dark + 0.05)).toBeGreaterThanOrEqual(3);
  }
});

test('a disabled effort key replaces the comparison hint through its timed fade', async ({ page }) => {
  const receive = await openOwnerModels(page, withoutCurrentEfforts(scenes.models().data));
  expect(await receive('appearance', { ...appearance, theme: 'day', reduceMotion: false })).toBe(true);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const note = page.locator('.te-compare-head small');
  const resting = await note.textContent();
  const key = page.getByRole('button', { name: 'MAX', exact: true });
  await expect(key).toBeDisabled();
  const { x, y, width, height } = await key.boundingBox();
  await page.mouse.click(x + width / 2, y + height / 2);
  await expect(note).toHaveText('This model has no such tier');
  const samples = await note.evaluate(element => {
    const animation = element.getAnimations()[0];
    animation.pause();
    return [0, 90, 3000, 3090].map(time => {
      animation.currentTime = time;
      return Math.round(Number(getComputedStyle(element).opacity));
    });
  });
  expect(samples).toEqual([0, 1, 1, 0]);
  await expect(note).toHaveText(resting);
});

test('b14-owner-17 / D771 and D772: D24 dial hit zones, wheel and effort detent actions', async ({ page }, testInfo) => {
  const { data } = ownerModels();
  const receive = await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const comparison = page.locator('.te-lower h2');
  const folded = () => expect(comparison.locator('[data-role=te-verdict]')).toBeVisible();
  await folded();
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
  await page.getByRole('button', { name: 'XH', exact: true }).click();
  await expect(comparison).toContainText('Preview XH Luna 6', { timeout: 1500 });
  await dial.click({ position: { x: 36, y: 58 } });
  await folded();
  await page.getByRole('button', { name: 'MAX', exact: true }).hover();
  await page.mouse.down();
  await folded();
  await page.mouse.up();
  await expect(comparison).toContainText('Preview MAX Luna 6');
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
  await expect(comparison).toContainText('Preview M Luna 6');
  await dial.click();
  await folded();
  await page.getByRole('button', { name: 'L', exact: true }).click();
  await page.getByRole('button', { name: 'H', exact: true }).click();
  await folded();

  await dial.hover();
  await page.mouse.wheel(0, -1);
  await page.mouse.wheel(0, -20);
  await folded();
  // The tiny delta and half-threshold movement never advance a detent.
  await page.mouse.wheel(0, -40);
  await expect(comparison).toContainText('Preview XH Luna 6');
  await page.mouse.wheel(0, -30);
  await expect(comparison).toContainText('Preview XH Luna 6');
  await dial.press('Enter');
  await folded();

  const { x, y, width, height } = await dial.boundingBox();
  const center = [x + width / 2, y + height / 2];
  await page.mouse.move(...center);
  await page.mouse.down();
  await page.mouse.move(center[0], center[1] - 26);
  await page.mouse.up();
  await expect(comparison).toContainText('Preview XH Luna 6');
  await page.mouse.move(...center);
  await page.mouse.down();
  await expect(comparison).toContainText('Now H Luna 6');
  await page.mouse.up();
  await expect(comparison).toContainText('Preview XH Luna 6');
  await page.keyboard.press('Escape');
  await folded();
});

test('PA-03: rim direction, centre diagonal and Escape stay with the knob gesture', async ({ page }) => {
  const { data } = ownerModels();
  const receive = await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).press('Enter');
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const pointer = page.locator('.te-dial-index');
  const comparison = page.locator('.te-lower h2');
  const box = await dial.boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const moveTo = degrees => {
    const angle = degrees * Math.PI / 180, radius = box.width * 21 / 72;
    return page.mouse.move(cx + radius * Math.sin(angle), cy - radius * Math.cos(angle));
  };
  const angle = () => pointer.evaluate(node => {
    const rotation = new DOMMatrix(getComputedStyle(node).transform);
    return Math.atan2(rotation.b, rotation.a) * 180 / Math.PI;
  });

  for (const grip of [90, -90]) {
    await dial.press('Enter');
    await moveTo(grip);
    await page.mouse.down();
    await moveTo(grip + 30);
    expect(Math.abs(await angle() - 30)).toBeLessThan(3);
    await expect(comparison.locator('[data-role=te-verdict]')).toBeVisible();
    await moveTo(grip + 60);
    await expect(comparison).toContainText('Preview XH');
    await moveTo(grip + 240); // A single chord passes right through the centre.
    expect(Math.abs(await angle() - 60)).toBeLessThan(3);
    await moveTo(grip + 200);
    expect(Math.abs(await angle() - 20)).toBeLessThan(3);
    await expect(comparison).toContainText('Now H');
    await page.mouse.up();
  }

  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 30, cy - 26);
  await expect(comparison).toContainText('Preview XH');
  await page.keyboard.press('Escape');
  await page.mouse.up();
  await expect(comparison.locator('[data-role=te-verdict]')).toBeVisible();

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  expect(await receive('appearance', { ...appearance, reduceMotion: false })).toBe(true);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 30, cy - 16);
  await expect(comparison).toContainText('Preview XH');
  expect(Math.abs(await angle() - 16 * 60 / 26)).toBeLessThan(3);
  // Observe the snap in the release event, before a loaded runner can spend its 116 ms.
  await dial.evaluate(node => {
    node.addEventListener('pointerup', () => {
      const needle = node.parentElement.querySelector('.te-dial-index');
      node.dataset.releaseDuration = String(needle.getAnimations().find(animation => animation.playState === 'running')
        ?.effect.getTiming().duration);
    }, { once: true });
  });
  await page.mouse.up();
  await page.keyboard.press('Escape');
  await expect(dial).toHaveAttribute('data-release-duration', '116');
  await expect(comparison.locator('[data-role=te-verdict]')).toBeVisible();
  await expect.poll(angle).toBeCloseTo(0, 0);
});

test('PA-04: knob keyboard endpoints and held comparison reject unrelated input', async ({ page }) => {
  const { data } = ownerModels();
  await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).press('Enter');
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const comparison = page.locator('.te-lower h2');
  await dial.focus();

  for (const [key, label] of [
    ['ArrowRight', 'Preview XH'], ['ArrowLeft', 'Stronger'],
    ['Home', 'Preview L'], ['End', 'Preview MAX'],
  ]) {
    await page.keyboard.press(key);
    await expect(comparison).toContainText(label);
  }
  await page.keyboard.down('Space');
  await expect(comparison).toContainText('Now H');
  await page.keyboard.down('Space');
  await expect(comparison).toContainText('Now H');
  await page.keyboard.up('Space');
  await expect(comparison).toContainText('Preview MAX');

  await dial.hover({ force: true });
  await page.mouse.wheel(-320, 0);
  await expect(comparison).toContainText('Preview MAX');
  await page.getByRole('button', { name: 'L', exact: true }).hover({ force: true });
  await page.mouse.down();
  await page.mouse.move(2, 2);
  await page.mouse.up();
  await expect(comparison).toContainText('Preview MAX');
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
    // Turned to XH first, so no preview ring is left on the recommended point or the line's end, both under measure.
    const release = view === 'ladder' ? await holdCurrentLevel(page, 'End', 'ArrowLeft') : undefined;
    await expectLocalChartLabels(chart);
    await expect(chart.locator('[data-role=te-recommended-point] [data-role=te-tier-label]')).toHaveText('★M');
    // The flat view rings the current tier and labels it; in 3D the current tier is the pole, named by the model's own label.
    if (view === 'ladder') await expect(chart.locator('g:has(> circle.current) [data-role=te-tier-label]')).toBeVisible();
    else await expect(chart.locator('g.focus > .model-name')).toBeVisible();
    // The flat view compares used reference-tier points; the 3D view retains the full ladders.
    if (view === 'ladder') {
      // Every used model has its point, the lit one drawn as the line: twelve in all.
      await expect(chart.locator('[data-role=te-model-point] circle.used-model')).toHaveCount(11);
      await expect(chart.locator('g.secondary > polyline:not(.te-label-leader)')).toHaveCount(0);
    }
    // Ruling 1216 A4: the selected model's name is always drawn; when no free place exists it takes the first one anyway (data-forced) and is exempt from the clearance checks.
    if (view === 'ladder') await expect(chart.locator('g.focus > .model-name')).toHaveCount(1);
    const labels = chart.locator('.model-name:not([data-forced]), [data-role=te-tier-label]');
    expect(await labels.evaluateAll(nodes => {
      const boxes = nodes.map(node => node.getBBox());
      return boxes.length >= 2 && boxes.every((a, i) => boxes.slice(i + 1).every(b =>
        a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y));
    }), view).toBe(true);
    expect(await chart.evaluate(svg => {
      const boxes = [...svg.querySelectorAll('.model-name:not([data-forced]), [data-role=te-tier-label]')].map(label => label.getBBox());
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
    if (release) {
      await release();
      await modelsKey.click();
    }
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
    ranked(sol.id, 1, '2026-11-04T12:19:00Z', 'high', independentCost.requests.outputOnly.totalTokens),
  ];
  const seed = data.history.usage.today;
  const empty = { ...seed, sessions: [], projects: [], sessionCount: 0, projectCount: 0, tokens: sums(0) };
  const thirty = { ...empty, sessions, sessionCount: sessions.length,
    tokens: sums(sessions.reduce((sum, item) => sum + item.tokens.total, 0)) };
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
  const historicalAstra = where.getByTitle(astra.name, { exact: true });
  const historicalSol = where.getByTitle(oldSol.name, { exact: true });
  await expect(historicalAstra).toHaveText('Astra 6.2');
  await expect(historicalAstra).toHaveAttribute('aria-label', astra.name);
  await expect(historicalSol).toHaveText('Sol 6.1');
  await expect(historicalSol).toHaveAttribute('aria-label', oldSol.name);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const chart = page.locator('[data-role=te-effort-map]');
  await expect(chart.locator('title').filter({ hasText: astra.name }).first()).toBeAttached({ timeout: 1500 });
  await expect(chart.locator('title').filter({ hasText: oldSol.name }).first()).toBeAttached();
  const keys = page.locator('[data-role=te-model-key]');
  // #4078: the keys rank by the tokens of the range. The thread's history count stays Astra's: its newer live reading
  // names Luna but states a total over all its days.
  await expect(keys.nth(0)).toHaveAttribute('title', astra.name);
  await expect(keys.nth(1)).toHaveAttribute('title', luna.name);
  await expect(keys.nth(2)).toHaveAttribute('title', oldSol.name);
  expect(independentCost.requests.outputOnly.totalTokens).toBeLessThan(sessions[1].tokens.total);
  assertChartOrder(await keys.evaluateAll(nodes => nodes.slice(0, 3).map(node =>
    ({ id: node.title, pos: node.getBoundingClientRect().left }))), [astra.name, luna.name, oldSol.name], 'Model key order');
  await page.getByRole('button', { name: 'More +1' }).click();
  await expect(page.locator('.te-lower').getByRole('button', { name: sol.name, exact: true })).toBeVisible();
  await keys.nth(0).click();
  await expect(chart.locator('g.lit .model-name')).toHaveAttribute('aria-label', astra.name);
  // This history carries no comparisons to turn to, so the page rests on the comparison of models.
  await expect(chart.locator('g.lit .model-name')).toContainText('Astra 6.2');
  await expect(chart.locator('g.lit title').first()).toContainText(astra.name + ' · ');
  await expect(page.locator('[data-role=te-dial]')).toBeDisabled();
  await expectEntryLabelsClear(chart);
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
  await expect(rockets).toHaveCount(await map.locator('.te-pole').count());
  await expect(map.locator('g.focus, g.secondary')).toHaveCount(4);
  await expect(map.locator('[data-catalogue] circle')).toHaveCount(3);
  // The signed glyph: two paths, scaled .9, centred on the pole and standing on its top.
  await expect(rockets.first().locator('path')).toHaveCount(2);
  await expect(rockets.first()).toHaveAttribute('transform', /scale\(\.9\)$/);
  // The rocket stands on the top of the pole (no ring any more: the prototype has none).
  await expect(map.locator('circle.current')).toHaveCount(0);
  const tip = await map.locator('g.focus polyline.te-pole').evaluate(node => node.getAttribute('points').split(' ').pop().split(',').map(Number));
  const at = (await map.locator('[data-role=te-rocket].of-focus').getAttribute('transform')).match(/translate\(([-\d.]+) ([-\d.]+)\)/).slice(1).map(Number);
  expect(Math.abs(at[0] - tip[0])).toBeLessThan(.6);
  expect(Math.abs(at[1] - (tip[1] - 9))).toBeLessThan(.6);
  // White for the selected model, grey for the others.
  const ink = locator => locator.evaluate(node => getComputedStyle(node.querySelector('path')).stroke);
  expect(await ink(map.locator('[data-role=te-rocket].of-focus'))).toBe(await map.locator('g.focus polyline').first().evaluate(node => getComputedStyle(node).stroke));
});

// Review CR-1863-3d: every plotted model draws a rocket at its current tier, also with no speed there (#3292).
for (const lacks of [false, true]) {
  test('CR-1863-3d: 3D keeps one rocket per plotted model' + (lacks ? ', also when one lacks speed at its current tier' : ''), async ({ page }) => {
    const { data, models } = ownerModels();
    // The second model has speed at its other tiers but, in the failing case, none at its current one (high).
    if (lacks) models[1].efforts.find(effort => effort.effort === 'high').time = null;
    data.details.publishedModels = models;
    await openOwnerModels(page, withEffortComparisons(data));
    const key = page.getByRole('button', { name: 'Models', exact: true });
    const map = page.locator('[data-role=te-effort-map]');
    await key.click(); await key.click();
    await expect(map).toHaveAttribute('data-view', 'wireframe');
    const plotted = await map.locator('g.focus, g.secondary:has(.te-pole)').count();
    await expect(map.locator('g.focus, g.secondary')).toHaveCount(4);
    await expect(map.locator('[data-catalogue] circle')).toHaveCount(2);
    expect(plotted).toBeGreaterThan(1);
    await expect(map.locator('[data-role=te-rocket]')).toHaveCount(plotted);
    await expect(map.locator('circle.no-speed')).toHaveCount(lacks ? 1 : 0);
  });
}

for (const missing of ['current', 'ability', 'cost']) {
  test(`D26 macrevd-1896-2: 3D opens when a plotted model has no current ${missing === 'current' ? 'tier' : missing}`, async ({ page }) => {
    const { data, models } = ownerModels();
    withEffortComparisons(data);
    if (missing === 'current') {
      const ranked = data.details.effortComparisons.recent30d.find(scope => scope.scope === 'all').models;
      ranked.find(entry => entry.model === models[1].id).current = null;
    } else {
      models[1].efforts.find(effort => effort.effort === 'high')[missing] = null;
    }
    await openOwnerModels(page, data);
    const key = page.getByRole('button', { name: 'Models', exact: true });
    const map = page.locator('[data-role=te-effort-map]');
    await key.click();
    const used = map.locator('[data-role=te-model-point]:has(.used-model)');
    await expect(map.locator('g.lit')).toHaveCount(1);
    await expect(used).toHaveCount(1);
    await expect(map.locator('.unused-model')).toHaveCount(2);
    await key.click();
    await expect(map).toHaveAttribute('data-view', 'wireframe');
    await expect(map.locator('g.focus, g.secondary')).toHaveCount(4);
    await expect(map.locator('g.focus, g.secondary').filter({ hasText: /Luna|Sol 6\.2/ })).toHaveCount(2);
    // Only the model with a current tier to stand at has a pole and a rocket; the other is named all the same.
    await expect(map.locator('.te-pole')).toHaveCount(1);
    await expect(map.locator('[data-role=te-rocket]')).toHaveCount(1);
    await expect(map.locator('.model-name')).toHaveCount(4);
    const sol = map.locator('g.secondary > .model-name').filter({ hasText: 'Sol 6.2' });
    await expect(sol).toHaveCount(1);
    await expect(sol).not.toContainText(/ (L|M|H|XH|MAX)$/);
  });
}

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
  await expect(page.locator('.te-screen > .te-top > .te-screen-title b')).toHaveText('Models · All');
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
  await expect(page.locator('.te-screen > .te-top > .te-screen-title b')).toHaveText('模型 · 全部');
  await expect(page.locator('.te-top')).not.toContainText('转旋钮比较');
});

// Designer's native review, section two 10-14: values from p2-23-review-zh.md.
test('te-native-review-10-14: title 11/700, soft light, no title tint, quiet rule, black small screen, failed read dims', async ({ page }) => {
  const made = acceptanceFixture('read-failed');
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell, ...(made.load ?? {}) })).toBe(true);
  expect(await receive('display', { data: made.data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  const title = page.locator('.te-screen > .te-top > .te-screen-title');
  const style = await title.evaluate(node => { const b = getComputedStyle(node.querySelector('b')), s = getComputedStyle(node), rule = getComputedStyle(node, '::after');
    return { size: b.fontSize, weight: b.fontWeight, spacing: b.letterSpacing, bg: s.backgroundColor, rule: rule.backgroundColor, width: rule.height }; });
  expect(style).toMatchObject({ size: '11px', weight: '700', bg: 'rgba(0, 0, 0, 0)', rule: 'rgb(34, 34, 33)', width: '1px' });
  expect(style.spacing === 'normal' || parseFloat(style.spacing) === 0).toBe(true);
  const light = await page.locator('.te-screen').evaluate(node => { const s = getComputedStyle(node, '::after'); return { image: s.backgroundImage, events: s.pointerEvents }; });
  expect(light.image).toContain('linear-gradient');
  expect(light.image).toContain('rgba(255, 255, 255, 0.035)');
  expect(light.events).toBe('none');
  // The failed subscription dims like an exhausted one.
  await expect(page.locator('.te-sub[data-exhausted=true]')).toHaveCount(1);
  // Black body: the model small screen is #060607 (the LCD text round, #1879).
  expect(await receive('appearance', { ...appearance, theme: 'night', reduceMotion: true })).toBe(true);
  expect(await page.locator('.te-model-window').first().evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgb(6, 6, 7)');
});

test('te-native-review-13: the title line is at y 96-97, x 114-550 and the time band line at y 320.5', async ({ page }) => {
  const made = scenes.default();
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell, ...(made.load ?? {}) })).toBe(true);
  expect(await receive('display', { data: made.data })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  const box = sel => page.locator(sel).first().evaluate(n => { const r = n.getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(v => +v.toFixed(1)); });
  const title = await box('.te-screen-title');
  // The border is the last pixel row of the title box: y 96 to 97, from x 114 to 550.
  expect([title[0], title[3] - 1, title[2], title[3]]).toEqual([114, 96, 550, 97]);
  // The words keep their place (x 138), and what is below does not move.
  expect((await box('.te-screen-title b'))[0]).toBe(138);
  expect((await box('.te-time'))[1]).toBe(320.5);
});

test('te-native-review-obs: the chart has a name, the comparison drops "vs —" with no current effort, the empty Projects line is spaced', async ({ page }) => {
  const { data } = ownerModels();
  const receive = await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const chart = page.locator('[data-role=te-effort-map]');
  const chartGroup = chart.and(page.getByRole('group', { name: /Model comparison · .+ · recommended .+/ }));
  await expect(chartGroup).toBeVisible();
  await expect(chartGroup.getByRole('button', { name: / · Used · / }).first()).toBeVisible();
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN', reduceMotion: true })).toBe(true);
  await expect(chart.and(page.getByRole('group', { name: /模型比较 · .+ · 推荐 .+/ }))).toBeVisible();
  expect(await receive('appearance', { ...appearance, locale: 'en', reduceMotion: true })).toBe(true);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const solid = chart.and(page.getByRole('group', { name: /^3D effort ladder/ }));
  await expect(solid).toBeVisible();
  await expect(solid.getByRole('button', { pressed: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Where', exact: true }).click();
  const empty = page.locator('.te-where-empty');
  if (await empty.count()) {
    const gap = await empty.evaluate(node => node.getBoundingClientRect().top - document.querySelector('.te-screen > .te-top > .te-screen-title').getBoundingClientRect().bottom);
    expect(gap).toBeGreaterThanOrEqual(13);
  }
});

// Designer ruling 1216 part A (design-review-models-rulings-zh.md): the must-fix points of the Models page, each read from the rendered page.
const barCells = page => page.locator('.te-comparison > div').evaluateAll(columns => columns.map(column => {
  const cells = [...column.querySelectorAll('.te-bar i')];
  return { lit: cells.filter(cell => cell.classList.contains('lit')).length, frame: cells.findIndex(cell => cell.classList.contains('needle')) };
}));

test.describe('B5-KNOB localized comparison', () => {
  for (const locale of ['zh-CN', 'en']) {
    for (const known of [false, true]) {
      test(`${locale} ${known ? 'observed H' : 'recommended M'} at rest and turning to MAX`, async ({ page }) => {
        const zh = locale === 'zh-CN';
        const finish = zh ? 'silver' : 'black';
        const theme = zh ? 'day' : 'night';
        const { data, models } = ownerModels();
        const costFixture = independentCost.effortComparison;
        models[0].efforts.forEach((tier, index) => {
          tier.ability = [30, 40, 44, 48, 52][index];
          tier.cost = costFixture.costs[index];
          tier.time = [40, 60, 90, 110, 120][index];
        });
        const receive = await openOwnerModels(page, known ? withEffortComparisons(data) : withoutCurrentEfforts(data), theme);
        expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
        await page.locator('[data-act=page3]').click({ force: true });
        const deck = page.locator('[data-role=te-deck]');
        await expect(deck).toHaveAttribute('data-finish', finish);
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        const dial = page.locator('[data-role=te-dial]');
        const badge = page.locator('.te-compare-head .te-badge');
        const values = page.locator('[data-role=comparison-value]');
        const marks = page.locator('[data-role=comparison-now]');
        const base = known ? 'H' : '★M';
        const restBadge = known ? (zh ? '当前 H' : 'Now H') : '★M';
        const mark = known ? (zh ? '当前 H' : 'now H') : (zh ? '推荐 ★M' : 'Recommended ★M');
        const captions = (zh ? ['编程任务得分', '每任务 API 价', '每个任务耗时'] : ['coding score', 'API $/task', 'by time/task'])
          .map(caption => (zh ? '比 ' : 'vs ') + base + ' · ' + caption);

        await expect(page.locator('[data-role=te-verdict]')).toBeVisible();
        const release = await holdCurrentLevel(page);
        await expect(badge).toHaveText(restBadge);
        await expect(values).toHaveText(['±0%', '×1.0', '×1.0']);
        await expect(marks).toHaveText(Array(3).fill(mark));
        await expect(page.locator('.te-comparison small')).toHaveText(captions);
        const observed = deck.locator('.te-dial-lamp.observed');
        if (known) await expect(observed).toHaveAttribute('data-level', 'H');
        else await expect(observed).toHaveCount(0);
        await expect(deck.locator('.te-dial-lamp.preview')).toHaveCount(0);

        const cellsAtRest = await barCells(page);
        expect(cellsAtRest).toEqual(known
          ? [{ lit: 9, frame: 8 }, { lit: 8, frame: 7 }, { lit: 5, frame: 4 }]
          : [{ lit: 7, frame: 6 }, { lit: 6, frame: 5 }, { lit: 8, frame: 7 }]);
        const columns = await page.locator('.te-comparison > div > span:first-child').evaluateAll(labels =>
          labels.map(label => ({ id: label.textContent, pos: label.getBoundingClientRect().x })));
        assertChartOrder(columns, zh ? ['能力', '成本', '速度'] : ['Ability', 'Cost', 'Speed'], 'comparison columns');
        await page.evaluate(() => document.fonts.ready.then(() => undefined));
        if (!known) {
          expect(await marks.evaluateAll(labels => labels.every(label => {
            const bounds = label.getBoundingClientRect();
            const column = label.parentElement.getBoundingClientRect();
            return bounds.left >= column.left - 0.5 && bounds.right <= column.right + 0.5;
          }))).toBe(true);
        }
        await release();

        const box = await dial.boundingBox();
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y - 78, { steps: 6 });
        const previewBadge = zh ? '预演 MAX' : 'Preview MAX';
        await expect(badge).toHaveText(previewBadge);
        await expect(values).toHaveText([
          known ? '+18%' : '+30%',
          known ? costFixture.maxVsObserved : costFixture.maxVsRecommended,
          known ? '×0.8' : '×0.5',
        ]);
        await expect(marks).toHaveText(Array(3).fill(mark));
        expect((await barCells(page)).map(cell => cell.frame)).toEqual(cellsAtRest.map(cell => cell.frame));
        await expect(deck.locator('.te-dial-lamp.preview')).toHaveAttribute('data-level', 'MAX');
        if (!known) {
          await expect(observed).toHaveCount(0);
          await expect(deck.locator('.te-dot text.note')).toHaveCount(0);
        }
        await page.mouse.up();

        await page.mouse.move(x, y);
        await page.mouse.down();
        await expect(badge).toHaveText(restBadge);
        await page.mouse.up();
        await expect(badge).toHaveText(previewBadge);
      });
    }
  }
});

test('B5-KNOB: both finishes and languages align every detent and reset to the comparison baseline', async ({ page }, testInfo) => {
  test.setTimeout(60000);
  const { data } = ownerModels();
  const receive = await openOwnerModels(page, withoutCurrentEfforts(data));
  await page.locator('[data-act=page3]').click();
  const deck = page.locator('[data-role=te-deck]');
  const dial = deck.locator('[data-role=te-dial]');
  const badge = deck.locator('.te-compare-head .te-badge');
  const tiers = ['L', 'M', 'H', 'XH', 'MAX'];

  async function expectDetent(tier) {
    await expect(deck.locator('[data-role=te-detent].current')).toHaveText(tier);
    const error = await deck.evaluate((node, selected) => {
      function centre(selector) {
        const { x, y, width, height } = node.querySelector(selector).getBoundingClientRect();
        return [x + width / 2, y + height / 2];
      }
      const [x, y] = centre('.te-dial-index');
      const [pointerX, pointerY] = centre('.te-dial-index i');
      const [markX, markY] = centre(`.te-dial-lamp[data-level="${selected}"]`);
      const dx = markX - x, dy = markY - y;
      const px = pointerX - x, py = pointerY - y;
      return dx * px + dy * py > 0 ? Math.abs(dx * py - dy * px) / Math.hypot(px, py) : Infinity;
    }, tier);
    expect(error, `${tier} pointer distance from the lamp centre`).toBeLessThan(0.5);
  }

  for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
    for (const locale of ['en', 'zh-CN']) {
      await test.step(`${finish} ${locale}`, async () => {
        const zh = locale === 'zh-CN';
        const recommended = '★M';
        const current = zh ? '当前 H' : 'Now H';
        const preview = zh ? '预演 ' : 'Preview ';
        expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
        expect(await receive('display', { data })).toBe(true);
        await expect(deck).toHaveAttribute('data-finish', finish);
        await expect(page.locator('html')).toHaveAttribute('lang', locale);
        await expect(dial).toBeEnabled();
        await expect(badge).toHaveCount(0);
        await expectDetent('M');

        await dial.hover();
        await page.mouse.wheel(0, 60);
        await expect(badge).toHaveText(preview + 'L');
        await expectDetent('L');
        await dial.click();
        await expect(badge).toHaveCount(0);
        await expectDetent('M');
        const release = await holdCurrentLevel(page);
        await expect(badge).toHaveText(recommended);
        await release();

        await dial.press('ArrowLeft');
        for (const tier of tiers.slice(1)) {
          await dial.press('ArrowRight');
          await expectDetent(tier);
          if (['XH', 'MAX'].includes(tier) && zh === (finish === 'black')) {
            await deck.getByRole('button', { name: tier, exact: true }).click();
            await expect(badge).toHaveText(preview + tier);
            await page.mouse.move(0, 0);
            await deck.screenshot({ path: testInfo.outputPath(`x133-${finish}-${locale}-${tier.toLowerCase()}.png`) });
          }
        }
        for (const tier of tiers.slice(0, -1).reverse()) {
          await dial.press('ArrowLeft');
          await expectDetent(tier);
        }
        await dial.click();
        await expect(badge).toHaveCount(0);

        expect(await receive('display', { data: withEffortComparisons(ownerModels().data) })).toBe(true);
        await expectDetent('H');
        const releaseKnown = await holdCurrentLevel(page);
        await expect(badge).toHaveText(current);
        await releaseKnown();
        await dial.press('ArrowRight');
        await expect(badge).toHaveText(preview + 'XH');
        // #3875: the current H marker must clear its caption in every preview column.
        const columns = deck.locator('.te-comparison > div');
        await expect(columns.locator('em')).toHaveText(Array(3).fill(zh ? '当前 H' : 'now H'));
        const rows = await columns.evaluateAll(nodes => nodes.map(column => {
          const marker = column.querySelector('em').getBoundingClientRect();
          const caption = column.querySelector('small').getBoundingClientRect();
          return {
            gap: caption.top - marker.bottom,
            remaining: column.getBoundingClientRect().bottom - caption.bottom,
          };
        }));
        for (const row of rows) {
          expect(row.gap, 'space below the marker').toBeGreaterThan(0);
          expect(row.remaining, 'space below the caption').toBeGreaterThanOrEqual(0);
        }
        await dial.click();
        await expect(badge).toHaveCount(0);
        await expectDetent('H');
      });
    }
  }
});

test('ruling-1216-A2-A3: the bar scale is fixed over the ladder (the frame never moves) and the values read x1.0, two decimals below x0.2', async ({ page }) => {
  const { data } = ownerModels();
  await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const values = page.locator('[data-role=comparison-value]');
  const dial = page.getByRole('button', { name: 'Effort preview' });
  // The fixture's Luna ladder (current H): cost x0.125..x2.5, speed x0.71..x1.67, ability -52%..+24%. Cells 1-12, frame at the current tier.
  const release = await holdCurrentLevel(page);
  await expect(values).toHaveText(['±0%', '×1.0', '×1.0']);
  expect(await barCells(page)).toEqual([{ lit: 9, frame: 8 }, { lit: 5, frame: 4 }, { lit: 7, frame: 6 }]);
  await release();
  await dial.press('ArrowLeft');
  await expect(values).toHaveText(['−14%', '×0.6', '×1.3']);
  expect(await barCells(page)).toEqual([{ lit: 8, frame: 8 }, { lit: 3, frame: 4 }, { lit: 9, frame: 6 }]);
  await dial.press('ArrowLeft');
  await expect(values).toHaveText(['−52%', '×0.13', '×1.7']);
  expect(await barCells(page)).toEqual([{ lit: 3, frame: 8 }, { lit: 1, frame: 4 }, { lit: 12, frame: 6 }]);
});

test('macrevd-1896-4: each metric keys its reference to the current tier', async ({ page }) => {
  const initial = ownerModels();
  const receive = await openOwnerModels(page, withEffortComparisons(initial.data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const columns = page.locator('.te-comparison > div');
  const metrics = [['abilityPercent', 'ability'], ['costRatio', 'cost'], ['speedRatio', 'time']];
  for (const [index, [metric, metricField]] of metrics.entries()) {
    for (const missing of ['none', 'current', 'preview']) {
      const { data, models } = ownerModels();
      const tier = missing === 'current' ? 'high' : 'medium';
      if (missing !== 'none') models[0].efforts.find(effort => effort.effort === tier)[metricField] = null;
      withEffortComparisons(data);
      // A null ability or cost on either side also yields a null ratio in the engine.
      if (missing !== 'none') {
        const ladder = data.details.effortComparisons.ladders.find(ladder => ladder.model === models[0].id);
        for (const target of ladder.targets) {
          if (missing === 'current' || target.effort === tier) target[metric] = null;
        }
      }
      expect(await receive('display', { data })).toBe(true);
      const expectedFrames = [8, 4, 6]; // A2 scale for the fixture's published ladder.
      if (missing === 'current') expectedFrames[index] = -1;
      const check = async state => {
        const context = metric + ', missing ' + missing + ', ' + state;
        expect.soft((await barCells(page)).map(bar => bar.frame), context).toEqual(expectedFrames);
        const labels = await columns.evaluateAll(nodes => nodes.map(node =>
          node.querySelector('[data-role=comparison-now]')?.textContent ?? null));
        expect.soft(labels, context).toEqual(expectedFrames.map(frame => frame < 0 ? null : 'now H'));
        if (missing === 'current' || (missing === 'preview' && state === 'preview')) {
          await expect(columns.nth(index).locator('[data-role=comparison-value]')).toHaveText('—');
        }
      };
      const release = await holdCurrentLevel(page);
      await expect(page.locator('.te-compare-head .te-badge')).toHaveText('Now H');
      await check('rest');
      await release();
      await dial.press('ArrowLeft');
      await expect(page.locator('.te-compare-head .te-badge')).toHaveText('Preview M');
      await check('preview');
      await dial.press('Enter');
    }
  }
});

test('macrevd-1896-5: the selected flat name fits in both languages and finishes', async ({ page }) => {
  test.setTimeout(60000);
  const initial = ownerModels();
  const receive = await openOwnerModels(page, withEffortComparisons(initial.data));
  const chart = page.locator('svg[data-role=te-effort-map]');
  const label = chart.locator('g.lit > .model-name');
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await page.evaluate(() => document.fonts.ready);
  for (const [locale, alphabet] of [['en', 'WideModelW'], ['zh-CN', '深度推理模型超长名称']]) {
    for (const theme of ['day', 'night']) {
      expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
      for (const length of [10, 30, 60]) {
        const { data, models } = ownerModels();
        const name = alphabet.repeat(length / 10);
        models[0].name = name;
        expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
        await expect(chart).toHaveAttribute('data-view', 'ladder');
        await expect(chart.and(page.getByRole('group', { name: new RegExp(name) }))).toBeVisible();
        await expect(label).toHaveCount(1);
        const context = locale + ', ' + theme + ', ' + length;
        const geometry = await label.evaluate(node => {
          const svg = node.ownerSVGElement;
          const bounds = svg.viewBox.baseVal;
          const box = node.getBBox();
          const intersects = other => {
            const b = other.getBBox();
            return box.x < b.x + b.width && box.x + box.width > b.x &&
              box.y < b.y + b.height && box.y + box.height > b.y;
          };
          return {
            inside: box.x >= bounds.x && box.y >= bounds.y &&
              box.x + box.width <= bounds.width && box.y + box.height <= bounds.height,
            overlaps: [...svg.querySelectorAll('text')].filter(other => other !== node && intersects(other))
              .map(other => other.textContent),
            visible: [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE)
              .map(child => child.textContent).join(''),
          };
        });
        expect.soft(geometry.inside, context).toBe(true);
        expect.soft(geometry.overlaps, context).toEqual([]);
        if (length === 10) expect.soft(geometry.visible, context).toBe(name);
        if (length === 60 && locale === 'zh-CN') {
          expect.soft(geometry.visible, context).toMatch(/^.+…$/u);
          expect.soft(name.startsWith(geometry.visible.slice(0, -1)), context).toBe(true);
          await expect.soft(label.locator('title'), context).toHaveText(name);
        }
      }
    }
  }
});

test('ruling-1216-A4: the selected model is named on the line chart, also on the All page', async ({ page }) => {
  const { data, models } = ownerModels();
  await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await page.getByRole('button', { name: 'All', exact: true }).click();
  const name = page.locator('[data-role=te-effort-map] .lit text.model-name');
  await expect(name).toHaveAttribute('aria-label', models[0].name);
  await expect(name).toHaveText('Luna 6' + models[0].name);
  expect(await name.evaluate(node => { const s = getComputedStyle(node); return [s.fontSize, s.fontWeight, s.fill]; })).toEqual(['14px', '700', 'rgb(240, 240, 236)']);
});

test('ruling-1216-A5: grid and axis colours of the line chart and the 3D view', async ({ page }) => {
  const { data } = ownerModels();
  await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const stroke = selector => page.locator('[data-role=te-effort-map] ' + selector).first().evaluate(node => getComputedStyle(node).stroke);
  expect(await stroke('polyline.guide')).toBe('rgb(30, 30, 32)');
  expect(await stroke('polyline.axis')).toBe('rgb(61, 61, 59)');
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', 'wireframe');
  expect(await stroke('polyline.guide')).toBe('rgb(42, 42, 44)');
  expect(await stroke('polyline.axis')).toBe('rgb(90, 90, 87)');
});

test('#2051: at MAX the English comparison note starts in lower case and fits with the bar markers', async ({ page }) => {
  const { data } = ownerModels();
  await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const badge = page.locator('.te-compare-head .te-badge');
  await expect(dial).toBeEnabled();
  await dial.press('End');
  await expect(badge).toHaveText('Preview MAX');
  const note = page.locator('.te-compare-head small');
  const marks = page.locator('[data-role=comparison-now]');
  await expect(note).toHaveText('compare only, nothing changes');
  await expect(marks).toHaveText(['now H', 'now H', 'now H']);
  await page.evaluate(() => document.fonts.ready);
  expect(await note.evaluate(node => {
    const line = node.closest('h2').getBoundingClientRect(), own = node.getBoundingClientRect();
    return node.scrollWidth <= node.clientWidth && own.left >= line.left && own.right <= line.right;
  })).toBe(true);
  expect(await marks.evaluateAll(nodes => nodes.every(node => {
    const column = node.parentElement.getBoundingClientRect(), own = node.getBoundingClientRect();
    return node.scrollWidth <= node.clientWidth + 1 && own.left >= column.left - 1 && own.right <= column.right + 1;
  }))).toBe(true);
});

test('English preview markers follow the current tier', async ({ page }) => {
  const { data, models } = ownerModels();
  const receive = await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const badge = page.locator('.te-compare-head .te-badge');
  const marks = page.locator('[data-role=comparison-now]');
  await dial.press('ArrowLeft');
  await expect(badge).toHaveText('Preview M');
  await expect(marks).toHaveText(Array(3).fill('now H'));

  models[0].recommended = 'high';
  for (const level of models[0].efforts) level.star = level.effort === 'high';
  expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
  await expect(badge).toHaveText('Preview M');
  await expect(marks).toHaveText(Array(3).fill('now ★H'));
});

test('ruling-1216-A7-A8: English says Best value and Now, a single model has no frontier, the third page key says Where', async ({ page }) => {
  const { data, models } = ownerModels();
  const receive = await openOwnerModels(page, withEffortComparisons(data));
  await expect(page.locator('[data-role=te-page-key][data-act=page2]')).toHaveText('Where');
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  // #2855: the entry view draws no best-value line; the unfolded levels do.
  await expect(page.locator('[data-role=te-frontier-label]')).toHaveCount(0);
  const release = await holdCurrentLevel(page);
  await expect(page.locator('[data-role=te-frontier-label]')).toHaveText('Best value');
  await expect(page.locator('.te-compare-head .te-badge')).toHaveText('Now H');
  await expect(page.locator('[data-role=comparison-now]')).toHaveText(['now H', 'now H', 'now H']);
  await expect(page.locator('.te-comparison')).not.toContainText(/Now H/);
  await release();
  // One model on the chart: its frontier would be its own line, so neither the line nor its name is drawn.
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN', reduceMotion: true })).toBe(true);
  await expect(page.locator('[data-role=te-page-key][data-act=page2]')).toHaveText('去向');
  const releaseAgain = await holdCurrentLevel(page);
  await expect(page.locator('[data-role=te-frontier-label]')).toHaveText('最划算的边界');
  await releaseAgain();
  const single = ownerModels();
  single.data.details.publishedModels = [single.models[0]];
  single.data.details.recentSessions = single.data.details.recentSessions.filter(session => session.model === single.models[0].id);
  const receiveSingle = await openOwnerModels(page, withEffortComparisons(single.data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await expect(page.locator('[data-role=te-effort-map] .lit text.model-name')).toHaveText('Luna 6' + models[0].name);
  await expect(page.locator('[data-role=te-effort-map] > g.secondary')).toHaveCount(0);
  await expect(page.locator('[data-role=te-frontier]')).toHaveCount(0);
  await expect(page.locator('[data-role=te-frontier-label]')).toHaveCount(0);
  expect(await receiveSingle('appearance', { ...appearance, locale: 'zh-CN', reduceMotion: true })).toBe(true);
  await expect(page.locator('[data-role=te-frontier]')).toHaveCount(0);
});

test('ruling-1216-A1-A6: a 1 px rule above the comparison block and its rows on the signed baselines, at rest, in a preview and in 3D', async ({ page }) => {
  const { data } = ownerModels();
  await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const measure = () => page.evaluate(() => {
    const outer = document.querySelector('[data-role=te-screen]').getBoundingClientRect();
    const ox = outer.left + 4, oy = outer.top + 4;   // the glass corner: screen coordinates of the ruling
    const lower = document.querySelector('.te-lower');
    const before = getComputedStyle(lower, '::before'), lowerBox = lower.getBoundingClientRect();
    const base = node => { const probe = document.createElement('span'); probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      node.appendChild(probe); const y = probe.getBoundingClientRect().bottom - oy; probe.remove(); return +y.toFixed(2); };
    const box = node => { const r = node.getBoundingClientRect(); return { left: +(r.left - ox).toFixed(2), top: +(r.top - oy).toFixed(2), right: +(r.right - ox).toFixed(2), bottom: +(r.bottom - oy).toFixed(2) }; };
    const q = selector => document.querySelector(selector);
    const badge = q('.te-compare-head .te-badge'), name = q('.te-compare-name');
    return {
      rule: { color: before.backgroundColor, left: +(lowerBox.left - ox + parseFloat(before.left)).toFixed(2), right: +(lowerBox.left - ox + parseFloat(before.left) + parseFloat(before.width)).toFixed(2),
        top: +(lowerBox.top - oy + parseFloat(before.top)).toFixed(2), height: parseFloat(before.height) },
      plate: box(badge), gap: +(box(name).left - box(badge).right).toFixed(2),
      baselines: { plate: base(badge), name: base(name), label: base(q('.te-comparison > div > span')), value: base(q('[data-role=comparison-value]')),
        now: base(q('[data-role=comparison-now]')), basis: base(q('.te-comparison > div > small')) },
      bar: box(q('.te-comparison .te-bar')), frame: (() => { const cell = q('.te-comparison .te-bar .needle'), frame = getComputedStyle(cell, '::after'), r = box(cell);
        return { top: +(r.top + parseFloat(frame.top)).toFixed(2), bottom: +(r.top + parseFloat(frame.top) + parseFloat(frame.height)).toFixed(2) }; })(),
      barCount: document.querySelectorAll('.te-comparison .te-bar').length,
    };
  });
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const near = (actual, target, what) => expect(Math.abs(actual - target), what + ' ' + actual + ' vs ' + target).toBeLessThanOrEqual(0.4);
  const check = async state => {
    const m = await measure();
    expect(m.rule.color, state).toBe('rgb(34, 34, 33)');
    expect([m.rule.left, m.rule.right, m.rule.top, m.rule.height], state + ' rule').toEqual([0, 448, 237, 1]);
    near(m.plate.top, 240, state + ' plate top'); near(m.plate.bottom, 255, state + ' plate bottom');
    near(m.gap, 10, state + ' plate to name');
    // #3875 moves the caption baseline down 3 px to clear the marker.
    const want = { plate: 251.5, name: 253, label: 276, value: 304, now: 333, basis: 347 };
    for (const [part, y] of Object.entries(want)) near(m.baselines[part], y, state + ' baseline ' + part);
    near(m.bar.top, 314, state + ' bar top'); near(m.bar.bottom, 319, state + ' bar bottom');
    near(m.frame.top, 312.5, state + ' frame top'); near(m.frame.bottom, 320.5, state + ' frame bottom');
    // Nothing is cut: the last line (its descenders) stays inside the 352 px glass.
    expect(m.baselines.basis + 3, state + ' basis descenders').toBeLessThanOrEqual(352);
  };
  const release = await holdCurrentLevel(page);
  await check('rest');
  await release();
  await dial.focus();
  await dial.press('ArrowLeft');
  await check('preview');
  await dial.press('ArrowRight');
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', 'wireframe');
  await check('3d');
});

test('ruling-1216c-1-2: compare block text 11 px (title, Now, basis 11/500, plate 11/700), caption at y 347 (#3875), plate text at 251.5 in a box that does not move', async ({ page }) => {
  const { data } = ownerModels();
  await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const measure = () => page.evaluate(() => {
    const outer = document.querySelector('[data-role=te-screen]').getBoundingClientRect();
    const oy = outer.top + 4;
    const base = node => { const probe = document.createElement('span'); probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      node.appendChild(probe); const y = probe.getBoundingClientRect().bottom - oy; probe.remove(); return +y.toFixed(2); };
    const font = node => { const s = getComputedStyle(node); return [s.fontSize, s.fontWeight]; };
    const q = selector => document.querySelector(selector), all = selector => [...document.querySelectorAll(selector)];
    const badge = q('.te-compare-head .te-badge'), box = badge.getBoundingClientRect();
    return {
      plate: { font: font(badge), baseline: base(badge), top: +(box.top - oy).toFixed(2), bottom: +(box.bottom - oy).toFixed(2) },
      name: base(q('.te-compare-name')),
      titles: all('.te-comparison > div > span:not(.te-bar)').map(font), titleBase: base(q('.te-comparison > div > span:not(.te-bar)')),
      nows: all('[data-role=comparison-now]').map(font), nowBase: base(q('[data-role=comparison-now]')),
      notes: all('.te-comparison > div > small').map(font), noteBase: base(q('.te-comparison > div > small')),
    };
  });
  const dial = page.getByRole('button', { name: 'Effort preview' });
  const near = (actual, target, what) => expect.soft(Math.abs(actual - target), what + ' ' + actual + ' vs ' + target).toBeLessThanOrEqual(0.3);
  const check = async state => {
    const m = await measure();
    expect(m.plate.font, state + ' plate 11/700').toEqual(['11px', '700']);
    near(m.plate.baseline, 251.5, state + ' plate baseline');
    near(m.plate.top, 240, state + ' plate top'); near(m.plate.bottom, 255, state + ' plate bottom');
    near(m.name, 253, state + ' name baseline');
    for (const list of [m.titles, m.notes]) { expect(list.length, state).toBe(3); for (const f of list) expect(f, state).toEqual(['11px', '500']); }
    for (const f of m.nows) expect(f, state + ' now').toEqual(['11px', '500']);
    expect(m.nows.length, state).toBeGreaterThan(0);
    near(m.titleBase, 276, state + ' title baseline'); near(m.nowBase, 333, state + ' now baseline'); near(m.noteBase, 347, state + ' note baseline');
  };
  const release = await holdCurrentLevel(page);
  await check('rest');
  await release();
  await dial.focus();
  await dial.press('ArrowLeft');
  await check('preview');
});

test('ruling-1216c-3: a forced model name may cross a line but never text; current tier and star keep their places, the name comes before the other tiers', async ({ page }) => {
  const { data, models } = ownerModels();
  for (let i = 0; i < 8; i++) models.push({ ...structuredClone(models[2]), id: 'owner-extra-' + i, name: 'GPT-6.2 Astra Extended Reasoning ' + i });
  for (const [index, model] of models.entries()) {
    for (const [rank, effort] of model.efforts.entries()) {
      effort.ability = 50 + rank * 0.05;
      effort.cost = rank < 2 ? 1 + rank * 0.2 : 90 + rank * 0.1;
    }
    data.details.recentSessions.push({ ...data.details.recentSessions[0], model: model.id,
      sessionRef: '00000000000000c' + index.toString(16), effort: 'low' });
  }
  await openOwnerModels(page, withEffortComparisons(data), 'night');
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const chart = page.locator('[data-role=te-effort-map]');
  await expect(chart).toHaveAttribute('data-view', 'ladder');
  await page.evaluate(() => document.fonts.ready);
  await holdCurrentLevel(page);
  const result = await chart.evaluate(svg => {
    const box = node => { const b = node.getBBox(); return { left: b.x, right: b.x + b.width, top: b.y, bottom: b.y + b.height }; };
    const touch = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    const name = svg.querySelector('g.focus > .model-name');
    const current = svg.querySelector('g:has(> circle.current) [data-role=te-tier-label]');
    const star = svg.querySelector('[data-role=te-recommended-point] [data-role=te-tier-label]');
    const others = [...svg.querySelectorAll('text')].filter(node => node !== name);
    const nameBox = name && box(name);
    return {
      named: !!name, current: !!current, star: !!star, forced: !!name?.hasAttribute('data-forced'),
      inside: !!nameBox && nameBox.left >= 0 && nameBox.right <= 413 && nameBox.top >= 0 && nameBox.bottom <= 192,
      touching: nameBox ? others.filter(node => touch(nameBox, box(node))).map(node => node.textContent) : ['no name'],
    };
  });
  expect(result.named && result.current && result.star, JSON.stringify(result)).toBe(true);
  expect(result.inside, JSON.stringify(result)).toBe(true);
  expect(result.touching, 'the name touches no text: ' + JSON.stringify(result)).toEqual([]);
});

test('ruling-1216c-4: the hint reads "Turn to compare · Models again = 3D" on the flat chart and "= flat" in 3D', async ({ page }) => {
  const { data } = ownerModels();
  await openOwnerModels(page, withEffortComparisons(data));
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const hint = page.locator('.te-compare-head small');
  await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', 'ladder');
  // #2855: the entry view says what the knob does, in the longest form that fits beside its verdict.
  await expect(hint).toHaveText(/^turn = (its )?levels/);
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', 'wireframe');
  await expect(hint).toHaveText('Turn to compare · Models again = flat');
});

// Keep these captures in the existing exact-head cockpit-te-visual job.
for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  for (const locale of ['en', 'zh-CN']) {
    test(`TE display visual evidence: edge cases ${finish} ${locale}`, async ({ page }) => {
      const out = process.env.COCKPIT_TE_VISUAL_OUT;
      test.skip(!out, 'Run in the visual job to collect TE captures.');
      await mkdir(out, { recursive: true });
      const receive = await openOwnerModels(page, teEdgeFixture('where-eight'), theme, '30d');
      await page.clock.setFixedTime(new Date(edgeClock));
      expect(await receive('appearance', { ...appearance, theme, locale, reduceMotion: true })).toBe(true);
      await expect(page.locator('[data-role=te-deck]')).toHaveAttribute('data-finish', finish);
      expect(await page.evaluate(() => devicePixelRatio)).toBe(1);
      const capture = async scenario => {
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.allSettled(document.getAnimations().filter(animation =>
            Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished));
        });
        await expect(page.locator('[data-role=te-screen]')).toHaveCSS('opacity', '1');
        await page.screenshot({ path: join(out, `${finish}-${locale}-${scenario}.png`), scale: 'css', animations: 'disabled' });
      };
      await page.locator('[data-act=page2]').click();
      await expect(page.locator('[data-role=te-where-sessions]')).toContainText('Session 1');
      await capture('where-eight');
      expect(await receive('display', { data: teEdgeFixture('where-notices') })).toBe(true);
      // #2501: with four rows listed, the account sentence stands under the projects, not over a row.
      await expect(page.locator('[data-role=te-where-account]')).toBeVisible();
      await capture('where-notices');
      expect(await receive('display', { data: teEdgeFixture('where-other-sessions') })).toBe(true);
      await expect(page.locator('[data-role=te-where-sessions] .te-muted')).toContainText(locale === 'en' ? 'More not listed' : '还有会话未列出');
      await capture('where-other-sessions');
      expect(await receive('display', { data: teEdgeFixture('usage-unpublished') })).toBe(true);
      await page.locator('[data-role=te-subscription]').first().click();
      await page.locator('[data-act=page1]').click();
      const marker = locale === 'en' ? '· Unlisted' : '· 未收录';
      const usageRows = page.locator('[data-role=te-usage-rows]');
      for (const name of unpublishedNames) {
        const header = usageRows.getByRole('rowheader').filter({ has: page.getByTitle(`${name} ${marker}`, { exact: true }) });
        await expect(header).toBeVisible();
        await expect(header.getByTitle(`${name} ${marker}`, { exact: true })).toHaveText(name);
        await expect(header.locator('.te-unlisted')).toHaveText(marker);
      }
      // The published model has no marker, and no row shows the raw id.
      await expect(usageRows.getByRole('rowheader')).toHaveCount(3);
      await expect(usageRows.locator('.te-unlisted')).toHaveCount(unpublishedNames.length);
      await expect(usageRows).not.toContainText('unknown');
      await capture('usage-unpublished');
      expect(await receive('display', { data: teEdgeFixture('alerts-unread') })).toBe(true);
      const key = page.locator('[data-role=te-alert]');
      await expect(key).toHaveAttribute('data-unread', '1');
      await expect(key).toHaveAttribute('aria-pressed', 'false');
      await capture('alerts-unread');
      await key.press('Enter');
      await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
      await key.press('Enter');
      expect(await receive('display', { data: teEdgeFixture('alerts-acknowledged') })).toBe(true);
      await expect(key).toHaveAttribute('data-unread', '0');
      await expect(key).toHaveAttribute('aria-pressed', 'false');
      await capture('alerts-acknowledged');
    });
  }
}

// The Deck pages and the pages that wait for consent (#2487, for the design round of #2416).
for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  for (const locale of ['en', 'zh-CN']) {
    test(`TE display visual evidence: Deck pages ${finish} ${locale}`, async ({ page }) => {
      const out = process.env.COCKPIT_TE_VISUAL_OUT;
      test.skip(!out, 'Run in the visual job to collect TE captures.');
      await mkdir(out, { recursive: true });
      const receive = await openOwnerModels(page, teEdgeFixture('deck'), theme, '30d');
      await page.clock.setFixedTime(new Date(edgeClock));
      expect(await receive('appearance', { ...appearance, theme, locale, reduceMotion: true })).toBe(true);
      const deck = page.locator('[data-role=te-deck]'), screen = deck.locator('[data-role=te-screen]');
      await expect(deck).toHaveAttribute('data-finish', finish);
      const capture = async scenario => {
        await page.mouse.move(0, 0);
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.allSettled(document.getAnimations().filter(animation =>
            Number.isFinite(animation.effect?.getComputedTiming().endTime)).map(animation => animation.finished));
        });
        await expect(screen).toHaveCSS('opacity', '1');
        await page.screenshot({ path: join(out, `${finish}-${locale}-${scenario}.png`), scale: 'css', animations: 'disabled' });
      };
      const pageKeys = deck.locator('[data-role=te-page-key]'), all = deck.locator('[data-role=te-all]');
      const first = deck.locator('[data-role=te-subscription]').first();
      await expect(screen.locator('[data-role=quota-value]').first()).toBeVisible();
      await capture('deck-quota-overview');

      const twins = teEdgeFixture('deck');
      const [row] = twins.projection.rows;
      const plans = [{ en: 'Pro', zh: '专业' }, { en: 'Max', zh: '旗舰' }];
      row.accounts = plans.map((name, index) => ({
        ...structuredClone(row.accounts[0]), subscriptionRef: 'c' + String(index).padStart(15, '0'),
        accountLocator: null, plan: { id: name.en.toLowerCase(), name },
      }));
      twins.projection.rows = [row];
      twins.subscriptions = row.accounts.map(account => ({ subscriptionRef: account.subscriptionRef,
        accounts: [{ tool: row.id, account }] }));
      expect(await receive('display', { data: twins })).toBe(true);
      const labels = screen.locator('[data-role=tape-lane] > span');
      const key = locale === 'en' ? 'en' : 'zh';
      await expect(labels).toHaveText(plans.map(plan => row.name[key] + ' ' + plan[key]));
      await capture('deck-quota-twins');
      for (const [provider, prefix, tags, picture] of [
        ['ZCode', 'GLM Coding', ['Pro', 'Max'], 'glm'],
        ['Antigravity', 'Google AI', ['Pro', 'Ultra'], 'google'],
        [key === 'en' ? 'Example Long Provider Name' : '示例长名称使用服务', 'Example', ['Pro', 'Max']],
        ['Example Long Provider Name', 'Example', ['Professional', 'Enterprise']],
      ]) {
        row.name = { en: provider, zh: provider };
        for (const [index, account] of row.accounts.entries()) {
          const name = prefix + ' ' + tags[index];
          account.plan.name = { en: name, zh: name };
          twins.subscriptions[index].accounts[0].account = account;
        }
        expect(await receive('display', { data: twins })).toBe(true);
        await expect(labels).toHaveText(tags.map(tag => provider + ' ' + tag));
        if (picture) await capture('deck-quota-twins-' + picture);
        for (const label of await labels.all()) {
          const bounds = await label.evaluate(node => {
            const [name, tag] = node.children;
            return {
              providerWidth: name.clientWidth,
              providerClipped: name.scrollWidth > name.clientWidth,
              tagInside: tag.getBoundingClientRect().right <= node.getBoundingClientRect().right,
              tagClipped: tag.scrollWidth > tag.clientWidth,
              overflow: getComputedStyle(tag).textOverflow,
            };
          });
          expect(bounds.providerWidth).toBeGreaterThan(0);
          if (provider !== 'ZCode') expect(bounds.providerClipped).toBe(true);
          expect(bounds.tagInside).toBe(true);
          expect(bounds.tagClipped).toBe(tags[0] === 'Professional');
          expect(bounds.overflow).toBe('ellipsis');
        }
      }
      // A third subscription without a plan name, or with an unrelated one, leaves the long twins apart.
      row.accounts.push({ ...structuredClone(row.accounts[0]), subscriptionRef: 'c' + '2'.padStart(15, '0') });
      twins.subscriptions.push({ subscriptionRef: row.accounts[2].subscriptionRef,
        accounts: [{ tool: row.id, account: row.accounts[2] }] });
      for (const [provider, names, tags, picture] of [
        ['ZCode', ['GLM Coding Pro', 'GLM Coding Max', null], ['Pro', 'Max', null], 'glm-unnamed'],
        ['Antigravity', ['Google AI Pro', 'Google AI Ultra', 'Free'], ['Pro', 'Ultra', 'Free'], 'google-free'],
      ]) {
        row.name = { en: provider, zh: provider };
        for (const [index, account] of row.accounts.entries()) {
          const name = names[index];
          account.plan = { id: 'plan-' + index, ...name && { name: { en: name, zh: name } } };
          twins.subscriptions[index].accounts[0].account = account;
        }
        expect(await receive('display', { data: twins })).toBe(true);
        await expect(labels).toHaveText(tags.map(tag => tag ? provider + ' ' + tag : provider));
        await capture('deck-quota-twins-' + picture);
        const drawn = screen.locator('[data-tape-plan] > :last-child');
        await expect(drawn).toHaveText(tags.filter(Boolean));
        for (const tag of await drawn.all()) {
          expect(await tag.evaluate(node => node.scrollWidth <= node.clientWidth &&
            node.getBoundingClientRect().right <= node.parentElement.getBoundingClientRect().right)).toBe(true);
        }
      }
      expect(await receive('display', { data: teEdgeFixture('deck') })).toBe(true);

      await deck.locator('[data-role=te-subscription]').nth(1).click();
      await expect(screen.locator('.te-screen-title')).toContainText(deckTools.second);
      await capture('deck-quota-single');
      await all.click();
      await pageKeys.nth(1).click();
      await expect(screen.locator('[data-role=te-usage-rows]')).toContainText(deckTools.second);
      await capture('deck-usage');
      await pageKeys.nth(2).click();
      await expect(screen.locator('[data-role=te-where-sessions]')).toContainText('Session 1');
      await capture('deck-where');
      await pageKeys.nth(3).click();
      await expect(screen.locator('[data-role=te-effort-map]')).toBeVisible();
      await capture('deck-models');
      await pageKeys.nth(0).click();
      await page.keyboard.press('?');
      await expect(page.locator('dialog[open]')).toBeVisible();
      await capture('deck-keyboard-help');
      await page.keyboard.press('Escape');
      await expect(page.locator('dialog[open]')).toHaveCount(0);
      expect(await receive('display', { data: teEdgeFixture('deck-waiting') })).toBe(true);
      expect(await receive('detected', { tools: deckTools.waiting })).toBe(true);
      for (const [index, name] of ['usage', 'where', 'models'].entries()) {
        await pageKeys.nth(index + 1).click();
        await first.click();
        await expect(screen.locator('[data-role=consent-title]')).toContainText(deckTools.waiting[0].name);
        await expect(pageKeys.nth(index + 1)).toHaveAttribute('aria-pressed', 'true');
        await capture(`deck-waiting-${name}`);
        await all.click();
        await expect(screen.locator('[data-role=consent-title]')).toHaveCount(0);
      }
    });
  }
}

// #2118 (D541): two unpublished names (one of them long), a long published name and a long subscription name.
const longUnlisted = 'Aurora Frontier Research Preview Extended 2026';

function unlistedScreens(longHome = false) {
  const { data, models } = ownerModels();
  models[0].name = 'GLM-5.3-Flash';
  delete data.details.effortComparisons;
  data.details.recentSessions = [];
  data.details.sessions = [];
  data.projection.rows[0].name = { en: 'ZCode / GLM', zh: 'ZCode / GLM' };
  const ref = data.subscriptions[0].subscriptionRef;
  const { history } = mutators.rich(scenes.default().data);
  const used = (model, modelDisplay, tokens) =>
    ({ model, ...modelDisplay && { modelDisplay }, effort: null, lastObservedAt: '2026-11-04T12:20:00Z', tokens });
  const first = longHome ? { ...used('unknown', longUnlisted, 5000), effort: 'high' } : used('unknown', 'Aurora', 5000);
  const ranked = [first, used(models[0].id, null, 4000), used(models[1].id, null, 3000),
    used('unknown', 'Aurora Frontier', 2000)];
  const tokens = { total: 14_000, input: 14_000, output: 0, cacheRead: 0, cacheWrite: 0, complete: true };
  const window = base => ({ ...base, sessions: [], sessionCount: 0, projects: [], projectCount: 0, tokens,
    bindings: [{ source: 'codex', subscriptionRef: ref, state: 'bound', sessions: 1, tokens, pricedTokens: 0, costUsd: null }],
    subscriptionProjects: [{ subscriptionRef: ref, sessionCount: 0, projects: [], otherProjects: 0, models: ranked }] });
  const measured = { state: 'measured', tokens: tokens.total, unit: 'total' };
  data.history = { ...history, sources: ['codex'], subscriptions: [{ ...history.subscriptions[0], subscriptionRef: ref,
    usage: { today: measured, recent7d: measured, recent30d: measured } }],
    usage: { ...history.usage, today: window(history.usage.today), recent7d: window(history.usage.recent7d),
      recent30d: window(history.usage.recent30d) } };
  return data;
}

const markerStyle = node => {
  const style = getComputedStyle(node);
  return [style.fontSize, style.fontWeight, style.color, node.scrollWidth <= node.clientWidth];
};
const mutedMarker = ['11px', '500', 'rgb(149, 149, 146)', true];

test('#2118: the Unlisted marker stays whole on every surface and only the name truncates', async ({ page }) => {
  const receive = await openOwnerModels(page, unlistedScreens());
  const deck = page.locator('[data-role=te-deck]');
  await page.getByRole('button', { name: '1 · ZCode / GLM' }).click();
  for (const [locale, marker] of [['en', '· Unlisted'], ['zh-CN', '· 未收录']]) {
    for (const theme of ['day', 'night']) {
      expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
      const pageKeys = deck.locator('[data-role=te-page-key]');

      await pageKeys.nth(0).click();
      const home = deck.locator('.te-home-usage-detail');
      await expect(home).toHaveCount(2);
      for (const detail of await home.all()) {
        await expect(detail.locator('.te-unlisted')).toHaveText(marker);
        expect(await detail.locator('.te-unlisted').evaluate(markerStyle)).toEqual(mutedMarker);
        await expect(detail.locator('.te-home-line-one .te-name')).toHaveText(new RegExp('Aurora$'));
        expect(await detail.locator('.te-home-line-two').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        await expect(detail.locator('.te-home-line-one')).toHaveAttribute('title', 'Aurora ' + marker);
      }

      await pageKeys.nth(1).click();
      const rows = deck.locator('[data-role=te-usage-rows]');
      for (const name of ['Aurora', 'Aurora Frontier']) {
        const full = `${name} ${marker}`;
        const header = rows.getByRole('rowheader').filter({ has: page.getByTitle(full, { exact: true }) });
        await expect(header).toHaveAccessibleName(new RegExp(`${name}\\s*${marker}`));
        await expect(header.getByTitle(full, { exact: true })).toHaveText(name);
        await expect(header.getByTitle(full, { exact: true })).toHaveCSS('text-overflow', 'ellipsis');
        await expect(header.locator('.te-unlisted')).toHaveText(marker);
        expect(await header.locator('.te-unlisted').evaluate(markerStyle)).toEqual(mutedMarker);
        expect(await header.evaluate(node => node.offsetWidth)).toBe(120);
        await expect(header.locator('..').locator('.star')).toHaveCount(0);
      }
      // The 120 point name column holds this name whole.
      expect(await rows.getByTitle('GLM-5.3-Flash', { exact: true }).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);

      await pageKeys.nth(3).click();
      await deck.locator('[data-role=te-model-key]').and(page.getByTitle('Aurora', { exact: true })).click();
      const lower = deck.locator('.te-lower');
      await expect(lower.locator('h2')).toHaveText('Aurora');
      await expect(lower.locator('h2 .te-name')).toHaveAttribute('title', 'Aurora ' + marker);
      expect(await lower.locator('.te-unlisted').evaluate(markerStyle)).toEqual(mutedMarker);
      expect(await deck.locator('.te-screen > .te-lower').evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(0);
      await expect(deck.locator('.te-dot text.note')).toHaveText(marker);
      await expect(deck.locator('[data-role=te-dot]')).toHaveAttribute('aria-label', 'Aurora ' + marker);

      await deck.getByRole('button', { name: /^(More|更多)/ }).click();
      const extra = deck.locator('button[data-act="extra:0"]');
      await expect(extra.locator('.te-name')).toHaveText('Aurora Frontier');
      expect(await extra.locator('.te-unlisted').evaluate(markerStyle)).toEqual(mutedMarker);
      expect(await deck.locator('.te-screen > .te-lower').evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(0);
      await deck.getByRole('button', { name: /^(More|更多)/ }).click();
    }
  }
});

test('#2490 only the long unlisted name truncates on Home and the dot, and Usage keeps its level', async ({ page }) => {
  await openOwnerModels(page, unlistedScreens(true));
  await page.getByRole('button', { name: '1 · ZCode / GLM' }).click();
  const deck = page.locator('[data-role=te-deck]');
  const pages = deck.locator('[data-role=te-page-key]');
  await pages.nth(0).click();
  await page.evaluate(() => document.fonts.ready);
  const home = deck.locator('.te-home-usage-detail');
  await expect(home).toHaveCount(2);
  for (const detail of await home.all()) {
    const line = detail.locator('.te-home-line-one');
    await expect(line).toHaveAttribute('title', longUnlisted + ' · Unlisted');
    const name = line.locator('.te-name');
    await expect(name).toHaveCSS('text-overflow', 'ellipsis');
    expect(await name.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    await expect(line.locator('.te-unlisted')).toHaveText('· Unlisted');
    expect(await line.locator('.te-unlisted').evaluate(markerStyle)).toEqual(mutedMarker);
    for (const row of [line, detail.locator('.te-home-line-two')])
      expect(await row.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  }
  await pages.nth(1).click();
  const header = deck.getByRole('rowheader').filter({ hasText: longUnlisted });
  await expect(header.locator('.te-unlisted')).toHaveText('H · Unlisted');
  expect(await header.locator('.te-unlisted').evaluate(markerStyle)).toEqual(mutedMarker);
  await pages.nth(3).click();
  const keys = deck.locator('[data-role=te-model-key]');
  const glm = keys.and(page.getByTitle('GLM-5.3-Flash', { exact: true }));
  // The recommended effort leaves room for Flash beside it, with the complete version above.
  await expect(glm.locator('.te-model-window > span').first()).toHaveText('GLM-5.3');
  await expect(glm.locator('.te-model-bottom > span')).toHaveText('Flash');
  await keys.and(page.getByTitle(longUnlisted, { exact: true })).click();
  const dot = deck.locator('[data-role=te-dot]');
  const caption = dot.locator('text.name').first();
  await expect(caption).toHaveText(/^.+…$/);
  expect(await caption.evaluate(node => node.getComputedTextLength())).toBeLessThanOrEqual(58);
  await expect(dot).toHaveAttribute('aria-label', longUnlisted + ' · Unlisted');
});

test('TE display visual evidence: unlisted models and long names', async ({ page }) => {
  const out = process.env.COCKPIT_TE_VISUAL_OUT;
  test.skip(!out, 'Run in the visual job to collect TE captures.');
  await mkdir(out, { recursive: true });
  test.setTimeout(60_000);
  const receive = await openOwnerModels(page, unlistedScreens());
  const deck = page.locator('[data-role=te-deck]');
  await page.getByRole('button', { name: '1 · ZCode / GLM' }).click();
  await page.getByRole('button', { name: '30 days', exact: true }).click();
  const shoot = async name => {
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    await expect(deck.locator('[data-role=te-screen]')).toHaveCSS('opacity', '1');
    await deck.screenshot({ path: join(out, `unlisted-${name}-1x.png`), scale: 'css', animations: 'disabled' });
  };
  for (const [locale, heading] of [['en', 'Usage · ZCode / GLM'], ['zh-CN', '用量 · ZCode / GLM']]) {
    for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
      expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
      await expect(deck).toHaveAttribute('data-finish', finish);
      const pageKeys = deck.locator('[data-role=te-page-key]');
      await pageKeys.nth(0).click();
      await expect(deck.locator('.te-home-usage-detail .te-unlisted')).toHaveCount(2);
      for (const marker of await deck.locator('.te-home-usage-detail .te-unlisted').all()) await expect(marker).toBeVisible();
      await shoot(`home-${finish}-${locale}`);
      await pageKeys.nth(1).click();
      await expect(deck.locator('.te-screen > .te-top .te-screen-title > b')).toHaveAttribute('title', heading);
      await expect(deck.locator('[data-role=te-usage-rows] .te-unlisted')).toHaveCount(2);
      await shoot(`usage-${finish}-${locale}`);
      await pageKeys.nth(3).click();
      await deck.locator('[data-role=te-model-key]').and(page.getByTitle('Aurora', { exact: true })).click();
      await shoot(`models-${finish}-${locale}`);
      await deck.getByRole('button', { name: /^(More|更多)/ }).click();
      await shoot(`more-${finish}-${locale}`);
      await deck.getByRole('button', { name: /^(More|更多)/ }).click();
      expect(await receive('display', { data: unlistedScreens(true) })).toBe(true);
      await pageKeys.nth(0).click();
      await expect(deck.locator('.te-home-usage-detail .te-name').first()).toContainText(longUnlisted);
      await shoot(`home-long-${finish}-${locale}`);
      await pageKeys.nth(1).click();
      await expect(deck.locator('[data-role=te-usage-rows] .te-unlisted').first()).toContainText('H ·');
      await shoot(`usage-high-${finish}-${locale}`);
      expect(await receive('display', { data: unlistedScreens() })).toBe(true);
    }
  }
});

function comparisonFixture(used, close = false) {
  const { data, models, session } = ownerModels();
  const first = data.subscriptions[0];
  const secondRef = '00000000000000b1';
  const secondRow = data.projection.rows[1];
  secondRow.accounts[0].subscriptionRef = secondRef;
  data.subscriptions.push({ subscriptionRef: secondRef, accounts: [{ tool: secondRow.id, account: secondRow.accounts[0] }] });
  const catalog = Array.from({ length: used + 6 }, (_, index) => {
    const ability = close && index === 1 ? 10.5 : 10 + index * 5;
    const cost = 1 + index;
    return {
      ...models[0], id: 'comparison-' + index, name: 'Model ' + (index + 1),
      efforts: [
        { effort: 'low', label: 'Low', ability: ability - 3, cost: cost * .65, time: 24, star: false },
        { effort: 'medium', label: 'Medium', ability, cost, time: 30, star: true },
        { effort: 'high', label: 'High', ability: ability + 3, cost: cost * 1.35, time: 42, star: false },
      ],
    };
  });
  data.details.publication.models = catalog.slice(0, 3);
  data.details.publishedModels = catalog;
  // The engine read both tools' local history: only then is a model of either with no record "not used" (#3217).
  data.history.coverage = 'local-history';
  data.history.subscriptions = [first.subscriptionRef, secondRef].map(subscriptionRef =>
    ({ ...data.history.subscriptions[0], subscriptionRef }));
  data.details.subscriptions = [first.subscriptionRef, secondRef].map((subscriptionRef, parity) => ({
    subscriptionRef, credits: null, today: [], resetCounts: [],
    reportedModels: catalog.filter((_, index) => index % 2 === parity).map(model => model.id),
  }));
  data.details.recentSessions = catalog.slice(0, used).map((model, index) => ({
    ...session(model.id, index.toString(16), '2026-11-04T12:20:00Z', 'medium', (used - index) * 1000),
    subscriptionRef: index % 2 ? secondRef : first.subscriptionRef,
    source: index % 2 ? 'claude' : 'codex',
  }));
  return withEffortComparisons(data);
}

for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  for (const locale of ['en', 'zh-CN']) {
    test(`TE display visual evidence: #4059 Models without history and All with eight subscriptions, ${finish} ${locale}`, async ({ page }, info) => {
      const out = process.env.COCKPIT_TE_VISUAL_OUT;
      if (out) await mkdir(out, { recursive: true });
      const deck = page.locator('[data-role=te-deck]');
      const chart = deck.locator('[data-role=te-effort-map]');
      const models = page.locator('[data-act=page3]');
      for (const scope of ['one', 'eight']) {
        const data = comparisonFixture(2);
        const { details } = data;
        const seed = data.projection.rows[0];
        const tools = scope === 'one' ? ['codex'] : ['codex', 'claude', 'cursor', 'gemini', 'grok', 'antigravity', 'copilot', 'kimi'];
        data.projection.rows = tools.map((id, index) => {
          const row = structuredClone(seed);
          Object.assign(row, { id, order: index, name: { en: id, zh: id } });
          row.accounts[0].subscriptionRef = index.toString(16).padStart(16, 'a');
          return row;
        });
        data.subscriptions = data.projection.rows.map(row => ({ subscriptionRef: row.accounts[0].subscriptionRef,
          accounts: [{ tool: row.id, account: row.accounts[0] }] }));
        details.subscriptions = data.subscriptions.map(({ subscriptionRef }, index) => ({
          ...details.subscriptions[0], subscriptionRef, reportedModels: scope === 'one' ? ['comparison-0', 'comparison-1'] : ['comparison-' + index],
        }));
        delete data.history;
        details.recentSessions = [];
        const receive = await openOwnerModels(page, withEffortComparisons(data), theme);
        expect(await receive('appearance', { ...appearance, theme, locale, reduceMotion: true })).toBe(true);
        await models.press('Enter');
        if (scope === 'one') await page.locator('[data-act="0"]').press('Enter');
        for (const view of ['ladder', 'wireframe']) {
          if (view === 'wireframe') await models.press('Enter');
          await still(page);
          await expect(chart).toHaveAttribute('data-view', view);
          await expect(chart.getByRole('button')).toHaveCount(scope === 'one' ? 2 : 8);
          await expect(deck.locator('[data-role=te-entry-note]')).toHaveText(locale === 'en' ? 'no local history' : '没有本机历史');
          await expect(chart.getByRole('button', { name: /unused|没用过/i })).toHaveCount(0);
          if (view === 'wireframe') {
            await expect(deck.locator('[data-role=te-3d-hint]')).toHaveText(locale === 'en' ? 'Press a name to single it out' : '点模型名单独看');
          }
          const filename = `models-4059-${scope}-${view}-${finish}-${locale}-1x.png`;
          const path = info.outputPath(filename);
          await deck.screenshot({ path, animations: 'disabled' });
          if (out) {
            const artifact = join(out, filename);
            await deck.screenshot({ path: artifact, animations: 'disabled' });
            expect(readFileSync(artifact).length).toBeGreaterThan(0);
          }
          expect(readFileSync(path).length).toBeGreaterThan(0);
        }
      }
    });
  }
}

for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  for (const locale of ['en', 'zh-CN']) {
    test(`TE display visual evidence: #4062 pending models ${finish} ${locale}`, async ({ page }, info) => {
      const data = comparisonFixture(9);
      for (const [index, name] of [[0, 'GPT-6.2 Astra'], [2, 'GPT-6.1 Sol'], [8, 'Pending Nova']])
        Object.assign(data.details.publishedModels[index], { name, efforts: [], recommended: '' });
      withEffortComparisons(data);
      const receive = await openOwnerModels(page, data, theme);
      expect(await receive('appearance', { ...appearance, theme, locale, reduceMotion: true })).toBe(true);
      const models = page.locator('[data-act=page3]');
      const deck = page.locator('[data-role=te-deck]');
      const chart = deck.locator('[data-role=te-effort-map]');
      const message = locale === 'en' ? 'No score yet; usage still counts' : '暂无分数，用量照常统计';
      await models.press('Enter');
      for (const scope of ['all', 'one']) {
        if (scope === 'one') await page.locator('[data-act="0"]').press('Enter');
        for (const view of ['ladder', 'wireframe']) {
          if (view === 'wireframe') await models.press('Enter');
          await page.locator('[data-role=te-model-key]').first().press('Enter');
          await still(page);
          await expect(chart).toHaveAttribute('data-view', view);
          await expect(deck.locator('[data-role=te-no-score]')).toHaveText(message);
          await expect(deck.locator('[data-role=te-undrawn]')).toContainText('GPT-6.2 Astra');
          await expect(deck.locator('[data-role=te-undrawn]')).toContainText('GPT-6.1 Sol');
          await expect(deck.locator('[data-role=te-dial]')).toBeDisabled();
          await expect(deck.locator('[data-role=te-detent].recommended, [data-role=te-dot] .star')).toHaveCount(0);
          await expect(chart.locator('[data-model-id="comparison-0"], [data-model-id="comparison-2"]')).toHaveCount(0);
          const file = `models-4062-${scope}-${view}-${finish}-${locale}-1x.png`;
          const out = process.env.COCKPIT_TE_VISUAL_OUT;
          if (out) await mkdir(out, { recursive: true });
          await deck.screenshot({ path: out ? join(out, file) : info.outputPath(file), animations: 'disabled' });
          await deck.locator('[data-role=te-model-count]').click();
          await deck.locator('button[data-act^="extra:"]').filter({ hasText: 'Pending Nova' }).click();
          await expect(deck.locator('.te-lower h2')).toHaveText('Pending Nova');
        }
        await models.press('Enter');
      }
    });
  }
}

for (const locale of ['en', 'zh-CN']) {
  test(`#4062 publication captures for 2525-te-models in ${locale}`, async ({ page }) => {
    const data = teEdgeFixture('models-pending');
    const receive = await openOwnerModels(page, data);
    expect(await receive('appearance', { ...appearance, locale, theme: 'day', reduceMotion: true })).toBe(true);
    await page.locator('[data-act=page3]').press('Enter');
    await page.locator('[data-act=model0]').press('Enter');
    await expect(page.locator('[data-role=te-no-score]')).toHaveText(locale === 'en' ?
      'No score yet; usage still counts' : '暂无分数，用量照常统计');
    await page.locator('[data-act=page3]').press('Enter');
    await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', 'wireframe');
    await expect(page.locator('[data-role=te-undrawn] button:visible')).toHaveText('Astra 6.2');
    await page.locator('[data-act=page3]').press('Enter');
    const heading = locale === 'en' ? 'Models' : '模型';
    const list = page.locator('.te-lower');
    await page.locator('[data-role=te-model-count]').click();
    await expect(list.locator('h2')).toHaveText(heading);
    await expect(list.locator('[data-act^="extra:"]')).toHaveCount(5);
    await page.keyboard.press('Escape');
    await page.locator('[data-act=model3]').press('Enter');
    await expect(list.locator('h2')).toHaveText(locale === 'en' ? 'More models' : '更多模型');
    await page.keyboard.press('Escape');
    await expectChartScale(page.locator('svg.te-effort-map'), 168);
    for (const state of ['successor', 'earlier-score', 'earlier-score-successor']) {
      await page.evaluate(modelsScoreScene, { data, state, locale, now: Date.parse(edgeClock) });
      await expect(page.locator('.te-screen-title [data-role=te-entry-note]')).toHaveCount(1);
      if (state !== 'earlier-score') {
        await expect(page.locator('.te-lower button[data-act^="chart-model:"]')).toHaveText('Astra 6.3');
      }
      if (state !== 'successor') {
        const mark = page.locator('.te-earlier-scores circle');
        await expect(mark).toBeVisible();
        await expect(mark).toHaveAttribute('fill', 'none');
        await expect(mark).toHaveAttribute('stroke-dasharray', '2.4 2.31');
        await expectChartScale(page.locator('svg.te-effort-map'), 168);
        await expect(page.locator('.te-lower')).toContainText('2026-10-01');
      }
      if (state === 'earlier-score-successor') {
        await expect(page.locator('.te-lower p.te-muted')).toHaveText(locale === 'en' ?
          'Cost, speed, effort level and the former recommendation were not published.' : '未公布成本、速度、档位和当时的推荐档。');
        // The most the lower area holds: each line whole, below the one before it and inside the screen, and the
        // earlier-score name clear of the chart.
        expect(await page.locator('.te-lower').evaluate(lower => {
          const screen = lower.getBoundingClientRect();
          let bottom = screen.top;
          const whole = [...lower.children].every(line => {
            const box = line.getBoundingClientRect();
            const fits = box.top >= bottom - .5 && box.bottom <= screen.bottom + .5 && box.left >= screen.left - .5 &&
              box.right <= screen.right + .5 && line.scrollWidth <= line.clientWidth;
            bottom = box.bottom;
            return fits;
          });
          const link = lower.querySelector('button');
          const names = document.querySelector('.te-earlier-scores').getBoundingClientRect();
          const chart = document.querySelector('[data-role=te-effort-map]').getBoundingClientRect();
          return { whole, scrolls: lower.scrollHeight > lower.clientHeight, linkCut: link.scrollWidth > link.clientWidth,
            covers: names.top < chart.bottom - .5 && names.bottom > chart.top + .5 };
        })).toEqual({ whole: true, scrolls: false, linkCut: false, covers: false });
      }
    }
  });

  test(`#4062 the missing score explanation survives a knob step in ${locale}`, async ({ page }) => {
    const data = teEdgeFixture('models-unscored-levels');
    const receive = await openOwnerModels(page, data);
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    await page.locator('[data-act=page3]').press('Enter');
    const dial = page.locator('[data-role=te-dial]');
    const lower = page.locator('.te-lower');
    const message = locale === 'en' ? 'No score yet; usage still counts' : '暂无分数，用量照常统计';
    for (const observed of [true, false]) {
      if (!observed) expect(await receive('display', { data: withoutCurrentEfforts(data) })).toBe(true);
      await page.locator('[data-act=model0]').press('Enter');
      await expect(dial).toBeEnabled();
      await expect(lower.locator('[data-role=te-no-score]')).toHaveText(message);
      await dial.press('ArrowRight');
      await expect(page.locator('.te-dial-lamp.preview')).toHaveAttribute('data-level', observed ? 'H' : 'XH');
      await expect(lower.locator('[data-role=te-no-score]')).toHaveText(message);
      await expect(lower.locator('[data-role=comparison-value]')).toHaveCount(0);
      await page.keyboard.press('Escape');
    }
  });

  test(`#4062 the missing score sentence is whole, with and without a newer model, in ${locale}`, async ({ page }) => {
    const data = teEdgeFixture('models-pending');
    const receive = await openOwnerModels(page, data);
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    const models = page.locator('[data-act=page3]');
    const chart = page.locator('[data-role=te-effort-map]');
    const lower = page.locator('.te-lower');
    const newer = lower.locator('button[data-act^="chart-model:"]');
    const check = async (view, named) => {
      await still(page);
      await expect(chart).toHaveAttribute('data-view', view);
      await expect(lower.locator('[data-role=te-no-score]')).toHaveText(locale === 'en' ?
        'No score yet; usage still counts' : '暂无分数，用量照常统计');
      if (named) await expect(newer).toHaveText('Astra 6.3');
      else await expect(newer).toHaveCount(0);
      expect(await lower.evaluate(node => {
        const screen = node.getBoundingClientRect();
        const line = node.querySelector('[data-role=te-no-score]');
        const range = document.createRange();
        range.selectNodeContents(line);
        const words = range.getBoundingClientRect();
        const link = node.querySelector('button');
        return {
          inside: words.left >= screen.left - .5 && words.right <= screen.right + .5 &&
            words.top >= screen.top - .5 && words.bottom <= screen.bottom + .5,
          cut: line.scrollWidth > line.clientWidth || line.scrollHeight > line.clientHeight,
          scrolls: node.scrollHeight > node.clientHeight,
          covered: !!link && link.getBoundingClientRect().top < words.bottom - .5,
        };
      })).toEqual({ inside: true, cut: false, scrolls: false, covered: false });
    };
    await models.press('Enter');
    await page.locator('[data-act=model0]').press('Enter');
    await check('ladder', false);
    await models.press('Enter');
    await check('wireframe', false);
    for (const threeD of [false, true]) {
      await page.evaluate(modelsScoreScene, { data, state: 'successor', locale, now: Date.parse(edgeClock), threeD });
      await check(threeD ? 'wireframe' : 'ladder', true);
    }
  });

  test(`#4062 the count opens the single used model in ${locale}`, async ({ page }) => {
    const receive = await openOwnerModels(page, teEdgeFixture('models-unscored-range'));
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    await page.locator('[data-act=page3]').press('Enter');
    await page.locator('[data-role=te-model-count]').click();
    await expect(page.locator('.te-lower h2')).toHaveText(locale === 'en' ? 'Models' : '模型');
    await expect(page.locator('.te-lower [data-act^="extra:"]')).toHaveCount(1);
    await expect(page.locator('.te-lower [data-act="extra:0"]')).toContainText('Aurora');
  });

  test(`#4062 earlier scores fit beside missing scores and history permission in ${locale}`, async ({ page }) => {
    const data = teEdgeFixture('models-earlier-scores-many');
    const receive = await openOwnerModels(page, data);
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    await page.locator('[data-act=page3]').press('Enter');
    const top = page.locator('.te-top');
    const marks = top.locator('.te-earlier-scores');
    const chart = top.locator('[data-role=te-effort-map]');
    const line = top.locator('[data-role=te-undrawn]');
    const now = Date.parse(edgeClock);
    for (const threeD of [false, true]) {
      await page.evaluate(modelsScoreScene, { data, state: 'earlier-scores-many', locale, now, threeD });
      await expect(chart).toHaveAttribute('data-view', threeD ? 'wireframe' : 'ladder');
      await expectChartScale(chart, 144);
      await expect(line.locator('button:visible')).toHaveText('Aurora');
      await expect(marks.locator('circle')).toHaveCount(4);
      const shown = marks.locator('span:visible button');
      const names = data.details.publishedModels.slice(0, 4).map(model => model.name);
      const visible = await shown.count();
      expect(visible).toBeGreaterThan(0);
      expect(visible).toBeLessThan(4);
      await expect(shown).toHaveText(names.slice(0, visible).map(name => name + (locale === 'en' ? ' · earlier score' : ' · 旧版分数')));
      const more = marks.locator('[data-act=chart-more]');
      await expect(more).toHaveText('+' + (4 - visible));
      expect(await marks.evaluate(row => row.scrollWidth <= row.clientWidth)).toBe(true);
      await more.click();
      await expect(page.locator('.te-lower h2')).toHaveText(locale === 'en' ? 'Models' : '模型');
      await expect(page.locator('.te-lower [data-act^="extra:"]')).toHaveCount(9);
      await page.keyboard.press('Escape');
    }
    for (const fixture of ['models-pending', 'models-earlier-scores-many']) {
      const undrawn = fixture === 'models-earlier-scores-many';
      const state = undrawn ? 'undrawn-history-offer' : 'earlier-score-history-offer';
      for (const threeD of [false, true]) {
        await page.evaluate(modelsScoreScene, { data: teEdgeFixture(fixture), state, locale, now, threeD });
        await expectChartScale(chart, undrawn ? 116 : 140);
      }
      const offer = top.locator('.te-focused-consent');
      await expect(offer.locator('[data-act=subscriptions]')).toBeVisible();
      await expect(marks.locator('circle')).toHaveCount(1);
      await expect(line).toHaveCount(undrawn ? 1 : 0);
      expect(await offer.evaluate(node => {
        const chart = node.previousElementSibling.getBoundingClientRect();
        const offer = node.getBoundingClientRect();
        const row = node.nextElementSibling.getBoundingClientRect();
        const glass = node.parentElement.getBoundingClientRect();
        return chart.bottom <= offer.top && offer.bottom <= row.top && row.bottom <= glass.bottom &&
          offer.right <= glass.right && node.scrollWidth <= node.clientWidth && node.parentElement.scrollHeight <= node.parentElement.clientHeight;
      })).toBe(true);
    }
  });

  for (const scale of [1, .8]) {
    test(`#4062 whole undrawn names and title at ${scale * 100}% in ${locale}`, async ({ page }) => {
      const zh = locale === 'zh-CN';
      const message = zh ? '暂无分数，用量照常统计' : 'No score yet; usage still counts';
      const receive = await openOwnerModels(page, teEdgeFixture('models-unlisted'));
      expect(await receive('appearance', { ...appearance, locale, theme: 'day', reduceMotion: true })).toBe(true);
      await page.setViewportSize({ width: Math.ceil(580 * scale), height: Math.ceil(528 * scale) });
      await page.locator('[data-role=te-deck]').evaluate((deck, scale) => {
        deck.style.transformOrigin = '0 0';
        deck.style.transform = `scale(${scale})`;
      }, scale);
      const models = page.locator('[data-act=page3]');
      const title = page.locator('.te-top .te-screen-title');
      const line = page.locator('[data-role=te-undrawn]');
      const chart = page.locator('[data-role=te-effort-map]');
      const count = title.locator('[data-role=te-model-count]');
      await models.press('Enter');
      await page.locator('[data-act=model1]').press('Enter');
      await expect(page.locator('.te-lower .te-unlisted')).toHaveText(zh ? '未收录' : 'Unlisted');
      await expect(page.locator('.te-lower [data-role=te-no-score]')).toHaveText(message);
      for (const n of [1, 2, 6]) {
        const data = n === 6 ? teEdgeFixture('models-undrawn-overflow') : comparisonFixture(n + 3);
        const names = ['Astra 6.2', 'Sol 6.1', 'Aurora Frontier Research Preview Extended 2026',
          'Experimental Deep Reasoning 6.2', 'Nova', 'Orion'].slice(0, n);
        if (n < 6) names.forEach((name, i) => Object.assign(data.details.publishedModels[i], { name, efforts: [], recommended: '' }));
        expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
        await page.locator('[data-act=model0]').press('Enter');
        await expect(page.locator('.te-lower [data-role=te-no-score]')).toHaveText(message);
        for (const view of ['ladder', 'wireframe']) {
          if (view === 'wireframe') await models.press('Enter');
          await still(page);
          await expect(chart).toHaveAttribute('data-view', view);
          if (scale === 1) await expectChartScale(chart, 168);
          await expect(title.locator('b')).toHaveText(view === 'wireframe' ? zh ? '模型 · 立体' : 'Models · 3D' : zh ? '模型 · 全部' : 'Models · All');
          await expect(count).toHaveText(zh ? `用过 ${n + 3} 个，${n} 个没有评分` : `${n + 3} used, ${n} without a score`);
          await expect(line).toContainText(zh ? '图上没有：' : 'Not on the chart:');
          const shown = await line.locator('button[data-act^="chart-model:"]:visible').allTextContents();
          expect(shown).toEqual(names.slice(0, shown.length));
          expect(shown.length).toBeGreaterThan(0);
          if (n < 3) expect(shown).toEqual(names);
          else await expect(line.getByRole('button', { name: /^\+\d+$/ })).toHaveText('+' + (n - shown.length));
          const boxes = await page.evaluate(() => {
            const [head, row, plot] = ['.te-top .te-screen-title', '[data-role=te-undrawn]', '[data-role=te-effort-map]'].map(s => document.querySelector(s));
            const visible = [...head.querySelectorAll('b,button'), ...row.querySelectorAll('button')].filter(node => node.getClientRects().length);
            return { clipped: visible.filter(node => node.scrollWidth > node.clientWidth + 1 || node.textContent.includes('…')).map(node => node.textContent),
              above: head.getBoundingClientRect().bottom <= row.getBoundingClientRect().top + 1,
              below: row.getBoundingClientRect().bottom <= plot.getBoundingClientRect().top + 1,
              fits: plot.getBoundingClientRect().bottom <= head.parentElement.getBoundingClientRect().bottom + 1 };
          });
          expect(boxes).toEqual({ clipped: [], above: true, below: true, fits: true });
          if (n > 1) {
            // The chart owns the glass's Tab stop. Check the ring on a focused name separately.
            await page.keyboard.press('Tab');
            const first = line.getByRole('button', { name: 'Astra 6.2', exact: true });
            await first.focus();
            await expect(first).toBeFocused();
            await expect(first).toHaveCSS('outline-style', 'solid');
            await line.getByRole('button', { name: 'Sol 6.1', exact: true }).click();
            await expect(page.locator('.te-lower h2')).toHaveText('Sol 6.1');
          }
          if (n === 6) {
            await line.getByRole('button', { name: /^\+\d+$/ }).click();
            await expect(page.locator('.te-lower h2')).toHaveText(zh ? '模型' : 'Models');
            await expect(page.locator('.te-lower button').filter({ hasText: 'Orion' })).toBeVisible();
            await page.keyboard.press('Escape');
          }
        }
        await models.press('Enter');
      }
      const data = comparisonFixture(1);
      const name = 'Aurora Frontier Research Preview Extended '.repeat(3) + '2026';
      Object.assign(data.details.publishedModels[0], { name, efforts: [], recommended: '' });
      expect(await receive('display', { data: withEffortComparisons(data) })).toBe(true);
      await expect(count).toHaveText(zh ? '用过 1 个，没有评分' : '1 used, without a score');
      await expect(line.locator('button:visible')).toHaveText('+1');
      await line.getByRole('button', { name: '+1' }).click();
      const extra = page.locator('.te-lower [data-act="extra:0"]');
      await expect(extra.locator('[title]')).toHaveAttribute('title', name);
      await extra.click();
      await expect(page.locator('.te-lower h2')).toHaveText(name);
    });
  }
}

function historyConsentFixture() {
  const data = comparisonFixture(2);
  data.details.recentSessions = [];
  data.history.coverage = 'unavailable';
  data.history.subscriptions = [];
  data.history.providerHistory = [{ tool: data.projection.rows[0].id, availability: 'consent_required' }];
  return withEffortComparisons(data);
}

test('#4059 D1 a subscription waiting for history permission keeps its chart and Settings action in both languages', async ({ page }) => {
  const receive = await openOwnerModels(page, historyConsentFixture());
  const chart = page.locator('svg[data-role=te-effort-map]');
  const settings = page.locator('[data-role=te-screen] [data-act=subscriptions]');
  await page.locator('[data-act=page3]').press('Enter');
  await page.locator('[data-act="0"]').press('Enter');
  for (const locale of ['en', 'zh-CN']) {
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    for (const view of ['ladder', 'wireframe']) {
      await expect(chart).toHaveAttribute('data-view', view);
      await expectChartScale(chart, 164);
      await expect(chart.getByRole('button')).toHaveCount(4);
      expect(await chart.getByRole('button').evaluateAll(nodes => nodes.map(node => node.dataset.modelId).sort()))
        .toEqual(['comparison-0', 'comparison-2', 'comparison-4', 'comparison-6']);
      await expect(settings).toHaveText(locale === 'en' ? 'Subscriptions' : '订阅管理');
      await expect(settings.locator('..').locator('p')).toHaveText(locale === 'en' ? 'Allow local history in Settings' : '请在设置中允许读取本地历史');
      await expect(settings).toBeVisible();
      expect(await settings.evaluate(button => {
        const line = button.parentElement.getBoundingClientRect();
        const chart = document.querySelector('svg.te-effort-map').getBoundingClientRect();
        const glass = button.closest('.te-screen').getBoundingClientRect();
        return line.top >= chart.bottom && line.right <= glass.right - 4 && line.bottom <= glass.bottom - 4;
      })).toBe(true);
      // The keyboard reaches it from the chart.
      await page.locator('[data-role=te-model-point][tabindex="0"]').focus();
      await page.keyboard.press('Tab');
      await expect(settings).toBeFocused();
      await settings.click();
      await expect(chart).toHaveAttribute('data-view', view);
      await page.locator('[data-act=page3]').press('Enter');
    }
  }
});

test('#4059 D2 Tab reaches the first plotted model when the unlisted key is lit', async ({ page }) => {
  await openOwnerModels(page, teEdgeFixture('models-unlisted'), 'day', 'today');
  const models = page.locator('[data-act=page3]');
  await models.press('Enter');
  await page.locator('[data-act=model1]').press('Enter');
  await expect(page.locator('.te-lower .te-unlisted')).toBeVisible();
  await models.press('Enter');
  const chart = page.locator('svg[data-view=wireframe]');
  const buttons = chart.getByRole('button');
  await expect(chart.locator('[tabindex="0"]')).toHaveCount(1);
  await page.locator('[data-act=alerts]').focus();
  await page.keyboard.press('Tab');
  await expect(buttons.first()).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const next = chart.locator('[role=button]:focus');
  await expect(next).not.toHaveAttribute('data-model-id', await buttons.first().getAttribute('data-model-id'));
  const id = await next.getAttribute('data-model-id');
  await page.keyboard.press('Enter');
  await expect(chart.locator(`[data-model-id="${id}"]`)).toHaveAttribute('aria-pressed', 'true');
});

test('#4059 in 3D the focus stays in the chart when its model leaves', async ({ page }) => {
  const receive = await openOwnerModels(page, comparisonFixture(5));
  const models = page.locator('[data-act=page3]');
  await models.press('Enter');
  await models.press('Enter');
  const chart = page.locator('svg[data-view=wireframe]');
  const last = chart.locator('[data-model-id=comparison-4]');
  await last.focus();
  await expect(last).toBeFocused();
  const rest = comparisonFixture(5);
  rest.details.recentSessions.pop();
  rest.details.publishedModels = rest.details.publishedModels.filter(model => model.id !== 'comparison-4');
  for (const entry of rest.details.subscriptions) entry.reportedModels = entry.reportedModels.filter(id => id !== 'comparison-4');
  expect(await receive('display', { data: withEffortComparisons(rest) })).toBe(true);
  await expect(last).toHaveCount(0);
  const focused = chart.locator('[role=button]:focus');
  await expect(focused).toHaveCount(1);
  const id = await focused.getAttribute('data-model-id');
  await page.keyboard.press('ArrowRight');
  await expect(focused).not.toHaveAttribute('data-model-id', id);
});

test('#4059 D3 pressing the nose of a rocket chooses its model and pressing again clears it', async ({ page }) => {
  await openOwnerModels(page, comparisonFixture(5));
  const models = page.locator('[data-act=page3]');
  await models.press('Enter');
  await models.press('Enter');
  const chart = page.locator('svg[data-view=wireframe]');
  const other = chart.locator('[data-model-id=comparison-2]');
  const pressNose = async rocket => {
    await still(page);
    const nose = await rocket.evaluate(node => {
      const box = node.getBoundingClientRect();
      const x = box.left + box.width / 2, y = box.top + 1;
      const nearby = [...node.closest('svg').querySelectorAll('[data-model-id=comparison-2] text')].filter(text => {
        const { left, right, top, bottom } = text.getBoundingClientRect();
        return Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom)) <= 12;
      });
      return { x, y, hit: document.elementFromPoint(x, y)?.closest('.te-rocket') === node,
        nearby: nearby.map(text => text.textContent) };
    });
    expect(nose.hit, JSON.stringify(nose)).toBe(true);
    if (await rocket.evaluate(node => node.classList.contains('of-secondary'))) expect(nose.nearby).toEqual([]);
    await page.mouse.click(nose.x, nose.y);
  };
  await pressNose(chart.locator('.te-rocket.of-secondary').nth(1));
  await expect(other).toHaveAttribute('aria-pressed', 'true');
  await pressNose(chart.locator('.te-rocket.of-focus'));
  await expect(chart.locator('[aria-pressed=true]')).toHaveCount(0);
});

test('#4059 D4 the 3D name and both hints fit the glass in English and Chinese', async ({ page }) => {
  const { data } = ownerModels();
  data.details.recentSessions[0].effort = 'low';
  const receive = await openOwnerModels(page, withEffortComparisons(data));
  const models = page.locator('[data-act=page3]');
  await models.press('Enter');
  await models.press('Enter');
  for (const locale of ['en', 'zh-CN']) {
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    await still(page);
    const head = page.locator('.te-compare-head');
    await expect(head.locator('.te-compare-name')).toHaveText('Luna 6');
    await expect(head.locator('.te-badge')).toContainText('L');
    await expect(head.locator('[data-role=te-3d-hint]')).toBeVisible();
    expect(await head.evaluate(node => {
      const edge = node.closest('.te-screen').getBoundingClientRect().left + 4 + 442;
      return [...node.children].filter(child => child.scrollWidth > child.clientWidth + 1 ||
        child.getBoundingClientRect().right > edge + .5).map(child => ({
        text: child.textContent, width: child.clientWidth, needed: child.scrollWidth, excess: child.getBoundingClientRect().right - edge,
      }));
    }), locale).toEqual([]);
  }
});

test('#4059 the current low speed marker stays inside the right text edge in both languages', async ({ page }) => {
  const { data } = ownerModels();
  data.details.recentSessions[0].effort = 'low';
  const receive = await openOwnerModels(page, withEffortComparisons(data));
  await page.locator('[data-act=page3]').press('Enter');
  await page.locator('[data-act=page3]').press('Enter');
  for (const locale of ['en', 'zh-CN']) {
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    await still(page);
    const mark = page.locator('[data-role=comparison-now]').last();
    await expect(mark).toHaveText(locale === 'en' ? 'now L' : '当前 L');
    expect(await mark.evaluate(node => node.getBoundingClientRect().right -
      node.closest('.te-screen').getBoundingClientRect().left), locale).toBeLessThanOrEqual(446.5);
  }
});

test('#4059 in 3D arrows walk the models and Return chooses or leaves the focused one', async ({ page }) => {
  await openOwnerModels(page, comparisonFixture(2));
  const models = page.locator('[data-act=page3]');
  await models.press('Enter');
  await models.press('Enter');
  const chart = page.locator('[data-role=te-effort-map]');
  const first = chart.getByRole('button', { name: /^Model 1 ·/ });
  const second = chart.getByRole('button', { name: /^Model 2 ·/ });
  await expect(first).toHaveAttribute('aria-pressed', 'true');
  await first.press('ArrowRight');
  await expect(second).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(second).toBeFocused();
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-act=model1]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-role=te-dot]')).toHaveAttribute('aria-label', /^Model 2 /);
  await expect(page.locator('.te-compare-name')).toHaveText('Model 2');
  await expect(page.locator('[data-role=te-dial]')).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(chart.locator('[aria-pressed=true]')).toHaveCount(0);
  await expect(page.locator('[data-role=te-model-key][aria-pressed=true]')).toHaveCount(0);
  await expect(chart.locator('g.focus')).toHaveCount(0);
  await expect(chart.locator('g.secondary').first()).toHaveCSS('opacity', '1');
  await expect(page.locator('[data-role=te-dial]')).toBeDisabled();
  await expect(page.locator('[data-role=te-3d-hint]')).toHaveText('Press a name to single it out');
  await models.press('Enter');
  await expect(chart.locator('g.lit')).toHaveCount(1);
});

test('#4059 in 3D name and point presses win over empty space, and a drag keeps the choice', async ({ page }) => {
  await openOwnerModels(page, comparisonFixture(2));
  const models = page.locator('[data-act=page3]');
  await models.press('Enter');
  await models.press('Enter');
  const chart = page.locator('[data-role=te-effort-map]');
  const second = chart.locator('[data-model-id=comparison-1]');
  await still(page);
  // WebKit's locator box for SVG text is the drawing's corner. Measure the text in the page.
  const name = await second.locator('.model-name').evaluate(node => node.getBoundingClientRect().toJSON());
  await page.mouse.click(name.x + name.width / 2, name.y + name.height / 2);
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-role=te-3d-hint]')).toHaveText('Empty area = all');
  await still(page);
  const point = await second.locator('circle').first().evaluate(node => node.getBoundingClientRect().toJSON());
  const x = point.x + point.width / 2, y = point.y + point.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 30, y);
  await page.mouse.move(x, y);
  await page.mouse.up();
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.click(x, y);
  await expect(chart.locator('[aria-pressed=true]')).toHaveCount(0);
  await still(page);
  const resting = await second.locator('.te-pole').evaluate(node => node.getBoundingClientRect().toJSON());
  await page.mouse.click(resting.x + resting.width / 2 + 10, resting.y);
  await expect(second).toHaveAttribute('aria-pressed', 'true');
  await chart.click({ position: { x: 5, y: 5 } });
  await expect(chart.locator('[aria-pressed=true]')).toHaveCount(0);
});

// #4159: a drag of the 3D chart let go below it gets no click, so no click ends its record.
test('#4159 a drag of the 3D chart let go over the lower display leaves the next press on Subscriptions to work', async ({ page }) => {
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
    addEventListener('pointerdown', event => { window.pressedPointer = event.pointerId; }, { capture: true });
  });
  await openOwnerModels(page, historyConsentFixture());
  const chart = page.locator('svg[data-role=te-effort-map]');
  const settings = page.locator('[data-role=te-screen] [data-act=subscriptions]');
  await page.locator('[data-act=page3]').press('Enter');
  await page.locator('[data-act="0"]').press('Enter');
  await page.locator('[data-act=page3]').press('Enter');
  await expect(chart).toHaveAttribute('data-view', 'wireframe');
  await still(page);
  const opened = () => page.evaluate(() => window.sent.filter(message => String(message.action).startsWith('openSettings')).length);
  const box = await chart.boundingBox(), lower = await page.locator('.te-lower').boundingBox();
  const drag = async () => {
    await page.mouse.move(box.x + 5, box.y + 5);
    await page.mouse.down();
    await page.mouse.move(lower.x + lower.width / 2, lower.y + lower.height / 2, { steps: 4 });
  };
  await drag();
  await page.mouse.up();
  expect(await opened()).toBe(0);
  await settings.click();
  await expect.poll(opened).toBe(1);
  // A drag the system takes over has no click either: its cancel ends the record, before any new press.
  await drag();
  await chart.evaluate(svg => svg.dispatchEvent(new PointerEvent('pointercancel', { pointerId: window.pressedPointer, bubbles: true })));
  await page.mouse.up();
  expect(await settings.evaluate(button => {
    let passed = false;
    button.closest('.te-screen').addEventListener('click', () => { passed = true; }, { once: true });
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    return passed;
  })).toBe(true);
});

test('#3217: in All, a tool whose history is not read has no model called unused', async ({ page }) => {
  // One used model, of the tool whose history was read; every other model of the second tool is of unknown use.
  const data = comparisonFixture(1);
  data.history.subscriptions.pop();
  await openOwnerModels(page, data, 'day');
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const chart = page.locator('[data-role=te-effort-map]');
  const unread = data.details.subscriptions[1].reportedModels.map(id => data.details.publishedModels.find(model => model.id === id).name);
  await expect(chart.locator('.unused-model').first()).toBeAttached();
  const points = await chart.locator('circle').evaluateAll(nodes => nodes.map(node => {
    const title = node.parentElement.querySelector('title').textContent;
    return { model: title.split(' · ')[0], title, mark: node.classList[0], dashes: getComputedStyle(node).strokeDasharray };
  }));
  const theirs = points.filter(point => unread.includes(point.model));
  expect(theirs.length).toBeGreaterThan(0);
  expect(theirs.filter(point => point.title.includes('Unused'))).toEqual([]);
  // Their points are broken rings; a whole ring stays the mark of a model the read tool did not use.
  expect(theirs.filter(point => point.mark !== 'unknown-model' || point.dashes === 'none')).toEqual([]);
  const idle = points.filter(point => point.title.includes('Unused'));
  expect(idle.length).toBeGreaterThan(0);
  expect(idle.filter(point => point.mark !== 'unused-model' || point.dashes !== 'none')).toEqual([]);
  await expect(page.locator('[data-role=te-entry-note]')).toHaveText('○ not used');
});

test('#3295: the More models list is reached and walked with the keyboard, beside the chart', async ({ page }) => {
  await openOwnerModels(page, comparisonFixture(9), 'day');
  await page.locator('[data-act=page3]').press('Enter');
  await page.locator('[data-act=model3]').press('Enter');
  const extra = index => page.locator('[data-act="extra:' + index + '"]');
  await expect(extra(5)).toBeVisible();
  const point = page.locator('[data-role=te-model-point][tabindex="0"]');
  await point.focus();
  // One Tab stop each for the chart and the list; the arrows, Home and End walk inside the list.
  await expect(page.locator('[data-act^="extra:"][tabindex="0"]')).toHaveCount(1);
  await extra(0).focus();
  for (const [key, index] of [['ArrowDown', 1], ['ArrowUp', 0], ['End', 5], ['ArrowDown', 5], ['Home', 0], ['End', 5]]) {
    await page.keyboard.press(key);
    await expect(extra(index)).toBeFocused();
    await expect(page.locator('[data-act^="extra:"][tabindex="0"]')).toHaveCount(1);
  }
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-role=te-effort-map] g.lit .model-name')).toHaveText('Model 9');
});

test('model comparison: nine used and six unused cap the reference points and keep the ninth selectable', async ({ page }) => {
  const data = comparisonFixture(9);
  const outsideRoster = data.details.publishedModels.at(-1);
  outsideRoster.efforts.find(effort => effort.star).ability = 1;
  for (const subscription of data.details.subscriptions) {
    subscription.reportedModels = subscription.reportedModels.filter(model => model !== outsideRoster.id);
  }
  const receive = await openOwnerModels(page, data, 'night');
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  const chart = page.locator('[data-role=te-effort-map]');
  await expect(chart.locator('g.focus, g.secondary > polyline:not(.te-label-leader)')).toHaveCount(0);
  // Every used model has its point; only the names stop at eight.
  await expect(chart.locator('.used-model, [data-role=te-selected-used-point]')).toHaveCount(9);
  await expect(chart.locator('.model-name')).toHaveCount(8);
  await expect(chart.locator('.unused-model')).toHaveCount(0);
  await expect(page.locator('[data-role=te-model-count]')).toHaveText('9 models');
  await page.getByRole('button', { name: 'More +6', exact: true }).click();
  await page.locator('[data-act="extra:5"]').click();
  await expect(chart.locator('g.lit .model-name')).toHaveText('Model 9');
  await expect(chart.locator('[data-role=te-selected-cross] polyline')).toHaveCount(2);
  await expect(chart.locator('.used-model')).toHaveCount(9);
  await expect(chart.locator('.model-name')).toHaveCount(8);
  // Model 8 is the strongest cheaper beside the ninth: an answer keeps its name, and a less used one gives it up.
  await expect(chart.locator('g.answer .model-name').filter({ hasText: 'Model 8' })).toHaveCount(1);
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN', theme: 'day', reduceMotion: true })).toBe(true);
  // With the ninth lit, its stronger answer is a ring beside the nine: the count says what it counts.
  await expect(page.locator('[data-role=te-model-count]')).toHaveText('用过 9 个');
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN', theme: 'day', reduceMotion: true, showAllModels: true })).toBe(true);
  await expect(chart.locator('.used-model, [data-role=te-selected-used-point]')).toHaveCount(9);
  // Five that a read tool offers and did not use; the one no tool offers is of unknown use, as other tool rows of this
  // feed have no history read (#3217).
  await expect(chart.locator('.unused-model')).toHaveCount(5);
  await expect(chart.locator('.unknown-model')).toHaveCount(1);
  await expect(chart.locator('[data-role=te-model-point]').filter({ hasText: outsideRoster.name }).locator('.unknown-model')).toHaveCount(1);
  await expect(chart.locator('[data-role=te-model-point]').filter({ hasText: outsideRoster.name })).toHaveCount(1);
  await expect(page.locator('[data-role=te-model-count]')).toHaveText('用过 9 个');
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN', theme: 'day', reduceMotion: true, showAllModels: false })).toBe(true);
  await expect(chart.locator('.used-model')).toHaveCount(9);
  // The one ring is the answer "cheapest stronger", drawn although the used ones leave no place (#2855).
  await expect(chart.locator('.unused-model')).toHaveCount(1);
  await expect(chart.locator('g.answer .unused-model')).toHaveCount(1);
});

test('model comparison: five used and six unused fill three rings and keep the selected ring across pages', async ({ page }) => {
  await openOwnerModels(page, comparisonFixture(5), 'day');
  const models = page.locator('[data-act=page3]');
  await models.press('Enter');
  const chart = page.locator('[data-role=te-effort-map]');
  const rings = chart.locator('.unused-model');
  await expect(chart.locator('.used-model, [data-role=te-selected-used-point]')).toHaveCount(5);
  await expect(rings).toHaveCount(3);
  await expect(page.locator('[data-role=te-model-count]')).toHaveCount(0);
  // Which models are rings and where they stand, in no particular drawing order.
  const places = () => rings.evaluateAll(nodes => nodes.map(node => [node.parentElement.querySelector('title').textContent.split(' · ')[0],
    node.getAttribute('cx'), node.getAttribute('cy')].join(' ')).sort());
  const before = await places();
  const [picked] = (await rings.first().evaluate(node => node.parentElement.querySelector('title').textContent)).split(' · ');
  await rings.first().click();
  await expect(chart.locator('g.lit')).toHaveCount(1);
  await expect(chart.locator('[data-role=te-selected-model-ring]')).toHaveCount(1);
  await expect(chart.locator('[data-role=te-selected-model-ring][tabindex]')).toHaveCount(0);
  expect((await places()).map(place => place.split(' ').slice(0, 2).join(' ')))
    .toEqual(before.map(place => place.split(' ').slice(0, 2).join(' ')));
  await page.locator('[data-act=page1]').press('Enter');
  await models.press('Enter');
  await expect(chart.locator('g.lit .model-name')).toContainText(picked);
});

test('model comparison: a selected unused ring reads like a used model and its knob rests on ★ and turns', async ({ page }) => {
  await openOwnerModels(page, comparisonFixture(5), 'day');
  const models = page.locator('[data-act=page3]');
  await models.press('Enter');
  const chart = page.locator('[data-role=te-effort-map]');
  const badge = page.locator('.te-compare-head .te-badge');
  const values = page.locator('[data-role=comparison-value]');
  const face = page.locator('.te-dial-face');
  // The selected model is drawn as the white line, not as a point, so the points before and after differ by that one model.
  const costs = async () => new Map((await chart.locator('[data-role=te-model-point]').evaluateAll(nodes =>
    nodes.map(node => [node.getAttribute('aria-label').split(' · ')[0], Number(node.dataset.cost)]))));
  const sameCosts = (left, right) => {
    const shared = [...left.keys()].filter(id => right.has(id));
    expect(shared.length).toBeGreaterThan(3);
    for (const id of shared) expect(right.get(id), id).toBe(left.get(id));
    const byCost = map => shared.sort((x, y) => map.get(x) - map.get(y));
    assertChartOrder(byCost(right).map(id => ({ id, pos: right.get(id) })), byCost(left), 'cost order of the points after selecting a ring');
  };
  const before = await costs();
  const settled = async () => {
    await expect(page.locator('[data-role=te-verdict]')).toBeVisible();
    expect(await face.evaluate(node => node.style.getPropertyValue('--te-detent'))).toBe('-60deg');
    const release = await holdCurrentLevel(page);
    await expect(page.locator('.te-compare-name')).toHaveText('Model 11');
    await expect(badge).toHaveText('★M');
    await expect(badge).not.toContainText(/Now|Current/i);
    await expect(values).toHaveText(['±0%', '×1.0', '×1.0']);
    await expect(page.locator('.te-comparison .te-bar')).toHaveCount(3);
    await expect(page.locator('.te-comparison .te-bar i.lit')).not.toHaveCount(0);
    await expect(page.locator('.te-comparison .te-bar i.needle')).toHaveCount(3);
    for (const bar of await page.locator('.te-comparison .te-bar').all()) expect(await bar.locator('i.lit').count()).toBeGreaterThan(0);
    await expect(page.locator('.te-comparison [data-role=comparison-now]')).toHaveText(['Recommended ★M', 'Recommended ★M', 'Recommended ★M']);
    await release();
  };
  // The fixture lists no ladder for Model 11 in a scope, as for any model nobody used: only the engine's fallback ladder.
  await chart.locator('.unused-model').first().click();
  await expect(chart.locator('[data-role=te-selected-model-ring]')).toHaveCount(1);
  await settled();
  // Turning the knob previews the next tier with the engine's own step.
  await page.getByRole('button', { name: 'Effort preview' }).press('ArrowRight');
  await expect(badge).toHaveText('Preview H');
  await expect(values).not.toHaveText(['±0%', '×1.0', '×1.0']);
  expect(await face.evaluate(node => node.style.getPropertyValue('--te-detent'))).toBe('0deg');
  await page.getByRole('button', { name: 'Effort preview' }).press('ArrowLeft');
  await settled();
  sameCosts(before, await costs());
  // The page round trip keeps the plate and the numbers; selecting changed neither the points nor their cost order.
  await page.locator('[data-act=page1]').press('Enter');
  await models.press('Enter');
  await settled();
  sameCosts(before, await costs());
});

test('model comparison: Enter on a ring and More select an unused model the same way', async ({ page }) => {
  await openOwnerModels(page, comparisonFixture(5), 'day');
  await page.locator('[data-act=page3]').press('Enter');
  const badge = page.locator('.te-compare-head .te-badge');
  const values = page.locator('[data-role=comparison-value]');
  const ring = page.getByRole('button', { name: /^Model 11 · Unused/ });
  await ring.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-role=te-effort-map] [data-role=te-selected-model-ring]')).toHaveAttribute('aria-label', /^Model 11 · Unused/);
  await expect(page.locator('[data-role=te-verdict]')).toBeVisible();
  await holdCurrentLevel(page);
  await expect(page.locator('.te-compare-name')).toHaveText('Model 11');
  await expect(badge).toHaveText('★M');
  await expect(values).toHaveText(['±0%', '×1.0', '×1.0']);
});

// Advance the real, element-scoped animations deterministically without waiting for WebKit frames.
async function pauseComparisonDelays(page) {
  await page.locator('.te-top').evaluate(node => {
    const animate = node.animate;
    node.animate = function (keyframes, options) {
      const animation = animate.call(this, keyframes, options);
      if (keyframes.length === 0 && [350, 3000].includes(options.duration)) {
        animation.pause();
        animation.currentTime = 0;
      }
      return animation;
    };
  });
}

async function advanceComparisonDelay(page, duration, elapsed = duration) {
  await page.locator('.te-top').evaluate((node, { duration, elapsed }) => {
    const animation = node.getAnimations().find(entry =>
      entry.playState !== 'finished' && entry.effect.getTiming().duration === duration);
    if (!animation) throw Error(`Expected the ${duration} ms comparison delay`);
    if (elapsed < duration) {
      animation.currentTime = elapsed;
    } else {
      animation.finish();
      // A paused WebKit page can defer the native finish event until it renders again.
      animation.dispatchEvent(new Event('finish'));
    }
  }, { duration, elapsed });
}

test('#4062 the count and overflow open Models from Alerts', async ({ page }) => {
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  const data = teEdgeFixture('models-undrawn-overflow');
  const row = data.projection.rows[0], account = row.accounts[0], id = 'a'.repeat(32);
  const weekly = account.windows.find(window => window.role === 'weekly');
  weekly.remainingPercent = 8;
  data.subscriptions[0].accounts[0].account = structuredClone(account);
  data.projection.unread.records.push({ id, source: row.id, subscriptionRef: account.subscriptionRef, windowId: weekly.id,
    severity: 'critical', expiresAt: weekly.validUntil });
  await openOwnerModels(page, data);
  await page.locator('[data-act=page3]').press('Enter');
  const alerts = page.locator('[data-role=te-reminder-list]');
  const list = page.locator('.te-lower');
  const read = () => page.evaluate(() => globalThis.sent.filter(message => message.action === 'unreadAck').map(message => message.ids));
  let presses = 0;
  for (const link of [page.locator('[data-role=te-model-count]'), page.locator('[data-role=te-undrawn] [data-act=chart-more]')]) {
    await page.keyboard.press('l');
    await expect(alerts).toHaveCount(1);
    await link.click();
    await expect(alerts).toHaveCount(0);
    // #4206: this press ends the list like every other, so what it showed is read.
    presses += 1;
    await expect.poll(read).toEqual(Array(presses).fill([id]));
    await expect(list.locator('h2')).toHaveText('Models');
    await expect(list.locator('[data-act^="extra:"]')).toHaveCount(9);
    await page.keyboard.press('Escape');
  }
});

test('model comparison: a point under Alerts starts no comparison on hover and is selected by a click', async ({ page }) => {
  await openOwnerModels(page, comparisonFixture(5));
  await page.locator('[data-act=page3]').press('Enter');
  await pauseComparisonDelays(page);
  const alerts = page.locator('[data-role=te-reminder-list]');
  const point = page.getByRole('button', { name: /^Model 2 · Used/ }).locator('circle');
  // The entry view names no model under the chart: the lit key says which one is chosen.
  const name = page.locator('[data-role=te-model-key][aria-pressed=true]');
  await page.keyboard.press('l');
  await expect(alerts).toHaveCount(1);
  await point.hover({ force: true });
  await advanceComparisonDelay(page, 350);
  await page.keyboard.press('Escape');
  await expect(alerts).toHaveCount(0);
  await expect(page.locator('[data-role=te-model-comparison]')).toHaveCount(0);
  await expect(name).toContainText('Model 1');

  await page.keyboard.press('l');
  await expect(alerts).toHaveCount(1);
  await point.click({ force: true });
  await expect(alerts).toHaveCount(0);
  await expect(page.locator('[data-role=te-model-comparison]')).toHaveCount(0);
  await expect(name).toContainText('Model 2');
});

test('model comparison: hover dwell and focus retain all bars and fade after leaving', async ({ page }) => {
  const receive = await openOwnerModels(page, comparisonFixture(5));
  await page.locator('[data-act=page3]').press('Enter');
  expect(await receive('appearance', { ...appearance, reduceMotion: false })).toBe(true);
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  await pauseComparisonDelays(page);
  const lower = page.locator('.te-lower');
  await lower.evaluate(node => {
    const animate = node.animate;
    node.animate = function (keyframes, options) {
      if (options.duration === 90) this.dataset.testFade = String(options.duration);
      return animate.call(this, keyframes, options);
    };
  });
  const temporary = lower.locator('[data-role=te-model-comparison]');
  const used = page.locator('[data-role=te-model-point] .used-model').first();
  const ring = page.locator('[data-role=te-model-point]:has(.unused-model)').first();
  const assertBars = async () => {
    expect(await lower.locator('.te-comparison .te-bar').evaluateAll(bars => bars.map(bar => bar.children.length))).toEqual([12, 12, 12]);
    await expect(lower.locator('.te-comparison .te-bar .needle')).toHaveCount(3);
  };

  await used.hover({ force: true });
  await advanceComparisonDelay(page, 350, 300);
  expect(await temporary.count()).toBe(0);
  await advanceComparisonDelay(page, 350);
  await expect(temporary).toBeVisible();
  await assertBars();
  await expect(temporary).not.toContainText('not used');
  await page.clock.runFor(5000);
  expect(await page.locator('.te-top').evaluate(node => node.getAnimations().some(
    animation => animation.effect.getTiming().duration === 3000))).toBe(false);
  await expect(temporary).toBeVisible();
  await page.mouse.move(0, 0);
  await advanceComparisonDelay(page, 3000, 2999);
  await expect(temporary).toBeVisible();
  await advanceComparisonDelay(page, 3000);
  await expect(temporary).toHaveCount(0);
  await expect(lower).toHaveAttribute('data-test-fade', '90');
  await lower.evaluate(node => delete node.dataset.testFade);

  await ring.focus();
  await expect(temporary).toContainText('· not used');
  await assertBars();
  await page.clock.runFor(5000);
  expect(await page.locator('.te-top').evaluate(node => node.getAnimations().some(
    animation => animation.effect.getTiming().duration === 3000))).toBe(false);
  await expect(temporary).toBeVisible();
  await page.locator('[data-act=page3]').focus();
  await advanceComparisonDelay(page, 3000, 2999);
  await expect(temporary).toBeVisible();
  await advanceComparisonDelay(page, 3000);
  await expect(temporary).toHaveCount(0);
  await expect(lower).toHaveAttribute('data-test-fade', '90');
});

test('model comparison: pointer re-entry cancels restore and the next leave starts a fresh delay', async ({ page }) => {
  await openOwnerModels(page, comparisonFixture(5));
  await page.locator('[data-act=page3]').press('Enter');
  await pauseComparisonDelays(page);
  const name = page.locator('.te-compare-name');
  const first = page.getByRole('button', { name: /^Model 2 · Used/ }).locator('circle');
  const second = page.getByRole('button', { name: /^Model 3 · Used/ }).locator('circle');
  const delays = () => page.locator('.te-top').evaluate(node => node.getAnimations().filter(animation =>
    animation.playState !== 'finished').map(animation => [animation.effect.getTiming().duration, animation.currentTime]));

  await first.hover({ force: true });
  await advanceComparisonDelay(page, 350);
  await expect(name).toHaveText('Model 2');
  await page.mouse.move(0, 0);
  await advanceComparisonDelay(page, 3000, 2900);
  await first.hover({ force: true });
  expect(await delays()).toEqual([[350, 0]]);
  await advanceComparisonDelay(page, 350, 100);
  await expect(name).toHaveText('Model 2');
  await page.mouse.move(0, 0);
  expect(await delays()).toEqual([[3000, 0]]);
  await advanceComparisonDelay(page, 3000, 2999);
  await expect(name).toHaveText('Model 2');
  await advanceComparisonDelay(page, 3000);
  await expect(page.locator('[data-role=te-verdict]')).toBeVisible();

  await first.hover({ force: true });
  await advanceComparisonDelay(page, 350);
  await page.mouse.move(0, 0);
  await advanceComparisonDelay(page, 3000, 2900);
  await second.hover({ force: true });
  expect(await delays()).toEqual([[350, 0]]);
  await advanceComparisonDelay(page, 350, 349);
  await expect(name).toHaveText('Model 2');
  await advanceComparisonDelay(page, 350);
  await expect(name).toHaveText('Model 3');
});

test('#3295 glass keys reach and select a Models chart point', async ({ page }) => {
  await openOwnerModels(page, comparisonFixture(5));
  await page.locator('[data-act=page3]').press('Enter');
  await page.locator('.te-screen').press('ArrowDown');
  const point = page.locator('[data-role=te-model-point]:focus');
  await expect(point).toHaveCount(1);
  await page.keyboard.press('ArrowRight');
  const name = (await point.getAttribute('aria-label')).split(' · ')[0];
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-role=te-lit-model]')).toHaveAccessibleName(new RegExp('^' + name + ' ·'));
});

test('model comparison: one Tab stop walks every point in cost order and reverses', async ({ page }) => {
  await openOwnerModels(page, comparisonFixture(5));
  await page.locator('[data-act=page3]').press('Enter');
  const points = page.locator('[data-role=te-model-point]');
  const tabStop = page.locator('[data-role=te-model-point][tabindex="0"]');
  const costs = (await points.evaluateAll(nodes => nodes.map(node => Number(node.dataset.cost)))).sort((a, b) => a - b);
  expect(costs).toHaveLength(7);
  await expect(tabStop).toHaveCount(1);
  await tabStop.focus();
  for (const cost of costs) {
    await expect(tabStop).toBeFocused();
    await expect(tabStop).toHaveAttribute('data-cost', String(cost));
    if (cost !== costs.at(-1)) await page.keyboard.press('ArrowRight');
  }
  for (const cost of costs.slice(0, -1).reverse()) {
    await page.keyboard.press('ArrowLeft');
    await expect(tabStop).toBeFocused();
    await expect(tabStop).toHaveAttribute('data-cost', String(cost));
  }
});

test('model comparison: hover and focus temporarily take precedence over an effort preview', async ({ page }) => {
  await openOwnerModels(page, comparisonFixture(5));
  const models = page.locator('[data-act=page3]');
  await models.press('Enter');
  await pauseComparisonDelays(page);
  await page.getByRole('button', { name: 'Effort preview' }).press('ArrowRight');
  const badge = page.locator('.te-compare-head .te-badge');
  const name = page.locator('.te-compare-name');
  const preview = page.locator('[data-role=te-preview-point]');
  await expect(badge).toHaveText('Preview H');

  await page.getByRole('button', { name: /^Model 2 · Used/ }).locator('circle').hover({ force: true });
  await advanceComparisonDelay(page, 350);
  await expect(name).toHaveText('Model 2');
  await expect(badge).toHaveText('★M');
  await expect(preview).toHaveCount(1);
  await page.mouse.move(0, 0);
  await advanceComparisonDelay(page, 3000);
  await expect(name).toHaveText('Model 1');
  await expect(badge).toHaveText('Preview H');

  await page.getByRole('button', { name: /^Model 11 · Unused/ }).focus();
  await expect(name).toHaveText('Model 11');
  await expect(badge).toHaveText('★M');
  await expect(preview).toHaveCount(1);
  await models.focus();
  await advanceComparisonDelay(page, 3000);
  await expect(name).toHaveText('Model 1');
  await expect(badge).toHaveText('Preview H');
});

test('model comparison: repaint restores surviving focus and releases removed targets', async ({ page }) => {
  const data = comparisonFixture(5);
  const receive = await openOwnerModels(page, data);
  await page.locator('[data-act=page3]').press('Enter');
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(now.getTime() + 1000));
  await pauseComparisonDelays(page);
  const ring = page.getByRole('button', { name: /^Model 11 · Unused/ });
  const name = page.locator('.te-compare-name');
  await ring.focus();
  await expect(name).toHaveText('Model 11');
  const original = await ring.elementHandle();

  data.details.publishedModels.at(-1).efforts.find(effort => effort.star).ability += 1;
  expect(await receive('display', { data })).toBe(true);
  expect(await original.evaluate(node => node.isConnected)).toBe(false);
  await expect(ring).toBeFocused();
  await expect(ring).toHaveAttribute('tabindex', '0');
  await expect(name).toHaveText('Model 11');

  const smaller = comparisonFixture(2);
  expect(await receive('display', { data: smaller })).toBe(true);
  await expect(ring).toHaveCount(0);
  const used = page.getByRole('button', { name: /^Model 2 · Used/ }).locator('circle');
  await used.hover({ force: true });
  await advanceComparisonDelay(page, 350);
  await expect(name).toHaveText('Model 2');

  smaller.details.publishedModels.at(-1).efforts.find(effort => effort.star).ability += 1;
  expect(await receive('display', { data: smaller })).toBe(true);
  await page.mouse.move(0, 0);
  await advanceComparisonDelay(page, 3000);
  await expect(page.locator('[data-role=te-verdict]')).toBeVisible();
});

for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  for (const locale of ['en', 'zh-CN']) {
    test(`TE display visual evidence: Models comparison ${finish} ${locale}`, async ({ page }) => {
      const out = process.env.COCKPIT_TE_VISUAL_OUT;
      test.skip(!out, 'Run in the visual job to collect TE captures.');
      test.setTimeout(120000);
      await mkdir(out, { recursive: true });
      const nine = comparisonFixture(9), five = comparisonFixture(5), close = comparisonFixture(5, true);
      const receive = await openOwnerModels(page, nine, theme);
      await page.clock.install({ time: now });
      await page.clock.pauseAt(new Date(now.getTime() + 1000));
      await pauseComparisonDelays(page);
      expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
      expect(await page.evaluate(() => devicePixelRatio)).toBe(1);
      const models = page.locator('[data-act=page3]');
      const deck = page.locator('[data-role=te-deck]');
      const chart = deck.locator('[data-role=te-effort-map]');
      const temporary = deck.locator('[data-role=te-model-comparison]');
      const used = chart.locator('[data-role=te-model-point] .used-model').first();
      const ring = chart.locator('[data-role=te-model-point]:has(.unused-model)').first();
      const capture = async scenario => {
        await page.evaluate(() => document.fonts.ready);
        await deck.screenshot({ path: join(out, `${scenario}-${finish}-${locale}-1x.png`), scale: 'device', animations: 'disabled' });
      };

      await models.press('Enter');
      await expect(chart.locator('.used-model, [data-role=te-selected-used-point]')).toHaveCount(9);
      await expect(chart.locator('.unused-model')).toHaveCount(0);
      await capture('models-nine-used');
      await deck.locator('[data-act=model3]').press('Enter');
      await deck.locator('[data-act="extra:5"]').press('Enter');
      await expect(chart.locator('.model-name')).toHaveCount(8);
      await expect(chart.locator('g.lit .model-name')).toHaveText('Model 9');
      await capture('models-ninth-selected');

      expect(await receive('display', { data: five })).toBe(true);
      await deck.locator('[data-act=model0]').press('Enter');
      await expect(chart.locator('.unused-model')).toHaveCount(3);
      await capture('models-five-used-rings');
      await used.hover({ force: true });
      await advanceComparisonDelay(page, 350);
      await expect(temporary).toBeVisible();
      await capture('models-compare-hover');
      await page.mouse.move(0, 0);
      await ring.focus();
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowRight');
      await expect(temporary.locator('.te-compare-unused')).toBeVisible();
      await capture('models-compare-ring-focus');
      await ring.locator('circle').click();
      await expect(chart.locator('[data-role=te-selected-model-ring]')).toBeVisible();
      await capture('models-ring-selected');
      await deck.locator('[data-act=model0]').press('Enter');
      await models.press('Enter');
      await expect(chart).toHaveAttribute('data-view', 'wireframe');
      await capture('models-3d');

      await models.press('Enter');
      expect(await receive('display', { data: close })).toBe(true);
      await used.hover({ force: true });
      await advanceComparisonDelay(page, 350);
      await expect(deck.locator('[data-role=comparison-value]').first()).toHaveText(locale === 'en' ? 'Similar' : '接近');
      await capture('models-compare-close');
    });
  }
}

for (const scale of [1, 3]) {
  test(`TE display visual evidence: Models compare fade ${scale}x`, async ({ browser, baseURL }) => {
    const out = process.env.COCKPIT_TE_VISUAL_OUT;
    test.skip(!out, 'Run in the visual job to collect TE captures.');
    test.setTimeout(120000);
    await mkdir(out, { recursive: true });
    const context = await browser.newContext({ baseURL, deviceScaleFactor: scale });
    try {
      const page = await context.newPage();
      const receive = await openOwnerModels(page, comparisonFixture(5));
      await page.locator('[data-act=page3]').press('Enter');
      expect(await receive('appearance', { ...appearance, reduceMotion: false })).toBe(true);
      await page.clock.install({ time: now });
      await page.clock.pauseAt(new Date(now.getTime() + 1000));
      await pauseComparisonDelays(page);
      const lower = page.locator('.te-lower');
      await lower.evaluate(node => {
        const animate = node.animate;
        node.animate = function (keyframes, options) {
          const animation = animate.call(this, keyframes, options);
          if (options.duration === 90) { animation.pause(); animation.currentTime = 0; }
          return animation;
        };
      });
      const deck = page.locator('[data-role=te-deck]');
      const capture = frame => deck.screenshot({ path: join(out, `models-fade-${frame}-${scale}x.png`), scale: 'device' });
      await page.locator('[data-role=te-model-point] .used-model').first().hover({ force: true });
      await advanceComparisonDelay(page, 350);
      const temporary = deck.locator('[data-role=te-model-comparison]');
      await expect(temporary).toBeVisible();
      await page.mouse.move(0, 0);
      await advanceComparisonDelay(page, 3000, 2999);
      await expect(deck.locator('[data-role=te-model-comparison]')).toBeVisible();
      await capture('2999ms');
      await advanceComparisonDelay(page, 3000);
      await expect(temporary).toHaveCount(0);
      for (const frame of [0, 45, 90]) {
        await lower.evaluate((node, time) => {
          const fade = node.getAnimations().find(animation => animation.effect.getTiming().duration === 90);
          if (!fade) throw Error('Expected the 90 ms comparison fade');
          fade.currentTime = time;
        }, frame);
        await capture(`${3000 + frame}ms`);
      }
    } finally {
      await context.close();
    }
  });
}

// A reason must stay beside the figure it explains, within the same column.
async function expectTableReasons(page, scene) {
  const table = page.locator('.te-verdict-answers');
  await expect(table).toBeVisible();
  await table.evaluate(() => document.fonts.ready.then(() => undefined));
  const labels = table.locator('[data-role=te-answer-why]');
  const count = await table.locator('[data-deciding]').count();
  expect(count, scene).toBeGreaterThan(0);
  await expect(labels).toHaveCount(count);
  for (const label of await labels.all()) {
    await expect(label, scene).toBeVisible();
    const bounds = await label.evaluate(node => {
      const cell = node.parentElement;
      const word = node.getBoundingClientRect();
      const figure = cell.querySelector('strong').getBoundingClientRect();
      const box = cell.getBoundingClientRect();
      const next = cell.nextElementSibling?.getBoundingClientRect();
      return { column: [...cell.parentElement.querySelectorAll('.te-entry-figure')].indexOf(cell),
        expected: Number(node.dataset.column), left: word.left - figure.right, right: box.right - word.right,
        top: word.top - box.top, bottom: box.bottom - word.bottom,
        gap: next ? next.left - word.right : 0 };
    });
    const { column, expected, ...distances } = bounds;
    expect(column, scene).toBe(expected);
    for (const distance of Object.values(distances)) expect(distance, scene).toBeGreaterThanOrEqual(0);
  }
}

test('#3998 the outside-tier capture waits for the selected High point, without a preview', async ({ page }) => {
  for (const tier of ['extreme', 'none']) {
    const data = teEdgeFixture('models-' + tier);
    await openEntry(page, entryNamed('all-subscriptions'), 'en', data);
    await expect(page.locator('[data-role=te-base]')).toHaveText('vs Model 1 ★H');
    await expect(page.locator('[data-role=te-preview-point]')).toHaveCount(0);
    const selected = page.locator('[data-role=te-effort-map] [data-role=te-lit-model]');
    await expect(selected).toHaveAttribute('data-cost', '3');
    await expect(selected).toHaveAccessibleName(/^Model 1 ·/);
    await expect(page.locator('[data-role=te-model-point][data-model-id=comparison-0]')).toHaveCount(0);
  }
});

// Exercise the same synthetic wire snapshots and states as the native registry capture.
for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  for (const locale of ['en', 'zh-CN']) {
    test('#3998 comparison captures ' + finish + ' ' + locale, async ({ page }) => {
      const receive = await openOwnerModels(page, teEdgeFixture('models-nine'), theme);
      expect(await receive('appearance', { ...appearance, theme, locale, reduceMotion: true })).toBe(true);
      await page.locator('[data-act=page3]').press('Enter');
      const out = process.env.COCKPIT_TE_VISUAL_OUT;
      const capture = name => page.locator('[data-role=te-deck]').screenshot({
        path: join(out, 'deck-models-' + name + '-' + finish + '-' + (locale === 'en' ? 'en-US' : locale) + '.png'),
        animations: 'disabled',
      });
      for (const [scene, gain, columns, reasons] of [
        ['models-nine', '+50%', 3, 1], ['models-five', '+50%', 3, 1],
        ['models-combined-reasons', '+100%', 3, 3], ['models-wide-gain', '+200%', 3, 1], ['models-no-speed', '+3%', 2, 2],
      ]) {
        expect(await receive('display', { data: teEdgeFixture(scene) })).toBe(true);
        await page.locator('[data-act=model0]').press('Enter');
        await expect(page.locator('[data-role=te-base]')).toHaveText((locale === 'en' ? 'vs ' : '比 ') + 'Model 1 ★M');
        await expect(page.locator('.te-entry-columns > span')).toHaveCount(columns);
        await expect(page.locator('[data-role=te-answer-gain]').first()).toHaveText(gain);
        await expect(page.locator('[data-role=te-answer-why]')).toHaveCount(reasons);
        await expectTableReasons(page, scene);
        if (out) await capture(scene === 'models-five' ? 'five-used-rings' : scene === 'models-nine' ? 'nine-used' : scene.slice(7));
      }
      // The native long-name picture uses the unlisted fixture with its first key selected.
      expect(await receive('display', { data: teEdgeFixture('models-unlisted') })).toBe(true);
      await page.locator('[data-act=model0]').press('Enter');
      await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('aria-label', /Experimental Deep Reasoning 6.2/);
      await expectTableReasons(page, 'long-name');
      const name = page.locator('.te-entry-name .te-name');
      await expect(name).toHaveText('GLM-5.3-Flash');
      const room = await name.evaluate(node => {
        const ink = document.createRange();
        ink.selectNodeContents(node);
        const ability = node.closest('.te-entry-row').querySelector('.te-entry-figure');
        return { spare: node.getBoundingClientRect().right - ink.getBoundingClientRect().right,
          gap: ability.getBoundingClientRect().left - node.getBoundingClientRect().right };
      });
      expect(room.spare).toBeGreaterThanOrEqual(0);
      expect(room.gap).toBeGreaterThan(0);
      if (out) await capture('long-name');
    });
    test(`2525 Models capture fixtures ${finish} ${locale}`, async ({ page }) => {
      const receive = await openOwnerModels(page, teEdgeFixture('models-nine'), theme);
      expect(await receive('appearance', { ...appearance, theme, locale, reduceMotion: true })).toBe(true);
      const models = page.locator('[data-act=page3]');
      const chart = page.locator('[data-role=te-effort-map]');
      const temporary = page.locator('[data-role=te-model-comparison]');
      // The SVG group's box includes its label; hover the painted point itself.
      const used = chart.locator('[data-role=te-model-point] .used-model').first();
      const ring = chart.locator('[data-role=te-model-point]:has(.unused-model)').first();
      const more = page.locator('[data-act=model3]');
      await models.press('Enter');
      await expect(chart.locator('.used-model, [data-role=te-selected-used-point]')).toHaveCount(9);
      await expect(chart.locator('.unused-model')).toHaveCount(0);
      await more.press('Enter');
      await expect(page.locator('[data-act="extra:5"]')).toHaveText('Model 9');
      await page.locator('[data-act="extra:5"]').press('Enter');
      await expect(chart.locator('g.lit .model-name')).toContainText('Model 9');
      expect(await receive('appearance', { ...appearance, theme, locale, reduceMotion: true, showAllModels: true })).toBe(true);
      await expect(chart.locator('.used-model, [data-role=te-selected-used-point]')).toHaveCount(9);
      await expect(chart.locator('.unused-model')).toHaveCount(6);
      await expect(chart.locator('[data-model-id=comparison-14]')).toHaveCount(1);
      expect(await receive('appearance', { ...appearance, theme, locale, reduceMotion: true, showAllModels: false })).toBe(true);
      await expect(chart.locator('.unused-model')).toHaveCount(1);
      await expect(chart.locator('g.answer .unused-model')).toHaveCount(1);
      await page.locator('[data-act=model0]').press('Enter');
      expect(await receive('display', { data: teEdgeFixture('models-five') })).toBe(true);
      await expect(chart.locator('.used-model, [data-role=te-selected-used-point]')).toHaveCount(5);
      await expect(chart.locator('.unused-model')).toHaveCount(3);
      await page.locator('[data-role=te-dial]').press('End');
      const badge = page.locator('.te-compare-head .te-badge');
      await expect(badge).toContainText('MAX');
      if (locale === 'en') await expect(page.locator('.te-compare-head small')).toHaveText('compare only, nothing changes');
      await pauseComparisonDelays(page);
      // At MAX the preview marker can cover the first peer. Hover a visible peer farther along the chart.
      await chart.locator('[data-role=te-model-point] .used-model').last().hover();
      await advanceComparisonDelay(page, 350);
      await expect(temporary).toBeVisible();
      await expect(page.locator('[data-role=comparison-now]')).toHaveCount(3);
      await page.mouse.move(0, 0);
      await advanceComparisonDelay(page, 3000);
      await expect(temporary).toHaveCount(0);
      await expect(badge).toContainText('MAX');
      await page.locator('[data-act=model0]').press('Enter');
      await used.hover();
      await advanceComparisonDelay(page, 350);
      await expect(temporary).toBeVisible();
      await page.mouse.move(0, 0);
      await ring.focus();
      await expect(temporary.locator('.te-compare-unused')).toBeVisible();
      await ring.press('Enter');
      await expect(chart.locator('[data-role=te-selected-model-ring]')).toBeVisible();
      await page.locator('[data-act=model0]').press('Enter');
      await models.press('Enter');
      await expect(chart).toHaveAttribute('data-view', 'wireframe');
      await models.press('Enter');
      expect(await receive('display', { data: teEdgeFixture('models-capped') })).toBe(true);
      await expect(chart.locator('.unused-model')).toHaveCount(0);
      expect(await receive('display', { data: teEdgeFixture('models-close') })).toBe(true);
      await expect(chart.locator('.unused-model')).toHaveCount(3);
      await used.hover();
      await advanceComparisonDelay(page, 350);
      await expect(page.locator('[data-role=comparison-value]').first()).toHaveText(locale === 'en' ? 'Similar' : '接近');
      expect(await receive('display', { data: teEdgeFixture('models-unlisted') })).toBe(true);
      await page.locator('[data-act=model0]').press('Enter');
      await expect(chart).toHaveAttribute('aria-label', /Experimental Deep Reasoning 6.2/);
      await page.locator('[data-act=model1]').press('Enter');
      await expect(page.locator('.te-lower .te-unlisted')).toHaveText(locale === 'en' ? 'Unlisted' : '未收录');
      await expect(page.locator('.te-dot text.note')).toBeVisible();
      await more.press('Enter');
      await expect(page.locator('[data-act^="extra:"] .te-unlisted')).toHaveCount(1);
      await more.press('Enter');
      expect(await receive('display', { data: teEdgeFixture('models-provisional') })).toBe(true);
      await page.locator('[data-act=model0]').press('Enter');
      let release = await holdCurrentLevel(page, 'ArrowLeft');
      await expect(page.locator('.te-comparison')).toContainText(locale === 'en' ? 'provisional' : '暂定');
      await release();
      expect(await receive('display', { data: teEdgeFixture('models-recommended') })).toBe(true);
      release = await holdCurrentLevel(page);
      await expect(page.locator('[data-role=comparison-now]').first()).toContainText(locale === 'en' ? 'Recommended' : '推荐');
      await expect(page.locator('[data-role=comparison-value]').first()).toHaveText('±0%');
      await release();
      expect(await receive('display', { data: teEdgeFixture('models-empty-range') })).toBe(true);
      await expect(chart).toHaveText(locale === 'en' ? 'No models used in this range' : '这段时间没有模型记录');
      expect(await receive('display', { data: teEdgeFixture('models-unscored-range') })).toBe(true);
      await expect(chart).toHaveText(locale === 'en' ? 'No published tiers for models used in this range' : '这段时间用过的模型没有公开的档位数据');
      expect(await receive('display', { data: teEdgeFixture('models-no-chart') })).toBe(true);
      await expect(chart).toHaveText(locale === 'en' ? 'No chart data for these tiers' : '这些档位没有图表数据');
      expect(await receive('display', { data: teEdgeFixture('models-current-high') })).toBe(true);
      await expect(page.locator('.te-dial-lamp.observed')).toHaveAttribute('data-level', 'H');
      await page.locator('[data-role=te-dial]').press('ArrowRight');
      await expect(badge).toContainText('XH');
      await expect(page.locator('.te-comparison em')).toHaveText(Array(3).fill(locale === 'en' ? 'now H' : '当前 H'));
      const caption = locale === 'en' ? /^vs H · / : /^比 H · /;
      await expect(page.locator('.te-comparison small')).toHaveText(Array(3).fill(caption));
    });
  }
}

// #2098: the cases the Models page opens with. Each is read from the page, in both languages and finishes, and is
// captured for the designer when the visual job asks. Model N of the fixture scores 5 + 5N and costs N; 1, 3, 5, …
// ran on the first subscription and 2, 4, … on the second.
function entryCases() {
  const sessionsFor = (data, change) => {
    data.details.recentSessions = change(data.details.recentSessions);
    delete data.details.effortComparisons;
    return withEffortComparisons(data);
  };
  // The first subscription offers only the listed models, and ran only those.
  const offering = ids => {
    const data = comparisonFixture(3);
    const [first] = data.details.subscriptions;
    first.reportedModels = ids.map(id => 'comparison-' + id);
    const ref = first.subscriptionRef;
    return sessionsFor(data, sessions => sessions.filter(session => session.subscriptionRef !== ref || first.reportedModels.includes(session.model)));
  };
  // Every session ran ten days before the fixture's day; the second model is the one that ran last.
  const older = () => {
    const data = sessionsFor(comparisonFixture(3), sessions => sessions.map((session, index) => ({ ...session,
      lastObservedAt: `2026-10-25T12:${index === 1 ? '40' : '20'}:00Z` })));
    // The engine ranked nothing today or in the last seven days.
    const comparisons = data.details.effortComparisons;
    for (const range of ['today', 'recent7d']) comparisons[range] = comparisons[range].map(scope => ({ ...scope, models: [] }));
    return data;
  };
  // The local history was read and records no model.
  const never = () => sessionsFor(comparisonFixture(3), () => []);
  // A quota-only subscription: the engine sends no local history at all.
  const noHistory = () => {
    const data = never();
    delete data.history;
    return data;
  };
  const topLit = () => {
    const data = comparisonFixture(5);
    data.details.publishedModels[0].efforts[1].ability = 90;
    return withEffortComparisons(data);
  };
  // The last model is all but as strong as nothing and costs twenty, yet is six times as fast: only the fastest row
  // names it, and no ring would otherwise show it.
  const undrawn = () => {
    const data = comparisonFixture(5);
    const faster = data.details.publishedModels.at(-1);
    Object.assign(faster.efforts[1], { ability: 1, cost: 20, time: 5 });
    return withEffortComparisons(data);
  };
  return [
    { name: 'three-answers', data: () => publishedFive(models => {
      Object.assign(models[2].efforts[1], { ability: 5, cost: .5 });
      models[3].efforts[1].time = 15;
    }), lit: 'Model 1', used: 5, hollow: 3, names: 7, verdict: 'stronger-cost-more',
      answers: ['comparison-1', 'comparison-2', 'comparison-3'] },
    { name: 'all-subscriptions', data: () => comparisonFixture(5), lit: 'Model 1', used: 5, hollow: 3, names: 7,
      verdict: 'stronger-cost-more', answers: ['comparison-1'] },
    { name: 'nine-used', data: () => comparisonFixture(9), lit: 'Model 1', used: 9, hollow: 0, names: 8,
      verdict: 'stronger-cost-more', answers: ['comparison-1'], count: 9 },
    { name: 'one-used', data: () => comparisonFixture(1), lit: 'Model 1', used: 1, hollow: 6, names: 7,
      verdict: 'stronger-cost-more', answers: ['comparison-1'] },
    { name: 'subscription-own', data: () => offering([0, 2, 4, 6]), pick: '1 · Codex', lit: 'Model 1', used: 2, hollow: 2, names: 4,
      verdict: 'stronger-cost-more', answers: ['comparison-2'] },
    { name: 'subscription-two', data: () => offering([0, 2]), pick: '1 · Codex', lit: 'Model 1', used: 2, hollow: 0, names: 2,
      verdict: 'stronger-cost-more', answers: ['comparison-2'] },
    // One model: its levels, the recommended one lit.
    { name: 'subscription-one', data: () => offering([0]), pick: '1 · Codex', lit: '★M', used: 1, hollow: 2, names: 3,
      verdict: 'stronger-cost-more', answers: ['comparison-0', 'comparison-0'], levels: ['H', 'L'] },
    { name: 'nothing-used-recent', data: older, range: 'today', lit: 'Model 2', key: /Model 2/, used: 0, hollow: 8, names: 8,
      verdict: 'stronger-cost-more', answers: ['comparison-2', 'comparison-0'] },
    { name: 'nothing-used-ever', data: never, lit: 'Model 9', key: /Model 9/, used: 0, hollow: 8, names: 8,
      verdict: 'no-stronger', answers: ['comparison-7', 'comparison-0'] },
    // With no local history, "nothing used" is not known: the chart marks the strongest and no model key lights.
    { name: 'quota-only', data: noHistory, lit: 'Model 9', key: null, used: 0, hollow: 8, names: 8,
      verdict: 'no-stronger', answers: ['comparison-7', 'comparison-0'] },
    // The nearest of "nothing stronger" is the strongest of every offered model, so it is drawn too.
    { name: 'nothing-stronger', data: topLit, lit: 'Model 1', used: 5, names: 6, verdict: 'no-stronger',
      answers: ['comparison-10', 'comparison-1'], hollow: 1 },
    { name: 'answer-not-drawn', data: undrawn, lit: 'Model 1', used: 5, hollow: 3, names: 8,
      verdict: 'stronger-cost-more', answers: ['comparison-1', 'comparison-10'] },
    { name: 'show-all', data: () => comparisonFixture(5), showAll: true, lit: 'Model 1', used: 5, hollow: 6, names: 7,
      verdict: 'stronger-cost-more', answers: ['comparison-1'] },
  ];
}

const entryWords = {
  en: { verdict: { 'no-stronger': 'Nothing stronger', 'stronger-cost-more': 'Stronger ones all cost more' },
    levels: 'Stronger levels all cost more', columns: ['Ability', 'Cost', 'Speed'] },
  'zh-CN': { verdict: { 'no-stronger': '没有更强的', 'stronger-cost-more': '更强的都更贵' },
    levels: '更强的档位都更贵', columns: ['能力', '成本', '速度'] },
};

for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  for (const locale of ['en', 'zh-CN']) {
    test(`TE display visual evidence: Models entry ${finish} ${locale}`, async ({ page }) => {
      test.setTimeout(120000);
      const out = process.env.COCKPIT_TE_VISUAL_OUT;
      if (out) await mkdir(out, { recursive: true });
      const words = entryWords[locale];
      for (const entry of entryCases()) {
        await test.step(entry.name, async () => {
          const receive = await openOwnerModels(page, entry.data(), theme, entry.range ?? '30d');
          expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true, showAllModels: !!entry.showAll })).toBe(true);
          await page.locator('[data-act=page3]').press('Enter');
          if (entry.pick) await page.getByRole('button', { name: entry.pick }).click();
          const chart = page.locator('[data-role=te-effort-map]');
          await expect(chart).toHaveAttribute('data-view', 'ladder');
          // No white line and no dial preview on entry.
          await expect(chart.locator('g.focus')).toHaveCount(0);
          await expect(chart.locator('.used-model'), entry.name + ' solid').toHaveCount(entry.used);
          await expect(chart.locator('.unused-model:not(.lit-model)'), entry.name + ' hollow')
            .toHaveCount(entry.hollow - (entry.used ? 0 : 1));
          await expect(chart.locator('.lit-model')).toHaveCount(1);
          await expect(chart.locator('.model-name')).toHaveCount(entry.names);
          await expect(chart.locator('g.lit .model-name')).toContainText(entry.lit);
          await expect(chart.locator('[data-role=te-selected-cross] polyline')).toHaveCount(2);
          if (entry.key) await expect(page.locator('[data-role=te-model-key][aria-pressed="true"]')).toContainText(entry.key);
          if (entry.key === null) {
            await expect(page.locator('[data-role=te-model-key]:enabled').filter({ hasText: /\S/ })).toHaveCount(0);
            await expect(page.locator('[data-role=te-dial]')).toBeDisabled();
            await expect(page.locator('[data-role=te-entry-hint]')).toHaveText(locale === 'en' ? 'Models again = 3D' : '再按「模型」看立体');
            await page.locator('[data-act=page3]').press('Enter');
            await expect(chart).toHaveAttribute('data-view', 'wireframe');
            await expect(chart.getByRole('button', { pressed: false })).toHaveCount(entry.hollow);
            await page.locator('[data-act=page3]').press('Enter');
            await expect(chart).toHaveAttribute('data-view', 'ladder');
          }
          if (entry.absent) await expect(chart.locator(`[data-model-id="${entry.absent}"]`)).toHaveCount(0);
          const verdict = page.locator('[data-role=te-verdict]');
          await expect(verdict).toHaveAttribute('data-verdict', entry.verdict);
          // With two models the pair's own name stands where the verdict would.
          await expect(verdict).toHaveText(entry.name === 'subscription-two' ? /^Model 3 ★M$/ :
            entry.name === 'subscription-one' ? words.levels : words.verdict[entry.verdict]);
          // #2600: the conclusion and the named model are 14/700, the figures 14 as the table of the reference.
          const font = node => [getComputedStyle(node).fontSize, getComputedStyle(node).fontWeight];
          expect(await verdict.evaluate(font), entry.name).toEqual(['14px', '700']);
          for (const name of await page.locator('[data-role=te-answer] .te-entry-name').all()) {
            expect(await name.evaluate(font)).toEqual(['14px', '700']);
          }
          for (const gain of await page.locator('[data-role=te-answer-gain]').all()) {
            expect(await gain.evaluate(font)).toEqual(['14px', '600']);
          }
          const answers = page.locator('[data-role=te-answer]');
          await expect(page.locator('.te-entry-columns > span')).toHaveText(words.columns);
          expect(await answers.evaluateAll(nodes => nodes.map(node => node.dataset.modelId)), entry.name).toEqual(entry.answers);
          if (entry.levels) await expect(answers.locator('.te-answer-tier')).toHaveText(entry.levels);
          // Every model the lower half names is on the chart, its point and name white.
          const named = await chart.locator('g.answer circle, g.lit circle').evaluateAll(nodes => nodes.map(node => getComputedStyle(node).color));
          expect(named.length, entry.name).toBeGreaterThan(1);
          if (entry.count) {
            await expect(page.locator('[data-role=te-model-count]')).toHaveText(locale === 'en' ? '9 models' : '9 个模型');
          }
          await expectEntryLabelsClear(chart);
          // Nothing of the block is cut off or runs into the next column.
          expect(await page.locator('.te-lower').evaluate(lower => {
            const glass = document.querySelector('[data-role=te-screen]').getBoundingClientRect();
            return [...lower.querySelectorAll('[data-role=te-base], [data-role=te-verdict], [data-role=te-entry-hint]:not([hidden]), .te-entry-name, .te-entry-figure, [data-role=te-pair-figure] > *')]
              .filter(node => {
                const own = node.getBoundingClientRect(), cell = node.parentElement.getBoundingClientRect();
                return node.scrollWidth > node.clientWidth + 1 || own.right > cell.right + 1 || own.bottom > glass.bottom;
              }).map(node => node.textContent);
          }), entry.name + ' clipped').toEqual([]);
          if (out) {
            await page.evaluate(() => document.fonts.ready);
            await page.locator('[data-role=te-deck]').screenshot({
              path: join(out, `models-entry-${entry.name}-${finish}-${locale}-1x.png`), scale: 'device', animations: 'disabled' });
          }
          // The marked point can still be chosen: its key then lights and the knob turns.
          if (entry.key === null) {
            await chart.locator('g.lit circle').click();
            await expect(page.locator('[data-role=te-model-key][aria-pressed="true"]')).toContainText(entry.lit);
            await expect(page.locator('[data-role=te-dial]')).toBeEnabled();
          }
        });
      }
    });
  }
}

// #2887: the levels of the lit model on the chart are pressed like the knob's detents.
const levelState = page => page.locator('[data-role=te-deck]').evaluate(deck => ({
  lower: deck.querySelector('.te-lower').innerText,
  display: deck.querySelector('[data-role=te-dot]').getAttribute('aria-label'),
  needle: deck.querySelector('.te-dial-face').style.getPropertyValue('--te-detent'),
  lamps: [...deck.querySelectorAll('.te-dial-lamp')].map(lamp => lamp.className),
  keys: [...deck.querySelectorAll('[data-role=te-detent-key]')].map(key => key.getAttribute('aria-pressed') + '/' + key.dataset.preview),
}));
// The marks a press can mean, in page coordinates, and how far a place is from each.
const marksAround = (page, x, y) => page.evaluate(([x, y]) => [...document.querySelectorAll('svg.te-effort-map :is([data-level],[data-role=te-model-point])')]
  .map(mark => ({ level: mark.dataset.level ?? null, away: Math.min(...[...mark.querySelectorAll('circle, text')].map(part => {
    const box = part.getBoundingClientRect();
    return part.tagName === 'circle' ? Math.hypot(x - box.x - box.width / 2, y - box.y - box.height / 2) :
      Math.hypot(Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom));
  })) })).sort((a, b) => a.away - b.away), [x, y]);
/** A place on bare chart, 9 px from the point of `mark`, where nothing else is as near. */
async function besidePoint(page, mark) {
  const box = await mark.locator('circle').boundingBox();
  for (const [dx, dy] of [[0, 9], [0, -9], [9, 0], [-9, 0], [6.5, 6.5], [-6.5, -6.5], [6.5, -6.5], [-6.5, 6.5]]) {
    const x = box.x + box.width / 2 + dx, y = box.y + box.height / 2 + dy;
    const bare = await page.evaluate(([x, y]) => {
      const hit = document.elementFromPoint(x, y);
      return !!hit?.closest('svg.te-effort-map') && !hit.closest('[data-act]');
    }, [x, y]);
    const [first, second] = await marksAround(page, x, y);
    if (bare && first.away >= 8 && (!second || second.away > first.away + 1)) return { x, y };
  }
  throw new Error('no bare place beside the point');
}
async function openLevels(page, data = entryCases().find(entry => entry.name === 'subscription-one').data()) {
  const receive = await openOwnerModels(page, data);
  await page.locator('[data-act=page3]').press('Enter');
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(page.locator('[data-role=te-effort-map]')).toBeVisible();
  await still(page);
  return receive;
}
// The body zooms in when it opens; a place read before the end of that is off.
const still = page => page.locator('[data-role=te-deck]').evaluate(deck => document.fonts.ready.then(() => Promise.all(
  deck.getAnimations({ subtree: true }).filter(animation => Number.isFinite(animation.effect.getComputedTiming().endTime))
    .map(animation => animation.finished.catch(() => undefined)))));
const chartLevel = (page, level) => page.locator(`[data-role=te-effort-map] [data-level=${level}]`);
const detentKey = (page, level) => page.locator(`[data-role=te-detent-key][data-act="effort:${level}"]`);
/** The centre of a level's point, or of its text, as a press there. */
async function press(page, level, part = 'circle') {
  // Measured in the page: WebKit's locator box of an SVG text is the drawing's corner.
  const at = await chartLevel(page, level).locator(part).first().evaluate(node => {
    const box = node.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  await page.mouse.click(at.x, at.y);
}
const endPreview = async page => { await page.locator('[data-role=te-dial]').press('Enter'); };

test('#3217: the arrows reach the chart levels from the chart\'s Tab stop and Enter and Space preview them like the detents', async ({ page }) => {
  await openLevels(page);
  const levels = page.locator('svg.te-effort-map [data-level][role=button]');
  await expect(levels.first()).toBeVisible();
  const stop = page.locator('svg.te-effort-map [tabindex="0"]');
  await expect(stop).toHaveCount(1);
  await page.locator('[data-role=te-screen]').focus();
  await page.keyboard.press('Tab');
  await expect(stop).toBeFocused();
  const reached = new Set();
  const controls = await page.locator('svg.te-effort-map :is([data-role=te-model-point], [data-level][data-act])').count();
  for (let step = 0; step < controls; step++) {
    await page.keyboard.press('ArrowRight');
    await expect(stop).toBeFocused();
    reached.add(await stop.getAttribute('data-level'));
  }
  reached.delete(null);
  expect([...reached].sort()).toEqual((await levels.evaluateAll(nodes => nodes.map(node => node.dataset.level))).sort());
  await expect(stop).toHaveCount(1);
  for (const [level, key] of [['low', 'Enter'], ['high', 'Space']]) {
    await detentKey(page, level).click();
    const expected = await levelState(page);
    await endPreview(page);
    const target = chartLevel(page, level);
    await target.focus();
    await expect(target).toBeFocused();
    await page.keyboard.press(key);
    expect(await levelState(page)).toEqual(expected);
    await expect(page.locator('[data-role=te-dial]')).toBeFocused();
    await endPreview(page);
  }
});

test('#3217: a keyboard press on an unfolded level changes the preview', async ({ page }) => {
  await openEntry(page, entryNamed('all-subscriptions'));
  await detentKey(page, 'high').click();
  const expected = await levelState(page);
  await detentKey(page, 'low').click();
  expect(await levelState(page)).not.toEqual(expected);
  const high = chartLevel(page, 'high');
  await high.focus();
  await expect(high).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await levelState(page)).toEqual(expected);
});

for (const view of ['one model\'s levels', 'the unfolded model']) {
  test(`#2887: a press on a level of ${view}, on its point or its text, previews it as the knob does`, async ({ page }) => {
    if (view === 'the unfolded model') {
      await openOwnerModels(page, entryCases()[0].data());
      await page.locator('[data-act=page3]').press('Enter');
      await still(page);
      // At rest the comparison draws no level: nothing is there to press.
      await expect(page.locator('[data-role=te-effort-map] [data-level]')).toHaveCount(0);
    } else await openLevels(page);
    const rest = await levelState(page);
    let texts = 0;
    for (const level of ['low', 'high']) {
      await detentKey(page, level).click();
      const byKnob = await levelState(page);
      expect(byKnob).not.toEqual(rest);
      await endPreview(page);
      expect(await levelState(page)).toEqual(rest);
      // The unfolded model draws its levels only while one is previewed: start from the other one.
      const from = async () => { if (view === 'the unfolded model') await detentKey(page, level === 'low' ? 'high' : 'low').click(); };
      for (const part of ['circle', 'text']) {
        await from();
        await expect(chartLevel(page, level)).toHaveCount(1);
        if (part === 'text' && !await chartLevel(page, level).locator('text').count()) { await endPreview(page); continue; }
        texts += part === 'text';
        expect(await chartLevel(page, level).locator(part).first().evaluate(node => {
          const box = node.getBoundingClientRect();
          return node.closest('[data-level]').contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        }), `${level} ${part} is what is under the press`).toBe(true);
        await press(page, level, part);
        expect(await levelState(page), `${level} ${part}`).toEqual(byKnob);
        // A press on the current level ends the preview.
        await press(page, 'medium');
        expect(await levelState(page)).toEqual(rest);
      }
    }
    expect(texts).toBeGreaterThan(0);
  });
}

test('#2887: the press area reaches past a level\'s point, the nearest mark wins, and the pointer stays an arrow (#3302)', async ({ page }) => {
  await openLevels(page);
  const chart = page.locator('[data-role=te-effort-map]');
  const rest = await levelState(page);
  await detentKey(page, 'low').click();
  const low = await levelState(page);
  await endPreview(page);
  const beside = await besidePoint(page, chartLevel(page, 'low'));
  await page.mouse.move(beside.x, beside.y);
  await expect(chart).toHaveAttribute('data-near-level');
  await expect(chart).toHaveCSS('cursor', 'default');
  await page.mouse.click(beside.x, beside.y);
  expect(await levelState(page)).toEqual(low);
  await expect(chartLevel(page, 'low').locator('circle')).toHaveCSS('cursor', 'default');
  await endPreview(page);
  // Far from every level: a press does nothing.
  const box = await chart.boundingBox();
  const corner = { x: box.x + box.width - 3, y: box.y + box.height - 3 };
  expect((await marksAround(page, corner.x, corner.y))[0].away).toBeGreaterThan(20);
  await page.mouse.move(corner.x, corner.y);
  await expect(chart).not.toHaveAttribute('data-near-level');
  await page.mouse.click(corner.x, corner.y);
  expect(await levelState(page)).toEqual(rest);
});

test('#2887: a press beside another model\'s point is not taken by a level', async ({ page }) => {
  await openOwnerModels(page, entryCases()[0].data());
  await page.locator('[data-act=page3]').press('Enter');
  await still(page);
  await detentKey(page, 'low').click();
  const previewing = await levelState(page);
  const others = page.locator('[data-role=te-effort-map] [data-role=te-model-point]');
  let beside;
  for (let index = 0; index < await others.count() && !beside; index++) beside = await besidePoint(page, others.nth(index)).catch(() => undefined);
  expect((await marksAround(page, beside.x, beside.y))[0].level).toBeNull();
  await page.mouse.move(beside.x, beside.y);
  await expect(page.locator('[data-role=te-effort-map]')).not.toHaveAttribute('data-near-level');
  await page.mouse.click(beside.x, beside.y);
  expect(await levelState(page)).toEqual(previewing);
});

test('#2887: a level the knob cannot choose is not pressed, and without a knob none is', async ({ page }) => {
  // The engine offers no comparison with High: the knob has no detent for it, though the chart draws it.
  const data = entryCases().find(entry => entry.name === 'subscription-one').data();
  const comparisons = data.details.effortComparisons;
  for (const ladder of [...comparisons.ladders, ...comparisons.fallbackLadders]) {
    ladder.efforts = ladder.efforts.filter(effort => effort !== 'high');
    ladder.targets = ladder.targets.filter(target => target.effort !== 'high');
  }
  await openLevels(page, data);
  await expect(detentKey(page, 'high')).toBeDisabled();
  await expect(page.locator('[data-role=te-effort-map] [data-level]')).toHaveCount(2);
  await expect(page.locator('[data-role=te-effort-map] circle')).toHaveCount(3);
  const rest = await levelState(page);
  const points = page.locator('[data-role=te-effort-map] g:not([data-level]) > g > circle');
  await expect(points).toHaveCount(1);
  await expect(points).not.toHaveCSS('cursor', 'pointer');
  await points.click({ force: true });
  expect(await levelState(page)).toEqual(rest);
  // Quota only: no key is lit and the knob does not turn.
  const quotaOnly = entryCases().find(entry => entry.name === 'quota-only');
  await openOwnerModels(page, quotaOnly.data());
  await page.locator('[data-act=page3]').press('Enter');
  await expect(page.locator('[data-role=te-dial]')).toBeDisabled();
  await expect(page.locator('[data-role=te-effort-map] [data-level]')).toHaveCount(0);
});

/** The Models page of the first subscription as the native shell shows it: the keys are native and the glass is the web view. */
async function openShellModels(page, data, theme = 'day', locale = 'en') {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/');
  await page.evaluate(async id => {
    const [{ CockpitBridge }, { deckModel }, { createTESkin }] = await Promise.all(
      ['/src/bridge.js', '/src/deck-model.js', '/src/skins/te/index.js'].map(path => import(path)));
    window.frames = [];
    const root = document.getElementById('cockpit');
    const skin = createTESkin({ frame: frame => window.frames.push(structuredClone(frame)) });
    let bridge;
    const mounted = skin.mount(root, { action: (...call) => bridge.action(...call), acknowledge: ids => bridge.acknowledgeCautions(ids), pin() {}, plugins: {} });
    bridge = new CockpitBridge(id, location.origin, () => {}, { ...mounted.view, render: (data, at) => skin.render(deckModel(data, at)) }, () => crypto.randomUUID());
    bridge.documentHidden(false); bridge.ready();
    window.receive = raw => bridge.receive(raw, { origin: location.origin, isMainFrame: true }) || bridge.lastReject;
    window.hardware = skin.hardware;
  }, pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, theme, locale, reduceMotion: true }, shell: { ...shell, range: '30d' } })).toBe(true);
  await page.evaluate(() => window.hardware.view('deck-1', 3));
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  // The keys are native: the page is chosen as the shell does, and the chart stays in the web view.
  for (const [pointerGen, partId] of [[1, 'key-page-models'], [2, 'key-sub-1']]) {
    await page.evaluate(message => window.hardware.receive(message),
      { context: 'deck-1', viewRevision: 3, event: { kind: 'commit', partId, pointerGen } });
  }
  await still(page);
}

test('#2887: in the native shell a press on a chart level moves the knob to it', async ({ page }) => {
  await openShellModels(page, entryCases().find(entry => entry.name === 'subscription-one').data());
  await expect(chartLevel(page, 'low')).toHaveCount(1);
  const tier = () => page.evaluate(() => window.frames.at(-1).previewTier ?? null);
  expect(await tier()).toBeNull();
  await press(page, 'low');
  await expect.poll(tier).toBe('L');
  await press(page, 'medium');
  await expect.poll(tier).toBeNull();
});

for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  test(`#3217: the chart shows keyboard focus and keeps it through a native redraw (${finish})`, async ({ page }) => {
    await openShellModels(page, teEdgeFixture('models-level-focus'), theme);
    const levels = page.locator('svg.te-effort-map [data-level]');
    await expect(levels).toHaveCount(3);
    await expect(chartLevel(page, 'medium')).toHaveClass(/lit/);
    await expect(page.locator('svg.te-effort-map [tabindex="0"]')).toHaveCount(1);
    await chartLevel(page, 'medium').focus();
    await page.keyboard.press('ArrowRight');
    await expect(chartLevel(page, 'high')).toBeFocused();
    await expect(chartLevel(page, 'high').locator('circle')).toHaveCSS('outline-width', '1px');
    for (const [level, key, tier] of [['low', 'Enter', 'L'], ['high', 'Space', 'H']]) {
      const target = chartLevel(page, level);
      await target.focus();
      await expect(target).toBeFocused();
      const point = target.locator('circle');
      await expect(point).toHaveCSS('outline-width', '1px');
      await expect(point).toHaveCSS('outline-style', 'solid');
      await expect(point).toHaveCSS('outline-color', 'rgb(240, 240, 236)');
      const box = await point.boundingBox();
      const image = decodePng(await page.screenshot({ scale: 'css' }));
      const y = Math.round(box.y + box.height / 2);
      const left = Math.floor(box.x);
      const right = Math.ceil(box.x + box.width);
      const light = x => image.data[(y * image.width + x) * image.channels] > 128;
      expect([left - 2, left - 1].some(light)).toBe(true);
      expect([right, right + 1].some(light)).toBe(true);
      const overlaps = await point.evaluate(node => {
        const box = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        const edge = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
        return [...node.closest('svg').querySelectorAll('text')].some(text => {
          const label = text.getBoundingClientRect();
          return box.left - edge < label.right && box.right + edge > label.left &&
            box.top - edge < label.bottom && box.bottom + edge > label.top;
        });
      });
      expect(overlaps).toBe(false);
      await page.keyboard.press(key);
      await expect.poll(() => page.evaluate(() => window.frames.at(-1).previewTier)).toBe(tier);
      await expect(target).toBeFocused();
      await expect(point).toHaveCSS('outline-width', '1px');
      await expect(point).toHaveClass(/preview/);
    }
  });
}

test('#3295: in the native shell Tab reaches the history permission key beside the chart and leaves the glass after it', async ({ page }) => {
  await openShellModels(page, historyConsentFixture());
  const point = page.locator('[data-role=te-model-point][tabindex="0"]');
  const settings = page.locator('[data-role=te-screen] [data-act=subscriptions]');
  await expect(settings).toBeVisible();
  await page.locator('[data-role=te-screen]').focus();
  await page.keyboard.press('Tab');
  await expect(settings).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(point).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(settings).toBeFocused();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => window.frames.at(-1).focus)).toEqual({ kind: 'focusExit', partId: 'lcd-main', direction: 'next' });
});

test('#3295: closing Alerts gives the chart and the permission key beside it their Tab stops back', async ({ page }) => {
  await openShellModels(page, historyConsentFixture());
  const point = page.locator('[data-role=te-model-point][tabindex="0"]');
  const settings = page.locator('[data-role=te-screen] [data-act=subscriptions]');
  const id = await point.getAttribute('data-model-id');
  await page.keyboard.press('l');
  await expect(page.locator('[data-role=te-alert]')).toHaveAttribute('aria-pressed', 'true');
  await expect(point).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-role=te-alert]')).toHaveAttribute('aria-pressed', 'false');
  await expect(point).toHaveCount(1);
  await expect(point).toHaveAttribute('data-model-id', id);
  await page.locator('[data-role=te-screen]').focus();
  await page.keyboard.press('ArrowDown');
  await expect(point).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(settings).toBeFocused();
});

// #2855, design review of 83490105: the six required changes of the entry view.
const entryNamed = name => entryCases().find(entry => entry.name === name);
async function openEntry(page, entry, locale = 'en', data = entry.data()) {
  const receive = await openOwnerModels(page, data, 'day', entry.range ?? '30d');
  expect(await receive('appearance', { ...appearance, locale, theme: 'day', reduceMotion: true, showAllModels: !!entry.showAll })).toBe(true);
  await page.locator('[data-act=page3]').press('Enter');
  if (entry.pick) await page.getByRole('button', { name: entry.pick }).click();
  await still(page);
  return receive;
}
// A node's left edge and baseline on the glass.
const onGlass = locator => locator.evaluateAll(nodes => nodes.map(node => {
  const glass = document.querySelector('.te-top').getBoundingClientRect(), box = node.getBoundingClientRect();
  const probe = document.createElement('i');
  probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
  node.append(probe);
  const baseline = probe.getBoundingClientRect().top;
  probe.remove();
  return { x: Math.round(box.left - glass.left), y: Math.round(baseline - glass.top), right: box.right - glass.left, left: box.left - glass.left };
}));

for (const locale of ['en', 'zh-CN']) {
  const zh = locale === 'zh-CN';
  test(`#3529: Opus lit on Claude alone, with both Sonnet reasons and a qualified answer over nearest (${locale})`, async ({ page }) => {
    const data = comparisonFixture(3);
    const { details } = data;
    const [opus, fable, sonnet] = details.publishedModels;
    details.publishedModels = details.publication.models = [opus, fable, sonnet];
    for (const [model, name, ability, cost, time] of [
      [opus, 'Claude Opus 5.6', 30, 4, 30], [fable, 'Claude Fable 5.2', 35, 6, 45],
      [sonnet, 'Claude Sonnet 5.6', 25, 2, 15],
    ]) {
      model.name = name;
      Object.assign(model.efforts[1], { ability, cost, time });
    }
    const claude = details.subscriptions[1];
    claude.reportedModels = [opus.id, fable.id, sonnet.id];
    details.subscriptions = [claude];
    data.subscriptions = [data.subscriptions[1]];
    data.history.subscriptions = [data.history.subscriptions[1]];
    for (const session of details.recentSessions) Object.assign(session, { source: 'claude', subscriptionRef: claude.subscriptionRef });
    delete details.effortComparisons;
    await openEntry(page, entryNamed('all-subscriptions'), locale, withEffortComparisons(data));
    await expect(page.locator('g.lit .model-name')).toContainText('Opus 5.6');
    const rows = page.locator('.te-entry-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toHaveAttribute('data-model-id', fable.id);
    const winner = rows.last();
    await expect(winner).toHaveAttribute('data-model-id', sonnet.id);
    await expect(winner.locator('.te-entry-figure')).toHaveText(zh ? ['−17%', '×0.5更省里最强', '×2.0最快'] :
      ['−17%', '×0.5Top for less', '×2.0fastest']);
    for (const why of await winner.locator('[data-role=te-answer-why]').all()) await expect(why).toBeVisible();
    await expect(winner).toHaveAccessibleName(zh ? /更省里最强 · 最快 · Claude Sonnet 5.6/ : /Strongest cheaper · Fastest · Claude Sonnet 5.6/);

    await openEntry(page, entryNamed('all-subscriptions'), locale);
    await expect(rows).toHaveCount(1);
    await expect(rows.locator('[data-role=te-answer-why]')).toHaveText(zh ? '更强最省' : 'Cheapest ↑');
    await expect(rows).toHaveAccessibleName(zh ? /^更强里最便宜 · Model 2/ : /^Cheapest stronger · Model 2/);
  });

  test(`#2855 1: the answers are a table on the Deck's grid, every row with a model and all its figures (${locale})`, async ({ page }) => {
    // Twenty times the cost and 120 % more ability: the longest figures of the table.
    const long = comparisonFixture(5);
    for (const model of long.details.publishedModels) if (model.id !== 'comparison-0') Object.assign(model.efforts[1], { ability: 22, cost: 20 });
    for (const [entry, data] of [...['all-subscriptions', 'nothing-stronger', 'subscription-one', 'three-answers'].map(name => [entryNamed(name)]), [entryNamed('all-subscriptions'), long]]) {
      await openEntry(page, entry, locale, data ? withEffortComparisons(data) : entry.data());
      const rows = page.locator('.te-entry-row');
      await expect(rows).toHaveCount(entry.answers.length);
      expect((await onGlass(page.locator('.te-entry-columns > span'))).map(at => at.x)).toEqual([150, 270, 366]);
      expect((await onGlass(rows.first().locator('.te-entry-figure'))).map(at => at.x)).toEqual([150, 270, 366]);
      const baselines = (await onGlass(page.locator('.te-entry-figure:nth-of-type(1) strong'))).map(at => at.y);
      for (const [index, y] of [300, 322, 344].slice(0, entry.answers.length).entries()) expect(Math.abs(baselines[index] - y), `row ${index}`).toBeLessThanOrEqual(1);
      expect(await page.locator('.te-entry-figure, .te-entry-name').evaluateAll(nodes => nodes.filter(node => node.scrollWidth > node.clientWidth).map(node => node.textContent))).toEqual([]);
      for (const row of await rows.all()) await expect(row.locator('.te-entry-figure strong')).toHaveCount(3);
      await expectTableReasons(page, entry.name);
      await expect(page.locator('[data-role=te-screen]')).not.toContainText('价钱');
    }
    await expect(page.locator('[data-role=te-screen]')).toContainText('×20.0');
    await expect(page.locator('[data-role=te-screen]')).toContainText('+120%');
    // Two models and no more: the pair, three figures with two bars each.
    await openEntry(page, entryNamed('subscription-two'), locale);
    expect((await onGlass(page.locator('[data-role=te-pair-figure]'))).map(at => at.x)).toEqual([150, 246, 342]);
    const bars = await page.locator('[data-role=te-pair-figure] > i').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().width));
    expect(bars).toHaveLength(6);
    expect(Math.min(...bars)).toBeGreaterThanOrEqual(2);
    expect(Math.max(...bars)).toBeCloseTo(80, 0);
  });

  test(`#4159: each column heading shares one left edge with its figures and bars, with two models and with more (${locale})`, async ({ page }) => {
    const lefts = selector => page.locator(selector).evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().left));
    const untimed = entryNamed('subscription-two').data();
    for (const model of untimed.details.publishedModels) for (const effort of model.efforts) effort.time = null;
    delete untimed.details.effortComparisons;
    for (const [name, data, columns] of [['all-subscriptions', undefined, 3], ['three-answers', undefined, 3],
      ['subscription-two', undefined, 3], ['subscription-two', withEffortComparisons(untimed), 2]]) {
      const entry = entryNamed(name);
      await openEntry(page, entry, locale, data ?? entry.data());
      const headings = await lefts('.te-entry-columns > span');
      expect(headings, name).toHaveLength(columns);
      for (const [column, heading] of headings.entries()) {
        // With two models and no more, a column is the pair's figure, its two bars and its caption; else one figure a row.
        const under = await lefts(name === 'subscription-two' ?
          `[data-role=te-pair-figure]:nth-of-type(${column + 2}) > :is(b, i, small)` :
          `.te-entry-figure:nth-of-type(${column + 1}) strong`);
        expect(under.length, `${name} column ${column}`).toBeGreaterThanOrEqual(name === 'subscription-two' ? 4 : 1);
        for (const left of under) expect(Math.abs(left - heading), `${name} column ${column}: heading ${heading}, under it ${left}`).toBeLessThanOrEqual(.5);
      }
    }
  });

  test(`#2855 2: the compared model stands on a plate, and the hint never crowds the verdict (${locale})`, async ({ page }) => {
    for (const name of ['all-subscriptions', 'quota-only', 'subscription-two']) {
      const data = entryNamed(name).data();
      // The longest name a catalogue carries.
      for (const model of data.details.publishedModels) model.name = model.name.replace('Model', 'Aurora Frontier Model');
      for (const given of [entryNamed(name).data(), data]) {
        await openEntry(page, entryNamed(name), locale, given);
        const plate = page.locator('[data-role=te-base]'), verdict = page.locator('[data-role=te-verdict]'), hint = page.locator('[data-role=te-entry-hint]');
        await expect(plate).toBeVisible();
        await expect(plate).toContainText(zh ? /^比 / : /^vs /);
        await expect(verdict).toBeVisible();
        const [p, v] = [(await onGlass(plate))[0], (await onGlass(verdict))[0]];
        expect(p.x).toBe(30);
        expect(v.left - p.right).toBeCloseTo(9, 0);
        if (await hint.isVisible()) expect((await onGlass(hint))[0].left - v.right).toBeGreaterThanOrEqual(14);
        expect(v.right).toBeLessThanOrEqual(442);
      }
    }
    await openEntry(page, entryNamed('quota-only'), locale);
    await expect(page.locator('[data-role=te-entry-hint]')).toHaveText(zh ? '再按「模型」看立体' : 'Models again = 3D');
    await page.locator('[data-act=page3]').press('Enter');
    await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', 'wireframe');
    await expect(page.locator('[data-role=te-3d-hint]')).toHaveText(zh ? '点模型名单独看' : 'Press a name to single it out');
    await openEntry(page, entryNamed('all-subscriptions'), locale);
    await expect(page.locator('[data-role=te-entry-hint]')).toHaveText(zh ? /^转旋钮看/ : /^turn = /);
  });

  test(`#2855 3: a lit model that was not used is a ring, and the page says so (${locale})`, async ({ page }) => {
    const lit = page.locator('[data-role=te-effort-map] circle.lit-model');
    const centre = async () => lit.evaluate(node => getComputedStyle(node).fill);
    const glass = await (await openEntry(page, entryNamed('one-used'), locale), page.locator('.te-effort-map circle.unused-model').first().evaluate(node => getComputedStyle(node).fill));
    expect(await centre()).not.toBe(glass);
    for (const [name, note] of [['nothing-used-recent', zh ? '今天都没用过' : 'not used: today'], ['nothing-used-ever', zh ? '30天都没用过' : 'not used: 30d'],
      ['quota-only', zh ? '没有本机历史' : 'no local history']]) {
      await openEntry(page, entryNamed(name), locale);
      expect(await centre(), name).toBe(glass);
      await expect(page.locator('[data-role=te-entry-note]')).toHaveText(note);
    }
    await openEntry(page, entryNamed('all-subscriptions'), locale);
    await expect(page.locator('[data-role=te-entry-note]')).toHaveText(zh ? '○ 没用过' : '○ not used');
  });

  test(`#2855 4 to 6: no best-value label on entry, names whole and at their own points, answers on the chart (${locale})`, async ({ page }) => {
    const corners = [];
    for (const entry of entryCases()) {
      await openEntry(page, entry, locale);
      const chart = page.locator('[data-role=te-effort-map]');
      await expect(chart.locator('[data-role=te-frontier], [data-role=te-frontier-label]')).toHaveCount(0);
      await expectEntryLabelsClear(chart);
      if (await chart.locator('[data-role=te-uphill]').count()) corners.push(entry.name);
      const missing = await page.evaluate(() => [...document.querySelectorAll('.te-lower [data-role=te-answer]')].map(row => row.dataset.modelId).filter(id => {
        const marks = [...document.querySelectorAll('.te-effort-map g.answer, .te-effort-map g.lit')];
        const name = document.querySelector('.te-lower [data-role=te-answer]').closest('.te-lower') && id;
        return !marks.some(mark => mark.dataset.modelId === name || mark.querySelector('title')?.textContent.startsWith(
          'Model ' + (Number(name.split('-')[1]) + 1) + ' '));
      }));
      expect(missing, entry.name).toEqual([]);
      for (const color of await chart.locator('g.answer circle, g.answer text.model-name').evaluateAll(nodes => nodes.map(node =>
        node.tagName === 'text' ? getComputedStyle(node).fill : getComputedStyle(node).color))) expect(color, entry.name).toBe('rgb(240, 240, 236)');
    }
    // They stand only when they end before the cross: the Chinese words do in every scene, the longer English only where
    // the drawn answer at a ninth of the lit cost widens the axis and moves the cross to the right.
    expect(corners).toEqual(zh ? entryCases().map(entry => entry.name) : ['nothing-used-ever', 'quota-only']);
  });
}

// #2855, the second design review: its five required changes.
const chooseModel = (page, id) => page.locator(`[data-role=te-effort-map] [data-role=te-model-point][data-model-id="comparison-${id}"] circle`)
  .click({ force: true });
const answerMark = (page, id) => page.locator(`[data-role=te-effort-map] g.answer[data-model-id="comparison-${id}"]`);
const white = 'rgb(240, 240, 236)';

test('#2855 second review 1: the verdict and the answers speak of every model in scope, and each is drawn', async ({ page }) => {
  const rows = page.locator('[data-role=te-answer]'), lit = page.locator('[data-role=te-effort-map] g.lit .model-name');
  // Five used, Model 5 lit: Model 6 is stronger at 1.2 times the cost, and the ring cap would have left it out.
  await openEntry(page, entryNamed('all-subscriptions'));
  await chooseModel(page, 4);
  await expect(lit).toHaveText('Model 5');
  await expect(rows.first()).toHaveAttribute('data-model-id', 'comparison-5');
  await expect(rows.first()).toContainText('×1.2');
  await expect(answerMark(page, 5).locator('circle.unused-model')).toHaveCSS('color', white);
  await expect(answerMark(page, 5).locator('text.model-name')).toHaveText('Model 6');
  // Nine used, Model 9 lit: the used ones leave no ring place, and stronger models are there all the same.
  await openEntry(page, entryNamed('nine-used'));
  await chooseModel(page, 8);
  await expect(page.locator('[data-role=te-verdict]')).toHaveText('Stronger ones all cost more');
  await expect(rows.first()).toHaveAttribute('data-model-id', 'comparison-9');
  await expect(answerMark(page, 9).locator('text.model-name')).toHaveText('Model 10');
  // The fastest of all is beaten on price and ability and has its own row.
  await openEntry(page, entryNamed('answer-not-drawn'));
  await expect(rows.last()).toHaveAttribute('data-model-id', 'comparison-10');
  await expect(rows.last()).toContainText('×6.0');
  await expect(rows.last()).not.toContainText('nearest');
  await expect(answerMark(page, 10).locator('text.model-name')).toHaveText('Model 11');
  // "Show all models" only adds drawings, also of a model no subscription offers.
  const data = comparisonFixture(5);
  for (const subscription of data.details.subscriptions) {
    subscription.reportedModels = subscription.reportedModels.filter(model => model !== 'comparison-5');
  }
  const receive = await openEntry(page, entryNamed('all-subscriptions'), 'en', data);
  await chooseModel(page, 4);
  await expect(rows.first()).toHaveAttribute('data-model-id', 'comparison-6');
  const said = () => page.evaluate(() => [document.querySelector('[data-role=te-verdict]').textContent,
    ...[...document.querySelectorAll('[data-role=te-answer]')].map(row => row.dataset.modelId)]);
  const before = await said();
  expect(await receive('appearance', { ...appearance, theme: 'day', reduceMotion: true, showAllModels: true })).toBe(true);
  await expect(page.locator('[data-role=te-effort-map] g[data-model-id="comparison-5"]')).toHaveCount(1);
  expect(await said()).toEqual(before);
  // Nor does it turn one offered model's levels into a comparison of models; the others are points to choose.
  const one = await openEntry(page, entryNamed('subscription-one'));
  const levels = await said();
  expect(await one('appearance', { ...appearance, theme: 'day', reduceMotion: true, showAllModels: true })).toBe(true);
  await expect(page.locator('[data-role=te-effort-map] [data-role=te-model-point]')).not.toHaveCount(0);
  expect(await said()).toEqual(levels);
});

test('#2855 second review 2: "not used" is said only where the local history was read', async ({ page }) => {
  const oneModel = () => {
    const data = entryNamed('subscription-one').data();
    delete data.history;
    return data;
  };
  const chart = page.locator('[data-role=te-effort-map]'), note = page.locator('[data-role=te-entry-note]');
  // Everything the page shows, and what its points and rows say to a pointer or a screen reader.
  const said = () => page.locator('[data-role=te-deck]').evaluate(deck => [deck.querySelector('.te-top').textContent,
    deck.querySelector('.te-lower').textContent, ...[...deck.querySelectorAll('.te-top [aria-label], .te-lower [aria-label]')]
      .map(node => node.getAttribute('aria-label')), ...[...deck.querySelectorAll('[title]')].map(node => node.title)].join(' | '));
  for (const [locale, noHistory] of [['en', 'no local history'], ['zh-CN', '没有本机历史']]) {
    const silent = async step => {
      await expect(note, step).toHaveText(noHistory);
      expect(await said(), step).not.toMatch(/not used|unused|没用过/i);
    };
    await openEntry(page, entryNamed('quota-only'), locale);
    await silent('at rest');
    // The lit point, then another one, then a pointer on a third.
    await chart.locator('g.lit circle').click();
    await expect(page.locator('[data-role=te-model-key][aria-pressed="true"]')).toHaveCount(1);
    await silent('the lit point chosen');
    await chart.locator('[data-role=te-model-point] circle').first().click({ force: true });
    await silent('another chosen');
    await chart.locator('[data-role=te-model-point]').last().focus();
    await expect(page.locator('[data-role=te-model-comparison]')).toBeVisible();
    await silent('a third pointed at');
    await openEntry(page, entryNamed('subscription-one'), locale, oneModel());
    await silent('one model');
  }
});

test('#2855 second review 3: every answer is named on the chart, clear of the axis', async ({ page }) => {
  test.setTimeout(120000);
  // With the longest names a catalogue carries, an answer finds room only where the lit name may also go.
  const long = data => {
    for (const model of data.details.publishedModels) model.name = model.name.replace('Model', 'Aurora Frontier Model');
    return data;
  };
  for (const locale of ['en', 'zh-CN']) {
    for (const [entry, rename] of entryCases().flatMap(entry => [[entry], [entry, long]])) {
      await openEntry(page, entry, locale, rename ? rename(entry.data()) : entry.data());
      const chart = page.locator('[data-role=te-effort-map]');
      expect(await chart.locator('g.answer').evaluateAll(marks => marks.filter(mark => !mark.querySelector('text.model-name'))
        .map(mark => mark.querySelector('title').textContent)), `${locale} ${entry.name}`).toEqual([]);
      // The axis is at 160 of the drawing: the lowest point stands 10 above it.
      const heights = await chart.locator('g.lit circle, g.secondary circle').evaluateAll(nodes => nodes.map(node => Number(node.getAttribute('cy'))));
      expect(Math.max(...heights), `${locale} ${entry.name}`).toBeLessThanOrEqual(150);
    }
  }
});

test('#2855 second review 4: the recommended star takes the accent beside the plate and on the chart', async ({ page }) => {
  for (const theme of ['day', 'night']) {
    for (const [name, star, paint] of [['subscription-two', '[data-role=te-verdict] i.star', 'color'],
      ['subscription-one', '[data-role=te-effort-map] text.model-name tspan.star', 'fill']]) {
      const receive = await openEntry(page, entryNamed(name));
      expect(await receive('appearance', { ...appearance, theme, reduceMotion: true })).toBe(true);
      const accent = await page.locator('[data-role=te-deck]').evaluate(deck => {
        const probe = deck.appendChild(document.createElement('i'));
        probe.style.color = 'var(--te-accent)';
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      });
      expect(accent).not.toBe(white);
      await expect(page.locator(star), `${theme} ${name}`).toHaveText('★');
      await expect(page.locator(star), `${theme} ${name}`).toHaveCSS(paint, accent);
    }
  }
});

test('#2855 second review 5: with the knob turned no answer stays lit, and the rings keep their note', async ({ page }) => {
  const chart = page.locator('[data-role=te-effort-map]'), note = page.locator('[data-role=te-entry-note]');
  for (const [locale, ring] of [['en', '○ not used'], ['zh-CN', '○ 没用过']]) {
    await openEntry(page, entryNamed('all-subscriptions'), locale);
    await expect(note).toHaveText(ring);
    for (const level of ['high', 'low']) {
      await detentKey(page, level).click();
      await expect(chart.locator('g.focus'), level).toHaveCount(1);
      await expect(chart.locator('g.answer'), level).toHaveCount(0);
      const others = await chart.locator('g.secondary circle, g.secondary text.model-name').evaluateAll(nodes => nodes.map(node =>
        node.tagName === 'text' ? getComputedStyle(node).fill : getComputedStyle(node).color));
      expect(others.length, level).toBeGreaterThan(0);
      expect(others, level).not.toContain(white);
      await expect(chart.locator('g.secondary .unused-model'), level).toHaveCount(3);
      await expect(note, level).toHaveText(ring);
      await endPreview(page);
    }
  }
});

// #3292: a missing published speed takes no view away. Three used models; Luna, which ran most, is the selected one.
// `segments` counts the pieces of effort lines: a line goes to no point without a speed, and across none.
const speedCases = [
  { name: 'one-model-no-speed', open: 5, atFloor: false, segments: 8, change: ([, sol]) => { for (const level of sol.efforts) level.time = null; } },
  { name: 'level-no-speed', open: 1, atFloor: true, segments: 10, change: ([luna]) => { luna.efforts[2].time = null; } },
  { name: 'no-speed', open: 15, atFloor: true, segments: 0, change: used => { for (const model of used) for (const level of model.efforts) level.time = null; } },
];
function speedFixture(change) {
  const { data, models, session } = ownerModels();
  const used = models.slice(0, 3);
  used.forEach((model, index) => model.efforts.forEach((level, rank) => { level.time = (40 + rank * 30) * [1, 1.8, .8][index]; }));
  change(used);
  data.details.publication.models = used;
  data.details.publishedModels = used;
  data.details.recentSessions = used.map((model, index) =>
    session(model.id, index, '2026-11-04T12:20:00Z', 'high', 40_000 - index * 10_000));
  return withEffortComparisons(data);
}

for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  for (const locale of ['en', 'zh-CN']) {
    for (const state of speedCases) {
      test(`TE display visual evidence: Models 3D ${state.name} ${finish} ${locale}`, async ({ page }) => {
        const out = process.env.COCKPIT_TE_VISUAL_OUT;
        const receive = await openOwnerModels(page, speedFixture(state.change), theme);
        expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
        const key = page.locator('[data-act=page3]');
        await key.press('Enter');
        await key.press('Enter');
        const chart = page.locator('[data-role=te-effort-map]');
        await expect(chart).toHaveAttribute('data-view', 'wireframe');
        const [word, view3D, legend] = locale === 'en' ?
          ['no speed', '3D', 'Floor: cost × speed · height: ability'] : ['无速度', '立体', '底面：成本 × 速度 · 高度：能力'];
        await expect(page.locator('.te-screen > .te-top > .te-screen-title')).toContainText(view3D);
        await expect(page.locator('.te-map-header small')).toHaveText([legend]);
        // The mark's legend stands where "not used" stands on the flat chart.
        await expect(page.locator('[data-role=te-entry-note]')).toHaveText('○ ' + word);
        // Every level without a speed is an open mark that says so on hover, and no other point says it.
        const open = chart.locator('circle.no-speed');
        await expect(open).toHaveCount(state.open);
        expect(await open.evaluateAll(nodes => nodes.map(node => node.getAttribute('r')))).toEqual(Array(state.open).fill('3.5'));
        const titles = await chart.locator('title').allTextContents();
        expect(titles.filter(title => title.includes(' · ' + word))).toHaveLength(state.open);
        await expect(chart.locator('g:has(> circle.no-speed) > title')).toHaveCount(state.open);
        // Every model keeps its pole and its name. Without a speed the selected one stands on the floor of the speed axis.
        await expect(chart.locator('polyline.te-pole')).toHaveCount(3);
        await expect(chart.locator('[data-role=te-rocket]')).toHaveCount(3);
        await expect(chart.locator('.model-name')).toHaveCount(3);
        const foot = await chart.locator('g.focus polyline.te-pole').evaluate(node => Number(node.getAttribute('points').split(' ')[0].split(',')[1]));
        if (state.atFloor) expect(foot).toBe(166);
        else expect(foot).toBeLessThan(166);
        const drawn = await chart.evaluate(svg => ({
          lines: [...svg.querySelectorAll(':is(g.focus, g.secondary) > polyline:not(.te-pole, .te-label-leader)')]
            .map(line => line.getAttribute('points').split(' ')),
          open: [...svg.querySelectorAll('circle.no-speed')].map(node =>
            Number(node.getAttribute('cx')).toFixed(1) + ',' + Number(node.getAttribute('cy')).toFixed(1)),
        }));
        expect(drawn.lines.reduce((count, line) => count + line.length - 1, 0)).toBe(state.segments);
        expect(drawn.lines.flat().filter(vertex => drawn.open.includes(vertex))).toEqual([]);
        if (out) {
          await mkdir(out, { recursive: true });
          await page.mouse.move(0, 0);
          await page.evaluate(() => document.fonts.ready);
          await page.locator('[data-role=te-deck]').screenshot({
            path: join(out, `models-3d-${state.name}-${finish}-${locale}-1x.png`), scale: 'device', animations: 'disabled' });
        }
      });
    }
  }
}

// #3292 design review: states one step from the three above. Luna is the selected model, Sol the second; both were used at High.
const speedDetails = [
  { name: 'knob-no-speed', knob: 'xhigh', dots: 0, change: ([luna]) => { luna.efforts[3].time = null; } },
  { name: 'no-pole', dots: 1, change: ([, sol]) => { sol.efforts = [sol.efforts[1]]; } },
  { name: 'between-no-speed', dots: 1, change: ([, sol]) => { sol.efforts[0].time = null; sol.efforts[2].time = null; } },
];

/** The chart's points and rockets as painted: whether each centre pixel is its line colour or the screen. */
async function paintedPoints(page) {
  const chart = page.locator('[data-role=te-effort-map]');
  await still(page);
  await page.mouse.move(0, 0);
  const circles = await chart.evaluate(svg => {
    const rgb = value => value.match(/[\d.]+/g).slice(0, 3).map(Number);
    const screen = rgb(getComputedStyle(svg.querySelector('[data-role=te-rocket]')).fill);
    return [...svg.querySelectorAll('circle')].map(node => {
      let alpha = 1;
      for (let at = node; at !== svg; at = at.parentElement) alpha *= Number(getComputedStyle(at).opacity);
      const box = node.getBoundingClientRect();
      const line = rgb(getComputedStyle(node).color).map((value, index) => value * alpha + screen[index] * (1 - alpha));
      return { x: Math.floor(box.x + box.width / 2), y: Math.floor(box.y + box.height / 2), line, screen,
        open: node.classList.contains('no-speed'), title: node.parentElement.querySelector('title').textContent };
    });
  });
  const image = decodePng(await page.screenshot({ scale: 'css' }));
  return circles.map(circle => {
    const pixel = [...image.data.subarray((circle.y * image.width + circle.x) * image.channels).subarray(0, 3)];
    const is = colour => pixel.every((value, index) => Math.abs(value - colour[index]) <= 6);
    return { title: circle.title, open: circle.open, solid: is(circle.line), hollow: is(circle.screen), pixel };
  });
}

for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  test(`#3292 3D fills every level with a speed and leaves only a level without one hollow, ${finish}`, async ({ page }) => {
    for (const state of speedCases.filter(state => state.name !== 'no-speed')) {
      await openOwnerModels(page, speedFixture(state.change), theme);
      const key = page.locator('[data-act=page3]');
      await key.press('Enter');
      await key.press('Enter');
      await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', 'wireframe');
      for (const knob of [null, 'low']) {
        // Turned, the knob rings a level that has a speed.
        if (knob) {
          await detentKey(page, knob).click();
          await expect(page.locator('[data-role=te-effort-map] circle.preview:not(.no-speed)')).toHaveCount(1);
        }
        const points = await paintedPoints(page);
        const withSpeed = points.filter(point => !point.open);
        expect(withSpeed.length).toBeGreaterThan(0);
        expect(withSpeed.filter(point => !point.solid)).toEqual([]);
        expect(points.filter(point => point.open && !point.hollow)).toEqual([]);
      }
    }
  });
}

test('#3292 the 3D ring of an unused reference level has a solid centre when that level has a speed', async ({ page }) => {
  // Model 4 was not used and has no recommended or starred level, so its ring marks a reference level.
  const data = comparisonFixture(2);
  const unused = data.details.publishedModels[3];
  unused.recommended = '';
  unused.efforts.forEach(level => { level.star = false; });
  await openOwnerModels(page, data);
  const key = page.locator('[data-act=page3]');
  await key.press('Enter');
  await chooseModel(page, 3);
  await key.press('Enter');
  const chart = page.locator('[data-role=te-effort-map]');
  await expect(chart).toHaveAttribute('data-view', 'wireframe');
  await expect(chart.locator('g.focus circle.unused')).toHaveCount(1);
  const points = await paintedPoints(page);
  expect(points.filter(point => !point.solid)).toEqual([]);
});

test('#3292 no 3D dot of a level with a speed is painted before a rocket whose box contains it', async ({ page }) => {
  // Sol's current level stands just below Luna's M, so Sol's rocket reaches over the selected model's dot.
  const otherRocket = { name: 'other-rocket', change: ([luna, sol]) => Object.assign(sol.efforts[2],
    { cost: luna.efforts[1].cost, time: luna.efforts[1].time, ability: luna.efforts[1].ability - 4 }) };
  for (const state of [...speedCases, ...speedDetails, otherRocket]) {
    await openOwnerModels(page, speedFixture(state.change), 'night');
    const key = page.locator('[data-act=page3]');
    await key.press('Enter');
    await key.press('Enter');
    const chart = page.locator('[data-role=te-effort-map]');
    await expect(chart).toHaveAttribute('data-view', 'wireframe');
    expect(await chart.evaluate(svg => [...svg.querySelectorAll('circle:not(.no-speed)')].flatMap(dot => {
      const at = dot.getBoundingClientRect(), x = at.x + at.width / 2, y = at.y + at.height / 2;
      return [...svg.querySelectorAll('[data-role=te-rocket]')].filter(rocket => {
        const box = rocket.getBoundingClientRect();
        return dot.compareDocumentPosition(rocket) & Node.DOCUMENT_POSITION_FOLLOWING &&
          x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
      }).map(() => dot.parentElement.querySelector('title').textContent);
    })), state.name).toEqual([]);
  }
});

test('#3292 a 3D model with one published level, used at another, keeps a dot at its name and has no pole', async ({ page }) => {
  await openOwnerModels(page, speedFixture(used => { used[1].efforts = [used[1].efforts[1]]; used.length = 2; }));
  const key = page.locator('[data-act=page3]');
  await key.press('Enter');
  await key.press('Enter');
  const chart = page.locator('[data-role=te-effort-map]');
  await expect(chart).toHaveAttribute('data-view', 'wireframe');
  const single = chart.locator('g.secondary');
  await expect(single.locator('.model-name')).toHaveCount(1);
  await expect(single.locator('circle')).toHaveCount(1);
  await expect(single.locator('polyline.te-pole')).toHaveCount(0);
  // No name stands in empty space: each has a dot, a line or a pole in its group.
  expect(await chart.locator('.model-name').evaluateAll(names => names.filter(name =>
    !name.parentElement.querySelector('circle, polyline:not(.te-label-leader)')).map(name => name.textContent))).toEqual([]);
});

for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  for (const locale of ['en', 'zh-CN']) {
    for (const state of speedDetails) {
      test(`TE display visual evidence: Models 3D ${state.name} ${finish} ${locale}`, async ({ page }) => {
        const out = process.env.COCKPIT_TE_VISUAL_OUT;
        const receive = await openOwnerModels(page, speedFixture(state.change), theme);
        expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
        const key = page.locator('[data-act=page3]');
        await key.press('Enter');
        await key.press('Enter');
        const chart = page.locator('[data-role=te-effort-map]');
        await expect(chart).toHaveAttribute('data-view', 'wireframe');
        if (state.knob) {
          await detentKey(page, state.knob).click();
          await expect(chart.locator('circle.preview.no-speed')).toHaveCount(1);
        }
        await expect(chart.locator('polyline.te-pole')).toHaveCount(state.name === 'no-pole' ? 2 : 3);
        // Sol's one level with a speed that no line reaches is a solid dot.
        await expect(chart.locator('g.secondary circle.solid')).toHaveCount(state.dots);
        await expect(chart.locator('.model-name')).toHaveCount(3);
        await still(page);
        if (out) {
          await mkdir(out, { recursive: true });
          await page.mouse.move(0, 0);
          await page.evaluate(() => document.fonts.ready);
          await page.locator('[data-role=te-deck]').screenshot({
            path: join(out, `models-3d-${state.name}-${finish}-${locale}-1x.png`), scale: 'device', animations: 'disabled' });
        }
      });
    }
  }
}

// #3292: the note on open marks and a count of models without a score leave the 3D title whole.
for (const [name, unscored] of [['one-unscored', 1], ['ten-unscored', 10]]) {
  for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
    for (const locale of ['en', 'zh-CN']) {
      test(`TE display visual evidence: Models 3D count ${name} ${finish} ${locale}`, async ({ page }) => {
        const out = process.env.COCKPIT_TE_VISUAL_OUT;
        // Eight used models are scored, one without speed. The rest have no current score.
        const data = unscored === 10 ? teEdgeFixture('models-no-speed-unscored') : comparisonFixture(8 + unscored);
        if (unscored === 1) {
          Object.assign(data.details.publishedModels[8], { efforts: [], recommended: '' });
          data.details.publishedModels[0].efforts[0].time = null;
        }
        data.details.recentSessions.forEach((session, index) => { session.sessionRef = index.toString(16).padStart(16, '0'); });
        const receive = await openOwnerModels(page, data, theme);
        expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
        const key = page.locator('[data-act=page3]');
        await key.press('Enter');
        await key.press('Enter');
        await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', 'wireframe');
        const header = page.locator('.te-screen > .te-top > .te-screen-title');
        const parts = [header.locator('b'), header.locator('[data-role=te-entry-note]'),
          header.locator('.te-map-header small').first(), header.locator('[data-role=te-model-count]')];
        const texts = locale === 'en' ?
          ['Models · 3D', '○ no speed', 'Floor: cost × speed · height: ability', `${8 + unscored} used, ${unscored} without a score`] :
          ['模型 · 立体', '○ 无速度', '底面：成本 × 速度 · 高度：能力', `用过 ${8 + unscored} 个，${unscored} 个没有评分`];
        for (const [index, part] of parts.entries()) await expect(part).toHaveText(texts[index]);
        await still(page);
        // The legend can take its own line. Every part stays whole and clear of its neighbours.
        const boxes = [];
        for (const part of parts) {
          await expect(part).toBeVisible();
          expect(await part.evaluate(node => node.scrollWidth - node.clientWidth), await part.textContent()).toBeLessThanOrEqual(0);
          boxes.push(await part.boundingBox());
        }
        const row = await header.boundingBox();
        await expect(header).toHaveAttribute('data-wrap-legend', '');
        expect(boxes[2].y).toBeGreaterThanOrEqual(boxes[0].y + boxes[0].height);
        for (const [index, box] of boxes.entries()) {
          expect(box.x + box.width).toBeLessThanOrEqual(row.x + row.width);
          expect(box.y + box.height).toBeLessThanOrEqual(row.y + row.height);
          for (const other of boxes.slice(index + 1))
            expect(box.x + box.width <= other.x || other.x + other.width <= box.x ||
              box.y + box.height <= other.y || other.y + other.height <= box.y).toBe(true);
        }
        if (out) {
          await mkdir(out, { recursive: true });
          await page.mouse.move(0, 0);
          await page.evaluate(() => document.fonts.ready);
          await page.locator('[data-role=te-deck]').screenshot({
            path: join(out, `models-3d-count-${name}-${finish}-${locale}-1x.png`), scale: 'device', animations: 'disabled' });
        }
      });
    }
  }
}

// Pictures for the second design review: the states one action past rest, and those it had no picture of.
for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  for (const locale of ['en', 'zh-CN']) {
    test(`TE display visual evidence: Models entry combined reasons #3529 ${finish} ${locale}`, async ({ page }) => {
      await page.setViewportSize({ width: 580, height: 528 });
      const data = publishedFive(models => {
        Object.assign(models[1].efforts[1], { ability: 20, cost: .5, time: 15 });
      });
      const receive = await openEntry(page, entryNamed('all-subscriptions'), locale, data);
      expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
      await still(page);
      await page.evaluate(() => document.fonts.ready);
      const row = page.locator('.te-entry-row');
      await expect(row).toHaveCount(1);
      await expect(row).toHaveAttribute('data-model-id', 'comparison-1');
      const cells = row.locator('.te-entry-figure');
      await expect(cells.locator('strong')).toHaveText(['+100%', '×0.5', '×2.0']);
      const reasons = locale === 'en' ? ['Cheapest ↑', 'Top for less', 'fastest'] : ['更强最省', '更省里最强', '最快'];
      await expect(row.locator('[data-role=te-answer-why]')).toHaveCount(reasons.length);
      for (const [column, reason] of reasons.entries()) {
        const cell = cells.nth(column);
        const why = cell.locator('[data-role=te-answer-why]');
        await expect(why).toHaveText(reason);
        await expect(why).toBeVisible();
        const box = await cell.boundingBox(), label = await why.boundingBox();
        const figure = await cell.locator('strong').boundingBox();
        expect(label.x).toBeGreaterThanOrEqual(figure.x + figure.width);
        expect(label.x + label.width).toBeLessThanOrEqual(box.x + box.width);
        expect(label.y).toBeGreaterThanOrEqual(box.y);
        expect(label.y + label.height).toBeLessThanOrEqual(box.y + box.height);
      }
      const out = process.env.COCKPIT_TE_VISUAL_OUT;
      if (out) await page.locator('[data-role=te-deck]').screenshot({
        path: join(out, `models-entry-combined-reasons-${finish}-${locale}-1x.png`), scale: 'device', animations: 'disabled' });
    });

    test(`TE display visual evidence: Models entry further states ${finish} ${locale}`, async ({ page }) => {
      test.setTimeout(120000);
      const out = process.env.COCKPIT_TE_VISUAL_OUT;
      if (out) await mkdir(out, { recursive: true });
      const chart = page.locator('[data-role=te-effort-map]');
      const lit = chart.locator('g.lit .model-name'), note = page.locator('[data-role=te-entry-note]');
      const open = async (name, data) => {
        const receive = await openEntry(page, entryNamed(name), locale, data ?? entryNamed(name).data());
        expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
        await still(page);
      };
      const capture = async name => {
        if (!out) return;
        await page.mouse.move(0, 0);
        await page.evaluate(() => document.fonts.ready);
        await page.locator('[data-role=te-deck]').screenshot({
          path: join(out, `models-entry-${name}-${finish}-${locale}-1x.png`), scale: 'device', animations: 'disabled' });
      };
      for (const [name, model] of [['all-subscriptions', 4], ['nine-used', 8]]) {
        await open(name);
        await chooseModel(page, model);
        await expect(lit).toHaveText(`Model ${model + 1}`);
        await capture(`${name}-model-${model + 1}`);
      }
      const noHistory = locale === 'en' ? 'no local history' : '没有本机历史';
      await open('quota-only');
      await chart.locator('g.lit circle').click();
      await chart.locator('[data-role=te-model-point] circle').first().click({ force: true });
      await expect(note).toHaveText(noHistory);
      await capture('quota-only-chosen');
      await chart.locator('[data-role=te-model-point]').last().focus();
      await expect(page.locator('[data-role=te-model-comparison]')).toBeVisible();
      await capture('quota-only-pointed');
      const oneModel = entryNamed('subscription-one').data();
      delete oneModel.history;
      await open('subscription-one', oneModel);
      await expect(note).toHaveText(noHistory);
      await capture('one-model-no-history');
      await open('all-subscriptions');
      for (const level of ['high', 'low']) {
        await detentKey(page, level).click();
        await expect(chart.locator('g.focus')).toHaveCount(1);
        await capture(`knob-${level}`);
        await endPreview(page);
      }
      // A wide gain that competes with the cheapest stronger label.
      await open('subscription-own', ownAt(30));
      await capture('subscription-own-200');
      // At rest again, with published values the entry cases do not carry.
      const published = change => {
        const data = comparisonFixture(5);
        change(data.details.publishedModels);
        return withEffortComparisons(data);
      };
      const verdict = page.locator('[data-role=te-verdict]');
      for (const [name, change, shows] of [
        ['provisional', models => { models[0].efforts[1].provisional = true; },
          () => expect(page.locator('.te-lower')).toContainText(locale === 'en' ? 'not compared' : '不做比较')],
        ['no-speed', models => { for (const model of models) for (const level of model.efforts) level.time = null; },
          () => expect(page.locator('.te-entry-columns > span')).toHaveCount(2)],
        ['costs-less', models => { models[1].efforts[1].cost = .5; },
          () => expect(verdict).toHaveAttribute('data-verdict', 'stronger-cost-less')],
        ['costs-same', models => { models[1].efforts[1].cost = 1; },
          () => expect(verdict).toHaveAttribute('data-verdict', 'stronger-at-same-cost')],
        ['long-names', models => { for (const model of models) model.name = model.name.replace('Model', 'Aurora Frontier Model'); },
          () => expect(lit).toContainText('Aurora')],
      ]) {
        await open('all-subscriptions', published(change));
        await shows();
        await capture(name);
      }
      // The four states of the coordinator ruling on 2213b9b3.
      for (const [name, entry, data, showAll, model, shows] of [
        ['plans-nothing-stronger', 'all-subscriptions', plansUpTo(5), true, 4, () => expect(verdict).toHaveText(/plans|订阅内/)],
        ['plans-cost-more', 'all-subscriptions', cheaperOutside(), true, undefined, () => expect(verdict).toHaveText(/plans|订阅内/)],
        ['provisional-stronger', 'all-subscriptions', strongerLast(true), false, undefined,
          () => expect(page.locator('[data-role=te-verdict-note]')).toBeVisible()],
        ['not-scored', 'nine-used', oneUnscored(), false, undefined,
          () => expect(page.locator('[data-role=te-model-count]')).toHaveText(locale === 'en' ? '10 used, 1 without a score' : '用过 10 个，1 个没有评分')],
        ['long-names-rows', 'all-subscriptions', longNames(publishedFive(() => {})), false, 4,
          () => expect(page.locator('.te-entry-name').first()).toContainText('…')],
        ['long-names-pair', 'subscription-two', longNames(entryNamed('subscription-two').data()), false, undefined,
          () => expect(page.locator('.te-entry-names b')).toContainText('…')],
      ]) {
        const receive = await openEntry(page, entryNamed(entry), locale, data);
        expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true, showAllModels: showAll })).toBe(true);
        if (model !== undefined) await chooseModel(page, model);
        await still(page);
        await shows();
        await capture(name);
      }
    });
  }
}

// #2855, the third design review: its four required changes.
/** The one-subscription comparison with its cheapest stronger model at this ability (the lit one is at 10). */
function ownAt(ability) {
  const data = entryNamed('subscription-own').data();
  data.details.publishedModels[2].efforts[1].ability = ability;
  delete data.details.effortComparisons;
  return withEffortComparisons(data);
}
const publishedFive = change => {
  const data = comparisonFixture(5);
  change(data.details.publishedModels);
  return withEffortComparisons(data);
};

test('#2855 third review R1: the lit model\'s name is 14 px bold, also with the knob turned, and covers nothing', async ({ page }) => {
  test.setTimeout(120000);
  const chart = page.locator('[data-role=te-effort-map]');
  const font = locator => locator.evaluate(node => [getComputedStyle(node).fontSize, getComputedStyle(node).fontWeight]);
  const long = () => publishedFive(models => { for (const model of models) model.name = model.name.replace('Model', 'Aurora Frontier Model'); });
  for (const locale of ['en', 'zh-CN']) {
    for (const [state, name, data, model] of [['all-subscriptions', 'all-subscriptions'],
      ['nine-used-model-9', 'nine-used', undefined, 8], ['long-names', 'all-subscriptions', long()]]) {
      await openEntry(page, entryNamed(name), locale, data);
      if (model !== undefined) await chooseModel(page, model);
      const lit = chart.locator('g.lit text.model-name');
      await expect(lit, state).toHaveCSS('font-size', '14px');
      expect(await font(lit), state).toEqual(['14px', '700']);
      expect(await font(chart.locator('g.secondary text.model-name').first()), state).toEqual(['11px', '700']);
      // No label covers another label or a point. A name as long as these has no 14 px place that is also well apart
      // from the next point, so only the shorter ones are held to that.
      expect(await chart.evaluate(svg => {
        // A name's ink: its box without the line's spare leading.
        const box = node => { const { x, y, width, height } = node.getBBox(); return { x, y: y + 1.5, width, height: height - 3 }; };
        const touch = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
        const names = [...svg.querySelectorAll('.model-name')];
        return names.flatMap((name, i) => [
          ...names.slice(i + 1).filter(other => touch(box(name), box(other))).map(other => `${name.textContent} over ${other.textContent}`),
          ...[...svg.querySelectorAll('circle')].filter(point => touch(box(name), point.getBBox())).map(() => `${name.textContent} over a point`),
        ]);
      }), state).toEqual([]);
      if (state !== 'long-names') await expectEntryLabelsClear(chart);
      await detentKey(page, 'high').click();
      const turned = chart.locator('g.focus > text.model-name');
      await expect(turned, state).toHaveCount(1);
      expect(await font(turned), state).toEqual(['14px', '700']);
      expect(await chart.evaluate(svg => {
        const name = svg.querySelector('g.focus > text.model-name').getBBox();
        return [...svg.querySelectorAll('text:not(.model-name)'), ...svg.querySelectorAll('g.secondary text.model-name')].filter(node => {
          const other = node.getBBox();
          // Without the line's spare leading.
          return name.x < other.x + other.width && other.x < name.x + name.width &&
            name.y + 1.5 < other.y + other.height - 1.5 && other.y + 1.5 < name.y + name.height - 1.5;
        }).map(node => node.textContent);
      }), state + ' turned').toEqual([]);
      await endPreview(page);
    }
  }
});

test('#3217: pressing Models again with quota only still draws a chart, not an empty sentence', async ({ page }) => {
  await openEntry(page, entryNamed('quota-only'));
  const chart = page.locator('svg.te-effort-map');
  await expect(chart).toHaveAttribute('data-view', 'ladder');
  await page.locator('[data-act=page3]').press('Enter');
  await still(page);
  await expect(chart).toHaveAttribute('data-view', 'wireframe');
  await expect(chart.locator('[data-role=te-model-point]').first()).toBeVisible();
  await expect(page.locator('p[data-role=te-effort-map]')).toHaveCount(0);
});

test('#2855 third review R2: the hint offers 3D if and only if a press on Models gives it', async ({ page }) => {
  test.setTimeout(120000);
  const chart = page.locator('[data-role=te-effort-map]');
  const hint = page.locator('.te-lower .te-compare-head small');
  const threeD = /3D|立体/;
  const noSpeed = () => publishedFive(models => { for (const model of models) for (const level of model.efforts) level.time = null; });
  for (const locale of ['en', 'zh-CN']) {
    for (const [state, name, data, choose, gives] of [['all-subscriptions', 'all-subscriptions', undefined, undefined, true],
      ['no-speed', 'all-subscriptions', noSpeed, undefined, true], ['quota-only', 'quota-only', undefined, undefined, true],
      ['quota-only-chosen', 'quota-only', undefined, 7, true]]) {
      const open = async () => {
        await openEntry(page, entryNamed(name), locale, data?.());
        if (choose !== undefined) await chooseModel(page, choose);
      };
      await open();
      // The forms the hint may take; which of them is printed depends on the room.
      const forms = (await hint.count()) ? await hint.getAttribute('data-forms') : '';
      expect(threeD.test(forms), `${locale} ${state} offers`).toBe(gives);
      if (!gives) expect(await page.locator('.te-lower').textContent(), `${locale} ${state}`).not.toMatch(threeD);
      await page.locator('[data-act=page3]').press('Enter');
      await still(page);
      expect(await chart.getAttribute('data-view') === 'wireframe', `${locale} ${state} draws`).toBe(gives);
      // With nothing to plot in 3D, nothing offers it after the press either.
      if (!gives) expect(await page.locator('.te-lower').textContent(), `${locale} ${state} after`).not.toMatch(threeD);
      // The knob's own hint follows the same rule.
      if (name === 'all-subscriptions') {
        await open();
        const release = await holdCurrentLevel(page);
        if (gives) await expect(hint).toHaveText(threeD);
        else await expect(hint).toHaveText(locale === 'en' ? 'Turn to compare' : '转旋钮比较');
        await release();
      }
    }
  }
});

test('#2855 third review R3 and #3998: the cheapest stronger label uses the first cell with room', async ({ page }) => {
  await page.setViewportSize({ width: 580, height: 528 });
  const row = page.locator('[data-role=te-answer][data-answer=cheapestStronger]');
  const why = row.locator('[data-role=te-answer-why][data-column="0"]');
  const checkPlacement = () => why.evaluate(node => {
    const cells = [...node.closest('.te-entry-row').querySelectorAll('.te-entry-figure')];
    const actual = node.hidden ? -1 : cells.indexOf(node.parentElement);
    const label = node.cloneNode(true);
    node.hidden = true;
    label.hidden = false;
    const expected = cells.slice(0, 2).findIndex(cell => {
      cell.append(label);
      const bounds = cell.getBoundingClientRect();
      const figure = cell.querySelector('strong').getBoundingClientRect();
      const word = label.getBoundingClientRect();
      label.remove();
      return word.left >= figure.right && word.right <= bounds.right &&
        word.top >= bounds.top && word.bottom <= bounds.bottom;
    });
    node.hidden = actual === -1;
    return { actual, expected };
  });
  for (const [ability, gain] of [[20, '+100%'], [30, '+200%']]) {
    for (const [locale, word] of [['en', 'Cheapest ↑'], ['zh-CN', '更强最省']]) {
      await openEntry(page, entryNamed('subscription-own'), locale, ownAt(ability));
      await expect(row.locator('strong').first()).toHaveText(gain);
      await expect(why).toHaveText(word);
      await expect(why).toBeVisible();
      const { actual, expected } = await checkPlacement();
      expect(actual, `${locale} ${gain}`).toBe(0);
      expect(actual, `${locale} ${gain}`).toBe(expected);
    }
  }
  // A shorter gain leaves more room beside the ability.
  await openEntry(page, entryNamed('all-subscriptions'));
  await expect(why).toHaveText('Cheapest ↑');
  await expect(why).toBeVisible();
  const { actual, expected } = await checkPlacement();
  expect(actual).toBe(0);
  expect(actual).toBe(expected);
});

test('#2855 third review R4: with a ring drawn the count over the chart says that it counts the used', async ({ page }) => {
  const count = page.locator('[data-role=te-model-count]'), chart = page.locator('[data-role=te-effort-map]');
  const used = chart.locator('.used-model, [data-role=te-selected-used-point]'), rings = chart.locator('.unused-model');
  for (const [locale, models, counted] of [['en', '9 models', '9 used'], ['zh-CN', '9 个模型', '用过 9 个']]) {
    const receive = await openEntry(page, entryNamed('nine-used'), locale);
    await expect(rings).toHaveCount(0);
    await expect(count).toHaveText(models);
    await chooseModel(page, 8);
    await expect(used).toHaveCount(9);
    await expect(rings).toHaveCount(1);
    await expect(count).toHaveText(counted);
    expect(await receive('appearance', { ...appearance, locale, theme: 'day', reduceMotion: true, showAllModels: true })).toBe(true);
    await expect(rings).not.toHaveCount(1);
    await expect(count).toHaveText(counted);
  }
});

// The fixtures of the four states the coordinator ruled on, also captured by the further states above.
/** No subscription offers Model `from`+1 and up: only "show all models" draws them. */
function plansUpTo(from, change = () => {}) {
  const data = publishedFive(change);
  for (const subscription of data.details.subscriptions) {
    subscription.reportedModels = subscription.reportedModels.filter(id => Number(id.split('-')[1]) < from);
  }
  return data;
}
/** Every stronger model in the plans costs more than Model 1; Model 6, outside them, costs half. */
const cheaperOutside = () => plansUpTo(5, models => { models[5].efforts[1].cost = .5; });
/** The lit Model 1 is the strongest of all but Model 11, whose ability may be tentative. */
const strongerLast = provisional => publishedFive(models => {
  models[0].efforts[1].ability = 90;
  Object.assign(models[10].efforts[1], { ability: 95, provisional });
});
/** Ten models ran; the last has no published score. */
function oneUnscored() {
  const data = comparisonFixture(10);
  for (const level of data.details.publishedModels[9].efforts) level.ability = null;
  delete data.details.effortComparisons;
  return withEffortComparisons(data);
}
/** Long names; two share a long beginning, one ends in a version and a size word. */
const longNames = data => {
  for (const model of data.details.publishedModels) model.name = model.name.replace('Model', 'Aurora Frontier Research Model');
  data.details.publishedModels[3].name = 'DeepSeek Frontier Preview V4.1 Flash';
  return data;
};

async function expectKnobHint(page, locale) {
  const heading = page.locator('.te-lower .te-compare-head');
  await expect(heading.locator('[data-role=te-entry-hint]')).toHaveAttribute('hidden', '');
  await page.locator('[data-role=te-dial]').hover();
  const hint = heading.locator('[data-role=te-knob-hint]');
  await expect(hint).toContainText(locale === 'en' ? 'Turn the edge' : '沿旋钮边缘转');
  const box = await hint.boundingBox();
  const head = await heading.boundingBox();
  const glass = await page.locator('.te-lower').boundingBox();
  expect(box.x).toBeCloseTo(head.x);
  expect(box.width).toBeCloseTo(head.width);
  expect(box.y).toBeGreaterThanOrEqual(glass.y);
  expect(box.y + box.height).toBeLessThanOrEqual(glass.y + glass.height);
  expect(await hint.evaluate(node => {
    const text = document.createRange();
    text.selectNodeContents(node);
    return text.getClientRects().length === 1 && node.scrollWidth <= node.clientWidth &&
      !node.textContent.includes('…');
  })).toBe(true);
  for (const part of ['te-base', 'te-verdict']) {
    await expect(heading.locator(`[data-role=${part}]`)).toHaveCSS('opacity', '0');
  }
}

test('#3217: the knob hint uses the heading when the long name hides the entry hint', async ({ page }) => {
  const entry = entryNamed('subscription-two');
  await openEntry(page, entry, 'en', longNames(entry.data()));
  await expectKnobHint(page, 'en');
});

// #3217: the design pictures of three states. A hosted Mac window cannot be relied on to draw keyboard focus in its web
// view, so the page's own WebKit run takes them. A page timer is an animation with no keyframes: waiting for it, or
// disabling animations, would end the knob hint before its picture.
const drawn = deck => deck.evaluate(node => document.fonts.ready.then(() => Promise.all(node.getAnimations({ subtree: true })
  .filter(animation => animation.effect.getKeyframes().length && Number.isFinite(animation.effect.getComputedTiming().endTime))
  .map(animation => animation.finished.catch(() => undefined)))));

test.describe('#3217 pictures', () => {
  test.use({ deviceScaleFactor: 2 });
  for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
    for (const [locale, tag] of [['en', 'en-US'], ['zh-CN', 'zh-CN']]) {
      test(`#3217: pictures of the level focus and the level after Enter (${finish}, ${tag})`, async ({ page }, testInfo) => {
        await openShellModels(page, teEdgeFixture('models-level-focus'), theme, locale);
        const deck = page.locator('[data-role=te-deck]');
        await expect(deck).toHaveAttribute('data-finish', finish);
        const focused = page.locator('svg.te-effort-map [data-level]:focus-visible');
        const shoot = async (name, level) => {
          await drawn(deck);
          await expect(focused).toHaveCount(1);
          await expect(focused).toHaveAttribute('data-level', level);
          await expect(focused.locator('circle')).toHaveCSS('outline-style', 'solid');
          await expect(focused.locator('circle')).toHaveCSS('outline-width', '1px');
          await deck.screenshot({ path: testInfo.outputPath(`deck-models-${name}-${finish}-${tag}.png`) });
        };
        await page.locator('[data-role=te-screen]').focus();
        await page.keyboard.press('ArrowDown');
        await expect(focused).toHaveAttribute('data-level', 'low');
        await page.keyboard.press('ArrowRight');
        await expect(focused).toHaveAttribute('data-level', 'medium');
        await expect(focused).toHaveClass(/lit/);
        await page.keyboard.press('ArrowRight');
        await shoot('level-focus', 'high');
        await page.keyboard.press('Enter');
        await expect.poll(() => page.evaluate(() => window.frames.at(-1).previewTier)).toBe('H');
        await expect(focused.locator('circle.preview')).toHaveCount(1);
        await shoot('level-after-enter', 'high');
      });

      test(`#3217: pictures of the knob hint under long names (${finish}, ${tag})`, async ({ page }, testInfo) => {
        const receive = await openOwnerModels(page, teEdgeFixture('models-knob-hint'), theme);
        expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
        await page.locator('[data-act=page3]').press('Enter');
        await page.locator('[data-act="0"]').press('Enter');
        await still(page);
        const deck = page.locator('[data-role=te-deck]');
        await expect(deck).toHaveAttribute('data-finish', finish);
        await expectKnobHint(page, locale);
        await drawn(deck);
        await deck.screenshot({ path: testInfo.outputPath(`deck-models-knob-hint-long-name-${finish}-${tag}.png`) });
        // Still shown once the picture is taken, so the picture has it.
        await expect(page.locator('[data-role=te-knob-hint]')).toBeVisible();
      });
    }
  }
});

test('#3217: the level buttons stand in effort order on the folded chart too, so the chart\'s Tab stop stays', async ({ page }) => {
  await openLevels(page);
  const levels = page.locator('svg.te-effort-map [data-level]');
  const stop = page.locator('svg.te-effort-map [tabindex="0"]');
  const order = () => levels.evaluateAll(nodes => nodes.map(node => node.dataset.level));
  const efforts = await page.locator('[data-role=te-detent-key]').evaluateAll(keys => keys.map(key => key.dataset.act.slice('effort:'.length)));
  const folded = await order(), first = await stop.getAttribute('data-level');
  expect(folded.length).toBeGreaterThan(1);
  expect(folded).toEqual(efforts.filter(effort => folded.includes(effort)));
  await expect(page.locator('svg.te-effort-map g.lit[data-level]')).toHaveCount(1);
  await detentKey(page, folded.at(-1)).click();
  await still(page);
  await expect(page.locator('svg.te-effort-map g.lit')).toHaveCount(0);
  expect(await order()).toEqual(folded);
  await expect(stop).toHaveAttribute('data-level', first);
});

// #2855, the coordinator ruling on the design check at 2213b9b3: its four required changes.
// Nothing of the head leaves the glass, is cut, or reaches the column titles under it.
const expectHeadClear = async (page, step) => expect(await page.locator('.te-lower').evaluate(lower => {
  const glass = document.querySelector('[data-role=te-screen]').getBoundingClientRect();
  const parts = [...lower.querySelectorAll('[data-role=te-base], [data-role=te-verdict], [data-role=te-verdict-note], [data-role=te-entry-hint]:not([hidden])')];
  const titles = lower.querySelector('.te-entry-columns > span').getBoundingClientRect();
  return parts.filter(node => {
    const box = node.getBoundingClientRect();
    return node.scrollWidth > node.clientWidth + 1 || box.left < glass.left || box.right > glass.right || box.bottom > titles.top;
  }).map(node => node.textContent);
}), step).toEqual([]);

for (const locale of ['en', 'zh-CN']) {
  const zh = locale === 'zh-CN';

  test(`#2855 ruling 1: long names are cut in the middle, so the answers and the pair stay apart (${locale})`, async ({ page }) => {
    // The name's own ink, in fractions, against the box that would cut it: under a point too wide already draws "…".
    const fits = async (locator, step) => expect(await locator.evaluate(node => {
      const ink = document.createRange();
      ink.selectNodeContents(node);
      const style = getComputedStyle(node);
      const room = (node.closest('.te-entry-name') ?? node).getBoundingClientRect().width -
        parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      return ink.getBoundingClientRect().width - room;
    }), step).toBeLessThanOrEqual(.1);
    // Model 5 lit, the three rows name three models.
    await openEntry(page, entryNamed('all-subscriptions'), locale, longNames(publishedFive(() => {})));
    await chooseModel(page, 4);
    const names = page.locator('.te-entry-row .te-entry-name .te-name');
    await expect(names).toHaveText([/^Aurora.*… 6$/, /^Dee.*… V4\.1 Flash$/, /^Aurora.*… 1$/]);
    for (const name of await names.all()) await fits(name, await name.textContent());
    await expect(page.locator('.te-entry-row .te-entry-name').first()).toHaveAttribute('title', /^Aurora Frontier Research Model 6 /);
    // Two models and no more: the pair's two names, and the plate where the head leaves it less than its name.
    await openEntry(page, entryNamed('subscription-two'), locale, longNames(entryNamed('subscription-two').data()));
    for (const [selector, ends] of [['.te-entry-names b', /^Aurora.*… 3$/], ['.te-entry-names small', /^Aurora.*… 1$/]]) {
      await expect(page.locator(selector)).toHaveText(ends);
      await fits(page.locator(selector), selector);
    }
    // In the head the other model's name leaves the plate its half of the line.
    const plate = page.locator('[data-role=te-base]');
    await expect(page.locator('[data-role=te-verdict]')).toHaveText(/^Aurora.*… 3 ★M$/);
    await expect(plate).toHaveText(zh ? /^比 Aurora.*… 1 ★M$/ : /^vs Aurora.*… 1 ★M$/);
    await fits(plate, 'plate');
    await expectHeadClear(page, 'pair');
    // A name with room stays whole.
    await openEntry(page, entryNamed('all-subscriptions'), locale);
    await expect(names.first()).toHaveText('Model 2');
    await expect(plate).toHaveText(zh ? '比 Model 1 ★M' : 'vs Model 1 ★M');
  });

  test(`#2855 ruling 2: a drawn extra model that would change the answer makes the head name its scope (${locale})`, async ({ page }) => {
    const verdict = page.locator('[data-role=te-verdict]');
    const showAll = receive => receive('appearance', { ...appearance, locale, theme: 'day', reduceMotion: true, showAllModels: true });
    for (const [state, data, choose, plain, scoped] of [
      // Model 5 is the strongest the plans offer; the drawn extra ones are stronger.
      ['nothing stronger', plansUpTo(5), 4, zh ? '没有更强的' : 'Nothing stronger',
        zh ? '订阅内没有更强的' : 'In your plans: nothing stronger'],
      ['all cost more', cheaperOutside(), undefined, zh ? '更强的都更贵' : 'Stronger ones all cost more',
        zh ? '订阅内更强的都更贵' : 'In your plans: stronger ones all cost more'],
    ]) {
      const receive = await openEntry(page, entryNamed('all-subscriptions'), locale, data);
      if (choose !== undefined) await chooseModel(page, choose);
      await expect(verdict, state).toHaveText(plain);
      expect(await showAll(receive)).toBe(true);
      await expect(verdict, state).toHaveText(scoped);
      await still(page);
      await expectHeadClear(page, state);
    }
    // Drawn extra models that are stronger and dearer leave "all cost more" true as it stands.
    const receive = await openEntry(page, entryNamed('all-subscriptions'), locale, plansUpTo(5));
    expect(await showAll(receive)).toBe(true);
    await expect(page.locator('[data-role=te-effort-map] g[data-model-id="comparison-10"]')).toHaveCount(1);
    await expect(verdict).toHaveText(zh ? '更强的都更贵' : 'Stronger ones all cost more');
  });

  test(`#2855 ruling 3: a stronger provisional model is said not to be compared (${locale})`, async ({ page }) => {
    const note = page.locator('[data-role=te-verdict-note]'), verdict = page.locator('[data-role=te-verdict]');
    const words = zh ? '（暂定的未比较）' : '(provisional not compared)';
    await openEntry(page, entryNamed('all-subscriptions'), locale, strongerLast(true));
    await expect(verdict).toHaveText(zh ? '没有更强的' : 'Nothing stronger');
    await expect(note).toHaveText(words);
    await expect(note).toBeVisible();
    await expectHeadClear(page, 'nothing stronger');
    // No new mark on the chart.
    await expect(page.locator('[data-role=te-effort-map]')).not.toContainText(zh ? '暂定' : /provisional/i);
    await openEntry(page, entryNamed('all-subscriptions'), locale, publishedFive(models => { models[1].efforts[1].provisional = true; }));
    await expect(verdict).toHaveText(zh ? '更强的都更贵' : 'Stronger ones all cost more');
    await expect(note).toHaveText(words);
    await expectHeadClear(page, 'all cost more');
    // A tentative ability below the lit model's changes nothing that is said.
    await openEntry(page, entryNamed('all-subscriptions'), locale, publishedFive(models => {
      models[0].efforts[1].ability = 90;
      models[10].efforts[1].provisional = true;
    }));
    await expect(verdict).toBeVisible();
    await expect(note).toHaveCount(0);
  });

  test(`#2855 ruling 4: the count says how many used models have no score (${locale})`, async ({ page }) => {
    await openEntry(page, entryNamed('nine-used'), locale, oneUnscored());
    const count = page.locator('[data-role=te-model-count]');
    await expect(page.locator('[data-role=te-effort-map] :is(.used-model, [data-role=te-selected-used-point])')).toHaveCount(9);
    await expect(count).toHaveText(zh ? '用过 10 个，1 个没有评分' : '10 used, 1 without a score');
    // The title line holds it beside the legend.
    expect(await page.locator('.te-screen-title').evaluate(title => {
      const glass = document.querySelector('[data-role=te-screen]').getBoundingClientRect();
      return [...title.querySelectorAll('h1, h2, small, b, span')].filter(node => node.getClientRects().length &&
        (node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).overflow !== 'visible' ||
          node.getBoundingClientRect().right > glass.right + .5)).map(node => node.textContent);
    })).toEqual([]);
  });
}

// #2855, the design check at b07ffe53: the lower area never scrolls, whatever the head has to say.
for (const locale of ['en', 'zh-CN']) {
  test(`#2855 the lower area never scrolls with the longest name, under scroll bars that take room (${locale})`, async ({ page }) => {
    test.setTimeout(120000);
    // macOS can draw scroll bars that take room, and one that came with a measurement then stays. Linux draws none unless told.
    await page.addInitScript(() => addEventListener('DOMContentLoaded', () => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync('::-webkit-scrollbar { width:15px; height:15px }');
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }));
    // Longer than the plate has room for in either language.
    const named = data => {
      for (const model of data.details.publishedModels) model.name = model.name.replace('Model', 'Aurora Frontier Research Preview Extended Model');
      return data;
    };
    const published = (change = () => {}) => () => named(publishedFive(change));
    const plans = change => () => named(plansUpTo(5, change));
    const words = (en, zh) => locale === 'en' ? en : zh;
    for (const [state, { entry = 'all-subscriptions', data, showAll = false, lit, note = false, rows = 1 }, said] of [
      ['cost more', { data: published() }, words('Stronger ones all cost more', '更强的都更贵')],
      ['costs less', { data: published(models => { models[1].efforts[1].cost = .5; }) },
        words('A stronger one costs less', '有更强的还更便宜')],
      ['costs the same', { data: published(models => { models[1].efforts[1].cost = 1; }) },
        words('A stronger one costs the same', '有更强的，成本一样')],
      ['nothing stronger', { data: published(models => { models[0].efforts[1].ability = 90; }), rows: 2 }, words('Nothing stronger', '没有更强的')],
      ['plans, nothing stronger', { data: plans(), showAll: true, lit: 4, rows: 2 },
        words('In your plans: nothing stronger', '订阅内没有更强的')],
      ['plans, cost more, provisional', { data: plans(models => {
        models[5].efforts[1].cost = .5;
        Object.assign(models[10].efforts[1], { ability: 95, provisional: true });
      }), showAll: true, note: true }, words('In your plans: stronger ones all cost more', '订阅内更强的都更贵')],
      ['levels', { entry: 'subscription-one', data: () => named(entryNamed('subscription-one').data()), rows: 2 },
        words('Stronger levels all cost more', '更强的档位都更贵')],
    ]) {
      const receive = await openEntry(page, entryNamed(entry), locale, data());
      if (showAll) expect(await receive('appearance', { ...appearance, locale, theme: 'day', reduceMotion: true, showAllModels: true })).toBe(true);
      if (lit !== undefined) await chooseModel(page, lit);
      await still(page);
      expect(await page.evaluate(() => {
        const probe = document.body.appendChild(document.createElement('div'));
        probe.style.width = '100px';
        probe.style.overflow = 'scroll';
        const taken = probe.offsetWidth - probe.clientWidth;
        probe.remove();
        return taken;
      }), 'the scroll bars of this test take room').toBe(15);
      await expect(page.locator('[data-role=te-verdict]'), state).toHaveText(said);
      await expect(page.locator('[data-role=te-verdict-note]'), state).toHaveCount(note ? 1 : 0);
      await expect(page.locator('[data-role=te-base]'), state).toHaveAttribute('title', /Preview Extended Model/);
      await expect(page.locator('.te-entry-row'), state).toHaveCount(rows);
      expect(await page.locator('.te-lower').evaluate(lower => {
        const area = lower.getBoundingClientRect();
        return {
          wider: Math.max(0, lower.scrollWidth - lower.clientWidth), taller: Math.max(0, lower.scrollHeight - lower.clientHeight),
          cut: [...lower.querySelectorAll('h2 > :not([hidden]), .te-entry-name, .te-entry-figure')].filter(node => {
            const box = node.getBoundingClientRect();
            return box.right > area.left + lower.clientWidth || box.bottom > area.top + lower.clientHeight ||
              node.matches('[data-role^=te-verdict]') && node.scrollWidth > node.clientWidth + 1;
          }).map(node => node.textContent.trim()),
        };
      }), state).toEqual({ wider: 0, taller: 0, cut: [] });
    }
  });
}

// The formal review of #2855: a capped ranking leaves offered models off its list. They are still compared, and a ring
// of one never says it was not used.
// Two used. Model 3, which neither subscription ran, is stronger than the lit one and costs less.
const cappedFeed = cap => {
  const data = comparisonFixture(2);
  data.details.publishedModels[2].efforts[1].cost = .5;
  withEffortComparisons(data);
  cap?.(data.details.effortComparisons);
  return data;
};
// Everything the glass says, also to a tooltip or a screen reader, but the count of unused points shown.
const glassSays = async page => (await page.locator('[data-role=te-screen]').evaluate(node => [node.textContent,
  ...[...node.querySelectorAll('[aria-label], [title], title')].flatMap(item =>
    [item.getAttribute('aria-label'), item.getAttribute('title'), item.localName === 'title' ? item.textContent : ''])]
  .join('\n'))).replaceAll('0 unused shown', '');

for (const [input, cap] of [['otherModels', comparisons => { for (const scope of comparisons.recent30d) scope.otherModels = 1; }],
  ['truncated', comparisons => { comparisons.truncated = true; }]]) {
  test(`#2855 formal review: a ranking with ${input} compares every offered model and calls none of them unused`, async ({ page }) => {
    const chart = page.locator('[data-role=te-effort-map]'), note = page.locator('[data-role=te-entry-note]');
    const verdict = page.locator('[data-role=te-verdict]');
    const read = async data => {
      await openEntry(page, entryNamed('all-subscriptions'), 'en', data);
      return { verdict: await verdict.textContent(),
        answers: await page.locator('[data-role=te-answer]').evaluateAll(nodes => nodes.map(node => node.dataset.modelId)),
        keys: await page.locator('[data-role=te-model-key]').evaluateAll(nodes => nodes.map(node => node.title)) };
    };
    const complete = await read(cappedFeed());
    expect([complete.verdict, complete.answers[0]]).toEqual(['A stronger one costs less', 'comparison-2']);
    await expect(note).toHaveText('○ not used');
    expect(await read(cappedFeed(cap))).toEqual(complete);
    // Of the models left out, only the one the answers name is drawn.
    await expect(chart.locator('g.answer[data-model-id="comparison-2"] circle.unknown-model')).toHaveCount(1);
    await expect(chart.locator('.unknown-model')).toHaveCount(1);
    await expect(chart.locator('.unused-model')).toHaveCount(0);
    await expect(note).toHaveCount(0);
    expect(await glassSays(page)).not.toMatch(/not used|unused/i);
    // Pointed at, it is compared without "not used"; pressed, it is lit and still not called that.
    await chart.locator('[data-role=te-model-point][data-model-id="comparison-2"]').focus();
    await expect(page.locator('[data-role=te-model-comparison]')).toBeVisible();
    expect(await glassSays(page)).not.toMatch(/not used|unused/i);
    await chooseModel(page, 2);
    await expect(chart.locator('g.lit .model-name')).toHaveText('Model 3');
    await expect(note).toHaveCount(0);
    expect(await glassSays(page)).not.toMatch(/not used|unused/i);
  });
}

test('#2855 formal review: with nothing ranked in a truncated answer, no key appears for a model left out', async ({ page }) => {
  await openEntry(page, entryNamed('all-subscriptions'), 'en', cappedFeed(comparisons => {
    comparisons.truncated = true;
    for (const scope of comparisons.recent30d) scope.models = [];
  }));
  await expect(page.locator('[data-role=te-verdict]')).toBeVisible();
  await expect(page.locator('[data-role=te-model-key][title^="Model "]')).toHaveCount(0);
  await expect(page.locator('[data-role=te-entry-note]')).toHaveCount(0);
  expect(await glassSays(page)).not.toMatch(/not used|unused/i);
});

// The ruling on #2855: a lit model stays lit across a range change, also into a range that did not use it (#2119).
for (const [name, data] of [
  ['another model was', () => {
    const data = comparisonFixture(3);
    const comparisons = data.details.effortComparisons;
    comparisons.today = comparisons.today.map(scope => ({ ...scope,
      models: scope.models.filter(entry => entry.model !== 'comparison-0') }));
    return data;
  }],
  // Model 1 is running, so it is chosen; Model 2 was observed last, so it is the one the nothing-used view would light.
  ['nothing was', () => {
    const data = entryNamed('nothing-used-recent').data();
    const { sessionRef, source, model, subscriptionRef, lastObservedAt } = data.details.recentSessions[0];
    data.details.sessions = [{ sessionRef, source, model, effort: null, state: 'running', subscriptionRef,
      projectLabel: null, rate: null, lastObservedAt }];
    return data;
  }],
]) {
  test(`#2855 ruling: a lit model stays lit into a range where it was not used and ${name}`, async ({ page }) => {
    await openOwnerModels(page, data());
    await page.locator('[data-act=page3]').press('Enter');
    const lit = page.locator('[data-role=te-model-key][aria-pressed="true"]');
    await expect(lit).toHaveAttribute('title', 'Model 1');
    await page.getByRole('button', { name: 'Today', exact: true }).click();
    await expect(page.locator('[data-role=te-effort-map] g.lit circle.unused-model')).toHaveCount(1);
    await expect(lit).toHaveAttribute('title', 'Model 1');
    await page.locator('[data-act=page0]').press('Enter');
    await expect(lit).toHaveAttribute('title', 'Model 1');
  });
}
