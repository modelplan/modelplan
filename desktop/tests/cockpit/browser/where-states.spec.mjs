// SPDX-License-Identifier: MIT
// #4249: the Deck's Where page in the states of one table (tests/shared/states/where.json), in both languages, ahead of
// #4239. The words come from the table, not from here. Where the app does not show a row yet, the check is an expected
// failure (test.fail) and the row carries code_differs. What a press does is not written here. No pictures. Fixed clock,
// synthetic sessions only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { deck, LOCALES, modelKeyComparison, readTable, session, wordsOf, whereData } from '../page-states-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const table = readTable('where');
const ROW = new Map(table.map(row => [row.id, row]));
const words = (id, locale) => wordsOf(table, id, locale);
// The reason sentences are the rows of Usage.
const usageTable = readTable('usage');
const usageWords = (id, locale) => wordsOf(usageTable, id, locale)[0];
const absent = locale => usageWords('usage-sessions-app-not-running', locale);

/* ---------- synthetic situations ---------- */

const open = (d, data, options) => d.open({ data, page: 'where', ...options });
/** Two sessions of one subscription: the first holds `first` of twenty million tokens. */
const pair = (first, options) => whereData(ref => [session('a', first, { ref }),
  session('b', 20_000_000 - first, { ref, project: 'Atlas', first: '2026-12-30T08:00:00Z', last: '2026-12-30T12:00:00Z' })], options);
const share = () => pair(3_600_000);
const underOne = () => pair(100_000);
const running = () => pair(3_600_000, { running: { 0: 41 } });
const idle = () => pair(3_600_000, { running: { 1: 41 } });
const titles = () => whereData(ref => [session('a', 3_600_000, { ref }),
  session('b', 2_400_000, { ref, first: '2026-12-28T09:10:00Z', last: '2026-12-28T10:00:00Z' }),
  session('c', 1_200_000, { ref, title: 'Fix the login', last: '2026-12-30T11:00:00Z' })]);
const noProject = () => whereData(ref => [session('a', 3_600_000, { ref, state: 'hidden' }),
  session('b', 2_400_000, { ref, state: 'none', kind: 'none', last: '2026-12-30T12:00:00Z' })]);
const hiddenNames = () => whereData(ref => [session('a', 3_600_000, { ref, state: 'hidden' })]);
const unknownAccount = () => whereData(ref => [session('a', 16_400_000, { ref }),
  session('b', 3_600_000, { ref: null, project: 'Atlas', last: '2026-12-30T12:00:00Z' })], { unbound: true });
/** One confirmed session and one with an unknown account for each reason given. */
const unknownReasons = reasons => {
  const data = whereData(ref => [session('a', 16_400_000, { ref }),
    ...reasons.map((_, index) => session(String.fromCharCode(98 + index), 900_000, { ref: null, project: 'Atlas',
      last: '2026-12-30T12:00:00Z' }))], { unbound: true });
  data.history.usage.today.bindings.filter(binding => binding.subscriptionRef === null)
    .forEach((binding, index) => { binding.reason = reasons[index]; });
  return data;
};

/** The row's note for `count` sessions inside `place`: one line at the right; the row's sentence on hover, with the
 * reason before "Quota readings aren't affected.", and no reason on the glass. */
async function expectNote(d, place, count, reason) {
  const row = ROW.get('where-unknown-account-note');
  const note = d.page.locator(place + ' [title]').filter({ hasText: /unknown account|账号不明/ });
  await expect(note).toHaveText(words(row.id, d.locale)[0].replace('1', String(count)));
  const sentence = d.locale === 'zh-CN' ? row.tooltip_zh.replace('额度读数不受影响', reason + '额度读数不受影响') :
    (count === 1 ? row.tooltip_en : row.tooltip_en.replace("this session used, so it isn't", "these sessions used, so they aren't"))
      .replace('Quota readings', reason + ' Quota readings');
  await expect(note).toHaveAttribute('title', sentence);
  await d.never(reason);
  const lines = await note.evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const text = range.getBoundingClientRect(), lower = document.querySelector('[data-role=te-where-projects] h2').getBoundingClientRect();
    return { height: text.height, right: Math.round(lower.right - text.right), scrolls: element.scrollWidth > element.clientWidth };
  });
  expect(lines.height, 'one line').toBeLessThanOrEqual(20);
  expect(Math.abs(lines.right), 'at the right').toBeLessThanOrEqual(2);
  expect(lines.scrolls, 'not cut').toBe(false);
}
const nothing = () => whereData(() => []);
const notAllowed = () => whereData(() => [], { waiting: ['codex'] });

