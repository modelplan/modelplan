// SPDX-License-Identifier: MIT
// Test only (#4249). Synthetic scenes on a fixed clock for the state tables of Where, Usage, Models and Alerts, delivered
// to the Deck the way the app delivers them. The words the pages are checked for live in tests/shared/states/, never here.
import { readFileSync } from 'node:fs';
import { appearance, commands, pageId, sampleWithDetails, shell } from './fixture.mjs';
import { screenText } from './quota-states-fixture.mjs';
import { withEffortComparisons } from './te-comparison-fixture.mjs';

/* ---------- the table's words ---------- */

export const LOCALES = ['en', 'zh-CN'];
export const readTable = name => JSON.parse(readFileSync(new URL(`../shared/states/${name}.json`, import.meta.url), 'utf8'));
/** The clauses of a row's words in one language: what the page shows apart. */
export function wordsOf(table, id, locale) {
  const row = table.find(entry => entry.id === id);
  return locale === 'en' ? row.en.split('; ') : row.zh.split('；');
}
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A word of the table as the page may set it: any capitalisation and spacing, never part of a longer word or number. */
export const pattern = word => new RegExp((/^[a-z0-9]/i.test(word) ? '(?<![a-z0-9.])' : '') +
  word.split(/\s+/).map(escaped).join('\\s*') + (/[a-z0-9]$/i.test(word) ? '(?![a-z0-9])' : ''), 'i');

/** What one check reads and presses on one page. */
export function deck(page, locale, { expect }) {
  const d = {
    page, locale,
    open: async scene => { d.receive = await openPage(page, scene, locale, { expect }); },
    glass: async () => (await screenText(page)).replace(/\s+/g, ' '),
    says: async word => expect(await d.glass(), `the glass says "${word}"`).toMatch(pattern(word)),
    never: async word => expect(await d.glass(), `the glass does not say "${word}"`).not.toMatch(pattern(word)),
    count: (selector, n) => expect(page.locator(selector)).toHaveCount(n),
    /** A session row of Where, found by its token total, which today's row and the table's both show. */
    session: total => page.locator('[data-role=te-where-sessions] [role=row]').filter({ hasText: total }),
    rowSays: (row, word) => expect(row, `the row says "${word}"`).toContainText(pattern(word), { useInnerText: true, timeout: 1000 }),
  };
  return d;
}

/* ---------- the clock and the pages ---------- */

/** Today is Dec 30, so that the Where table's example of an earlier day, Dec 28, lies inside seven days. UTC. */
export const NOW = '2026-12-30T12:30:00Z';
const TODAY = '2026-12-30';
const MINUTE = 60_000;
const at = minutes => new Date(Date.parse(NOW) + minutes * MINUTE).toISOString();
export const PAGES = { quota: 0, usage: 1, where: 2, models: 3 };

const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
const none = { tokens: tokens(0), costUsd: null, costState: 'unpriced', count: 0, share: 0 };
const entity = { entities: 0, top: [], totalObservedOutputTokens: 0 };
const ranking = { attribution: 'source', measure: 'observed-output-tokens', recent7d: entity, recent30d: entity };
const emptyHistory = () => ({ version: 1, coverage: 'local-history', dailyFrom: null, recordingSince: null, cycles: [],
  daily: [], hourly: [], sources: ['codex', 'claude'], tools: ranking, models: ranking,
  projects: { recent7d: [], recent30d: [] }, subscriptions: [] });

/** The first two subscriptions, Codex and Claude Code, with current readings. */
export function base() {
  const data = sampleWithDetails();
  data.calculatedOn = TODAY;
  const [first, second] = data.projection.rows;
  second.accounts[0].subscriptionRef = '0000000000000022';
  data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef: second.accounts[0].subscriptionRef });
  for (const row of [first, second]) {
    Object.assign(row, { state: 'fresh', consent: 'allowed', expiresAt: null });
    const [account] = row.accounts;
    Object.assign(account, { valueState: 'current', observedAt: at(-2), freshUntil: at(60) });
    for (const window of account.windows) Object.assign(window, { current: true, validUntil: at(60), resetsAt: at(120) });
  }
  return data;
}
export const refs = data => data.subscriptions.map(subscription => subscription.subscriptionRef);

const waitingFor = tools => tools.map(tool => ({ tool, availability: 'consent_required' }));

