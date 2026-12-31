// SPDX-License-Identifier: MIT
// CKP-02 (#2512) / ADR 0002: when every connected subscription is hidden, the TE surfaces say so and lead to restoring one.
// One rule for the Deck, Glance and Models page: something connected is hidden and nothing connected
// is visible. A truly empty catalogue keeps its "No subscriptions yet" state, word for word.
import assert from 'node:assert/strict';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { capture } from '../fixture.mjs';

linkCompiledStudy();
const { conclusions } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/quota.js');
const { createModelsPage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/models.js');
const { emptyState } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/empty.js');
const { cockpitMembers, setHiddenMembers, setSeenSubscriptions } = await import('../../../cockpit/.tmp/compiled/src/members.js');
const { quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');

const COPY = {
  en: { hidden: 'All subscriptions are hidden', restore: 'Restore one in Subscriptions', button: 'Subscriptions',
    empty: 'No subscriptions yet', add: 'Add one in Subscriptions',
    some: 'No quota to show', check: 'Some are hidden. Check Subscriptions' },
  'zh-CN': { hidden: '订阅已全部隐藏', restore: '在订阅管理里恢复显示', button: '订阅管理',
    empty: '还没有订阅', add: '在订阅管理里接入一家',
    some: '没有额度可以显示', check: '有订阅已隐藏，到订阅管理里查看' },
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
  gap: null, tapeOffset: 0, note: '', appearance: { locale }, engineBusy: false, managedSubscriptions: true, model: { data, now }, detected: [], ...extra });
const lower = c => conclusions(c, undefined, [], now, false);
const emptyHTML = words => `<h2>${words.empty}</h2><p class="te-muted">${words.add}</p><button type="button" data-primary data-act="subscriptions">${words.button}</button>`;
const hiddenHTML = words => `<h2 data-role="te-all-hidden">${words.hidden}</h2><p class="te-muted">${words.restore}</p><button type="button" data-primary data-act="subscriptions">${words.button}</button>`;
const someHTML = words => `<h2 data-role="te-some-hidden">${words.some}</h2><p class="te-muted">${words.check}</p><button type="button" data-primary data-act="subscriptions">${words.button}</button>`;
const noneHTML = words => `<h2 data-role="te-no-quota">${words.some}</h2><button type="button" data-primary data-act="subscriptions">${words.button}</button>`;
/** The lower half the Models page shows when it has no column. */
const models = c => {
  const view = { ...c, pages: { list: [{ render: () => ({ lower: lower(c) }) }] }, scope: 'all', screenPage: 3, text: () => '', local: () => '' };
  return createModelsPage().render(view, { rows: [], selected: undefined, appearance: c.appearance, models: [] }).lower;
};
/** P2-44: Glance and Quota draw a truly empty catalogue with the shared block in the upper glass; Models keeps its own. */
const saysNoSubscriptions = (c, words) => {
  assert.equal(lower(c), '');
  const above = emptyState(c);
  assert.ok(above.includes(`data-role="te-empty">${words.empty}</h2>`) && above.includes(words.add), above);
  assert.equal(models({ ...c, screenPage: 3 }), emptyHTML(words));
};
/** A second connected tool with no account yet, on the Settings surface only, as the engine sends a failed or undecided one. */
const accountless = (data, state, consent) => {
  data.projection.rows.push({ ...structuredClone(data.projection.rows[0]), id: 'claude', name: { en: 'Claude Code', zh: 'Claude Code' },
    state, consent, surfaces: ['menu', 'settings'], accounts: [] });
  return data;
};
const neverRead = () => {
  const data = capture();
  for (const account of [...data.projection.rows.flatMap(row => row.accounts),
    ...data.subscriptions.flatMap(group => group.accounts.map(member => member.account))]) {
    account.valueState = 'none'; delete account.quotaDisplay;
  }
  return data;
};
const failedAccount = () => {
  const data = capture(), row = structuredClone(data.projection.rows[0]);
  Object.assign(row, { id: 'claude', name: { en: 'Claude Code', zh: 'Claude Code' }, state: 'failed' });
  for (const account of row.accounts) Object.assign(account, { subscriptionRef: null, valueState: 'none', windows: [],
    quotaDisplay: [{ state: 'failed', available: false, payAsYouGo: false, readingUsable: false, order: '', cells: [{}, {}], windows: [] }] });
  data.projection.rows.push(row);
  return data;
};

// The three cases of the second design review, and the plain one. `verdict` is what every surface must say.
const CASES = [
  { name: 'one hidden with a reading, one visible that failed before any account', data: () => accountless(capture(), 'failed', 'allowed'),
    verdict: 'some' },
  { name: 'one hidden with a reading, one visible account that failed', data: failedAccount,
    verdict: 'some' },
  { name: 'one hidden with a reading, one visible row that waits for consent', data: () => accountless(capture(), 'needs_consent', 'unset'),
    verdict: 'some' },
  { name: 'one hidden with a reading, one detected tool that waits for consent', data: capture,
    detected: [{ id: 'claude', name: 'Claude Code', detected: true }], verdict: 'some' },
  { name: 'one hidden and never read', data: neverRead, seen: [], verdict: 'all' },
  { name: 'one hidden with a reading, also reported as detected', data: capture,
    detected: [{ id: 'codex', name: 'Codex', detected: true }], verdict: 'all' },
];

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
      saysNoSubscriptions(deck(locale, nothing()), words);
      saysNoSubscriptions(deck(locale, nothing(), { model: undefined }), words);
    });
  });

  test(`${locale}: connected subscriptions without information, none hidden, say there is no quota to show`, () => {
    const known = () => { const data = nothing(); data.projection.rows = [accountless(capture(), 'failed', 'allowed').projection.rows.at(-1)]; return data; };
    for (const data of [neverRead(), known()]) hiding([], () => {
      for (const glance of [false, true]) assert.equal(lower(deck(locale, data, { glance })), noneHTML(words));
      assert.equal(models(deck(locale, data)), noneHTML(words));
    });
    // A tool that is only found, or refused, is not connected.
    for (const consent of ['unset', 'denied']) hiding([], () => {
      const data = nothing(); data.projection.rows = [accountless(capture(), 'needs_consent', consent).projection.rows.at(-1)];
      saysNoSubscriptions(deck(locale, data), words);
    });
  });

  for (const { name, data, detected = [], seen = null, verdict } of CASES) {
    test(`${locale}: ${name} reads the same on the Deck, Glance and Models page`, () => {
      hiding(members, () => {
        setSeenSubscriptions(seen);
        assert.equal(quotaRows(data(), now, true).length, 0, 'the pages have no column');
        const expected = verdict === 'all' ? hiddenHTML(words) : someHTML(words);
        for (const glance of [false, true]) assert.equal(lower(deck(locale, data(), { glance, detected })), expected);
        assert.equal(models(deck(locale, data(), { detected })), expected);
      });
    });
  }
}

