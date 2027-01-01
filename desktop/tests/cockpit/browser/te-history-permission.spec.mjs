// SPDX-License-Identifier: MIT
// #2709: the notice that names the tools waiting for history permission is in view and never cuts a name, on Models, Where and Usage.
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';
import { withEffortComparisons } from '../te-comparison-fixture.mjs';

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });
const now = '2026-11-04T12:30:00Z', ref = '0123456789abcdef';
const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
const other = { tokens: tokens(0), costUsd: null, costState: 'unpriced', count: 0, share: 0 };
const entity = { entities: 0, top: [], totalObservedOutputTokens: 0 };
const ranking = { attribution: 'source', measure: 'observed-output-tokens', recent7d: entity, recent30d: entity };
const history = (waiting, extra) => ({ version: 1, coverage: 'local-history', dailyFrom: null, recordingSince: null, cycles: [], daily: [], hourly: [],
  sources: ['codex'], tools: ranking, models: ranking, projects: { recent7d: [], recent30d: [] }, subscriptions: [], ...extra,
  providerHistory: waiting.map(tool => ({ tool, availability: 'consent_required' })) });

/** Codex has four sessions, one running; the tools in `waiting` wait. */
function sessionsData(waiting) {
  const data = sampleWithDetails();
  // A published speed for every level, so the 3D points stand apart in depth.
  for (const model of data.details.publication.models) model.efforts.forEach((level, index) => { level.time = 60 + index * 40; });
  const sessions = [['a', true, 5], ['b', false, 60], ['c', false, 90], ['d', false, 200]].map(([id, running, minutes], index) => {
    const at = new Date(Date.parse(now) - minutes * 60_000).toISOString();
    return { projectRef: 'p1', projectKind: 'repo', projectState: 'named', projectLabel: 'Workshop', model: 'model-a', effort: 'medium', modelApprox: false,
      costUsd: null, costState: 'unpriced', running, share: 0.25, title: 'Session ' + id, sessionRef: '00000000000000a' + index, source: 'codex',
      subscriptionRef: ref, firstObservedAt: new Date(Date.parse(at) - 1_800_000).toISOString(), lastObservedAt: at, tokens: tokens(4000 - index * 1000) };
  });
  const usage = { tokens: tokens(10_000), costUsd: null, costState: 'unpriced', projectCount: 0, sessionCount: 4, projects: [], sessions,
    otherProjects: other, otherSessions: other, backgroundReview: null };
  data.history = history(waiting, { usage: { measure: 'total-tokens', today: usage, recent7d: usage, recent30d: usage } });
  data.details.recentSessions = sessions.map(session => ({ sessionRef: session.sessionRef, subscriptionRef: ref, source: 'codex', model: session.model,
    effort: session.effort, projectLabel: null, lastObservedAt: session.lastObservedAt, totalTokens: session.tokens.total }));
  return withEffortComparisons(data);
}
/** Six subscriptions with use in five; the sixth, on the second page, waits. */
function sixData(peak) {
  const data = sampleWithDetails(), seed = data.projection.rows[0], sources = ['codex', 'claude', 'cursor', 'gemini', 'grok', 'antigravity'];
  data.projection.rows = sources.map((id, index) => {
    const row = structuredClone(seed), subscriptionRef = index ? '000000000000003' + index : ref;
    Object.assign(row, { id, order: index, name: { en: id, zh: id }, state: 'fresh', expiresAt: null });
    Object.assign(row.accounts[0], { subscriptionRef });
    return row;
  });
  data.subscriptions = data.projection.rows.map(row => ({ subscriptionRef: row.accounts[0].subscriptionRef, accounts: [{ tool: row.id, account: row.accounts[0] }] }));
  const bucket = (at, source) => ({ at, source, pricedTokens: 1_000_000, unpricedTokens: 0, estimatedUsd: 1 });
  data.history = history(['antigravity'], {
    subscriptions: data.projection.rows.slice(0, 5).map(row => ({ subscriptionRef: row.accounts[0].subscriptionRef, sources: [{ source: row.id, bindingBasis: 'source-wide-current-binding',
      recent7d: { inputTokens: null, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null, eligibleRequests: 0, observedRequests: 0, generationTps: null, cacheHitRatio: null },
      recent30d: { inputTokens: null, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null, eligibleRequests: 0, observedRequests: 0, generationTps: null, cacheHitRatio: null } }] })),
    cost: { basis: 'api-list-price', currency: 'USD', pricesAsOf: null, models: { today: [], recent7d: [], recent30d: [] },
      daily: sources.slice(0, 5).map(source => bucket('2026-11-04', source)), hourly: sources.slice(0, 5).map(source => bucket('2026-11-04T10:00:00Z', source)) } });
  data.details.recentSessions = [];
  data.details.peaks = peak ? [{ rowId: 'codex', startsAt: '2026-11-04T09:00:00Z', endsAt: '2026-11-04T11:00:00Z', status: 'confirmed' }] : [];
  return data;
}
async function open(page, data, look) {
  await page.clock.setFixedTime(new Date(now));
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands(), receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, reduceMotion: true, ...look }, shell: { ...shell, range: 'today' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.evaluate(() => document.fonts.ready.then(() => 0));
}
const words = {
  en: { one: 'Allow history: Claude Code', two: 'Allow history: Codex, Claude Code', three: 'Allow history: 3 tools', threeWide: 'Allow history: Claude Code, antigravity, copilot', six: 'Allow history: antigravity' },
  'zh-CN': { one: '历史待授权：Claude Code', two: '历史待授权：Codex、Claude Code', three: '历史待授权：3 个工具', threeWide: '历史待授权：Claude Code、antigravity、copilot', six: '历史待授权：antigravity' },
};
/** The names as drawn: their own width, the room of their line, and what covers their middle. */
const drawn = names => names.evaluate(node => {
  const box = node.getBoundingClientRect(), line = node.parentElement.getBoundingClientRect(), hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  return { cut: Math.max(0, box.width - line.width - .5), seen: hit === node || node.contains(hit) || node.parentElement === hit };
});

