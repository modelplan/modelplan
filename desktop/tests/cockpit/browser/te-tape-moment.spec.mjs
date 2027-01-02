// SPDX-License-Identifier: MIT
// #4237: a chosen moment on the Quota page's strip keeps its hints. The line ends with one fact about that moment, the
// pointer still explains a band, the title names the moment and every remaining time has its verb. Fixed clock (a
// Wednesday, 10:40), synthetic subscriptions only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { decodePng } from '../png-pixel.mjs';
import { after, FRI_1530, openDeck, scene, sub, weekdayPeaks, win } from '../quota-states-fixture.mjs';

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });

const usedUp = () => [sub('codex', { windows: [win('five'), win('week', { left: 0, reset: FRI_1530 })] }), sub('claude')];
const usual = () => [sub('codex'), sub('claude')];
/** Codex's week is expected to run out a day from now, on Thursday 10:40, and resets on Sunday 10:40. */
const forecasts = { codex: { week: after(1440) } };
/** Codex's five hours run out in one hour and its week in two, and they reset in three hours and on Monday 10:40: on the
 *  30-day strip one unavailable stretch from the first run-out to Monday. */
const chained = () => [sub('codex', { windows: [win('five', { reset: after(180) }), win('week', { reset: after(5 * 1440) })] }),
  sub('claude')];
const chain = { codex: { five: after(60), week: after(120) } };
/** Codex's five hours are used up and billed beside its week. By default the reset is far enough that a verb needs more
 *  room than the narrow cell has, in either language. */
const billed = (reset = after(13 * 1440)) => [sub('codex', { windows: [win('five', { left: 0, full: true, reset }), win('week')] }),
  sub('claude')];
const LONG = 'Codex Research and Development Team Account for the Northern Region';
const LONG_ZH = '北方区域研发与发展团队共享账户以及备用订阅的很长名称';
const longName = () => [sub('codex', { name: LONG })];
/** A scene whose first subscription has a limit of one model beside its plan's windows, as the engine sends it: used up
 *  until Friday 15:30, or with `left` of it until `reset`. */
function withModel(what, name, { left = 0, reset = FRI_1530 } = {}) {
  const account = what.data.projection.rows[0].accounts[0], week = account.windows.find(window => window.role === 'weekly');
  account.windows.push({ ...week, id: MODEL, limitKey: 'other', poolKey: 'other',
    modelScope: { models: [name === 'Other model' ? 'unknown' : name.split(' ')[0].toLowerCase()] },
    label: { en: name, zh: name === 'Other model' ? '其他模型' : name }, remainingPercent: left, resetsAt: reset,
    validUntil: reset, displayUntil: reset });
  return what;
}
const MODEL = 'weekly:604800:other:other';
const single = (options = {}) => scene([sub('codex')], { scope: 'codex', ...options });
const six = () => ['codex', 'claude', 'cursor', 'gemini', 'kimi', 'antigravity'].map(id => sub(id));
/** Claude Code's peak with no end, and Codex beside it. */
const openPeak = startsAt => scene(usual(), { scope: 'claude', peaks: [{ rowId: 'claude', status: 'published', startsAt, endsAt: null }] });
const LOCALES = [
  { locale: 'en', preview: 'Preview', available: 'quota left', quota: 'Quota', all: 'All', thu: 'Thu 12:40', fri: 'Fri 10:40', sat: 'Sat 10:40',
    row: { used: 'Used', likely: 'Likely out', wait: 'Wait for the reset' },
    back: { one: 'Week resets', all: 'Codex week resets', billed: '5-hour resets (now pay as you go)' },
    used: { one: 'Used up, resets Fri 15:30', oneFull: 'Weekly used up, resets Fri 15:30', all: 'Codex used up until Fri 15:30',
      allFull: 'Codex weekly used up, resets Fri 15:30' },
    expected: { one: 'Codex likely out until Sun 10:40', oneFull: 'Codex likely used up until Sun 10:40',
      all: 'Codex likely out until Sun 10:40', allFull: 'Codex likely used up until Sun 10:40' },
    model: { used: 'Fable used up, resets Fri 15:30', usedFull: 'Fable used up, resets Fri 15:30',
      other: 'Other model used up until Fri 15:30', otherFull: 'Other model used up, resets Fri 15:30', otherClock: '12:40',
      likely: 'Fable likely out until Sun 10:40', likelyFull: 'Fable likely used up until Sun 10:40',
      long: /^Son[\w ]*… used up until Fri 15:30$/ },
    ranked: { drawn: 'Codex likely out until Sun 10:40', full: 'Codex likely used up until Sun 10:40' },
    peakAll: 'Claude Code peak hours 10:00–18:00', peakPlate: null,
    // The hours fit by a point or two here, and English tentative hours may go: either is right.
    tentativeName: /^Claude[A-Za-z ]*…$|^Claude Code$/, tentativeDrawn: /^Claude Code peak 10:00–18:00 \(tentative\)$/,
    tentativeFull: 'Claude Code peak hours 10:00–18:00 (tentative)',
    openTentative: { drawn: 'Claude Code peak from Tue 10:00 (tentative)', full: 'Claude Code peak hours from Tue 10:00 (tentative)' }, longDate: 'Dec 31 22:40', paged: 'Jan 9 10:40',
    chain: { stamp: 'Fri 10:40', drawn: 'Codex likely out until Mon 10:40',
      full: 'Codex likely used up until Mon 10:40' }, billed: /^PAYG · in \d+d \d+h$/,
    from: { earlier: 'Peak hours from Tue 10:00', sameDay: 'Peak hours from 10:00' },
    peak: { one: 'Peak hours 10:00–18:00', tentative: 'Peak hours 10:00–18:00 (tentative)', all: 'Claude Code peak hours 10:00–18:00' },
    reset: /^Resets in /, returns: /Resets in /, restore: 'resets', hover: 'Week · Available', atRest: /^Resets in / },
  { locale: 'zh-CN', preview: '预演', available: '有额度', quota: '额度', all: '全部', thu: '周四 12:40', fri: '周五 10:40', sat: '周六 10:40',
    row: { used: '用完', likely: '预计已用完', wait: '等它恢复' },
    back: { one: '周额度恢复', all: 'Codex 周额度恢复', billed: '5 小时额度恢复（现在按量付费）' },
    used: { one: '周额度已用完，周五 15:30 恢复', oneFull: '周额度已用完，周五 15:30 恢复', all: 'Codex 已用完，周五 15:30 恢复',
      allFull: 'Codex 周额度已用完，周五 15:30 恢复' },
    expected: { one: 'Codex 预计周日 10:40 才恢复', oneFull: 'Codex 预计已用完，周日 10:40 恢复（估算）',
      all: 'Codex 预计周日 10:40 才恢复', allFull: 'Codex 预计已用完，周日 10:40 恢复（估算）' },
    model: { used: 'Fable额度已用完，周五 15:30 恢复', usedFull: 'Fable额度已用完，周五 15:30 恢复',
      other: '其他模型 周五 15:30 才恢复', otherFull: '其他模型额度已用完，周五 15:30 恢复', otherClock: '周四 12:40',
      likely: 'Fable 预计周日 10:40 才恢复', likelyFull: '预计 Fable额度已用完，周日 10:40 恢复',
      long: /^Son[\w ]*… 周五 15:30 才恢复$/ },
    ranked: { drawn: 'Codex 预计周日 10:40 才恢复', full: 'Codex 预计已用完，周日 10:40 恢复（估算）' },
    peakAll: 'Claude Code 高峰时段 10:00–18:00', peakPlate: '12:40', tentativeName: 'Claude Code', tentativeDrawn: 'Claude Code 高峰时段 10:00–18:00（暂定）',
    tentativeFull: 'Claude Code 高峰时段 10:00–18:00（暂定）',
    openTentative: { drawn: 'Claude Code 高峰时段 周二 10:00 起（暂定）', full: 'Claude Code 高峰时段 周二 10:00 起（暂定）' }, longDate: '12月31日 22:40', paged: '1月9日 10:40',
    chain: { stamp: '周五 10:40', drawn: 'Codex 预计周一 10:40 才恢复', full: 'Codex 预计已用完，周一 10:40 恢复（估算）' }, billed: /^按量 · \d+天\d+时后$/,
    from: { earlier: '高峰时段 周二 10:00 起', sameDay: '高峰时段 10:00 起' },
    peak: { one: '高峰时段 10:00–18:00', tentative: '高峰时段 10:00–18:00（暂定）', all: 'Claude Code 高峰时段 10:00–18:00' },
    reset: /后重置$/, returns: /后恢复$/, restore: '恢复', hover: '周 · 额度内可用', atRest: /后重置$/ },
];

