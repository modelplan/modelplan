// SPDX-License-Identifier: MIT
// CKP-05: Where tells a history that needs permission or cannot be read from one with no records.
// CKP-03: seven- and thirty-day figures kept past local midnight carry the day they were counted on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { createWherePage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/where.js');

const ref = '0000000000000011';
const row = { id: ref, account: { subscriptionRef: ref },
  row: { id: 'antigravity', name: { en: 'Antigravity', zh: 'Antigravity' } }, consent: false };
const counts = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
const session = { sessionRef: '00000000000000a1', source: 'antigravity', subscriptionRef: ref, title: 'Kept work',
  projectRef: 'p1', projectKind: 'repo', projectState: 'named', projectLabel: 'Shared workshop', model: null, effort: null,
  tokens: counts(9_000), firstObservedAt: '2026-11-04T10:00:00Z', lastObservedAt: '2026-11-04T11:00:00Z', running: false };
const project = { ref: 'p1', label: 'Shared workshop', kind: 'repo', tokens: counts(9_000), sessions: 1,
  firstObservedAt: '2026-11-04T10:00:00Z', lastObservedAt: '2026-11-04T11:00:00Z', subscriptionRefs: [ref] };
const filled = () => ({ sessions: [session], projects: [project], sessionCount: 1,
  subscriptionProjects: [{ subscriptionRef: ref, sessionCount: 1, projects: [project] }],
  otherSessions: { count: 0 }, otherProjects: { count: 0 } });
const records = (calculatedOn = '2026-11-04') => ({ calculatedOn, subscriptions: [{ subscriptionRef: ref }],
  history: { coverage: 'local-history', usage: { measure: 'total-tokens', today: filled(), recent7d: filled(), recent30d: filled() } } });
const unread = availability => ({ calculatedOn: '2026-11-04', subscriptions: [{ subscriptionRef: ref }],
  history: { coverage: 'unavailable', providerHistory: [{ tool: 'antigravity', availability }] } });

const sameDay = new Date(2026, 10, 4, 12).getTime();
const nextDay = new Date(2026, 10, 5, 0, 1).getTime();

function render(data, { locale = 'en', range = 'today', now = sameDay, selected = row, detected = [] } = {}) {
  const c = { glance: false, detected, screenPage: 2, appearance: { locale, showProjectNames: true },
    local: name => locale === 'en' ? name.en : name.zh, text: () => 'All' };
  return createWherePage().render(c, { model: { data }, appearance: c.appearance, rows: [row], visible: [row],
    models: [], selected: selected ?? undefined, range, now });
}

const words = {
  en: { offer: 'History not allowed yet', allow: 'Allow history…', nothing: /No sessions recorded|No projects recorded|Nothing recorded today/,
    today: 'Today', asOf: 'As of Nov 4', asOfFull: 'As of Nov 4, 2026', count: /\d sessions?/,
    heading: '7 days · 1 session · 1 project All idle · From the listed sessions',
    dated: ['7 days · 1 session listed · 1 project', 'All idle'], listed: 'From the listed sessions',
    notices: { consent_required: 'Allow local history in Settings', not_detected: 'Local history not found',
      not_supported_yet: 'Local history format is not supported', off: 'Local history is unavailable',
      denied: 'Local history is unavailable', privacy_blocked: 'Local history is unavailable',
      stale: 'Waiting for local history', partial: 'Local history is incomplete' } },
  'zh-CN': { offer: '尚未授权读取历史', allow: '允许读取历史…', nothing: /没有会话记录|没有项目记录|还没有今天的记录/,
    today: '今天', asOf: '截至 11月4日', asOfFull: '截至 2026年11月4日', count: /\d 个会话/,
    heading: '7天 1 个会话 · 1 个项目 都空闲 · 按列表中的会话统计',
    dated: ['7天 已列出 1 个会话 · 1 个项目', '都空闲'], listed: '按列表中的会话统计',
    notices: { consent_required: '请在设置中允许读取本地历史', not_detected: '没有找到本机历史',
      not_supported_yet: '本机历史的格式还读不了', off: '读不到本机历史', denied: '读不到本机历史', privacy_blocked: '读不到本机历史',
      stale: '正在读取本机历史', partial: '本机历史不完整' } },
};
const times = (text, part) => text.split(part).length - 1;

