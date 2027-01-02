// SPDX-License-Identifier: MIT
// #3016: the Deck's Quota page in every state of one table (tests/shared/states/quota.json), in both languages. The words a
// state must show come from the table, not from here. Where main differs from design v5 the check is an expected failure
// (test.fail) naming the pull request that changes the code. No pictures. Fixed clock, synthetic subscriptions only.
import { readFileSync } from 'node:fs';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { edgeClock, teEdgeFixture } from '../te-edge-fixture.mjs';
import { after, FRI_1530, FRI_2042, HOURS_2, openDeck, resetEvent, scene, screenText,
  SEEN_0920, SEEN_1218, sub, THU_1242, weekdayPeaks, win } from '../quota-states-fixture.mjs';
import { cutLines } from '../text-fit.mjs';
import { modelKeyComparison } from '../page-states-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const table = JSON.parse(readFileSync(new URL('../../shared/states/quota.json', import.meta.url), 'utf8'));
const ROW = new Map(table.map(row => [row.id, row]));
const LOCALES = ['en', 'zh-CN'];

/* ---------- the table's words, cut where the page shows them apart ---------- */

/** The clauses of a row in one language. */
const words = (id, locale) => locale === 'en' ? ROW.get(id).en.split('; ') : ROW.get(id).zh.split('；');
/** The key labels of a row: the action column reads "中文 / English; 中文 / English". */
const keys = (id, locale) => ROW.get(id).action.split('; ')
  .map(pair => pair.split(' / ')[locale === 'en' ? 1 : 0].replace(' ⏎', ''));
const fill = (text, name) => text.replace(/\{(?:name|名称)\}/g, name);
const around = text => text.split(/\{[^}]*\}/).map(part => part.trim()).filter(Boolean);
const trailingNote = /\s?[（(][^（()）]*[）)]$/;
const withoutNotes = text => text.replace(/\s?[（(][^（()）]*[）)]/g, '').trim();
/** The calm row gives one sentence for one subscription, one for several, and one basis for both. */
function calm(locale) {
  const [one, several] = words('conclusion-calm', locale)[0].split(/\s*\/\s*/);
  const basis = several.match(trailingNote)[0];
  return { one: withoutNotes(one) + basis, several: withoutNotes(several.slice(0, -basis.length)) + basis };
}
const usageWord = locale => ({ en: 'Usage', 'zh-CN': '用量' })[locale];
/** The heading of the All view's fourth column. */
const lastColumn = locale => words('current-all', locale)[1].split(' / ')[2];

/* ---------- what the page shows ---------- */

// Two elements of one line are read apart; after a full-width comma the glass shows no space between them.
const flat = text => text.replace(/\s+/g, ' ').replace(/ (?=[（；])/g, '').replace(/(?<=，) /g, '').trim();
const escaped = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A word of the table as the page may set it: any capitalisation, never as part of a longer English word or number. */
const pattern = word => new RegExp((/^[a-z0-9]/i.test(word) ? '(?<![a-z0-9])' : '') + escaped(flat(word)) +
  (/[a-z0-9]$/i.test(word) ? '(?![a-z0-9])' : ''), 'i');

const TITLE = '[data-role=te-screen] .te-screen-title b';
const ROWS = '.te-quota-home-row';
const NAMES = `${ROWS} .te-reading-name`;
const STATUS = `${ROWS} strong small.te-name`;
const COLUMNS = '.te-quota-home-labels small';
const CELLS = `${ROWS} [data-role=quota-value]`;
const RESETS = `${CELLS} small`;
const VALUES = `${CELLS} [data-role=reading-number]`;
const LINE = '.te-lower h2';
// P2-44 draws the empty state, with its keys, in the upper glass.
const BUTTONS = ':is(.te-lower, .te-empty-state) button[data-act]:not([data-act^=tape-])';
const LANES = '[data-role=tape-lane]';
const LEGEND = '[data-role=te-peak-note]';

function deck(page, locale) {
  const d = {
    page, locale,
    async open(what) { d.what = what; Object.assign(d, await openDeck(page, what, locale, { expect })); },
    glass: async () => flat(await screenText(page)),
    /** Each element's text, with its <small> parts set apart as they are on the glass. */
    texts: async selector => (await page.locator(selector).evaluateAll(all => all.map(element => {
      const copy = element.cloneNode(true);
      for (const small of copy.querySelectorAll('small')) small.prepend(' ');
      return copy.textContent;
    }))).map(flat),
    async says(word, selector) {
      const text = selector ? (await d.texts(selector)).join(' ') : await d.glass();
      expect(text, `${selector ?? 'the glass'} says "${word}"`).toMatch(pattern(word));
    },
    async never(word) { expect(await d.glass(), `the glass does not say "${word}"`).not.toMatch(pattern(word)); },
    /** One element reads exactly this, so a longer wording does not pass. */
    async reads(selector, word) {
      expect((await d.texts(selector)).map(text => text.toLowerCase()), `${selector} reads "${word}"`)
        .toContain(flat(word).toLowerCase());
    },
    count: (selector, n) => expect(page.locator(selector)).toHaveCount(n),
    sent: async () => (await page.evaluate(() => window.sent)).filter(message => message.action).map(message => message.action),
    labels: async () => (await d.texts(BUTTONS)).map(label => label.replace(' ⏎', '')),
    async press(act, action) {
      await page.locator(`:is(.te-lower, .te-empty-state) button[data-act="${act}"]`).click();
      await expect.poll(d.sent).toContain(action);
    },
    /** A row of the list opens that subscription's page. */
    async openRow(name = 'Codex') {
      await page.locator(ROWS).filter({ hasText: name }).click();
      await expect(page.locator(TITLE)).toHaveText(fill(words('current-one', locale)[0], name));
      expect(await d.sent()).toContain('scopeSelect');
    },
    async noRowsOrStrip() { await d.count(ROWS, 0); await d.count('[data-role=quota-tape]', 0); },
    /** Nothing of this subscription: no row, no lane, no word in the line under the list. */
    async absent(name) {
      expect((await d.texts(NAMES)).join(' ')).not.toContain(name);
      expect((await d.texts(LANES)).join(' ')).not.toContain(name);
      await d.never(name);
    },
  };
  return d;
}

/* ---------- synthetic situations ---------- */

const two = () => scene([sub('codex'), sub('claude')], { history: true });
const fresh = (count = 1) => scene(['codex', 'claude', 'cursor', 'gemini'].slice(0, count).map(id => sub(id)));
/** One subscription's own page. */
const opened = (subscription, options) => scene([subscription], { scope: subscription.id, ...options });
const failed = (failure, extra) => sub('codex', { observed: SEEN_0920, failure, ...extra });
const expired = (failure, id = 'codex') => sub(id, { observed: SEEN_1218, failure, expired: true });
const runningOut = () => sub('codex', { windows: [win('five'), win('week', { left: 12 })] });
const runOut = { codex: { week: FRI_1530 } };
/** Both windows used up: the five hours return in two hours, the week on Thursday. */
const usedUp = () => sub('codex', { windows: [win('five', { left: 0, reset: HOURS_2 }), win('week', { left: 0, reset: THU_1242 })] });
const wallet = { api: true, windows: [], credits: { balance: 12.5, currency: 'CNY' } };

// The note fills its column. Measure the text itself for the gap to the next column.
function textBounds(node) {
  const range = document.createRange();
  range.selectNodeContents(node);
  return range.getBoundingClientRect().toJSON();
}

