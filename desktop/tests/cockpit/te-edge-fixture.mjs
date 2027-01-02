// SPDX-License-Identifier: MIT
// Shared synthetic design evidence for issue #2487. Keep the base rich scene intact.
import { loadScenes } from "../../../scripts/surfaces/load.mjs";
import { pathToFileURL } from 'node:url';
import { scenes, mutators } from '../../cockpit/tools/te-proto-diff-scenes.mjs';
import { fallbackLadder, withEffortComparisons, withoutCurrentEfforts } from './te-comparison-fixture.mjs';
import { failed, withQuotaDisplay } from './quota-display-fixture.mjs';
import { resetEvent, scene, sub, win } from './quota-states-fixture.mjs';
import { quotaCapture, quotaPicture, quotaPictureLabels } from './te-quota-capture-fixture.mjs';

export const edgeClock = '2026-11-04T12:00:00Z';
export const unpublishedNames = ['Nova', 'Aurora Frontier Research Preview Extended 2026'];
// What the native capture needs beside the display data. Its Swift file names no provider itself.
export const deckTools = { second: 'Claude Code',
  waiting: [{ id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'] }],
  // #4042: a tool that is read with its saved sign-in, as the host reports it before reading is allowed.
  signIn: { id: 'cursor', name: 'Cursor', detected: true, quotaSources: [], quotaLocations: ['saved-login'] },
  signInFile: '~/Library/Application Support/Cursor/User/globalStorage/state.vscdb' };
// CR-4503a (#4486): a tool that waits for consent with no reading place, one that was only detected, and one whose saved
// sign-in is known. The detected-only tool has no engine row.
export const consentTools = [{ id: 'zai', name: 'ZCode', detected: true }, { id: 'gemini', name: 'Gemini CLI', detected: true },
  { id: 'codex', name: 'Codex', detected: true, quotaLocations: ['saved-login'] }];
// Count-only readers: daily token counts per model, but no session, price or speed (#2400). In the order of the Deck's keys.
const countOnlyTools = [
  { id: 'kimi', name: 'Kimi Code', measure: 'input-output', availability: 'ok', models: [['kimi-k2.6', 412_600]] },
  { id: 'cursor', name: 'Cursor', measure: 'reader-total', availability: 'ok', models: [['model-a', 1_240_000], ['model-b', 86_000]] },
  { id: 'gemini', name: 'Gemini CLI', measure: 'reader-total', availability: 'partial', models: [['model-b', 96_400]] },
  { id: 'grok', name: 'Grok', measure: 'input-output', availability: 'ok', models: [['model-a', 9_300]] },
];
// The names the native capture waits for. `noticed` is the third key's tool, whose local history is incomplete.
export const countTools = { first: countOnlyTools[0].name, noticed: countOnlyTools[2].name, model: 'Qwen 3.6 Plus' };
const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });

// #3293: records that match no account. Each state names the keys the native capture presses and what the page must then
// show. The browser test runs the same words without a Mac.
const all = selector => `document.querySelectorAll('${selector}').length`;
const shownColumns = (unconfirmed, own) => `${all('[data-role=te-usage-unconfirmed]')} === ${unconfirmed} && ` +
  `${all('[data-role=te-usage-bar]')} === ${own} && ${all('[data-role=te-usage-key]')} === 1`;
// The rows grow to fit their contents. The upper glass scrolls, and a redraw can reset its offset.
// Resolve the live elements on every poll and check the result on the next pass after scrolling.
const usageNoticeReady = `(() => {
  const list = document.querySelector('[data-role=te-usage-rows]');
  const glass = list?.closest('.te-top');
  const notice = list?.lastElementChild;
  if (!glass?.clientHeight || !notice?.matches('[data-role=te-usage-unbound]') ||
      !notice.querySelector('b')?.textContent.trim() || !notice.querySelector('br')?.nextSibling?.textContent.trim()) return false;
  const end = glass.scrollHeight - glass.clientHeight;
  if (end > 0 && (glass.scrollTop <= 0 || Math.abs(end - glass.scrollTop) >= 2)) {
    glass.scrollTop = glass.scrollHeight;
    return false;
  }
  const box = notice.getBoundingClientRect();
  const clip = glass.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && getComputedStyle(notice).visibility === 'visible' &&
    box.top >= clip.top && box.bottom <= clip.bottom && box.left >= clip.left && box.right <= clip.right &&
    notice.scrollWidth <= notice.clientWidth && notice.scrollHeight <= notice.clientHeight;
})()`;
// All sets the notice above the unassigned rows, as one plain line: scroll to the end and read both whole.
const usageAllReady = `(() => {
  const list = document.querySelector('[data-role=te-usage-rows]');
  const glass = list?.closest('.te-top');
  const notice = list?.querySelector('[data-role=te-usage-unbound]');
  if (!glass?.clientHeight || !notice?.textContent.trim()) return false;
  const end = glass.scrollHeight - glass.clientHeight;
  if (end > 0 && (glass.scrollTop <= 0 || Math.abs(end - glass.scrollTop) >= 2)) {
    glass.scrollTop = glass.scrollHeight;
    return false;
  }
  const box = notice.getBoundingClientRect();
  const clip = glass.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && box.top >= clip.top && box.bottom <= clip.bottom &&
    notice.scrollWidth <= notice.clientWidth && notice.scrollHeight <= notice.clientHeight;
})()`;
const shownRows = (unconfirmed, own) => `${all('[data-reading-owner=unbound]')} === ${unconfirmed} && ` +
  `${all('[data-reading-owner]:not([data-reading-owner=unbound])')} === ${own} && ${all('.te-where-unconfirmed')} === 1`;
// #4574: the sentence for records made while the app wasn't running, alone and before the count of another reason.
const absentLine = /Recorded while the app wasn't running, so not counted to an account\.|App 没运行时的记录，没算进账号。/;
const othersLine = /1 more session for another reason\.|另有 1 个会话属于其他原因。/;
const reads = (selector, ...lines) => lines.map(line => `${line}.test(document.querySelector('${selector}')?.textContent)`).join(' && ');
// #4682: Where says how many sessions have an unknown account; why stands in the hover only.
const hovers = (selector, ...lines) => lines.map(line => `${line}.test(document.querySelector('${selector}')?.title)`).join(' && ');
const countLine = count => new RegExp(`^(${count} more with an unknown account|另有 ${count} 个会话账号不明)$`);
// Under All the unknown sessions are among the listed ones, so the words do not say "more".
const amongLine = count => new RegExp(`^(${count} with an unknown account|其中 ${count} 个会话账号不明)$`);
// All has no heading above the unconfirmed sessions: the note stands at the right of the headline.
const allRows = (unconfirmed, own) => `${all('[data-reading-owner=unbound]')} === ${unconfirmed} && ` +
  `${all('[data-reading-owner]:not([data-reading-owner=unbound])')} === ${own} && ${all('.te-where-unconfirmed')} === 0`;
const headlineNote = '[data-role=te-where-projects] h2 [data-role=te-where-account]';
const footNote = '[data-role=te-where-projects] .te-where-notes [data-role=te-where-account]';
const recordsLine = /^(More records with an unknown account|另有记录账号不明)$/;
export const unconfirmedScenes = {
  'usage-unconfirmed-zcode-key': { keys: ['key-sub-1', 'key-page-usage'], shown: shownColumns(6, 0) +
    " && document.querySelector('.te-screen-title')?.textContent.includes('ZCode')" +
    " && /1 ZCode session\\.|1 个 ZCode 会话。/.test(document.querySelector('[data-role=te-usage-unbound]')?.textContent)" },
  'usage-unconfirmed-mixed': { keys: ['key-sub-1', 'key-page-usage'], shown: shownColumns(6, 6), ready: usageNoticeReady },
  'usage-unconfirmed-only': { keys: ['key-sub-1', 'key-page-usage'], shown: shownColumns(6, 0), ready: usageNoticeReady },
  'usage-unconfirmed-app-not-running': { keys: ['key-sub-1', 'key-page-usage'],
    shown: `${shownColumns(6, 6)} && ${reads('[data-role=te-usage-unbound]', absentLine)}`, ready: usageNoticeReady },
  'usage-unconfirmed-two-reasons': { keys: ['key-sub-1', 'key-page-usage'],
    shown: `${shownColumns(6, 6)} && ${reads('[data-role=te-usage-unbound]', absentLine, othersLine)}`, ready: usageNoticeReady },
  'usage-unconfirmed-all': { keys: ['key-page-usage'],
    shown: `${all('[data-reading^="usage:7d:unbound:"]')} === 2 && ${all('.te-usage-bars')} === 1` },
  'usage-unconfirmed-all-app-not-running': { keys: ['key-page-usage'],
    shown: `${all('[data-reading^="usage:7d:unbound:"]')} === 1 && ${reads('[data-role=te-usage-unbound]', absentLine)}`,
    ready: usageAllReady },
  'where-unconfirmed-only': { keys: ['key-sub-1', 'key-page-where'], shown: shownRows(3, 0) },
  'where-unconfirmed-mixed': { keys: ['key-sub-1', 'key-page-where'],
    shown: `${shownRows(2, 2)} && document.querySelector('[data-role=te-where-position]')?.textContent === '1–3 / 4'` },
  'where-unconfirmed-full-sessions': { keys: ['key-sub-1', 'key-page-where'],
    shown: `${shownRows(2, 4)} && ${all('[data-role=te-where-account]')} === 1` },
  'where-unconfirmed-app-not-running': { keys: ['key-sub-1', 'key-page-where'],
    shown: `${shownRows(2, 2)} && ${reads('.te-where-unconfirmed', countLine(2))} && ${hovers('.te-where-unconfirmed', absentLine)}` },
  'where-unconfirmed-one-session': { keys: ['key-page-where'],
    shown: `${allRows(1, 2)} && ${reads(headlineNote, amongLine(1))} && ${hovers(headlineNote, absentLine)}` },
  'where-unconfirmed-two-reasons': { keys: ['key-page-where'],
    shown: `${allRows(3, 2)} && ${reads(headlineNote, amongLine(3))} && ${hovers(headlineNote, absentLine, othersLine)}` },
  'where-unconfirmed-full-records': { keys: ['key-sub-1', 'key-page-where'],
    shown: `${shownRows(0, 4)} && ${all('[data-role=te-where-account]')} === 1` },
  // A headline with the day of its records has no room: the note stands at the foot, under the projects.
  'where-unconfirmed-foot-note': { keys: ['key-page-where'], shown: `${allRows(3, 2)} && ` +
    `${all('[data-role=te-where-retained]')} === 1 && ${reads(footNote, amongLine(3))} && ${hovers(footNote, absentLine, othersLine)}` },
  // Older ZCode history names no session: the note stands where the sessions would.
  'where-unconfirmed-older-history': { keys: ['key-sub-1', 'key-page-where'], shown: `${all('.te-where-session')} === 0 && ` +
    `${all('.te-where-unconfirmed')} === 1 && ${reads('.te-where-unconfirmed', recordsLine)}` },
};

