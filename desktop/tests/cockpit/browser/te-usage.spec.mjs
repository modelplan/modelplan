// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { readFileSync } from 'node:fs';
import { PROVIDER_SCENARIOS } from '../fidelity/fixtures.mjs';
import { assertChartOrder } from '../chart-order.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell, historyOfSessions } from '../fixture.mjs';
import { withEffortComparisons } from '../te-comparison-fixture.mjs';
import { teEdgeFixture, unconfirmedScenes } from '../te-edge-fixture.mjs';

const now = new Date('2026-11-04T12:30:00Z');
const independentCost = JSON.parse(readFileSync(new URL('../../../../testdata/cost-fixture/independent-cost.json', import.meta.url), 'utf8'));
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

async function openUsage(page, data, instant = now) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(instant);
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

async function recordHeading(page, dailyFrom, {
  recordingSince = null, imported = false, subscription = false, local = false, stale = false, retained = false, countsOnly = false,
  peak = false, missing = false, unbucketed = false, allRead = false,
} = {}) {
  const data = usageSample();
  // An All total is marked "Incomplete" while a listed subscription has no reading (#3513).
  // "allRead" lists only Codex and Claude Code, the two that have one.
  if (allRead) data.projection.rows = data.projection.rows.slice(0, 2);
  const history = data.history;
  history.dailyFrom = dailyFrom;
  history.recordingSince = recordingSince;
  history.cost.daily = history.cost.daily.filter(entry => entry.at >= dailyFrom);
  if (imported) history.daily.push({ at: dailyFrom, source: 'codex', origin: 'import', observedOutputTokens: 500 });
  if (local) {
    const count = { measure: 'reader-total', tokens: 42, models: [] };
    history.localCounts = [{ source: 'codex', subscriptionRef: history.subscriptions[0].subscriptionRef,
      availability: 'ok', today: count, recent7d: count, recent30d: count }];
  }
  if (countsOnly) {
    history.subscriptions = [];
    delete history.cost;
  } else if (stale) history.cost.publicationStale = true;
  if (peak) data.details.peaks = [{ rowId: 'codex', startsAt: '2026-11-04T10:00:00Z', endsAt: '2026-11-04T11:00:00Z', status: 'confirmed' }];
  // A detected tool without a row waits; Cursor has records that the total leaves out.
  if (missing) history.providerHistory = [{ tool: 'antigravity', availability: 'consent_required' }, { tool: 'cursor', availability: 'not_counted' }];
  // A measured total above what the buckets add up to: the total stands, and no chart can be drawn under it.
  if (unbucketed) for (const entry of history.subscriptions) {
    const value = { state: 'measured', tokens: 5_000_000, unit: 'total', estimatedUsd: 2 };
    entry.usage = { today: value, recent7d: value, recent30d: value };
  }
  const receive = await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  if (subscription) await page.getByRole('button', { name: '1 · Codex' }).click();
  if (retained) {
    const nextDay = new Date('2026-11-05T12:00:00Z');
    await page.clock.setFixedTime(nextDay);
    expect(await receive('tick', { nowUnixMs: String(+nextDay), reason: 'deadline' })).toBe(true);
  }
  await page.getByRole('button', { name: subscription ? '7 days' : '30 days', exact: true }).click();
  const chart = page.locator('.te-screen > .te-lower [data-role=te-usage-chart]');
  return { chart, heading: chart.locator('h2'), receive };
}

async function captureRecordStart(page, testInfo, { heading, receive }, name, labels, verify) {
  const deck = page.locator('[data-role=te-deck]');
  for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
    for (const locale of ['en', 'zh-CN']) {
      expect(await receive('appearance', { ...appearance, theme, locale, reduceMotion: true })).toBe(true);
      await expect(deck).toHaveAttribute('data-finish', finish);
      // The live heading can be ready while the outgoing chart still covers it.
      await expect(deck.locator('.te-ghost')).toHaveCount(0);
      await expect(heading).toContainText(labels[locale]);
      await page.evaluate(() => document.fonts.ready);
      await deck.evaluate(root => Promise.all(root.getAnimations({ subtree: true })
        .filter(animation => Number.isFinite(animation.effect.getComputedTiming().endTime))
        .map(animation => animation.finished)));
      if (verify) await verify(locale);
      await page.screenshot({ path: testInfo.outputPath(`${name}-${finish}-${locale}.png`), scale: 'css' });
    }
  }
}

test('D63 All keeps the range heading with only a local count', async ({ page }, testInfo) => {
  const state = await recordHeading(page, '2026-11-02', { local: true, countsOnly: true });
  await expect(page.locator('.te-screen > .te-top .te-local-caption')).toHaveCount(1);
  const labels = { en: '30 days', 'zh-CN': '30天' };
  await captureRecordStart(page, testInfo, state, 'local-only', labels, async locale => {
    await expect(state.heading).toHaveText(labels[locale]);
  });
});

for (const [name, options] of [
  ['stale', { subscription: true, stale: true }],
  ['kept-stale', { subscription: true, stale: true, retained: true }],
  ['kept-local', { subscription: true, local: true, retained: true }],
  ['all-kept-stale', { stale: true, retained: true }],
  ['all-kept-local', { local: true, retained: true }],
  ['all-kept-local-stale', { local: true, retained: true, stale: true }],
  ['all-today-local-stale', { local: true, stale: true }],
  ['all-today-local-peak', { local: true, peak: true }],
  ['all-today-stale-peak', { stale: true, peak: true }],
  ['all-kept-local-stale-missing', { local: true, retained: true, stale: true, missing: true }],
  ['all-kept-local-stale-peak', { local: true, retained: true, stale: true, peak: true }],
  ['all-kept-missing-peak', { retained: true, missing: true, peak: true }],
  ['local-stale', { subscription: true, local: true, stale: true }],
  ['kept-local-stale', { subscription: true, local: true, retained: true, stale: true }],
]) {
  test(`D63 short record keeps the notes visible with ${name}`, async ({ page }, testInfo) => {
    const state = await recordHeading(page, options.subscription ? '2026-11-02' : '2026-10-26', options);
    const { chart, heading } = state;
    const labels = options.subscription ? { en: '7 days 3M tokens', 'zh-CN': '7天 3M token' } :
      { en: 'Since 10-26 12M tokens', 'zh-CN': '自 10-26 起 12M token' };
    await captureRecordStart(page, testInfo, state, name, labels, async locale => {
      const notes = heading.locator('small');
      if (options.retained) await expect(notes.locator('[data-role=te-usage-retained]')).toBeVisible();
      if (options.stale) await expect(chart.locator('[data-role=te-usage-price-stale]')).toBeVisible();
      await expect(notes).toContainText(options.subscription ? '≈$2.6' : '≈$12');
      const fits = async line => {
        const [scroll, client] = await line.evaluate(node => [node.scrollWidth, node.clientWidth]);
        expect(scroll, `${name} ${locale} needs ${scroll}px in ${client}px`).toBeLessThanOrEqual(client);
      };
      await fits(notes);
      const foot = chart.locator('[data-role=te-usage-waiting]');
      await expect(foot).toBeVisible();
      await fits(foot);
      // A wrapped heading does not overflow sideways: its text must be one line high, at most 18 pt.
      const height = await heading.evaluate(node => {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), boxes = [];
        while (walker.nextNode()) {
          const text = document.createRange();
          text.selectNodeContents(walker.currentNode);
          boxes.push(...text.getClientRects());
        }
        return Math.max(...boxes.map(box => box.bottom)) - Math.min(...boxes.map(box => box.top));
      });
      expect(height, `${name} ${locale} heading`).toBeLessThanOrEqual(18);
      if (!options.subscription) await expect(notes).toContainText(locale === 'en' ? '≈$12 est.' : '≈$12 估算');
      // A kept All total has no room for the peak legend beside its date.
      const peakBelow = options.peak && options.retained && !options.subscription;
      if (options.peak) await expect((peakBelow ? foot : notes).locator('.te-usage-peak')).toBeVisible();
      // A short record leaves the heading no room for the local-count note and the price warning.
      const [recorded, local, stale, peak, absent] = locale === 'en' ?
        ['Recorded since Nov 2', 'Local counts not included', 'Prices may be out of date', 'Hatch = peak',
          'Allow history: antigravity · Not counted: Cursor'] :
        ['自 11月2日 起记录', '不含本地计数', '价格可能已过期', '斜线 = 高峰', '历史待授权：antigravity · 未计入：Cursor'];
      const noteLine = [options.subscription && recorded, options.local && local, options.stale && stale, peakBelow && peak]
        .filter(Boolean).join(' · ');
      await expect.poll(() => foot.innerText()).toBe(options.missing ? absent + '\n' + noteLine : noteLine);
      // No line, and no hatch, reaches a column or the amount over it.
      await expect(chart.locator('.te-usage-amount').first()).toBeVisible();
      const clear = await chart.evaluate(node => {
        const bottom = node.querySelector('[data-role=te-usage-waiting]').getBoundingClientRect().bottom;
        const tops = [...node.querySelectorAll('.te-usage-amount, [data-role=te-usage-bar], .te-usage-slot > span')]
          .map(part => part.getBoundingClientRect().top);
        for (const slot of node.querySelectorAll('.te-usage-slot[data-peak=true]'))
          tops.push(slot.getBoundingClientRect().top + parseFloat(getComputedStyle(slot, '::before').top));
        return Math.min(...tops) - bottom;
      });
      expect(clear, `${name} ${locale}`).toBeGreaterThanOrEqual(0);
    });
  });
}

test('D63 a selected subscription with only a local count takes no ledger start', async ({ page }, testInfo) => {
  const state = await recordHeading(page, '2026-11-02', { subscription: true, local: true, countsOnly: true });
  const labels = { en: '7 days 42 tokens', 'zh-CN': '7天 42 token' };
  await captureRecordStart(page, testInfo, state, 'local-only-subscription', labels, async locale => {
    await expect(state.heading).toHaveText(labels[locale]);
    await expect(state.chart).not.toContainText(locale === 'en' ? 'Recorded since' : '起记录');
  });
});

for (const [name, options, lines] of [
  ['no-breakdown', { subscription: true }, 1],
  ['all-no-breakdown', { stale: true, missing: true }, 2],
]) {
  test(`D63 the lines under a short total stay clear of the no-breakdown sentence: ${name}`, async ({ page }, testInfo) => {
    const state = await recordHeading(page, options.subscription ? '2026-11-02' : '2026-10-26', { ...options, unbucketed: true });
    const labels = options.subscription ? { en: '7 days 5M tokens', 'zh-CN': '7天 5M token' } :
      { en: 'Since 10-26 10M tokens', 'zh-CN': '自 10-26 起 10M token' };
    await captureRecordStart(page, testInfo, state, name, labels, async locale => {
      const foot = state.chart.locator('[data-role=te-usage-waiting]');
      await expect(state.chart.locator('[data-role=te-usage-bar]')).toHaveCount(0);
      await expect.poll(async () => (await foot.innerText()).split('\n').length).toBe(lines);
      const sentence = state.chart.locator('p:not([data-role=te-usage-waiting])');
      await expect(sentence).toHaveText(locale === 'en' ? 'No time breakdown' : '没有时间明细');
      const [above, below] = await Promise.all([foot.boundingBox(), sentence.boundingBox()]);
      expect(below.y, `${name} ${locale}`).toBeGreaterThanOrEqual(above.y + above.height);
    });
  });
}

