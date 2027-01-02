// SPDX-License-Identifier: MIT
// #4249: the Deck's Alerts list and key in the states of one table (tests/shared/states/alerts.json), in both languages,
// ahead of #4224. The words come from the table, not from here; the alert sentences themselves stay in their own tables.
// Where the app does not show a row yet, the check is an expected failure (test.fail) and the row carries code_differs.
// No pictures. Fixed clock, synthetic alerts only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { base, deck, LOCALES, NOW, readTable, wordsOf } from '../page-states-fixture.mjs';
import { after, openDeck, resetEvent, scene, SEEN_0920, sub, win } from '../quota-states-fixture.mjs';
import { teEdgeFixture } from '../te-edge-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const table = readTable('alerts');
const quota = readTable('quota');
const words = (id, locale) => wordsOf(table, id, locale);

/* ---------- synthetic situations ---------- */

const KEY = '[data-role=te-alert]';
const LIST = '[data-role=te-reminder-list]';
const ITEMS = `${LIST} .te-reminders li`;
const ACTIONS = `${LIST} .te-reminder-action`;

const open = (d, data, options) => d.open({ data, page: 'quota', ...options });
async function openList(d, data, options) {
  await open(d, data, options);
  await d.page.locator(KEY).press('Enter');
  await expect(d.page.locator(LIST)).toBeVisible();
}
const unread = () => teEdgeFixture('alerts-unread', NOW);
const quiet = () => base();
// The engine keeps the same weekly reminder through both failures (#4632).
const weeklyID = 'a'.repeat(32);
function weeklyReading(forecast, failure) {
  const now = after(5, SEEN_0920);
  const weekly = win('week', { left: forecast ? 70 : 15 });
  const tool = sub('codex', { windows: [weekly], observed: SEEN_0920, failure });
  const forecasts = forecast ? { codex: { week: after(60, now) } } : {};
  const reading = scene([tool], { now, forecasts });
  reading.data.projection.unread = { records: [{ id: weeklyID, source: tool.id, subscriptionRef: tool.ref,
    windowId: weekly.kind, severity: forecast ? 'warning' : 'critical', expiresAt: weekly.reset }] };
  return reading;
}

const openWeekly = (d, forecast) => openDeck(d.page, weeklyReading(forecast), d.locale, { expect });

async function keptReading(d, forecast = false) {
  const { receive } = await openWeekly(d, forecast);
  const failed = weeklyReading(forecast, 'network');
  await receive('display', { data: failed.data });
  failed.data.projection.rows[0].accounts[0].lastFailure.at = after(-1, failed.now);
  await receive('display', { data: failed.data });
}

// Quota All shows the time alone. The subscription page names the failure and the last successful read.
async function checkKeptQuotaLine(d, lastRead) {
  await d.page.locator('[data-role=te-subscription]').first().press('Enter');
  const line = d.page.locator('.te-lower h2');
  const cause = wordsOf(quota, 'failed-reading-no-action', d.locale)[0].split(' · ')[0];
  await d.rowSays(line, cause);
  await d.rowSays(line.locator('small'), lastRead);
}

const weeklyRow = d => d.page.locator(`${ITEMS}[data-unread-id="${weeklyID}"]`);
/** The host's word that a newer version is known, and whether this build can update itself. */
const update = canUpdate => ({ appearance: { teUpdateReminder: '00000000-0000-4000-8000-0000000000aa',
  teCanUpdate: canUpdate } });
/** Codex's last read failed because the format changed; the last good reading is still kept. */
const formatFailed = () => {
  const data = base();
  const [row] = data.projection.rows;
  row.state = 'failed';
  Object.assign(row.accounts[0], { valueState: 'retained',
    lastFailure: { code: 'schema_changed', at: new Date(Date.parse(NOW) - 60_000).toISOString() } });
  return data;
};
/** A client that sends no seen list, with a detected tool that waits for permission. */
const waiting = { seen: false, detected: [{ id: 'kimi', name: 'Kimi Code', detected: true, quotaSources: ['runtime'] }] };

const item = (d, name) => d.page.locator(ITEMS).filter({ hasText: name });

