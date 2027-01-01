// SPDX-License-Identifier: MIT
// #2512 CKP-04, CKP-07, CKP-08: measured usage is never written as no record, and a retained figure says its day.
import test from 'node:test';
import assert from 'node:assert/strict';
import { teCopy } from '../../../cockpit/.tmp/compiled/src/strings/te/common.js';
import { teUsageWords } from '../../../cockpit/.tmp/compiled/src/strings/te/usage.js';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
globalThis.document ??= { documentElement: {}, createElement: () => ({ getContext: () => null }) };
const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
const { observe } = await import('../../../cockpit/.tmp/compiled/src/skins/te/page.js');
const { unread } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/empty.js');
const { projectReminders } = await import('../../../cockpit/.tmp/compiled/src/display/reminders.js');
const { remindersHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/reminders.js');

const now = new Date(2026, 11, 17, 12).getTime();
const yesterday = new Date(2026, 11, 16, 23).getTime();
const ref = '0000000000000011';
const row = { id: ref, account: { subscriptionRef: ref, plan: {} },
  row: { id: 'codex', name: { en: 'Codex', zh: 'Codex' } }, stale: false, failed: false, consent: false };
const measured = (tokens, estimatedUsd) => {
  const value = { state: 'measured', tokens, unit: 'total', ...(estimatedUsd === undefined ? {} : { estimatedUsd }) };
  return { today: value, recent7d: value, recent30d: value };
};
const notReported = (() => {
  const value = { state: 'not-reported', tokens: 0, unit: 'total' };
  return { today: value, recent7d: value, recent30d: value };
})();
const window = bindings => ({ bindings, sessions: [], projects: [], subscriptionProjects: [],
  otherSessions: { count: 0 }, otherProjects: { count: 0 } });
const data = ({ usage, models = [], daily = [], windows } = {}) => ({
  subscriptions: [{ subscriptionRef: ref }],
  history: { coverage: 'local-history',
    subscriptions: [{ subscriptionRef: ref, sources: [{ source: 'codex' }], usage }],
    daily: [], hourly: [],
    cost: { basis: 'api-list-price', currency: 'USD', daily, hourly: [],
      models: { today: models, recent7d: models, recent30d: models } },
    ...(windows ? { usage: { measure: 'total-tokens', today: windows, recent7d: windows, recent30d: windows } } : {}) },
});
const render = (input, { selected, range = '30d', locale = 'en', delivered = now } = {}) =>
  usageHTML(input, [row], [row], selected, [], now, delivered, range, locale, () => '', () => '', () => '');
const reading = (range, tokens) => new RegExp(`data-reading="usage:${range}:${ref}"\\s+data-reading-value="${tokens}"`);
// The sentences come from the string table, so a change of wording there is not a failure here.
const words = Object.fromEntries(Object.entries(teUsageWords).map(([locale, table]) => [locale,
  { none: table.empty, noRecord: table.noRecord, noTime: table.noTimeBreakdown }]));

for (const [locale, word] of Object.entries(words)) {
  test('CKP-04: a measured zero total is a reading, not a missing record, with or without session bindings: ' + locale, () => {
    for (const windows of [undefined, window([])]) for (const range of ['today', '7d', '30d']) {
      const input = data({ usage: measured(0), windows });
      const all = render(input, { range, locale });
      assert.match(all.top, reading(range, 0));
      assert.ok(!all.top.includes(word.noRecord), all.top);
      for (const view of [all, render(input, { range, locale, selected: row })]) {
        assert.match(view.lower, /<h2>[^<]* 0 tokens? <small>/);
        assert.ok(view.lower.includes('te-usage-bars'), view.lower);
        assert.ok(!view.lower.includes(word.noTime), view.lower);
        // No hour or day that has passed says "no record" under a measured zero.
        assert.doesNotMatch(view.lower, new RegExp(`data-future="false"\\s+data-height="0" title="[^"]*${word.none}`));
        assert.ok(!view.lower.includes(`<p class="te-muted">${word.none}</p>`), view.lower);
      }
    }
  });

  test('CKP-04: a measured total stands when its time buckets are unavailable: ' + locale, () => {
    const input = data({ usage: measured(5_000_000, 2),
      models: [{ model: 'model-a', source: 'codex', pricedTokens: 3_000_000, unpricedTokens: 0, estimatedUsd: 1.5 }] });
    const all = render(input, { locale });
    assert.match(all.top, reading('30d', 5_000_000));
    assert.match(all.lower, /<h2>[^<]* 5M tokens? <small>≈\$2/);
    assert.ok(all.lower.includes(word.noTime), all.lower);
    const one = render(input, { locale, selected: row });
    assert.match(one.top, /model-a/);
    assert.match(one.lower, /<h2>[^<]* 5M tokens? <small>/);
    assert.ok(one.lower.includes(word.noTime), one.lower);
    assert.ok(!one.lower.includes('te-usage-bars'), 'an all-empty chart would read as no use');
    // Buckets that hold only part of the range do not replace the measured total, and are not drawn as if they were it.
    const buckets = tokens => {
      const part = at => [{ at, source: 'codex', pricedTokens: tokens, unpricedTokens: 0, estimatedUsd: 0.5 }];
      input.history.cost.daily = part('2026-12-17');
      input.history.cost.hourly = part(new Date(2026, 11, 17, 9).toISOString());
    };
    buckets(1_000_000);
    for (const range of ['today', '7d', '30d']) for (const selected of [undefined, row]) {
      const view = render(input, { range, locale, selected });
      if (!selected) {
        assert.match(view.top, reading(range, 5_000_000));
        assert.ok(!view.top.includes('te-usage-trend'), 'the row draws no chart of 1M beside its 5M: ' + range);
      }
      assert.match(view.lower, /<h2>[^<]* 5M tokens? <small>/);
      assert.ok(!view.lower.includes('te-usage-bar'), view.lower);
      assert.doesNotMatch(view.lower, / 0 tokens?"/);
      assert.ok(view.lower.includes(`<p class="te-muted">${word.noTime}</p>`), view.lower);
    }
    buckets(5_000_000);
    for (const range of ['today', '7d', '30d']) for (const selected of [undefined, row]) {
      const view = render(input, { range, locale, selected });
      assert.ok(view.lower.includes('te-usage-bars'), view.lower);
      assert.ok(!view.lower.includes(word.noTime), view.lower);
      if (!selected) assert.ok(view.top.includes('te-usage-trend'), 'a complete breakdown keeps the row chart: ' + range);
    }
  });

  test('CKP-04: listed model consumption is never beside "no recorded usage": ' + locale, () => {
    // An older engine: model totals, empty buckets and no per-subscription measurement.
    const input = data({ models: [{ model: 'model-a', source: 'codex', pricedTokens: 3_000_000, unpricedTokens: 0, estimatedUsd: 1.5 }] });
    const one = render(input, { locale, selected: row });
    assert.match(one.top, /model-a/);
    assert.ok(!one.lower.includes(word.none), one.lower);
    assert.ok(one.lower.includes(word.noTime), one.lower);
  });

  test('CKP-04: a zero beside unlinked use of the account’s own source is an unknown share, not a reading: ' + locale, () => {
    const unlinked = (source, total) => window([{ source, subscriptionRef: null, state: 'unbound', reason: 'two_accounts', sessions: 1,
      tokens: { total, output: 0, complete: true }, costUsd: null, pricedTokens: 0 }]);
    for (const range of ['today', '7d', '30d']) {
      const view = render(data({ usage: measured(0), windows: unlinked('codex', 9300) }), { range, locale });
      assert.ok(view.top.includes(word.noRecord), view.top);
      assert.doesNotMatch(view.top, new RegExp(`data-reading="usage:${range}:${ref}"`));
      assert.match(view.top, new RegExp(`data-reading="usage:${range}:unbound:codex"\\s+data-reading-value="9300"`));
      // Another source's unlinked use, or an unlinked session that used nothing, leaves the zero known.
      for (const windows of [unlinked('zcode', 9300), unlinked('codex', 0)])
        assert.match(render(data({ usage: measured(0), windows }), { range, locale }).top, reading(range, 0));
    }
  });

  test('CKP-04: an explicit not-reported total does not become a measured zero: ' + locale, () => {
    const all = render(data({ usage: notReported }), { locale });
    assert.ok(all.top.includes(word.noRecord), all.top);
    assert.ok(all.lower.includes(word.none), all.lower);
  });
}

for (const [locale, asOf, full] of [['en', 'As of Dec 16', 'As of Dec 16, 2026'], ['zh-CN', '截至 12月16日', '截至 2026年12月16日']]) {
  test('CKP-07: retained 7- and 30-day totals that are all unassigned keep their date: ' + locale, () => {
    const unassigned = { source: 'zcode', subscriptionRef: null, state: 'unbound', reason: 'imported', sessions: 1,
      tokens: { total: 8000, output: 1000, complete: true }, costUsd: null, pricedTokens: 0 };
    const input = data({ windows: window([unassigned]) });
    for (const range of ['7d', '30d']) {
      const view = render(input, { range, locale, delivered: yesterday });
      assert.match(view.top, new RegExp(`data-reading="usage:${range}:unbound:zcode"`));
      assert.ok(view.lower.includes(`<span data-role="te-usage-retained" title="${full}">${asOf}</span>`), view.lower);
      assert.ok(!render(input, { range, locale }).lower.includes('te-usage-retained'), 'today’s delivery needs no date');
    }
  });

  test('CKP-07: a retained model list without a total keeps its date: ' + locale, () => {
    const input = data({ models: [{ model: 'model-a', source: 'codex', pricedTokens: 3000, unpricedTokens: 0, estimatedUsd: 1 }] });
    const view = render(input, { range: '7d', locale, delivered: yesterday, selected: row });
    assert.match(view.top, /model-a/);
    assert.ok(view.lower.includes(`<span data-role="te-usage-retained" title="${full}">${asOf}</span>`), view.lower);
  });
}

const context = locale => ({
  rows: [],
  appearance: { locale }, text: key => teCopy[locale][key], local: value => value[locale === 'en' ? 'en' : 'zh'],
  shortTime: () => '09:00', since: () => '30m',
});
const days = [[new Date(2026, 11, 17, 9), 'today'], [new Date(2026, 11, 16, 9), 'yesterday'], [new Date(2026, 11, 14, 9), 'earlier']];

test('CKP-08: only a narrow row shortens a failed reading, whatever its age', () => {
  for (const [locale, narrow, wide] of [
    ['en', ["Can't read · 09:00", "Can't read · yday", "Can't read · 12/14"], ["Can't read · last read 09:00", "Can't read · last read yesterday", "Can't read · last read 12/14"]],
    ['zh-CN', ['读不到 · 09:00', '读不到 · 昨天', '读不到 · 12/14'], ['读不到 · 上次成功 09:00', '读不到 · 上次成功 昨天', '读不到 · 上次成功 12/14']],
  ]) for (const [index, [at]] of days.entries()) {
    const failed = { observed: at.getTime(), stale: true, failed: true };
    assert.equal(observe(context(locale), failed, now, true), narrow[index], locale);
    assert.equal(observe(context(locale), failed, now), wide[index], locale);
  }
});

for (const [locale, stale, success, last, labels] of [
  ['en', 'Last ', 'Last successful read ', 'last ok ', { today: '09:00', yesterday: 'yesterday', earlier: '12/14' }],
  ['zh-CN', '上次 ', '上次成功 ', '上次成功 ', { today: '09:00', yesterday: '昨天', earlier: '12/14' }],
]) {
  test('CKP-08: a retained reading says its calendar day: ' + locale, () => {
    for (const [at, day] of days) {
      const observed = at.getTime();
      assert.equal(observe(context(locale), { observed, stale: true, failed: false }, now), stale + labels[day]);
    }
  });

  test('CKP-08: a failed read dates its last successful reading: ' + locale, () => {
    for (const [at, day] of days) {
      const observed = at.getTime();
      const selected = { observed, failed: true, stale: true, windows: [], display: {}, account: { lastFailure: { code: 'network', text: { en: "Can't reach the service", zh: '连不上服务' } } }, row: { reason: {} } };
      assert.ok(unread(context(locale), selected, now).includes(`<small>${last}${labels[day]}</small>`), day);
      const item = { level: 'grey', kind: 'read', text: { en: 'Codex', zh: 'Codex' },
        readFailure: { cause: 'causeNetwork', lastSuccessfulAt: observed } };
      const c = context(locale);
      const reminders = projectReminders([item], c.rows, now, locale, c.shortTime);
      const list = remindersHTML(c, { reminders, unreadCount: 0, unreadLabel: '' }, now, []);
      assert.ok(list.includes(`<small>${success}${labels[day]}</small>`), list);
    }
  });
}
