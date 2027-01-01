// SPDX-License-Identifier: MIT
// #4249: the Deck's Usage page in the states of one table (tests/shared/states/usage.json), in both languages, ahead of
// #4258. The words come from the table, not from here. Where the app does not show a row yet, the check is an expected
// failure (test.fail) and the row carries code_differs. No pictures. Fixed clock, synthetic usage only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { deck, LOCALES, modelKeyComparison, NOW, readTable, usageData, wordsOf } from '../page-states-fixture.mjs';
import { teEdgeFixture } from '../te-edge-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const table = readTable('usage');
const ROW = new Map(table.map(row => [row.id, row]));
const words = (id, locale) => wordsOf(table, id, locale);

/* ---------- synthetic situations ---------- */

const open = (d, data, options) => d.open({ data, page: 'usage', ...options });
const MODELS = [['model-a', 400_000, 0.4], ['model-b', 600_000, 0.6]];
const priced = () => usageData(MODELS);
const unpriced = () => usageData(MODELS.map(([model, total]) => [model, total, null]));
const earlierOnly = () => usageData(MODELS, { day: '2026-12-01' });
const noRecordAtAll = () => usageData([]);
const notAllowed = () => usageData([], { waiting: ['codex'] });
/** Four subscriptions whose tools give counts and no figure per day. The first one's own page lists one such tool. */
const countsOnly = () => teEdgeFixture('local-counts', NOW);

const modelRow = (d, tokens) => d.page.locator('.te-usage-row').filter({ hasText: tokens });
const LOWER = '[data-role=te-usage-chart]';
const captions = d => d.page.locator('.te-usage-row .te-local-caption');
const trends = '[data-role=te-usage-trend]';

/* ---------- the states ---------- */

const CHANGE = '#4258';
const both = change => ({ en: change, 'zh-CN': change });
const en = change => ({ en: change });
/** One thing a state must do. `differs` names the languages where the app does not do it yet, and who will change that. */
const check = (name, run, differs = {}) => ({ name, run, differs });

/** The reason stands in the lower part, once. */
async function reason(d, id) {
  const [sentence] = words(id, d.locale);
  await d.says(sentence);
  expect((await d.glass()).toLowerCase().split(sentence.toLowerCase())).toHaveLength(2);
  await expect(d.page.locator(LOWER)).toContainText(sentence, { ignoreCase: true, timeout: 1000 });
}

async function excludedSessions(d, reasons) {
  const { whereData, session } = await import('../page-states-fixture.mjs');
  const data = whereData(() => reasons.map((_, index) => session(String(index), 9000, { ref: null })), { unbound: true });
  const bindings = data.history.usage.today.bindings;
  reasons.forEach((reason, index) => { bindings[index].reason = reason; });
  await open(d, data, { subscription: 1 });
  return d.page.locator('[data-role=te-usage-unbound]');
}