/** A ZCode plan whose history an older engine counted without naming accounts or sessions. */
function olderHistoryRecords(data, at) {
  const ref = '0000000000000036';
  const quota = scene([sub('zai', { ref, observed: at(-2), windows: [win('week', { reset: at(120) })] })], { now: at(0) }).data;
  data.projection.rows = quota.projection.rows;
  data.subscriptions = quota.subscriptions;
  data.details.forecasts = [];
  data.details.subscriptions = [];
  const window = { ...data.history.usage.today, sessions: [], sessionCount: 0, projects: [], projectCount: 0,
    subscriptionProjects: [] };
  delete window.bindings;
  data.history.usage.today = data.history.usage.recent7d = data.history.usage.recent30d = window;
  const models = [{ model: 'model-a', source: 'zcode', pricedTokens: 0, unpricedTokens: 900_000, estimatedUsd: null }];
  data.history.cost.models = { today: models, recent7d: models, recent30d: models };
  data.history.cost.daily = data.history.cost.hourly = [];
  const sums = { inputTokens: null, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null, eligibleRequests: 0,
    observedRequests: 0, generationTps: null, cacheHitRatio: null };
  data.history.sources = ['zcode'];
  data.history.subscriptions = [{ subscriptionRef: ref,
    sources: [{ source: 'zcode', bindingBasis: 'source-wide-current-binding', recent7d: sums, recent30d: sums }] }];
}

/** Codex and Claude Code over the seven days the Deck opens on. A record's `days` are thousands of tokens, today last. */
function unconfirmedRecords(data, scenario, at, seed) {
  const key = scenario === 'usage-unconfirmed-zcode-key';
  if (key) {
    const plan = sub('zai', { ref: '0000000000000036', observed: at(-2), windows: [win('week', { reset: at(120) })] });
    const quota = scene([plan], { now: at(0) }).data;
    const row = quota.projection.rows[0];
    row.vendorKey = 'glm';
    row.accounts[0].route = 'api_key_api';
    data.projection.rows = quota.projection.rows;
    data.subscriptions = quota.subscriptions;
    data.details.forecasts = [];
    data.details.subscriptions = [];
  } else {
    data.projection.rows = data.projection.rows.slice(0, 2);
    data.subscriptions = data.subscriptions.slice(0, 2);
  }
  const tools = data.projection.rows.map((row, index) => ({ source: key ? 'zcode' : row.id, ref: data.subscriptions[index].subscriptionRef }));
  const [codex, claude] = tools;
  const onToday = thousands => [0, 0, 0, 0, 0, 0, thousands];
  const bound = (tool, sessions, days) => ({ ...tool, state: 'bound', sessions, days });
  const unbound = ({ source }, sessions, days, reason) => ({ source, ref: null, state: 'unbound', sessions, days, ...reason && { reason } });
  const own = [500, 500, 5000, 0, 3300, 1200, 800];
  const records = key ? [unbound(tools[0], 1, [300, 2000, 1000, 3000, 3000, 0, 400], 'before_cutoff')] : {
    'usage-unbound-name': [bound(codex, 0, own), unbound(codex, 0, onToday(400), 'imported_without_session')],
    'usage-unconfirmed-mixed': [bound(codex, 2, own), unbound(codex, 2, [3000, 2000, 1000, 3000, 300, 0, 400], 'signed_out_at_read')],
    'usage-unconfirmed-only': [unbound(codex, 2, [300, 2000, 1000, 3000, 3000, 0, 400], 'signed_out_at_read')],
    // Background review runs and imports belong to no listed session.
    'usage-unconfirmed-all': [bound(codex, 2, own), bound(claude, 1, [1000, 0, 2000, 1500, 0, 2500, 600]),
      unbound(codex, 0, [400, 0, 300, 0, 500, 0, 200]), unbound(claude, 0, [2000, 1500, 0, 0, 1000, 0, 0], 'imported_without_session')],
    'usage-unconfirmed-app-not-running': [bound(codex, 2, own), unbound(codex, 2, [3000, 2000, 1000, 3000, 300, 0, 400], 'app_not_running')],
    'usage-unconfirmed-two-reasons': [bound(codex, 2, own), unbound(codex, 2, [3000, 2000, 1000, 0, 0, 0, 0], 'app_not_running'),
      unbound(codex, 1, [0, 0, 0, 3000, 300, 0, 400], 'signed_out_at_read')],
    'usage-unconfirmed-all-app-not-running': [bound(codex, 2, own), bound(claude, 1, [1000, 0, 2000, 1500, 0, 2500, 600]),
      unbound(codex, 2, [3000, 2000, 1000, 3000, 300, 0, 400], 'app_not_running')],
    'where-unconfirmed-app-not-running': [bound(codex, 2, onToday(700)), unbound(codex, 2, onToday(500), 'app_not_running')],
    'where-unconfirmed-one-session': [bound(codex, 2, onToday(700)), unbound(codex, 1, onToday(350), 'app_not_running')],
    'where-unconfirmed-two-reasons': [bound(codex, 2, onToday(700)), unbound(codex, 2, onToday(500), 'app_not_running'),
      unbound(codex, 1, onToday(100), 'signed_out_at_read')],
    'where-unconfirmed-only': [unbound(codex, 3, onToday(900), 'signed_out_at_read')],
    'where-unconfirmed-mixed': [bound(codex, 2, onToday(700)), unbound(codex, 2, onToday(500), 'signed_out_at_read')],
    'where-unconfirmed-full-sessions': [bound(codex, 4, onToday(1000)), unbound(codex, 2, onToday(500), 'signed_out_at_read')],
    'where-unconfirmed-full-records': [bound(codex, 4, onToday(1000)), unbound(codex, 0, onToday(500), 'imported_without_session')],
    'where-unconfirmed-foot-note': [bound(codex, 2, onToday(700)), unbound(codex, 2, onToday(500), 'app_not_running'),
      unbound(codex, 1, onToday(100), 'signed_out_at_read')],
  }[scenario];
  const sum = list => list.reduce((total, count) => total + count, 0);
  const used = record => sum(record.days) * 1000;
  const mine = ref => records.filter(record => record.ref === ref);
  const day = index => at(-(6 - index) * 24 * 60);
  const price = count => ({ pricedTokens: count, unpricedTokens: 0, estimatedUsd: count / 1_000_000 });

  // Where: the account's sessions and those without one, each in its own project. The first unconfirmed one runs.
  const listed = !scenario.startsWith('where-') ? [] : scenario === 'where-unconfirmed-only' ?
    [[null, 'Workshop', 500, true], [null, 'Field notes', 300], [null, 'Atlas', 100]] :
    [[codex.ref, 'Workshop', 450], [codex.ref, 'Field notes', 250], [null, 'Atlas', 350, true], [null, 'Orchard', 150]];
  if (scenario === 'where-unconfirmed-one-session') listed.pop();
  if (scenario === 'where-unconfirmed-two-reasons' || scenario === 'where-unconfirmed-foot-note') listed.push([null, 'Library', 100]);
  if (scenario.startsWith('where-unconfirmed-full-')) {
    listed.splice(2, scenario === 'where-unconfirmed-full-records' ? 2 : 0,
      [codex.ref, 'Studio', 200], [codex.ref, 'Library', 100]);
  }
  const countedAgo = scenario === 'where-unconfirmed-foot-note' ? 3 * 24 * 60 : 0;
  if (countedAgo) data.calculatedOn = at(-countedAgo).slice(0, 10);
  const sessions = listed.map(([ref, project, thousands, runs = false], index) => {
    const running = runs && !countedAgo;
    return { ...seed, title: null,
      sessionRef: (400 + index).toString(16).padStart(16, '0'), subscriptionRef: ref, source: codex.source,
      projectRef: 'p' + (index + 1), projectLabel: project, running, firstObservedAt: at(-countedAgo - 90 - index),
      lastObservedAt: at(running ? -1 : -countedAgo - 30 - index), tokens: tokens(thousands * 1000),
      share: thousands / sum(listed.map(session => session[2])) };
  });

  // Usage: the account's own models, four of them, so the list above the chart is full.
  const scopes = tools.filter(tool => mine(tool.ref).length).map(tool => {
    const [record] = mine(tool.ref);
    const total = used(record);
    const projects = sessions.filter(session => session.subscriptionRef === tool.ref)
      .map(session => ({ kind: session.projectKind, label: session.projectLabel, tokens: session.tokens.total, sessions: 1 }));
    const models = [['model-a'], ['model-b'], ['unknown', unpublishedNames[0]], ['unknown', unpublishedNames[1]]]
      .map(([model, modelDisplay], index) => ({ model, ...modelDisplay && { modelDisplay }, effort: null,
        lastObservedAt: at(-30 - index), tokens: total * [4, 3, 2, 1][index] / 10 }));
    return { subscriptionRef: tool.ref, sessionCount: record.sessions, projects, otherProjects: 0, models };
  });

  const total = sum(records.map(used));
  const window = { ...data.history.usage.today, tokens: tokens(total), costUsd: total / 1_000_000, costState: 'priced',
    sessions, sessionCount: sum(records.map(record => record.sessions)), projects: [], projectCount: 0,
    subscriptionProjects: scopes,
    bindings: records.map(record => ({ source: record.source, subscriptionRef: record.ref, state: record.state,
      ...record.reason && { reason: record.reason }, sessions: record.sessions, tokens: tokens(used(record)),
      pricedTokens: used(record), costUsd: used(record) / 1_000_000, slots: record.days.map(thousands => thousands * 1000) })) };
  data.history.usage.today = data.history.usage.recent7d = data.history.usage.recent30d = window;

  // The time buckets are per source, with or without an account.
  data.history.cost.daily = tools.flatMap(({ source }) => Array.from({ length: 7 }, (_, index) => ({ source, index,
    count: sum(records.filter(record => record.source === source).map(record => record.days[index])) * 1000 })))
    .filter(bucket => bucket.count).map(({ source, index, count }) => ({ at: day(index).slice(0, 10), source, ...price(count) }));
  data.history.cost.hourly = [];
  const models = tools.map(({ source }, index) => ({ model: index ? 'model-b' : 'model-a', source,
    ...price(sum(records.filter(record => record.source === source).map(used))) })).filter(entry => entry.pricedTokens);
  data.history.cost.models = { today: models, recent7d: models, recent30d: models };

  // The engine's per-account figure counts linked records only.
  data.history.sources = tools.map(tool => tool.source);
  data.history.subscriptions = data.history.subscriptions.filter(entry => tools.some(tool => tool.ref === entry.subscriptionRef))
    .map(entry => {
      const measured = { state: 'measured', tokens: sum(mine(entry.subscriptionRef).map(used)), unit: 'total' };
      return { ...entry, usage: { today: measured, recent7d: measured, recent30d: measured } };
    });
}

const countSource = ({ id, measure, availability, models }, subscriptionRef) => {
  // The longer ranges hold more than today, so a wrong range shows.
  const window = factor => ({ measure, tokens: models.reduce((sum, [, count]) => sum + count, 0) * factor,
    models: models.map(([model, count]) => ({ model, tokens: count * factor })) });
  return { source: id, subscriptionRef, availability, today: window(1), recent7d: window(4), recent30d: window(11) };
};