test('D63 a record shorter than 30 days labels the 30-day total with its start', async ({ page }, testInfo) => {
  const state = await recordHeading(page, '2026-10-26');
  await expect(state.heading).toContainText('Since 10-26 12M tokens');
  await captureRecordStart(page, testInfo, state, 'short-30d', { en: 'Since 10-26', 'zh-CN': '自 10-26 起' });
});

test('D63 imported history that starts earlier moves the start to the earliest day of either source', async ({ page }) => {
  const { heading } = await recordHeading(page, '2026-10-21', { imported: true, recordingSince: '2026-10-26T12:00:00Z' });
  await expect(heading).toContainText('Since 10-21');
});

test('D63 the Chinese label says where the record starts', async ({ page }) => {
  const { heading, receive } = await recordHeading(page, '2026-10-26');
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN' })).toBe(true);
  await expect(heading).toContainText('自 10-26 起');
});

for (const back of [29, 40]) test(`D63 a record of ${back+1} days keeps the plain 30-day label`, async ({ page }) => {
  const { heading } = await recordHeading(page, back === 29 ? '2026-10-06' : '2026-09-25', { allRead: true });
  await expect(heading).toHaveText('30 days 16M tokens ≈$16 est.');
});

test('D63 the Subscription usage block names a record shorter than its window', async ({ page }, testInfo) => {
  const state = await recordHeading(page, '2026-11-02', { subscription: true });
  const foot = state.chart.locator('[data-role=te-usage-waiting]');
  await expect(foot).toContainText('Recorded since Nov 2');
  await captureRecordStart(page, testInfo, state, 'recorded-since', { en: '7 days 3M tokens', 'zh-CN': '7天 3M token' },
    async locale => expect(foot).toContainText(locale === 'en' ? 'Recorded since Nov 2' : '自 11月2日 起记录'));
});

test('D63 a full week of record keeps the plain 7-day heading', async ({ page }) => {
  const { heading } = await recordHeading(page, '2026-10-29', { subscription: true });
  await expect(heading).toHaveText('7 days 3M tokens ≈$2.6 est.');
});

test('D63 a calendar-invalid first day is not shown as a shifted date', async ({ page }) => {
  const { heading } = await recordHeading(page, '2026-10-32', { allRead: true });
  await expect(heading).toHaveText('30 days 12M tokens ≈$12 est.');
});

test('D63 the ledger start covers days before the first observation and follows the retained range', async ({ page }) => {
  const { heading, receive } = await recordHeading(page, '2026-11-03', { recordingSince: '2026-10-07T00:00:00Z' });
  await expect(heading).toContainText('Since 10-07');
  expect(await receive('tick', { nowUnixMs: String(Date.parse('2026-11-05T12:30:00Z')), reason: 'deadline' })).toBe(true);
  await expect(heading).toContainText('Since 10-07');
  await expect(heading).toContainText('As of Nov 4');
});

test('D712 macrevd-1896-1: the outgoing Usage page is inert and has no live heading or row selectors', async ({ page }) => {
  await openUsage(page, usageSample());
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (frames.some?.(frame => 'clipPath' in frame)) {
        animation.pause();
        animation.currentTime = 40;
      }
      return animation;
    };
  });
  const glass = page.locator('.te-screen');
  const ghosts = glass.locator(':scope > .te-ghost');
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  await expect(ghosts).toHaveCount(2);
  await expect(glass.locator('.te-screen-title b')).toHaveText('Usage · All');
  const paint = selector => page.locator(selector).evaluateAll(nodes => nodes.map(node => {
    const style = getComputedStyle(node);
    return [style.width, style.height, style.alignSelf, style.backgroundColor, style.fill, style.marginTop];
  }));
  const liveBars = await paint('.te-screen > .te-lower [data-role=te-usage-bar]');
  const liveTrends = await paint('.te-screen > .te-top [data-role=te-usage-trend]');
  expect(liveBars).toHaveLength(24);
  expect(liveTrends.length).toBeGreaterThan(0);

  await page.getByRole('button', { name: '7 days', exact: true }).click();
  await expect(ghosts).toHaveCount(2);
  // The old page keeps its drawn chart under the wipe.
  expect(await paint('.te-ghost [data-snapshot-role=te-usage-bar]')).toEqual(liveBars);
  expect(await paint('.te-ghost [data-snapshot-role=te-usage-trend]')).toEqual(liveTrends);
  // The glass is clear during the wipe: above the wipe line only the new page shows, below it only the old one.
  const shown = await page.evaluate(() => {
    const visible = node => {
      const box = node.getBoundingClientRect(), clip = getComputedStyle(node).clipPath.match(/^inset\(([^\s)]+)(?: [^\s)]+)?(?: ([^\s)]+))?/);
      const cut = value => !value ? 0 : value.endsWith('%') ? parseFloat(value) / 100 * box.height : parseFloat(value);
      const top = cut(clip?.[1]), bottom = cut(clip?.[2] ?? clip?.[1]);
      return { top: box.top + top, bottom: box.bottom - bottom, height: box.height - top - bottom };
    };
    const pages = [...document.querySelectorAll('.te-screen > .te-top > *, .te-screen > .te-lower > *')];
    return { next: pages.map(visible).filter(box => box.height > 0.5), old: [...document.querySelectorAll('.te-ghost > *')].map(visible).filter(box => box.height > 0.5) };
  });
  expect(shown.next.length).toBeGreaterThan(0);
  expect(shown.old.length).toBeGreaterThan(0);
  expect(Math.max(...shown.next.map(box => box.bottom))).toBeLessThanOrEqual(Math.min(...shown.old.map(box => box.top)) + 1);
  await expect(ghosts.first()).toHaveJSProperty('inert', true);
  await expect(glass).toHaveCSS('isolation', 'isolate');
  await expect(ghosts.first()).toContainText('Codex');
  await expect(ghosts.locator('.te-top, .te-lower, .te-screen-title, .te-usage-row, .te-usage-labels, .te-usage-chart, .te-usage-slot')).toHaveCount(0);
  await expect(ghosts.locator('[data-role], [data-act], [id]')).toHaveCount(0);
  const liveRows = glass.locator('[data-role=te-usage-rows] .te-usage-row');
  expect(await liveRows.count()).toBeGreaterThan(0);
  await expect(glass.locator('.te-usage-row')).toHaveCount(await liveRows.count());
  await expect(glass.locator('.te-usage-labels')).toHaveCount(1);

  await page.evaluate(() => document.getAnimations().filter(animation => animation.playState === 'paused')
    .forEach(animation => animation.finish()));
  await expect(ghosts).toHaveCount(0);
});

for (const theme of ['day', 'night']) {
  test('D712 macrev2-1896-1: bare glass keeps its colour through the page wipe, ' + theme, async ({ page }) => {
    const receive = await openUsage(page, usageSample());
    expect(await receive('appearance', { ...appearance, theme })).toBe(true);
    const ghosts = page.locator('.te-screen > .te-ghost');
    await page.getByRole('button', { name: 'Usage', exact: true }).click();
    await expect(ghosts).toHaveCount(0);
    await page.evaluate(() => {
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        const animation = animate.call(this, frames, options);
        if (frames.some?.(frame => 'clipPath' in frame)) { animation.pause(); animation.currentTime = 40; }
        return animation;
      };
    });
    // Nothing is drawn in the top right corner of the glass, where the wipe has already passed.
    const box = await page.locator('.te-screen > .te-top').boundingBox();
    const corner = () => page.screenshot({ clip: { x: Math.round(box.x + box.width - 18), y: Math.round(box.y + 4), width: 4, height: 4 } });
    const settled = await corner();
    await page.getByRole('button', { name: '7 days', exact: true }).click();
    await expect(ghosts).toHaveCount(2);
    expect((await corner()).equals(settled)).toBe(true);
    await page.evaluate(() => document.getAnimations().filter(animation => animation.playState === 'paused').forEach(animation => animation.finish()));
    await expect(ghosts).toHaveCount(0);
    expect((await corner()).equals(settled)).toBe(true);
  });
}

test('D712: Usage changes granularity and keeps model shares within the selected subscription', async ({ page }) => {
  await openUsage(page, usageSample());
  await page.getByRole('button', { name: 'Usage', exact: true }).click();

  const chart = page.locator('[data-role=te-usage-chart]');
  const ticks = chart.locator('[data-role=te-usage-bar]');
  await expect(page.locator('.te-screen > .te-top .te-screen-title b')).toHaveText('Usage · All');
  await expect(ticks).toHaveCount(24);
  await expect(ticks.nth(12)).toHaveAttribute('data-current', 'true');
  await expect(ticks.nth(13)).toHaveAttribute('data-future', 'true');
  await expect(ticks.nth(12)).toHaveCSS('height', '58px');
  await expect(ticks.nth(13)).toHaveCSS('height', '1px');
  await expect(chart).toContainText('10M');
  await expect(chart.locator('h2')).toContainText('Today 10M tokens');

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

function pagedUsageSample(sources, amounts, hours) {
  const data = usageSample();
  const seed = data.projection.rows[0];
  const primary = data.history.subscriptions[0];
  for (const [index, id] of sources.slice(2).entries()) {
    const subscriptionRef = '000000000000003' + index;
    const row = structuredClone(data.projection.rows.find(row => row.id === id) ?? seed);
    row.id = id; row.name = { en: id, zh: id }; row.state = 'fresh'; row.expiresAt = null;
    row.accounts = [{ ...structuredClone(seed.accounts[0]), subscriptionRef }];
    const original = data.projection.rows.findIndex(entry => entry.id === id);
    if (original >= 0) data.projection.rows[original] = row;
    else data.projection.rows.push(row);
    data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef });
    data.history.subscriptions.push({ ...primary, subscriptionRef,
      sources: [{ ...primary.sources[0], source: id }] });
  }
  data.history.cost.daily = sources.map((source, index) => bucket('2026-11-04', source, amounts[index] * 1_000_000));
  data.history.cost.hourly = sources.map((source, index) =>
    bucket(`2026-11-04T${hours?.[index] ?? '10'}:00:00Z`, source, amounts[index] * 1_000_000));
  return data;
}

