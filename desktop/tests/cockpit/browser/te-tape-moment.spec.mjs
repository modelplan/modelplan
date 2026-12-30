// SPDX-License-Identifier: MIT
// #4237: a chosen moment on the Quota page's strip keeps its hints. The line ends with one fact about that moment, the
// pointer still explains a band, the title names the moment and every remaining time has its verb. Fixed clock (a
// Wednesday, 10:40), synthetic subscriptions only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { after, FRI_1530, openDeck, scene, sub, weekdayPeaks, win } from '../quota-states-fixture.mjs';

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });

const usedUp = () => [sub('codex', { windows: [win('five'), win('week', { left: 0, reset: FRI_1530 })] }), sub('claude')];
const usual = () => [sub('codex'), sub('claude')];
/** Codex's week is expected to run out a day from now, on Thursday 10:40, and resets on Sunday 10:40. */
const forecasts = { codex: { week: after(1440) } };
const LOCALES = [
  { locale: 'en', preview: 'Preview', quota: 'Quota', all: 'All', thu: 'Thu 12:40', fri: 'Fri 10:40', sat: 'Sat 10:40',
    used: { one: 'Used up', oneFull: 'Weekly used up, resets Fri 15:30', all: 'used up',
      allFull: 'Codex weekly used up, resets Fri 15:30' },
    expected: { oneFull: 'Weekly likely used up until Sun 10:40', allFull: 'Codex weekly likely used up until Sun 10:40' },
    peak: { one: 'Peak hours 10:00–18:00', tentative: 'Peak hours 10:00–18:00 (tentative)', all: 'Claude Code peak hours 10:00–18:00' },
    reset: /^Resets in /, returns: /Resets in /, restore: 'resets', hover: 'Week · Available', atRest: /^In / },
  { locale: 'zh-CN', preview: '预演', quota: '额度', all: '全部', thu: '周四 12:40', fri: '周五 10:40', sat: '周六 10:40',
    used: { one: '每周已用完，周五 15:30 恢复', oneFull: '每周已用完，周五 15:30 恢复', all: '已用完',
      allFull: 'Codex 每周已用完，周五 15:30 恢复' },
    expected: { oneFull: '预计每周已用完', allFull: 'Codex 预计每周已用完' },
    peak: { one: '高峰时段 10:00–18:00', tentative: '高峰时段 10:00–18:00（暂定）', all: 'Claude Code 高峰时段 10:00–18:00' },
    reset: /后重置$/, returns: /后恢复$/, restore: '恢复', hover: '周 · 额度内可用', atRest: /后$/ },
];

const line = page => page.locator('.te-quota-conclusion');
const title = page => page.locator('.te-screen-title > b');
const voice = page => page.locator('[data-role=te-tape-voice]');
const legend = page => page.locator('[data-role=te-tape-legend]');
const flat = async locator => (await locator.textContent()).replace(/\s+/g, ' ').replaceAll('›', '').replace(/ +/g, ' ').trim();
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
    await expect.poll(() => flat(line(page))).toBe(`${preview} ${words.thu} · ${words.used.one}`);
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
    await expect.poll(() => flat(line(page))).toBe(`${preview} ${words.thu} · Codex ${words.used.all}`);
    await expectSaid(page, words, words.thu, words.used.allFull);
    await expect(title(page)).toHaveText(`${words.quota} · ${words.all} · ${words.thu}`);
    await expectWhole(page);
  });

  test(`after an expected run-out (${locale})`, async ({ page }) => {
    await open(page, scene(usual(), { scope: 'codex', forecasts }), locale);
    await choose(page, 48);
    await expectSaid(page, words, words.fri, words.expected.oneFull);
    await expectWhole(page);
  });

  test(`after an expected run-out, All (${locale})`, async ({ page }) => {
    await open(page, scene(usual(), { forecasts }), locale);
    await choose(page, 48);
    await expectSaid(page, words, words.fri, words.expected.allFull);
    await expect(line(page)).toContainText('Codex');
    await expectWhole(page);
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

  test(`none of these leaves the chosen time alone (${locale})`, async ({ page }) => {
    await open(page, scene(usual(), { scope: 'codex' }), locale);
    await choose(page, 72);
    await expect.poll(() => flat(line(page))).toBe(`${preview} ${words.sat}`);
    await expect(line(page)).toHaveAttribute('title', `${preview} ${words.sat}`);
    for (const time of await rowTimes(page)) expect(time).toMatch(words.reset);
    // Back to now, the title and the rows read as before.
    await page.locator('.te-tape-back').click();
    await expect(title(page)).toHaveText(`${words.quota} · Codex`);
    for (const time of await rowTimes(page)) expect(time).toMatch(words.atRest);
  });

  test(`pointing at another band explains it, leaving returns (${locale})`, async ({ page }) => {
    await open(page, scene(usedUp(), { scope: 'codex' }), locale);
    await choose(page, 26);
    await expect.poll(() => flat(line(page))).toBe(`${preview} ${words.thu} · ${words.used.one}`);
    await point(page, 100);
    await expect(legend(page)).toHaveText(words.hover);
    await expect(line(page)).toBeHidden();
    await page.mouse.move(2, 2);
    await expect(legend(page)).toBeHidden();
    await expect(line(page)).toBeVisible();
    await expect.poll(() => flat(line(page))).toBe(`${preview} ${words.thu} · ${words.used.one}`);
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
      locale === 'en' ? /^Month(ly)? used up, resets / : /^.*月已用完，.+ 恢复$/);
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
}