/** Leaves the scene without a session, a price or measured usage; what is left to show comes from `localCounts`. */
function withoutLedger(data) {
  const { today } = data.history.usage;
  delete today.bindings;
  Object.assign(today, { sessions: [], sessionCount: 0, projects: [], projectCount: 0, tokens: tokens(0) });
  data.history.subscriptions = [];
  data.history.cost.models = { today: [], recent7d: [], recent30d: [] };
  data.history.cost.hourly = data.history.cost.daily = [];
}

/**
 * #3621: Codex and Claude Code both had local history and Claude Code was removed, as the engine then publishes it
 * (TestRemoveSubscriptionKeepsLocalUsage): its row waits in Settings with no account and no usage section holds
 * anything of it. Every total is the sum of the kept tool's two sessions.
 */
function afterRemove(clock) {
  const data = teEdgeFixture('deck', clock);
  const [kept, removed] = data.projection.rows;
  const { subscriptionRef } = kept.accounts[0];
  data.projection.rows = [kept, { id: removed.id, kind: removed.kind, order: removed.order, name: removed.name,
    vendorKey: removed.vendorKey, surfaces: ['settings'], consent: 'denied', state: 'needs_consent',
    reason: { code: 'consent_denied', text: { en: 'Reader consent is denied', zh: '读取授权已拒绝' } },
    nextStep: { action: 'open_settings_consent', text: { en: 'Open reading settings', zh: '打开读取设置' } },
    expiresAt: null, stateAfterExpiry: null, accounts: [] }];
  data.subscriptions = data.subscriptions.filter(member => member.subscriptionRef === subscriptionRef);
  const { history } = data;
  const { today } = history.usage;
  const [first] = today.sessions;
  const used = [['model-a', 8000], ['model-b', 4000]];
  const total = used.reduce((sum, [, count]) => sum + count, 0);
  today.sessions = used.map(([model, count], index) => ({ ...first, title: `Session ${index + 1}`,
    sessionRef: (100 + index).toString(16).padStart(16, '0'), model, tokens: tokens(count), share: count / total }));
  Object.assign(today, { sessionCount: used.length, tokens: tokens(total) });
  today.projects = [{ ...today.projects[0], tokens: tokens(total), sessions: used.length, sources: [kept.id],
    subscriptionRefs: [subscriptionRef] }];
  const priced = (model, count) => ({ model, source: kept.id, pricedTokens: count, unpricedTokens: 0, estimatedUsd: count / 1e6 });
  const models = used.map(([model, count]) => priced(model, count));
  history.cost.models = { today: models, recent7d: models, recent30d: models };
  const { model, ...sum } = priced(null, total);
  history.cost.hourly = [{ at: new Date(Date.parse(clock) - 30 * 60_000).toISOString(), ...sum }];
  history.cost.daily = [{ at: data.calculatedOn, ...sum }];
  history.sources = [kept.id];
  const measured = { state: 'measured', tokens: total, unit: 'total' };
  history.subscriptions = history.subscriptions.filter(entry => entry.subscriptionRef === subscriptionRef)
    .map(entry => ({ ...entry, usage: { today: measured, recent7d: measured, recent30d: measured } }));
  data.details.recentSessions = data.details.recentSessions.map((session, index) => ({ ...session, totalTokens: used[index][1] }));
  return data;
}

// The current effort falls outside the five detents. The folded chart still uses recommended High.
function outsideTier(clock, tier) {
  const data = teEdgeFixture('models-five', clock);
  const { publishedModels, publication, recentSessions } = data.details;
  const levels = [
    ['low', 'Low', 30, 1], ['medium', 'Medium', 40, 2], ['high', 'High', 50, 3],
    ['xhigh', 'Extra high', 55, 4], ['max', 'Max', 60, 5],
  ].map(([effort, label, ability, cost]) => ({ effort, label, ability, cost, time: 60, star: effort === 'high' }));
  const below = tier === 'none';
  const current = { effort: tier, label: below ? 'None' : 'Extreme',
    ability: below ? 20 : 65, cost: below ? .5 : 6, time: 15, star: false };
  if (below) levels.unshift(current);
  else levels.push(current);
  for (const model of [publishedModels[0], publication.models[0]]) {
    model.efforts = levels;
    model.recommended = 'high';
  }
  recentSessions.find(session => session.model === publishedModels[0].id).effort = tier;
  return withEffortComparisons(data);
}

/** #3798: one subscription whose five-hour window stands at 7% ('refill…') or has restarted at 100% ('refilled…').
 *  The Mac capture and the browser spec play this same data; `tool` names the subscription for the long-name picture. */
function refill(restarted, clock, tool) {
  const data = teEdgeFixture('deck', clock);
  const now = Date.parse(clock);
  const at = minutes => new Date(now + minutes * 60_000).toISOString();
  const rows = data.projection.rows;
  rows.length = 1;
  data.details.subscriptions = [];
  data.details.forecasts = [];
  data.projection.forecasts = [];
  data.projection.resetEvents = [];
  data.details.resetEvents = [];
  data.history.subscriptions = data.history.subscriptions.slice(0, 1);
  const [row] = rows;
  const account = row.accounts[0];
  Object.assign(row, { state: 'fresh', reason: { code: 'ok', text: { en: 'Reading available', zh: '已有读数' } },
    nextStep: null, expiresAt: null, stateAfterExpiry: null }, tool && { id: tool.id, vendorKey: tool.id, name: tool.name });
  delete row.refreshNotBefore;
  for (const key of ['activity', 'today', 'widgetRefill', 'refreshNotBefore', 'resetCards']) delete account[key];
  account.credits = null;
  account.plan = { id: 'plan-0', name: { en: 'Pro 200', zh: 'Pro 200' } };
  const observed = at(-1);
  Object.assign(account, { observedAt: observed, freshUntil: at(60), valueState: 'current', lastFailure: null });
  account.windows = account.windows.slice(0, 2);
  for (const [position, window] of account.windows.entries()) {
    const reset = at(position === 1 ? 7 * 1440 : restarted ? 300 : 120);
    Object.assign(window, { remainingPercent: position === 1 ? 60 : restarted ? 100 : 7,
      observedAt: observed, current: true, resetsAt: reset, validUntil: reset, displayUntil: reset });
    delete window.expiresAt;
  }
  const [first, second] = account.windows;
  const display = account.quotaDisplay[0];
  Object.assign(display, { state: 'normal', limitingWindowId: second.id, tightestWindowId: second.id,
    cells: [{ windowId: first.id }, { windowId: second.id }],
    windows: account.windows.map(window => ({ id: window.id, state: 'normal' })) });
  account.quotaDisplay = [display];
  data.subscriptions = [{ subscriptionRef: account.subscriptionRef, accounts: [{ tool: row.id, account }] }];
  return data;
}

