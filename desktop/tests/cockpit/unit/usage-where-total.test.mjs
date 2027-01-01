// SPDX-License-Identifier: MIT
import test from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { session, whereData } from '../page-states-fixture.mjs';

linkCompiledStudy();
const { projectUsage } = await import('../../../cockpit/.tmp/compiled/src/display/usage.js');
const { projectWhere } = await import('../../../cockpit/.tmp/compiled/src/display/where.js');
const { quotaRows } = await import('../../../cockpit/.tmp/compiled/src/display/quota.js');

const now = new Date(2026, 11, 30, 12, 30).getTime();
const ranges = [['today', 'today'], ['7d', 'recent7d'], ['30d', 'recent30d']];
const tokens = total => ({ total, input: total / 2, output: total / 2, cacheRead: 0, cacheWrite: 0, complete: true });
const known = (base, percent) => ({ base, state: 'known', percent });

// One delivery. Each longer window adds an earlier session to the same account.
// A review lies inside the unassigned binding. Another 100 tokens belong to the account but have no session row.
function scene() {
  const data = whereData(ref => [session('1', 400, { ref }), session('2', 100, { ref: null })], { unbound: true });
  const rows = quotaRows(data, now).slice(0, 2);
  const [first, second] = rows;
  const { usage } = data.history;
  const today = usage.today;
  data.history.subscriptions = rows.map(row => ({ subscriptionRef: row.id, sources: [{ source: row.row.id }], usage: {} }));
  for (const [index, [, key]] of ranges.entries()) {
    const window = structuredClone(today);
    const [own, unknown] = window.bindings;
    const accountTotal = 500 + 500 * index;
    own.tokens = tokens(accountTotal);
    unknown.tokens = tokens(300);
    window.backgroundReview = { runs: 1, tokens: tokens(200), costState: 'unpriced', costUsd: null };
    const other = session('3', 200, { source: second.row.id, ref: second.id });
    window.sessions.push(other);
    window.bindings.push({ ...own, source: second.row.id, subscriptionRef: second.id, tokens: other.tokens });
    if (index) window.sessions.push(session('4', 500 * index, { ref: first.id, last: '2026-12-27T12:00:00Z' }));
    own.sessions = index ? 2 : 1;
    window.sessionCount = window.sessions.length;
    window.tokens = tokens(accountTotal + 500);
    for (const item of window.sessions) {
      const amount = item.tokens.total;
      item.tokenShares = item.subscriptionRef ? [
        known('all', Math.round(100 * amount / window.tokens.total)),
        known('subscription', Math.round(100 * amount / (item.subscriptionRef === first.id ? accountTotal : 200))),
      ] : [{ base: 'all', state: 'account-unknown' }];
    }
    window.subscriptionProjects = rows.map(row => ({
      subscriptionRef: row.id, sessionCount: row === first ? own.sessions : 1, projects: [], otherProjects: 0,
      models: [{ model: 'model-a', tokens: row === first ? accountTotal : 200 }],
    }));
    // The account summary is a separate reading. It cannot replace the ledger's denominator.
    data.history.subscriptions.forEach((sub, i) => {
      sub.usage[key] = { state: 'measured', unit: 'total', tokens: i ? 200 : accountTotal - 100 };
    });
    usage[key] = window;
  }
  return { data, rows };
}

function pages(data, rows, range, selected) {
  const scope = selected ? [selected] : rows;
  return {
    usage: projectUsage(data, scope, scope, selected, [], now, now, range, 'en', [], () => ''),
    where: projectWhere(data, rows, rows, selected, range, { locale: 'en', showProjectNames: true }, now, now),
  };
}

test('#4258 Usage and Where use the same pre-cap total for every range and scope', () => {
  const { data, rows } = scene();
  for (const [index, [range, key]] of ranges.entries()) {
    for (const selected of [undefined, ...rows]) {
      const { usage, where } = pages(data, rows, range, selected);
      const expected = selected ? (selected === rows[0] ? 500 + 500 * index : 200) : 1000 + 500 * index;
      assert.equal(usage.total.tokens, expected, range);
      assert.equal(usage.usageUnit, 'total');
      assert.equal(usage.incompleteTotal, false);
      for (const row of where.listedRows) {
        if (row.unknownAccount) continue;
        assert.equal(Number(row.share.figure), Math.round(100 * row.tokens / usage.total.tokens), key);
      }
      const own = usage.entries[0];
      assert.equal(own.share, 100 * own.value.tokens / expected);
      if (!selected) {
        assert.equal(usage.unbound.tokens, 300);
        assert.equal(own.value.tokens, expected - 500);
      }
    }
  }
});