function sixSubscriptionUsageSample() {
  const data = pagedUsageSample(['codex', 'claude', 'cursor', 'gemini', 'antigravity', 'kimi'],
    [1, 1, 1, 1, 4, 4], ['07', '08', '09', '10', '11', '12']);
  data.details.recentSessions = [
    { sessionRef: '00000000000000a1', subscriptionRef: data.subscriptions[0].subscriptionRef,
      source: 'codex', model: 'model-a', effort: 'medium', projectLabel: null,
      lastObservedAt: '2026-11-04T12:15:00Z', totalTokens: 1_000_000 },
    { sessionRef: '00000000000000a2', subscriptionRef: data.subscriptions[5].subscriptionRef,
      source: 'kimi', model: 'model-b', effort: 'high', projectLabel: null,
      lastObservedAt: '2026-11-04T12:20:00Z', totalTokens: 4_000_000 },
  ];
  data.history.usage = historyOfSessions(data.details.recentSessions).usage;
  data.details.peaks = [{ rowId: 'kimi', startsAt: '2026-11-04T12:00:00Z', endsAt: '2026-11-04T13:00:00Z', status: 'confirmed' }];
  return data;
}

test('All Usage keeps the same total when its subscription rows page past four', async ({ page }) => {
  const sources = ['codex', 'claude', 'cursor', 'gemini', 'antigravity'];
  const data = pagedUsageSample(sources, [1, 2, 3, 4, 5]);
  const receive = await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  const chart = page.locator('[data-role=te-usage-chart]');
  const top = page.locator('[data-role=te-usage-rows]');
  await expect(chart).toContainText('15M', { timeout: 1500 });
  await expect(top.getByText('antigravity', { exact: true })).toHaveCount(0);
  await page.locator('[data-role=te-next]').click();
  await expect(page.locator('[data-role=page-index]')).toHaveText('2/2');
  const positions = await page.locator('.te-screen > .te-top .te-screen-title').evaluate(title => {
    // The range is on the lever and in the conclusion; the last column's name stays clear of the page index.
    const label = title.parentElement.querySelector('.te-last-column small')?.getBoundingClientRect();
    const bank = title.querySelector('[data-role=page-index]')?.getBoundingClientRect();
    return !title.querySelector('[data-role=te-usage-header-range]') && label && bank && label.right < bank.left;
  });
  expect(positions).toBe(true);
  await expect(top.getByText('antigravity', { exact: true })).toBeVisible();
  await expect(chart).toContainText('15M');
  await page.locator('[data-role=te-subscription]').first().click();
  await expect(chart.locator('h2')).toContainText('5M');
  await page.locator('[data-role=te-next]').click();
  await expect(page.locator('[data-role=page-index]')).toHaveText('1/2');

  // Place the five independently priced requests on one day across all five subscriptions.
  const requests = [...independentCost.window.days[0].requests, ...independentCost.window.days[1].requests];
  const expected = independentCost.window.expected.last7d;
  const displayCost = (usd) => `≈$${Number(usd.toPrecision(2))}`;
  const hours = ['01:00', '03:00', '05:00', '07:00', '09:00'];
  data.history.cost.hourly = requests.map((id, index) => {
    const request = independentCost.requests[id];
    return { ...bucket(`2026-11-04T${hours[index]}:00Z`, sources[index], request.totalTokens),
      estimatedUsd: request.expectedUsd };
  });
  data.history.cost.daily = data.history.cost.hourly.map(record => ({ ...record, at: '2026-11-04' }));
  expect(await receive('display', { data })).toBe(true);
  const summary = chart.locator('h2');
  const lastRequest = independentCost.requests[requests.at(-1)];
  const lastHour = chart.getByTitle(new RegExp(`^09:00 · ${lastRequest.totalTokens / 1000}K `));
  for (const bank of ['1/2', '2/2']) {
    await expect(page.locator('[data-role=page-index]')).toHaveText(bank);
    await expect(summary).toContainText(`${expected.tokens / 1000}K`);
    await expect(summary).toContainText(displayCost(expected.usd));
    await expect(lastHour).toBeVisible();
    const bars = await chart.locator('[data-role=te-usage-bar]').evaluateAll(nodes => nodes.map(node => ({
      id: node.title.split(' · ')[0], pos: node.getBoundingClientRect().x,
    })));
    assertChartOrder(bars, Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`), `Usage ${bank}`);
    if (bank === '1/2') await page.locator('[data-role=te-next]').click();
  }
  await page.locator('[data-role=te-subscription]').first().click();
  await expect(summary).toContainText(`${lastRequest.totalTokens / 1000}K`);
  await expect(summary).toContainText(displayCost(lastRequest.expectedUsd));
});

test('D712: Usage page one labels and counts all six subscriptions', async ({ page }) => {
  const data = sixSubscriptionUsageSample();
  const receive = await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  const title = page.locator('.te-screen > .te-top .te-screen-title b');
  const index = page.locator('[data-role=page-index]');
  const rows = page.locator('[data-role=te-usage-rows] .te-usage-row');
  const chart = page.locator('[data-role=te-usage-chart]');
  const total = chart.locator('h2 small');
  await expect(title).toHaveText('Usage · All 6', { timeout: 2000 });
  await expect(index).toHaveText('1/2');
  await expect(rows).toHaveCount(4);
  await expect(page.locator('[data-role=te-model-key]').first()).toHaveAttribute('title', 'Bravo');
  await expect(chart.locator('h2')).toHaveText('Today 12M tokens All 6 · ≈$12 est. · Hatch = peak');
  await expect(total).toHaveText('All 6 · ≈$12 est. · Hatch = peak');
  await expect(chart.getByTitle('11:00 · 4M tokens')).toBeVisible();
  await expect(chart.getByTitle('12:00 · 4M tokens')).toBeVisible();
  await expect(chart.locator('.te-usage-slot[data-peak=true]')).toHaveCount(1);

  const empty = { ...data, history: null };
  expect(await receive('display', { data: empty })).toBe(true);
  await expect(total).toHaveText('All 6');
  await expect(chart).toContainText('No recorded usage');
  await expect(index).toHaveText('1/2');
  await expect(rows).toHaveCount(4);
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN' })).toBe(true);
  await expect(total).toHaveText('6 个订阅合计');
  expect(await receive('display', { data })).toBe(true);
  await expect(title).toHaveText('用量 · 全部 6 个');
  await expect(chart.locator('h2')).toHaveText('今天 12M token 6 个订阅合计 · ≈$12 估算 · 斜线 = 高峰');
  await page.locator('[data-role=te-next]').click();
  await expect(index).toHaveText('2/2');
  await expect(rows).toHaveCount(2);
  await expect(chart.locator('h2')).toHaveText('今天 12M token 6 个订阅合计 · ≈$12 估算 · 斜线 = 高峰');

  await page.locator('[data-role=te-subscription]').first().click();
  await expect(title).toHaveText('用量 · antigravity');
  await expect(chart.locator('h2')).toHaveText('今天 4M token ≈$4 估算');
});

test('MP1705-2: Usage keeps the chart and model shares after the quota reader fails', async ({ page }) => {
  const data = usageSample();
  const [row] = data.projection.rows;
  row.state = 'failed';
  Object.assign(row.accounts[0], { valueState: 'retained',
    lastFailure: { code: 'network', at: '2026-11-04T12:26:00Z' } });
  await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  await page.getByRole('button', { name: '1 · Codex' }).click();
  const chart = page.locator('[data-role=te-usage-chart]');
  await expect(chart.locator('h2')).toContainText('1M', { timeout: 2000 });
  await expect(chart.locator('[data-role=te-usage-bar]')).toHaveCount(24);
  await expect(page.locator('[data-role=te-usage-rows]')).toContainText('Share 60%');
  await page.getByRole('button', { name: 'Quota', exact: true }).click();
  await expect(page.getByRole('button', { name: /Retry now/ })).toBeVisible();
});

test('AUD-02: Today counts the dated buckets only on the day the engine counted', async ({ page }) => {
  const data = usageSample();
  // At 15:30 the 13:00 bucket is past: the day's total holds it too, so the hours add up to what the chart is under.
  data.history.cost.daily.push(bucket('2026-11-04', 'codex', 100_000_000));
  const receive = await openUsage(page, data, new Date('2026-11-04T15:30:00Z'));
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  const chart = page.locator('[data-role=te-usage-chart]');
  const heights = () => chart.locator('[data-role=te-usage-bar]').evaluateAll(bars => bars.reduce((sum, bar) => sum + Number(bar.dataset.height), 0));
  await expect(chart.locator('[data-role=te-usage-bar]')).toHaveCount(24);
  expect(await heights()).toBeGreaterThan(0);
  // A kept reply drawn after a zone change: backward (counted on the 5th), forward (the 3rd) and one that names no day.
  for (const calculatedOn of ['2026-11-05', '2026-11-03', undefined]) {
    expect(await receive('display', { data: { ...data, calculatedOn } })).toBe(true);
    expect(await heights()).toBe(0);
    // D895 Q20/B1: Usage shows the full new-day sentence.
    await expect(chart.getByText('Nothing recorded today yet', { exact: true })).toBeVisible();
    await expect(chart.locator('h2')).not.toContainText('600K');
  }
  expect(await receive('display', { data })).toBe(true);
  expect(await heights()).toBeGreaterThan(0);
});

test.describe('Local time outside UTC', () => {
  test.use({ timezoneId: 'America/Los_Angeles' });

  test('MP1705-3: the host advances Usage through the local hour and midnight without another display', async ({ page }) => {
    const data = usageSample();
    const starting = new Date('2026-11-05T06:55:00Z');
    for (const row of data.projection.rows) {
      row.expiresAt = null;
      for (const account of row.accounts)
        Object.assign(account, { freshUntil: null, windows: [], activity: [] });
    }
    // The hours up to 22:55 and 23:00 both add up to the 4th's total: a partial sum is not drawn.
    data.history.cost.hourly = [
      bucket('2026-11-05T06:00:00Z', 'codex', 3000),
      bucket('2026-11-05T07:00:00Z', 'codex', 0),
      bucket('2026-11-05T08:00:00Z', 'codex', 7000),
    ];
    data.history.cost.daily = [
      bucket('2026-11-04', 'codex', 3000), bucket('2026-11-05', 'codex', 7000),
    ];
    await page.addInitScript(() => {
      window.deadlines = [];
      window.webkit = { messageHandlers: { cockpit: { postMessage: raw => {
        const message = JSON.parse(raw);
        if (message.type === 'nextDeadline') window.deadlines.push(message.deadlineUnixMs);
      } } } };
    });
    const receive = await openUsage(page, data, starting);
    await page.getByRole('button', { name: 'Usage', exact: true }).click();
    const chart = page.locator('[data-role=te-usage-chart]');
    const bars = chart.locator('[data-role=te-usage-bar]');
    const deadline = () => page.evaluate(() => window.deadlines.at(-1));
    await expect(bars.nth(22)).toHaveAttribute('data-current', 'true');
    await expect(bars.nth(23)).toHaveAttribute('data-future', 'true');
    for (const [at, next, hour] of [
      ['2026-11-05T07:00:00Z', '2026-11-05T08:00:00Z', 23],
      ['2026-11-05T08:00:00Z', '2026-11-05T09:00:00Z', 0],
    ]) {
      const nowUnixMs = String(Date.parse(at));
      await expect.poll(deadline, { timeout: 2000 }).toBe(nowUnixMs);
      expect(await receive('tick', { nowUnixMs, reason: 'deadline' })).toBe(true);
      if (hour === 0) {
        // AUD-02 and D895 Q20/B1: before a fresh count, Today shows the full new-day sentence.
        await expect(chart.getByText('Nothing recorded today yet', { exact: true })).toBeVisible();
        // The tick reports the next hour by itself; checked before any display, which would report it too.
        await expect.poll(deadline).toBe(String(Date.parse(next)));
        data.calculatedOn = '2026-11-05';
        await page.clock.setFixedTime(new Date(at));
        expect(await receive('display', { data })).toBe(true);
      }
      await expect(bars.nth(hour)).toHaveAttribute('data-current', 'true');
      await expect.poll(deadline).toBe(String(Date.parse(next)));
    }
    await expect(bars.nth(1)).toHaveAttribute('data-future', 'true');
    await expect(chart.locator('h2')).toContainText('7K');
    await page.getByRole('button', { name: '1 · Codex' }).click();
    // The reply now names the 5th, so the model shares are the day's again.
    await expect(page.getByText(/Share \d+%/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Quota', exact: true }).click();
    await page.getByRole('button', { name: 'Usage', exact: true }).click();
    await expect(chart.locator('h2')).toContainText('7K');
  });

  test('MP1705-5 / TE-04 / Q20: scoped 7- and 30-day model breakdown stays available across local midnight; Today says nothing is recorded yet', async ({ page }) => {
    const data = usageSample();
    const beforeMidnight = new Date('2026-11-05T07:59:00Z');
    const midnight = new Date('2026-11-05T08:00:00Z');
    const cost = data.history.cost;
    cost.daily = [bucket('2026-11-03', 'codex', 400), bucket('2026-11-04', 'codex', 600)];
    cost.hourly = [bucket('2026-11-05T07:00:00Z', 'codex', 600)];
    const alpha = { model: 'model-a', source: 'codex', pricedTokens: 600, unpricedTokens: 0, estimatedUsd: 0.6 };
    const bravo = { model: 'model-b', source: 'codex', pricedTokens: 0, unpricedTokens: 400, estimatedUsd: null };
    cost.models = { today: [alpha], recent7d: [alpha, bravo], recent30d: [alpha, bravo] };
    const receive = await openUsage(page, data, beforeMidnight);
    await page.getByRole('button', { name: 'Usage', exact: true }).press('Enter');
    await page.getByRole('button', { name: '1 · Codex' }).press('Enter');
    const rows = page.locator('[data-role=te-usage-rows]');
    const chart = page.locator('[data-role=te-usage-chart]');
    await expect(rows).toContainText('Share 100%');
    await page.getByRole('button', { name: '7 days', exact: true }).press('Enter');
    await expect(rows.getByRole('row').filter({ hasText: 'Alpha' })).toContainText('Share 60%');
    expect(await receive('tick', { nowUnixMs: String(+midnight), reason: 'deadline' })).toBe(true);

    for (const range of ['7 days', '30 days']) {
      await page.getByRole('button', { name: range, exact: true }).press('Enter');
      await expect(rows.getByRole('row').filter({ hasText: 'Alpha' })).toContainText('Share 60%');
      await expect(rows.getByRole('row').filter({ hasText: 'Bravo' })).toContainText('Share 40%');
      await expect(chart.locator('h2')).toContainText('1K tokens');
      await expect(chart.getByText(/As of Nov 4/)).toBeVisible();
      const caption = rows.getByRole('row').filter({ hasText: 'Alpha' }).locator('.te-usage-caption');
      await expect(caption).toHaveText('Share 60%');
      expect(await caption.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    }

    await page.getByRole('button', { name: 'Today', exact: true }).press('Enter');
    await expect(rows.getByRole('row')).toHaveCount(0);
    await expect(rows.getByText(/Share \d+%/)).toHaveCount(0);
    await expect(chart.getByText('Nothing recorded today yet')).toBeVisible();

    // AUD-02: the kept reply drawn again on the new day keeps yesterday's date; one that does not say its day has no
    // model ranking to date.
    await page.clock.setFixedTime(midnight);
    expect(await receive('display', { data })).toBe(true);
    await expect(rows.getByRole('row')).toHaveCount(0);
    await page.getByRole('button', { name: '7 days', exact: true }).press('Enter');
    await expect(rows.getByRole('row').filter({ hasText: 'Alpha' })).toContainText('Share 60%');
    await expect(chart.getByText(/As of Nov 4/)).toBeVisible();
    expect(await receive('display', { data: { ...data, calculatedOn: undefined } })).toBe(true);
    await expect(rows.getByRole('row')).toHaveCount(0);
    await expect(chart.getByText(/As of /)).toHaveCount(0);
    await page.getByRole('button', { name: 'Today', exact: true }).press('Enter');

    data.calculatedOn = '2026-11-05';
    cost.daily.push(bucket('2026-11-05', 'codex', 200));
    cost.hourly.push(bucket('2026-11-05T08:00:00Z', 'codex', 200));
    cost.models.today = [{ ...alpha, pricedTokens: 200 }];
    cost.models.recent7d = cost.models.recent30d = [{ ...alpha, pricedTokens: 800 }, bravo];
    expect(await receive('display', { data })).toBe(true);
    await expect(rows.getByRole('row').filter({ hasText: 'Alpha' })).toContainText('Share 100%');
    await page.getByRole('button', { name: '7 days', exact: true }).press('Enter');
    await expect(rows.getByRole('row').filter({ hasText: 'Alpha' })).toContainText('Share 67%');
    await expect(chart.getByText(/As of Nov 4/)).toHaveCount(0);
  });

  test('MP1705-5 / TE-04: retained model shares use the dated total when the oldest day would roll off', async ({ page }) => {
    const data = usageSample();
    const beforeMidnight = new Date('2026-11-05T07:59:00Z');
    const midnight = new Date('2026-11-05T08:00:00Z');
    const cost = data.history.cost;
    cost.daily = [bucket('2026-10-29', 'codex', 1_000_000), bucket('2026-11-04', 'codex', 1_000_000)];
    cost.models.recent7d = [
      { model: 'model-a', source: 'codex', pricedTokens: 600_000, unpricedTokens: 0, estimatedUsd: 0.6 },
      { model: 'model-b', source: 'codex', pricedTokens: 1_400_000, unpricedTokens: 0, estimatedUsd: 1.4 },
    ];
    const receive = await openUsage(page, data, beforeMidnight);
    await page.getByRole('button', { name: 'Usage', exact: true }).press('Enter');
    await page.getByRole('button', { name: '1 · Codex' }).press('Enter');
    await page.getByRole('button', { name: '7 days', exact: true }).press('Enter');
    const rows = page.locator('[data-role=te-usage-rows]');
    const chart = page.locator('[data-role=te-usage-chart]');
    await expect(rows.getByRole('row').filter({ hasText: 'Alpha' })).toContainText('Share 30%');
    expect(await receive('tick', { nowUnixMs: String(+midnight), reason: 'deadline' })).toBe(true);
    await expect(rows.getByRole('row').filter({ hasText: 'Alpha' })).toContainText('Share 30%');
    await expect(rows.getByRole('row').filter({ hasText: 'Bravo' })).toContainText('Share 70%');
    await expect(chart.locator('h2')).toContainText('7 days 2M tokens As of Nov 4 · ≈$2 est.');
    await expect(chart.getByText('As of Nov 4', { exact: true })).toBeVisible();
  });

});

test('MP1705-4 and D712: confirmed peaks follow All Usage or the selected subscription', async ({ page }) => {
  const data = usageSample();
  const seed = data.projection.rows[0];
  for (const id of ['antigravity', 'copilot']) {
    const row = structuredClone(seed);
    Object.assign(row, { id, name: { en: id, zh: id } });
    row.accounts[0].subscriptionRef = null;
    row.accounts[0].accountLocator = null;
    data.projection.rows.push(row);
  }
  data.details.peaks = [
    { rowId: 'codex', status: 'confirmed', startsAt: '2026-11-04T10:00:00Z', endsAt: '2026-11-04T11:00:00Z' },
  ];
  await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  const slots = page.locator('.te-usage-slot');
  const hatched = page.locator('.te-usage-slot[data-peak="true"]');
  await expect(slots.nth(10)).toHaveAttribute('data-peak', 'true', { timeout: 2000 });
  await expect(hatched).toHaveCount(1);
  await page.locator('[data-role=te-next]').click();
  await expect(page.locator('[data-role=page-index]')).toHaveText('2/2');
  await expect(slots.nth(10)).toHaveAttribute('data-peak', 'true');
  await expect(hatched).toHaveCount(1);
  await page.locator('[data-role=te-next]').click();
  await page.getByRole('button', { name: '2 · Claude Code' }).click();
  await expect(hatched).toHaveCount(0);
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(slots.nth(10)).toHaveAttribute('data-peak', 'true');
  for (const period of [7, 5]) {
    await page.keyboard.press('t');
    await expect(slots).toHaveCount(period);
    await expect(slots.last()).toHaveAttribute('data-peak', 'true');
    await expect(hatched).toHaveCount(1);
  }
});

test('D712 design 1–8: Usage shows observed row trends, tier, range, missing readings and the selected heading', async ({ page }) => {
  const data = usageSample();
  data.details.peaks = [{ rowId: 'codex', startsAt: '2026-11-04T14:00:00Z', endsAt: '2026-11-04T18:00:00Z', status: 'confirmed' }];
  const costs = data.history.cost.models;
  const slot = (size, amount) => Array.from({ length: size }, (_, index) => index === 0 ? amount : 0);
  costs.today = costs.today.map(model => ({ ...model, trend: slot(24, model.pricedTokens + model.unpricedTokens) }));
  costs.recent7d = costs.recent7d.map(model => ({ ...model, trend: slot(7, model.pricedTokens + model.unpricedTokens) }));
  costs.recent30d = costs.recent30d.map(model => ({ ...model, trend: slot(30, model.pricedTokens + model.unpricedTokens) }));
  data.details.recentSessions = [{ sessionRef: '00000000000000a1', subscriptionRef: data.subscriptions[0].subscriptionRef,
    source: 'codex', model: 'model-a', effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T12:20:00Z', totalTokens: 600_000 }];
  const receive = await openUsage(page, withEffortComparisons(data));
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN' })).toBe(true);
  await page.getByRole('button', { name: '用量', exact: true }).click();
  // The outgoing page copy has no data-role attributes.
  const row = name => page.locator('[data-role=te-usage-rows] .te-usage-row').filter({ hasText: name });
  const trend = name => row(name).locator('[data-role=te-usage-trend] rect');
  const table = page.getByRole('table');
  const labels = table.locator('.te-usage-labels');
  await expect(trend('Codex')).toHaveCount(24, { timeout: 2000 });
  await expect(trend('Codex').nth(2)).toHaveAttribute('data-tokens', '1000000');
  await expect(trend('Codex').nth(12)).toHaveAttribute('data-current', 'true');
  await expect(row('Cursor')).toContainText('没有记录');
  await expect(labels).toContainText('每小时');
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect(row('Alpha').locator('[data-role=te-usage-effort]')).toHaveText('★M');
  await expect(trend('Alpha').first()).toHaveAttribute('data-tokens', '600000');

  const title = page.locator('[data-role=te-usage-chart] h2');
  await page.getByRole('button', { name: '7天', exact: true }).click();
  await expect(trend('Alpha')).toHaveCount(7);
  // The range stands once, in the conclusion; a row says its share under its bar.
  await expect(table).not.toContainText('7天');
  await expect(row('Alpha').locator('.te-usage-caption')).toHaveText(/^占 \d+%$/);
  await expect(row('Alpha').locator('.te-usage-price b')).toHaveCSS('font-size', '14px');
  await expect(title).toHaveText(/^7天 \S+ token /);
  await expect(title).toHaveCSS('font-weight', '700');
  await page.getByRole('button', { name: '30天', exact: true }).click();
  await expect(trend('Alpha')).toHaveCount(30);
  // Q11: five columns counted back from today, each labelled with its own dates (the first has only 2 days).
  await expect(page.locator('[data-role=te-usage-chart] .te-usage-slot > span')).toHaveText(['10/6–7', '10/8–14', '10/15–21', '10/22–28', '10/29–11/4']);
  const clearLegend = await page.locator('[data-role=te-usage-chart]').evaluate(chart => {
    const bars = chart.querySelector('.te-usage-bars').getBoundingClientRect();
    const legend = chart.querySelector('.te-usage-peak').getBoundingClientRect();
    return legend.width > 0 && legend.bottom <= bars.top;
  });
  expect(clearLegend).toBe(true);

  const pending = data.projection.rows[1];
  pending.consent = 'unset'; pending.state = 'needs_consent'; pending.accounts = [];
  data.history = null;
  delete data.details.effortComparisons;
  expect(await receive('display', { data })).toBe(true);
  await expect(labels).toContainText('token');
  await expect(labels).not.toContainText('输出');
  await page.getByRole('button', { name: '2 · Claude Code' }).click();
  await expect(table).toHaveAccessibleName('用量 · Claude Code 等你同意');
  await expect(page.getByRole('button', { name: '用量', exact: true })).toHaveAttribute('aria-pressed', 'true');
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

test('Usage rows and model keys use family and version while retaining the full model name', async ({ page }) => {
  const data = usageSample();
  data.details.publication.models[0].name = 'GPT-6.1 Terra';
  data.details.publication.models[1].name = 'GPT-6.3 Astra';
  data.details.recentSessions = ['model-a', 'model-b'].map((model, index) => ({
    sessionRef: '00000000000000a' + index, subscriptionRef: data.subscriptions[0].subscriptionRef,
    source: 'codex', model, effort: 'high', projectLabel: null,
    lastObservedAt: '2026-11-04T12:20:00Z', totalTokens: index ? 200_000 : 600_000,
  }));
  await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  await page.getByRole('button', { name: '1 · Codex' }).click();
  const rows = page.locator('[data-role=te-usage-rows]');
  for (const [full, short] of [['GPT-6.1 Terra', 'Terra 6.1'], ['GPT-6.3 Astra', 'Astra 6.3']]) {
    const label = rows.getByTitle(full, { exact: true });
    await expect(label).toHaveText(short);
    await expect(label).toHaveAttribute('aria-label', full);
    const rowHeader = rows.getByRole('rowheader').filter({ has: page.getByTitle(full, { exact: true }) });
    await expect(rowHeader).toHaveAccessibleName(new RegExp(full.replace('.', '\\.')));
    const key = page.locator('[data-role=te-model-key]').and(page.getByTitle(full, { exact: true }));
    await expect(key).toContainText(short);
    await expect(key).toHaveAttribute('aria-label', new RegExp(full));
  }
});

test('Usage ellipsizes a long model name within the signed grid and exposes its full name', async ({ page }) => {
  const fullName = 'GLM-5.3-Flash-Extended';
  const data = usageSample();
  data.details.publication.models[0].name = fullName;
  await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  await page.getByRole('button', { name: '1 · Codex' }).click();

  const rows = page.locator('[data-role=te-usage-rows]');
  const rowHeader = rows.getByRole('rowheader', { name: fullName });
  const label = rowHeader.getByTitle(fullName, { exact: true });
  await expect(rowHeader).toHaveAccessibleName(fullName + ' · Models');
  await expect(label).toHaveText(fullName);
  await expect(label).toHaveCSS('text-overflow', 'ellipsis');
  const widths = await label.evaluate(node => ({
    column: node.closest('.te-usage-row').firstElementChild.offsetWidth,
    // The name shares the 112 points with the mark that shows where the row leads.
    lead: node.closest('.te-lead-name').offsetWidth,
    available: node.clientWidth,
    text: node.scrollWidth,
  }));
  expect(widths.column).toBe(120);
  expect(widths.lead).toBe(112);
  expect(widths.available).toBeGreaterThanOrEqual(104);
  expect(widths.text).toBeGreaterThan(widths.available);
});

test('#2492: the 120 pt name column shows "Claude Code" whole, ellipsizes a longer name with its hover text, and cuts nothing beside it', async ({ page }) => {
  const data = usageSample(), long = 'A subscription with a long name';
  data.projection.rows[2].name = { en: long, zh: long };
  const receive = await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  const rows = page.locator('[data-role=te-usage-rows]');
  for (const locale of ['en', 'zh-CN']) for (const range of [0, 1, 2]) {
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    await page.locator('[data-role=te-range-key]').nth(range).click();
    const claude = rows.getByTitle('Claude Code', { exact: true }), other = rows.getByTitle(long, { exact: true });
    await expect(claude).toHaveText('Claude Code');
    expect(await claude.evaluate(node => [node.closest('.te-usage-name').offsetWidth, node.scrollWidth <= node.clientWidth])).toEqual([120, true]);
    await expect(other).toHaveText(long);
    await expect(other).toHaveCSS('text-overflow', 'ellipsis');
    expect(await other.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    // #2501: the curve is 80 pt on this grid, and no cell or heading reaches into the next one.
    const grid = await page.locator('.te-screen > .te-top').evaluate(top => {
      const trends = [...top.querySelectorAll('[data-role=te-usage-trend]')].map(node => node.getBoundingClientRect().width);
      const cut = [...top.querySelectorAll('.te-usage-labels, .te-usage-row')].flatMap(line => {
        const cells = [...line.children], end = line.getBoundingClientRect().right;
        return cells.filter((cell, index) => {
          const content = document.createRange(); content.selectNodeContents(cell);
          const limit = cells[index + 1]?.getBoundingClientRect().left ?? end;
          const right = index === 0 ? cell.getBoundingClientRect().right : content.getBoundingClientRect().right;
          return right > limit + .5 || [...cell.querySelectorAll('small, b, .te-muted')].some(node => index && node.scrollWidth > node.clientWidth + 1 && getComputedStyle(node).display !== 'inline');
        }).map(cell => cell.textContent.trim());
      });
      return { trends, cut };
    });
    expect(grid.trends.length).toBeGreaterThan(0);
    expect(grid).toEqual({ trends: grid.trends.map(() => 80), cut: [] });
  }
});

test('Long Usage heading stays clear of the daily column in English and Chinese', async ({ page }) => {
  const data = usageSample();
  data.projection.rows[0].name = { en: 'ZCode / GLM Coding', zh: 'ZCode / GLM Coding' };
  const receive = await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  await page.getByRole('button', { name: '1 · ZCode / GLM Coding' }).click();
  await page.getByRole('button', { name: '30 days', exact: true }).click();
  for (const [locale, heading] of [['en', 'Usage · ZCode / GLM Coding'], ['zh-CN', '用量 · ZCode / GLM Coding']]) {
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    const title = page.locator('.te-screen > .te-top .te-screen-title > b');
    await expect(title).toHaveAttribute('title', heading);
    const column = page.locator('.te-screen > .te-top .te-usage-labels small').first();
    await expect(column).toBeVisible();
    const bounds = await title.boundingBox();
    const daily = await column.boundingBox();
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(daily.x);
    expect(await title.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
  }
});

test('D691: the dot matrix keeps a full name that fits, and a long model key wraps', async ({ page }) => {
  const data = usageSample();
  data.details.publication.models[0].name = 'GPT-6 Sol';
  data.details.publication.models[1].name = 'Claude Sonnet 5.5';
  data.details.recentSessions = ['model-a', 'model-b'].map((model, index) => ({
    sessionRef: '00000000000000a' + index, subscriptionRef: data.subscriptions[0].subscriptionRef,
    source: 'codex', model, effort: 'high', projectLabel: null,
    lastObservedAt: '2026-11-04T12:20:00Z', totalTokens: index ? 200_000 : 600_000,
  }));
  await openUsage(page, data);
  await page.getByRole('button', { name: '1 · Codex' }).click();
  const caption = page.locator('[data-role=te-dot] text.name').first();
  const key = name => page.locator('[data-role=te-model-key]').and(page.getByTitle(name, { exact: true }));
  await key('GPT-6 Sol').click();
  await expect(caption).toHaveText('GPT-6 Sol');
  await expect(key('GPT-6 Sol').locator('.te-model-window > span').first()).toHaveText('Sol 6');
  await expect(key('Claude Sonnet 5.5').locator('.te-model-window > span').first()).toHaveText('Sonnet');
  await expect(key('Claude Sonnet 5.5').locator('.te-model-bottom > span')).toHaveText('5.5');
  await key('Claude Sonnet 5.5').click();
  await expect(caption).toHaveText('Sonnet 5.5');
});

for (const peak of [false, true]) {
  test(`#2087: the Usage chart fits the 116 pt lower area ${peak ? 'with' : 'without'} the peak band`, async ({ page }) => {
    const data = usageSample();
    if (peak) data.details.peaks = [{ rowId: data.projection.rows[0].id, startsAt: '2026-11-04T12:00:00Z', endsAt: '2026-11-04T13:00:00Z', status: 'confirmed' }];
    const receive = await openUsage(page, data);
    await page.locator('[data-role=te-page-key]').nth(1).click();
    const lower = page.locator('.te-screen > .te-lower');
    for (const locale of ['en', 'zh-CN']) {
      expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
      for (const scope of [page.locator('[data-role=te-all]'), page.locator('[data-role=te-subscription]').first()]) {
        await scope.click();
        for (const range of [0, 1, 2]) {
          await page.locator('[data-role=te-range-key]').nth(range).click();
          await expect(page.locator('[data-role=te-usage-chart]')).toBeVisible();
          const overflow = await lower.evaluate(node => [node.scrollHeight - node.clientHeight, node.scrollWidth - node.clientWidth,
            Math.max(...[...node.querySelectorAll('.te-usage-slot > span')].map(label => label.getBoundingClientRect().bottom)) - node.getBoundingClientRect().bottom]);
          expect(overflow.map(value => value <= 0), `${locale} range ${range}: ${overflow}`).toEqual([true, true, true]);
        }
      }
    }
  });
}
async function captureToday(page, testInfo, receive, state, en, zh, complete = false) {
  const heading = page.locator('[data-role=te-usage-chart] h2');
  const rows = page.locator('[data-role=te-usage-rows]');
  const deck = page.locator('[data-role=te-deck]');
  for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
    for (const [locale, expected] of [['zh-CN', zh], ['en', en]]) {
      expect(await receive('appearance', { ...appearance, theme, locale })).toBe(true);
      await expect(deck).toHaveAttribute('data-finish', finish);
      await expect(heading).toHaveText(expected);
      if (complete) await expect(rows.getByText(/Share 100%|占 100%/)).toHaveCount(1);
      else await expect(rows.getByText(/Share |占 /)).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      await deck.screenshot({ path: testInfo.outputPath(`today-${state}-${finish}-${locale}.png`), scale: 'css', animations: 'disabled' });
    }
  }
}