const STATES = {
  'usage-share': [
    check('two models with their bars', async d => {
      await open(d, priced(), { subscription: 1 });
      await expect(modelRow(d, '400K').locator('.te-usage-caption')).toContainText('40%');
      await expect(modelRow(d, '600K').locator('.te-usage-caption')).toContainText('60%');
    }),
    check('the words under the bar', async d => {
      await open(d, priced(), { subscription: 1 });
      await d.rowSays(modelRow(d, '400K'), words('usage-share', d.locale)[0]);
      await d.never('Share 40%');
    }, en(CHANGE)),
  ],
  'usage-no-daily-tools': [
    check('several tools with totals and no daily column', async d => {
      await open(d, countsOnly());
      await expect(captions(d).nth(1)).toBeVisible();
      await d.count(trends, 0);
    }),
    check('why the daily column is empty', async d => {
      await open(d, countsOnly());
      await reason(d, 'usage-no-daily-tools');
    }, both(CHANGE)),
  ],
  'usage-no-daily-tool': [
    check('one tool with a total and no daily column', async d => {
      await open(d, countsOnly(), { subscription: 1 });
      await expect(captions(d).first()).toBeVisible();
      await d.count(trends, 0);
    }),
    check('why the daily column is empty', async d => {
      await open(d, countsOnly(), { subscription: 1 });
      await reason(d, 'usage-no-daily-tool');
    }, both(CHANGE)),
  ],
  'usage-no-records': [
    check('with no record at all, the empty state of today', async d => {
      await open(d, noRecordAtAll(), { subscription: 1 });
      await d.says(d.locale === 'en' ? 'No recorded usage' : '没有用量记录');
    }),
    check('none in the chosen range', async d => {
      await open(d, earlierOnly(), { subscription: 1, range: 'today' });
      await reason(d, 'usage-no-records');
    }, both(CHANGE)),
  ],
  'usage-not-allowed': [
    check('no figure of a tool that may not be read', async d => {
      await open(d, notAllowed(), { subscription: 1 });
      await d.never('$');
      await d.never('%');
    }),
    check('that it needs permission, and no other reason', async d => {
      await open(d, notAllowed(), { subscription: 1 });
      await reason(d, 'usage-not-allowed');
      for (const id of ['usage-no-daily-tool', 'usage-no-records']) await d.never(words(id, d.locale)[0]);
    }, both(CHANGE)),
    // The table has no Chinese sentence yet (#4258), so only the English one is held.
    check('the whole sentence on hover', async d => {
      if (d.locale !== 'en') return;
      await open(d, notAllowed(), { subscription: 1 });
      await d.count(`[data-role=te-screen] [title="${ROW.get('usage-not-allowed').tooltip_en}"]`, 1);
    }, en(CHANGE)),
  ],
  'usage-no-price': [
    check('the tokens without an amount of money', async d => {
      await open(d, unpriced(), { subscription: 1 });
      await expect(modelRow(d, '400K')).toHaveCount(1);
      await expect(modelRow(d, '600K')).toHaveCount(1);
      await d.never('$');
    }),
    check('that no price is published', async d => {
      await open(d, unpriced(), { subscription: 1 });
      await reason(d, 'usage-no-price');
    }, both(CHANGE)),
  ],
  'usage-sessions-left-out': [
    check('one unverified session left out of the account', async d => {
      const { whereData, session } = await import('../page-states-fixture.mjs');
      const data = whereData(() => [session('a', 9000, { ref: null })], { unbound: true });
      await open(d, data, { subscription: 1 });
      const [text] = words('usage-sessions-left-out', d.locale);
      const sentence = text.replace('{n}', '1').replace('sessions', 'session');
      await d.rowSays(d.page.locator('[data-role=te-usage-unbound]'), sentence);
      expect((await d.glass()).split(sentence)).toHaveLength(2);
    }, both('#4398')),
  ],
  'usage-sessions-left-out-key': [
    check('one unverified session left out of the API key', async d => {
      const { PROVIDER_SCENARIOS } = await import('../fidelity/fixtures.mjs');
      const data = PROVIDER_SCENARIOS['provider-zcode-mixed'].mut();
      await open(d, data, { subscription: 1 });
      const [text] = words('usage-sessions-left-out-key', d.locale);
      const sentence = text.replace('{n}', '1').replace('sessions', 'session');
      await d.rowSays(d.page.locator('[data-role=te-usage-unbound]'), sentence);
      expect((await d.glass()).split(sentence)).toHaveLength(2);
    }, both('#4398')),
  ],
  'usage-sessions-app-not-running': [
    check('records from while the app was not running', async d => {
      const line = await excludedSessions(d, ['before_cutoff']);
      await d.rowSays(line, words('usage-sessions-app-not-running', d.locale)[0]);
    }, both('#4574')),
  ],
  'usage-sessions-left-out-mixed': [
    check('the most frequent reason followed by the other session count', async d => {
      const line = await excludedSessions(d, ['two_accounts', 'before_cutoff', 'before_cutoff', 'two_accounts', 'before_cutoff']);
      const first = words('usage-sessions-app-not-running', d.locale)[0];
      const more = words('usage-sessions-left-out-mixed', d.locale)[0].replace('{n}', '2');
      await d.rowSays(line, first);
      await d.rowSays(line, more);
      const text = await line.innerText();
      expect(text.indexOf(first)).toBeLessThan(text.indexOf(more));
    }, both('#4574')),
  ],
  'usage-model-key-comparison': [
    check('the model comparison on Usage', d => modelKeyComparison(d, 'usage', expect), both('#4646')),
  ],
};

test('every state of the table has its checks, and every expected failure its note', () => {
  expect(Object.keys(STATES)).toEqual(table.map(row => row.id));
  const unexplained = table.filter(row => STATES[row.id].some(c => Object.keys(c.differs).length) && !row.code_differs);
  expect(unexplained.map(row => row.id)).toEqual([]);
});

for (const row of table) for (const locale of LOCALES) {
  const checks = STATES[row.id] ?? [];
  const passing = checks.filter(c => !c.differs[locale]);
  if (passing.length) test(`state ${row.id} (${locale})`, async ({ page }) => {
    for (const c of passing) await test.step(c.name, () => c.run(deck(page, locale, { expect })));
  });
  for (const c of checks.filter(c => c.differs[locale])) test(`state ${row.id} (${locale}), differs: ${c.name}`, async ({ page }) => {
    test.fail(true, `the app does not show the row yet; changed by ${c.differs[locale]}`);
    await c.run(deck(page, locale, { expect }));
  });
}