export function teEdgeFixture(scenario, clock = edgeClock, tool = null) {
  if (scenario === 'quota-verdict') return quotaCapture(clock);
  if (scenario.startsWith('quota-4205-')) return quotaPicture(scenario.slice('quota-4205-'.length), clock);
  if (scenario.startsWith('refill')) return refill(scenario.startsWith('refilled'), clock, tool);
  const captureDate = scenario.startsWith('capture-date-reset-');
  const confirmed = scenario === 'capture-date-reset-confirmed-today';
  if (captureDate) scenario = 'date-reset-today-quiet';
  if (scenario === 'models-extreme' || scenario === 'models-none') return outsideTier(clock, scenario.slice(7));
  if (scenario === 'after-remove') return afterRemove(clock);
  const data = mutators.rich(scenes['edge-base']().data);
  const now = Date.parse(clock);
  const at = minutes => new Date(now + minutes * 60_000).toISOString();
  data.calculatedOn = new Date(now).toISOString().slice(0, 10);
  const [row] = data.projection.rows;
  const ref = row.accounts[0].subscriptionRef;
  const today = data.history.usage.today;
  const seed = today.sessions[0];
  const makeSession = (index, subscriptionRef = ref) => ({ ...seed,
    title: `Session ${index + 1}`, sessionRef: (100 + index).toString(16).padStart(16, '0'),
    subscriptionRef, source: 'codex', firstObservedAt: at(-50 - index), lastObservedAt: at(index < 2 ? -1 : -20 - index),
    running: index < 2, tokens: tokens((8 - index) * 1000), share: (8 - index) / 36,
  });
  for (const tool of data.projection.rows) {
    const account = tool.accounts[0];
    account.observedAt = at(-2); account.freshUntil = at(60);
    for (const window of account.windows) {
      window.validUntil = at(60); window.resetsAt = at(120); window.observedAt = at(-2);
    }
  }
  data.subscriptions = data.projection.rows.map(tool => ({ subscriptionRef: tool.accounts[0].subscriptionRef,
    accounts: [{ tool: tool.id, account: structuredClone(tool.accounts[0]) }] }));
  data.details.recentSessions = [];
  data.details.sessions = [];
  data.projection.unread = { records: [] };
  if (['date-reset-today', 'date-reset-tomorrow', 'date-reset-today-quiet', 'date-reset-today-30d'].includes(scenario)) {
    // #4142: 10:00 local. The announced day runs from 16:00 to 16:00 across local midnight.
    const quiet = scenario === 'date-reset-today-quiet';
    const start = scenario === 'date-reset-tomorrow' ? 6 * 60 : -18 * 60;
    const reset = {
      ...resetEvent(confirmed ? 'confirmed' : 'announced', at(start)), publishedAt: at(-5), expiresAt: at(3 * 1440),
      schedule: { precision: 'date', from: at(start), through: at(start + 1440) },
    };
    const plans = [sub('codex', { observed: at(-2), windows: [win('week', { left: 40, reset: at(3 * 1440) })] })];
    if (!quiet) plans.push(sub('claude', { observed: at(-2), windows: [win('week', { left: 0, reset: at(2 * 1440) })] }));
    const forecasts = quiet ? {} : { codex: { week: at(360) } };
    const quota = scene(plans, { now: clock, resetEvents: [reset], forecasts }).data;
    data.projection.rows = quota.projection.rows;
    data.subscriptions = quota.subscriptions;
    data.details.forecasts = quota.details.forecasts;
    data.details.resetEvents = quota.details.resetEvents;
    data.details.subscriptions = [];
    withoutLedger(data);
  } else if (['30d-overage-paid', '30d-overage-off', '30d-hard-stop-then-paid', '30d-announced-monthly'].includes(scenario)) {
    // The wire reports 300 of 300 requests used as zero remaining, with full indicating paid extra use.
    const paid = scenario !== '30d-overage-off';
    const announced = scenario === '30d-announced-monthly';
    const month = win('month', { left: 0, full: paid, reset: at(5 * 1440) });
    const week = win('week', { reset: at(6 * 1440) });
    const windows = [month];
    if (scenario === '30d-hard-stop-then-paid') windows.unshift(win('five', { left: 0, reset: at(360) }));
    if (announced) windows.unshift(week);
    const plan = sub('copilot', { name: 'Copilot', ref: '0000000000000036', observed: at(-2), windows });
    const plans = [plan];
    if (!announced) plans.push(sub('claude', { observed: at(-2), windows: [week] }));
    const resetEvents = announced ? [{
      ...resetEvent('announced', at(2 * 1440), { rowId: plan.id }),
      provider: plan.id, publishedAt: at(-10), expiresAt: at(7 * 1440),
    }] : [];
    const quota = scene(plans, { now: clock, resetEvents }).data;
    data.projection.rows = quota.projection.rows;
    data.subscriptions = quota.subscriptions;
    data.details.resetEvents = resetEvents;
    data.details.subscriptions = [];
    withoutLedger(data);
  } else if (['alerts-retained-unread', 'deck-retained-unread', 'alerts-retained-forecast-advice'].includes(scenario)) {
    const forecast = scenario === 'alerts-retained-forecast-advice';
    const account = row.accounts[0];
    const weekly = account.windows.find(window => window.role === 'weekly');
    delete weekly.expiresAt;
    delete weekly.mcpRemaining;
    Object.assign(weekly, { remainingPercent: forecast ? 65 : 15, current: false, observedAt: at(-15),
      validUntil: at(-5), displayUntil: at(120) });
    Object.assign(account, { windows: [weekly], valueState: 'retained', observedAt: weekly.observedAt,
      freshUntil: weekly.validUntil, lastFailure: failed(row.id, 'timeout', at(-1)) });
    Object.assign(row, { state: 'stale', expiresAt: null, stateAfterExpiry: null });
    const [, red] = data.projection.rows;
    data.projection.rows = [row];
    data.projection.forecasts = [];
    data.details.forecasts = [];
    data.details.subscriptions = [];
    data.details.resetEvents = [];
    data.details.alerts = [];
    withoutLedger(data);
    data.projection.unread.records.push({ id: 'a'.repeat(32), source: row.id, subscriptionRef: ref,
      windowId: weekly.id, severity: forecast ? 'warning' : 'critical', expiresAt: at(forecast ? 30 : 120) });
    if (forecast) {
      // The run-out raised the warning before the timeout. A second subscription has a live red quota.
      const live = red.accounts[0];
      const window = live.windows.find(w => w.role === 'weekly');
      delete window.expiresAt;
      delete live.lastFailure;
      live.windows = [window];
      window.remainingPercent = 15;
      data.projection.rows.push(red);
      data.projection.unread.records.push({ id: 'b'.repeat(32), source: red.id, subscriptionRef: live.subscriptionRef,
        windowId: window.id, severity: 'critical', expiresAt: window.validUntil });
      const model = data.details.publication.models[0];
      model.efforts.push({ effort: 'high', label: 'High', ability: 45, cost: 3, time: null, star: false });
      data.details.sessions = [{ sessionRef: '0000000000000064', subscriptionRef: live.subscriptionRef,
        source: red.id, model: model.id, effort: 'high', projectLabel: null, lastObservedAt: at(-1),
        state: 'running', rate: null, observedTotalTokens: 8000 }];
    }
    data.subscriptions = data.projection.rows.map(tool => ({ subscriptionRef: tool.accounts[0].subscriptionRef,
      accounts: [{ tool: tool.id, account: structuredClone(tool.accounts[0]) }] }));
  } else if (scenario === 'alerts-partial-refresh') {
    // #4635: a reply brought the account up to date without its week, whose reading and reminder stay.
    const account = row.accounts[0];
    const weekly = account.windows.find(window => window.role === 'weekly');
    delete weekly.expiresAt;
    delete weekly.mcpRemaining;
    Object.assign(weekly, { remainingPercent: 15, observedAt: at(-20), validUntil: at(10), displayUntil: at(120) });
    Object.assign(account, { windows: [weekly], observedAt: at(-1), freshUntil: at(29) });
    Object.assign(row, { expiresAt: null, stateAfterExpiry: null });
    data.projection.rows = [row];
    data.projection.forecasts = [];
    data.details.forecasts = [];
    data.details.subscriptions = [];
    data.details.resetEvents = [];
    data.details.alerts = [];
    withoutLedger(data);
    data.projection.unread.records.push({ id: 'a'.repeat(32), source: row.id, subscriptionRef: ref,
      windowId: weekly.id, severity: 'critical', expiresAt: at(10) });
    data.subscriptions = [{ subscriptionRef: ref, accounts: [{ tool: row.id, account: structuredClone(account) }] }];
  } else if (scenario === 'alerts-half-read') {
    const account = row.accounts[0];
    const weekly = account.windows.find(window => window.role === 'weekly');
    weekly.remainingPercent = 50;
    delete weekly.expiresAt;
    account.windows = [weekly];
    data.projection.rows = [row];
    data.subscriptions = [{ subscriptionRef: ref, accounts: [{ tool: row.id, account: structuredClone(account) }] }];
    data.details.subscriptions = [];
    data.details.forecasts = [];
    data.details.resetEvents = [];
    data.details.alerts = [];
    withoutLedger(data);
  } else if (scenario === 'alerts-keychain-busy') {
    const code = 'keychain_temporarily_unavailable';
    const account = row.accounts[0];
    const observedAt = at(-1440);
    Object.assign(row, {
      name: { en: 'Aurora Frontier Research Preview Extended', zh: '极光前沿研究预览扩展版订阅' },
      state: 'stale', reason: { ...row.reason, code, lastCause: code }, expiresAt: null, stateAfterExpiry: null,
    });
    Object.assign(account, {
      valueState: 'retained', observedAt, freshUntil: null, lastFailure: { code, at: at(-2) },
      activity: [], credits: null, resetCards: { state: 'unknown', count: null, truncated: false, sources: [] },
    });
    account.windows = account.windows.filter(window => window.role === 'weekly');
    for (const window of account.windows) Object.assign(window, { observedAt, current: false });
    data.projection.rows = [row];
    data.subscriptions = [{ subscriptionRef: ref, accounts: [{ tool: row.id, account: structuredClone(account) }] }];
    data.details.subscriptions = [];
    data.details.resetEvents = [];
    data.details.alerts = [];
    withoutLedger(data);
  } else if (scenario === 'where-no-project' || scenario === 'where-no-project-rest') {
    const rest = scenario === 'where-no-project-rest';
    // Four visible projects leave twelve more and one unassigned session in the subtotal.
    const labels = rest ? ['Workshop', 'Studio', 'Atlas', 'Orchard', 'Library', 'Garden', 'Harbor', 'Field notes',
      'Archive', 'Compass', 'Ledger', 'Map', 'Sketches', 'Journal', 'Index', 'Calendar'] : [seed.projectLabel, 'Studio'];
    const sessions = labels.map((projectLabel, index) => ({
      ...makeSession(index), projectRef: 'p' + (index + 1), projectLabel, tokens: tokens(((rest ? 17 : 8) - index) * 1000),
    }));
    sessions.push({ ...makeSession(sessions.length), projectRef: null, projectKind: 'none', projectState: 'none',
      projectLabel: null, tokens: tokens(rest ? 1000 : 6000) });
    const total = sessions.reduce((sum, session) => sum + session.tokens.total, 0);
    const projects = sessions.map(session => {
      session.share = session.tokens.total / total;
      return { ...today.projects[0], ref: session.projectRef ?? 'unattributed', kind: session.projectKind,
        label: session.projectLabel, tokens: session.tokens, share: session.share, sessions: 1, running: session.running,
        firstObservedAt: session.firstObservedAt, lastObservedAt: session.lastObservedAt };
    });
    Object.assign(today, { sessions, projects, tokens: tokens(total), sessionCount: sessions.length, projectCount: projects.length });
  } else if (scenario === 'where-unassigned') {
    const sources = ['codex', 'claude', 'copilot', 'local-cli'];
    today.sessions = sources.map((source, index) => ({
      ...makeSession(index, index === 0 ? ref : null), source, running: false, lastObservedAt: at(-10 - index),
    }));
    today.sessions[2].title = 'Review the workshop notes and update the release checklist';
    today.sessionCount = today.sessions.length;
    today.tokens = tokens(today.sessions.reduce((sum, session) => sum + session.tokens.total, 0));
    for (const session of today.sessions) session.share = session.tokens.total / today.tokens.total;
    today.bindings = today.sessions.map(({ source, subscriptionRef, tokens }) => ({
      source, subscriptionRef, tokens, sessions: 1, pricedTokens: 0, costUsd: null,
      ...(subscriptionRef ? { state: 'bound' } : { state: 'unbound', reason: 'signed_out_at_read' }),
    }));
    today.projects = [{ ...today.projects[0], sources, subscriptionRefs: [ref], tokens: today.tokens,
      sessions: today.sessionCount, running: false, firstObservedAt: at(-53), lastObservedAt: at(-10) }];
    data.history.sources = sources;
  } else if (['where-eight', 'where-notices', 'where-other-sessions'].includes(scenario)) {
    const notices = scenario === 'where-notices';
    const capped = scenario === 'where-other-sessions';
    today.sessions = Array.from({ length: notices || capped ? 6 : 8 }, (_, index) => makeSession(index, notices && index >= 3 ? null : ref));
    if (!notices) today.sessions.reverse(); // Input order is deliberately different from the desired running-first order.
    today.sessionCount = notices ? 6 : 8;
    today.otherSessions = { ...today.otherSessions, count: capped ? 2 : 0, tokens: tokens(capped ? 3000 : 0), share: capped ? 3 / 36 : 0 };
    today.tokens = tokens(notices ? 33_000 : 36_000);
    for (const session of today.sessions) session.share = session.tokens.total / today.tokens.total;
    today.projects = [{ ...today.projects[0], tokens: today.tokens, sessions: today.sessionCount, sources: ['codex'], subscriptionRefs: [ref],
      firstObservedAt: at(-58), lastObservedAt: at(-1) }];
    if (notices) {
      today.bindings = [
        { source: 'codex', subscriptionRef: ref, state: 'bound', sessions: 3, tokens: tokens(21_000), pricedTokens: 0, costUsd: null },
        ...['signed_out_at_read', 'two_accounts', 'before_cutoff'].map((reason, index) => ({ source: 'codex', subscriptionRef: null,
          state: 'unbound', reason, sessions: 1, tokens: tokens((5 - index) * 1000), pricedTokens: 0, costUsd: null })),
      ];
    }
  } else if (['keys-history', 'keys-no-history'].includes(scenario)) {
    // #4078: the order of the model keys. Two subscriptions and four published models. The running session is the second
    // subscription's; its model, Delta, has by far the largest total over all days and the smallest count for today.
    data.projection.rows = data.projection.rows.slice(0, 2);
    data.subscriptions = data.subscriptions.slice(0, 2);
    const [own, other] = data.projection.rows.map(tool => ({ source: tool.id, subscriptionRef: tool.accounts[0].subscriptionRef }));
    const [alpha, bravo] = data.details.publication.models;
    data.details.publishedModels = [alpha, bravo, { ...structuredClone(bravo), id: 'model-c', name: 'Charlie' },
      { ...structuredClone(alpha), id: 'model-d', name: 'Delta' }];
    // Tool, model, tokens of today, total over all days. The last one is the running session.
    const used = [[own, 'model-a', 42_000, 60_000], [other, 'model-a', 6_000, 20_000], [other, 'model-b', 18_000, 30_000],
      [other, 'model-c', 9_000, 25_000], [other, 'model-d', 2_000, 3_000_000]];
    const effort = model => data.details.publishedModels.find(entry => entry.id === model).recommended;
    const ref = index => (200 + index).toString(16).padStart(16, '0');
    const age = index => used.length - index;
    data.details.recentSessions = used.map(([tool, model, , total], index) => ({ sessionRef: ref(index), ...tool, model,
      effort: effort(model), projectLabel: null, lastObservedAt: at(-age(index)), totalTokens: total }));
    data.details.sessions = [{ sessionRef: ref(used.length - 1), ...other, model: 'model-d', effort: effort('model-d'),
      projectLabel: null, lastObservedAt: at(-1), state: 'running', rate: null, observedTotalTokens: used.at(-1)[3] }];
    const total = used.reduce((sum, [, , count]) => sum + count, 0);
    today.sessions = used.map(([tool, model, count], index) => ({ ...makeSession(index), ...tool, sessionRef: ref(index), model,
      effort: effort(model), title: null, running: index === used.length - 1, lastObservedAt: at(-age(index)),
      tokens: tokens(count), share: count / total }));
    Object.assign(today, { sessionCount: used.length, tokens: tokens(total),
      projects: [{ ...today.projects[0], tokens: tokens(total), sessions: used.length, sources: [own.source, other.source],
        subscriptionRefs: [own.subscriptionRef, other.subscriptionRef], firstObservedAt: at(-59), lastObservedAt: at(-1) }] });
    const { history } = data;
    history.sources = [own.source, other.source];
    const spent = used.map(([{ source }, model, count]) => ({ model, source, pricedTokens: count, unpricedTokens: 0,
      estimatedUsd: count / 1_000_000 }));
    history.cost.models = { today: spent, recent7d: spent, recent30d: spent };
    history.cost.hourly = [own, other].map(({ source }) => {
      const count = used.filter(([tool]) => tool.source === source).reduce((sum, [, , tokens]) => sum + tokens, 0);
      return { at: at(-10), source, pricedTokens: count, unpricedTokens: 0, estimatedUsd: count / 1_000_000 };
    });
    history.cost.daily = history.cost.hourly.map(entry => ({ ...entry, at: entry.at.slice(0, 10) }));
    history.subscriptions = history.subscriptions.slice(0, 2).map(entry => {
      const mine = used.filter(([tool]) => tool.subscriptionRef === entry.subscriptionRef).reduce((sum, [, , count]) => sum + count, 0);
      const measured = { state: 'measured', tokens: mine, unit: 'total' };
      return { ...entry, usage: { today: measured, recent7d: measured, recent30d: measured } };
    });
  } else if (scenario.startsWith('usage-all-')) {
    const hoursBack = {
      'usage-all-today': 1,
      'usage-all-7d-record-inside-range': 3 * 24,
      'usage-all-30d-record-before-range': 90 * 24,
    }[scenario];
    const { history } = data;
    const subscriptions = history.subscriptions.slice(0, 2);
    withoutLedger(data);
    data.projection.rows = data.projection.rows.slice(0, 2);
    data.subscriptions = data.subscriptions.slice(0, 2);
    history.sources = history.sources.slice(0, 2);
    history.recordingSince = at(-hoursBack * 60);
    history.dailyFrom = history.recordingSince.slice(0, 10);
    const missing = { state: 'not-reported', tokens: 0, unit: 'total' };
    history.subscriptions = subscriptions.map(entry => ({
      ...entry, usage: { today: missing, recent7d: missing, recent30d: missing },
    }));
    const session = { ...makeSession(0), share: 1, running: false,
      projectRef: null, projectKind: 'none', projectState: 'none', projectLabel: null };
    today.sessions = [session];
    today.sessionCount = 1;
    today.tokens = session.tokens;
    today.bindings = [{ source: session.source, subscriptionRef: ref, state: 'bound',
      sessions: 1, tokens: session.tokens, pricedTokens: 0, costUsd: null }];
  } else if (scenario === 'usage-unbound-name') {
    unconfirmedRecords(data, scenario, at, makeSession(0));
    data.projection.rows.length = data.subscriptions.length = data.history.subscriptions.length = 1;
    data.history.sources = [row.id];
    data.history.localCounts = [countSource({ ...countOnlyTools[1], id: row.id }, null)];
    return withQuotaDisplay(data);
  } else if (scenario === 'usage-kept') {
    // The fourth slot carries both the earlier reading and a local count alone.
    const midnight = new Date(now);
    midnight.setHours(0, 7, 0, 0);
    const observed = [at(-23), midnight.toISOString(), at(-42), at(-3 * 1440)];
    for (const [index, tool] of data.projection.rows.entries()) {
      const account = tool.accounts[0];
      account.observedAt = observed[index];
      account.windows = account.windows.filter((window, i, list) => list.findIndex(w => w.role === window.role) === i);
      for (const window of account.windows) {
        window.observedAt = account.observedAt;
        window.displayUntil = window.validUntil = at(60);
      }
      tool.state = index === 2 ? 'failed' : 'stale';
      if (index === 2) {
        account.lastFailure = failed(tool.id, 'timeout', at(-2));
        account.valueState = 'retained';
        tool.reason = { code: 'timeout', text: account.lastFailure.text };
      }
      data.subscriptions[index].accounts[0].account = structuredClone(account);
    }
    const history = data.history;
    const ledger = history.subscriptions.slice(0, 3);
    withoutLedger(data);
    history.subscriptions = ledger.map((entry, index) => {
      const measured = { state: 'measured', tokens: (index + 1) * 100_000, unit: 'total' };
      return { ...entry, usage: { today: measured, recent7d: measured, recent30d: measured } };
    });
    history.localCounts = [countSource(countOnlyTools[2], data.subscriptions[3].subscriptionRef)];
  } else if (Object.hasOwn(unconfirmedScenes, scenario)) {
    if (scenario === 'where-unconfirmed-older-history') olderHistoryRecords(data, at);
    else unconfirmedRecords(data, scenario, at, makeSession(0));
    return withQuotaDisplay(data);
  } else if (scenario === 'usage-unpublished' || scenario === 'usage-unlisted-effort') {
    // As the engine reports it: an unpublished model has the id "unknown" and its readable name in modelDisplay.
    const used = [{ model: 'model-a' }, ...unpublishedNames.map(modelDisplay => ({
      model: 'unknown', modelDisplay, ...(scenario === 'usage-unlisted-effort' && { effort: 'high' }),
    }))];
    today.sessions = used.map((model, index) => ({ ...makeSession(index), ...model, tokens: tokens((3 - index) * 1000), share: (3 - index) / 6 }));
    today.sessionCount = 3;
    today.tokens = tokens(6000);
    today.projects = [{ ...today.projects[0], tokens: today.tokens, sessions: 3, sources: ['codex'], subscriptionRefs: [ref] }];
    today.bindings = [{ source: 'codex', subscriptionRef: ref, state: 'bound', sessions: 3, tokens: today.tokens, pricedTokens: 3000, costUsd: 0.003 }];
    today.subscriptionProjects = [{ subscriptionRef: ref, sessionCount: 3, projects: [], otherProjects: 0,
      models: today.sessions.map(({ model, modelDisplay, lastObservedAt, tokens: { total } }) =>
        ({ model, ...modelDisplay && { modelDisplay }, effort: modelDisplay && scenario === 'usage-unlisted-effort' ? 'high' : null,
          lastObservedAt, tokens: total })) }];
    // The price list knows no unpublished name: their tokens share one unpriced entry.
    const models = [{ model: 'model-a', source: 'codex', pricedTokens: 3000, unpricedTokens: 0, estimatedUsd: 0.003 },
      { model: 'unknown', source: 'codex', pricedTokens: 0, unpricedTokens: 3000, estimatedUsd: null }];
    data.history.cost.models = { today: models, recent7d: models, recent30d: models };
    data.history.cost.hourly = [{ at: at(-30), source: 'codex', pricedTokens: 3000, unpricedTokens: 3000, estimatedUsd: 0.003 }];
    data.history.cost.daily = [{ at: data.calculatedOn, source: 'codex', pricedTokens: 3000, unpricedTokens: 3000, estimatedUsd: 0.003 }];
  } else if (scenario === 'alerts-unread' || scenario === 'alerts-acknowledged') {
    const account = row.accounts[0];
    const weekly = account.windows.find(window => window.role === 'weekly');
    weekly.remainingPercent = 8;
    data.subscriptions[0].accounts[0].account = structuredClone(account);
    if (scenario === 'alerts-unread') data.projection.unread.records.push({ id: 'a'.repeat(32), source: row.id,
      subscriptionRef: ref, windowId: weekly.id, severity: 'critical', expiresAt: weekly.validUntil });
  } else if (['deck', 'share-no-record', 'share-local-count', 'share-unassigned'].includes(scenario)) {
    // Every Deck page has data: four subscriptions, one session each, and two published models in use.
    const tools = data.projection.rows.map(tool => ({ source: tool.id, subscriptionRef: tool.accounts[0].subscriptionRef }));
    today.sessions = tools.map(({ source, subscriptionRef }, index) => ({ ...makeSession(index, subscriptionRef), source,
      model: index % 2 ? 'model-b' : 'model-a', tokens: tokens((4 - index) * 2000), share: (4 - index) / 10 }));
    today.sessionCount = tools.length;
    today.tokens = tokens(20_000);
    today.projects = [{ ...today.projects[0], tokens: today.tokens, firstObservedAt: at(-54), lastObservedAt: at(-1) }];
    // Quota shows measured usage beside the windows, and the week resets later than the 5-hour window.
    data.history.subscriptions = data.history.subscriptions.map((entry, index) => {
      const measured = { state: 'measured', tokens: (4 - index) * 2_000_000, unit: 'total' };
      return { ...entry, usage: { today: measured, recent7d: measured, recent30d: measured } };
    });
    for (const [index, tool] of data.projection.rows.entries()) for (const window of tool.accounts[0].windows)
      if (window.role === 'weekly') Object.assign(window, { resetsAt: at((3 + index) * 24 * 60), remainingPercent: 64 - index * 12 });
    data.subscriptions = data.projection.rows.map(tool => ({ subscriptionRef: tool.accounts[0].subscriptionRef,
      accounts: [{ tool: tool.id, account: structuredClone(tool.accounts[0]) }] }));
    const spent = data.history.cost.models.today;
    data.history.cost.hourly = spent.map((entry, index) => ({ at: at(-30 - index * 60), source: entry.source,
      pricedTokens: entry.pricedTokens, unpricedTokens: 0, estimatedUsd: entry.estimatedUsd }));
    data.history.cost.daily = spent.map((entry, index) => ({ at: at(-index * 2 * 24 * 60).slice(0, 10), source: entry.source,
      pricedTokens: entry.pricedTokens, unpricedTokens: 0, estimatedUsd: entry.estimatedUsd }));
    data.details.recentSessions = ['model-a', 'model-b'].map((model, index) => ({ sessionRef: '00000000000000a' + index,
      subscriptionRef: ref, source: 'codex', model, effort: index ? 'high' : 'medium', projectLabel: null,
      lastObservedAt: at(-5 - index), totalTokens: 4000 - index * 1000 }));
    if (scenario !== 'deck') {
      // #3775: two equal readings. The third subscription has no record, a local count, or a measured zero with unassigned history.
      const { history } = data;
      const third = tools[2];
      data.projection.rows.length = data.subscriptions.length = 3;
      // Two quota windows leave room for both usage rows in the four-slot list.
      const account = data.projection.rows[0].accounts[0];
      account.windows = account.windows.slice(0, 2);
      data.subscriptions[0].accounts[0].account.windows = account.windows;
      history.sources = tools.slice(0, 3).map(tool => tool.source);
      history.cost.models = { today: [], recent7d: [], recent30d: [] };
      history.cost.hourly = history.cost.daily = [];
      history.subscriptions = history.subscriptions.slice(0, 2);
      today.sessions = today.sessions.slice(0, 2);
      today.sessionCount = 2;
      const measured = { state: 'measured', tokens: 500, unit: 'total' };
      today.tokens = tokens(2 * measured.tokens);
      Object.assign(today.projects[0], { sessions: 2, tokens: today.tokens, sources: history.sources.slice(0, 2),
        subscriptionRefs: tools.slice(0, 2).map(tool => tool.subscriptionRef) });
      for (const session of today.sessions) session.tokens = tokens(measured.tokens);
      data.details.recentSessions = data.details.recentSessions.slice(0, 1);
      data.details.recentSessions[0].totalTokens = measured.tokens;
      for (const entry of history.subscriptions) entry.usage = { today: measured, recent7d: measured, recent30d: measured };
      if (scenario === 'share-local-count') {
        history.localCounts = [countSource(countOnlyTools[1], third.subscriptionRef)];
      } else if (scenario === 'share-unassigned') {
        const zero = { ...measured, tokens: 0 };
        history.subscriptions.push({ subscriptionRef: third.subscriptionRef, sources: [],
          usage: { today: zero, recent7d: zero, recent30d: zero } });
        today.bindings = today.sessions.map(({ source, subscriptionRef, tokens }) =>
          ({ source, subscriptionRef, tokens, state: 'bound', sessions: 1, pricedTokens: 0, costUsd: null }));
        const unassigned = tokens(4000);
        today.bindings.push({ source: third.source, subscriptionRef: null, state: 'unbound', reason: 'imported_without_session',
          sessions: 0, tokens: unassigned, pricedTokens: 0, costUsd: null });
        today.tokens = tokens(today.tokens.total + unassigned.total);
      }
      today.projects[0].share = today.projects[0].tokens.total / today.tokens.total;
      for (const session of today.sessions) session.share = session.tokens.total / today.tokens.total;
    }
  } else if (['models-nine', 'models-five', 'models-current-high', 'models-close', 'models-unlisted', 'models-capped', 'models-provisional', 'models-recommended',
    'models-empty-range', 'models-unscored-range', 'models-no-chart', 'models-combined-reasons', 'models-wide-gain', 'models-no-speed',
    'models-pending', 'models-unscored-levels', 'models-undrawn-overflow', 'models-earlier-scores-many', 'models-no-speed-unscored',
    'models-level-focus', 'models-knob-hint', 'models-key-break'].includes(scenario)) {
    const crowded = ['models-undrawn-overflow', 'models-earlier-scores-many', 'models-no-speed-unscored'].includes(scenario);
    const used = scenario === 'models-no-speed-unscored' ? 18 : scenario === 'models-nine' || crowded ? 9 : 5;
    const catalog = Array.from({ length: used + 6 }, (_, index) => {
      const ability = scenario === 'models-close' && index === 1 ? 10.5 : 10 + index * 5;
      const cost = 1 + index;
      return { ...data.details.publication.models[0], id: `comparison-${index}`, name: `Model ${index + 1}`,
        efforts: [
          { effort: 'low', label: 'Low', ability: ability - 3, cost: cost * .65, time: 24, star: false },
          { effort: 'medium', label: 'Medium', ability, cost, time: 30, star: true },
          { effort: 'high', label: 'High', ability: ability + 3, cost: cost * 1.35, time: 42, star: false },
        ] };
    });
    // The first model has all five detents for the MAX comparison and its lower-case note.
    catalog[0].efforts.push(
      { effort: 'xhigh', label: 'Extra high', ability: 15, cost: 1.7, time: 50, star: false },
      { effort: 'max', label: 'Max', ability: 17, cost: 2, time: 60, star: false },
    );
    if (scenario === 'models-provisional') {
      catalog[0].recommended = '';
      catalog[0].efforts.find(level => level.effort === 'medium').star = false;
      catalog[0].efforts.find(level => level.effort === 'medium').provisional = true;
    }
    if (scenario === 'models-unlisted') {
      catalog[0].name = 'Experimental Deep Reasoning 6.2';
      catalog[1].name = 'GLM-5.3-Flash';
      catalog[2].name = 'GPT-6.2 Sol';
    }
    if (scenario === 'models-key-break') {
      Object.assign(catalog[0], { name: 'GLM-5.3-Flash', efforts: [], recommended: '' });
      catalog[1].name = 'Nova 4 Max';
    }
    if (scenario === 'models-pending') {
      Object.assign(catalog[0], { name: 'Astra 6.2', efforts: [], recommended: '' });
      catalog[1].name = 'Astra 6.3';
    }
    if (scenario === 'models-unscored-levels') {
      Object.assign(catalog[0], { name: 'Astra 6.2', recommended: '' });
      for (const level of catalog[0].efforts) Object.assign(level, { ability: null, cost: null, time: null, star: false });
    }
    if (crowded) {
      const names = scenario === 'models-undrawn-overflow' ?
        ['Astra 6.2', 'Sol 6.1', 'Aurora Frontier Research Preview Extended 2026', 'Experimental Deep Reasoning 6.2', 'Nova', 'Orion'] :
        ['Astra 6.2', 'Sol 6.1', 'Nova 5.2', 'Orion 4.1', 'Aurora'];
      names.forEach((name, i) => Object.assign(catalog[i], { name, efforts: [], recommended: '' }));
      if (scenario === 'models-no-speed-unscored') {
        for (const model of catalog.slice(5, 10)) Object.assign(model, { efforts: [], recommended: '' });
        for (const effort of catalog[10].efforts) effort.time = null;
      }
    }
    if (scenario === 'models-nine') catalog.at(-1).efforts.find(level => level.star).ability = 1;
    if (scenario === 'models-combined-reasons') {
      Object.assign(catalog[1].efforts[1], { ability: 20, cost: .5, time: 15 });
    }
    if (scenario === 'models-wide-gain') {
      // Model 2 must be the cheapest stronger model, even with a 200% gain.
      catalog[1].efforts[1].ability = 30;
    }
    if (scenario === 'models-no-speed') {
      for (const model of catalog) for (const effort of model.efforts) effort.time = null;
      Object.assign(catalog[0].efforts[1], { ability: 100, cost: 3 });
      Object.assign(catalog[1].efforts[1], { ability: 103, cost: 4 });
      Object.assign(catalog[2].efforts[1], { ability: 90, cost: 1 });
    }
    if (scenario === 'models-no-chart') for (const model of catalog) for (const effort of model.efforts) effort.cost = null;
    data.details.publication.models = catalog.slice(0, 3);
    data.details.publishedModels = catalog;
    data.details.subscriptions = data.subscriptions.map(({ subscriptionRef }, index) => ({
      subscriptionRef, credits: null, today: [], resetCounts: [],
      reportedModels: catalog.filter((_, modelIndex) => modelIndex % data.subscriptions.length === index &&
        (scenario !== 'models-nine' || modelIndex !== catalog.length - 1)).map(model => model.id),
    }));
    const observedEffort = index => {
      if (scenario === 'models-key-break' && index === 0) return null;
      if (scenario === 'models-key-break' && index === 1) return 'high';
      return scenario === 'models-current-high' && index === 0 ? 'high' : 'medium';
    };
    data.details.recentSessions = catalog.slice(0, used).map((model, index) => ({
      sessionRef: (200 + index).toString(16).padStart(16, '0'),
      subscriptionRef: data.subscriptions[index % data.subscriptions.length].subscriptionRef,
      source: data.projection.rows[index % data.subscriptions.length].id,
      model: model.id, effort: observedEffort(index),
      projectLabel: null, lastObservedAt: at(-10), totalTokens: (used - index) * 1000,
    }));
    if (scenario === 'models-empty-range' || scenario === 'models-unscored-range') {
      data.details.publication.models = [];
      data.details.publishedModels = [];
      data.details.recentSessions = [];
      for (const subscription of data.details.subscriptions) subscription.reportedModels = [];
    }
    if (scenario === 'models-level-focus' || scenario === 'models-knob-hint') {
      const pair = scenario === 'models-knob-hint';
      const models = pair ? [catalog[0], catalog[2]] : [catalog[0]];
      if (pair) {
        for (const model of models) model.name = model.name.replace('Model', 'Aurora Frontier Research Model');
      } else {
        models[0].efforts = models[0].efforts.slice(0, 3);
      }
      data.details.publication.models = data.details.publishedModels = models;
      data.projection.rows = [row];
      data.subscriptions = [data.subscriptions[0]];
      data.history.subscriptions = data.history.subscriptions.filter(subscription => subscription.subscriptionRef === ref);
      data.details.subscriptions = [data.details.subscriptions[0]];
      data.details.subscriptions[0].reportedModels = models.map(model => model.id);
      data.details.recentSessions = data.details.recentSessions.filter(session => models.some(model => model.id === session.model))
        .map(session => ({ ...session, subscriptionRef: ref, source: row.id }));
      today.sessions = today.sessions.filter(session => session.subscriptionRef === ref);
    }
    if (scenario === 'models-recommended') withoutCurrentEfforts(data);
    else withEffortComparisons(data);
    if (scenario === 'models-unscored-range') {
      data.details.effortComparisons.today.find(scope => scope.scope === 'all').models.push(
        { model: 'unknown', modelDisplay: 'Aurora', tokens: 500, current: null });
    } else if (scenario === 'models-key-break') {
      const all = data.details.effortComparisons.today.find(scope => scope.scope === 'all');
      all.models.splice(2, 0, { model: 'unknown', modelDisplay: unpublishedNames[1], tokens: 3500, current: null });
    } else if (scenario === 'models-unlisted') {
      // Rank one unpublished name on a physical key and another in More, as the engine does.
      // withEffortComparisons shares its scopes across ranges.
      const all = data.details.effortComparisons.today.find(scope => scope.scope === 'all');
      all.models.splice(1, 0, { model: 'unknown', modelDisplay: 'Aurora', tokens: 4500, current: null });
      all.models.push({ model: 'unknown', modelDisplay: 'Aurora Frontier', tokens: 500, current: null });
    } else if (scenario === 'models-capped') {
      data.details.effortComparisons.today.find(scope => scope.scope === 'all').otherModels = 1;
    }
  } else if (scenario === 'models-off-dock') {
    // A moves from fourth to first. Only B has a session, and neither High observation has a current ladder.
    const [visible, hidden] = data.projection.rows;
    hidden.surfaces = ['menu', 'settings'];
    data.projection.rows = [visible, hidden];
    data.subscriptions = data.subscriptions.slice(0, 2);
    const history = data.history.subscriptions.find(entry => entry.subscriptionRef === ref);
    withoutLedger(data);
    data.history.sources = [visible.id];
    data.history.providerHistory = [{ tool: visible.id, availability: 'ok' }];
    const catalog = ['A', 'B', 'C', 'D'].map((name, index) => ({
      ...data.details.publication.models[0], id: 'off-dock-' + name, name: 'Model ' + name,
      recommended: 'medium', efforts: [
        { effort: 'low', label: 'Low', ability: 10 + index, cost: 1, time: 24, star: false },
        { effort: 'medium', label: 'Medium', ability: 20 + index, cost: 2, time: 30, star: true },
        { effort: 'high', label: 'High', ability: 30 + index, cost: 3, time: 42, star: false },
        { effort: 'xhigh', label: 'Extra high', ability: 35 + index, cost: 4, time: 50, star: false },
      ],
    }));
    data.details.publication.models = catalog.slice(0, 3);
    data.details.publishedModels = catalog;
    data.details.subscriptions = data.subscriptions.map(({ subscriptionRef }) => ({
      subscriptionRef, credits: null, today: [], resetCounts: [],
      reportedModels: subscriptionRef === ref ? catalog.map(model => model.id) : [],
    }));
    const models = catalog.map(({ id }, index) => ({
      model: id, tokens: [60, 100, 95, 80][index], effort: index < 2 ? 'high' : 'medium',
      lastObservedAt: at(-5 - index),
    }));
    const unbound = { ...models[0], tokens: 90 };
    const boundTotal = models.reduce((sum, entry) => sum + entry.tokens, 0);
    const measured = { state: 'measured', tokens: boundTotal, unit: 'total' };
    data.history.subscriptions = [{ ...history, usage: { today: measured, recent7d: measured, recent30d: measured } }];
    const binding = (subscriptionRef, count) => ({
      source: visible.id, subscriptionRef, state: subscriptionRef ? 'bound' : 'unbound',
      sessions: subscriptionRef ? 1 : 0, tokens: tokens(count), pricedTokens: 0, costUsd: null,
    });
    Object.assign(today, {
      tokens: tokens(boundTotal + unbound.tokens), bindings: [binding(ref, boundTotal), binding(null, unbound.tokens)],
      unboundModels: [unbound],
      subscriptionProjects: [{ subscriptionRef: ref, models, projects: [], otherProjects: 0, sessionCount: 1 }],
    });
    const { model, effort, lastObservedAt, tokens: totalTokens } = models[1];
    data.details.recentSessions = [{ model, effort, lastObservedAt, totalTokens, subscriptionRef: ref,
      source: visible.id, sessionRef: '00000000000001f4', projectLabel: null }];
    const rank = includeUnbound => models.map(entry => ({ model: entry.model, current: null,
      tokens: entry.tokens + (includeUnbound && entry.model === unbound.model ? unbound.tokens : 0),
    })).sort((a, b) => b.tokens - a.tokens);
    const scopes = [
      { scope: 'all', models: rank(true), otherModels: 0 },
      { scope: ref, models: rank(false), otherModels: 0 },
      { scope: hidden.accounts[0].subscriptionRef, models: [], otherModels: 0 },
    ];
    data.details.effortComparisons = { publicationId: data.details.publication.publicationId,
      today: scopes, recent7d: scopes, recent30d: scopes, ladders: [], fallbackLadders: catalog.map(fallbackLadder),
      truncated: false };
  } else if (scenario === 'models-mixed' || scenario === 'models-two-accounts') {
    // #3270: one tool's local history is read and the other's waits for permission. Each tool reports its own models.
    const [read, waiting] = data.projection.rows;
    data.projection.rows = [read, waiting];
    data.subscriptions = data.subscriptions.slice(0, 2);
    const [readRef, waitingRef] = data.subscriptions.map(subscription => subscription.subscriptionRef);
    const history = data.history.subscriptions.filter(entry => entry.subscriptionRef === readRef);
    withoutLedger(data);
    data.history.subscriptions = history;
    data.history.sources = [read.id];
    data.history.providerHistory = [{ tool: read.id, availability: 'ok' }, { tool: waiting.id, availability: 'consent_required' }];
    const model = (index, ability, cost, time) => ({ ...data.details.publication.models[0], id: `mixed-${index}`, name: `Model ${index}`,
      recommended: 'medium', efforts: [
        { effort: 'low', label: 'Low', ability: ability - 3, cost: cost * .65, time: time * .8, star: false },
        { effort: 'medium', label: 'Medium', ability, cost, time, star: true },
        { effort: 'high', label: 'High', ability: ability + 3, cost: cost * 1.35, time: time * 1.4, star: false },
      ] });
    // Models 1 and 2 are used, 3 and 4 are the read tool's unused ones. Model 5, of the waiting tool, is the cheapest
    // stronger and the fastest choice beside Model 1, so two answers name it. No answer names Model 6.
    const catalog = [model(1, 20, 3, 30), model(2, 14, 2, 26), model(3, 26, 6, 40), model(4, 9, 1.2, 22),
      model(5, 24, 4, 18), model(6, 12, 5, 45)];
    data.details.publication.models = catalog.slice(0, 3);
    data.details.publishedModels = catalog;
    data.details.subscriptions = [[readRef, catalog.slice(0, 4)], [waitingRef, catalog.slice(4)]].map(([subscriptionRef, models]) =>
      ({ subscriptionRef, credits: null, today: [], resetCounts: [], reportedModels: models.map(entry => entry.id) }));
    data.details.recentSessions = catalog.slice(0, 2).map((entry, index) => ({
      sessionRef: (300 + index).toString(16).padStart(16, '0'), subscriptionRef: readRef, source: read.id,
      model: entry.id, effort: 'medium', projectLabel: null, lastObservedAt: at(-10 - index), totalTokens: (2 - index) * 1000,
    }));
    if (scenario === 'models-two-accounts') {
      // Keep the same comparison, but give the second account of the read tool its own model and no history.
      const other = { ...structuredClone(read.accounts[0]), subscriptionRef: waitingRef, accountLocator: 'fedcba9876543210' };
      read.accounts.push(other);
      data.projection.rows = [read];
      data.subscriptions[1].accounts = [{ tool: read.id, account: structuredClone(other) }];
      data.history.providerHistory = [{ tool: read.id, availability: 'ok' }];
      data.history.subscriptions[0].sources[0].bindingBasis = 'session-binding';
      const [used, , , idle, unknown] = catalog;
      data.details.publication.models = data.details.publishedModels = [used, idle, unknown];
      data.details.subscriptions[0].reportedModels = [used.id, idle.id];
      data.details.subscriptions[1].reportedModels = [unknown.id];
      data.details.recentSessions = data.details.recentSessions.slice(0, 1);
    }
    withEffortComparisons(data);
  } else if (scenario === 'deck-waiting') {
    // No subscription yet. The host separately reports the detected tool that waits for consent (deckTools.waiting).
    data.projection.rows = [];
    data.subscriptions = [];
    withoutLedger(data);
  } else if (scenario === 'consent-first-run' || scenario === 'consent-quota') {
    const [, reading] = data.projection.rows;
    const waiting = consentTools.filter(tool => tool.id !== 'gemini').map(({ id, name }, index) => ({ id, kind: 'tool',
      order: index + 3, name: { en: name, zh: name }, vendorKey: id, surfaces: ['dock', 'menu', 'settings'],
      consent: 'unset', state: 'needs_consent',
      reason: { code: 'consent_required', text: { en: 'Reader consent is needed', zh: '需要读取授权' } },
      nextStep: { action: 'open_settings_consent', text: { en: 'Open reading settings', zh: '打开读取设置' } },
      expiresAt: null, stateAfterExpiry: null, accounts: [] }));
    const read = scenario === 'consent-quota' ? [reading] : [];
    data.projection.rows = [...read, ...waiting];
    data.projection.forecasts = data.projection.resetEvents = [];
    data.details.forecasts = data.details.resetEvents = data.details.subscriptions = [];
    data.subscriptions = data.subscriptions.filter(member => read.some(row => row.id === member.accounts[0].tool));
    withoutLedger(data);
  } else if (scenario === 'local-counts' || scenario === 'local-counts-mixed') {
    // Four subscriptions with quota, whose tools give local counts only. The counts name their subscription.
    const ledgerRow = structuredClone(data.projection.rows[0]), ledgerHistory = structuredClone(data.history.subscriptions[0]);
    for (const [index, { id, name }] of countOnlyTools.entries()) {
      const tool = data.projection.rows[index];
      Object.assign(tool, { id, vendorKey: id, name: { en: name, zh: name } });
      // Plan windows only: in All, a used-up model window takes the usage column, and these rows are here to show counts.
      tool.accounts[0].windows = tool.accounts[0].windows.filter((window, at, windows) => windows.findIndex(other => other.role === window.role) === at);
      for (const window of tool.accounts[0].windows)
        if (window.role === 'weekly') Object.assign(window, { resetsAt: at((3 + index) * 24 * 60), remainingPercent: 64 - index * 12 });
    }
    data.subscriptions = data.projection.rows.map(tool => ({ subscriptionRef: tool.accounts[0].subscriptionRef,
      accounts: [{ tool: tool.id, account: structuredClone(tool.accounts[0]) }] }));
    withoutLedger(data);
    data.history.localCounts = countOnlyTools.map((tool, index) => countSource(tool, data.subscriptions[index].subscriptionRef));
    data.history.providerHistory = countOnlyTools.map(({ id, availability }) => ({ tool: id, availability }));
    if (scenario === 'local-counts-mixed') {
      // A fifth subscription with ledger usage and enough sessions to fill Where, second on the keys.
      const subscriptionRef = 'fedcba9876543210';
      ledgerRow.accounts[0].subscriptionRef = subscriptionRef;
      ledgerRow.accounts[0].windows = ledgerRow.accounts[0].windows.filter((window, at, windows) => windows.findIndex(other => other.role === window.role) === at);
      data.projection.rows.splice(1, 0, ledgerRow);
      data.subscriptions.splice(1, 0, { subscriptionRef, accounts: [{ tool: ledgerRow.id, account: structuredClone(ledgerRow.accounts[0]) }] });
      const measured = { state: 'measured', tokens: 36_000, unit: 'total' };
      data.history.subscriptions = [{ ...ledgerHistory, subscriptionRef, usage: { today: measured, recent7d: measured, recent30d: measured } }];
      const { today } = data.history.usage;
      today.sessions = Array.from({ length: 8 }, (_, index) => makeSession(index, subscriptionRef));
      Object.assign(today, { sessionCount: 8, tokens: tokens(36_000) });
    }
  } else if (['local-counts-unsubscribed', 'unsubscribed-nothing-today', 'unsubscribed-unattributed-only', 'unsubscribed-unassigned'].includes(scenario)) {
    // Counts of a tool that has no quota reader, so there is no subscription to put them on.
    const model = 'qwen3.6-plus';
    data.projection.rows = [{ ...row, id: 'qwen', vendorKey: null, name: { en: 'Qwen', zh: 'Qwen' },
      surfaces: ['menu', 'settings'], state: 'unsupported', accounts: [], expiresAt: null, stateAfterExpiry: null,
      reason: { code: 'no_reader', text: { en: 'No usage reader is available for this tool', zh: '此工具暂无用量读取器' } },
      nextStep: { action: 'none', text: { en: 'Reader support is not available yet', zh: '暂不支持此读取器' } } }];
    data.subscriptions = [];
    withoutLedger(data);
    data.details.subscriptions = [];
    data.details.publication.models = [{ ...data.details.publication.models[0], id: model, name: countTools.model }];
    data.history.localCounts = [countSource({ id: 'qwen', measure: 'input-output', availability: 'ok', models: [[model, 412_600]] }, null)];
    if (scenario === 'unsubscribed-nothing-today') {
      data.history.localCounts[0].today = { measure: '', tokens: null, models: [] };
    }
    if (scenario === 'unsubscribed-unattributed-only' || scenario === 'unsubscribed-unassigned') {
      const [source] = data.history.localCounts;
      data.history.localCounts = [];
      if (scenario === 'unsubscribed-unassigned') {
        data.history.sources = [source.source];
        today.sessions = [8000, 4000].map((count, index) => ({
          ...makeSession(index, null), source: source.source, model, effort: null, running: false,
          tokens: tokens(count), share: count / 12000,
        }));
        today.sessionCount = today.sessions.length;
        today.tokens = tokens(12000);
      }
      today.bindings = [{ source: source.source, subscriptionRef: null, state: 'unbound', reason: 'signed_out_at_read',
        sessions: today.sessionCount, tokens: today.tokens, pricedTokens: 0, costUsd: null }];
    }
  } else throw new Error(`Unknown TE edge fixture: ${scenario}`);
  data.history.usage.recent7d = data.history.usage.recent30d = today;
  // The same data with no record of the shown range: the source-wide cost list and the sessions remain.
  if (scenario === 'keys-no-history') {
    delete data.history.usage;
    data.history.subscriptions = data.history.subscriptions.map(({ usage, ...entry }) => entry);
  }
  const display = withQuotaDisplay(data);
  if (captureDate) {
    // Reuse the engine's candidate and move its local midnight to the capture clock.
    const scenes = loadScenes();
    const source = scenes.scenes.find(item => item.name === 'glance_date_reset_today');
    const candidates = source.projection.rows[0].accounts[0].quotaDisplay[0].events;
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    const shift = now - Date.parse(scenes.now);
    const account = display.projection.rows[0].accounts[0];
    // The Glance scene and the Deck fixture use different IDs and reset times for the weekly window.
    const week = account.windows.find(window => window.role === 'weekly');
    account.quotaDisplay[0].events = candidates.filter(event => !confirmed || event.kind !== 'announced').map(event => ({
      ...event,
      ...(event.kind === 'reset' ? { windowId: week.id, at: week.resetsAt } : { at: midnight.toISOString() }),
      expiresAt: new Date(Date.parse(event.expiresAt) + shift).toISOString(),
    }));
  }
  return display;
}

