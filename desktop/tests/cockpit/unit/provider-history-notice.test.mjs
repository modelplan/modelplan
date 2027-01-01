// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { localCountWindows, providerHistoryNotice } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage-data.js');
const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
const { createModelsPage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/models.js');
const { whereHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/where.js');

test('selected provider local history explains empty usage independently of quota', () => {
  const selected = { id: 'fixture', row: { id: 'antigravity', name: { en: 'Antigravity', zh: 'Antigravity' } }, consent: false };
  const now = Date.parse('2026-12-18T12:00:00Z');
  for (const [availability, message] of Object.entries({
    consent_required: 'Allow local history in Settings',
    not_detected: 'Local history not found',
    not_supported_yet: 'Local history format is not supported',
  })) {
    const data = { subscriptions: [], history: { coverage: 'unavailable', providerHistory: [{ tool: 'antigravity', availability }] } };
    const usage = usageHTML(data, [selected], [selected], selected, [], now, now, '30d', 'en', () => '', () => '', () => '');
    assert.match(usage.lower, availability === 'consent_required' ? /Needs your permission/ : new RegExp(message));
    const models = createModelsPage().render({ screenPage: 3, detected: [], local: name => name.en }, {
      model: { data }, appearance: { locale: 'en' }, rows: [selected], selected, models: [], preview: null,
    });
    assert.match(models.top, new RegExp(message));
    assert.equal(providerHistoryNotice(data, selected, 'en'), message);
    assert.equal(providerHistoryNotice(data, { row: { id: 'codex' } }, 'en'), undefined);
    assert.equal(providerHistoryNotice(data, undefined, 'en'), undefined);
  }
});

test('local count windows exclude unsupported coverage, availability and measures', () => {
  const subscriptionRef = '0123456789abcdef';
  const row = { id: subscriptionRef, consent: false, account: { subscriptionRef } };
  const data = { subscriptions: [{ subscriptionRef }], history: { coverage: 'local-history', localCounts: [] } };
  const window = { measure: 'reader-total', tokens: 42, models: [] };
  const source = { source: 'kimi', subscriptionRef, availability: 'ok', today: window };
  const partial = { ...source, availability: 'partial' };
  data.history.localCounts = [
    source,
    partial,
    { ...source, availability: 'synthetic' },
    { ...source, today: { ...window, measure: 'synthetic' } },
  ];

  assert.deepEqual(localCountWindows(data, [row], row, 'today'), [
    { source, window },
    { source: partial, window },
  ]);
  assert.deepEqual(localCountWindows({
    ...data, history: { ...data.history, coverage: 'unavailable' },
  }, [row], row, 'today'), []);
});

test('TE Usage gives an unbound count one row under its tool, whatever its model names', () => {
  const window = { measure: 'reader-total', tokens: 42,
    models: [{ model: 'synthetic-model', tokens: 37 }, { model: 'unknown', tokens: 5 }] };
  const source = { source: 'kimi', subscriptionRef: null, availability: 'ok', today: window };
  const data = { subscriptions: [], history: { coverage: 'local-history', subscriptions: [], localCounts: [source] } };
  const now = Date.parse('2026-12-18T12:00:00Z');
  const render = () => usageHTML(data, [], [], undefined, [], now, now, 'today', 'en', () => '', () => '', () => '').top;

  // One row for the tool, holding the window's total: no model name, readable or not.
  for (const models of [window.models, [{ model: 'unknown', tokens: 42 }]]) {
    window.models = models;
    assert.match(render(), />Kimi Code</);
    assert.match(render(), /data-reading-value="42"/);
    assert.doesNotMatch(render(), />unknown<|synthetic-model/);
  }
});

test('TE Where shows the local count notice the way it shows other session notices', () => {
  const window = { measure: 'reader-total', tokens: 42, models: [] };
  const now = Date.parse('2026-12-18T12:00:00Z');
  const session = index => ({ sessionRef: 'session-' + index, subscriptionRef: null, source: 'synthetic', model: null,
    effort: null, projectKind: 'none', projectRef: null, projectLabel: null, projectState: 'none', title: null, running: false,
    firstObservedAt: new Date(now - 120_000).toISOString(), lastObservedAt: new Date(now - 60_000).toISOString(),
    tokens: { total: 10 } });
  const render = count => {
    const usage = { sessions: Array.from({ length: count }, (_, index) => session(index)), projects: [], bindings: [],
      otherSessions: { count: 0 }, otherProjects: { count: 0 } };
    const data = { subscriptions: [], history: { coverage: 'local-history', subscriptions: [],
      usage: { measure: 'total-tokens', today: usage },
      localCounts: [{ source: 'kimi', subscriptionRef: null, availability: 'ok', today: window }] } };
    return whereHTML(data, [], [], undefined, 'today', { locale: 'en', showProjectNames: false }, now, now, () => '').top;
  };
  const notice = 'Local counts cannot be linked';

  assert.match(render(1), new RegExp('<p class="te-muted">' + notice));
  assert.doesNotMatch(render(1), /te-where-foot/);
  // A full list states it on its own line below the projects, never in the floating foot.
  assert.doesNotMatch(render(4), /te-where-more/);
});

test('TE Where names local counts beside a history notice, and none without the day they were counted on', () => {
  const now = Date.parse('2026-12-18T12:00:00Z'), ref = '0123456789abcdef';
  const row = { id: ref, consent: false, account: { subscriptionRef: ref }, row: { id: 'antigravity', name: { en: 'Antigravity', zh: 'Antigravity' } } };
  const window = { measure: 'reader-total', tokens: 42, models: [] };
  const render = (availability, range, deliveredAt) => whereHTML({ subscriptions: [{ subscriptionRef: ref }], history: { coverage: 'local-history', subscriptions: [],
    providerHistory: [{ tool: 'antigravity', availability }],
    localCounts: [{ source: 'antigravity', subscriptionRef: ref, availability: 'partial', today: window, recent7d: window }] } },
  [row], [row], row, range, { locale: 'en', showProjectNames: false }, now, deliveredAt, () => '').top;
  assert.match(render('partial', 'today', now), /Local history is incomplete · Local counts cannot be linked/);
  assert.match(render('ok', 'today', now), /te-where-empty">Local counts cannot be linked/);
  assert.match(render('ok', '7d', now - 86_400_000), /Local counts cannot be linked/, 'a longer range stays under its known day');
  assert.doesNotMatch(render('ok', '7d', NaN), /Local counts/);
});

test('a model seen only in local counts is a used model on the comparison page, never an unused one', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows, modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const now = Date.parse('2026-11-04T12:00:00Z');
  for (const ranked of [true, false]) {
    const data = engineProviders()['codex-comparison'].display;
    const rows = quotaRows(data, now);
    const [first] = data.details.publishedModels;
    data.details.publishedModels.push({ ...first, id: 'fixture-counted' }, { ...first, id: 'fixture-idle' });
    data.details.subscriptions[0].reportedModels = data.details.publishedModels.map(model => model.id);
    if (!ranked) delete data.details.effortComparisons;
    const window = { measure: 'reader-total', tokens: 42, models: [{ model: 'fixture-counted', tokens: 42 }] };
    data.history = { ...data.history, coverage: 'local-history',
      localCounts: [{ source: 'kimi', subscriptionRef: rows[0].id, availability: 'ok', today: window }] };
    for (const all of [true, false]) {
      const keys = modelKeys(data, rows, 'today', now, all, true, true);
      const entries = id => keys.filter(key => key.model.id === id).map(key => !!key.unused);
      assert.deepEqual(entries('fixture-counted'), [false], `ranked=${ranked} all=${all}`);
      assert.deepEqual(entries('fixture-idle'), [true], `ranked=${ranked} all=${all}`);
    }
  }
});

test('D391 All keeps subscription-free Qwen counts alongside Codex, except for hidden or forgotten sources', async t => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows, modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { setHiddenMembers } = await import('../../../cockpit/.tmp/compiled/src/members.js');
  const now = Date.parse('2026-11-04T12:00:00Z');
  const data = engineProviders()['codex-comparison'].display;
  const reader = engineProviders()['qwen-local-counts'].display;
  const [source] = reader.history.localCounts;
  const [model] = reader.details.publication.models;
  data.projection.rows.push(...reader.projection.rows);
  data.details.publishedModels.push(model);
  data.history = reader.history;
  const rows = quotaRows(data, now);
  const ids = all => modelKeys(data, rows, 'today', now, all).map(key => key.model.id);
  const codex = ids(false);
  assert.ok(codex.length);
  assert.deepEqual(ids(true), [...codex, model.id]);

  t.after(() => setHiddenMembers([]));
  setHiddenMembers([source.source]);
  assert.deepEqual(ids(true), codex);
  setHiddenMembers([]);
  data.history.localCounts = [{ ...source, subscriptionRef: 'fedcba9876543210' }];
  assert.deepEqual(ids(true), codex);
});

test('a local count with a full model list marks no model as unused', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows, modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const now = Date.parse('2026-11-04T12:00:00Z');
  for (const [length, ranked] of [[63, true], [64, true], [64, false]]) {
    const data = engineProviders()['codex-comparison'].display;
    const rows = quotaRows(data, now);
    const [first] = data.details.publishedModels;
    data.details.publishedModels.push({ ...first, id: 'fixture-left-out' });
    data.details.subscriptions[0].reportedModels = data.details.publishedModels.map(model => model.id);
    if (!ranked) delete data.details.effortComparisons;
    const models = Array.from({ length }, (_, i) => ({ model: 'counted-' + i, tokens: 1 }));
    data.history = { ...data.history, coverage: 'local-history', localCounts: [{ source: 'kimi', subscriptionRef: rows[0].id,
      availability: 'ok', today: { measure: 'reader-total', tokens: length, models } }] };
    for (const all of [true, false]) {
      const unused = modelKeys(data, rows, 'today', now, all, true, true).filter(key => key.unused).map(key => key.model.id);
      assert.equal(unused.includes('fixture-left-out'), length < 64, `length=${length} ranked=${ranked} all=${all}`);
    }
  }
});