test('D36 one unknown Today among known ones is not undercounted', async ({ page }, testInfo) => {
  const data = usageSample();
  const [first, second] = data.history.subscriptions;
  const zero = { state: 'measured', tokens: 0, unit: 'total' };
  first.usage = { today: { ...zero, state: 'not-reported' }, recent7d: zero, recent30d: zero };
  second.usage = { today: { ...zero, tokens: 500 }, recent7d: zero, recent30d: zero };
  Object.assign(data.history.cost, { daily: [], hourly: [], models: { today: [], recent7d: [], recent30d: [] } });
  const receive = await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  const heading = page.locator('[data-role=te-usage-chart] h2');
  const rows = page.locator('[data-role=te-usage-rows]');
  const known = rows.getByRole('row').filter({ hasText: 'Claude Code' });
  await expect(rows.getByRole('row').filter({ hasText: 'Codex' })).toContainText('No record');
  await expect(known.locator('[data-role=reading-number]')).toHaveText('500');
  await captureToday(page, testInfo, receive, 'incomplete', 'Today 500 tokens · Incomplete', '今天 500 token · 不完整');

  first.usage.today = zero;
  expect(await receive('display', { data })).toBe(true);
  for (const name of ['Cursor', 'Gemini CLI'])
    await expect(rows.getByRole('row').filter({ hasText: name })).toContainText('No record');
  await captureToday(page, testInfo, receive, 'missing-rows', 'Today 500 tokens · Incomplete', '今天 500 token · 不完整');

  for (const row of data.projection.rows.slice(2)) {
    const subscriptionRef = row.id === 'cursor' ? '0000000000000030' : '0000000000000031';
    row.accounts[0].subscriptionRef = subscriptionRef;
    data.subscriptions.push({ subscriptionRef, accounts: [{ tool: row.id, account: row.accounts[0] }] });
    data.history.subscriptions.push({ subscriptionRef, sources: [], usage: { today: zero, recent7d: zero, recent30d: zero } });
  }
  expect(await receive('display', { data })).toBe(true);
  await captureToday(page, testInfo, receive, 'complete', 'Today 500 tokens', '今天 500 token', true);
  await expect(heading).toContainText('Today 500 tokens');
  await expect(heading).not.toContainText('Incomplete');
  await expect(known).toContainText('Share 100%');
});

