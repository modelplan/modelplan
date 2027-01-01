// SPDX-License-Identifier: MIT
// #4249, #4239: every Where state in both languages with synthetic sessions and a fixed clock.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { deck, LOCALES, readTable, session, wordsOf, whereData } from '../page-states-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const table = readTable('where');
const ROW = new Map(table.map(row => [row.id, row]));
const words = (id, locale) => wordsOf(table, id, locale);

/* ---------- synthetic situations ---------- */

const open = (d, data, options) => d.open({ data, page: 'where', ...options });
/** Two sessions of one subscription: the first holds `first` of twenty million tokens. */
const pair = (first, options) => whereData(ref => [session('a', first, { ref }),
  session('b', 20_000_000 - first, { ref, project: 'Atlas', first: '2026-12-30T08:00:00Z', last: '2026-12-30T12:00:00Z' })], options);
const share = () => pair(3_600_000);
const underOne = () => pair(100_000);
const running = () => pair(3_600_000, { running: { 0: 41 }, usual: { 0: 86 } });
const idle = () => pair(3_600_000, { running: { 1: 41 } });
const titles = () => whereData(ref => [session('a', 3_600_000, { ref }),
  session('b', 2_400_000, { ref, first: '2026-12-28T09:10:00Z', last: '2026-12-28T10:00:00Z' }),
  session('c', 1_200_000, { ref, title: 'Fix the login', last: '2026-12-30T11:00:00Z' })]);
const noProject = () => whereData(ref => [session('a', 3_600_000, { ref, state: 'hidden' }),
  session('b', 2_400_000, { ref, state: 'none', kind: 'none', last: '2026-12-30T12:00:00Z' })]);
const hiddenNames = () => whereData(ref => [session('a', 3_600_000, { ref, state: 'hidden' })]);
const unknownAccount = () => whereData(ref => [session('a', 16_400_000, { ref }),
  session('b', 3_600_000, { ref: null, project: 'Atlas', last: '2026-12-30T12:00:00Z' })], { unbound: true });
const nothing = () => whereData(() => []);
const notAllowed = () => whereData(() => [], { waiting: ['codex'] });

/** Opens one session's details, as the table's rows with details say: a press on its title. */
const details = async (d, total) => d.session(total).locator('[role=rowheader] b').click();

/* ---------- the states ---------- */

const check = (name, run) => ({ name, run });

function todayShare(id, subscription) {
  return check('details, hover and speech give the day and scope', async d => {
    const data = whereData(ref => [
      session('a', 3_600_000, { ref }), session('b', 4_400_000, { ref }), session('c', 12_000_000, { ref }),
    ]);
    const [first, , other] = data.history.usage.today.sessions;
    other.subscriptionRef = data.subscriptions[1].subscriptionRef;
    first.tokenShares.push({ base: 'subscription', state: 'known', percent: 45 });
    await open(d, data, { range: 'today', subscription });
    await details(d, '3.6');
    const line = d.page.locator('.te-where-details dd span:has(strong)');
    await expect(line).toHaveText(words(id, d.locale)[0]);
    const hint = ROW.get(id)[d.locale === 'en' ? 'tooltip_en' : 'tooltip_zh'];
    for (const target of [line, d.session('3.6').locator('.te-where-reading > span[title]')]) {
      await expect(target).toHaveAttribute('title', hint);
      await expect(target).toHaveAttribute('aria-label', hint);
    }
  });
}