async function checkSpendAlignment(row, locale) {
  const [, billing, reset] = words('prepaid-balance', locale);
  const note = row.locator('.te-home-usage-value small');
  await expect(note).toHaveText(reset);
  await expect(note).toHaveAttribute('title', billing + ' · ' + reset);
  const amount = row.locator('.te-home-usage-value b');
  const model = row.locator('.te-home-usage-detail .te-home-line-one');
  const detail = row.locator('.te-home-usage-detail .te-home-line-two');
  expect((await note.boundingBox()).x).toBe((await amount.boundingBox()).x);
  expect((await detail.boundingBox()).x).toBe((await model.boundingBox()).x);
  expect(await detail.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
}
const zcode = () => sub('zai', { ref: '0000000000000039' });
/** The nearest reset belongs to the last of six, so the line under the first page is about the second. */
const six = () => scene(['codex', 'claude', 'cursor', 'gemini', 'kimi', 'antigravity']
  .map((id, i) => sub(id, { windows: [win('five'), win('week', { reset: after((6 - i) * 1440) })] })));
const nextReset = status => scene([sub('codex', { windows: [win('five'), win('week', { reset: after(6 * 1440) })] })],
  { resetEvents: [resetEvent(status, FRI_2042)] });
const eventKeys = async d => {
  await d.count('.te-lower [data-act=tape-previous]', 1);
  await d.page.locator('.te-lower [data-act=tape-next]').click();
  await expect.poll(d.sent).toContain('deckTape');
};

/** A forecast that says these subscriptions last to their reset. */
const lasting = (...ids) => Object.fromEntries(ids.map(id => [id, { five: null, week: null }]));
/** The week of one subscription runs out this many minutes from now; it resets four days from now. */
const weekOut = minutes => ({ codex: { week: after(minutes) } });
const early = minutes => [sub('codex', { windows: [win('five'), win('week', { left: 30 })] }), { forecasts: weekOut(minutes) }];
const column4 = () => scene([sub('codex')], { forecasts: lasting('codex') });
/** The All view of the subscription and forecasts of `early`. */
const overviewOf = ([subscription, options]) => scene([subscription], options);
/** The statement of one row, in the clauses the page sets apart. */
async function statement(d, id) {
  for (const clause of words(id, d.locale)) {
    // Where the Chinese hour line is too wide, "约" goes, never the unit (#4205).
    if (id === 'all-early-hours' && clause.includes('约 ')) {
      expect(await d.glass()).toMatch(new RegExp(escaped(flat(clause)).replace('约 ', '(约 )?')));
    } else await d.says(clause);
  }
}
/** The page without the token rows of one subscription and without their link to Usage. */
async function noTokenRows(d) {
  await d.count('[data-role=quota-home-single-usage]', 0);
  await d.count('[data-role=te-screen] button[data-act=page1]', 0);
}
/** Moves the time strip forward by `steps` of three hours, from the keyboard. */
async function preview(d, now, steps, forecasts, weekReset) {
  const at = sub('codex', { observed: after(-1, now), windows: [win('five', { reset: after(120, now) }),
    win('week', { left: 12, reset: weekReset })] });
  await d.open(scene([at], { now, forecasts, scope: 'codex' }));
  await d.page.locator('[data-role=quota-tape]').focus();
  for (let step = 0; step < steps; step++) await d.page.keyboard.press('Shift+ArrowRight');
}
/** Wednesday 12:00: nineteen steps of three hours reach Friday 21:00. */
const previewUsedUp = d => preview(d, '2026-12-23T12:00:00Z', 19, { codex: { week: '2026-12-25T15:00:00Z' } },
  '2026-12-27T21:00:00Z');
/** Tuesday 14:00: eight steps reach Wednesday 14:00. */
const previewQuotaLeft = d => preview(d, '2026-12-22T14:00:00Z', 8, {}, '2026-12-27T21:00:00Z');
/** The strip stands at the row's moment: its plate reads the time, and the line's hover text opens as the row does. A
 *  drawn line leaves out the word before the time only where it has no room for it (#4237). */
async function standsAt(d, id) {
  const [opening] = words(id, d.locale)[0].split(' · ');
  const time = opening.slice(opening.indexOf(' ') + 1), line = d.page.locator(LINE);
  await expect(line).toHaveAttribute('title', new RegExp(`^${escaped(opening)}( · |$)`));
  await expect(d.page.locator('.te-tape-ruler-plate')).toHaveText(new RegExp(`^${escaped(time)}›?$`));
  if (await line.locator('[data-role=tape-preview-word]').isVisible()) return d.says(opening);
  const overflows = await line.evaluate(node => {
    const word = node.querySelector('[data-role=tape-preview-word]');
    word.hidden = false;
    const wider = node.scrollWidth > node.clientWidth;
    word.hidden = true;
    return wider;
  });
  expect(overflows, `the line has room for "${opening}"`).toBe(true);
}
/** A week of the Deck on one subscription, with its local history. */
const dayRows = what => scene([sub('codex', what)], { scope: 'codex', history: true });
const pastWeeks = () => dayRows();
/** The same page a week later, so that the newest days are those of the table's dates. */
const laterWeek = now => scene([sub('codex', { observed: after(-1, now),
  windows: [win('five', { reset: after(120, now) }), win('week', { reset: after(4 * 1440, now) })] })],
{ scope: 'codex', history: true, now });

/* ---------- a run-out beside an announced reset (#4668) ---------- */

const THU_1600 = '2026-12-24T16:00:00Z';
const FRI_1600 = '2026-12-25T16:00:00Z';
/** A row's words as one sentence. */
const whole = (id, locale) => ROW.get(id)[locale === 'en' ? 'en' : 'zh'];
/** An announced reset that ends at `through`, for both subscriptions of the Codex plan. */
function announcedBy(through) {
  const event = resetEvent('announced', through);
  event.schedule = { from: after(-360, through), through, precision: 'window' };
  return event;
}
/** The subscription and forecasts of `early`, with an announced reset before its regular one. */
const beforeAnnouncement = ([subscription, options], through) =>
  [subscription, { ...options, resetEvents: [announcedBy(through)] }];
const hoverAndSpeech = async d => flat((await d.page.locator('[data-role=te-screen] :is([title], [aria-label])')
  .evaluateAll(all => all.flatMap(element => [element.title, element.getAttribute('aria-label') ?? '']))).join(' '));

/* ---------- the states ---------- */

const CHANGE = 'the change after #2501 (issue #3016)';
const HIDDEN = 'an open question on #3007: what the window hides is still read, so "reading paused" would be untrue';
const UNREADABLE = 'nobody yet: since #3007 the engine sends no such place, and the page shows what it is sent';
const PAGE_4205 = 'the Quota page of design v5 (#4205)';
const both = pr => ({ en: pr, 'zh-CN': pr });
const en = pr => ({ en: pr });
const zh = pr => ({ 'zh-CN': pr });
const NOT_BUILT = both(PAGE_4205);
const ANNOUNCED_BESIDE_RUN_OUT = both('#4668');
/** One statement of the All view's fourth column. */
const column = (id, open) => check('column 4 says it', async d => { await open(d); await statement(d, id); }, NOT_BUILT);
/** A statement beside a window of one subscription. */
const beside = (id, what) => check('the window says it', async d => {
  await d.open(opened(...what()));
  await d.says(words(id, d.locale)[0]);
}, NOT_BUILT);
/** A row of one subscription's page whose clauses the page does not show yet. */
const shows = (id, what) => check('the row says it', async d => {
  await d.open(what());
  for (const clause of words(id, d.locale)) await d.says(clause);
}, NOT_BUILT);
/** One thing a state must do. `differs` names the languages where main does not do it yet, and who will change that. */
const check = (name, run, differs = {}) => ({ name, run, differs });
// A check that opens several Decks or measures a different viewport needs its own page.
const separate = (name, run) => ({ ...check(name, run), separate: true });

const justReset = (id, view) => ['week', 'five'].map((kind, index) =>
  check(`the ${kind} window just reset`, async d => {
    const reset = after((kind === 'week' ? 7 * 1440 : 300) - 5);
    const subscription = sub('codex', { windows: [win(kind, { reset })] });
    await d.open(view(subscription));
    await d.says(words(id, d.locale)[0].split(' / ')[index]);
  }, both('#4257')));

const STATES = {
  'current-all': [
    check('title, weekly column and reset time', async d => {
      await d.open(two());
      const [title, columns, reset] = words('current-all', d.locale), [, week] = columns.split(' / ');
      await d.reads(TITLE, title);
      await d.reads(COLUMNS, week);
      await d.reads(RESETS, reset);
    }),
    check('the fourth column is headed with the question', async d => {
      await d.open(two());
      await d.reads(COLUMNS, lastColumn(d.locale));
    }, NOT_BUILT),
    check('the five-hour heading', async d => {
      await d.open(two());
      await d.reads(COLUMNS, words('current-all', d.locale)[1].split(' / ')[0]);
    }),
    check('name, plan and both windows with bar', async d => {
      await d.open(two());
      expect(await d.texts(NAMES)).toEqual(['Codex', 'Claude Code']);
      expect(await d.texts(VALUES)).toEqual(['75%', '75%', '75%', '75%']);
      await d.count(`${CELLS} .te-bar`, 4);
      await d.count(STATUS, 2);
    }),
    check('no token figures', async d => {
      await d.open(two());
      expect(await d.glass()).not.toMatch(/\d ?[KM](?![a-z])/i);
    }, NOT_BUILT),
    check('a row opens its subscription', async d => { await d.open(two()); await d.openRow(); }),
  ],
  'all-lasts': [column('all-lasts', d => d.open(column4()))],
  'all-early': [column('all-early', d => d.open(overviewOf(early(2 * 1440))))],
  'all-early-hours': [column('all-early-hours', d => d.open(overviewOf(early(4 * 1440 - 18 * 60))))],
  'all-used-up': [column('all-used-up', d => d.open(scene([sub('codex', {
    windows: [win('five', { left: 0, reset: HOURS_2 }), win('week')] })])))],
  'all-model-used-up': [column('all-model-used-up', d => d.open(scene([sub('claude', {
    windows: [win('five'), win('week'), win('week', { left: 0, reset: HOURS_2, model: 'opus' })] })])))],
  'all-models-used-up': [column('all-models-used-up', d => d.open(scene([sub('claude', {
    windows: [win('five'), win('week'), win('week', { left: 0, reset: HOURS_2, model: 'opus' }),
      win('week', { left: 0, reset: HOURS_2, model: 'sonnet' })] })])))],
  'all-paid-use': [column('all-paid-use', d => d.open(scene([overage()])))],
  'all-just-reset': justReset('all-just-reset', subscription => scene([subscription])),
  'all-cannot-tell': [column('all-cannot-tell', d => d.open(scene([sub('codex')])))],
  'all-unreadable': [
    check('the row keeps its reason', async d => {
      await d.open(unreadable());
      await expect(d.page.locator(ROWS).filter({ hasText: 'Claude Code' })).toHaveCount(1);
    }),
    check('column 4 is empty', async d => {
      await d.open(unreadable());
      const row = flat(await d.page.locator(ROWS).filter({ hasText: 'Claude Code' }).innerText());
      for (const id of ['all-lasts', 'all-early', 'all-used-up', 'all-model-used-up', 'all-paid-use', 'all-cannot-tell']) {
        expect(row).not.toMatch(pattern(words(id, d.locale)[0]));
      }
      expect(row).not.toMatch(/usage|no record|用量|没有记录|\d ?[KM](?![a-z])/i);
    }, NOT_BUILT),
  ],
  'current-one': [
    check('title', async d => {
      await d.open(one());
      await d.reads(TITLE, fill(words('current-one', d.locale)[0], 'Codex'));
    }),
    check('the window names', async d => {
      await d.open(one());
      for (const window of words('current-one', d.locale)[1].split(' / ')) await d.says(window);
    }, zh(PAGE_4205)),
    check('what is left and the time to the reset', async d => {
      await d.open(opened(sub('codex', { windows: [win('five', { left: 60 }), win('week')] })));
      const [, , left, reset] = words('current-one', d.locale);
      await d.says(left);
      await d.says(reset);
    }, NOT_BUILT),
    check('the statement that a window lasts', async d => {
      await d.open(opened(sub('codex'), { forecasts: lasting('codex') }));
      await d.says(words('current-one', d.locale)[4]);
    }, NOT_BUILT),
    check('windows, remaining, reserve and time strip', async d => {
      await d.open(one());
      await d.count('.te-home-window-row.te-window-row', 2);
      expect(await d.texts('.te-window-row [data-role=reading-number]')).toEqual(['90%', '10%']);
      await d.says({ en: 'Spare resets 1×', 'zh-CN': '可重置 1 次' }[d.locale]);
      await d.count(LANES, 2);
    }),
    check('other subscriptions are not shown', async d => { await d.open(one()); await d.never('Claude Code'); }),
    check('a window that runs out shows the gap', async d => {
      await d.open(opened(runningOut(), { forecasts: runOut }));
      await d.page.locator('[data-act=quota-gap]').click();
      await expect(d.page.locator('[data-role=te-quota-gap]')).toBeVisible();
    }),
    check('no token rows and no link to Usage', async d => { await d.open(one()); await noTokenRows(d); }, NOT_BUILT),
  ],
  'one-early': [
    beside('one-early', () => early(2 * 1440)),
    check('"!" beside the window', async d => {
      await d.open(opened(...early(2 * 1440)));
      await expect(d.page.locator('[data-reading$=":week"] .te-warning').first()).toHaveText('!');
    }),
  ],
  'one-early-hours': [beside('one-early-hours', () => early(4 * 1440 - 18 * 60))],
  'one-just-reset': justReset('one-just-reset', opened),
  'one-cannot-tell': [beside('one-cannot-tell', () => [sub('codex')])],
  'show-used': [
    check('the figure says what is used', async d => {
      await d.open(opened(sub('codex', { windows: [win('five', { left: 52 }), win('week', { left: 52 })] }),
        { showUsed: true }));
      await d.says(words('show-used', d.locale)[0]);
    }, zh(PAGE_4205)),
  ],
  'today-used': [shows('today-used', () => dayRows())],
  'today-late': [shows('today-late', () => dayRows())],
  'today-failed': [shows('today-failed', () => dayRows())],
  'today-late-failed': [shows('today-late-failed', () => {
    const kept = failed('network', { observed: '2026-12-23T14:00:00Z' });
    const what = scene([kept], { scope: 'codex', history: true, now: '2026-12-23T14:05:00Z' });
    what.data.history.quotaDays = [{ subscriptionRef: kept.ref, windowId: 'week', kind: 'weekly', usedPercent: 25,
      days: [{ day: what.data.calculatedOn, today: true, state: 'since', usedPercent: 12, since: '2026-12-23T09:10:00Z' }] }];
    return what;
  })],
  'today-nothing': [shows('today-nothing', () => dayRows())],
  'today-no-reading': [shows('today-no-reading', () => dayRows({ observed: '2026-12-22T23:10:00Z' }))],
  'today-incomplete': [shows('today-incomplete', () => dayRows())],
  'days-used': [shows('days-used', () => laterWeek('2026-12-30T10:40:00Z'))],
  'days-late': [shows('days-late', () => laterWeek('2026-12-30T10:40:00Z'))],
  'days-incomplete': [shows('days-incomplete', () => dayRows())],
  'days-first': [
    check('no row of days', async d => {
      await d.open(dayRows());
      await d.never(words('days-used', d.locale)[0]);
    }),
  ],
  'daily-none': [
    check('no row of days', async d => {
      await d.open(opened(sub('cursor'), { history: true }));
      await d.never(words('days-used', d.locale)[0]);
    }),
    check('no token rows', async d => {
      await d.open(opened(sub('cursor'), { history: true }));
      await noTokenRows(d);
    }, NOT_BUILT),
  ],
  'weeks-some': [shows('weeks-some', pastWeeks)],
  'weeks-all-lasted': [shows('weeks-all-lasted', pastWeeks)],
  'weeks-all-out': [shows('weeks-all-out', pastWeeks)],
  'weeks-too-few': [
    check('no sentence of past weeks', async d => {
      await d.open(pastWeeks());
      for (const id of ['weeks-some', 'weeks-all-lasted', 'weeks-all-out']) await d.never(words(id, d.locale)[0]);
    }),
  ],
  'conclusion-calm': [
    check('the sentence for one subscription', async d => { await d.open(fresh(1)); await d.says(calm(d.locale).one, LINE); }, both(CHANGE)),
    check('the sentence for several', async d => { await d.open(fresh(2)); await d.says(calm(d.locale).several, LINE); }, both(CHANGE)),
    check('no subscription is named', async d => {
      await d.open(fresh(2));
      expect((await d.texts(LINE)).join(' ')).not.toMatch(/Codex|Claude Code/);
    }, both(CHANGE)),
    check('previous and next event keys', async d => {
      await d.open(fresh(2));
      await d.count('.te-lower [data-act=tape-previous]', 1);
      await d.count('.te-lower [data-act=tape-next]', 1);
    }),
  ],
  'conclusion-run-out': [
    check('name, window, estimated time and basis', async d => {
      await d.open(scene([runningOut(), sub('claude')], { forecasts: runOut }));
      await d.says(fill(words('conclusion-run-out', d.locale)[0], 'Codex'), LINE);
    }, NOT_BUILT),
    check('"!" on the window, no calm sentence', async d => {
      await d.open(scene([runningOut(), sub('claude')], { forecasts: runOut }));
      await expect(d.page.locator('[data-reading$=":week"] .te-warning').first()).toHaveText('!');
      await d.never(calm(d.locale).one);
      await d.never(calm(d.locale).several);
    }),
    check('the name opens that subscription', async d => {
      await d.open(scene([runningOut(), sub('claude')], { forecasts: runOut }));
      await d.page.locator('.te-tape-event-name').click();
      await expect(d.page.locator(TITLE)).toHaveText(fill(words('current-one', d.locale)[0], 'Codex'));
    }),
  ],
  'run-out-one': [
    check('the line without a name', async d => {
      await d.open(opened(runningOut(), { forecasts: { codex: { week: '2026-12-26T11:30:00Z' } } }));
      await d.says(words('run-out-one', d.locale)[0], LINE);
    }, NOT_BUILT),
  ],
  'run-out-long-name': [
    check('name, window and time; the basis in the hover', async d => {
      await d.open(longRunOut());
      await d.says(words('run-out-long-name', d.locale)[0], LINE);
      const [basis] = words('conclusion-run-out', d.locale)[0].match(trailingNote);
      await d.never(basis.trim());
      expect(await d.page.locator(`${LINE} [title]`).evaluateAll(all => all.map(e => e.title).join(' ')))
        .toContain(basis.trim().slice(1, -1));
    }, NOT_BUILT),
  ],
  'preview-used-up': [
    check('the strip stands at the previewed moment', async d => {
      await previewUsedUp(d);
      await standsAt(d, 'preview-used-up');
    }),
    check('the line says what is likely then', async d => {
      await previewUsedUp(d);
      await d.says(words('preview-used-up', d.locale)[0], LINE);
    }, NOT_BUILT),
  ],
  'preview-quota-left': [
    check('the strip stands at the previewed moment', async d => {
      await previewQuotaLeft(d);
      await standsAt(d, 'preview-quota-left');
    }),
    check('the line says there is quota', async d => {
      await previewQuotaLeft(d);
      await d.says(words('preview-quota-left', d.locale)[0], LINE);
    }, NOT_BUILT),
  ],
  'line-paid-use': [
    check('the return time and that use is billed now', async d => {
      const now = '2026-12-23T06:00:00Z';
      await d.open(scene([sub('codex', { observed: after(-1, now),
        windows: [win('five', { left: 0, full: true, reset: '2026-12-23T07:29:00Z' }), win('week')] })], { now }));
      await d.says(words('line-paid-use', d.locale)[0], LINE);
    }, en(PAGE_4205)),
  ],
  old: [
    check('the age stands in place of the plan', async d => {
      await d.open(old());
      for (const age of words('old', d.locale)[0].split(' / ')) await d.reads(STATUS, age);
      await d.count(`${ROWS}.stale`, 2);
      expect((await d.texts(STATUS)).length).toBe(2);
    }),
    check('no "!" and no running lamp', async d => {
      await d.open(scene([sub('codex', { working: true })]));
      await d.count('[data-role=te-subscription][data-running=true]', 1);
      await d.open(old());
      await d.count('.te-warning', 0);
      await d.count('[data-role=te-subscription][data-running=true]', 0);
    }),
  ],
  'failed-reading-user-must-act': [
    check('the "?" mark', async d => {
      await d.open(opened(failed('login_expired')));
      expect(await d.texts('.te-lower .te-badge')).toEqual([words('failed-reading-user-must-act', d.locale)[0][0]]);
    }),
    check('the cause', async d => {
      await d.open(opened(failed('login_expired')));
      await d.says(words('failed-reading-user-must-act', d.locale)[0].slice(2).split(' · ')[0], LINE);
    }),
    check('the last good read', async d => {
      await d.open(opened(failed('login_expired')));
      await d.says(words('failed-reading-user-must-act', d.locale)[0].split(' · ')[1], LINE);
    }),
    check('what the greyed numbers are', async d => {
      await d.open(opened(failed('login_expired')));
      for (const sentence of words('failed-reading-user-must-act', d.locale).slice(1)) await d.says(sentence);
    }),
    check('the grey numbers', async d => {
      await d.open(opened(failed('login_expired')));
      expect(await d.texts('.stale [data-role=reading-number]')).toEqual(['75%', '75%']);
    }),
    check('the retry key label', async d => {
      await d.open(opened(failed('login_expired')));
      expect(await d.labels()).toContain(keys('failed-reading-user-must-act', d.locale)[0]);
    }),
    check('retry and Subscriptions work', async d => {
      await d.open(opened(failed('login_expired')));
      expect(await d.labels()).toContain(keys('failed-reading-user-must-act', d.locale)[1]);
      await d.press('retry', 'refreshMember');
      await d.press('subscriptions', 'openSettingsSubscriptions');
    }),
    check('no run-out warning and no pace note', async d => {
      await d.open(opened(failed('login_expired'), { forecasts: runOut }));
      await d.count('.te-warning', 0);
      expect((await d.texts('.te-home-window-note')).join('')).toBe('');
    }),
  ],
  'failed-reading-no-action': [
    check('the cause', async d => {
      await d.open(opened(failed('network')));
      await d.says(words('failed-reading-no-action', d.locale)[0].split(' · ')[0], LINE);
    }),
    check('the last good read', async d => {
      await d.open(opened(failed('network')));
      await d.says(words('failed-reading-no-action', d.locale)[0].split(' · ')[1], LINE);
    }),
    check('the grey numbers with the old mark', async d => {
      await d.open(opened(failed('network')));
      expect(await d.texts('.stale [data-role=reading-number]')).toEqual(['75%', '75%']);
    }),
    check('no "?" mark', async d => { await d.open(opened(failed('network'))); await d.count('.te-badge', 0); }),
    check('retry now', async d => {
      await d.open(opened(failed('network'), { forecasts: runOut }));
      expect(await d.labels()).toContain(keys('failed-reading-no-action', d.locale)[0]);
      await d.count('.te-warning', 0);
      await d.press('retry', 'refreshMember');
    }),
  ],
  // The coordinator's table change travels separately in #4212.
  ...ROW.has('failed-reading-app-update') && {
    'failed-reading-app-update': [
      check('one recovery button and no question mark', async d => {
        const id = 'failed-reading-app-update';
        const kept = sub('kiro', { name: 'Kiro', ref: '0000000000000036', failure: 'schema_changed',
          state: 'stale', reason: 'stale_reading', observed: SEEN_0920 });
        const what = opened(kept);
        what.data.projection.rows[0].accounts[0].lastFailure.action = 'update_cli';
        await d.open(what);
        await d.says(words(id, d.locale)[0].split(' · ')[0], LINE);
        await d.count('.te-badge, .te-warning, .te-lower .te-muted', 0);
        for (const teCanUpdate of [false, true]) {
          await d.receive('appearance', { ...d.settings, teCanUpdate });
          const label = keys(id, d.locale)[teCanUpdate ? 0 : 1].replace('without an updater ', '');
          expect(await d.labels()).toEqual([label]);
        }
      }),
    ],
  },
  'failed-no-valid-reading-must-act': [
    check('"?", and no numbers, bars or times', async d => {
      await d.open(opened(expired('login_expired')));
      expect(await d.texts('.te-lower .te-badge')).toEqual(['?']);
      await d.count('[data-role=quota-value], .te-bar', 0);
      expect(await d.glass()).not.toContain('%');
    }),
    check('the cause', async d => {
      await d.open(opened(expired('login_expired')));
      await d.says(words('failed-no-valid-reading-must-act', d.locale)[0].split(' · ')[0], LINE);
    }),
    check('the date of the last good read', async d => {
      await d.open(opened(expired('login_expired')));
      await d.says(words('failed-no-valid-reading-must-act', d.locale)[0].split(' · ')[1], LINE);
    }),
    check('that the numbers have expired', async d => {
      await d.open(opened(expired('login_expired')));
      for (const sentence of words('failed-no-valid-reading-must-act', d.locale).slice(1)) await d.says(sentence);
    }),
    check('the key label', async d => {
      await d.open(opened(expired('login_expired')));
      expect(await d.labels()).toContain(keys('failed-reading-user-must-act', d.locale)[0]);
    }),
    check('one action: retry, or System Settings for a lost permission', async d => {
      await d.open(opened(expired('login_expired')));
      await d.count('.te-lower button[data-primary]', 1);
      await d.press('retry', 'refreshMember');
      await d.open(opened(expired('file_unreadable')));
      expect(await d.labels()).toContain(keys('no-permission-system', d.locale)[0]);
      await d.press('permission', 'openReaderPermissions');
    }),
  ],
  'saved-key-waits': [
    check('the unresolved key and its next step', async d => {
      const what = opened(expired('saved_key_waits', 'opencodego'));
      await d.open(what);
      for (const sentence of words('saved-key-waits', d.locale)) await d.says(sentence, '.te-lower');
      await d.count('[data-role=quota-value], .te-bar', 0);
    }, both('#4291')),
  ],
  'failed-without-last-reading': [
    check('the subscription is not shown', async d => {
      await d.open(scene([sub('claude'), sub('codex', { never: true, failure: 'network' })]));
      expect(await d.texts(NAMES)).toEqual(['Claude Code']);
      await d.absent('Codex');
    }),
  ],
  'failed-no-information-no-action': [
    check('the others stay', async d => {
      await d.open(scene([sub('claude'), sub('zai', { placeholder: true, failure: 'network' })]));
      await d.reads(NAMES, 'Claude Code');
    }),
    check('a place kept for a subscription read before is not shown', async d => {
      await d.open(scene([sub('claude'), sub('zai', { placeholder: true, failure: 'network' })]));
      await d.absent('ZCode');
    }, both(UNREADABLE)),
    check('a subscription whose last reading expired is not shown', async d => {
      await d.open(scene([sub('claude'), expired('network')]));
      await d.absent('Codex');
    }),
  ],
  'all-failed-kept': [
    check('nothing can be read, after network failures', async d => {
      await d.open(allFailed('network'));
      await d.says(words('all-failed-kept', d.locale)[0], LINE);
    }),
    check('nothing can be read, after timeouts', async d => {
      await d.open(allFailed('timeout', 'stale'));
      await d.says(words('all-failed-kept', d.locale)[0], LINE);
    }),
    check('grey rows, no run-out or reset conclusion', async d => {
      await d.open(allFailed('network'));
      await d.count(`${ROWS}.stale`, 2);
      await d.count('.te-warning, .te-tape-event-mark, .te-tape-event-name', 0);
    }),
    check('a row opens its subscription', async d => { await d.open(allFailed('network')); await d.openRow(); }),
  ],
  'never-read': [
    check('not listed, and no "?" mark', async d => {
      await d.open(scene([sub('claude'), sub('codex', { never: true })], { detected: ['codex'] }));
      expect(await d.texts(NAMES)).toEqual(['Claude Code']);
      await d.absent('Codex');
      await d.count('.te-badge, [data-role=never-read]', 0);
    }),
  ],
  'consent-first-run': [
    check('one first-run page', async d => {
      await d.open(firstRun());
      for (const sentence of words('consent-first-run', d.locale)) await d.says(sentence);
    }, both(CHANGE)),
    check('a tool can be opened for review', async d => {
      await d.open(firstRun());
      expect(await d.page.locator('[data-act^="consent-review:"]').count()).toBeGreaterThan(0);
    }),
    check('no quota numbers', async d => {
      await d.open(firstRun());
      await d.count('[data-role=quota-value]', 0);
      expect(await d.glass()).not.toContain('%');
    }),
  ],
  'no-permission-consent-later': [
    check('the tool not yet allowed is not shown', async d => {
      await d.open(scene([sub('codex'), sub('claude', { consent: true })], { detected: ['claude'] }));
      expect(await d.texts(NAMES)).toEqual(['Codex']);
      await d.absent('Claude Code');
      await d.count('[data-act^="consent-review:"]', 0);
    }),
  ],
  'no-permission-system': [
    check('"?" and the cause', async d => {
      await d.open(opened(failed('file_unreadable')));
      expect(await d.texts('.te-lower .te-badge')).toEqual(['?']);
      await d.says(words('no-permission-system', d.locale)[0], LINE);
    }),
    check('where to grant it', async d => {
      await d.open(opened(failed('file_unreadable')));
      await d.reads('.te-lower p', words('no-permission-system', d.locale)[1]);
    }),
    check('the grey numbers', async d => {
      await d.open(opened(failed('file_unreadable')));
      expect(await d.texts('.stale [data-role=reading-number]')).toEqual(['75%', '75%']);
    }),
    check('Open System Settings, no run-out warning', async d => {
      await d.open(opened(failed('file_unreadable'), { forecasts: runOut }));
      expect(await d.labels()).toContain(keys('no-permission-system', d.locale)[0]);
      await d.count('.te-warning', 0);
      await d.press('permission', 'openReaderPermissions');
    }),
  ],
  'no-permission-keychain': [
    check('"?", cause and where to look', async d => {
      await d.open(opened(failed('keychain_denied')));
      expect(await d.texts('.te-lower .te-badge')).toEqual(['?']);
      for (const sentence of words('no-permission-keychain', d.locale)) await d.says(sentence);
    }),
    check('Subscriptions, and no retry key', async d => {
      await d.open(opened(failed('keychain_denied')));
      expect(await d.labels()).toEqual([keys('no-permission-keychain', d.locale)[0]]);
      await d.count('[data-act=retry]', 0);
      await d.press('subscriptions', 'openSettingsSubscriptions');
    }),
  ],
  'hidden-one': [
    check('the Deck leaves it out', async d => {
      await d.open(scene([sub('codex'), sub('claude')], { hidden: ['claude'] }));
      expect(await d.texts(NAMES)).toEqual(['Codex']);
      await d.absent('Claude Code');
    }),
  ],
  'all-hidden': [
    check('says all are hidden', async d => {
      await d.open(allHidden());
      for (const sentence of words('all-hidden', d.locale)) await d.says(sentence);
    }),
    check('Subscriptions, no rows, no strip', async d => {
      await d.open(allHidden());
      expect(await d.labels()).toEqual([keys('all-hidden', d.locale)[0]]);
      await d.noRowsOrStrip();
      await d.press('subscriptions', 'openSettingsSubscriptions');
    }),
  ],
  'some-hidden-rest-empty': [
    check('says there is nothing to show', async d => {
      await d.open(someHidden());
      for (const sentence of words('some-hidden-rest-empty', d.locale)) await d.says(sentence);
    }),
    check('Subscriptions, no rows, no strip', async d => {
      await d.open(someHidden());
      expect(await d.labels()).toEqual([keys('some-hidden-rest-empty', d.locale)[0]]);
      await d.noRowsOrStrip();
      await d.press('subscriptions', 'openSettingsSubscriptions');
    }),
  ],
  'none-has-information': [
    check('says there is nothing to show', async d => {
      await d.open(noneRead());
      await d.says(words('none-has-information', d.locale)[0]);
    }),
    check('Subscriptions, no rows, no strip', async d => {
      await d.open(noneRead());
      expect(await d.labels()).toEqual([keys('none-has-information', d.locale)[0]]);
      await d.noRowsOrStrip();
      await d.press('subscriptions', 'openSettingsSubscriptions');
    }),
  ],
  'no-tool': [
    check('no tool found: says how to add one', async d => {
      await d.open(scene([], { detected: [] }));
      await d.says(words('no-tool', d.locale)[0].split(' / ')[0]);
    }, both(CHANGE)),
    check('readers off: says where to turn them on', async d => {
      await d.open(scene([], { readersOff: true }));
      await d.says(words('no-tool', d.locale)[0].split(' / ')[1]);
    }, both(CHANGE)),
    check('the key opens Settings; no rows, no strip', async d => {
      for (const what of [scene([], { detected: [] }), scene([], { readersOff: true })]) {
        await d.open(what);
        await d.noRowsOrStrip();
        await d.page.locator(BUTTONS).click();
        await expect.poll(async () => (await d.sent()).join()).toMatch(/openSettings/);
      }
    }),
  ],
  reading: [
    check('the waiting line, with nothing else', async d => {
      await d.open(scene([], { busy: true }));
      for (const sentence of words('reading', d.locale)) await d.says(sentence);
      await d.count(BUTTONS, 0);
      await d.noRowsOrStrip();
    }),
  ],
  'used-up': [
    check('"used", an empty bar, no percentage or warning', async d => {
      await d.open(scene([usedUp()], { forecasts: runOut }));
      const used = words('used-up', d.locale)[0];
      expect((await d.texts(VALUES)).map(value => value.toLowerCase())).toEqual([used, used].map(value => value.toLowerCase()));
      await d.count(`${CELLS} .te-bar i.lit`, 0);
      await d.count('.te-warning', 0);
      expect(await d.glass()).not.toContain('%');
    }),
    check('the time until it returns', async d => {
      await d.open(scene([usedUp()]));
      await d.reads(RESETS, words('used-up', d.locale)[1]);
    }, NOT_BUILT),
    check('wait for the reset', async d => {
      await d.open(opened(usedUp()));
      await d.says(words('used-up', d.locale)[2]);
    }),
    check('the line gives the return time', async d => {
      await d.open(scene([usedUp()]));
      await d.says(fill(words('used-up', d.locale)[3], 'Codex'), LINE);
    }, NOT_BUILT),
    check('the name in the line opens it', async d => {
      await d.open(scene([usedUp()]));
      await d.page.locator('.te-tape-event-name').click();
      await expect(d.page.locator(TITLE)).toHaveText(fill(words('current-one', d.locale)[0], 'Codex'));
    }),
  ],
  'used-up-unknown-return': [
    check('"used", no countdown and no time needle', async d => {
      await d.open(unknownReturn());
      await d.reads(VALUES, words('used-up-unknown-return', d.locale)[0]);
      const window = d.page.locator(`${ROWS} [data-reading$=":five"]`);
      await expect(window.locator('.needle')).toHaveCount(0);
      expect(await window.textContent()).not.toMatch(/\d/);
    }),
    check('the unknown time', async d => {
      await d.open(unknownReturn());
      await d.reads(`${ROWS} [data-reading$=":five"] small`, words('used-up-unknown-return', d.locale)[1]);
    }, en(CHANGE)),
  ],
  'paid-use-api': [
    check('today\'s spend', async d => {
      await d.open(scene([sub('gemini', { api: true, windows: [] })], { history: true }));
      await d.says(words('paid-use-api', d.locale)[1], `${ROWS} [data-role=quota-home-usage]`);
    }),
    check('the seven-day spend', async d => {
      await d.open(opened(sub('gemini', { api: true, windows: [] }), { history: true }));
      await d.says(words('paid-use-api', d.locale)[2], '[data-role=quota-home-single-usage]');
    }, en(CHANGE)),
    check('pay as you go, no quota', async d => {
      await d.open(opened(sub('gemini', { api: true, windows: [] }), { history: true }));
      await d.says(words('paid-use-api', d.locale)[0]);
    }, both(CHANGE)),
    check('an estimate at list price', async d => {
      await d.open(opened(sub('gemini', { api: true, windows: [] }), { history: true }));
      await d.says(words('paid-use-api', d.locale)[3]);
    }, both(CHANGE)),
    check('no bars, percentages or reset; the row opens it', async d => {
      await d.open(scene([sub('gemini', { api: true, windows: [] })], { history: true }));
      await d.count(`${ROWS} .te-bar, ${CELLS}`, 0);
      expect(await d.glass()).not.toContain('%');
      await d.openRow('Gemini CLI');
      await d.count('[data-role=quota-value], .te-bar', 0);
    }),
  ],
  'paid-use-overage': [
    check('0% and the overage note with its return', async d => {
      await d.open(opened(overage()));
      await d.says(words('paid-use-overage', d.locale)[0]);
      await d.reads('[data-reading$=":five"] [data-role=reading-number]', '0%');
      await d.open(scene([overage()]));
      await d.reads(VALUES, '0%');
      expect((await d.texts(VALUES)).join(' ')).not.toMatch(pattern(words('used-up', d.locale)[0]));
    }),
  ],
  'prepaid-balance': [
    check('wallet balance, pay as you go, no reset', async d => {
      await d.open(scene([sub('gemini', wallet)], { history: true }));
      const [amount, ...rest] = words('prepaid-balance', d.locale);
      await d.says(amount.slice(amount.indexOf(' ') + 1));
      for (const sentence of rest) await d.says(sentence);
      await d.count(`${ROWS} .te-bar, ${CELLS}`, 0);
      expect(await d.glass()).not.toMatch(/\$\d/);
    }),
    check('the amount', async d => {
      await d.open(scene([sub('gemini', wallet)], { history: true }));
      await d.reads(`${ROWS} .te-payg-value b`, words('prepaid-balance', d.locale)[0].split(' ')[0]);
    }),
    check('the opened row shows the balance', async d => {
      await d.open(scene([sub('gemini', wallet)], { history: true }));
      await d.openRow('Gemini CLI');
      await d.says(words('prepaid-balance', d.locale)[0].split(' ')[0]);
    }),
    // #3289: the engine writes all three; a kept balance says the day it was read.
    separate('the opened row names the balance and when it was read', async d => {
      const label = words('prepaid-balance', d.locale)[0].replace(/^\S+ /, ''), read = d.locale === 'en' ? 'last read' : '上次成功';
      for (const [extra, when] of [[{}, '10:39'], [{ failure: 'network', observed: SEEN_0920 }, '09:20'],
        [{ failure: 'network', observed: SEEN_1218 }, '12/18 09:20'], [{ failure: 'http_401', observed: SEEN_0920 }, '09:20']]) {
        await d.open(opened(sub('gemini', { ...wallet, ...extra }), { history: true }));
        await d.reads('[data-role=quota-home-balance] b', label);
        await d.reads('[data-role=quota-home-balance] b', '¥12.50');
        await d.reads('[data-role=quota-home-balance] small', `${read} ${when}`);
      }
    }),
    // #3289: a kept balance is a kept number, so a failed sign-in follows the row of a reading that asks the user to act.
    separate('a failed sign-in keeps the grey balance and says what grey means', async d => {
      const row = 'failed-reading-user-must-act';
      const colour = () => d.page.locator('[data-role=quota-home-balance] .te-payg-value b').evaluate(node => getComputedStyle(node).color);
      await d.open(opened(sub('gemini', wallet), { history: true }));
      const current = await colour();
      for (const [failure, history] of [['http_401', true], ['login_expired', false]]) {
        await d.open(opened(sub('gemini', { ...wallet, failure, observed: SEEN_0920 }), { history }));
        await d.reads('[data-role=quota-home-balance] b', '¥12.50');
        expect(await colour(), 'the kept balance is greyed').not.toBe(current);
        for (const sentence of words(row, d.locale).slice(1)) await d.says(sentence);
        expect(await d.labels()).toEqual(expect.arrayContaining(keys(row, d.locale)));
        await d.press('retry', 'refreshMember');
        await d.press('subscriptions', 'openSettingsSubscriptions');
      }
    }),
    check('the opened row shows no spend', async d => {
      await d.open(opened(sub('gemini', wallet), { history: true }));
      expect(await d.glass()).not.toMatch(/\$\d/);
    }, both(CHANGE)),
    separate('both spend notes fit beside their Usage links', async d => {
      await d.page.setViewportSize({ width: 580, height: 528 });
      await d.open(opened(sub('gemini', wallet), { history: true }));
      await d.says(words('prepaid-balance', d.locale)[1]);
      const rows = '[data-role=quota-home-single-usage]';
      await d.count(rows, 2);
      for (const row of await d.page.locator(rows).all()) {
        const note = row.locator('.te-home-usage-value small');
        await checkSpendAlignment(row, d.locale);
        const link = row.locator('button[data-act=page1]');
        await expect(link).toBeVisible();
        const bounds = await note.evaluate(textBounds);
        expect(await note.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        expect(bounds.right).toBeLessThan((await link.boundingBox()).x);
      }
    }),
    separate('the spend notes leave room for the share and Usage link', async d => {
      await d.page.setViewportSize({ width: 580, height: 528 });
      await d.open(scene([sub('gemini', wallet), sub('codex'), sub('claude')], { scope: 'gemini', history: true }));
      const rows = '[data-role=quota-home-single-usage]';
      await d.count(rows, 2);
      for (const row of await d.page.locator(rows).all()) {
        const detail = row.locator('.te-home-usage-detail small').filter({ has: d.page.locator('button[data-act=page1]') });
        await expect(detail).toContainText('%');
        await checkSpendAlignment(row, d.locale);
        const note = row.locator('.te-home-usage-value small');
        const label = row.locator('.te-home-window-label small');
        const labelEnd = (await label.evaluate(textBounds)).right;
        const bounds = await note.evaluate(textBounds);
        expect(bounds.x).toBeGreaterThan(labelEnd);
        expect(bounds.x + bounds.width).toBeLessThan((await detail.boundingBox()).x);
      }
    }),
  ],
  'monthly-only': [
    check('the month column, over 30 days', async d => {
      await d.open(scene([sub('codex', { windows: [win('month')] })]));
      await d.reads(COLUMNS, words('monthly-only', d.locale)[0]);
      expect((await d.texts('[data-role=quota-tape]')).join(' ')).toMatch(/30(d|天)/);
      await d.openRow();
    }),
    check('no other column than the question', async d => {
      await d.open(scene([sub('codex', { windows: [win('month')] })]));
      expect((await d.texts(COLUMNS)).filter(Boolean)).toEqual([words('monthly-only', d.locale)[0], lastColumn(d.locale)]);
    }, NOT_BUILT),
    check('every 30 days', async d => {
      await d.open(opened(sub('codex', { windows: [win('month')] })));
      await d.reads('.te-home-window-label small', words('monthly-only', d.locale)[1]);
    }, en(CHANGE)),
  ],
  'monthly-mixed': [
    check('one heading for both, the monthly cell prefixed', async d => {
      await d.open(scene([sub('codex'), sub('claude', { windows: [win('month')] })]));
      const [heading, cell] = words('monthly-mixed', d.locale);
      await d.reads(COLUMNS, heading);
      await d.says(cell);
      expect(await d.texts(NAMES)).toEqual(['Codex', 'Claude Code']);
      await d.openRow('Claude Code');
    }),
  ],
  'monthly-overage': [false, true].map(full => check(
    full ? 'paid until day five, then included' : 'unavailable until day five, then included',
    async d => {
      const [paid, blocked, included] = words('monthly-overage', d.locale);
      const legend = d.page.locator('[data-role=te-tape-legend]');
      await d.page.addInitScript(() => localStorage.setItem('te-tape-hover-help', '1'));
      for (const theme of ['day', 'night']) {
        const month = win('month', { left: 0, full, reset: after(5 * 1440) });
        const plan = sub('copilot', { name: 'Copilot', ref: '0000000000000036', windows: [month] });
        await d.open({ ...opened(plan, { range: '30d' }), theme });
        const bands = d.page.locator('.te-month-track rect');
        await expect(bands).toHaveCount(2);
        const first = bands.first(), second = bands.last();
        await expect(first).toHaveClass(full ? 'te-tape-metered' : 'te-tape-unavailable');
        await expect(first).toHaveAttribute('height', full ? '3' : '1');
        await expect(second).toHaveClass('te-tape-available');
        await expect(second).toHaveAttribute('x', '56.3');
        await expect(second).toHaveAttribute('width', '281.7');
        await first.hover();
        await expect(legend).toBeVisible();
        await expect(legend).toHaveText(pattern(full ? paid : blocked));
        await second.hover();
        await expect(legend).toBeVisible();
        await expect(legend).toHaveText(pattern(included));
      }
    },
  )),
  'announced-reset': [
    check('the announced window', async d => {
      const what = nextReset('announced');
      const event = what.data.details.resetEvents[0];
      event.schedule = { from: '2026-12-23T16:00:00Z', through: '2026-12-25T16:00:00Z', precision: 'range' };
      await d.open(what);
      await d.says(words('announced-reset', d.locale)[0]);
    }, both('#4384')),
    check('a mark on the lane, previous and next event', async d => {
      await d.open(nextReset('announced'));
      await d.count('.te-tape-announced', 1);
      await eventKeys(d);
    }),
  ],
  'announced-reset-short': [
    check('deadline after the window begins', async d => {
      await d.open(nextReset('announced'));
      await d.says(words('announced-reset-short', d.locale)[0].replace('16:00', '20:42'));
    }, both('#4384')),
  ],
  'announced-reset-due': [
    check('the expired window', async d => {
      const what = nextReset('announced');
      what.data.details.resetEvents[0].schedule = { from: after(-60), through: after(-10), precision: 'range' };
      await d.open(what);
      await d.says(words('announced-reset-due', d.locale)[0].replace(/周五 16:00|Fri 16:00/, '10:30'));
    }, both('#4384')),
  ],
  'confirmed-reset': [
    check('previous and next event', async d => {
      await d.open(nextReset('confirmed'));
      await eventKeys(d);
    }),
    check('time before the confirmation', async d => {
      await d.open(nextReset('confirmed'));
      await d.says(words('confirmed-reset', d.locale)[0].replace('03:10', '20:42'));
      // The new announcement drops the suffix. Keep checking the retired words on confirmations.
      const suffix = d.locale === 'en' ? '(unconfirmed)' : '（待确认）';
      await d.never(suffix.match(trailingNote)[0].trim());
    }),
    check('the source beside the confirmation', async d => {
      const what = nextReset('confirmed');
      what.data.details.resetEvents[0].source.links = [{ type: 'aihot', url: 'https://aihot.news/codex-reset' }];
      await d.open(what);
      const label = ROW.get('confirmed-reset').visible_facts.match(/AIHot ↗/)[0];
      await d.says(label, '.te-quota-conclusion');
    }, both('#4384')),
  ],
  'confirmed-reset-no-time': [
    check('the confirmation without an invented clock', async d => {
      const what = nextReset('confirmed');
      const event = what.data.details.resetEvents[0];
      delete event.schedule;
      delete event.confirmedAt;
      delete event.confirmedAtBasis;
      await d.open(what);
      await d.reads('.te-quota-conclusion', words('confirmed-reset-no-time', d.locale)[0]);
    }, both('#4573')),
  ],
  'arrived-reset': [
    check('the account arrival', async d => {
      const what = nextReset('confirmed');
      const event = what.data.details.resetEvents[0];
      event.arrivals = [{ state: 'arrived', arrivedAt: after(-10),
        subscriptionRef: what.data.projection.rows[0].accounts[0].subscriptionRef }];
      await d.open(what);
      await d.says(words('arrived-reset', d.locale)[0].replace(/周五 03:10|Fri 03:10/, '10:30'));
    }, both('#4384')),
  ],
  'announced-reset-preview': [
    check('the full announcement in the mark description', async d => {
      const what = nextReset('announced');
      what.data.details.resetEvents[0].schedule = {
        from: '2026-12-23T16:00:00Z', through: '2026-12-25T16:00:00Z', precision: 'range',
      };
      await d.open(what);
      const mark = d.page.locator('.te-tape-announced');
      const description = await mark.getAttribute('aria-label');
      expect(description).toContain(words('announced-reset-preview', d.locale)[0]);
    }, both('#4384')),
  ],
  'date-reset-today': [
    check('the marker clears the start of the tape', async d => {
      const now = '2026-12-30T10:00:00Z';
      await d.open({ ...scene([], { now }), data: teEdgeFixture('capture-date-reset-today', now) });
      await expect(d.page.locator('.te-tape-announced')).toHaveAttribute('data-tape-left', '8px');
    }),
    check('today replaces the weekday', async d => {
      const now = '2026-12-30T10:00:00Z';
      await d.open({ ...scene([], { now }), data: teEdgeFixture('capture-date-reset-today', now) });
      await d.says(words('date-reset-today', d.locale)[0], '.te-quota-conclusion [data-announced]');
    }),
  ],
  'format-step-no-updater': [
    check('the manual step and the sole button', async d => {
      const what = opened(failed('schema_changed'));
      what.data.projection.rows[0].accounts[0].lastFailure.action = 'update_cli';
      await d.open(what);
      await d.receive('appearance', { ...d.settings, teCanUpdate: false });
      expect(await d.labels()).toEqual(keys('format-step-no-updater', d.locale));
      await d.says(words('format-step-no-updater', d.locale)[0], '.te-lower');
    }, both('#4288')),
  ],
  'peak-known': [
    check('the legend', async d => {
      await d.open(opened(sub('codex'), { peaks: weekdayPeaks('codex') }));
      await d.reads(LEGEND, words('peak-known', d.locale)[0]);
    }, both(CHANGE)),
    check('hatching on one subscription, up to seven days', async d => {
      await d.open(opened(sub('codex'), { peaks: weekdayPeaks('codex') }));
      await expect(d.page.locator('.te-tape-peak').first()).toBeAttached();
      await d.count(LEGEND, 1);
      for (const what of [scene([sub('codex'), sub('claude')], { peaks: weekdayPeaks('codex') }),
        opened(sub('codex'), { peaks: weekdayPeaks('codex'), range: '30d' })]) {
        await d.open(what);
        await d.count(LEGEND, 0);
      }
    }),
  ],
  'peak-unavailable': [
    check('says the rules are unavailable, without hatching', async d => {
      await d.open(opened(zcode()));
      await d.says(words('peak-unavailable', d.locale)[0]);
      await d.count('.te-tape-peak', 0);
    }),
  ],
  'peak-tentative': [
    check('the legend is marked tentative', async d => {
      await d.open(opened(sub('codex'), { peaks: weekdayPeaks('codex', 'tentative') }));
      for (const part of around(words('peak-tentative', d.locale)[0])) await d.says(part, LEGEND);
    }),
  ],
  'rows-1': [
    check('a list of one, not paged; the row opens it', async d => {
      await d.open(fresh(1));
      await d.reads(TITLE, words('current-all', d.locale)[0]);
      await d.count(ROWS, 1);
      await d.count('[data-role=page-index]', 0);
      await d.openRow();
    }),
    check('the single-subscription sentence', async d => {
      await d.open(fresh(1));
      await d.says(words('rows-1', d.locale)[0], LINE);
    }, both(CHANGE)),
  ],
  'rows-2-4': [
    check('one row and lane each, not paged; a row opens it', async d => {
      await d.open(fresh(4));
      await d.reads(TITLE, words('rows-2-4', d.locale)[0]);
      await d.count(ROWS, 4);
      await d.count(LANES, 4);
      await d.count('[data-role=page-index]', 0);
      await d.openRow('Cursor');
    }),
    check('the sentence for several', async d => {
      await d.open(fresh(4));
      await d.says(words('rows-2-4', d.locale)[1], LINE);
    }, both(CHANGE)),
  ],
  'rows-5-plus': [
    check('four rows a page; the line says which page', async d => {
      await d.open(six());
      expect(await d.texts(NAMES)).toEqual(['Codex', 'Claude Code', 'Cursor', 'Gemini CLI']);
      await d.says(words('rows-5-plus', d.locale)[1], LINE);
    }),
    check('the range marker', async d => {
      await d.open(six());
      await d.reads('[data-role=page-index]', words('rows-5-plus', d.locale)[0]);
    }, both(CHANGE)),
    check('the page key turns the page', async d => {
      await d.open(six());
      await d.page.locator('[data-role=te-next]').click();
      await expect(d.page.locator(NAMES)).toHaveText(['Synthetic Five', 'Synthetic Six']);
    }),
  ],
  'long-name': [
    check('the name is cut with an ellipsis, the times are whole', async d => {
      await d.open(scene([sub('codex', { name: LONG_NAME }), sub('claude')]));
      expect(words('long-name', d.locale)[0].endsWith('…')).toBe(true);
      const name = d.page.locator(NAMES).first();
      expect(await name.evaluate(e => getComputedStyle(e).textOverflow)).toBe('ellipsis');
      expect(await name.evaluate(e => e.scrollWidth > e.clientWidth)).toBe(true);
      expect(await cutLines(d.page.locator(RESETS))).toEqual([]);
      await d.openRow(LONG_NAME);
    }),
  ],
  'all-monthly-amount-no-limit': [
    check('the monthly amount template keeps the amount and the month', async d => {
      const [amount] = words('all-monthly-amount-no-limit', d.locale);
      expect(amount).toContain('{amount}');
      expect(amount).toContain(d.locale === 'en' ? 'month' : '本月');
    }),
    check('both no-limit labels', async d => {
      const month = win('month', { left: null, reset: null });
      const what = scene([sub('codex', { windows: [month] })]);
      what.data.projection.rows[0].accounts[0].windows[0].limitKey = 'credits';
      await d.open(what);
      const [, status] = words('all-monthly-amount-no-limit', d.locale);
      await d.says(status, ROWS);
      await d.says(status, LINE);
    }, both('#4637')),
  ],
  'key-removal-unfinished': [
    check('the question mark, cause and next step for a kept reading', async d => {
      // Supply the removal failure as a user action with the engine's own cause and step.
      const what = opened(failed('other', { state: 'needs_action' }));
      const failure = what.data.projection.rows[0].accounts[0].lastFailure;
      const [, enCause, enStep] = words('key-removal-unfinished', 'en');
      const [, zhCause, zhStep] = words('key-removal-unfinished', 'zh-CN');
      Object.assign(failure, {
        class: 'user_must_act', action: 'open_settings_consent',
        text: { en: enCause, zh: zhCause }, nextStep: { en: enStep, zh: zhStep },
      });
      await d.open(what);
      const [badge, cause, step] = words('key-removal-unfinished', d.locale);
      expect(await d.texts('.te-lower .te-badge')).toEqual([badge]);
      await d.says(cause, LINE);
      await d.says(step, '.te-lower');
    }, both('#4633')),
  ],
  'quota-model-key-comparison': [
    check('the model comparison on Quota', d => modelKeyComparison(d, 'quota', expect), both('#4646')),
  ],
  'all-early-announced-reset': [
    check('column 4 and its hover name both times', async d => {
      await d.open(overviewOf(beforeAnnouncement(early(2 * 1440), FRI_1600)));
      const [statementWords, detail, announced] = words('all-early-announced-reset', d.locale);
      await d.says(statementWords);
      await d.says(detail);
      expect(await hoverAndSpeech(d)).toContain(announced);
    }, ANNOUNCED_BESIDE_RUN_OUT),
  ],
  'one-early-announced-reset': [
    check('both times beside the window', async d => {
      await d.open(opened(...beforeAnnouncement(early(2 * 1440), FRI_1600)));
      for (const clause of words('one-early-announced-reset', d.locale)) await d.says(clause);
    }, ANNOUNCED_BESIDE_RUN_OUT),
  ],
  'conclusion-run-out-announced-reset': [
    check('one line with both times', async d => {
      await d.open(scene([runningOut(), sub('claude')], { forecasts: runOut, resetEvents: [announcedBy(THU_1600)] }));
      await d.says(fill(whole('conclusion-run-out-announced-reset', d.locale), 'Codex'), LINE);
    }, ANNOUNCED_BESIDE_RUN_OUT),
  ],
  'run-out-one-announced-reset': [
    check('the line without a name', async d => {
      await d.open(opened(runningOut(),
        { forecasts: { codex: { week: '2026-12-26T11:30:00Z' } }, resetEvents: [announcedBy(THU_1600)] }));
      await d.says(whole('run-out-one-announced-reset', d.locale), LINE);
    }, ANNOUNCED_BESIDE_RUN_OUT),
  ],
  'run-out-announced-reset-hover': [
    check('the full sentence in the hover', async d => {
      await d.open(scene([runningOut(), sub('claude')], { forecasts: runOut, resetEvents: [announcedBy(THU_1600)] }));
      expect(await hoverAndSpeech(d))
        .toContain(fill(whole('run-out-announced-reset-hover', d.locale), 'Codex'));
    }, ANNOUNCED_BESIDE_RUN_OUT),
  ],
};

const LONG_NAME = 'Synthetic subscription with a very long display name';
function one() {
  return scene([sub('codex', { windows: [win('five', { left: 90 }), win('week', { left: 10 })] }), sub('claude')],
    { history: true, scope: 'codex', resetCards: { codex: 1 } });
}
/** Read twelve minutes ago and at 09:20; the first would run out, and has a turn under way. */
function old() {
  return scene([sub('codex', { observed: after(-12), freshUntil: after(-1), working: true,
    windows: [win('five'), win('week', { left: 3 })] }), sub('claude', { observed: SEEN_0920, freshUntil: SEEN_0920 })],
  { forecasts: runOut });
}
function unreadable() {
  return scene([sub('codex'), expired('login_expired', 'claude')]);
}
function longRunOut() {
  return scene([sub('claude', { windows: [win('five'), win('week', { left: 12 })] }), sub('codex')],
    { forecasts: { claude: { week: '2026-12-25T21:00:00Z' } } });
}
function allFailed(failure, state) {
  return scene(['codex', 'claude'].map(id => sub(id, { observed: SEEN_0920, failure, state })),
    { forecasts: runOut, resetEvents: [resetEvent('announced', FRI_2042)] });
}
function firstRun() {
  const ids = ['codex', 'claude', 'cursor'];
  return scene(ids.map(id => sub(id, { consent: true })), { seen: [], detected: ids });
}
function allHidden() { return scene([sub('codex'), sub('claude')], { hidden: ['codex', 'claude'] }); }
function someHidden() { return scene([sub('codex'), sub('claude', { never: true })], { hidden: ['codex'] }); }
function noneRead() { return scene([sub('codex', { never: true }), sub('claude', { never: true })]); }
function unknownReturn() { return scene([sub('codex', { windows: [win('five', { left: 0, reset: null }), win('week')] })]); }
function overage() { return sub('codex', { windows: [win('five', { left: 0, full: true }), win('week')] }); }
/* ---------- the table's rows ---------- */

test('every state of the table has its checks, and every expected failure its note', () => {
  expect(Object.keys(STATES)).toEqual(table.map(row => row.id));
  const unexplained = table.filter(row => STATES[row.id].some(c => Object.keys(c.differs).length) && !row.code_differs);
  expect(unexplained.map(row => row.id)).toEqual([]);
});

for (const row of table) for (const locale of LOCALES) {
  const checks = STATES[row.id] ?? [];
  const passing = checks.filter(c => !c.differs[locale] && !c.separate);
  if (passing.length) test(`state ${row.id} (${locale})`, async ({ page }) => {
    // The wallet checks reopen the Deck for several readings, sign-in failures and spend layouts.
    if (row.id === 'prepaid-balance') test.slow();
    for (const c of passing) await test.step(c.name, () => c.run(deck(page, locale)));
  });
  for (const c of checks.filter(c => c.separate)) test(`state ${row.id} (${locale}), ${c.name}`, async ({ page }) => {
    await c.run(deck(page, locale));
  });
  for (const c of checks.filter(c => c.differs[locale])) test(`state ${row.id} (${locale}), differs: ${c.name}`, async ({ page }) => {
    test.fail(true, `main differs from design v5; changed by ${c.differs[locale]}`);
    await c.run(deck(page, locale));
  });
}

/* ---------- examples written without the table: a situation, and the text on the screen ---------- */

const EXAMPLES = [
  ['five hours 90% left, 45 minutes to go', 'en', () => scene([sub('codex', { windows: [win('five', { left: 90, reset: after(45) }), win('week')] })]),
    ['Codex', '90%', 'In 45m']],
  ['a week that resets in 3 days 5 hours', 'zh-CN', () => scene([sub('codex', { windows: [win('five'), win('week', { reset: after(3 * 1440 + 300) })] })]),
    ['3 天 5 小时后']],
  ['a reading 12 minutes old', 'en', () => scene([sub('codex', { observed: after(-12) })]), ['12m ago']],
  ['the same reading in Chinese', 'zh-CN', () => scene([sub('codex', { observed: after(-12) })]), ['12 分钟前']],
  ['a read that failed at 08:05', 'en', () => scene([sub('codex', { observed: '2026-12-23T08:05:00Z', failure: 'network' })]),
    ["Can't read · 08:05", '75%']],
  ['a read that last worked yesterday', 'zh-CN', () => scene([sub('codex', { observed: '2026-12-22T23:10:00Z', failure: 'network' })]),
    ['读不到 · 上次成功 昨天']],
  ['a wallet holding 8 yuan', 'zh-CN', () => scene([sub('gemini', { api: true, windows: [], credits: { balance: 8, currency: 'CNY' } })]),
    ['¥8.00', '钱包余额', '按量付费']],
  ['an exhausted window that is billed, 30 minutes to go', 'zh-CN',
    () => opened(sub('codex', { windows: [win('five', { left: 0, full: true, reset: after(30) }), win('week')] })),
    ['超额按量 · 30 分钟后恢复', '0%']],
  ['five hours used up until 11:10', 'en', () => scene([sub('codex', { windows: [win('five', { left: 0, reset: after(30) }), win('week')] })]),
    ['Used', '11:10']],
  ['the engine busy before its first answer', 'en', () => scene([], { busy: true }), ['Reading quotas…']],
  ['six subscriptions', 'en', () => six(), ['Quota · All 6', 'Gemini CLI']],
  ['tentative peak hours', 'en', () => opened(sub('codex'), { peaks: weekdayPeaks('codex', 'tentative') }),
    ['10:00–18:00', '(tentative)']],
  ['one monthly window, 12 days to go', 'en', () => scene([sub('codex', { windows: [win('month')] })]), ['Month', 'In 12d']],
  ['a week forecast to run out on Thursday at 09:00', 'en',
    () => scene([runningOut()], { forecasts: { codex: { week: '2026-12-24T09:00:00Z' } } }), ['runs out ~Thu 09:00', '12%']],
  ['two extra resets in reserve', 'zh-CN', () => opened(sub('codex'), { resetCards: { codex: 2 } }), ['可重置 2 次']],
  ['an extra reset confirmed for Saturday 08:15', 'en',
    () => scene([sub('codex', { windows: [win('five'), win('week', { reset: after(6 * 1440) })] })],
      { resetEvents: [resetEvent('confirmed', '2026-12-26T08:15:00Z')] }), ['extra reset Sat 08:15 (confirmed)']],
  ['a Keychain that refuses', 'en', () => opened(failed('keychain_denied')), ['Keychain access needed']],
  ['a service that cannot be reached', 'zh-CN', () => opened(failed('network')), ['连不上服务', '09:20']],
];

for (const [what, locale, make, texts] of EXAMPLES) test(`example: ${what} (${locale})`, async ({ page }) => {
  const d = deck(page, locale);
  await d.open(make());
  for (const text of texts) await d.says(text);
});

/* ---------- rules that hold in every state ---------- */

for (const locale of LOCALES) test(`rule: an old number has its date (${locale})`, async ({ page }) => {
  const d = deck(page, locale);
  for (const [observed, date] of [[SEEN_0920, /09:20/], ['2026-12-22T23:10:00Z', /yesterday|yday|昨天/i], [SEEN_1218, /12\/18/]]) {
    await d.open(scene([sub('codex', { observed }), sub('claude', { observed, failure: 'network' })]));
    for (const status of await page.locator(STATUS).all()) {
      await expect(status).toHaveAttribute('title', date);
      await expect(status).toHaveText(date);
    }
    await d.open(opened(sub('codex', { observed, failure: 'network' })));
    for (const line of await d.texts(`${LINE} small`)) expect(line).toMatch(date);
  }
});

for (const locale of LOCALES) test(`rule: no percentage on a used-up window, 100% left beside it or not (${locale})`, async ({ page }) => {
  const d = deck(page, locale);
  const half = () => sub('codex', { windows: [win('five', { left: 0 }), win('week', { left: 100 })] });
  for (const what of [scene([half()]), opened(half())]) {
    await d.open(what);
    const used = d.page.locator('[data-reading$=":five"]');
    await expect(used.locator('.te-used-up')).toHaveCount(1);
    expect(await used.textContent()).not.toContain('%');
  }
});

/** What a screen states, whatever the language: figures, clock times, keys, marks, rows and lit bar segments. */
async function facts(page) {
  return page.locator('[data-role=te-screen]').evaluate(screen => {
    const all = selector => [...screen.querySelectorAll(selector)];
    const text = screen.textContent;
    return { percentages: (text.match(/\d+%/g) ?? []).sort(), times: (text.match(/\d{1,2}:\d{2}/g) ?? []).sort(),
      keys: all('button[data-act]').map(e => e.dataset.act).sort(), marks: all('.te-badge').map(e => e.textContent),
      rows: all('[role=row]').length, lit: all('.te-bar i.lit').length, lanes: all('[data-role=tape-lane]').length };
  });
}

test('rule: both languages state the same facts', async ({ page }) => {
  test.slow();
  const scenes = { two, one, usedUp: () => scene([usedUp()]), runningOut: () => scene([runningOut()], { forecasts: runOut }),
    old, failed: () => opened(failed('network')), mustAct: () => opened(failed('login_expired')),
    allFailed: () => allFailed('network'), six, announced: () => nextReset('announced'),
    peaks: () => opened(sub('codex'), { peaks: weekdayPeaks('codex') }), firstRun, noneRead };
  for (const [name, make] of Object.entries(scenes)) {
    const seen = [];
    for (const locale of LOCALES) {
      await deck(page, locale).open(make());
      seen.push(await facts(page));
    }
    expect(seen[1], `${name}: Chinese states what English states`).toEqual(seen[0]);
  }
});

/** The host actions this page may post, as the bridge declares them: each has a page or a command behind it in the app. */
const HOST_ACTIONS = readFileSync(new URL('../../../cockpit/src/bridge.ts', import.meta.url), 'utf8')
  .match(/export type PageAction = ([^;]+);/)[1].match(/\w+/g);

/** Every enabled key on the glass, except the gap key of a list row, which has the check below to itself. */
const KEYS = '[data-role=te-screen] button[data-act]:not([disabled]):not(.te-quota-home-row [data-act=quota-gap])';

const keyScenes = [two, one, () => scene([usedUp()]), () => opened(runningOut(), { forecasts: runOut }),
  () => opened(failed('login_expired')), () => opened(failed('file_unreadable')), () => opened(failed('keychain_denied')),
  () => scene([]), () => scene([], { readersOff: true }), () => nextReset('announced'), six];
// Each scene reopens the Deck once per key. Give each its own time budget and report the failing scene.
for (const locale of LOCALES) for (const [which, make] of keyScenes.entries()) {
  test(`rule: every key on the screen leads somewhere that exists (${locale}, scene ${which})`, async ({ page }) => {
    test.slow();
    const d = deck(page, locale);
    const pages = new RegExp(`^(${[words('current-all', locale)[0].split(' · ')[0], usageWord(locale)].join('|')})`);
    await d.open(make());
    const total = await page.locator(KEYS).count();
    for (let index = 0; index < total; index++) {
      await d.open(make());
      const button = page.locator(KEYS).nth(index);
      const act = await button.getAttribute('data-act'), before = await d.glass(), posted = (await d.sent()).length;
      await button.click();
      await expect.poll(async () => (await d.sent()).length > posted || await d.glass() !== before,
        { message: `${act} does something (scene ${which}, key ${index})` }).toBe(true);
      for (const action of await d.sent()) expect(HOST_ACTIONS).toContain(action);
      const title = page.locator(TITLE);
      // #4237: a chosen moment's title gives up "Quota" for room, never the name or the time; its hover title has all three.
      if (await title.count()) await (await title.getAttribute('data-forms') ?
        expect(title).toHaveAttribute('title', pages) : expect(title).toHaveText(pages));
    }
  });
}

for (const locale of LOCALES) test(`rule: the gap key of a used-up window in the list leads to the gap (${locale})`, async ({ page }) => {
  // With the app's subscription list the All view drops the gap on every render, so the key does nothing there.
  test.fail(true, `main leaves this key without a page; changed by ${CHANGE}`);
  await deck(page, locale).open(scene([usedUp()]));
  await page.locator(`${ROWS} [data-act=quota-gap]`).first().click();
  expect(await page.locator('[data-role=te-quota-gap]').count()).toBe(1);
});

test('rule: a total agrees with the parts under it, or says what is missing', async ({ page }) => {
  const d = deck(page, 'en');
  await d.open(six());
  const total = Number((await d.texts(TITLE))[0].match(/\d+$/)[0]);
  const names = await d.texts(NAMES);
  await page.locator('[data-role=te-next]').click();
  await expect(page.locator(NAMES)).toHaveCount(total - names.length);
  expect(new Set([...names, ...await d.texts(NAMES)]).size).toBe(total);

  // Three subscriptions, two with measured usage and one with no record.
  for (const locale of LOCALES) {
    const localized = deck(page, locale);
    await localized.open(scene([sub('codex'), sub('claude'), sub('kimi')], { history: true }));
    const usage = await localized.texts(`${ROWS} [data-role=quota-home-usage]`);
    const amount = locale === 'en' ? /^([\d.]+) ?M tokens/ : /^([\d.]+) ?M/;
    const tokens = usage.map(text => text.match(amount)?.[1]).filter(Boolean).map(Number);
    expect(tokens).toHaveLength(2);
    expect(usage[2]).toContain(locale === 'en' ? 'No record' : '没有记录');
    await localized.openRow();
    // #2501: the page has a Today row and a 7 days row; the amounts compared above are the seven days'.
    const detail = (await localized.texts('[data-role=quota-home-single-usage][data-range="7d"]')).join(' ');
    const wording = locale === 'en' ? /(\d+)% of measured usage/ : /占已统计用量的 (\d+)%/;
    expect(detail).toMatch(wording);
    const [, share] = detail.match(wording);
    expect(Math.abs(Number(share) - 100 * tokens[0] / (tokens[0] + tokens[1]))).toBeLessThanOrEqual(3);
  }
});

// #3775: use the same three scenes and finishes as the native Deck captures.
for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) for (const locale of LOCALES) {
  for (const scenario of ['share-no-record', 'share-local-count', 'share-unassigned'])
  test(`Deck share fits beside Usage (${scenario}, ${finish}, ${locale})`, async ({ page }) => {
    const data = teEdgeFixture(scenario);
    const d = deck(page, locale);
    await d.open({ data, now: edgeClock, theme, range: '7d', scope: 'all', hiddenMembers: [] });
    await expect(page.locator('[data-role=te-deck]')).toHaveAttribute('data-finish', finish);
    await d.openRow();
    await page.evaluate(() => document.fonts.ready);
    for (const range of ['today', '7d']) {
      const detail = page.locator(`[data-role=quota-home-single-usage][data-range="${range}"] .te-home-usage-detail`);
      const model = detail.locator('.te-home-line-one');
      const line = detail.locator('.te-home-line-two');
      await expect(detail).toBeInViewport({ ratio: 1 });
      await expect(model).toContainText(locale === 'en' ? 'Top model' : '主力');
      await expect(line).toContainText(locale === 'en' ? '50% of measured usage' : '占已统计用量的 50%');
      await expect(line.locator('button')).toHaveText(locale === 'en' ? 'See Usage' : '看「用量」页');
      const layout = await line.evaluate(node => {
        const text = document.createRange();
        text.selectNodeContents(node.firstChild);
        const share = text.getBoundingClientRect();
        const link = node.querySelector('button').getBoundingClientRect();
        const above = node.previousElementSibling.getBoundingClientRect();
        const cell = node.getBoundingClientRect();
        const list = node.closest('[data-role=quota-home-window-scroll]').getBoundingClientRect();
        return {
          boxes: { share, link, above, cell, list },
          visible: above.top >= list.top && cell.bottom <= list.bottom,
          fits: node.scrollWidth <= node.clientWidth && share.left >= cell.left && link.right <= cell.right,
          // WebKit rounds inline text and button edges independently to fractions of a pixel.
          oneLine: text.getClientRects().length === 1 && Math.round(share.right) <= Math.round(link.left) &&
            share.top < link.bottom && link.top < share.bottom,
          clear: above.bottom <= Math.min(share.top, link.top),
        };
      });
      expect(layout, range + ' ' + JSON.stringify(layout.boxes)).toMatchObject({ visible: true, fits: true, oneLine: true, clear: true });
    }
  });
}

/* ---------- transitions ---------- */

/** Every place a subscription can be hidden from reaches the Deck as the host's hidden list. */
const HIDING = {
  'before the page loads': async d => d.open(scene([sub('codex')], { hidden: ['codex'] })),
  'while the list is shown': async d => hideNow(d, scene([sub('codex')])),
  'while its own page is shown': async d => hideNow(d, opened(sub('codex'))),
};
async function hideNow(d, what) {
  await d.open(what);
  await d.receive('appearance', { ...d.settings, hiddenMembers: [what.keys.codex] });
}

for (const locale of LOCALES) for (const [where, hide] of Object.entries(HIDING)) {
  test(`transition: the last visible subscription is hidden ${where}, then restored (${locale})`, async ({ page }) => {
    const d = deck(page, locale);
    await hide(d);
    await d.noRowsOrStrip();
    await d.never('Codex');
    await d.receive('appearance', d.settings);
    await expect(page.locator('[data-role=te-screen]')).toContainText('Codex');
    await expect(page.locator('[data-role=te-screen]')).toContainText('75%');
  });
  test(`transition: hidden ${where}, the Deck says all are hidden (${locale})`, async ({ page }) => {
    const d = deck(page, locale);
    await hide(d);
    for (const sentence of words('all-hidden', locale)) await d.says(sentence);
  });
}

for (const locale of LOCALES) test(`transition: a read fails and returns (${locale})`, async ({ page }) => {
  const d = deck(page, locale);
  for (const make of [s => scene([s]), s => opened(s)]) {
    await d.open(make(sub('codex')));
    const before = await facts(page);
    await d.receive('display', { data: make(sub('codex', { failure: 'network' })).data });
    const status = page.locator(`${STATUS}, .te-home-plan`);
    await expect(status).toHaveAttribute('title', /10:39/);
    await expect(status).toContainText('10:39');
    await d.receive('display', { data: make(sub('codex')).data });
    await expect(status).not.toHaveAttribute('title', /10:39/);
    await expect.poll(() => facts(page)).toEqual(before);
    await d.count('.te-badge, .stale', 0);
  }
});

const tick = at => ({ nowUnixMs: String(Date.parse(at)), reason: 'deadline' });
async function moveTo(d, at) {
  await d.page.clock.setFixedTime(new Date(at));
  await d.receive('tick', tick(at));
}

for (const locale of LOCALES) test(`transition: a used-up window returns (${locale})`, async ({ page }) => {
  const d = deck(page, locale);
  const used = words('used-up', locale)[0];
  await d.open(scene([sub('codex', { windows: [win('five', { left: 0 }), win('week')] })]));
  await d.says(used);
  // The reset has passed and no new reading has arrived: nothing may still call the window used up.
  await moveTo(d, after(125));
  await expect.poll(d.glass).not.toMatch(pattern(used));
  await d.receive('display', { data: scene([sub('codex', { observed: after(124), freshUntil: after(180),
    windows: [win('five', { left: 100, reset: after(425) }), win('week')] })]).data });
  await expect(page.locator('[data-reading$=":five"] [data-role=reading-number]')).toHaveText('100%');
  await d.never(used);
});

for (const locale of LOCALES) test(`transition: midnight (${locale})`, async ({ page }) => {
  const d = deck(page, locale);
  const now = '2026-12-23T23:59:00Z', night = [win('five', { reset: '2026-12-24T01:00:00Z' }), win('week')];
  await d.open(scene([sub('codex', { observed: '2026-12-23T23:55:00Z', windows: night }),
    sub('claude', { observed: '2026-12-23T23:10:00Z', failure: 'network', windows: night })], { now }));
  const failed = page.locator(STATUS).last();
  await expect(failed).toHaveAttribute('title', /23:10/);
  await expect(failed).toContainText('23:10');
  await moveTo(d, '2026-12-24T00:12:00Z');
  // The reading from before midnight is now yesterday's and says so.
  await expect(failed).toHaveAttribute('title', /yesterday|昨天/i);
  await expect(failed).toHaveText(/yesterday|yday|昨天/i);
  expect((await d.texts(STATUS)).join(' ')).not.toContain('23:10');
  expect(await d.texts(VALUES)).toEqual(['75%', '75%', '75%', '75%']);
});
