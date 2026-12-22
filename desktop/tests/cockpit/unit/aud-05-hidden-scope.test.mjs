// AUD-05: the All view uses Go's "all" ranking only when Go left out exactly the subscriptions hidden here.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { assertChartOrder } from '../chart-order.mjs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const { setHiddenMembers } = await import('../../../cockpit/.tmp/compiled/src/members.js');
after(() => setHiddenMembers([]));

const now = Date.parse('2026-12-13T12:00:00Z'), at = '2026-12-13T10:00:00Z';
const SHOWN = 'a'.repeat(16), HIDDEN = 'b'.repeat(16), OTHER = 'c'.repeat(16);
const model = id => ({ id, name: id, recommended: 'high', efforts: [] });
const account = ref => ({ route: 'runtime', valueState: 'current', subscriptionRef: ref });
const row = { id: 'codex', surfaces: ['dock'], accounts: [account(SHOWN), account(HIDDEN)] };
const rows = [{ id: SHOWN, account: account(SHOWN) }];
// Go ranks B first; the visible rows alone know only A.
const data = applied => ({
  projection: { rows: [row] },
  subscriptions: [{ subscriptionRef: SHOWN }, { subscriptionRef: HIDDEN }],
  details: { publishedModels: [model('A'), model('B')], recentSessions: [], sessions: [],
    effortComparisons: { publicationId: 'p', ladders: [], truncated: false, ...(applied && { hiddenSubscriptions: applied }),
      today: [{ scope: 'all', otherModels: 0, models: [{ model: 'B', tokens: 9, current: null }, { model: 'A', tokens: 1, current: null }] }] } },
  history: { coverage: 'local-history', usage: { measure: 'total-tokens', today: { sessions: [],
    subscriptionProjects: [{ subscriptionRef: SHOWN, models: [{ model: 'A', tokens: 1, effort: 'high', lastObservedAt: at }] }] } } },
});
const keys = applied => modelKeys(data(applied), rows, 'today', now, true).map(key => key.model.id);
const fromGo = applied => assertChartOrder(keys(applied).map((id, pos) => ({ id, pos })), ['B', 'A'], "Go's all scope");

test('AUD-05 with nothing hidden the All view is the ranking of Go', () => {
  setHiddenMembers([]);
  fromGo(undefined);
  assert.deepEqual(keys([HIDDEN]), ['A'], 'a reply from before the subscription was shown again');
});

test('AUD-05 a hidden subscription keeps the ranking of Go once the reply names it', () => {
  setHiddenMembers([HIDDEN]);
  fromGo([HIDDEN]);
  assert.deepEqual(keys(undefined), ['A'], 'an older engine or an older reply counts the hidden one');
  assert.deepEqual(keys([HIDDEN, OTHER]), ['A'], 'the reply left out another one too');
});

test('AUD-05 a saved hidden subscription that is not in the reply changes nothing', () => {
  setHiddenMembers([HIDDEN, OTHER]);
  fromGo([HIDDEN]);
});