/** Opens one session's details, as the table's rows with details say: a press on its title. */
const details = async (d, total) => d.session(total).locator('[role=rowheader] b').click();

/* ---------- the states ---------- */

const CHANGE = '#4239';
const both = change => ({ en: change, 'zh-CN': change });
/** One thing a state must do. `differs` names the languages where the app does not do it yet, and who will change that. */
const check = (name, run, differs = {}) => ({ name, run, differs });

function detailShare(id, subscription, spoken) {
  return check('the chosen session’s share today', async d => {
    await open(d, share(), { range: 'today', subscription });
    await details(d, '3.6');
    const text = words(id, d.locale)[0].replace('{share}', '18%');
    if (spoken) {
      await expect(d.page.getByTitle(text, { exact: true })).toBeVisible();
      await expect(d.page.getByLabel(text, { exact: true })).toBeAttached();
    } else {
      await d.says(text);
    }
  }, both(CHANGE));
}

function spokenTitle(id, name) {
  return check('the spoken title and first record', async d => {
    const data = whereData(ref => [session('a', 3_600_000, { ref, title: name, state: 'hidden' })]);
    await open(d, data, { range: 'today' });
    await details(d, '3.6');
    const title = words(id, d.locale)[0].replace('{name}', name).replace('{date}', '2026-12-30').replace('{time}', '09:10');
    await expect(d.page.getByLabel(title, { exact: true })).toBeAttached();
  }, both(CHANGE));
}