test('TE Quota shows the local count, labelled as observed and outside the shares', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { renderHomeUsage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-home-usage.js');
  const now = Date.parse('2026-11-04T12:00:00Z');
  const data = engineProviders()['kimi-local-counts'].display;
  const [row] = quotaRows(data, now);
  const other = { ...row, id: 'fedcba9876543210', account: { ...row.account, subscriptionRef: 'fedcba9876543210' } };
  data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef: other.id });
  const measured = { state: 'measured', tokens: 500, unit: 'total' };
  data.history.subscriptions.push({ subscriptionRef: other.id, sources: [], usage: { today: measured, recent7d: measured, recent30d: measured } });
  // A second measured subscription: the share of only one is not drawn (#3192).
  const third = { ...row, id: '00ff00ff00ff00ff', account: { ...row.account, subscriptionRef: '00ff00ff00ff00ff' } };
  data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef: third.id });
  data.history.subscriptions.push({ subscriptionRef: third.id, sources: [], usage: { today: measured, recent7d: measured, recent30d: measured } });
  const rows = [row, other, third];
  const home = (currentDay, locale = 'en') => renderHomeUsage({ appearance: { locale }, range: 'today', rows, models: [],
    model: { data }, text: key => key }, currentDay, now);

  const cell = home(true).column(row);
  assert.match(cell, /9\.3 <sup>K tokens<\/sup>/);
  assert.match(cell, /title="9\.3 K input \+ output tokens · Observed locally"/);
  assert.match(cell, /te-home-line-two">Observed locally</);
  assert.doesNotMatch(home(true).detailRows(row).join(''), /%/);
  // The same two readings give 50% of measured usage in both ranges.
  const shares = (en, zh) => {
    for (const [locale, wording] of [['en', en], ['zh-CN', zh]]) {
      for (const detail of home(true, locale).detailRows(other)) assert.match(detail, wording);
    }
  };
  const partialShares = () => shares(/50% of measured usage/, /占已统计用量的 50%/);
  partialShares();
  const fourth = 'abcdefabcdefabcd';
  data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef: fourth });
  rows.push({ ...row, id: fourth, account: { ...row.account, subscriptionRef: fourth } });
  partialShares();
  const unassigned = { source: row.row.id, subscriptionRef: null, state: 'unbound', sessions: 1, tokens: { total: 0, output: 0, complete: true } };
  const window = { bindings: [unassigned] };
  data.history.usage = { today: window, recent7d: window };
  partialShares();
  rows.pop();
  data.subscriptions.pop();
  delete data.history.usage;
  data.history.localCounts = [];
  partialShares();
  assert.match(home(true).column(row), /No record/);
  const zero = { ...measured, tokens: 0 };
  data.history.subscriptions.push({ subscriptionRef: row.id, sources: [], usage: { today: zero, recent7d: zero, recent30d: zero } });
  data.history.usage = { today: window, recent7d: window };
  assert.match(home(true).column(row), /Unassigned history/);
  partialShares();
  // Only the week has unassigned tokens. Today's empty binding is harmless.
  const empty = { ...unassigned, sessions: 0 };
  const unlisted = { ...unassigned, source: 'codex' };
  data.history.usage.today = { bindings: [empty, unlisted] };
  data.history.usage.recent7d = { bindings: [{ ...empty, tokens: { ...empty.tokens, total: 42 } }] };
  const [today, week] = home(true).detailRows(other);
  assert.match(today, /50% of all subscriptions/);
  assert.match(week, /50% of measured usage/);
  data.history.usage.today = { bindings: [{ ...empty, tokens: { ...empty.tokens, output: 42 } }] };
  partialShares();
  data.history.subscriptions.pop();
  delete data.history.usage;
  // The only measured subscription has no share to draw.
  rows.splice(2);
  assert.doesNotMatch(home(true).detailRows(other).join(''), /%/);
  rows.splice(0, 1, third);
  // #3775: not listed is not gone. The subscription with no record is still delivered, until the delivery drops it.
  partialShares();
  data.projection.rows[0].accounts = [];
  shares(/50% of all subscriptions/, /占全部订阅的 50%/);
});