// #2693: Hide in Settings names an entry with no member key by its tool id.
test('a hidden tool id covers that tool\u2019s entry without an account and its numbered fallback accounts', () => {
  const failedOnly = () => { const data = accountless(nothing(), 'failed', 'allowed'); data.projection.rows = [data.projection.rows.at(-1)]; return data; };
  hiding(['claude'], () => {
    for (const managedSubscriptions of [true, false]) assert.equal(lower(deck('en', failedOnly(), { managedSubscriptions })), hiddenHTML(COPY.en));
    assert.equal(lower(deck('en', nothing(), { detected: [{ id: 'claude', name: 'Claude Code', detected: true }] })), hiddenHTML(COPY.en));
    // The same tool waiting for consent gets no column on an older host either.
    assert.equal(quotaRows(accountless(nothing(), 'needs_consent', 'unset'), now, false).length, 0);
  });
  // Two accounts share one unverified route, so their keys are numbered and the window hides them by tool.
  const unbound = () => {
    const data = capture(), row = data.projection.rows[0];
    data.projection.rows = [row]; data.subscriptions = [];
    row.accounts = [0, 1].map(() => ({ ...structuredClone(row.accounts[0]), subscriptionRef: null }));
    return data;
  };
  hiding([unbound().projection.rows[0].id], () => {
    assert.equal(cockpitMembers(unbound()).length, 0);
    assert.equal(lower(deck('en', unbound())), hiddenHTML(COPY.en));
  });
});

test('a hidden tool id does not hide a subscription with its own key', () => {
  const tool = capture().projection.rows[0].id;
  hiding([tool], () => {
    assert.deepEqual(cockpitMembers(capture()).map(member => member.key), members);
    assert.equal(lower(deck('en', capture())), noneHTML(COPY.en), 'nothing counts as hidden');
  });
});