/* ---------- Where ---------- */

/** One local session. `ref` is its subscription (null: unknown account); `first` and `last` are moments of its records. */
export function session(id, total, { ref, title = null, source = 'codex', project = 'Workshop', kind = 'repo',
  state = 'named', first = `${TODAY}T09:10:00Z`, last = at(-5) } = {}) {
  return { projectRef: 'p1', projectKind: kind, projectState: state, projectLabel: state === 'named' ? project : null,
    model: 'model-a', effort: 'medium', modelApprox: false, costUsd: null, costState: 'unpriced', running: false, share: 0,
    title, ...(title && { titleOrigin: 'named' }), sessionRef: id.padStart(16, '0'), source, subscriptionRef: ref, firstObservedAt: first, lastObservedAt: last,
    tokens: tokens(total) };
}

/** Where's data. `running` maps a session's index to its measured speed in tokens a second. */
export function whereData(make, { running = {}, usual = {}, unbound = false, waiting = [] } = {}) {
  const data = base();
  const [ref] = refs(data);
  const sessions = make(ref);
  const total = sessions.reduce((sum, item) => sum + item.tokens.total, 0);
  for (const item of sessions) {
    item.share = total ? item.tokens.total / total : 0;
    item.tokenShares = [{ base: 'all', ...(!item.subscriptionRef ? { state: 'account-unknown' } :
      item.share < .01 ? { state: 'under-one-percent' } : { state: 'known', percent: Math.round(item.share * 100) }) }];
  }
  const usage = { tokens: tokens(total), costUsd: null, costState: 'unpriced', projectCount: 0,
    sessionCount: sessions.length, projects: [], sessions, otherProjects: none, otherSessions: none,
    backgroundReview: null };
  if (unbound) usage.bindings = sessions.map(({ source, subscriptionRef, tokens: counted }) => ({ source, subscriptionRef,
    tokens: counted, sessions: 1, pricedTokens: 0, costUsd: null,
    ...(subscriptionRef ? { state: 'bound' } : { state: 'unbound', reason: 'signed_out_at_read' }) }));
  data.history = { ...emptyHistory(), usage: { measure: 'total-tokens', today: usage, recent7d: usage, recent30d: usage },
    providerHistory: waitingFor(waiting) };
  data.details.sessions = Object.entries(running).map(([index, rate]) => {
    const item = sessions[index], normal = usual[index];
    const short = { en: rate + ' t/s', zh: rate + ' t/s' };
    const text = normal ? { en: short.en + ' · usually ' + normal, zh: short.zh + ' · 平时 ' + normal } : short;
    const liveSpeed = { state: 'measured', tokensPerSecond: rate, usualTokensPerSecond: normal, short, text, spoken: text };
    return { subscriptionRef: item.subscriptionRef, sessionRef: item.sessionRef, source: item.source, model: item.model,
      effort: item.effort, rate, liveSpeed, state: 'running', projectLabel: null, lastObservedAt: item.lastObservedAt };
  });
  data.details.recentSessions = [];
  return data;
}

/* ---------- Usage ---------- */

/** Usage of the two subscriptions: one entry a model, dated `day`. A null price is a model without a published one. */
export function usageData(models, { day = TODAY, waiting = [] } = {}) {
  const data = base();
  const sums = { inputTokens: null, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null, eligibleRequests: 0,
    observedRequests: 0, generationTps: null, cacheHitRatio: null };
  const linked = ['codex', 'claude'].map((source, index) => ({ subscriptionRef: refs(data)[index],
    sources: [{ source, bindingBasis: 'source-wide-current-binding', recent7d: sums, recent30d: sums }] }));
  const entries = models.map(([model, total, usd]) => ({ model, source: 'codex', pricedTokens: usd === null ? 0 : total,
    unpricedTokens: usd === null ? total : 0, estimatedUsd: usd }));
  const buckets = when => models.map(([, total, usd]) => ({ at: when, source: 'codex', pricedTokens: usd === null ? 0 : total,
    unpricedTokens: usd === null ? total : 0, estimatedUsd: usd ?? 0 }));
  data.history = { ...emptyHistory(), dailyFrom: '2026-12-01', subscriptions: linked, providerHistory: waitingFor(waiting),
    cost: { basis: 'api-list-price', currency: 'USD', pricesAsOf: null,
      models: { today: day === TODAY ? entries : [], recent7d: entries, recent30d: entries },
      daily: buckets(day), hourly: day === TODAY ? buckets(`${TODAY}T10:00:00Z`) : [] } };
  return data;
}

