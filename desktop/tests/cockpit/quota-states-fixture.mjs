// SPDX-License-Identifier: MIT
// Test only (#3016). Synthetic subscriptions on a fixed clock, delivered to the Quota page the way the app delivers them:
// load, visibility, the seen list, the detected tools, then the display. The words the page is checked for live in
// tests/shared/states/quota.json, never here.
import { acceptanceFixture } from './acceptance-fixture.mjs';
import { causeWords, withQuotaDisplay } from './quota-display-fixture.mjs';
import { appearance, commands, pageId, rawCommands, sampleWithDetails, shell } from './fixture.mjs';

/** A Wednesday, so that "Thu 12:42" and "Fri 15:30" are days ahead. The specs run the page in UTC. */
export const NOW = '2026-12-23T10:40:00Z';
export const TODAY = '2026-12-23';
const MINUTE = 60_000;
export const after = (minutes, from = NOW) => new Date(Date.parse(from) + minutes * MINUTE).toISOString();

export const HOURS_2 = after(120);
export const THU_1242 = '2026-12-24T12:42:00Z';
export const FRI_1530 = '2026-12-25T15:30:00Z';
export const FRI_2042 = '2026-12-25T20:42:00Z';
export const SEEN_0920 = '2026-12-23T09:20:00Z';
export const SEEN_1218 = '2026-12-18T09:20:00Z';
export const IN_12_DAYS = after(12 * 1440);

/** The references of the shared acceptance seed, so that its synthetic local history belongs to these subscriptions. */
const REF = { codex: '0000000000000030', claude: '0000000000000031', cursor: '0000000000000032', gemini: '0000000000000033',
  kimi: '0000000000000034', antigravity: '0000000000000035' };
const NAMES = { codex: 'Codex', claude: 'Claude Code', cursor: 'Cursor', gemini: 'Gemini CLI', kimi: 'Synthetic Five',
  antigravity: 'Synthetic Six', zai: 'ZCode' };

// The recovery actions for the quota cases (cli/internal/rows/mapping.go).
const RECOVERY = {
  login_expired: 'open_tool', http_401: 'open_settings_consent', network: 'refresh',
  file_unreadable: 'refresh', keychain_denied: 'open_settings_keychain',
};

const KINDS = {
  five: { role: 'session', seconds: 18_000, label: { en: '5 hours', zh: '5 小时' }, reset: after(120) },
  week: { role: 'weekly', seconds: 604_800, label: { en: 'Week', zh: '周' }, reset: after(4 * 1440) },
  month: { role: 'monthly', seconds: 2_592_000, label: { en: 'Month', zh: '月' }, reset: IN_12_DAYS },
};

/** One window. `left` is the remaining percent; `reset: null` is an unknown reset; `model` scopes it to one model. */
export const win = (kind, { left = 75, reset = KINDS[kind].reset, full, model } = {}) => ({ kind, left, reset, full, model });
const usualWindows = () => [win('five'), win('week')];

/**
 * One subscription. `failure` is the engine's last failure code; `observed` the last good read. `expired` puts every window
 * past its display deadline. `never` is a subscription that was never read, `placeholder` the engine's place for one that
 * was read before and has nothing now.
 */
export function sub(id, { name = NAMES[id], ref = REF[id], windows = usualWindows(), observed = after(-1), failure, state,
  reason, expired = false, never = false, placeholder = false, consent, api, credits, plan, freshUntil, working } = {}) {
  return { id, name, ref: placeholder || never ? null : ref, windows: never || placeholder ? [] : windows, failure, expired,
    freshUntil, working, never, placeholder, consent, api, credits, plan, reason,
    observed: never || placeholder ? null : observed,
    state: state ?? (consent ? 'needs_consent' : never ? 'pending' : failure ?
      (failure.startsWith('keychain_') ? 'needs_keychain' : 'failed') : 'fresh') };
}