const STATES = {
  'where-share': [
    check('the session and its token total, without a bar or a quota figure', async d => {
      await open(d, share());
      await expect(d.session('3.6')).toHaveCount(1);
      await expect(d.session('3.6')).toContainText('3.6M');
      await expect(d.session('3.6').locator('.te-bar')).toHaveCount(0);
      await expect(d.session('3.6')).not.toContainText(/quota|额度/i);
    }),
    check('the share of the tokens', async d => {
      await open(d, share());
      await d.rowSays(d.session('3.6'), words('where-share', d.locale)[1]);
    }),
    check('the column heading', async d => {
      await open(d, share());
      await d.says(words('where-share', d.locale)[0]);
    }),
    check('the token total under the share', async d => {
      await open(d, share());
      await d.rowSays(d.session('3.6'), words('where-share', d.locale)[2]);
    }),
  ],
  'where-share-today-all': [todayShare('where-share-today-all')],
  'where-share-today-one': [todayShare('where-share-today-one', 1)],
  'where-partial-price': [
    check('the price hover and speech explain the missing prices', async d => {
      const data = share();
      Object.assign(data.history.usage.today.sessions[0], { costState: 'partial', costUsd: 4.2 });
      await open(d, data);
      await details(d, '3.6');
      const price = d.page.locator('.te-where-details dd span[title]').filter({ hasText: '$4.20' });
      const hint = words('where-partial-price', d.locale)[0];
      await expect(price).toHaveAttribute('title', hint);
      await expect(price).toHaveAttribute('aria-label', hint);
    }),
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
    }),
  ],
  'where-running-speed': [
    check('the row says it is running', async d => {
      await open(d, running());
      await d.rowSays(d.session('3.6'), words('where-running-speed', d.locale)[0]);
    }),
    check('the speed and the usual speed', async d => {
      await open(d, running());
      await d.rowSays(d.session('3.6'), words('where-running-speed', d.locale)[1]);
    }),
    check('no bare run time', async d => {
      await open(d, running());
      await expect(d.session('3.6')).not.toContainText(/3\s*(h|时)/, { timeout: 1000 });
    }),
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
    }),
  ],
  'where-title-project': [
    check('a given title stays', async d => {
      await open(d, titles());
      await expect(d.session('1.2')).toContainText('Fix the login');
    }),
    check('the project and the time of today', async d => {
      await open(d, titles());
      await d.rowSays(d.session('3.6'), words('where-title-project', d.locale)[0]);
    }),
    check('the project and the date of another day', async d => {
      await open(d, titles());
      await d.rowSays(d.session('2.4'), words('where-title-project', d.locale)[1]);
    }),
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
    }),
    check('an unknown project', async d => {
      await open(d, noProject());
      await d.rowSays(d.session('2.4'), words('where-title-no-project', d.locale)[0]);
    }),
  ],
  'where-spoken-title': [
    check('both fallback titles name the first record', async d => {
      const data = titles();
      const [first, second] = data.history.usage.today.sessions;
      Object.assign(first, { firstObservedAt: second.firstObservedAt, projectLabel: null, projectState: 'hidden' });
      await open(d, data);
      const [project, unnamed] = words('where-spoken-title', d.locale);
      await expect(d.session('2.4')).toHaveAttribute('aria-label', project);
      await expect(d.session('3.6')).toHaveAttribute('aria-label', unnamed);
    }),
  ],
  'where-project-hidden': [
    check('the projects list says the name is hidden', async d => {
      await open(d, hiddenNames());
      await expect(d.page.locator('[data-role=te-where-projects] li')).toContainText(words('where-project-hidden', d.locale)[0]);
      await details(d, '3.6');
      await expect(d.page.locator('[data-role=te-where-details]')).toContainText(words('where-project-hidden', d.locale)[0]);
      await d.never('Workshop');
    }),
  ],
  'where-unknown-account-note': [
    check('both sessions are listed', async d => {
      await open(d, unknownAccount());
      await expect(d.session('16.4')).toHaveCount(1);
      await expect(d.session('3.6')).toHaveCount(1);
    }),
    check('the note', async d => {
      await open(d, unknownAccount());
      await d.says(words('where-unknown-account-note', d.locale)[0]);
    }),
    check('the whole sentence on hover', async d => {
      await open(d, unknownAccount());
      const row = ROW.get('where-unknown-account-note');
      await d.count(`[data-role=te-screen] [title="${d.locale === 'en' ? row.tooltip_en : row.tooltip_zh}"]`, 1);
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
      await d.says(words('where-account-unknown', d.locale)[0]);
    }),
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
};

test('every state of the table has checks', () => {
  expect(Object.keys(STATES)).toEqual(table.map(row => row.id));
});

for (const locale of LOCALES) {
  test(`Where retains the delivery day and emphasizes the share through comparison (${locale})`, async ({ page }) => {
    const d = deck(page, locale, { expect });
    const data = share();
    data.calculatedOn = '2026-12-29';
    const [record] = data.history.usage.recent7d.sessions;
    record.firstObservedAt = '2026-12-29T09:10:00Z';
    record.lastObservedAt = '2026-12-29T12:15:00Z';
    const { sessionRef, source, subscriptionRef, model, effort, projectLabel, lastObservedAt } = record;
    data.details.recentSessions = [{ sessionRef, source, subscriptionRef, model, effort, projectLabel, lastObservedAt }];
    await open(d, data);
    const date = page.locator('[data-role=te-where-retained]');
    await expect(date).toBeVisible();
    const short = await date.innerText(), full = await date.getAttribute('title');
    expect(full).toContain('2026');
    await details(d, '3.6');
    const figure = page.locator('.te-where-details dd strong');
    await expect(figure).toHaveText('18%');
    await expect(date).toHaveText(short);
    await expect(date).toHaveAttribute('title', full);
    await page.locator('[data-role=te-model-key]').first().click();
    await expect(page.locator('.te-comparison')).toBeVisible();
    await expect(date).toBeVisible();
    await expect(date).toHaveText(short);
    await expect(date).toHaveAttribute('title', full);
  });

  test(`Where names an unknown account once in the selected scope (${locale})`, async ({ page }) => {
    const d = deck(page, locale, { expect });
    await open(d, unknownAccount(), { subscription: 1 });
    const group = page.locator('.te-where-unconfirmed');
    await expect(group).toContainText(locale === 'en' ? 'Unknown account' : '账号不明');
    await expect(group).not.toContainText(/\d/);
    await expect(page.locator('[data-role=te-where-account]')).toHaveText(words('where-unknown-account-note', locale)[0]);
    await d.never(locale === 'en' ? 'without an account' : '没对上账号');
  });

  test(`An unknown account's model opens Models and Back restores the row (${locale})`, async ({ page }) => {
    const d = deck(page, locale, { expect });
    await open(d, unknownAccount());
    const row = d.session('3.6');
    await expect(row.locator('.te-where-tool [role=link]')).toHaveCount(0);
    const link = row.locator('.te-where-model [role=link]');
    await expect(link.locator('.te-lead-mark')).toBeVisible();
    await link.click();
    await expect(page.locator('[data-role=te-page-key]').nth(3)).toHaveAttribute('aria-pressed', 'true');
    await page.locator('[data-back]').click();
    await expect(row).toBeVisible();
    await expect(row).toBeFocused();
  });
}

for (const row of table) for (const locale of LOCALES) {
  test(`state ${row.id} (${locale})`, async ({ page }) => {
    for (const c of STATES[row.id]) await test.step(c.name, () => c.run(deck(page, locale, { expect })));
  });
}