// The native capture sends this function to WKWebView. Playwright runs it directly.
// These scenes change the publication a live Deck was given: they set the lineage and the earlier
// score on its models and run the actual page renderer, as in the page unit tests.
export async function modelsScoreScene({ data, state, locale, now, threeD = false }) {
  const { deckModel } = await import('/src/deck-model.js');
  const { createModelsPage } = await import('/src/skins/te/pages/models.js');
  const { fitModelsHeader } = await import('/src/skins/te/models-entry.js');
  const publication = data.details.publication;
  const [old, newer] = publication.models;
  // One state has both: an older model with its newer one, and an earlier score whose level is not known.
  const both = state === 'earlier-score-successor';
  if (state === 'successor' || both) {
    Object.assign(old, { lineageId: 'astra', lineageStatus: 'older' });
    Object.assign(newer, { lineageId: 'astra', lineageStatus: 'current' });
  }
  if (state !== 'successor') {
    const scores = state === 'earlier-scores-many' ? data.details.publishedModels.slice(0, 4) : [old];
    const scored = new Set(scores.map(model => model.id));
    for (const model of [...data.details.publishedModels, ...publication.models]) {
      if (scored.has(model.id)) model.earlierScore = { version: 'v1', asOf: '2026-10-01', ability: 41, effort: both ? null : 'high' };
    }
  }
  const historyOffer = state === 'earlier-score-history-offer' || state === 'undrawn-history-offer';
  if (historyOffer) {
    data.history.coverage = 'unavailable';
    data.history.subscriptions = [];
    data.history.providerHistory = [{ tool: data.projection.rows[0].id, availability: 'consent_required' }];
  }
  const model = deckModel(data, now);
  const rows = model.quota(false, 'all').rows;
  const range = '30d';
  const selected = historyOffer ? rows[0] : undefined;
  const selection = model.models({ rows: selected ? [selected] : rows, now, range, all: !selected, currentDay: true, onModels: true,
    showAll: false, entering: false, previousUnused: false, modelID: old.id, pickedModelID: old.id });
  const appearance = { locale };
  const c = { ...selection, appearance, screenPage: 3, preview: null, range, detected: [],
    showAllModels: false, local: name => name[locale === 'en' ? 'en' : 'zh'], text: () => locale === 'en' ? 'All' : '全部' };
  const page = createModelsPage();
  if (threeD) page.onReselect();
  const view = page.render(c, { ...selection, model, rows, selected, now, range, appearance,
    preview: null, modelKey: selection.models.find(key => key.model.id === old.id) });
  const top = document.querySelector('.te-top');
  const title = top.querySelector('.te-screen-title');
  title.querySelector('b').textContent = view.heading;
  title.querySelector('[data-role=te-entry-note]')?.remove();
  title.querySelector('.te-map-header').outerHTML = view.header('');
  top.replaceChildren(title);
  top.insertAdjacentHTML('beforeend', view.top);
  document.querySelector('.te-lower').innerHTML = view.lower;
  await document.fonts.ready;
  fitModelsHeader(top);
  return true;
}