for (const [range, en, zh] of [['recent7d', '7 days', '7天'], ['recent30d', '30 days', '30天']]) {
  test(`#3513 All Usage marks an unread subscription for ${en} and hides shares`, async ({ page }, testInfo) => {
    const data = usageSample();
    data.projection.rows = data.projection.rows.slice(0, 2);
    const [first, second] = data.history.subscriptions;
    const zero = { state: 'measured', tokens: 0, unit: 'total' };
    first.usage = { today: zero, recent7d: zero, recent30d: zero, [range]: { ...zero, state: 'not-reported' } };
    second.usage = { today: zero, recent7d: zero, recent30d: zero, [range]: { ...zero, tokens: 500 } };
    Object.assign(data.history.cost, { daily: [], hourly: [], models: { today: [], recent7d: [], recent30d: [] } });
    const receive = await openUsage(page, data);
    await page.getByRole('button', { name: 'Usage', exact: true }).click();
    await page.getByRole('button', { name: en, exact: true }).click();
    const rows = page.locator('[data-role=te-usage-rows]');
    const heading = page.locator('[data-role=te-usage-chart] h2');
    const deck = page.locator('[data-role=te-deck]');
    for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
      for (const [locale, missing, expected] of [
        ['zh-CN', '没有记录', `${zh} 500 token · 不完整`],
        ['en', 'No record', `${en} 500 tokens · Incomplete`],
      ]) {
        expect(await receive('appearance', { ...appearance, theme, locale })).toBe(true);
        await expect(deck).toHaveAttribute('data-finish', finish);
        await expect(rows.getByRole('row').filter({ hasText: 'Codex' })).toContainText(missing);
        await expect(heading).toHaveText(expected);
        await expect(rows.locator('.te-bar')).toHaveCount(0);
        await expect(rows.getByText(/Share |占 /)).toHaveCount(0);
        await page.evaluate(() => document.fonts.ready);
        await deck.screenshot({ path: testInfo.outputPath(`range-${range}-${finish}-${locale}.png`), scale: 'css', animations: 'disabled' });
      }
    }
  });
}