test('#4258 an incomplete denominator hides every share in its scope, even with readings for all tools', () => {
  const { data, rows } = scene();
  const window = data.history.usage.today;
  window.tokens.complete = false;
  window.bindings[0].tokens.complete = false;
  for (const selected of [undefined, rows[0]]) {
    const { usage } = pages(data, rows, 'today', selected);
    assert.equal(usage.usageUnit, 'output');
    assert.equal(usage.incompleteTotal, true);
    assert.ok(usage.entries.every(entry => entry.share === null));
  }
  const { usage } = pages(data, rows, 'today', rows[1]);
  assert.equal(usage.incompleteTotal, false);
  assert.equal(usage.entries[0].share, 100);
});

test('#4258 a hidden member never leaks through the All denominator', () => {
  const { data, rows } = scene();
  const { usage } = pages(data, rows.slice(0, 1), 'today');
  assert.equal(usage.total.tokens, 800);
  assert.equal(usage.entries[0].share, null);
  assert.equal(usage.incompleteTotal, true);
});

test('#4258 an unavailable account summary cannot replace an engine session total', () => {
  const { data, rows } = scene();
  data.history.subscriptions[0].usage.today = { state: 'not-reported', unit: 'total', tokens: 0 };
  const { usage, where } = pages(data, rows, 'today');
  assert.equal(usage.total.tokens, 1000);
  assert.equal(usage.entries[0].value.tokens, 500);
  assert.equal(usage.entries[0].share, 50);
  assert.equal(where.listedRows[0].share.figure, '40');
});

test('#4258 a range with no complete total cannot make a share from complete rows alone', () => {
  const { data, rows } = scene();
  const window = data.history.usage.today;
  window.tokens.complete = false;
  for (const item of window.sessions) item.tokenShares[0] = { base: 'all', state: 'total-incomplete' };
  const { usage, where } = pages(data, rows, 'today');
  assert.equal(usage.incompleteTotal, true);
  assert.ok(usage.entries.every(entry => entry.share === null));
  assert.ok(where.listedRows.every(row => !row.share));
});

test('#4258 the engine’s client-v1.6 wire history supplies both pages across all ranges', () => {
  // Generated by TestClientV16PublicationPricesTheCockpitHistory.
  const history = JSON.parse(readFileSync(new URL('../../../../testdata/client-v1.6/cockpit-history.json', import.meta.url), 'utf8'));
  const rows = history.subscriptions.map(({ subscriptionRef: id }, index) => ({
    id, row: { id: index ? 'claude' : 'codex', name: { en: index ? 'Claude Code' : 'Codex' } },
    account: { subscriptionRef: id, plan: {} },
  }));
  const data = { history, subscriptions: rows.map(row => row.account) };
  for (const [range, key] of ranges) {
    const window = history.usage[key];
    for (const selected of [undefined, ...rows]) {
      const { usage, where } = pages(data, rows, range, selected);
      const expected = selected ? window.bindings.find(b => b.subscriptionRef === selected.id)?.tokens.total ?? 0 : window.tokens.total;
      assert.equal(usage.total.tokens, expected);
      assert.equal(usage.usageUnit, 'total');
      assert.equal(usage.entries.reduce((sum, row) => sum + (row.value?.tokens ?? 0), 0), expected);
      for (const row of where.listedRows) {
        const percent = 100 * row.tokens / expected;
        const figure = percent < 1 ? '<1' : String(Math.min(row.tokens === expected ? 100 : 99, Math.round(percent)));
        assert.equal(row.share.figure, figure);
      }
    }
  }
});

test('#4258 a separate positive account reading cannot add tokens absent from the engine bindings', () => {
  const { data, rows } = scene();
  data.history.usage.today.bindings.pop();
  data.history.usage.today.sessions.pop();
  data.history.usage.today.tokens = tokens(800);
  data.history.usage.today.sessions[0].tokenShares[0].percent = 50;
  const { usage } = pages(data, rows, 'today');
  assert.equal(usage.total.tokens, 800);
  assert.equal(usage.entries[1].value, undefined);
  assert.equal(usage.incompleteTotal, true);
  assert.equal(usage.entries[0].share, null);
});