const line = page => page.locator('.te-quota-conclusion');
const title = page => page.locator('.te-screen-title > b');
const voice = page => page.locator('[data-role=te-tape-voice]');
const legend = page => page.locator('[data-role=te-tape-legend]');
const flat = async locator => (await locator.textContent()).replace(/\s+/g, ' ').replaceAll('›', '').replace(/ +/g, ' ').trim();
/** What the line draws after its plate: a word or a plate left out for room is not in it. */
const drawn = async page => {
  const text = (await line(page).evaluate(node => node.innerText)).replace(/\s+/g, ' ').replaceAll('›', '').replace(/ +/g, ' ').trim();
  return await line(page).locator('.te-tape-preview').isVisible() ? text.split(' · ').slice(1).join(' · ').trim() : text;
};
const rowTimes = page => page.locator('.te-top .te-value small').allTextContents();

async function open(page, what, locale) {
  await openDeck(page, what, locale, { expect });
  await page.evaluate(() => document.fonts.ready);
}

/** Chooses the moment `hours` from now with a click on the 7-day strip, then moves the pointer off the page's glass. */
async function choose(page, hours) {
  const band = await page.locator('.te-tape-overlay').boundingBox();
  await page.mouse.click(band.x + band.width * hours / 168, band.y + 12);
  await page.mouse.move(2, 2);
}

/** Points at one place of the strip's lower lane, `hours` from now. */
async function point(page, hours) {
  const band = await page.locator('.te-tape-overlay').boundingBox();
  await page.mouse.move(band.x + band.width * hours / 168, band.y + 24);
}

const fits = locator => locator.evaluate(node => node.scrollWidth <= node.clientWidth);

/** The subscription's name as the line paints it: whole, or the letters that stand before its "…". */
const drawnName = page => line(page).locator('.te-tape-event-name').evaluate(node => {
  if (node.scrollWidth <= node.clientWidth) return node.textContent;
  const probe = node.cloneNode(), letters = Array.from(node.textContent);
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', maxWidth: 'none', width: 'auto' });
  node.parentNode.append(probe);
  do { letters.pop(); probe.textContent = letters.join('').trimEnd() + '…'; } while (letters.length && probe.offsetWidth > node.clientWidth);
  probe.remove();
  return letters.join('').trimEnd() + '…';
});

/** #4311: the points between the last painted column of the cut name and the end of its box, after which "›" stands.
 *  Read from the pixels: the text is light on the dark glass. */
const nameGap = async page => {
  const { width, height, channels, data } = decodePng(await line(page).locator('.te-tape-event-name').screenshot({ scale: 'css' }));
  let last = -1;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * channels] > 90) last = Math.max(last, x);
  return width - 1 - last;
};

