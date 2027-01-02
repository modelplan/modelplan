// SPDX-License-Identifier: MIT
// #4249: the Deck's Models page in the states of one table (tests/shared/states/models.json), in both languages, ahead of
// #4222. The words come from the table, not from here. Where the app does not show a row yet, the check is an expected
// failure (test.fail) and the row carries code_differs. No pictures. Fixed clock, synthetic models only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { deck, LOCALES, modelsData, NOW, PAGES, readTable, wordsOf } from '../page-states-fixture.mjs';
import { modelsScoreScene, teEdgeFixture } from '../te-edge-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const table = readTable('models');
const words = (id, locale) => wordsOf(table, id, locale);

/* ---------- synthetic situations ---------- */

const open = (d, data, options) => d.open({ data, page: 'models', ...options });
const three = () => modelsData(3);
const two = () => modelsData(2);
const emptyRange = () => teEdgeFixture('models-empty-range', NOW);
const unscored = () => teEdgeFixture('models-unscored-range', NOW);
const notAllowed = () => {
  const data = modelsData(3, { waiting: ['codex'] });
  data.details.recentSessions = [];
  return data;
};

const HINT = '[data-role=te-entry-hint]';
const VIEW = '[data-role=te-effort-map]';
const turnKnob = d => d.page.locator('[data-role=te-dial]').press('ArrowRight');
const modelsKey = d => d.page.locator('[data-role=te-page-key]').nth(PAGES.models).press('Enter');
/** The Models key again opens the 3D view, and once more returns. */
async function lookAt3D(d) {
  await modelsKey(d);
  await expect(d.page.locator(VIEW)).toHaveAttribute('data-view', 'wireframe');
  await modelsKey(d);
  await expect(d.page.locator(VIEW)).toHaveAttribute('data-view', 'ladder');
}
/** The teaching line in the given form of the table (0: three or more models, 1: two), or the start of it that has room. */
async function teaches(d, form) {
  const hint = d.page.locator(HINT);
  await expect(hint).toBeVisible();
  const line = words('models-teaching', d.locale)[form], shown = await hint.textContent();
  expect(line.startsWith(shown) && shown.length > 0, `"${shown}" starts "${line}"`).toBe(true);
}

/** #4126: the app has no settled launch flight yet. The nearest it comes is the 3D view the flight starts from; the change
 *  that builds the flight puts the two flight rows' checks into the settled view. */
async function flightStart(d) {
  await open(d, three());
  await modelsKey(d);
  await expect(d.page.locator(VIEW)).toHaveAttribute('data-view', 'wireframe');
}

/* ---------- the states ---------- */

const CHANGE = '#4222';
const both = change => ({ en: change, 'zh-CN': change });
/** One thing a state must do. `differs` names the languages where the app does not do it yet, and who will change that. */
const check = (name, run, differs = {}) => ({ name, run, differs });

/** A state without figures: its words stand, with no teaching line. */
const without = id => [
  check('the reason, without a figure or a teaching line', async d => {
    await open(d, id === 'models-empty' ? emptyRange() : unscored());
    await d.count(HINT, 0);
    await d.count('[data-role=te-effort-map] svg [data-point]', 0);
  }),
  check('the words', async d => {
    await open(d, id === 'models-empty' ? emptyRange() : unscored());
    await d.says(words(id, d.locale)[0]);
  }),
];

const STATES = {
  'models-teaching': [
    check('three models', async d => { await open(d, three()); await teaches(d, 0); }),
    check('two models', async d => { await open(d, two()); await teaches(d, 1); }),
    check('it stays when only the knob was turned', async d => {
      await open(d, two());
      await turnKnob(d);
      await teaches(d, 1);
    }),
    check('it stays when only the 3D view was opened', async d => {
      await open(d, two());
      await lookAt3D(d);
      await teaches(d, 1);
    }),
  ],
  'models-learned': [
    check('the answers stay', async d => {
      await open(d, two());
      await turnKnob(d);
      await lookAt3D(d);
      await expect(d.page.locator('[data-role=te-verdict]')).toBeVisible();
    }),
    check('no teaching line', async d => {
      await open(d, two());
      await turnKnob(d);
      await lookAt3D(d);
      // Without its 3D part, so that a shorter form counts too.
      for (const line of words('models-teaching', d.locale)) await d.never(line.split(' · ')[0]);
    }, both(CHANGE)),
  ],
  'models-empty': without('models-empty'),
  'models-missing-data': without('models-missing-data'),
  'models-no-permission': [
    check('the sentence and the key to Settings', async d => {
      await open(d, notAllowed(), { subscription: 1 });
      for (const sentence of words('models-no-permission', d.locale)) await d.says(sentence);
    }),
  ],
  'models-earlier-score': [
    check('the dated score and its limits in both views', async d => {
      const data = teEdgeFixture('models-pending', NOW);
      await open(d, data);
      for (const threeD of [false, true]) {
        await d.page.evaluate(modelsScoreScene, { data, state: 'earlier-score', locale: d.locale, now: Date.parse(NOW), threeD });
        await expect(d.page.locator('.te-earlier-scores circle')).toHaveAttribute('stroke-dasharray', '2.4 2.31');
        const copy = words('models-earlier-score', d.locale);
        // The English date sentence has a semicolon of its own.
        const label = copy[0], date = copy.slice(1, -2).join('; ');
        const [withLevel, withoutLevel] = copy.slice(-2);
        for (const word of [label, date, withLevel]) await d.says(word);
        await d.never(withoutLevel);
        await d.page.evaluate(modelsScoreScene, { data, state: 'earlier-score-successor', locale: d.locale, now: Date.parse(NOW), threeD });
        for (const word of [label, date, withoutLevel]) await d.says(word);
        await d.never(withLevel);
      }
    }),
  ],
  'models-no-score': [
    check('the named successor', async d => {
      const data = teEdgeFixture('models-pending', NOW);
      await open(d, data);
      await d.page.evaluate(modelsScoreScene, { data, state: 'successor', locale: d.locale, now: Date.parse(NOW) });
      await expect(d.page.locator('.te-lower button[data-act^="chart-model:"]')).toHaveText('Astra 6.3');
    }),
    check('the missing score sentence', async d => {
      await open(d, teEdgeFixture('models-pending', NOW));
      await d.page.locator('[data-role=te-model-key]').first().press('Enter');
      const row = table.find(entry => entry.id === 'models-no-score');
      await expect(d.page.locator('[data-role=te-no-score]')).toHaveText(d.locale === 'en' ? row.en : row.zh, { timeout: 1000 });
    }),
  ],
  'models-flight-return': [
    check('the Return key', async d => {
      await flightStart(d);
      const [name] = words('models-flight-return', d.locale);
      await expect(d.page.getByRole('button', { name, exact: true })).toBeVisible({ timeout: 1000 });
    }, both('#4126')),
  ],
  'models-flight-shown-count': [
    check('how many are shown', async d => {
      await flightStart(d);
      const [line] = words('models-flight-shown-count', d.locale);
      expect(await d.glass()).toMatch(new RegExp(line.replace(/\{(shown|total)\}/g, '\\d+')));
    }, both('#4126')),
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