const STATES = {
  'where-share': [
    check('the session and its token total, without a bar or a quota figure', async d => {
      await open(d, share());
      await expect(d.session('3.6')).toHaveCount(1);
      await expect(d.session('3.6')).toContainText('3.6M');
      await expect(d.session('3.6').locator('.te-bar')).toHaveCount(0);
      await expect(d.session('3.6')).not.toContainText('%');
    }),
    check('the share of the tokens', async d => {
      await open(d, share());
      await d.rowSays(d.session('3.6'), words('where-share', d.locale)[1]);
    }, both(CHANGE)),
    check('the column heading', async d => {
      await open(d, share());
      await d.says(words('where-share', d.locale)[0]);
    }, both(CHANGE)),
    check('the token total under the share', async d => {
      await open(d, share());
      await d.rowSays(d.session('3.6'), words('where-share', d.locale)[2]);
    }, both(CHANGE)),
  ],
  'where-share-under-one': [
    check('a small session is listed and never at 0%', async d => {
      await open(d, underOne());
      await expect(d.session('100K')).toHaveCount(1);
      await d.never('0%');
    }),
    check('the share under one percent', async d => {
      await open(d, underOne());
      await d.rowSays(d.session('100K'), words('where-share-under-one', d.locale)[0]);
    }, both(CHANGE)),
  ],
  'where-running-speed': [
    check('the row says it is running', async d => {
      await open(d, running());
      await d.rowSays(d.session('3.6'), words('where-running-speed', d.locale)[0]);
    }),
    // The wire has no usual value yet (#4254): the change that adds it gives the scene one of 86 t/s.
    check('the speed and the usual speed', async d => {
      await open(d, running());
      await d.rowSays(d.session('3.6'), words('where-running-speed', d.locale)[1]);
    }, both(CHANGE)),
    check('no bare run time', async d => {
      await open(d, running());
      await expect(d.session('3.6')).not.toContainText(/3\s*(h|时)/, { timeout: 1000 });
    }, both(CHANGE)),
  ],
  'where-idle': [
    check('the session that is not running is listed without a speed', async d => {
      await open(d, idle());
      await expect(d.session('3.6')).toHaveCount(1);
      await expect(d.session('3.6')).not.toContainText('t/s');
    }),
    check('the details say it is idle', async d => {
      await open(d, idle());
      await details(d, '3.6');
      await d.says(words('where-idle', d.locale)[0]);
    }, both(CHANGE)),
  ],
  'where-title-project': [
    check('a given title stays', async d => {
      await open(d, titles());
      await expect(d.session('1.2')).toContainText('Fix the login');
    }),
    check('the project and the time of today', async d => {
      await open(d, titles());
      await d.rowSays(d.session('3.6'), words('where-title-project', d.locale)[0]);
    }, both(CHANGE)),
    check('the project and the date of another day', async d => {
      await open(d, titles());
      await d.rowSays(d.session('2.4'), words('where-title-project', d.locale)[1]);
    }, both(CHANGE)),
  ],
  'where-title-no-project': [
    check('both sessions are listed, without a project name', async d => {
      await open(d, noProject());
      for (const total of ['3.6', '2.4']) {
        await expect(d.session(total)).toHaveCount(1);
        await expect(d.session(total)).not.toContainText('Workshop');
      }
    }),
    check('a hidden project', async d => {
      await open(d, noProject());
      await d.rowSays(d.session('3.6'), words('where-title-no-project', d.locale)[0]);
    }, both(CHANGE)),
    check('an unknown project', async d => {
      await open(d, noProject());
      await d.rowSays(d.session('2.4'), words('where-title-no-project', d.locale)[0]);
    }, both(CHANGE)),
  ],
  'where-project-hidden': [
    check('the projects list says the name is hidden', async d => {
      await open(d, hiddenNames());
      await expect(d.page.locator('[data-role=te-where-projects] li')).toContainText(words('where-project-hidden', d.locale)[0]);
      await d.never('Workshop');
    }),
  ],
  'where-unknown-account-note': [
    check('both sessions are listed', async d => {
      await open(d, unknownAccount());
      await expect(d.session('16.4')).toHaveCount(1);
      await expect(d.session('3.6')).toHaveCount(1);
    }),
    check('one session: the note and its hover', async d => {
      await open(d, unknownReasons(['app_not_running']));
      await expectNote(d, '[data-role=te-where-projects] h2', 1, absent(d.locale));
    }),
    check('several sessions and reasons: the leading reason and the count of the others in the hover', async d => {
      // Two and two: with equal counts the app not running leads.
      await open(d, unknownReasons(['signed_out_at_read', 'app_not_running', 'signed_out_at_read', 'app_not_running']));
      const others = usageWords('usage-sessions-left-out-mixed', d.locale).replace('{n}', '2');
      await expectNote(d, '[data-role=te-where-projects] h2', 4, absent(d.locale) + (d.locale === 'en' ? ' ' : '') + others);
    }),
    check('under a chosen account the note heads its sessions, on one line', async d => {
      await open(d, unknownReasons(['app_not_running']), { subscription: 1 });
      await expectNote(d, '[data-role=te-where-sessions]', 1, absent(d.locale));
    }),
    check('not the old words', async d => {
      await open(d, unknownAccount());
      await d.never(d.locale === 'en' ? 'without an account' : '没对上账号');
    }),
  ],
  'where-account-unknown': [
    check('tokens, no share and no way to a subscription', async d => {
      await open(d, unknownAccount());
      const row = d.session('3.6');
      await expect(row).toContainText('3.6M');
      await expect(row).not.toContainText('%');
      await expect(row.locator('.te-where-tool .te-lead-mark')).toHaveCount(0);
    }),
    check('the details say the account is unknown', async d => {
      await open(d, unknownAccount());
      await details(d, '3.6');
      // The note on unknown accounts counts such sessions in the same words; it is not the details.
      const note = await d.page.locator('[data-role=te-where-account]').innerText();
      expect((await d.glass()).replace(note, '')).toMatch(new RegExp(words('where-account-unknown', d.locale)[0], 'i'));
    }, both(CHANGE)),
  ],
  'where-empty': [
    check('both lists say there is none', async d => {
      await open(d, nothing());
      for (const sentence of words('where-empty', d.locale)) await d.says(sentence);
      await d.count('.te-where-session', 0);
      await d.never('%');
      await d.never('t/s');
    }),
  ],
  'where-no-permission': [
    check('the sentence, and no count of sessions', async d => {
      await open(d, notAllowed(), { subscription: 1 });
      await d.says(words('where-no-permission', d.locale)[0]);
      await d.count('.te-where-session', 0);
      expect(await d.glass()).not.toMatch(/\d+\s*(sessions?|个会话)/);
    }),
  ],
  'where-details-share-all': [detailShare('where-details-share-all')],
  'where-details-share-one': [detailShare('where-details-share-one', 1)],
  'where-details-share-all-spoken': [detailShare('where-details-share-all-spoken', undefined, true)],
  'where-details-share-one-spoken': [detailShare('where-details-share-one-spoken', 1, true)],
  'where-details-title-spoken': [spokenTitle('where-details-title-spoken', 'Fix the login')],
  'where-details-session-spoken': [spokenTitle('where-details-session-spoken', null)],
  'where-model-key-comparison': [
    check('the model comparison on Where', d => modelKeyComparison(d, 'where', expect), both('#4646')),
    check('the comparison replaces details', d => modelKeyComparison(d, 'where', expect, details), both('#4646')),
  ],
};

test('the visible, hover and spoken shares use the same sentence', () => {
  for (const locale of LOCALES) for (const scope of ['all', 'one']) {
    const id = 'where-details-share-' + scope;
    expect(words(id + '-spoken', locale)).toEqual(words(id, locale));
  }
});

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
