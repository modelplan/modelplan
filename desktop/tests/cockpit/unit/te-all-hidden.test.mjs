// SPDX-License-Identifier: MIT
// CKP-02 (#2512) / ADR 0002: when every connected subscription is hidden, the TE surfaces say so and lead to restoring one.
// A truly empty catalogue keeps its "No subscriptions yet" state, word for word.
import assert from 'node:assert/strict';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { capture } from '../fixture.mjs';

linkCompiledStudy();
const { conclusions } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/quota.js');
const { createModelsPage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/models.js');
const { subscriptionPanel } = await import('../../../cockpit/.tmp/compiled/src/skins/te/subscriptions.js');
const { cockpitMembers, setHiddenMembers, setSeenSubscriptions } = await import('../../../cockpit/.tmp/compiled/src/members.js');

const COPY = {
  en: { hidden: 'All subscriptions are hidden', restore: 'Restore one in Subscriptions', button: 'Subscriptions',
    empty: 'No subscriptions yet', add: 'Add one in Subscriptions',
    panelHint: 'Restore one to show it again', panelAdd: 'Use Add… above to connect one' },
  'zh-CN': { hidden: '订阅已全部隐藏', restore: '在订阅管理里恢复显示', button: '订阅管理',
    empty: '还没有订阅', add: '在订阅管理里接入一家',
    panelHint: '恢复一个就会重新显示', panelAdd: '按右上「接入…」加一家' },
};
const now = Date.parse('2026-11-04T12:00:00Z');
const members = cockpitMembers(capture(), true).map(member => member.key);
const nothing = () => {
  const data = capture();
  data.projection.rows = []; data.subscriptions = [];
  return data;
};

/** The Deck's state after `refresh` found no row to show. */
const deck = (locale, data, extra = {}) => ({ preview: null, models: [], modelID: '', holdingDial: false, scope: 'all', rows: [],
  gap: null, tapeOffset: 0, note: '', appearance: { locale }, engineBusy: false, managedSubscriptions: true, model: { data, now }, ...extra });
const lower = c => conclusions(c, undefined, [], now, false);
const emptyHTML = words => `<h2>${words.empty}</h2><p class="te-muted">${words.add}</p><button type="button" data-primary data-act="subscriptions">${words.button}</button>`;
const hiddenHTML = words => `<h2 data-role="te-all-hidden">${words.hidden}</h2><p class="te-muted">${words.restore}</p><button type="button" data-primary data-act="subscriptions">${words.button}</button>`;

function hiding(ids, run) {
  setHiddenMembers(ids);
  try { run(); } finally { setHiddenMembers([]); setSeenSubscriptions(null); }
}

for (const [locale, words] of Object.entries(COPY)) {
  test(`${locale}: every connected subscription hidden shows the all-hidden state on the Deck, Glance and Models page`, () => {
    assert.ok(members.length > 0, 'the capture has connected subscriptions');
    hiding(members, () => {
      for (const managedSubscriptions of [true, false]) for (const glance of [false, true]) {
        assert.equal(lower(deck(locale, capture(), { managedSubscriptions, glance })), hiddenHTML(words));
      }
      // A busy engine does not turn known, hidden subscriptions back into a waiting line.
      assert.equal(lower(deck(locale, capture(), { engineBusy: true })), hiddenHTML(words));
      const c = deck(locale, capture());
      c.pages = { list: [{ render: () => ({ lower: lower(c) }) }] };
      c.detected = [];
      const page = createModelsPage().render({ ...c, scope: 'all', screenPage: 3, text: () => '', local: () => '' },
        { rows: [], selected: undefined, appearance: c.appearance, models: [] });
      assert.equal(page.lower, hiddenHTML(words));
    });
  });

  test(`${locale}: a truly empty catalogue is unchanged`, () => {
    // Also with an old hidden id left in the preferences: there is nothing it could restore.
    for (const ids of [[], members]) hiding(ids, () => {
      assert.equal(lower(deck(locale, nothing())), emptyHTML(words));
      assert.equal(lower(deck(locale, nothing(), { model: undefined })), emptyHTML(words));
    });
  });

  test(`${locale}: a hidden subscription that would not be shown anyway is not "all hidden"`, () => {
    // Never read on this Mac: restoring it would add no column (D474 decision 3).
    const data = capture();
    for (const row of data.projection.rows) for (const account of row.accounts) account.valueState = 'none';
    for (const group of data.subscriptions) for (const member of group.accounts) member.account.valueState = 'none';
    for (const row of data.projection.rows) for (const account of row.accounts) delete account.quotaDisplay;
    hiding(members, () => {
      setSeenSubscriptions([]);
      assert.equal(lower(deck(locale, data)), emptyHTML(words));
    });
  });

  test(`${locale}: the Subscriptions panel lists what is hidden with Restore instead of saying there is none`, () => {
    const tool = { id: members[0], tool: 'codex', name: 'Codex', plan: '', last: '', location: '', attached: true,
      dismissed: true, status: 'reading', routes: ['local'], actions: ['restore'] };
    const body = tools => subscriptionPanel(() => {}).render({ subscriptionTools: tools }, locale).body;
    const hidden = body([tool]);
    assert.ok(hidden.includes(`<h2>${words.hidden}</h2><small>${words.panelHint}</small>`));
    assert.doesNotMatch(hidden, /<details/, 'the hidden list is not folded away');
    assert.ok(!hidden.includes(words.empty) && !hidden.includes(words.panelAdd));
    assert.match(hidden, /data-sub-action="restore"/);
    for (const tools of [[], [{ ...tool, attached: false, status: 'not-found' }]]) {
      const empty = body(tools);
      assert.ok(empty.includes(`<b>${words.empty}</b><small>${words.panelAdd}</small>`));
      assert.ok(!empty.includes(words.hidden));
    }
  });
}