async function expectName(page, name) {
  if (typeof name === 'string') await expect.poll(() => drawnName(page)).toBe(name);
  else await expect.poll(() => drawnName(page)).toMatch(name);
}

/** The parts of a line at a chosen moment go in one order: the word "Preview", the tight words, the plate's day, the plate,
 *  then the subscription's name, never below three letters and "…". Whatever went, everything before it went too. */
async function expectOrder(page) {
  const gone = await line(page).evaluate(node => {
    const preview = node.querySelector('.te-tape-preview'), plate = preview.querySelector('.te-tape-plate');
    const name = node.querySelector('.te-tape-event-name'), state = node.querySelector('[data-role=tape-state]');
    const noPlate = preview.style.display === 'none', { whole, clock } = plate.dataset;
    return { word: noPlate || preview.querySelector('[data-role=tape-preview-word]').hidden,
      tight: !state.dataset.tight || state.textContent === state.dataset.tight,
      day: noPlate || plate.textContent === clock, dated: whole !== clock, plate: noPlate,
      name: !!name && name.scrollWidth > name.clientWidth };
  });
  if (gone.name) {
    expect(gone.plate).toBe(true);
    expect(await drawnName(page)).toMatch(/^.{3,}…$/);
  }
  if (gone.plate || gone.day && gone.dated) expect([gone.word, gone.tight]).toEqual([true, true]);
}

/** Three hours after now, 13:40 on the same day, chosen with the key: a press would go to an event nearby. */
async function chooseThreeHours(page) {
  await page.locator('[data-role=quota-tape]').focus();
  await page.keyboard.press('Shift+ArrowRight');
}

/** The full sentence, in the hover title and in the spoken text. */
async function expectSaid(page, words, stamp, fact) {
  await expect(line(page)).toHaveAttribute('title', `${words.preview} ${stamp} · ${fact}`);
  await expect(voice(page)).toContainText(fact);
}