// #3775: the subscriptions as the engine delivers them, each with the same measured reading. `rows` is what the Deck
// lists once the last of them is hidden; `shares` checks the Today and 7 days rows of the first in both languages.
async function shareScene(t, tools) {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { renderHomeUsage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-home-usage.js');
  const { setHiddenMembers } = await import('../../../cockpit/.tmp/compiled/src/members.js');
  const now = Date.parse('2026-11-04T12:00:00Z');
  const data = engineProviders()['kimi-local-counts'].display;
  const [tool] = data.projection.rows;
  const [account] = tool.accounts;
  const refs = ['0123456789abcdef', 'fedcba9876543210', '00ff00ff00ff00ff'].slice(0, tools.length);
  const measured = { state: 'measured', tokens: 500, unit: 'total' };
  data.projection.rows = [...new Set(tools)].map(id => ({ ...tool, id,
    accounts: refs.filter((_, index) => tools[index] === id).map(subscriptionRef => ({ ...account, subscriptionRef })) }));
  data.subscriptions = refs.map(subscriptionRef => ({ ...data.subscriptions[0], subscriptionRef }));
  data.history.localCounts = [];
  data.history.subscriptions = refs.map(subscriptionRef => ({ subscriptionRef, sources: [],
    usage: { today: measured, recent7d: measured, recent30d: measured } }));
  t.after(() => setHiddenMembers([]));
  const rows = (hidden = []) => {
    setHiddenMembers(hidden);
    return quotaRows(data, now);
  };
  const shares = (listed, today, week = today) => {
    for (const locale of ['en', 'zh-CN']) {
      const details = renderHomeUsage({ appearance: { locale }, range: 'today', rows: listed, models: [], model: { data },
        text: key => key }, true, now).detailRows(listed[0]);
      for (const [index, expected] of [today, week].entries()) {
        const [percent, complete] = expected;
        const words = locale === 'en' ? `${percent}% of ${complete ? 'all subscriptions' : 'measured usage'}` :
          `占${complete ? '全部订阅的' : '已统计用量的'} ${percent}%`;
        assert.ok(details[index].includes(words), `${locale} ${index ? '7d' : 'today'}: ${words} in ${details[index]}`);
      }
    }
  };
  return { data, refs, rows, shares };
}

test('#3775 a hidden subscription stays in the total the share is of', async t => {
  const { data, refs, rows, shares } = await shareScene(t, ['kimi', 'kimi', 'codex']);
  shares(rows(), [33, true]);
  const listed = rows([refs[2]]);
  assert.deepEqual(listed.map(row => row.id), refs.slice(0, 2));
  shares(listed, [33, true]);
  // Unassigned history of the hidden subscription's tool is missing from the total too.
  const unassigned = { source: 'codex', subscriptionRef: null, state: 'unbound', sessions: 1, tokens: { total: 42, output: 0, complete: true } };
  data.history.usage = { today: { bindings: [unassigned] } };
  shares(listed, [33, false], [33, true]);
  delete data.history.usage;
  // Without a measured reading the hidden one is not in the total: neither a local count nor no record at all.
  const hidden = data.history.subscriptions.pop();
  shares(listed, [50, false]);
  const window = { measure: 'reader-total', tokens: 42, models: [] };
  data.history.localCounts = [{ source: 'codex', subscriptionRef: hidden.subscriptionRef, availability: 'ok',
    today: window, recent7d: window, recent30d: window }];
  shares(listed, [50, false]);
});

test('#3775 a share counted in another unit than the figure written in its row is not drawn', async t => {
  const { renderHomeUsage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-home-usage.js');
  const { data, refs, rows } = await shareScene(t, ['kimi', 'kimi', 'codex']);
  const listed = rows([refs[2]]);
  const now = Date.parse('2026-11-04T12:00:00Z');
  // Three equal totals. The listed two differ in output, so a share of output is not a share of the totals written.
  const record = (incomplete = []) => ({ bindings: [10, 90, 100].map((output, index) => ({ source: index < 2 ? 'kimi' : 'codex',
    subscriptionRef: refs[index], state: 'bound', sessions: 1, pricedTokens: 0,
    tokens: { total: 500, output, complete: !incomplete.includes(index) } })) });
  // Both listed rows, Today then 7 days, in both languages: the figure written and the share under it.
  const written = ([today, week]) => {
    for (const locale of ['en', 'zh-CN']) {
      const render = renderHomeUsage({ appearance: { locale }, range: 'today', rows: listed, models: [], model: { data },
        text: key => key }, true, now);
      listed.forEach((row, at) => render.detailRows(row).forEach((detail, range) => {
        const { figures, percents } = [today, week][range];
        const name = `${locale} ${range ? '7d' : 'today'} row ${at}: ${detail}`;
        assert.equal(detail.match(/<b class="te-home-line-one"[^>]*>(\d+)</)?.[1], String(figures[at]), name);
        if (!percents) return assert.doesNotMatch(detail, /%/, name);
        assert.ok(detail.includes(locale === 'en' ? `${percents[at]}% of all subscriptions` : `占全部订阅的 ${percents[at]}%`), name);
      }));
    }
  };
  const none = { figures: [500, 500] };
  const ofTotals = { figures: [500, 500], percents: [33, 33] };
  const ofOutput = { figures: [10, 90], percents: [5, 45] };
  // Each range on its own: the hidden record is incomplete in one of them only.
  data.history.usage = { today: record([2]), recent7d: record() };
  written([none, ofTotals]);
  data.history.usage = { today: record(), recent7d: record([2]) };
  written([ofTotals, none]);
  data.history.usage = { today: record([2]), recent7d: record([2]) };
  written([none, none]);
  data.history.usage = { today: record(), recent7d: record() };
  written([ofTotals, ofTotals]);
  // An incomplete listed record makes the figures output too, so the shares are of what is written.
  data.history.usage = { today: record([0, 1, 2]), recent7d: record([0, 1, 2]) };
  written([ofOutput, ofOutput]);
});

test('#3775 a listed tool\'s count without a subscription is usage missing from the share', async t => {
  const { data, rows, shares } = await shareScene(t, ['kimi', 'kimi']);
  const listed = rows();
  const window = tokens => ({ measure: 'reader-total', tokens, models: [] });
  const empty = { measure: '', tokens: null, models: [] };
  const source = { source: 'kimi', subscriptionRef: null, availability: 'ok', today: window(9300), recent7d: empty, recent30d: empty };
  data.history.localCounts = [source];
  shares(listed, [50, false], [50, true]);
  data.history.localCounts = [{ ...source, availability: 'partial', today: window(0), recent7d: window(1) }];
  shares(listed, [50, true], [50, false]);
  // A tool with no subscription in the list, and a count that was not read, leave the share as it is.
  data.history.localCounts = [{ ...source, source: 'qwen' }, { ...source, availability: 'unavailable' }];
  shares(listed, [50, true]);
});

test('after local midnight Usage and Quota keep 7 and 30 day local counts under their date, and clear today', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
  const { renderHomeUsage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-home-usage.js');
  const now = Date.parse('2026-11-04T12:00:00Z'), yesterday = now - 86_400_000, blank = () => '';
  const data = engineProviders()['kimi-local-counts'].display;
  const rows = quotaRows(data, now);
  for (const range of ['today', '7d', '30d']) {
    const usage = usageHTML(data, rows, rows, undefined, [], now, yesterday, range, 'en', blank, blank, blank);
    const cell = renderHomeUsage({ appearance: { locale: 'en' }, range, rows, models: [], model: { data }, text: key => key },
      false, yesterday).column(rows[0]);
    if (range === 'today') {
      assert.doesNotMatch(usage.top, /9\.3/);
      assert.doesNotMatch(cell, /9\.3|As of/);
      continue;
    }
    assert.match(usage.top, /9\.3<sup>K/, range);
    assert.doesNotMatch(usage.top, /data-reading-value/, range);
    assert.match(usage.lower, /te-usage-retained" title="As of Nov 3, 2026">As of Nov 3</, range);
    assert.match(cell, /9\.3 <sup>K tokens/, range);
    assert.match(cell, /title="9\.3 K input \+ output tokens · Observed locally"/, range);
    assert.match(cell, /quota-home-as-of" title="As of Nov 3, 2026">As of Nov 3</, range);
  }
});

test('TE All names a waiting tool and the local counts together, neither hiding the other', () => {
  const now = Date.parse('2026-12-18T12:00:00Z');
  const window = { measure: 'reader-total', tokens: 42, models: [] };
  const data = { subscriptions: [], history: { coverage: 'local-history', subscriptions: [],
    providerHistory: [{ tool: 'antigravity', availability: 'consent_required' }],
    localCounts: [{ source: 'kimi', subscriptionRef: null, availability: 'ok', today: window }] } };
  const where = whereHTML(data, [], [], undefined, 'today', { locale: 'en', showProjectNames: false }, now, now, () => '').top;
  assert.match(where, /Allow history: antigravity<\/span> · Local counts cannot be linked/);
  const blank = () => '';
  const usage = usageHTML(data, [], [], undefined, [], now, now, 'today', 'en', blank, blank, blank);
  assert.match(usage.lower, /Needs your permission/);
  assert.doesNotMatch(usage.lower, /report daily usage|Observed locally/);
  assert.match(usage.top, /data-reading-value="42"/);
});

test('incomplete history says so on Quota, and Usage keeps a figure for unreadable model names', async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
  const { renderHomeUsage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-home-usage.js');
  const now = Date.parse('2026-11-04T12:00:00Z'), blank = () => '';
  const data = engineProviders()['kimi-local-counts'].display;
  const rows = quotaRows(data, now);
  const [source] = data.history.localCounts;
  const column = () => renderHomeUsage({ appearance: { locale: 'en' }, range: 'today', rows, models: [], model: { data }, text: key => key }, true, now).column(rows[0]);
  assert.match(column(), /te-home-line-two">Observed locally</);
  source.availability = 'partial';
  assert.match(column(), /te-home-line-two">Incomplete</);
  assert.match(column(), /Observed locally · Local history is incomplete"/);
  source.today.models = [{ model: 'unknown', tokens: 9300 }];
  assert.match(usageHTML(data, rows, rows, rows[0], [], now, now, 'today', 'en', blank, blank, blank).top, /9\.3<sup>K/);
});

// Design review round 2 of the local counts (#2400): what a page with local counts says and leaves out.
const countScene = async () => {
  const { engineProviders } = await import('../fidelity/fixtures.mjs');
  const { quotaRows } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const { usageHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');
  const { renderHomeUsage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota-home-usage.js');
  const now = Date.parse('2026-11-04T12:00:00Z'), blank = () => '';
  const data = engineProviders()['kimi-local-counts'].display;
  const [base] = data.details.publication?.models ?? data.details.publishedModels;
  const published = { ...base, id: 'fixture-counted', name: 'Counted Model' };
  (data.details.publishedModels ??= []).push(published);
  const rows = quotaRows(data, now);
  const [source] = data.history.localCounts;
  const count = (named, unknown) => {
    source.today = source.recent7d = source.recent30d = { measure: 'reader-total', tokens: named + unknown,
      models: [{ model: published.id, tokens: named }, { model: 'unknown', tokens: unknown }] };
  };
  const usage = (locale, selected) => usageHTML(data, rows, rows, selected, [], now, now, 'today', locale, blank, blank, blank);
  const detail = locale => renderHomeUsage({ appearance: { locale }, range: 'today', rows, models: [], model: { data }, text: key => key },
    true, now).detailRows(rows[0]).join('');
  return { data, rows, source, published, count, usage, detail };
};

test('#4055 a sole unverified account sees tool-wide counts in Usage and Models in every range', async () => {
  const { data, rows, source } = await countScene();
  const now = new Date(2026, 10, 4, 12).getTime();
  const afterMidnight = new Date(2026, 10, 5, 0, 1).getTime();
  const [selected] = rows;
  selected.account.subscriptionRef = null;
  selected.id = 'fixture';
  data.subscriptions = [];
  data.history.subscriptions = [];
  source.subscriptionRef = null;
  const blank = () => '';
  for (const [range, key, tokens] of [['today', 'today', 42], ['7d', 'recent7d', 72], ['30d', 'recent30d', 93]]) {
    source[key] = { measure: 'reader-total', tokens, models: [{ model: 'unknown', tokens }] };
    for (const [locale, label] of [['en', 'all use on this Mac'], ['zh-CN', '本机全部用量']]) {
      const page = usageHTML(data, rows, rows, selected, [], now, now, range, locale, blank, blank, () => 'SHARE');
      assert.ok(page.top.includes(label));
      assert.match(page.top, new RegExp('data-reading-value="' + tokens + '"'));
      assert.doesNotMatch(page.top, /unknown|SHARE|\$/);
      assert.doesNotMatch(page.lower, new RegExp(tokens + ' token'));
      const renderModels = instant => createModelsPage().render({ screenPage: 3, detected: [], local: name => name.en }, {
        model: { data }, now: instant, range, appearance: { locale }, rows, selected, models: [], preview: null,
      });
      const models = renderModels(now);
      assert.ok(models.top.includes(label));
      assert.ok(models.top.includes(String(tokens)));
      const retained = renderModels(afterMidnight).top;
      if (range === 'today') {
        assert.ok(!retained.includes(label));
        assert.ok(!retained.includes(String(tokens)));
        continue;
      }
      const usage = usageHTML(data, rows, rows, selected, [], afterMidnight, now, range, locale, blank, blank, blank);
      const date = locale === 'en' ? 'As of Nov 4' : '截至 11月4日';
      assert.ok(usage.lower.includes(date), range);
      assert.ok(retained.includes(label), range);
      assert.ok(retained.includes(String(tokens)), range);
      assert.ok(retained.includes(date), range);
    }
  }
  source.today = { measure: '', tokens: null, models: [] };
  assert.deepEqual(localCountWindows(data, rows, selected, 'today'), []);
});

test('#4055 a second account keeps tool-wide counts in All even when only one account is visible', async () => {
  const { data, rows, source, count, usage } = await countScene();
  count(0, 42);
  const [first] = rows;
  assert.match(usage('en', first).lower, /42 token/);
  assert.doesNotMatch(usage('en', first).top, /all use on this Mac/);
  source.subscriptionRef = null;
  const second = { ...first, id: 'second', account: { ...first.account, subscriptionRef: null } };
  // The Deck's display row omits the account list. Add the hidden account to the original delivery.
  data.projection.rows.find(row => row.id === first.row.id).accounts.push(second.account);
  for (const selected of [first, second]) {
    assert.deepEqual(localCountWindows(data, [selected], selected, 'today'), []);
    assert.doesNotMatch(usage('en', selected).top, /data-reading-value="42"/);
  }
  assert.match(usage('en', undefined).top, /data-reading-value="42"/);
});

test('#4055 a tool count stays outside measured subscription usage, cost and shares', async () => {
  const { data, rows, source, count, usage, published } = await countScene();
  const { quotaUsageView } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage-data.js');
  const { modelKeys } = await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
  const [selected] = rows;
  source.subscriptionRef = null;
  count(40, 2);
  const measured = { state: 'measured', tokens: 15, unit: 'output', estimatedUsd: 0.5 };
  data.history.subscriptions = [{ subscriptionRef: selected.id, sources: [], usage: { today: measured } }];
  const page = usage('en', selected);
  assert.match(page.top, /all use on this Mac/);
  assert.doesNotMatch(page.top, /Counted Model|% of total|\$/);
  assert.match(page.lower, /15 output tokens/);
  assert.doesNotMatch(page.lower, /57 output tokens/);
  const { values } = quotaUsageView(data, rows, true, 'today');
  assert.deepEqual(values.get(selected.id), { tokens: 15, unit: 'output', usd: 0.5 });
  const keys = modelKeys(data, rows, 'today', Date.parse('2026-11-04T12:00:00Z'), false);
  assert.ok(!keys.some(key => key.model.id === published.id));
});

test('a selected subscription totals its own count and says when models are not listed', async () => {
  const { rows, count, usage } = await countScene();
  count(12_600, 400_000);
  for (const [locale, line] of [['en', 'Some models not listed'], ['zh-CN', '部分模型未列出']]) {
    const page = usage(locale, rows[0]);
    assert.match(page.lower, /412\.6K token/, locale);
    assert.ok(page.lower.includes(line), locale);
  }
  count(412_600, 0);
  assert.doesNotMatch(usage('en', rows[0]).lower, /not listed/);
});

test('Quota names no top model when the unnamed tokens are at least as large', async () => {
  const { count, detail } = await countScene();
  count(12_600, 400_000);
  assert.doesNotMatch(detail('en'), /Top model/);
  assert.doesNotMatch(detail('zh-CN'), /主力/);
  assert.match(detail('en'), /data-act="page1"/);
  count(400_000, 12_600);
  assert.match(detail('en'), /Top model Counted Model/);
});

test('counts without a subscription are one row for each tool, named by the tool', async () => {
  const { data, source, published, usage } = await countScene();
  const window = tokens => ({ measure: 'reader-total', tokens, models: [{ model: published.id, tokens: 10 }] });
  data.history.localCounts = [['droid', 5_100], ['qwen', 7_200]].map(([name, tokens]) =>
    ({ ...source, source: name, subscriptionRef: null, today: window(tokens) }));
  const { top } = usage('en', undefined);
  assert.match(top, />Droid<\/b>[\s\S]*?5\.1<sup>K[\s\S]*?>Qwen[^<]*<\/b>[\s\S]*?7\.2<sup>K/);
  assert.doesNotMatch(top, /Counted Model/);
});

test('a page that lists a local count draws no share', async () => {
  const { data, rows, usage } = await countScene();
  const other = 'fedcba9876543210';
  data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef: other });
  const measured = { state: 'measured', tokens: 500, unit: 'output' };
  data.history.subscriptions.push({ subscriptionRef: other, sources: [], usage: { today: measured, recent7d: measured, recent30d: measured } });
  rows.push({ ...rows[0], id: other, account: { ...rows[0].account, subscriptionRef: other } });
  assert.doesNotMatch(usage('en', undefined).top, /te-usage-caption">[^<]*% of total/);
  data.history.localCounts = [];
  // Removing the local count leaves the first subscription without a reading.
  assert.doesNotMatch(usage('en', undefined).top, /te-usage-caption">[^<]*% of total/);
  const zero = { ...measured, tokens: 0 };
  data.history.subscriptions.push({ subscriptionRef: rows[0].id, sources: [], usage: { today: zero, recent7d: zero, recent30d: zero } });
  assert.match(usage('en', undefined).top, /te-usage-caption">[^<]*% of total/);
});