test('D36 Today with a waiting tool or unattributed use', async ({ page }, testInfo) => {
  const data = usageSample();
  const [codex, claude] = data.projection.rows;
  data.projection.rows = [codex, claude];
  const [first, second] = data.history.subscriptions;
  const zero = { state: 'measured', tokens: 0, unit: 'total' };
  first.usage = { today: zero, recent7d: zero, recent30d: zero };
  second.usage = { ...first.usage, today: { ...zero, tokens: 500 } };
  Object.assign(data.history.cost, { daily: [], hourly: [], models: { today: [], recent7d: [], recent30d: [] } });
  data.history.providerHistory = [{ tool: codex.id, availability: 'consent_required' }];
  const receive = await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  const rows = page.locator('[data-role=te-usage-rows]');
  await expect(rows).toContainText('Waiting for consent');
  await captureToday(page, testInfo, receive, 'waiting', 'Today 500 tokens · Incomplete', '今天 500 token · 不完整');

  data.history.providerHistory = [];
  data.projection.rows = [codex];
  codex.accounts.push({ ...structuredClone(codex.accounts[0]), subscriptionRef: second.subscriptionRef });
  data.subscriptions[1].accounts = [{ tool: codex.id, account: codex.accounts[1] }];
  second.sources = first.sources;
  second.usage.today = zero;
  const tokens = { total: 9000, input: 7000, output: 2000, cacheRead: 0, cacheWrite: 0, complete: true };
  const other = { count: 0, share: 0, costUsd: null, costState: 'unpriced', tokens: { ...tokens, total: 0, input: 0, output: 0 } };
  const window = { bindings: [{ source: codex.id, subscriptionRef: null, state: 'unbound', reason: 'two_accounts', sessions: 1,
    tokens, costUsd: null, pricedTokens: 0 }], tokens, costUsd: null, costState: 'unpriced', sessionCount: 1, projectCount: 0,
    projects: [], sessions: [], otherProjects: other, otherSessions: other, backgroundReview: null };
  data.history.usage = { measure: 'total-tokens', today: window, recent7d: window, recent30d: window };
  expect(await receive('display', { data })).toBe(true);
  await expect(rows.getByText('No record')).toHaveCount(2);
  await captureToday(page, testInfo, receive, 'unattributed', 'Today 9K tokens', '今天 9K token');

  first.usage.today = { ...zero, state: 'not-reported' };
  window.bindings.push({ source: codex.id, subscriptionRef: first.subscriptionRef, state: 'bound', sessions: 1,
    tokens: { ...tokens, total: 500, input: 300, output: 200 }, costUsd: null, pricedTokens: 0 });
  window.tokens = { ...tokens, total: 9500, input: 7300, output: 2200 };
  window.sessionCount = 2;
  expect(await receive('display', { data })).toBe(true);
  await captureToday(page, testInfo, receive, 'unreported', 'Today 9K tokens · Incomplete', '今天 9K token · 不完整');
});

test('CKP-04 / CKP-07: a measured zero is a reading, and retained unassigned totals say their day', async ({ page }) => {
  const data = usageSample();
  const zero = { state: 'measured', tokens: 0, unit: 'total' };
  for (const subscription of data.history.subscriptions) subscription.usage = { today: zero, recent7d: zero, recent30d: zero };
  Object.assign(data.history.cost, { daily: [], hourly: [], models: { today: [], recent7d: [], recent30d: [] } });
  const receive = await openUsage(page, data);
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  const rows = page.locator('[data-role=te-usage-rows]');
  const chart = page.locator('[data-role=te-usage-chart]');
  for (const name of ['Codex', 'Claude Code'])
    await expect(rows.getByRole('row').filter({ hasText: name }).locator('[data-role=reading-number]')).toHaveText('0');
  await expect(chart.locator('h2')).toContainText('0 tokens');
  await expect(chart.locator('[data-role=te-usage-bar]')).toHaveCount(24);

  const tokens = { total: 8000, input: 6000, output: 2000, cacheRead: 0, cacheWrite: 0, complete: true };
  const other = { count: 0, share: 0, costUsd: null, costState: 'unpriced', tokens: { ...tokens, total: 0, input: 0, output: 0 } };
  const window = { bindings: [{ source: 'codex', subscriptionRef: null, state: 'unbound', reason: 'two_accounts', sessions: 1,
    tokens, costUsd: null, pricedTokens: 0 }], tokens, costUsd: null, costState: 'unpriced', sessionCount: 1, projectCount: 0,
    projects: [], sessions: [], otherProjects: other, otherSessions: other, backgroundReview: null };
  for (const subscription of data.history.subscriptions) delete subscription.usage;
  data.history.usage = { measure: 'total-tokens', today: window, recent7d: window, recent30d: window };
  expect(await receive('display', { data })).toBe(true);
  await page.clock.setFixedTime(new Date('2026-11-05T12:30:00Z'));
  expect(await receive('tick', { nowUnixMs: String(Date.parse('2026-11-05T12:30:00Z')), reason: 'deadline' })).toBe(true);
  await page.getByRole('button', { name: '7 days', exact: true }).click();
  await expect(rows.getByRole('row').filter({ hasText: 'codex' }).locator('[data-role=reading-number]')).toHaveText('8K');
  await expect(chart.getByText('As of Nov 4', { exact: true })).toBeVisible();
});

