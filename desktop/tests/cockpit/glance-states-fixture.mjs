// SPDX-License-Identifier: MIT
// #3020: synthetic readings for the Glance's table of states. A scene is what the host hands the Glance page: the
// display (with Go's quotaDisplay added by fixture.commands), the shell, and the `seen` list every native host sends.
import { sampleWithDetails } from './fixture.mjs';

/** Wednesday. The table's own examples (Thu 12:42, Fri 15:30, Fri 20:42, 09:20, 12/18) are times around it. */
export const NOW = '2026-12-23T10:40:00Z';
const HOUR = 3_600_000;
const time = value => new Date(value).toISOString();
export const after = hours => time(Date.parse(NOW) + hours * HOUR);
export const minutesAgo = minutes => after(-minutes / 60);
export const THU_1242 = '2026-12-24T12:42:00Z';
export const FRI_1530 = '2026-12-25T15:30:00Z';
export const FRI_2042 = '2026-12-25T20:42:00Z';
export const SEEN_0920 = '2026-12-23T09:20:00Z';
export const SEEN_1218 = '2026-12-18T09:20:00Z';

const kinds = {
  five: ['session', 18_000, 'main', '5 hours', '5 小时'],
  week: ['weekly', 604_800, 'main', 'Weekly', '每周'],
  month: ['monthly', 2_592_000, 'main', 'Monthly', '每月'],
  mcp: ['monthly', 2_592_000, 'mcp', 'MCP', 'MCP'],
};

/** One window. `runOut` is the engine's forecast; without it the engine judges the window on track. */
export const win = (kind, { left = 75, reset = after(3), runOut = null, judged = true, full = false, observed = null,
  expired = false } = {}) => ({ kind, left, reset, runOut, judged, full, observed, expired });

/** A subscription with the plan's 5 hours and week, on track. */
export const plan = (name, options = {}) => sub(name, {
  windows: [win('five', { left: 62, reset: after(3) }), win('week', { left: 71, reset: after(99) })], ...options });

export function sub(name, { tool = 'codex', label = 'Pro', windows = [], observed = minutesAgo(1), failure = null,
  value = 'current', state, consent = 'allowed', api = false, balance = null, currency = 'CNY', cards = null,
  running = false, name: renamed } = {}) {
  return { name: renamed ?? name, tool, label, windows, observed, failure, value, state, consent, api, balance, currency, cards, running };
}

/** A tool found on this Mac that the user has not allowed: a row without accounts. */
export const unallowed = (name, tool) => sub(name, { tool, consent: 'unset' });

const ref = index => (index + 1).toString(16).padStart(16, '0');
export const memberRef = ref;

export function scene(subs, { peaks = [], events = [], hidden = [], seen, unread = [], busy = false, readersOff = null,
  summary = null, history = null } = {}) {
  const data = sampleWithDetails();
  const seedRow = data.projection.rows[0], seedAccount = seedRow.accounts[0], seedWindow = seedAccount.windows[0];
  data.calculatedOn = NOW.slice(0, 10);
  data.details.forecasts = [];
  data.details.resetEvents = events;
  data.details.peaks = peaks;
  data.details.recentSessions = [];
  data.details.subscriptions = [];
  data.details.alerts = [];
  data.projection.rows = [];
  data.projection.unread = { records: unread };
  data.subscriptions = [];
  if (history) data.history = history;
  subs.forEach((member, index) => {
    const subscriptionRef = ref(index);
    let row = data.projection.rows.find(entry => entry.id === member.tool);
    if (!row) {
      row = { ...structuredClone(seedRow), id: member.tool, vendorKey: member.tool, order: data.projection.rows.length,
        name: { en: member.name, zh: member.name }, consent: member.consent, accounts: [], expiresAt: null,
        state: member.state ?? (member.consent === 'allowed' ? 'fresh' : 'needs_consent') };
      data.projection.rows.push(row);
    }
    if (member.consent !== 'allowed') return;
    const current = member.value === 'current';
    const windows = member.windows.map(window => {
      const [role, durationSeconds, limitKey, en, zh] = kinds[window.kind];
      return { ...structuredClone(seedWindow), id: window.kind, role, durationSeconds, limitKey, poolKey: 'main',
        label: { en, zh }, remainingPercent: window.left, full: window.full, resetsAt: window.reset,
        current, validUntil: after(1), observedAt: window.observed, ...(window.expired ? { displayUntil: minutesAgo(1) } : {}) };
    });
    const { today, resetCards, activity, sourceDetail, refreshNotBefore, nextChangeAt, ...bare } = structuredClone(seedAccount);
    const account = { ...bare, subscriptionRef, accountLocator: null,
      plan: { id: member.label.toLowerCase(), name: { en: member.label, zh: member.label } },
      observedAt: member.observed, valueState: member.value, windows,
      freshUntil: current && Date.parse(member.observed) + 10 * 60_000 > Date.parse(NOW) ? after(1) : minutesAgo(1),
      lastFailure: member.failure ? { code: member.failure, at: minutesAgo(1) } : null,
      kind: member.api ? 'api' : 'subscription',
      credits: member.balance === null ? null : { unit: 'money', currency: member.currency, balance: member.balance },
      ...(member.running ? { activity: [{ sessionRef: ref(index), subscriptionRef, bindingVerified: true, phase: 'model',
        recordAt: minutesAgo(2), expiresAt: after(1) }] } : {}) };
    row.accounts.push(account);
    data.subscriptions.push({ subscriptionRef, accounts: [{ tool: member.tool, account }] });
    member.windows.forEach(window => {
      if (!current || !(window.runOut || window.judged)) return;
      data.details.forecasts.push({ source: member.tool, subscriptionRef, windowId: window.kind, observedAt: member.observed,
        ...(window.runOut ? { runsOutAt: window.runOut, pace: 'tight', basis: 'recent-rate' } :
          { runsOutAt: null, pace: window.left === 0 ? 'exhausted' : 'on_track', basis: 'cycle-average' }) });
    });
    if (member.cards) data.details.subscriptions.push({ subscriptionRef, resetCounts: [], credits: null, today: [], resetCards: {
      count: member.cards.length, items: member.cards.map((expiresAt, card) => ({ id: String(card + 1).repeat(64), expiresAt })),
      state: 'complete', truncated: false, sources: [{ source: 'codex-account', observedAt: member.observed }] } });
  });
  return {
    data, hidden: hidden.map(ref), busy, readersOff,
    // Every member with a reading has been seen on this Mac; a host that knows better passes its own list.
    seen: seen ?? subs.flatMap((member, index) => member.consent === 'allowed' && member.value !== 'none' ? [ref(index)] : []),
    summary,
  };
}

export const resetEvent = (rowId, status, at) => ({ version: 1, id: `${rowId}-${status}`, provider: rowId, rowId, status,
  publishedAt: minutesAgo(60), expiresAt: after(24 * 6), schedule: { from: at, through: at, precision: 'deadline' },
  source: { kind: 'publication', publicationId: '0123456789abcdef01234567' },
  ...(status === 'confirmed' ? { confirmedAt: minutesAgo(30), confirmedAtBasis: 'published' } : {}) });

export const weekdayPeaks = (rowId, status = 'confirmed') => [23, 24, 28, 29].map(day => ({
  rowId, startsAt: `2026-12-${day}T10:00:00Z`, endsAt: `2026-12-${day}T18:00:00Z`, status }));