/** No word of the line is cut, and no word of the ruler comes within four points of the plate. */
async function expectWhole(page) {
  expect(await line(page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  expect(await page.evaluate(() => {
    const cover = document.querySelector('.te-tape-ruler-plate').getBoundingClientRect();
    return [...document.querySelectorAll('[data-role=quota-tape] [data-role=tape-day]')].filter(tick => {
      const box = tick.getBoundingClientRect();
      return getComputedStyle(tick).visibility !== 'hidden' && box.right > cover.left - 4 && box.left < cover.right + 4;
    }).map(tick => tick.textContent);
  })).toEqual([]);
}

for (const words of LOCALES) {
  const { locale, preview } = words;

  test(`inside a used-up stretch, one subscription (${locale})`, async ({ page }) => {
    await open(page, scene(usedUp(), { scope: 'codex' }), locale);
    await choose(page, 26);
    await expect.poll(() => drawn(page)).toBe(words.used.one);
    await expectSaid(page, words, words.thu, words.used.oneFull);
    await expect(title(page)).toHaveText(`${words.quota} · Codex · ${words.thu}`);
    const times = await rowTimes(page);
    expect(times.some(time => words.returns.test(time))).toBe(true);
    for (const time of times) expect(time).toMatch(locale === 'en' ? words.reset : /后(重置|恢复)$/);
    await expectWhole(page);
  });

  test(`inside a used-up stretch, All (${locale})`, async ({ page }) => {
    await open(page, scene(usedUp()), locale);
    await choose(page, 26);
    await expect.poll(() => drawn(page)).toBe(words.used.all);
    await expectSaid(page, words, words.thu, words.used.allFull);
    await expect(title(page)).toHaveText(`${words.quota} · ${words.all} · ${words.thu}`);
    await expectWhole(page);
  });

  test(`after an expected run-out (${locale})`, async ({ page }) => {
    await open(page, scene(usual(), { scope: 'codex', forecasts }), locale);
    await choose(page, 48);
    await expect.poll(() => drawn(page)).toBe(words.expected.one);
    await expectSaid(page, words, words.fri, words.expected.oneFull);
    await expectWhole(page);
  });

  test(`after an expected run-out, All (${locale})`, async ({ page }) => {
    await open(page, scene(usual(), { forecasts }), locale);
    await choose(page, 48);
    await expect.poll(() => drawn(page)).toBe(words.expected.all);
    await expectSaid(page, words, words.fri, words.expected.allFull);
    await expectWhole(page);
    await expectName(page, 'Codex');
    await expectOrder(page);
  });

  const readings = page => page.locator('.te-top [data-role=reading-number]');
  const saying = (page, word) => readings(page).evaluateAll((nodes, text) => nodes.filter(node => node.textContent === text).length, word);
  for (const [view, options] of [
    ['All', {}], ['one', { scope: 'codex' }], ['one with history', { scope: 'codex', history: true }], ['show used', { showUsed: true }],
  ]) {
    test(`a row is as certain as the line: used up, or only likely (${view}, ${locale})`, async ({ page }) => {
      await open(page, scene(usual(), { forecasts, ...options }), locale);
      await choose(page, 48);
      await expect.poll(() => saying(page, words.row.likely)).toBe(1);
      expect(await saying(page, words.row.used)).toBe(0);
      if (options.history) await expect(page.locator('.te-home-single')).toHaveCount(1);
      // The subscription's own page has a note beside the reading: nothing is waited for on a forecast alone.
      const waiting = page.locator('.te-top').getByText(words.row.wait, { exact: true });
      if (options.scope) await expect(waiting).toHaveCount(0);
      const cell = readings(page).filter({ hasText: words.row.likely });
      expect(await cell.evaluate(node => { const box = node.closest('.te-reading-clip');
        return box.scrollWidth <= box.clientWidth; })).toBe(true);
      // An empty reading stays certain.
      await open(page, scene(usedUp(), options), locale);
      await choose(page, 26);
      await expect.poll(() => saying(page, options.showUsed ? '100%' : words.row.used)).toBeGreaterThan(0);
      expect(await saying(page, words.row.likely)).toBe(0);
      if (options.scope) await expect(waiting).toHaveCount(1);
    });
  }

  test(`a model's own forecast appears on its row (${locale})`, async ({ page }) => {
    await open(page, withModel(single({ forecasts: modelForecast }), 'Fable', modelLeft()), locale);
    await choose(page, 48);
    await expect.poll(() => saying(page, words.row.likely)).toBe(1);
  });

  test(`a return of quota names its window (${locale})`, async ({ page }) => {
    const state = line(page).locator('[data-role=tape-state]');
    // The fixture's week is called "Week"; the engine calls it "Weekly" and 每周. Either reads the same.
    for (const label of [{ en: 'Week', zh: '周' }, { en: 'Weekly', zh: '每周' }]) {
      for (const [scope, back] of [[{ scope: 'codex' }, words.back.one], [{}, words.back.all]]) {
        const what = scene(usedUp(), { peaks: weekdayPeaks('codex'), ...scope });
        for (const row of what.data.projection.rows) for (const account of row.accounts)
          for (const window of account.windows) if (window.role === 'weekly') window.label = label;
        await open(page, what, locale);
        await choose(page, 52.8);
        await expect(state).toHaveCount(0);
        await expect.poll(() => flat(line(page))).toContain(back);
        await expect(voice(page)).toContainText(back);
        await expectWhole(page);
      }
    }
    // Back within a quota that is billed beyond its limit. The line as drawn keeps the verb, however short it gets, for one
    // subscription and for All, and ends before "Back to now". All's line keeps the subscription's name whole: "Preview"
    // gives way before it.
    for (const scope of [{ scope: 'codex' }, {}]) {
      await open(page, scene(billed(after(52 * 60)), scope), locale);
      await choose(page, 52);
      await expect(line(page)).toHaveAttribute('title', new RegExp(words.back.billed.replace(/[()]/g, '\\$&')));
      await expect.poll(() => flat(line(page))).toContain(words.restore);
      // The text of a cut name is still whole in the element: its box says whether it is drawn whole.
      if (!scope.scope) expect(await line(page).locator('.te-tape-event-name').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await expectWhole(page);
      const end = await line(page).evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getBoundingClientRect().right;
      });
      expect(end).toBeLessThanOrEqual((await page.locator('.te-tape-back').boundingBox()).x);
    }
  });

  test(`a cut name leaves no gap before its "›" (${locale})`, async ({ page }) => {
    // A name of many words, one without a space and a Chinese one: the "…" falls inside a word of each at some width.
    for (const name of [LONG, 'CodexResearchAndDevelopmentTeamAccountForTheNorthernRegion', LONG_ZH]) {
      await open(page, scene([sub('codex', { name }), sub('claude')], { forecasts }), locale);
      await choose(page, 48);
      await expect.poll(() => drawnName(page)).toMatch(name === LONG_ZH ? /^北方.*…$/ : /^Codex.*…$/);
      // The "…" itself keeps a point of side bearing, and a box of a part of a pixel adds one.
      await expect.poll(() => nameGap(page)).toBeLessThanOrEqual(3);
    }
  });

  test(`inside peak hours (${locale})`, async ({ page }) => {
    await open(page, scene(usual(), { scope: 'claude', peaks: weekdayPeaks('claude') }), locale);
    await choose(page, 26);
    await expectSaid(page, words, words.thu, words.peak.one);
    await expectWhole(page);
  });

  test(`inside tentative peak hours, All (${locale})`, async ({ page }) => {
    await open(page, scene(usual(), { peaks: weekdayPeaks('claude', 'tentative') }), locale);
    await choose(page, 26);
    await expect(line(page)).toHaveAttribute('title', new RegExp(`Claude Code .*10:00–18:00[ （(]`));
    await expect(line(page)).toContainText('Claude Code');
    await expectWhole(page);
  });

  test(`exactly on an event, the event wins (${locale})`, async ({ page }) => {
    await open(page, scene(usedUp(), { scope: 'codex', peaks: weekdayPeaks('codex') }), locale);
    await choose(page, 52.8);
    await expect.poll(() => flat(line(page))).toContain(words.restore);
    await expect(line(page).locator('[data-role=tape-state]')).toHaveCount(0);
    await expect(line(page)).not.toContainText(locale === 'en' ? 'back within' : '高峰');
    await expect(voice(page)).toContainText(words.restore);
  });

  test(`a billed window keeps the other lane from implying quota left (${locale})`, async ({ page }) => {
    await open(page, scene(billed(), { scope: 'codex' }), locale);
    await choose(page, 3);
    await expect(line(page)).not.toContainText(words.available);
    await expect(voice(page)).not.toContainText(words.available);
  });

  test(`an available band says quota is left (${locale})`, async ({ page }) => {
    await open(page, scene(usual(), { scope: 'codex' }), locale);
    await choose(page, 72);
    await expect.poll(() => flat(line(page))).toBe(`${preview} ${words.sat} · ${words.available}`);
    await expect(line(page)).toHaveAttribute('title', `${preview} ${words.sat} · ${words.available}`);
    for (const time of await rowTimes(page)) expect(time).toMatch(words.reset);
    // Back to now, the title and the rows read as before.
    await page.locator('.te-tape-back').click();
    await expect(title(page)).toHaveText(`${words.quota} · Codex`);
    for (const time of await rowTimes(page)) expect(time).toMatch(words.atRest);
  });

  test(`pointing at another band explains it, leaving returns (${locale})`, async ({ page }) => {
    await open(page, scene(usedUp(), { scope: 'codex' }), locale);
    await choose(page, 26);
    await expect.poll(() => drawn(page)).toBe(words.used.one);
    await point(page, 100);
    await expect(legend(page)).toHaveText(words.hover);
    await expect(line(page)).toBeHidden();
    await page.mouse.move(2, 2);
    await expect(legend(page)).toBeHidden();
    await expect(line(page)).toBeVisible();
    await expect.poll(() => drawn(page)).toBe(words.used.one);
    // While the pointer holds the strip and drags, it explains nothing.
    await point(page, 100);
    await expect(legend(page)).toBeVisible();
    await page.mouse.down();
    await point(page, 110);
    await expect(legend(page)).toBeHidden();
    await page.mouse.up();
  });

  test(`inside a used-up month on the 30-day strip (${locale})`, async ({ page }) => {
    const spent = [sub('codex', { windows: [win('month', { left: 0 })] })];
    await open(page, scene(spent, { scope: 'codex', range: '30d' }), locale);
    // Four days ahead of a month that resets in twelve; the strip is 30 days where the others are seven.
    await choose(page, 96 * 168 / 720);
    await expect(line(page).locator('[data-role=tape-state]')).toHaveAttribute('title',
      locale === 'en' ? /^Month(ly)? used up, resets / : /^.*月额度已用完，.+ 恢复$/);
    await expectWhole(page);
  });

  test(`a paged title keeps the chosen time whole (${locale})`, async ({ page }) => {
    const six = ['codex', 'claude', 'cursor', 'gemini', 'kimi', 'antigravity'].map(id => sub(id));
    await open(page, scene(six), locale);
    await choose(page, 72);
    await expect(title(page)).toContainText(words.sat);
    expect(await title(page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expect(title(page)).toHaveAttribute('title', new RegExp(`${words.all} .*${words.sat}$`));
  });

  test(`a joined stretch of the 30-day strip names the window of the chosen moment (${locale})`, async ({ page }) => {
    await open(page, scene(chained(), { range: '30d', forecasts: chain }), locale);
    await choose(page, 48 * 168 / 720);
    await expect(line(page)).toHaveAttribute('title', `${preview} ${words.chain.stamp} · ${words.chain.full}`);
    await expectWhole(page);
  });

  test(`a narrow billed cell keeps its mark at a chosen moment (${locale})`, async ({ page }) => {
    await open(page, scene(billed()), locale);
    await choose(page, 3);
    const cell = page.locator('.te-overage-reset');
    await expect(cell).toHaveText(words.billed);
    expect(await cell.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await expect(cell).toHaveAttribute('title', locale === 'en' ? /^Overage · resets in / : /^超额按量 · .*后恢复$/);
  });

  test(`a narrow billed line stays clear of the next column (${locale})`, async ({ page }) => {
    await open(page, scene(billed(after(52 * 60))), locale);
    await choose(page, 3);
    const cell = page.locator('.te-overage-reset');
    await expect(cell).toContainText(locale === 'en' ? 'PAYG' : '按量');
    expect(await cell.evaluate(node => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const next = node.closest('[role=row]').querySelectorAll('[data-role=quota-value] small')[1];
      return next.getBoundingClientRect().left - range.getBoundingClientRect().right;
    })).toBeGreaterThanOrEqual(3);
  });

  test(`a long subscription name is cut, never the chosen time (${locale})`, async ({ page }) => {
    await open(page, scene(longName(), { scope: 'codex' }), locale);
    await choose(page, 26);
    await expect(title(page)).toHaveText(new RegExp(`^Codex Research .*… · ${words.thu}$`));
    await expect(title(page)).toHaveAttribute('title', `${words.quota} · ${LONG} · ${words.thu}`);
    expect(await title(page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    // The time does not run into the plan's name.
    expect(await title(page).evaluate(node => node.parentElement.querySelector('.te-home-plan').getBoundingClientRect().left -
      node.getBoundingClientRect().right)).toBeGreaterThanOrEqual(7.5);
  });

  test(`a peak with no end names the day it started (${locale})`, async ({ page }) => {
    const open_ = startsAt => [{ rowId: 'claude', status: 'published', startsAt, endsAt: null }];
    await open(page, scene(usual(), { scope: 'claude', peaks: open_('2026-12-22T10:00:00Z') }), locale);
    await choose(page, 26);
    await expect(line(page)).toHaveAttribute('title', `${preview} ${words.thu} · ${words.from.earlier}`);
    await expectWhole(page);
    // Started on the chosen moment's own day, the clock says enough.
    await open(page, scene(usual(), { scope: 'claude', peaks: open_('2026-12-24T10:00:00Z') }), locale);
    await choose(page, 26);
    await expect(line(page)).toHaveAttribute('title', `${preview} ${words.thu} · ${words.from.sameDay}`);
  });

  test(`a paged title on 30 days keeps a dated time whole (${locale})`, async ({ page }) => {
    const six = ['codex', 'claude', 'cursor', 'gemini', 'kimi', 'antigravity'].map(id => sub(id));
    await open(page, scene(six, { range: '30d' }), locale);
    // A press on 30 days takes whole 6-hour steps and one pixel is over two hours: press the middle of a step, 408 h,
    // so that a browser that reports the pointer in whole pixels chooses the same moment.
    await choose(page, 408 * 168 / 720);
    await expect(title(page)).toHaveText(locale === 'en' ? /Jan 9 \d\d:40$/ : /1月9日 \d\d:40$/);
    expect(await title(page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  });

  test(`week and month cells say their verbs whole (${locale})`, async ({ page }) => {
    await open(page, scene([sub('codex'), sub('cursor', { windows: [win('month')] })]), locale);
    await choose(page, 72);
    const times = page.locator('.te-top .te-value small');
    for (const time of await times.allTextContents()) expect(time).toMatch(locale === 'en' ? /in / : /后$/);
    for (const time of await times.all()) expect(await time.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  });

  test(`a model used up keeps its name, the plan still has quota (${locale})`, async ({ page }) => {
    await open(page, withModel(single(), 'Fable'), locale);
    await choose(page, 26);
    await expect.poll(() => drawn(page)).toBe(words.model.used);
    await expectSaid(page, words, words.thu, words.model.usedFull);
    await expectWhole(page);
  });

  test(`a long model name takes the plate's day, not the name (${locale})`, async ({ page }) => {
    await open(page, withModel(single(), 'Other model'), locale);
    await choose(page, 26);
    await expect.poll(() => drawn(page)).toBe(words.model.other);
    await expect(line(page).locator('.te-tape-plate')).toHaveText(words.model.otherClock);
    // The new window list fits without paging, leaving room for the Quota heading and the whole day.
    await expect(title(page)).toHaveText(`${words.quota} · Codex · ${words.thu}`);
    await expect(page.locator('[data-role=quota-home-window-scroll] .te-window-row')).toHaveCount(3);
    expect(await fits(title(page))).toBe(true);
    await expectSaid(page, words, words.thu, words.model.otherFull);
    await expectWhole(page);
  });

  test(`a likely used up limit of one model keeps the model's name whole (${locale})`, async ({ page }) => {
    const forecast = { codex: { [MODEL]: after(1440) } };
    await open(page, withModel(single({ forecasts: forecast }), 'Fable', { left: 40, reset: after(4 * 1440) }), locale);
    await choose(page, 48);
    await expect.poll(() => drawn(page)).toBe(words.model.likely);
    await expectSaid(page, words, words.fri, words.model.likelyFull);
    await expectWhole(page);
    await expectOrder(page);
  });

  test(`a model's name is cut only after the plate is gone, never the time (${locale})`, async ({ page }) => {
    await open(page, withModel(single(), 'Sonnet Extended Thinking Research Preview'), locale);
    await choose(page, 26);
    await expect.poll(() => drawn(page)).toMatch(words.model.long);
    await expect(line(page).locator('.te-tape-preview')).toBeHidden();
    await expect(line(page).locator('[data-role=tape-separator]')).toBeHidden();
    await expectWhole(page);
  });

  test(`a plan's expected run-out ranks before a model's empty limit (${locale})`, async ({ page }) => {
    await open(page, withModel(single({ forecasts }), 'Fable'), locale);
    await choose(page, 48);
    await expect.poll(() => drawn(page)).toBe(words.ranked.drawn);
    await expectSaid(page, words, words.fri, words.ranked.full);
    await expectWhole(page);
  });

  test(`a peak in All keeps the name and the hours, the plate gives way (${locale})`, async ({ page }) => {
    await open(page, scene(usual(), { peaks: weekdayPeaks('claude') }), locale);
    await choose(page, 26);
    await expect.poll(() => drawn(page)).toBe(words.peakAll);
    await expectName(page, 'Claude Code');
    const plate = line(page).locator('.te-tape-plate');
    if (words.peakPlate) await expect(plate).toHaveText(words.peakPlate);
    else await expect(plate).toBeHidden();
    await expectSaid(page, words, words.thu, words.peakAll);
    await expectWhole(page);
    await expectOrder(page);
  });

  test(`a long name in All is cut only after the plate is gone (${locale})`, async ({ page }) => {
    await open(page, scene([sub('codex', { name: LONG }), sub('claude')], { forecasts }), locale);
    await choose(page, 48);
    await expectName(page, /^Codex R[\w ]*…$/);
    await expect(line(page).locator('.te-tape-preview')).toBeHidden();
    await expect(line(page).locator('[data-role=tape-state]')).toHaveText(words.expected.all.slice('Codex '.length));
    await expectWhole(page);
    await expectOrder(page);
  });

  // An open-ended peak that began earlier names its day, which is more than English has room for beside the name.
  test(`a tentative peak's hours go only when nothing else makes room (${locale})`, async ({ page }) => {
    const peaks = [{ rowId: 'claude', status: 'tentative', startsAt: '2026-12-22T10:00:00Z', endsAt: null }];
    await open(page, scene(usual(), { peaks }), locale);
    await choose(page, 26);
    await expect.poll(() => drawn(page)).toBe(words.openTentative.drawn);
    await expectSaid(page, words, words.thu, words.openTentative.full);
    await expectWhole(page);
    await expectOrder(page);
  });

  test(`a plate the line gave up leaves no copy fading behind (${locale})`, async ({ page }) => {
    await open(page, scene([sub('codex', { name: LONG }), sub('claude')], { forecasts }), locale);
    await choose(page, 48);
    await expect(line(page).locator('.te-tape-preview')).toBeHidden();
    // The fixture stills all motion; the fade needs it. Each copy is noted as it is added: it is gone 90 ms later.
    await page.evaluate(() => {
      document.querySelector('[data-reduce-motion]').dataset.reduceMotion = 'false';
      window.faded = [];
      new MutationObserver(changes => window.faded.push(...changes.flatMap(change => [...change.addedNodes])
        .filter(node => node.classList?.contains('te-tape-plate')).map(node => node.textContent)))
        .observe(document.querySelector('[data-role=te-screen]'), { childList: true });
    });
    await page.locator('[data-act=tape-now]').click();
    // Only the ruler's plate fades: the line drew none.
    await expect.poll(() => page.evaluate(() => window.faded)).toEqual([words.fri]);
  });

  test(`a long date stays whole in a paged title (${locale})`, async ({ page }) => {
    await open(page, scene(six(), { range: '30d' }), locale);
    await choose(page, 204 * 168 / 720);
    await expect(title(page)).toHaveText(new RegExp(`(^| )${words.longDate}$`));
    expect(await fits(title(page))).toBe(true);
    // Where the page's name leaves the date no room, the date stands alone.
    expect(JSON.parse(await title(page).getAttribute('data-forms')).at(-1)).toBe(words.longDate);
  });
}

const modelForecast = { codex: { [MODEL]: after(1440) } };
const modelLeft = () => ({ left: 40, reset: after(4 * 1440) });
const thirty = hours => hours * 168 / 720;
const inRange = (range, hours) => range === '30d' ? thirty(hours) : hours;
const monthly = options => sub('codex', { windows: [win('month', options)] });

/** The neighbouring cases of the line: who it is about and until when, in All and in one subscription's view. `en` and
 *  `zh` are the drawn name (All only) and the drawn fact; a case with no `en` makes no claim there. */
const NEIGHBOURS = [];
for (const range of ['7d', '30d']) {
  const chainedRun = range === '30d';
  for (const view of ['All', 'one']) {
    const scope = view === 'one' ? { scope: 'codex' } : {};
    const all = view === 'All', who = all ? 'Codex' : undefined;
    NEIGHBOURS.push({ id: `used up, plan, ${view}, ${range}`, at: inRange(range, 26),
      what: () => scene(usedUp(), { range, ...scope }),
      en: [who, all ? 'used up until Fri 15:30' : 'Used up, resets Fri 15:30'],
      zh: [who, all ? '已用完，周五 15:30 恢复' : '周额度已用完，周五 15:30 恢复'] });
    const day = chainedRun ? ['Mon', '周一'] : ['Sun', '周日'];
    NEIGHBOURS.push({ id: `likely used up, plan, ${view}, ${range}`, at: inRange(range, 48),
      what: () => chainedRun ? scene(chained(), { range, forecasts: chain, ...scope }) : scene(usual(), { forecasts, ...scope }),
      // #4205: one line holds the shorter wording on one subscription's page too; the full words stay in the hover.
      en: ['Codex', `likely out until ${day[0]} 10:40`], zh: ['Codex', `预计${day[1]} 10:40 才恢复`] });
    // A model's own limit has a lane, and so a fact, only in its subscription's view.
    NEIGHBOURS.push({ id: `used up, one model, ${view}, ${range}`, at: inRange(range, 26),
      what: () => withModel(scene(all ? usual() : [sub('codex')], { range, ...scope }), 'Fable'),
      ...(all ? {} : { en: [undefined, 'Fable used up, resets Fri 15:30'], zh: [undefined, 'Fable额度已用完，周五 15:30 恢复'] }) });
    NEIGHBOURS.push({ id: `likely used up, one model, ${view}, ${range}`, at: inRange(range, 48),
      what: () => withModel(scene(all ? usual() : [sub('codex')], { range, forecasts: modelForecast, ...scope }), 'Fable', modelLeft()),
      ...(all ? {} : { en: [undefined, 'Fable likely out until Sun 10:40'], zh: [undefined, 'Fable 预计周日 10:40 才恢复'] }) });
    // Peak hours are drawn on 7 days only.
    for (const status of ['published', 'tentative']) {
      const note = status === 'tentative' ? [' (tentative)', '（暂定）'] : ['', ''];
      NEIGHBOURS.push({ id: `${status} peak, plan, ${view}, ${range}`, at: inRange(range, 26),
        what: () => scene(usual(), { range, peaks: weekdayPeaks('claude', status), ...(all ? {} : { scope: 'claude' }) }),
        ...(chainedRun ? {} : { en: [all ? /^Cla[A-Za-z ]*…$|^Claude Code$/ : undefined,
          // Tentative hours in All: see LOCALES.
          all && status === 'tentative' ? 'peak 10:00–18:00 (tentative)' :
            `${all ? 'peak' : 'Peak'} hours 10:00–18:00${note[0]}`], zh: [all ? 'Claude Code' : undefined, `高峰时段 10:00–18:00${note[1]}`] }) });
    }
  }
  // A monthly reset is a date, the longest "until when".
  if (range === '30d') for (const [id, options, forecast, en, zh] of [
    ['used up', { left: 0 }, undefined, 'used up until Jan 21 22:40', '已用完，1月21日 22:40 恢复'],
    ['likely used up', { left: 40 }, { codex: { month: after(1440) } }, 'likely out until Jan 21 22:40', '预计1月21日 22:40 才恢复'],
  ]) NEIGHBOURS.push({ id: `${id}, monthly, All, 30d`, at: thirty(60),
    what: () => scene([monthly({ ...options, reset: after(29 * 1440 + 720) }), sub('claude')], { range, forecasts: forecast }),
    en: ['Codex', en], zh: ['Codex', zh] });
}

for (const words of LOCALES) for (const near of NEIGHBOURS) {
  test(`neighbouring case: ${near.id} (${words.locale})`, async ({ page }) => {
    await open(page, near.what(), words.locale);
    await choose(page, near.at);
    const expected = words.locale === 'en' ? near.en : near.zh;
    if (!expected) {
      await expect.poll(() => drawn(page)).toBe(words.available);
      return;
    }
    const [name, fact] = expected;
    await expect(line(page).locator('[data-role=tape-state]')).toHaveText(fact);
    if (name) await expectName(page, name);
    else await expect(line(page).locator('.te-tape-event-name')).toHaveCount(0);
    await expectWhole(page);
    await expectOrder(page);
  });
}

/** A design review's pictures of the chosen moment, one per state, in both finishes and languages. Each is taken after its
 *  sentence is asserted, whole in its box. The hosted WebKit run keeps them with its results. */
const PICTURES = {
  used: { what: () => scene(usedUp()), line: words => words.used.all, name: () => 'Codex' },
  expected: { what: () => scene(usual(), { forecasts }), at: 48, line: words => words.expected.all, name: () => 'Codex' },
  peak: { what: () => scene(usual(), { peaks: weekdayPeaks('claude') }), line: words => words.peakAll,
    name: () => 'Claude Code' },
  'open-peak': { what: () => openPeak('2026-12-22T10:00:00Z'), line: words => words.from.earlier },
  '30d-chain': { what: () => scene(chained(), { range: '30d', forecasts: chain }), at: 48 * 168 / 720,
    line: words => words.chain.drawn, name: () => 'Codex' },
  event: { what: () => scene(usedUp(), { scope: 'codex', peaks: weekdayPeaks('codex') }), at: 52.8, said: words => words.back.one },
  plain: { what: () => scene(usual()), at: 72, said: words => `${words.preview} ${words.sat} · ${words.available}` },
  hint: { what: () => scene(usedUp(), { scope: 'codex' }), hint: true },
  one: { what: () => scene(usedUp(), { scope: 'codex' }), line: words => words.used.one,
    title: words => `${words.quota} · Codex · ${words.thu}` },
  'one-long-name': { what: () => scene(longName(), { scope: 'codex' }),
    title: words => new RegExp(`^Codex Research .*… · ${words.thu}$`) },
  'one-model': { what: () => withModel(single(), 'Fable'), line: words => words.model.used },
  'one-model-expected': { what: () => withModel(single({ forecasts: modelForecast }), 'Fable', modelLeft()), at: 48,
    line: words => words.model.likely },
  // All's lanes hold the plan's windows only, so a model's own limit leaves quota on the plan.
  'all-model-expected': { what: () => withModel(scene(usual(), { forecasts: modelForecast }), 'Fable', modelLeft()), at: 48,
    line: words => words.available },
  'paged-30d': { what: () => scene(six(), { range: '30d' }), at: 408 * 168 / 720,
    title: words => new RegExp(`(^| )${words.paged}$`) },
  'paged-30d-long-date': { what: () => scene(six(), { range: '30d' }), at: 204 * 168 / 720,
    title: words => new RegExp(`(^| )${words.longDate}$`) },
  monthly: { what: () => scene([sub('codex'), sub('cursor', { windows: [win('month')] })]), at: 72,
    cells: locale => locale === 'en' ? /in / : /后$/ },
  overage: { what: () => scene(billed()), at: 3, billed: words => words.billed },
  'expected-one': { what: () => scene(usual(), { scope: 'codex', forecasts }), at: 48, line: words => words.expected.one },
  'expected-used-basis': { what: () => scene(usual(), { forecasts, showUsed: true }), at: 48,
    line: words => words.expected.all, name: () => 'Codex' },
  'expected-long-name': { what: () => scene([sub('codex', { name: LONG }), sub('claude')], { forecasts }), at: 48,
    name: () => /^Codex R[\w ]*…$/ },
  'event-all': { what: () => scene(usedUp(), { peaks: weekdayPeaks('codex') }), at: 52.8, said: words => words.back.all },
  'peak-tentative': { what: () => scene(usual(), { peaks: weekdayPeaks('claude', 'tentative') }), keys: true,
    line: words => words.tentativeDrawn, name: words => words.tentativeName },
};

for (const words of LOCALES) for (const finish of ['silver', 'black']) {
  const locale = words.locale === 'en' ? 'en-US' : words.locale;
  for (const [state, shot] of Object.entries(PICTURES)) {
    test(`picture: ${state}, ${finish}, ${locale}`, async ({ page }, testInfo) => {
      const what = shot.what();
      what.theme = finish === 'silver' ? 'day' : 'night';
      await open(page, what, words.locale);
      const deck = page.locator('[data-role=te-deck]');
      await expect(deck).toHaveAttribute('data-finish', finish);
      if (shot.keys) await chooseThreeHours(page);
      else await choose(page, shot.at ?? 26);
      if (shot.line) {
        const expected = shot.line(words);
        if (typeof expected === 'string') await expect.poll(() => drawn(page)).toBe(expected);
        else await expect.poll(() => drawn(page)).toMatch(expected);
        expect(await fits(line(page))).toBe(true);
      }
      if (shot.name) {
        await expectName(page, shot.name(words));
        await expectOrder(page);
      }
      if (shot.said) {
        await expect.poll(() => flat(line(page))).toContain(shot.said(words));
        expect(await fits(line(page))).toBe(true);
      }
      if (shot.title) {
        await expect(title(page)).toHaveText(shot.title(words));
        expect(await fits(title(page))).toBe(true);
      }
      if (shot.cells) for (const time of await page.locator('.te-top .te-value small').all()) {
        await expect(time).toHaveText(shot.cells(words.locale));
        expect(await fits(time)).toBe(true);
      }
      if (shot.billed) {
        const cell = page.locator('.te-overage-reset');
        await expect(cell).toHaveText(shot.billed(words));
        expect(await fits(cell)).toBe(true);
      }
      if (shot.hint) {
        await point(page, 100);
        await expect(legend(page)).toHaveText(words.hover);
        expect(await fits(legend(page))).toBe(true);
      }
      await deck.screenshot({ path: testInfo.outputPath(`quota-moment-${state}-${finish}-${locale}.png`) });
    });
  }
}