/* ---------- the states ---------- */

/** One thing a state must do. `differs` names the languages where the app does not do it yet, and who will change that. */
const check = (name, run, differs = {}) => ({ name, run, differs });

const STATES = {
  'alerts-open': [
    check('the unread alerts are listed', async d => {
      await openList(d, unread());
      await expect(d.page.locator(`${ITEMS}[data-unread=true]`).first()).toBeVisible();
    }),
    check('the hint on closing', async d => {
      await openList(d, unread());
      await d.says(words('alerts-open', d.locale)[0]);
    }),
    check('the note on later alerts', async d => {
      await openList(d, unread());
      await d.says(words('alerts-open', d.locale)[1]);
    }),
    check('not the old hint', async d => {
      await openList(d, unread());
      await d.never(d.locale === 'en' ? 'Press Alerts again to close' : '再按「提醒」收起');
    }),
    check('no "back" before a reset time', async d => {
      await openList(d, unread());
      await d.never('back in');
    }),
  ],
  'alerts-kept-reading-unread': [
    check('the fresh weekly reminder lights the lamp and has the critical colour', async d => {
      await openWeekly(d, false);
      await expect(d.page.locator(KEY)).toHaveAttribute('data-unread', '1');
      await d.page.locator(KEY).press('Enter');
      await expect(weeklyRow(d)).toHaveAttribute('data-level', 'red');
    }),
    check('the kept quota is grey on Quota All', async d => {
      await keptReading(d);
      await expect(d.page.locator('.stale [data-role=reading-number]')).toHaveText('15%');
    }),
    check('the subscription shows the cause and last successful read', async d => {
      await keptReading(d);
      await checkKeptQuotaLine(d, words('alerts-kept-reading-unread', d.locale)[0]);
    }),
    check('the ALERT lamp stays lit', async d => {
      await keptReading(d);
      await expect(d.page.locator(KEY)).toHaveAttribute('data-unread', '1', { timeout: 1000 });
    }),
    check('the unread row keeps its critical colour', async d => {
      await keptReading(d);
      await d.page.locator(KEY).press('Enter');
      await expect(weeklyRow(d)).toHaveAttribute('data-unread', 'true', { timeout: 1000 });
      await expect(weeklyRow(d)).toHaveAttribute('data-level', 'red');
    }),
    check('closing acknowledges the shown reminder', async d => {
      await keptReading(d);
      const key = d.page.locator(KEY);
      await key.press('Enter');
      await expect(d.page.locator(LIST)).toBeVisible();
      await key.press('Enter');
      const ids = await d.page.evaluate(() => window.sent.filter(m => m.action === 'unreadAck').map(m => m.ids));
      expect(ids).toEqual([[weeklyID]]);
    }),
  ],
  'alerts-kept-reading-forecast': [
    check('the fresh reading has a forecast reminder at 70%', async d => {
      await openWeekly(d, true);
      await d.page.locator(KEY).press('Enter');
      await expect(weeklyRow(d)).toHaveAttribute('data-forecast', 'true');
    }),
    check('the subscription shows the cause and last successful read for the kept forecast', async d => {
      await keptReading(d, true);
      const lastRead = words('alerts-kept-reading-forecast', d.locale)[0].split(' · ')[1];
      await checkKeptQuotaLine(d, lastRead);
    }),
    check('the unread row shows the kept weekly percentage and last successful read', async d => {
      await keptReading(d, true);
      await d.page.locator(KEY).press('Enter');
      await expect(weeklyRow(d)).toHaveAttribute('data-unread', 'true', { timeout: 1000 });
      await d.rowSays(weeklyRow(d), words('alerts-kept-reading-forecast', d.locale)[0]);
    }),
    check('the kept forecast has no run-out warning', async d => {
      await keptReading(d, true);
      await d.page.locator(KEY).press('Enter');
      await expect(d.page.locator(LIST)).toBeVisible();
      await d.count(`${ITEMS}[data-forecast=true]`, 0);
      await d.never(d.locale === 'en' ? 'runs out' : '用完');
    }),
  ],
  'alerts-update-available': [
    check('one row about the update', async d => {
      await openList(d, quiet(), update(true));
      await expect(item(d, 'ModelPlan')).toHaveCount(1);
    }),
    check('what the row says', async d => {
      await openList(d, quiet(), update(true));
      await expect(item(d, 'ModelPlan')).toContainText(words('alerts-update-available', d.locale)[0], { timeout: 1000 });
    }),
    check('its one button', async d => {
      await openList(d, quiet(), update(true));
      await expect(d.page.locator(ACTIONS)).toHaveCount(1);
      await expect(d.page.locator(ACTIONS)).toContainText(words('alerts-update-available', d.locale)[1], { timeout: 1000 });
    }),
    check('no button without an updater', async d => {
      await openList(d, quiet(), update(false));
      await expect(d.page.locator(ACTIONS)).toHaveCount(0, { timeout: 1000 });
    }),
  ],
  'alerts-format-failed': [
    check('the failed read has its row, without a view of an update', async d => {
      await openList(d, formatFailed(), { appearance: { teCanUpdate: true } });
      await expect(item(d, 'Codex')).toHaveCount(1);
      await d.never(words('alerts-update-available', d.locale)[1]);
    }),
    check('no check beside a known update or without an updater', async d => {
      for (const options of [update(true), { appearance: { teCanUpdate: false } }]) {
        await openList(d, formatFailed(), options);
        await expect(item(d, 'Codex').locator('[data-act=update]')).toHaveCount(0);
        await expect(item(d, 'Codex').locator('[data-act=reminder-settings]')).toHaveCount(1);
      }
    }),
    check('the check for updates', async d => {
      await openList(d, formatFailed(), { appearance: { teCanUpdate: true } });
      await expect(item(d, 'Codex').locator('button')).toHaveCount(1);
      await expect(item(d, 'Codex').locator('[data-act=reminder-settings]')).toHaveCount(0);
      await expect(item(d, 'Codex').locator('button').filter({ hasText: words('alerts-format-failed', d.locale)[0] }))
        .toHaveCount(1, { timeout: 1000 });
    }),
  ],
  'alerts-none-unread': [
    check('the key says so on hover', async d => {
      await open(d, quiet());
      await expect(d.page.locator(KEY)).toHaveAttribute('title', words('alerts-none-unread', d.locale)[0], { timeout: 1000 });
    }),
    check('the key is not lit', async d => {
      await open(d, quiet());
      await expect(d.page.locator(KEY)).toHaveAttribute('data-unread', '0');
    }),
  ],
  'alerts-empty': [
    check('no alert is listed', async d => {
      await openList(d, quiet());
      await d.count(ITEMS, 0);
    }),
    check('the empty list says how to close', async d => {
      await openList(d, quiet());
      await expect(d.page.locator(LIST).locator('small')).toHaveText(
        d.locale === 'en' ? 'Press Alerts again to close' : '再按「提醒」收起');
    }),
    check('the empty words', async d => {
      await openList(d, quiet());
      await d.says(words('alerts-empty', d.locale)[0]);
    }),
  ],
  'alerts-waiting-permission': [
    check('the waiting tool keeps its row, without a figure', async d => {
      await openList(d, quiet(), waiting);
      const row = item(d, 'Kimi Code');
      await expect(row).toHaveCount(1);
      for (const word of words('alerts-waiting-permission', d.locale)) await expect(row).toContainText(word);
      await expect(row).not.toContainText('%');
    }),
  ],
  'alerts-announced-reset': [
    check('the announcement wording', async d => {
      const data = quiet();
      const event = resetEvent('announced', '2027-01-01T16:00:00Z');
      event.publishedAt = '2026-12-30T12:20:00Z';
      event.expiresAt = '2027-01-02T16:00:00Z';
      event.schedule.precision = 'window';
      data.details.resetEvents = [event];
      await openList(d, data);
      const alert = d.page.locator(`${LIST} [data-news]`);
      await expect(alert).toHaveCount(1);
      await expect(alert).toContainText(words('alerts-announced-reset', d.locale)[0], { timeout: 1000 });
    }, { 'zh-CN': '#4384' }),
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