for (const [locale, expected] of Object.entries(words)) {
  test(`CKP-05 ${locale}: history that needs permission offers it instead of empty lists`, () => {
    const detected = [{ id: 'antigravity', name: 'Antigravity', detected: true, historyConsentPending: true }];
    const view = render(unread('consent_required'), { locale, detected });
    assert.match(view.lower, new RegExp(expected.offer));
    assert.match(view.lower, new RegExp(`data-act="history-consent">${expected.allow}`));
    assert.equal(view.top, '');
    assert.equal(view.labels, '');
    assert.doesNotMatch(render(unread('consent_required'), { locale, detected, selected: null }).lower, /history-consent/,
      'All has no single tool to allow');
  });

  test(`CKP-05 ${locale}: unavailable history says why in both lists and claims no count`, () => {
    for (const [availability, notice] of Object.entries(expected.notices)) {
      const view = render(unread(availability), { locale });
      assert.equal(times(view.top, `>${notice}<`), 1, `${availability}: sessions`);
      assert.equal(times(view.lower, `>${notice}<`), 1, `${availability}: projects`);
      assert.doesNotMatch(view.top + view.lower, expected.nothing, availability);
      assert.doesNotMatch(view.lower, expected.count, availability);
      assert.match(view.lower, new RegExp(`<h2>${expected.today} <small></small></h2>`), availability);
    }
  });

  test(`CKP-05 ${locale}: a notice over an empty covered history claims no count`, () => {
    for (const [availability, notice] of Object.entries(expected.notices)) {
      const data = records();
      data.history.usage.today = { sessions: [], projects: [], otherSessions: { count: 0 }, otherProjects: { count: 0 } };
      data.history.providerHistory = [{ tool: 'antigravity', availability }];
      const view = render(data, { locale });
      assert.equal(times(view.top, `>${notice}<`), 1, availability);
      assert.match(view.lower, new RegExp(`<h2>${expected.today} <small></small></h2>`), availability);
    }
  });

  test(`CKP-05 ${locale}: readable records stay listed while the history is partial`, () => {
    const data = records();
    data.history.providerHistory = [{ tool: 'antigravity', availability: 'partial' }];
    const view = render(data, { locale });
    assert.match(view.top, /Kept work/);
    assert.match(view.lower, /Shared workshop/);
    assert.match(view.lower, expected.count, 'listed records keep their count');
    assert.doesNotMatch(view.top + view.lower, new RegExp(expected.notices.partial));
  });

  test(`CKP-03 ${locale}: retained seven- and thirty-day figures carry their counted day`, () => {
    for (const range of ['7d', '30d']) {
      const current = render(records(), { locale, range });
      assert.doesNotMatch(current.lower, /te-where-retained/);
      assert.match(current.top, /data-reading-value="9000"/);
      const kept = render(records(), { locale, range, now: nextDay });
      assert.match(kept.top, /Kept work/);
      assert.match(kept.lower, /Shared workshop/);
      assert.match(kept.lower, new RegExp(`<span data-role="te-where-retained" title="${expected.asOfFull}">${expected.asOf}</span> · [^<]*</small></h2>`), range);
      assert.doesNotMatch(kept.top, /data-reading-value/, 'a retained number is not a new reading');
    }
  });

  test(`CKP-03 ${locale}: the dated subtotal counts the listed sessions in fewer words`, () => {
    const data = records();
    delete data.history.usage.recent7d.subscriptionProjects;
    // The conclusion, then the grey qualifiers at its right edge.
    const heading = view => view.lower.match(/<h2[^>]*>(.*?)<\/h2>/s)[1].replace(/<[^>]+>/g, '');
    assert.equal(heading(render(data, { locale, range: '7d' })), expected.heading);
    const kept = render(data, { locale, range: '7d', now: nextDay });
    // The date leads the grey part, so a long line cuts the activity and not the day.
    assert.equal(heading(kept), `${expected.dated[0]} ${expected.asOf} · ${expected.dated[1]}`);
    assert.match(kept.lower, new RegExp(`<h2 aria-description="${expected.listed}"`), 'the basis is still read out');
  });

  test(`CKP-03 ${locale}: figures with no counted day show no ranking or count`, () => {
    for (const range of ['7d', '30d']) {
      const view = render(records(null), { locale, range });
      assert.doesNotMatch(view.top + view.lower, /Kept work|Shared workshop|te-where-retained/, range);
      assert.doesNotMatch(view.lower, expected.count, range);
    }
  });
}