// #2501 design review, item 5: kept figures with stale prices, and on a peak day, keep their whole date.
for (const peak of [false, true]) {
  test(`#2501: kept 7 and 30 day Usage with stale prices${peak ? ' and a peak day' : ''} shows its whole day and month`, async ({ page }) => {
    const data = usageSample();
    Object.assign(data.history.cost, { publicationStale: true,
      daily: [bucket('2026-11-03', 'codex', 1_200_000_000), bucket('2026-11-04', 'codex', 55_600_000)] });
    if (peak) data.details.peaks = [{ rowId: data.projection.rows[0].id, startsAt: '2026-11-04T12:00:00Z', endsAt: '2026-11-04T13:00:00Z', status: 'confirmed' }];
    const receive = await openUsage(page, data);
    await page.locator('[data-role=te-page-key]').nth(1).click();
    expect(await receive('tick', { nowUnixMs: String(Date.parse('2026-11-05T12:00:00Z')), reason: 'deadline' })).toBe(true);
    for (const lever of [1, 2]) {
      await page.locator('[data-role=te-range-key]').nth(lever).click();
      const date = page.locator('[data-role=te-usage-retained]');
      await expect(date).toHaveText('As of Nov 4');
      await expect(date).toHaveAttribute('title', 'As of Nov 4, 2026');
      const [own, grey] = await Promise.all([date.boundingBox(), page.locator('[data-role=te-usage-chart] h2 small').boundingBox()]);
      expect(own.x + own.width).toBeLessThanOrEqual(grey.x + grey.width + 0.5);
    }
  });
}

/** A selected Codex account with unconfirmed records; `own` is the account's use per column of 5 (30d) and 7 (7d). */
function unconfirmedSample({ own, unconfirmed, extraModels = 0 }) {
  const data = structuredClone(PROVIDER_SCENARIOS['provider-codex-unbound'].mut(sampleWithDetails()));
  const bound = PROVIDER_SCENARIOS['provider-codex-bound'].mut(sampleWithDetails()).history;
  if (own) data.history.subscriptions = bound.subscriptions;
  for (const [key, width] of [['recent30d', 5], ['recent7d', 7]]) {
    const window = data.history.usage[key];
    const padded = slots => [...slots, ...Array(width - slots.length).fill(0)];
    window.bindings[0].slots = padded(unconfirmed);
    if (!own) continue;
    const mine = structuredClone(bound.usage[key]);
    mine.bindings[0].slots = padded(own);
    window.bindings.push(...mine.bindings);
    window.sessions.push(...mine.sessions);
    window.subscriptionProjects = mine.subscriptionProjects;
    window.sessionCount++;
    window.tokens.total += mine.tokens.total;
    const models = window.subscriptionProjects[0].models;
    for (let index = 0; index < extraModels; index++) models.push({ ...models[0], model: 'extra-model-' + index, tokens: 10 });
  }
  return data;
}

async function openUnconfirmed(page, data, look, lever = 2) {
  const receive = await openUsage(page, data);
  expect(await receive('appearance', { ...appearance, reduceMotion: true, ...look })).toBe(true);
  await page.locator('[data-role=te-subscription]').first().click();
  await page.locator('[data-role=te-range-key]').nth(lever).click();
  await page.locator('[data-role=te-page-key]').nth(1).click();
}

const paint = (locator, pseudo) => locator.evaluate((element, pseudo) => {
  const style = getComputedStyle(element, pseudo);
  return { fill: style.backgroundColor, edge: style.borderTopStyle === 'none' ? 0 : parseFloat(style.borderTopWidth), ink: style.borderTopColor };
}, pseudo);
const clear = 'rgba(0, 0, 0, 0)';

for (const theme of ['night', 'day']) for (const teContrast of [false, true]) {
  test(`#3293: the two series differ by shape and match their keys, ${theme}${teContrast ? ', Increase Contrast' : ''}`, async ({ page }, info) => {
    await openUnconfirmed(page, unconfirmedSample({ own: [500, 1000, 4500, 0, 3300], unconfirmed: [300, 2000, 1000, 3000, 3000] }),
      { theme, teContrast });
    // The second column holds both series on one past day.
    const slot = page.locator('.te-usage-slot').nth(1);
    const own = await paint(slot.locator('[data-role=te-usage-bar]'));
    const other = await paint(slot.locator('[data-role=te-usage-unconfirmed]'));
    expect(own.fill).not.toBe(clear);
    expect(own.edge).toBe(0);
    expect(other).toMatchObject({ fill: clear, edge: 1 });
    for (const key of ['[data-role=te-usage-key]', '[data-role=te-usage-unbound] .te-usage-grey-key'])
      expect(await paint(page.locator(key), '::before')).toEqual(other);
    expect((await paint(page.locator('[data-role=te-usage-chart] h2'), '::before')).fill).toBe(own.fill);
    await page.screenshot({ path: info.outputPath('usage.png'), animations: 'disabled' });
  });
}

for (const [lever, range] of [[2, '30d'], [1, '7d']]) {
  test(`#3293: an account's amount stands over its own bar beside a taller unconfirmed one, ${range}`, async ({ page }, info) => {
    await openUnconfirmed(page, unconfirmedSample({ own: [500, 500, 5000, 0, 3300], unconfirmed: [3000, 2000, 1000, 3000, 300] }), {}, lever);
    const left = (await page.locator('.te-lower').boundingBox()).x;
    let checked = 0;
    for (const slot of await page.locator('.te-usage-slot').all()) {
      const amount = slot.locator('.te-usage-amount'), grey = slot.locator('[data-role=te-usage-unconfirmed]');
      if (!await amount.count() || !await grey.count()) continue;
      const [text, own, other] = await Promise.all([amount.boundingBox(), slot.locator('[data-role=te-usage-bar]').boundingBox(),
        grey.boundingBox()]);
      expect(other.x - (text.x + text.width), 'the number clears the unconfirmed bar by at least 6 pt').toBeGreaterThanOrEqual(6);
      expect(text.x + text.width).toBeGreaterThan(own.x + own.width / 2);
      expect(Math.abs(own.y - (text.y + text.height))).toBeLessThanOrEqual(2);
      expect(text.x, 'and is not cut at the glass').toBeGreaterThanOrEqual(left);
      checked++;
    }
    expect(checked).toBeGreaterThanOrEqual(3);
    await page.screenshot({ path: info.outputPath('usage.png'), animations: 'disabled' });
  });
}

for (const locale of ['en', 'zh-CN']) for (const mixed of [false, true]) {
  test(`#3293: the chart names its series without scrolling, ${mixed ? 'four or more models' : 'unconfirmed only'}, ${locale}`, async ({ page }, info) => {
    await openUnconfirmed(page, unconfirmedSample({ own: mixed ? [0, 1000, 5000, 0, 3300] : null,
      unconfirmed: [300, 2000, 1000, 3000, 3000], extraModels: 4 }), { locale });
    if (mixed) expect(await page.locator('[data-role=te-usage-rows] [role=row]').count()).toBeGreaterThanOrEqual(4);
    const heading = locale === 'en' ? 'Records without an account' : '没对上账号的记录';
    const key = page.locator('[data-role=te-usage-key]');
    await expect(key).toHaveText(`${heading} · 9.3K ${locale === 'en' ? 'tokens · not in total' : 'token · 未计入合计'}`);
    const title = page.locator('[data-role=te-usage-chart] h2');
    await expect(title).toContainText(mixed ? '9.3K' : locale === 'en' ? 'No confirmed use' : '没有已确认的用量');
    const [line, chart] = await Promise.all([key.boundingBox(), page.locator('.te-lower').boundingBox()]);
    expect(line.y).toBeGreaterThanOrEqual(chart.y);
    expect(line.y + line.height).toBeLessThanOrEqual(chart.y + chart.height);
    expect(await page.locator('[data-role=te-usage-waiting]').evaluate(element => element.scrollWidth - element.clientWidth),
      'the key is not cut').toBeLessThanOrEqual(0);
    await page.screenshot({ path: info.outputPath('usage.png'), animations: 'disabled' });
  });
}

for (const locale of ['en', 'zh-CN']) for (const mixed of [false, true]) {
  test(`#3293 Codex ${mixed ? 'mixed' : 'unconfirmed only'} ${locale}`, async ({ page }, info) => {
    const data = structuredClone(PROVIDER_SCENARIOS['provider-codex-unbound'].mut(sampleWithDetails()));
    const window = data.history.usage.recent30d;
    window.bindings[0].slots = [300, 2000, 1000, 3000, 3000];
    if (mixed) {
      const bound = PROVIDER_SCENARIOS['provider-codex-bound'].mut(sampleWithDetails()).history;
      const own = structuredClone(bound.usage.recent30d);
      own.bindings[0].slots = [0, 1000, 5000, 0, 3300];
      window.bindings.push(...own.bindings);
      window.sessions.push(...own.sessions);
      window.subscriptionProjects = own.subscriptionProjects;
      window.sessionCount++;
      window.tokens.total += own.tokens.total;
      data.history.subscriptions = bound.subscriptions;
    }
    const receive = await openUsage(page, data);
    expect(await receive('appearance', { ...appearance, locale, reduceMotion: true })).toBe(true);
    await page.locator('[data-role=te-subscription]').first().click();
    await page.locator('[data-role=te-range-key]').nth(2).click();
    await page.locator('[data-role=te-page-key]').nth(1).click();
    const heading = locale === 'en' ? 'Records without an account' : '没对上账号的记录';
    await expect(page.locator('[data-role=te-usage-unbound]')).toContainText(heading);
    await expect(page.locator('[data-role=te-usage-unconfirmed]')).toHaveCount(5);
    await expect(page.locator('[data-role=te-usage-bar]')).toHaveCount(mixed ? 3 : 0);
    await page.screenshot({ path: info.outputPath('usage.png'), animations: 'disabled' });
    await page.locator('[data-role=te-page-key]').nth(2).click();
    await expect(page.locator('.te-where-unconfirmed')).toHaveText(locale === 'en' ? '1 more with an unknown account' : '另有 1 个会话账号不明');
    await expect(page.locator('[data-reading-owner=unbound]')).toHaveCount(1);
    await expect(page.locator('.te-where-session')).toHaveCount(mixed ? 2 : 1);
    await expect(page.locator('.te-where-projects h2')).toContainText(locale === 'en' ?
      (mixed ? '1 session' : '0 confirmed sessions') : (mixed ? '1 个会话' : '0 个已确认会话'));
    if (!mixed) await expect(page.locator('.te-where-projects')).not.toContainText(locale === 'en' ? 'No projects recorded' : '没有项目记录');
    await page.screenshot({ path: info.outputPath('where.png'), animations: 'disabled' });
  });
}