/**
 * @param subs the subscriptions the engine sends
 * @param options hidden: ids of the hidden ones; seen: ids in the host's seen list (default: every one with a reference);
 *  detected: detected tool ids; scope: the selected id; busy; readersOff; forecasts: {id: {window: runsOutAt}}, where
 *  null is a window that lasts to its reset;
 *  resetEvents; peaks; history: whether the shared synthetic local history rides along; resetCards: {id: count};
 *  showUsed: the host's "show used" preference.
 */
export function scene(subs, { hidden = [], seen, detected, scope, busy, readersOff, forecasts = {}, resetEvents = [],
  peaks = [], history = false, resetCards, showUsed, now = NOW, range = '7d' } = {}) {
  const data = sampleWithDetails();
  const template = data.projection.rows[0], templateAccount = template.accounts[0];
  data.calculatedOn = TODAY;
  data.projection.rows = subs.map((s, index) => {
    const freshUntil = s.freshUntil ?? after(60, now);
    const windows = s.windows.map(w => ({
      source: templateAccount.windows[0].source, id: w.kind, role: KINDS[w.kind].role, label: KINDS[w.kind].label,
      durationSeconds: KINDS[w.kind].seconds, limitKey: 'main', poolKey: 'main', resetMode: 'fixed',
      remainingPercent: w.left, resetsAt: w.reset, observedAt: s.observed, current: !s.failure,
      validUntil: freshUntil, displayUntil: s.expired ? after(-1, now) : w.reset ?? after(1440, now),
      ...(w.full === undefined ? {} : { full: w.full }),
      ...(w.model ? { id: w.kind + ':' + w.model, limitKey: w.model, poolKey: w.model, modelScope: { models: [w.model] },
        label: { en: 'Opus', zh: 'Opus' } } : {}),
    }));
    const account = s.consent ? null : {
      kind: s.api ? 'api' : 'subscription', subscriptionRef: s.ref, accountLocator: null,
      route: s.placeholder ? 'unknown' : templateAccount.route, sourceDetail: templateAccount.sourceDetail, beta: false,
      credits: s.credits ? { unit: 'money', ...s.credits, observedAt: s.observed, displayUntil: after(1440) } : null,
      plan: { id: s.plan ?? s.id, name: { en: 'Synthetic plan', zh: '模拟方案' } },
      valueState: s.never || s.placeholder ? 'none' : s.failure ? 'retained' : 'current',
      observedAt: s.observed, freshUntil: s.never || s.placeholder ? null : freshUntil, windows,
      lastFailure: s.failure ? { code: s.failure, at: after(-2, now) } : null,
      // A tool turn under way, which lights the running lamp on the subscription key.
      activity: s.working ? [{ sessionRef: 'synthetic-session', subscriptionRef: s.ref, bindingVerified: true,
        recordAt: after(-0.1, now), expiresAt: after(5, now), phase: 'model' }] : [],
    };
    const code = s.reason ?? s.failure ?? (s.never ? 'not_read_yet' : 'ok');
    const cause = causeWords(s.id, code);
    const action = RECOVERY[code];
    return { ...template, id: s.id, vendorKey: s.id, name: { en: s.name, zh: s.name }, order: index + 1, expiresAt: null,
      refreshNotBefore: undefined, state: s.state, consent: s.consent ? 'unset' : 'allowed',
      // The row says its cause in the engine's words, like its account's failure.
      reason: { code, text: cause.text ?? { en: 'Synthetic reason', zh: '模拟原因' } },
      nextStep: action ? { action, text: cause.nextStep } : null,
      // The engine (cli/internal/rows/build.go) keeps a tool with no reading off the Dock surface, which this page lists.
      surfaces: s.never || s.consent ? ['menu', 'settings'] : ['dock', 'menu', 'settings'],
      accounts: account ? [account] : [] };
  });
  data.subscriptions = data.projection.rows.flatMap(row => row.accounts.filter(account => account.subscriptionRef)
    .map(account => ({ subscriptionRef: account.subscriptionRef, accounts: [{ tool: row.id, account }] })));
  if (history) data.history = acceptanceFixture('normal').data.history;
  else delete data.history;
  const refOf = id => subs.find(s => s.id === id)?.ref;
  data.details.forecasts = Object.entries(forecasts).flatMap(([id, windows]) => Object.entries(windows)
.map(([windowId, runsOutAt]) => ({ source: id, subscriptionRef: refOf(id), windowId, runsOutAt,
      pace: runsOutAt ? 'tight' : 'on_track', basis: runsOutAt ? 'recent-rate' : 'none',
      observedAt: subs.find(s => s.id === id).observed })));
  data.details.resetEvents = resetEvents;
  data.details.peaks = peaks;
  if (resetCards) data.details.subscriptions = Object.entries(resetCards).map(([id, count]) => {
    const expiresAt = after(1440, now);
    return { subscriptionRef: refOf(id), credits: null, today: [], resetCounts: [], resetCards: { state: 'complete', count, earliestExpiresAt: expiresAt, truncated: false,
      sources: [{ source: 'codex-account', observedAt: after(-1, now) }],
      items: Array.from({ length: count }, (_, i) => ({ id: (i + 1).toString(16).padStart(64, '0'), expiresAt })) } };
  });
  if (readersOff) {
    const text = { en: 'Readers are off', zh: '读取已关闭' };
    data.projection.rowsSummary = { state: 'readers_off', text, reason: { code: 'readers_off', text }, nextStep: null };
  }
  const keyOf = id => refOf(id) ?? id + '#' + templateAccount.route;
  const memberKey = s => s.ref ?? s.id + '#' + (s.placeholder ? 'unknown' : templateAccount.route);
  return {
    data, now, range, busy, showUsed,
    hiddenMembers: hidden.map(id => memberKey(subs.find(s => s.id === id))),
    seen: seen === null ? null : (seen ? seen.map(keyOf) : subs.filter(s => s.ref).map(s => s.ref)),
    detected: detected?.map(id => ({ id, name: NAMES[id], detected: true, quotaSources: ['runtime'], quotaLocations: ['saved-login'] })),
    scope: scope ? refOf(scope) ?? scope : 'all', keys: Object.fromEntries(subs.map(s => [s.id, memberKey(s)])),
  };
}