/* ---------- Models ---------- */

/** Models with use of the first `count` published models: two make a pair, three or more the three answers. */
export function modelsData(count, { waiting = [] } = {}) {
  const data = base();
  const { publication } = data.details;
  publication.models.push({ id: 'model-c', name: 'Charlie', developerId: 'openai', recommended: 'high',
    efforts: [{ effort: 'high', label: 'High', star: true, ability: 45, cost: 1.5, time: null }] });
  publication.models.length = count;
  const [ref] = refs(data);
  data.details.recentSessions = publication.models.map((model, index) => ({ sessionRef: '00000000000000a' + index,
    subscriptionRef: ref, source: 'codex', model: model.id, effort: model.recommended, projectLabel: null,
    lastObservedAt: at(-30), totalTokens: 1000 - index }));
  if (waiting.length) data.history = { ...emptyHistory(), providerHistory: waitingFor(waiting) };
  else delete data.history;
  return withEffortComparisons(data);
}

/** P20 and P21 on each page, with P32 when a session's details are already open. */
export async function modelKeyComparison(d, page, expect, openDetails) {
  const data = modelsData(3);
  if (openDetails) data.history = whereData(ref => [session('a', 3_600_000, { ref })]).history;
  await openPage(d.page, { data, page }, d.locale, { expect });
  if (openDetails) await openDetails(d, '3.6');
  const pageKey = name => d.page.locator('[data-role=te-page-key]').nth(PAGES[name]);
  const key = d.page.locator('[data-act=model0]');
  const lower = d.page.locator('.te-lower');
  const comparison = lower.locator('.te-compare-head');
  const name = comparison.locator('.te-compare-name');
  const model = data.details.publication.models[0].name;
  for (const close of [() => key.click(), () => d.page.keyboard.press('Escape')]) {
    await key.click();
    await expect(pageKey(page)).toHaveAttribute('aria-pressed', 'true');
    await expect(comparison).toHaveCount(1, { timeout: 1000 });
    await expect(name).toContainText(model);
    await expect(lower).toContainText('›');
    await expect(lower.locator('.te-where-projects, .te-usage-chart, .te-quota-conclusion')).toHaveCount(0);
    await close();
    await expect(comparison).toHaveCount(0);
    await expect(pageKey(page)).toHaveAttribute('aria-pressed', 'true');
  }
  await key.click();
  await name.click();
  await expect(pageKey('models')).toHaveAttribute('aria-pressed', 'true');
  await expect(d.page.locator('[data-role=te-model-key][aria-pressed=true]')).toHaveAttribute('title', model);
}

/* ---------- the Deck ---------- */

/**
 * Opens the Deck on one page and delivers one scene.
 * scene: data; page (a key of PAGES); subscription (the number of its key, 1-4); appearance; range; detected; seen
 * (false: a client that sends no seen list).
 */
export async function openPage(page, { data, page: name, subscription, appearance: look, range = '7d', detected,
  seen = true }, locale, { expect }) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&form=deck&pageId=' + pageId);
  const send = commands();
  const receive = async (type, payload) => expect(await page.evaluate(raw => window.modelPlanCockpit.receive(raw)
    ? null : window.modelPlanCockpit.reject(), send(type, payload)), type + ' rejected').toBeNull();
  await receive('load', { appearance: { ...appearance, locale, theme: 'day', reduceMotion: true, ...look },
    shell: { ...shell, range }, redBelow: 15 });
  await receive('visibility', { visible: true, occluded: false, key: true });
  if (seen) await receive('seen', { ids: [] });
  if (detected) await receive('detected', { tools: detected });
  await receive('display', { data });
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  const pageKey = page.locator('[data-role=te-page-key]').nth(PAGES[name]);
  if (PAGES[name]) {
    await pageKey.press('Enter');
    await expect(pageKey).toHaveAttribute('aria-pressed', 'true');
  }
  if (subscription) await page.locator('[data-role=te-subscription]').nth(subscription - 1).press('Enter');
  return receive;
}