export function verifyQuotaComparison() {
  const zh = document.documentElement.lang.startsWith('zh');
  const lower = document.querySelector('.te-lower');
  const head = lower.querySelector('.te-compare-head');
  const columns = [...lower.querySelectorAll('.te-comparison > div')];
  const dot = document.querySelector('[data-role=te-dot] svg.preview');
  const errors = [];
  const rect = node => node.getBoundingClientRect();
  // Allow one WebKit layout unit for independently rounded edges, never a whole pixel.
  const epsilon = 1 / 64;
  const textBounds = node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    return range.getBoundingClientRect();
  };
  const fits = node => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth;
  if (!head || head.querySelector('.te-badge')?.textContent !== (zh ? '预演 H' : 'Preview H') ||
      ![...head.children].every(fits)) errors.push('comparison heading');
  if (columns.length !== 3) errors.push('comparison columns');
  columns.forEach((column, index) => {
    const value = column.querySelector('[data-role=comparison-value]');
    const marker = column.querySelector('[data-role=comparison-now]');
    const caption = column.querySelector('small');
    const needle = column.querySelector('.te-bar .needle');
    if (value?.textContent !== ['±0%', '×1.0', '×1.0'][index] ||
        marker?.textContent !== (zh ? '当前 H' : 'now H') || !needle?.classList.contains('lit')) {
      errors.push('value or current marker ' + index);
      return;
    }
    const rows = [column.querySelector('span'), value, column.querySelector('.te-bar'), marker, caption];
    const names = ['label', 'value', 'bar', 'marker', 'caption'];
    const display = rect(lower), assigned = rect(column);
    let previous;
    rows.forEach((node, i) => {
      const box = rect(node);
      const bounds = node.matches('.te-bar') ? box : textBounds(node);
      const style = getComputedStyle(node);
      const failures = [];
      if (!bounds.width || !bounds.height) failures.push('empty bounds');
      if (bounds.left < assigned.left - epsilon || bounds.right > assigned.right + epsilon)
        failures.push('outside column');
      if (bounds.left < display.left - epsilon || bounds.right > display.right + epsilon ||
          bounds.top < display.top - epsilon || bounds.bottom > display.bottom + epsilon)
        failures.push('outside lower display');
      if (style.overflowX !== 'visible' &&
          (bounds.left < box.left - epsilon || bounds.right > box.right + epsilon))
        failures.push('clipped by element');
      if (previous && previous.bottom > bounds.top + epsilon) failures.push('overlaps ' + names[i - 1]);
      if (failures.length) {
        errors.push('column ' + index + ' ' + names[i] + ': ' + failures.join(', ') + ' ' +
          JSON.stringify({ display: style.display, client: [node.clientWidth, node.clientHeight],
            scroll: [node.scrollWidth, node.scrollHeight], box, bounds, previous, assigned, lower: display }));
      }
      previous = bounds;
    });
  });
  const labels = dot?.querySelectorAll('text[y="13"]');
  if (dot?.querySelectorAll('.cur').length !== 1 || labels?.length !== 2 ||
      labels[0].textContent !== (zh ? '预演' : 'Try') || labels[1].textContent !== (zh ? '当前 H' : 'now H') ||
      rect(labels[0]).right >= rect(labels[1]).left) errors.push('small display');
  return errors;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'models-score-scene') {
    process.stdout.write('return await (' + modelsScoreScene + ')({ data, state, locale, now, threeD });');
  } else if (process.argv[2] === 'quota-comparison-verifier') {
    process.stdout.write('(' + verifyQuotaComparison + ')()');
  } else if (process.argv[2] === 'quota-4205-labels') {
    process.stdout.write(JSON.stringify(quotaPictureLabels(process.argv[3])));
  } else {
    process.stdout.write(JSON.stringify(process.argv[2] === 'deck-tools' ? deckTools : process.argv[2] === 'count-tools' ? countTools :
      process.argv[2] === 'consent-tools' ? consentTools :
      process.argv[2] === 'unconfirmed-scenes' ? unconfirmedScenes : teEdgeFixture(process.argv[2], process.argv[3])));
  }
}