export const resetEvent = (status, at, { rowId = 'codex' } = {}) => ({ version: 1, id: 'synthetic-' + status, rowId,
  provider: 'openai', status, kind: 'direct_reset', publishedAt: after(-10), expiresAt: after(7 * 1440),
  schedule: { from: at, through: at, precision: 'deadline' },
  source: { kind: 'publication', publicationId: '0123456789abcdef01234567' },
  ...(status === 'confirmed' ? { confirmedAt: after(-5), confirmedAtBasis: 'published' } : {}) });

/** Peak hours 10–18 on the working days that the seven days from NOW touch. */
export const weekdayPeaks = (rowId, status = 'published') => ['23', '24', '25', '28', '29', '30'].map(day =>
  ({ rowId, status, startsAt: `2026-12-${day}T10:00:00Z`, endsAt: `2026-12-${day}T18:00:00Z` }));

/** Attach the engine's statements to a single subscription at the scene's live clock. */
export function withVerdict(what, conclusion, windows = {}, preview) {
  const data = withQuotaDisplay(what.data);
  const account = data.projection.rows[0].accounts[0];
  const display = account.quotaDisplay.findLast(entry => !entry.from || entry.from <= what.now);
  display.conclusion = conclusion;
  for (const window of display.windows) {
    const statement = windows[window.id] ?? (window.id === conclusion.windowId ? conclusion : undefined);
    if (statement) window.conclusion = statement;
  }
  if (preview) account.quotaConclusionPreview = preview;
  return { ...what, data };
}