// #3293: the states the native capture pictures. On a Mac its harness presses these keys and waits for these words.
for (const [scene, { keys, shown, ready }] of Object.entries(unconfirmedScenes)) for (const locale of ['en', 'zh-CN']) {
  const themes = scene.startsWith('usage-') || scene.startsWith('where-unconfirmed-full-') ||
    /-(app-not-running|two-reasons|one-session|foot-note|older-history)$/.test(scene) ? ['day', 'night'] : ['night'];
  for (const theme of themes) test(`#3293: the capture state ${scene} shows what its harness waits for, ${locale}, ${theme}`, async ({ page }, info) => {
    const receive = await openUsage(page, teEdgeFixture(scene, now.toISOString()));
    expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true })).toBe(true);
    await page.locator('[data-role=te-range-key]').nth(1).click();
    const key = { 'key-sub-1': page.locator('[data-role=te-subscription]').first(),
      'key-page-usage': page.locator('[data-role=te-page-key]').nth(1), 'key-page-where': page.locator('[data-role=te-page-key]').nth(2) };
    for (const id of keys) await key[id].click();
    await expect.poll(() => page.evaluate(shown)).toBe(true);
    await expect(page.locator('.te-ghost')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready.then(() => 0));
    if (scene === 'usage-unconfirmed-zcode-key' || scene === 'usage-unconfirmed-mixed' || scene === 'usage-unconfirmed-only') {
      const notice = page.locator('[data-role=te-usage-unbound]');
      const sentence = scene === 'usage-unconfirmed-zcode-key'
        ? (locale === 'en' ? 'Not counted under this API key: 1 ZCode session.' : '未计入这个 API 密钥：1 个 ZCode 会话。')
        : (locale === 'en' ? 'Excluded from this account: 2 sessions could not be verified.' : '未计入此账号：有 2 个会话无法确认归属。');
      await expect(notice).toContainText(sentence);
      await expect(notice).toContainText(locale === 'en' ? 'Records without an account' : '没对上账号的记录');
      if (scene === 'usage-unconfirmed-mixed' || scene === 'usage-unconfirmed-only') {
        // Run the native check before Playwright can scroll the notice into view.
        expect(ready).toBeTruthy();
        await expect.poll(() => page.evaluate(ready)).toBe(true);
        const glass = page.locator('.te-top').filter({ has: notice });
        const [offset, end] = await glass.evaluate(node => [node.scrollTop, node.scrollHeight - node.clientHeight]);
        expect(Math.abs(end - offset)).toBeLessThan(2);
        if (scene === 'usage-unconfirmed-mixed') {
          // A redraw between polls can put the glass back at the first row.
          await glass.evaluate(node => { node.scrollTop = 0; });
          await expect.poll(() => page.evaluate(ready)).toBe(true);
        } else {
          const chart = page.locator('[data-role=te-usage-chart]');
          await expect(chart.locator('h2')).toContainText(locale === 'en' ? 'No confirmed use' : '没有已确认的用量');
          await expect(chart.locator('.te-usage-bars')).toBeInViewport({ ratio: 1 });
        }
        await expect(notice).toBeInViewport({ ratio: 1 });
      }
      await notice.scrollIntoViewIfNeeded();
      await expect(notice).toBeInViewport({ ratio: 1 });
      const size = await notice.evaluate(node => [node.scrollWidth, node.clientWidth, node.scrollHeight, node.clientHeight]);
      expect(size[0]).toBeLessThanOrEqual(size[1]);
      expect(size[2]).toBeLessThanOrEqual(size[3]);
    }
    // The same wait the native capture makes before it takes the picture.
    if (/^usage-.*-(app-not-running|two-reasons)$/.test(scene))
      await expect.poll(() => page.evaluate(ready)).toBe(true);
    if (scene === 'usage-unconfirmed-mixed') {
      const amounts = page.locator('.te-usage-amount');
      await expect(amounts).toHaveCount(6);
      const outlines = await page.locator('[data-role=te-usage-unconfirmed]').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
      for (const amount of await amounts.all()) {
        const text = await amount.boundingBox();
        const own = await amount.locator('..').locator('[data-role=te-usage-bar]').boundingBox();
        expect(text.x).toBeLessThanOrEqual(own.x + own.width / 2);
        expect(text.x + text.width).toBeGreaterThan(own.x + own.width / 2);
        expect(own.y - (text.y + text.height)).toBeGreaterThanOrEqual(0);
        expect(own.y - (text.y + text.height)).toBeLessThanOrEqual(2);
        for (const other of outlines) {
          const gap = Math.max(other.x - text.x - text.width, text.x - other.x - other.width);
          expect(gap, `${locale} ${theme} ${await amount.textContent()} clearance`).toBeGreaterThanOrEqual(6);
        }
      }
    }
    if (scene.startsWith('where-unconfirmed-full-')) {
      const line = page.locator('[data-role=te-where-account]');
      const list = page.locator('[data-role=te-where-sessions]');
      await expect(line).toContainText(locale === 'en' ? 'with an unknown account' : '账号不明');
      expect(await list.evaluate(node => node.scrollTop)).toBe(0);
      // Four listed sessions: the note stands under the list, at the right of the headline and over the projects. In
      // English the records' words do not fit beside the headline, so there it has a line of its own under the projects.
      const atFoot = scene === 'where-unconfirmed-full-records' && locale === 'en';
      const [notice, glass, sessions, heading, projects] = await Promise.all([line.boundingBox(), page.locator('.te-screen').boundingBox(),
        list.boundingBox(), page.locator('.te-where-projects h2').boundingBox(),
        page.locator('.te-where-projects li').nth(atFoot ? -1 : 0).boundingBox()]);
      expect(notice.y).toBeGreaterThanOrEqual(sessions.y + sessions.height);
      if (atFoot) expect(notice.y).toBeGreaterThanOrEqual(projects.y + projects.height - 0.5);
      else expect(notice.y + notice.height).toBeLessThanOrEqual(projects.y + 0.5);
      expect(Math.abs(notice.x + notice.width - heading.x - heading.width)).toBeLessThanOrEqual(2);
      expect(notice.x + notice.width).toBeLessThanOrEqual(glass.x + glass.width);
      expect(await line.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    }
    if (scene === 'where-unconfirmed-foot-note') {
      // The note has its own line under the project lines, at the right.
      const [notice, heading, last] = await Promise.all([page.locator('[data-role=te-where-account]').boundingBox(),
        page.locator('.te-where-projects h2').boundingBox(), page.locator('.te-where-projects li').last().boundingBox()]);
      expect(notice.y).toBeGreaterThanOrEqual(last.y + last.height - 0.5);
      expect(Math.abs(notice.x + notice.width - heading.x - heading.width)).toBeLessThanOrEqual(2);
    }
    const finish = theme === 'day' ? 'silver' : 'black';
    const language = locale === 'en' ? 'en-US' : locale;
    const name = scene.startsWith('usage-') ? `${scene}-${finish}-${language}` : scene;
    await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' });
  });
}

// #4574: the notice is 48 px while its sentence fits, and 51 px when it needs two lines under its amount.
const noticeSize = notice => notice.evaluate(node => {
  const box = node.getBoundingClientRect(), text = document.createRange();
  text.selectNodeContents(node);
  const below = [];
  for (let next = node.nextElementSibling; next; next = next.nextElementSibling) below.push(next.getBoundingClientRect().top);
  return { height: node.offsetHeight,
    cut: node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth ||
      text.getBoundingClientRect().bottom > box.bottom + 0.5,
    covered: below.filter(top => top < box.bottom - 0.5).length, rows: below.length };
});
for (const locale of ['en', 'zh-CN']) for (const scene of ['usage-unconfirmed-app-not-running', 'usage-unconfirmed-two-reasons', 'usage-unconfirmed-all']) {
  test(`#4574: the notice height follows its sentence, ${scene}, ${locale}`, async ({ page }) => {
    const height = scene === 'usage-unconfirmed-two-reasons' && locale === 'en' ? 51 : 48;
    const receive = await openUsage(page, teEdgeFixture(scene, now.toISOString()));
    expect(await receive('appearance', { ...appearance, locale })).toBe(true);
    await page.locator('[data-role=te-range-key]').nth(1).click();
    if (scene !== 'usage-unconfirmed-all') await page.locator('[data-role=te-subscription]').first().click();
    await page.locator('[data-role=te-page-key]').nth(1).click();
    await expect(page.locator('.te-ghost')).toHaveCount(0);
    await page.evaluate(() => document.fonts.ready.then(() => 0));
    const notice = page.locator('[data-role=te-usage-unbound]');
    await notice.scrollIntoViewIfNeeded();
    await expect(notice).toBeInViewport({ ratio: 1 });
    const size = await noticeSize(notice);
    expect(size).toMatchObject({ height, cut: false, covered: 0 });
    // The All scope lists the records' tools under the sentence; an account's scope ends with it.
    expect(size.rows > 0).toBe(scene === 'usage-unconfirmed-all');
    const [glass, lower] = await Promise.all([page.locator('.te-screen > .te-top').boundingBox(), page.locator('.te-screen > .te-lower').boundingBox()]);
    const line = await notice.boundingBox();
    expect(line.y).toBeGreaterThanOrEqual(glass.y);
    expect(line.y + line.height).toBeLessThanOrEqual(glass.y + glass.height + 0.5);
    expect(glass.y + glass.height).toBeLessThanOrEqual(lower.y + 0.5);
    // The copy that a page turn draws over has the same row.
    await page.evaluate(() => {
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (frames, options) {
        const animation = animate.call(this, frames, options);
        if (frames.some?.(frame => 'clipPath' in frame)) animation.pause();
        return animation;
      };
    });
    await page.locator('[data-role=te-page-key]').nth(2).click();
    const copy = page.locator('.te-ghost [data-snapshot-role=te-usage-unbound]');
    await expect(copy).toHaveCount(1);
    expect(await noticeSize(copy)).toMatchObject({ height, cut: false, covered: 0, rows: size.rows });
  });
}
