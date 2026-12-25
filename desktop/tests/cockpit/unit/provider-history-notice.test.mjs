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
    assert.match(usage.lower, new RegExp(message));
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

test('TE Usage gives unreadable local count models no row and keeps a row-less total', () => {
  const window = { measure: 'reader-total', tokens: 42,
    models: [{ model: 'synthetic-model', tokens: 37 }, { model: 'unknown', tokens: 5 }] };
  const source = { source: 'kimi', subscriptionRef: null, availability: 'ok', today: window };
  const data = { subscriptions: [], history: { coverage: 'local-history', subscriptions: [], localCounts: [source] } };
  const now = Date.parse('2026-12-18T12:00:00Z');
  const render = () => usageHTML(data, [], [], undefined, [], now, now, 'today', 'en', () => '', () => '', () => '').top;

  assert.match(render(), /synthetic-model/);
  assert.doesNotMatch(render(), />unknown</);
  window.models = [{ model: 'unknown', tokens: 42 }];
  assert.match(render(), />kimi</);
  assert.doesNotMatch(render(), />unknown</);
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
  const rows = [row, other];
  const home = currentDay => renderHomeUsage({ appearance: { locale: 'en' }, range: 'today', rows, models: [],
    model: { data }, text: key => key }, currentDay, now);

  const cell = home(true).column(row);
  assert.match(cell, /9\.3 <sup>K tokens<\/sup>/);
  assert.match(cell, /title="9\.3 K input \+ output tokens · Observed locally"/);
  assert.match(cell, /te-home-line-two">Observed locally</);
  assert.doesNotMatch(home(true).detailRows(row).join(''), /%/);
  // The measured subscription keeps the share it had without the local count.
  const share = home(true).detailRows(other).join('');
  data.history.localCounts = [];
  assert.match(share, /100%/);
  assert.equal(share, home(true).detailRows(other).join(''));
  assert.match(home(true).column(row), /No record/);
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
  assert.match(usage.lower, /Allow history: antigravity<\/span> · Observed locally/);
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