/** Opens the Deck's Quota page and delivers one scene. `receive` sends further messages. `query` adds to the page's address. */
export async function openDeck(page, what, locale, { expect, query = '' }) {
  await page.clock.setFixedTime(new Date(what.now));
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&form=deck&pageId=' + pageId + query);
  const send = what.data.projection.rows[0]?.accounts[0]?.quotaDisplay ? rawCommands() : commands();
  const receive = async (type, payload) => expect(await page.evaluate(raw => window.modelPlanCockpit.receive(raw)
    ? null : window.modelPlanCockpit.reject(), send(type, payload)), type + ' rejected').toBeNull();
  const settings = { ...appearance, theme: what.theme ?? 'day', locale, reduceMotion: true };
  const shellState = { ...shell, range: what.range, scope: what.scope, ...(what.busy ? { busy: true } : {}) };
  await receive('load', { appearance: settings, shell: shellState,
    ...(what.showUsed ? { showUsedPercent: true } : {}),
    ...(what.hiddenMembers.length ? { hiddenMembers: what.hiddenMembers } : {}) });
  await receive('visibility', { visible: true, occluded: false, key: true });
  if (what.seen) await receive('seen', { ids: what.seen });
  if (what.detected) await receive('detected', { tools: what.detected });
  await receive('display', { data: what.data });
  return { receive, settings, shell: shellState };
}

/** Everything the Quota page's glass says: title, rows, the line under them and the time strip. */
export async function screenText(page) {
  return (await page.locator('[data-role=te-screen]').evaluate(screen => {
    const walk = node => node.nodeType === 3 ? node.textContent :
      node.nodeType !== 1 || node.hidden || getComputedStyle(node).display === 'none' ||
        getComputedStyle(node).visibility === 'hidden' ? '' :
        // A <small> is set apart on the glass even when it is inline, so it is never glued to the word before it.
        (node.tagName === 'SMALL' ? ' ' : '') + [...node.childNodes].map(walk).join('') +
          (getComputedStyle(node).display === 'inline' ? '' : '\n');
    return walk(screen);
  })).replace(/[ \t ]+/g, ' ').replace(/ ?\n[ \n]*/g, '\n').trim();
}

/** The engine's daily readings and verdict for the selected subscription, independently of its token history. */
export function quotaHistoryScene({ id = 'codex', kind = 'week', today = { state: 'complete', usedPercent: 12 },
  first = false, incomplete = false, weeks, resetCards, showUsed = false, now = '2026-12-29T10:40:00Z' } = {}) {
  const reset = after((first ? 7 : kind === 'month' ? 27 : 4) * 1440 - 60, now);
  const subscription = sub(id, { observed: after(-1, now), windows: [win('five', { reset: after(120, now) }),
    ...(kind ? [win(kind, { left: 52, reset })] : [])] });
  const what = scene([subscription], { scope: id, history: true, now, resetCards, showUsed });
  const { data } = what;
  data.calculatedOn = now.slice(0, 10);
  if (kind) {
    const days = first || id === 'cursor' ? [] : [
      { day: after(-3 * 1440, now).slice(0, 10), state: 'complete', usedPercent: 6 },
      { day: after(-2 * 1440, now).slice(0, 10), state: 'complete', usedPercent: 21 },
      { day: after(-1440, now).slice(0, 10), ...(incomplete ? { state: 'not_enough_readings' } : { state: 'complete', usedPercent: 9 }) },
    ];
    if (id !== 'cursor') days.push({ day: data.calculatedOn, today: true, ...today });
    data.history.quotaDays = [{ subscriptionRef: subscription.ref, windowId: kind, kind: KINDS[kind].role,
      usedPercent: 48, days }];
  }
  if (weeks) {
    data.history.cycles = [{ subscriptionRef: subscription.ref, kind: 'weekly', attribution: 'unattributed',
      cycles: [], pastQuotaWeeks: weeks }];
  }
  return what;
}