for (const [locale, text] of Object.entries(words)) {
  test('#3391 Where keeps the permission notice below the no-project row: ' + locale, async ({ page }) => {
    const data = sessionsData(['claude']);
    for (const session of data.history.usage.today.sessions) {
      Object.assign(session, { projectRef: null, projectKind: 'none', projectState: 'none', projectLabel: null });
    }
    await open(page, data, { locale });
    await page.keyboard.press('Meta+3');
    const projects = page.locator('[data-role=te-where-projects]');
    await expect(projects.locator('li')).toContainText(locale === 'en' ? 'No project' : '没有项目');
    await expect(projects.locator('li strong')).toHaveText('10K');
    await expect(projects.locator('h2')).not.toContainText(locale === 'en' ? '1 project' : '1 个项目');
    await expect(projects.locator('[data-role=te-where-waiting]')).toHaveText(text.one);
  });

  test('#2709 Models and Where name the waiting tools whole, or say how many: ' + locale, async ({ browser }) => {
    for (const [waiting, want] of [[['claude'], text.one], [['codex', 'claude'], text.two], [['claude', 'antigravity', 'copilot'], text.three]]) {
      const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });
      try {
        await open(page, sessionsData(waiting), { locale });
        const names = page.locator('[data-role=te-history-waiting]');
        await page.keyboard.press('Meta+4');
        for (const view of ['flat', '3D']) {
          if (view === '3D') await page.keyboard.press('Meta+4');
          await expect(page.locator('[data-role=te-effort-map]')).toHaveAttribute('data-view', view === '3D' ? 'wireframe' : 'ladder');
          const label = want + ' Models ' + view, line = page.locator('[data-role=te-map-waiting]');
          await expect(line, label).toHaveText(want);
          expect(await line.evaluate(node => node.scrollWidth - node.clientWidth), label).toBeLessThanOrEqual(0);
          expect(await drawn(names), label).toMatchObject({ seen: true });
        }
        await page.keyboard.press('Meta+3');
        // #2501: four rows leave the list no room for a name, so the waiting tools stand under the projects, inside the glass.
        const line = page.locator('[data-role=te-where-waiting]');
        // The line is the glass wide, so three names that Models has to count are still written whole here.
        await expect(line.locator('[data-role=te-history-waiting]')).toHaveText(want === text.three ? text.threeWide : want);
        const where = await drawn(line.locator('[data-role=te-history-waiting]'));
        expect(where.cut, want + ' Where').toBeLessThanOrEqual(0);
        expect(where.seen, want + ' Where').toBe(true);
        const [own, glass, last] = await Promise.all([line, page.locator('[data-role=te-screen]'), page.locator('.te-where-projects li').last()].map(part => part.boundingBox()));
        expect(own.y, want + ' Where below the projects').toBeGreaterThanOrEqual(last.y + last.height);
        expect(own.y + own.height, want + ' Where inside the glass').toBeLessThanOrEqual(glass.y + glass.height);
      } finally { await page.close(); }
    }
  });

  test('#2709 All Usage names a waiting tool from the second page without scrolling: ' + locale, async ({ browser }) => {
    for (const peak of [true, false]) {
      const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });
      try {
        await open(page, sixData(peak), { locale });
        await page.keyboard.press('Meta+2');
        for (const [index, range] of ['today', '7d', '30d'].entries()) {
          await page.locator('[data-role=te-range-key]').nth(index).click();
          const label = [range, peak ? 'peak' : 'no peak'].join(', '), line = page.locator('[data-role=te-usage-waiting]');
          await expect(line, label).toHaveText(text.six);
          await expect(page.locator('.te-usage-peak'), label).toHaveCount(peak ? 1 : 0);
          const at = await line.evaluate(node => {
            const deck = document.querySelector('[data-role=te-deck]').getBoundingClientRect(), box = node.getBoundingClientRect(), glass = document.querySelector('[data-role=te-screen]').getBoundingClientRect();
            const meets = other => { const b = other.getBoundingClientRect(); return b.width && b.height && b.left < box.right && b.right > box.left && b.top < box.bottom && b.bottom > box.top; };
            return { left: box.left - deck.left, cut: node.scrollWidth - node.clientWidth, inside: box.top >= glass.top && box.bottom <= glass.bottom && box.right <= glass.right,
              covers: [...document.querySelectorAll('[data-role=te-usage-bar], .te-usage-slot > span, .te-usage-peak, [data-role=te-usage-rows] [role=row]')].filter(meets).length,
              slots: document.querySelectorAll('[data-role=te-usage-bar]').length, scrolled: document.querySelector('.te-top').scrollTop };
          });
          expect(at, label).toMatchObject({ cut: 0, inside: true, covers: 0, scrolled: 0 });
          expect(at.slots, label).toBeGreaterThan(0);
          expect(Math.abs(at.left - 138), label + ' left ' + at.left).toBeLessThanOrEqual(1);
        }
      } finally { await page.close(); }
    }
  });

  async function checkUsageNames(browser, peak) {
    const en = locale === 'en', name = id => en ? 'Not counted: ' + id : '未计入：' + id;
    for (const [states, want] of [
      [{ antigravity: 'not_counted' }, name('antigravity')],
      // One name too long for the line gives way to its number as well; the title keeps it.
      [{ antigravity: 'not_counted', long: ' with a very long name that is much too long for the line under the chart' }, en ? 'Not counted: 1 tool' : '未计入：1 个工具'],
      [{ antigravity: 'not_counted', grok: 'not_counted' }, name(en ? 'grok, antigravity' : 'grok、antigravity')],
      // Two long names do not fit beside each other; their number does.
      [{ antigravity: 'not_counted', grok: 'not_counted', long: ' with a very long name of its own' }, en ? 'Not counted: 2 tools' : '未计入：2 个工具'],
      [{ antigravity: 'consent_required', grok: 'not_counted' }, (en ? 'Allow history: antigravity' : '历史待授权：antigravity') + ' · ' + name('grok')],
    ]) {
      const page = await browser.newPage({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });
      try {
        const data = sixData(peak), { long, ...tools } = states;
        data.history.providerHistory = Object.entries(tools).map(([tool, availability]) => ({ tool, availability }));
        // A tool that the totals leave out has no figure.
        data.history.subscriptions = data.history.subscriptions.filter(entry => !tools[entry.sources[0].source]);
        if (long) for (const row of data.projection.rows) if (tools[row.id]) row.name = { en: row.id + long, zh: row.id + long };
        await open(page, data, { locale });
        await page.keyboard.press('Meta+2');
        await page.locator('[data-role=te-range-key]').nth(2).click();
        const line = page.locator('[data-role=te-usage-waiting]');
        await expect(line).toHaveText(want);
        const full = Object.keys(tools).filter(id => tools[id] === 'not_counted').map(id => data.projection.rows.find(row => row.id === id).name.en);
        await expect(line.locator('[data-role=te-usage-not-counted]')).toHaveAttribute('title', name(full.sort((a, b) => b.localeCompare(a)).join(en ? ', ' : '、')));
        const at = await line.evaluate(node => {
          const box = node.getBoundingClientRect(), glass = document.querySelector('[data-role=te-screen]').getBoundingClientRect();
          const meets = other => { const b = other.getBoundingClientRect(); return b.width && b.height && b.left < box.right && b.right > box.left && b.top < box.bottom && b.bottom > box.top; };
          return { cut: node.scrollWidth - node.clientWidth, inside: box.top >= glass.top && box.bottom <= glass.bottom && box.right <= glass.right,
            covers: [...document.querySelectorAll('[data-role=te-usage-bar], .te-usage-slot > span, .te-usage-peak, [data-role=te-usage-rows] [role=row]')].filter(meets).length };
        });
        expect(at, want).toEqual({ cut: 0, inside: true, covers: 0 });
      } finally { await page.close(); }
    }
  }

  for (const peak of [true, false]) {
    const variant = peak ? 'with peak' : 'without peak';
    test('#2991 the line under the Usage chart names the tools left out of the total and never cuts a name: ' + locale + ' ' + variant, async ({ browser }) => {
      await checkUsageNames(browser, peak);
    });
  }
}
