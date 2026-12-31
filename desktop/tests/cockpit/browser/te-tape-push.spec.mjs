// SPDX-License-Identifier: MIT
// D875: "rest at the end, push once more" on the real page. The state table itself is in unit/te-tape-push.test.mjs.
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { FIXTURES } from '../fidelity/fixtures.mjs';
import { acceptanceFixture } from '../acceptance-fixture.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';
import { withEffortComparisons, withFiveEffortSessions } from '../te-comparison-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const now = new Date('2026-11-04T12:00:00Z');
const pictures = process.env.TE_TAPE_PICTURES;

/** Codex's weekly reset is the next event, at 13:00. */
const codexWeekAtOne = data => {
  data.projection.rows[0].accounts[0].windows.find(window => window.id === 'week').resetsAt = '2026-11-04T13:00:00Z';
};
/** The prototype's second subscription. The shared scenarios list ZCode only on their third key page. */
const withZCodeSecond = data => {
  const zcode = acceptanceFixture('nine').data.projection.rows.find(row => row.id === 'zcode');
  data.projection.rows[1] = { ...zcode, name: { en: 'ZCode', zh: 'ZCode' }, order: 2 };
  data.subscriptions = data.projection.rows.map(row => ({
    subscriptionRef: row.accounts[0].subscriptionRef, accounts: [{ tool: row.id, account: row.accounts[0] }],
  }));
};

async function open(page, look = {}, customize = () => {}, fixture = 'normal') {
  const { scene, mut } = FIXTURES[fixture].skin;
  const made = scenes[scene](), data = mut ? mut(made.data) : made.data;
  customize(data);
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  const load = made.load ?? {}, today = { ...shell, ...load.shell, range: 'today' };
  expect(await receive('load', { ...load, appearance: { ...appearance, locale: 'zh-CN', theme: 'day', reduceMotion: true, ...look }, shell: today })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (const animation of document.querySelector('[data-role=te-deck]').getAnimations()) {
      if ([150, 180].includes(animation.effect?.getTiming().duration)) animation.finish();
    }
  });
  const band = await page.locator('.te-tape-overlay').boundingBox();
  const plate = page.locator('.te-tape-preview .te-tape-plate');
  return {
    receive, send, data, today, band, plate, y: band.y + 12,
    tape: page.locator('[data-role=quota-tape]'), line: page.locator('[data-role=tape-handle]'), ghost: page.locator('.te-range-ghost'),
    range: () => page.locator('[data-role=quota-tape]').getAttribute('data-range'),
    said: action => page.evaluate(name => window.sent.filter(message => message.action === name).map(message => message.key), action),
    moment: async () => (await plate.textContent()).replace('›', ''),
    /** Drags to just past the end and rests until the mark shows. */
    async reachEnd() {
      await page.mouse.move(band.x + band.width * .6, band.y + 12);
      await page.mouse.down();
      await page.mouse.move(band.x + band.width + 5, band.y + 12);
      await expect(page.locator('.te-tape-more')).toBeVisible();
    },
  };
}
const x = locator => locator.evaluate(element => {
  const box = element.getBoundingClientRect();
  return box.x + (element.matches('[data-role=tape-handle]') ? box.width / 2 : 0);
});
// Resolve the cursor and read its geometry in one browser task. The ruler renders new nodes during motion.
const cursorX = page => page.evaluate(() => {
  const cursor = document.querySelector('[data-role=tape-handle]');
  const box = cursor?.getBoundingClientRect();
  return box && !cursor.hidden ? box.x + box.width / 2 : null;
});

test('P2-47 a push at the end widens the range once, the moment and the faint line stay, Esc restores it', async ({ page }) => {
  const deck = await open(page);
  await deck.reachEnd();
  const moment = await deck.moment(), ghost = await x(deck.ghost), reading = await page.locator('.te-top').textContent();
  const end = deck.band.x + deck.band.width + 5;
  await page.mouse.move(end + 15, deck.y);
  expect(await deck.range()).toBe('today');
  await page.mouse.move(end + 23, deck.y);
  expect(await deck.range()).toBe('7d');
  await expect(page.locator('[data-role=te-range-key][aria-pressed=true]')).toHaveAttribute('data-act', '7d');
  expect(await deck.moment()).toBe(moment);
  expect(await x(deck.ghost)).toBeCloseTo(ghost, 1);
  expect(await page.locator('.te-top').textContent()).toContain(reading.slice(0, 4));
  expect(await x(deck.line)).toBeCloseTo(deck.band.x + deck.band.width / 7, 0);
  // The host keeps the range the user chose; its next shell message must not narrow the preview.
  expect(await deck.said('rangeSelect')).toEqual([]);
  expect(await deck.receive('shell', deck.today)).toBe(true);
  expect(await deck.range()).toBe('7d');
  await page.mouse.move(end + 33, deck.y);
  expect(await x(deck.line)).toBeCloseTo(deck.band.x + deck.band.width / 7 + 10, 0);
  await page.mouse.up();
  expect(await deck.range()).toBe('7d');
  await expect(page.locator('[data-role=te-tape-voice]')).toHaveText(/^范围 7 ?天，预演 星期/);
  await page.keyboard.press('Escape');
  expect(await deck.range()).toBe('today');
  await expect(deck.plate).toHaveCount(0);
  await expect(deck.ghost).toHaveAttribute('data-on', 'false');
  expect((await deck.said('deckTape')).at(-1)).toBe('now');
});

test('a flick and the wheel stop at the end', async ({ page }) => {
  const deck = await open(page);
  await page.mouse.move(deck.band.x + 20, deck.y);
  await page.mouse.down();
  await page.mouse.move(deck.band.x + deck.band.width + 25, deck.y, { steps: 12 });
  await page.mouse.up();
  expect(await deck.range()).toBe('today');
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 200);
  expect(await deck.range()).toBe('today');
  await expect(deck.plate).toBeVisible();
});

test('P2-47 Shift and the right arrow reach the end first; a new press widens; 60 s without input goes back', async ({ page }) => {
  const deck = await open(page);
  for (let i = 0; i < 24; i++) await deck.tape.press('Shift+ArrowRight');
  const moment = await deck.moment();
  expect(await deck.range()).toBe('today');
  await page.keyboard.down('Shift');
  await page.keyboard.down('ArrowRight');
  expect(await deck.range()).toBe('7d');
  await expect(page.locator('[data-role=te-range-key][aria-pressed=true]')).toHaveAttribute('data-act', '7d');
  expect(await deck.moment()).toBe(moment);
  await page.keyboard.up('ArrowRight');
  await page.keyboard.up('Shift');
  await page.locator('[data-role=te-screen]').evaluate(screen =>
    screen.getAnimations().find(animation => animation.effect?.getTiming().duration === 60_000).finish());
  await expect(deck.plate).toHaveCount(0);
  expect(await deck.range()).toBe('today');
});

test('P2-47 a click on the lever during the preview is the user choice and keeps the moment', async ({ page }) => {
  const deck = await open(page);
  await deck.tape.press('Shift+ArrowRight');
  const moment = await deck.moment();
  await page.locator('[data-role=te-range-key][data-act="30d"]').click();
  expect(await deck.moment()).toBe(moment);
  expect(await deck.said('rangeSelect')).toEqual(['30d']);
  await page.keyboard.press('Escape');
  expect(await deck.range()).toBe('30d');
});

/** The thumb's left edge in stops from the first cell, and the faint line's place in the same unit (design review #2479 B1). */
const leverAt = page => page.locator('.te-range').evaluate(range => {
  const box = selector => range.querySelector(selector).getBoundingClientRect();
  const thumb = box('.te-range-thumb'), first = box('[data-act=today]'), line = box('.te-range-ghost');
  return { thumb: (thumb.left + thumb.width / 2 - first.left - first.width / 2) / thumb.width,
    line: (line.left + line.width / 2 - first.left) / first.width };
});

for (const reduceMotion of [false, true]) {
  for (const [from, to, stop] of [['today', '7d', 1], ['7d', '30d', 2]]) {
    test(`B1 the lever follows an edge push from ${from} and every way back restores it, ${reduceMotion ? 'reduced motion' : 'motion'}`, async ({ page }) => {
      const deck = await open(page, { locale: 'en', reduceMotion });
      if (from !== 'today') expect(await deck.receive('shell', { ...deck.today, range: from })).toBe(true);
      const lit = page.locator('[data-role=te-range-key][aria-pressed=true]');
      const lever = async (range, index) => {
        await expect(lit).toHaveAttribute('data-act', range);
        await expect.poll(async () => (await leverAt(page)).thumb).toBeCloseTo(index, 1);
      };
      const widen = async () => {
        await lever(from, stop - 1);
        await deck.reachEnd();
        await page.mouse.move(deck.band.x + deck.band.width + 27, deck.y);
        await page.mouse.up();
        await expect(deck.tape).toHaveAttribute('data-range', to);
        await lever(to, stop);
        // The previewed moment is the old scale's end, so the faint line sits on the seam between the two cells.
        await expect.poll(async () => (await leverAt(page)).line).toBeCloseTo(stop, 1);
      };
      const home = async () => {
        await expect(deck.tape).toHaveAttribute('data-range', from);
        await expect(deck.plate).toHaveCount(0);
        await lever(from, stop - 1);
      };
      await widen();
      await page.keyboard.press('Escape');
      await home();
      await widen();
      await page.locator('[data-act=tape-now]').click();
      await home();
      await widen();
      // The scale change redraws the ruler every frame, so read the line's place until a node holds still.
      let line = null;
      await expect.poll(async () => line = await deck.tape.locator('.te-tape-now').boundingBox()).not.toBeNull();
      await page.mouse.click(line.x + line.width / 2, line.y + line.height / 2);
      await home();
      await widen();
      await page.locator('[data-role=te-screen]').evaluate(screen =>
        screen.getAnimations().find(animation => animation.effect?.getTiming().duration === 60_000).finish());
      await home();
      // What the user clicks wins: the lit cell becomes their own range and going back to now keeps it.
      await widen();
      await page.locator(`[data-role=te-range-key][data-act="${to}"]`).click();
      expect(await deck.said('rangeSelect')).toEqual([to]);
      await page.keyboard.press('Escape');
      await expect(deck.tape).toHaveAttribute('data-range', to);
      await lever(to, stop);
    });
  }
}

/** The conclusion row as read: what it says, and whether any of it was cut off (B3, spec section 5). */
const conclusion = page => page.locator('.te-quota-conclusion').evaluate(heading => {
  const name = heading.querySelector('.te-tape-event-name');
  const controls = document.querySelector('.te-tape-event-controls').getBoundingClientRect();
  return { text: heading.innerText.replace(/\s+/g, ' ').trim(), name: name?.textContent,
    cut: heading.scrollWidth > heading.clientWidth, nameCut: !!name && name.scrollWidth > name.clientWidth,
    clear: heading.getBoundingClientRect().right <= controls.left };
});

for (const locale of ['en', 'zh-CN']) {
  for (const reduceMotion of [false, true]) {
    test(`B3 the preview conclusion drops the window name, then shortens the subscription, ${locale} ${reduceMotion ? 'reduced motion' : 'motion'}`, async ({ page }) => {
      const zh = locale === 'zh-CN';
      const deck = await open(page, { locale, reduceMotion }, data => {
        const instant = hours => new Date(+now + hours * 3_600_000).toISOString();
        for (const row of data.projection.rows) for (const window of row.accounts[0].windows) window.resetsAt = instant(48);
        data.projection.rows[0].accounts[0].windows.find(window => window.id === 'week').resetsAt = instant(1);
        data.details.forecasts = [];
      });
      const preview = async () => {
        await page.keyboard.press('Escape');
        await page.locator('[data-act=tape-next]').click();
        await expect(deck.plate).toBeVisible();
      };
      await preview();
      // Spec section 5: in the preview the time is on the plate and the event text does not repeat it.
      const verb = zh ? '重置' : 'resets';
      const once = text => expect(text.match(/13:00/g)).toHaveLength(1);
      await expect(deck.plate).toHaveText('13:00');
      // The acceptance width: 334 is where the text may end while Preview, the plate and "Back to now" are shown.
      await expect.poll(() => conclusion(page)).toMatchObject({ cut: false, nameCut: false, clear: true });
      const short = await conclusion(page);
      expect(short.name).toBe('Codex');
      expect(short.text).toContain(verb);
      expect(short.text).toMatch(zh ? /Codex (周额度)?重置$/ : /Codex (weekly )?resets$/);
      once(short.text);
      once(await page.locator('.te-quota-conclusion').getAttribute('title'));
      expect(short.text).not.toContain('…');

      const row = deck.data.projection.rows[0];
      row.name = { en: 'Codex for the whole research team', zh: 'Codex 研究团队共享订阅超长名称示例版本' };
      expect(await deck.receive('display', { data: deck.data })).toBe(true);
      await preview();
      await expect.poll(() => conclusion(page)).toMatchObject({ cut: false, nameCut: true, clear: true });
      const long = await conclusion(page);
      expect(long.text).toContain(verb);
      once(long.text);
      // The room the repeated time took is the name's again.
      expect(await page.locator('.te-quota-conclusion .te-tape-event-name').evaluate(name => name.offsetWidth)).toBeGreaterThan(zh ? 125 : 49);
      expect(long.text).not.toMatch(zh ? /周额/ : /weekly/);
      await expect(page.locator('.te-quota-conclusion .te-tape-event-name')).toHaveCSS('text-overflow', 'ellipsis');
    });
  }
}

for (const reduceMotion of [false, true]) {
  test(`B2 the announced reset reason takes the conclusion line, ${reduceMotion ? 'reduced motion' : 'motion'}`, async ({ page }) => {
    await open(page, { locale: 'en', reduceMotion }, data => {
      codexWeekAtOne(data);
      const reset = new Date(+now + 3_600_000).toISOString();
      data.details.resetEvents = [{ version: 1, id: 'reason-line', rowId: 'codex', provider: 'openai', status: 'announced',
        kind: 'direct_reset', planIds: [data.projection.rows[0].accounts[0].plan.id], publishedAt: now.toISOString(),
        expiresAt: new Date(+now + 7_200_000).toISOString(), schedule: { from: reset, through: reset, precision: 'deadline' },
        source: { kind: 'publication', publicationId: data.details.publication.publicationId } }];
    });
    await page.locator('[data-act=tape-note]').first().press('Enter');
    const heading = page.locator('.te-quota-conclusion'), reason = heading.locator('.te-tape-note');
    await expect(reason).toContainText('Codex');
    await expect(page.locator('.te-tape-note')).toHaveCount(1);
    await expect(heading.locator('.te-tape-preview')).toBeVisible();
    await expect(heading).toHaveAttribute('title', /publication/);
    // One 16:00, on the plate: neither the event text nor its source writes it again.
    expect((await heading.textContent()).match(/\d\d:\d\d/g)).toEqual(['13:00']);
    expect((await heading.getAttribute('title')).match(/\d\d:\d\d/g)).toEqual(['13:00']);
    // The reason runs on only where it cannot cut into the fact's verb or time.
    await expect.poll(() => heading.evaluate(element => {
      const more = element.querySelector('.te-conclusion-more'), fact = document.createRange();
      fact.setStart(element, 0);
      fact.setEndBefore(more);
      const ellipsis = getComputedStyle(more).display === 'none' ? 0 : 14;
      return fact.getBoundingClientRect().right <= element.getBoundingClientRect().right - ellipsis;
    })).toBe(true);
    await expect.poll(() => heading.evaluate(element => element.getBoundingClientRect().bottom <=
      document.querySelector('[data-role=quota-tape]').getBoundingClientRect().top)).toBe(true);
  });
}

for (const locale of ['en', 'zh-CN']) {
  test(`B3 spec section 4: the plate writes today's time alone, a weekday within six days and a date beyond, ${locale}`, async ({ page }) => {
    const zh = locale === 'zh-CN';
    const deck = await open(page, { locale });
    await deck.tape.press('Shift+ArrowRight');
    await expect(deck.plate).toHaveText('13:00');
    for (let i = 0; i < 23; i++) await deck.tape.press('Shift+ArrowRight');
    await expect(deck.plate).toHaveText(zh ? '周四 12:00' : 'Thu 12:00');
    await page.keyboard.press('Escape');
    // A week ahead is the same weekday at the same time: only a date tells it from now.
    expect(await deck.receive('shell', { ...deck.today, range: '7d' })).toBe(true);
    await deck.reachEnd();
    await page.mouse.move(deck.band.x + deck.band.width + 27, deck.y);
    await page.mouse.up();
    await expect(deck.tape).toHaveAttribute('data-range', '30d');
    await expect(deck.plate).toHaveText(zh ? '11月11日 12:00' : 'Nov 11 12:00');
    await expect(deck.tape.locator('.te-tape-ruler-plate')).toHaveText(zh ? '11月11日 12:00' : 'Nov 11 12:00');
  });
}

test('#2883 holding and releasing the knob keeps a tape preview', async ({ page }) => {
  const deck = await open(page, { locale: 'en' }, data => { withEffortComparisons(withFiveEffortSessions(data)); });
  await deck.tape.press('Shift+ArrowRight');
  const moment = await deck.moment();
  const dial = page.locator('[data-role=te-dial]');
  await expect(dial).toBeEnabled();
  await dial.hover();
  await page.mouse.down();
  // Hold past the knob's 260 ms comparison threshold.
  await page.waitForTimeout(400);
  await expect(deck.plate).toHaveText(moment);
  await page.mouse.up();
  await expect(deck.plate).toHaveText(moment);
  await expect(deck.ghost).toHaveAttribute('data-on', 'true');
});

test('#2883 after a mouse scrub the arrows move the tape', async ({ page }) => {
  const deck = await open(page, { locale: 'en' }, data => {
    withEffortComparisons(withFiveEffortSessions(data));
    for (const row of data.projection.rows) {
      for (const window of row.accounts[0].windows) window.resetsAt = '2026-11-04T17:00:00Z';
    }
    codexWeekAtOne(data);
  });
  await page.mouse.move(deck.band.x + deck.band.width / 4, deck.y);
  await page.mouse.down();
  await page.mouse.move(deck.band.x + deck.band.width / 2, deck.y);
  await page.mouse.up();
  await expect(deck.tape).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(deck.plate).toHaveText('17:00');
  await expect(deck.tape).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(deck.plate).toHaveText('13:00');
  await page.keyboard.press('ArrowRight');
  await expect(deck.plate).toHaveText('17:00');
});

test('#2883 the preview plate clears the conclusion', async ({ page }) => {
  const deck = await open(page, { locale: 'en' });
  await page.mouse.click(deck.band.x + deck.band.width / 2, deck.y);
  await expect(deck.plate).toBeVisible();
  // The current Deck shows the quota conclusion above the ruler in place of the old Available line.
  const line = page.locator('.te-quota-conclusion');
  const ruler = deck.tape.locator('.te-tape-ruler-plate');
  await expect(line).toContainText('Preview');
  await expect(ruler).toBeVisible();
  const [heading, plate] = await Promise.all([line.boundingBox(), ruler.boundingBox()]);
  expect(plate.y).toBeGreaterThanOrEqual(heading.y + heading.height);
});

test('turning the knob goes back to now first', async ({ page }) => {
  const deck = await open(page, {}, data => { withEffortComparisons(withFiveEffortSessions(data)); });
  await deck.tape.press('Shift+ArrowRight');
  await page.locator('[data-role=te-detent-key]:not(:disabled)[aria-pressed=false]').first().press('Enter');
  expect((await deck.said('deckTape')).at(-1)).toBe('now');
  await expect(deck.ghost).toHaveAttribute('data-on', 'false');
});

test('with motion: the ruler yields, zooms around now and lands; the tap is sent once', async ({ page }) => {
  const deck = await open(page, { reduceMotion: false });
  const shot = name => pictures ? page.screenshot({ path: pictures + '/' + name + '.png' }) : page.screenshot();
  await deck.reachEnd();
  await shot('1-end');
  const end = deck.band.x + deck.band.width, rested = await cursorX(page);
  await page.mouse.move(end + 20, deck.y);
  expect(rested - await cursorX(page)).toBeCloseTo(4.5, 0);
  await shot('2-push');
  // Hold the zoom at an intermediate frame as soon as the push starts it.
  await page.evaluate(() => {
    window.addEventListener('pointermove', () => {
      const screen = document.querySelector('[data-role=te-screen]');
      const zoom = screen.getAnimations().find(animation => animation.effect?.getTiming().duration === 220);
      if (zoom) { zoom.pause(); zoom.currentTime = 70; window.zoom = zoom; }
    }, { once: true });
  });
  await page.mouse.move(end + 27, deck.y);
  expect(await deck.range()).toBe('7d');
  expect(await page.evaluate(() => !!window.zoom)).toBe(true);
  await expect.poll(() => cursorX(page)).toBeLessThan(end - 20);
  await shot('3-zoom');
  expect(await cursorX(page)).toBeGreaterThan(deck.band.x + deck.band.width / 7 + 20);
  await page.evaluate(() => window.zoom.finish());
  await expect.poll(() => cursorX(page)).toBeCloseTo(deck.band.x + deck.band.width / 7, 0);
  await page.mouse.up();
  await shot('4-after');
  expect(await deck.said('deckDetent')).toHaveLength(1);
  await page.keyboard.press('Escape');
  await expect(deck.line).toBeHidden();
  await expect(deck.tape.locator('[data-tick]')).toHaveCount(0);
  await shot('5-now');
  expect(await deck.range()).toBe('today');
});

test('Home tape keeps a long accessible name in its own column in both finishes and languages', async ({ browser }) => {
  test.setTimeout(60_000);
  const name = 'Z.ai Coding Max';
  for (const theme of ['day', 'night']) {
    for (const locale of ['en', 'zh-CN']) {
      const page = await browser.newPage({ timezoneId: 'UTC' });
      await open(page, { theme, locale }, data => {
        withZCodeSecond(data);
        data.projection.rows.find(row => row.id === 'zcode').name = { en: name, zh: name };
      });
      const lane = page.getByRole('group', { name, exact: true });
      const label = lane.locator(':scope > span');
      await expect(label).toHaveAttribute('title', name);
      const bounds = await label.evaluate(el => ({
        ellipsis: getComputedStyle(el).textOverflow, clipped: el.scrollWidth > el.clientWidth,
        gap: el.nextElementSibling.getBoundingClientRect().left - el.getBoundingClientRect().right,
      }));
      expect(bounds.ellipsis).toBe('ellipsis');
      expect(bounds.clipped).toBe(true);
      expect(bounds.gap).toBeGreaterThanOrEqual(4);
      await expect(label).toHaveText(name);
      await page.close();
    }
  }
});

// #2710: the line under the lanes has one place, whatever the number of lanes, and its longest wording fits.
for (const theme of ['day', 'night']) for (const locale of ['en', 'zh-CN']) test(`#2710 the peak line keeps its place under two and three lanes and is not cut off, ${theme} ${locale}`, async ({ browser }) => {
  const on = (day, from, to, status = 'confirmed') => [`2026-11-${day}T${from}:00Z`, `2026-11-${day}T${to}:00Z`, status];
  const two = status => [on('04', '20:00', '23:00', status), on('09', '08:00', '22:00', status)];
  // Five peaks with two sets of hours, as in the week before a clock change.
  const five = (first, others) => [on('05', '01:00', '05:00', first), on('06', '01:00', '05:00', others),
    ...['09', '10', '11'].map(day => on(day, '02:00', '06:00', others))];
  const differ = (en, zh) => ({ en: 'Hatching = peak, hours differ' + en, 'zh-CN': '斜线 = 高峰 各段时间不同' + zh });
  const zcode = (count, rules) => data => {
    const rows = data.projection.rows = data.projection.rows.slice(0, count), row = rows.at(-1), [account] = row.accounts;
    Object.assign(row, { id: 'zai', vendorKey: 'glm', name: { en: 'ZCode / GLM', zh: 'ZCode / GLM' } });
    account.windows = account.windows.slice(0, 2);
    for (const group of data.subscriptions) for (const entry of group.accounts) if (group.subscriptionRef === account.subscriptionRef) entry.tool = 'zai';
    data.details.peaks = rules.map(([startsAt, endsAt, status]) => ({ rowId: 'zai', startsAt, endsAt, status }));
  };
  for (const [name, count, rules, one, lanes, text] of [
    ['all, no rules', 3, [], false, 3, { en: 'ZCode / GLM · Peak rules unavailable', 'zh-CN': 'ZCode / GLM · 读不到高峰规则' }],
    ['one, no rules', 3, [], true, 2, { en: 'ZCode / GLM · Peak rules unavailable', 'zh-CN': 'ZCode / GLM · 读不到高峰规则' }],
    ['one, two entries', 3, two('confirmed'), true, 2, { en: 'Hatching = peak, Wed 20:00–23:00, Mon 08:00–22:00', 'zh-CN': '斜线 = 高峰 周三 20:00–23:00、周一 08:00–22:00' }],
    ['one, two tentative entries', 3, two('tentative'), true, 2, { ...differ(' (tentative)'), 'zh-CN': '斜线 = 高峰 周三 20:00–23:00、周一 08:00–22:00（暂定）' }],
    ['one, five confirmed', 3, five('confirmed', 'confirmed'), true, 2, differ('', '')],
    ['one, five tentative', 3, five('tentative', 'tentative'), true, 2, differ(' (tentative)', '（暂定）')],
    ['one, five mixed', 3, five('tentative', 'confirmed'), true, 2, differ(' (some tentative)', '（部分暂定）')],
  ]) {
    const page = await browser.newPage({ timezoneId: 'UTC' }), label = name;
    try {
      await open(page, { theme, locale }, zcode(count, rules));
      await page.locator('[data-role=te-range-key]').nth(1).click();
      if (one) await page.keyboard.press(String(count));
      const line = page.locator('[data-role=te-peak-note]');
      await expect(line, label).toHaveText(text[locale]);
      await expect(page.locator('[data-role=tape-lane]'), label).toHaveCount(lanes);
      const at = await line.evaluate(node => {
        const deck = document.querySelector('[data-role=te-deck]').getBoundingClientRect(), mark = document.createElement('i');
        const cut = node.scrollWidth - node.clientWidth;
        mark.style.cssText = 'display:inline-block;width:0;height:0';
        node.prepend(mark);
        const { left, bottom } = mark.getBoundingClientRect();
        mark.remove();
        return { left: left - deck.left, baseline: bottom - deck.top, cut };
      });
      expect(Math.abs(at.left - 220), label + ' left ' + at.left).toBeLessThanOrEqual(1);
      expect(Math.abs(at.baseline - 400), label + ' baseline ' + at.baseline).toBeLessThanOrEqual(1);
      expect(at.cut, label).toBeLessThanOrEqual(0);
      if (rules.length < 5) continue;
      // The short sentence leaves the hours to pointing: the line above the strip names the block's day, hours and status.
      for (const [index, hours] of [[0, { en: 'Thu 01:00–05:00', 'zh-CN': '周四 01:00–05:00' }], [3, { en: 'Tue 02:00–06:00', 'zh-CN': '周二 02:00–06:00' }]]) {
        await page.locator('[data-role=tape-lane]').first().locator('.te-tape-peak').nth(index).hover();
        const legend = page.locator('[data-role=te-tape-legend]'), tentative = rules[index][2] === 'tentative';
        await expect(legend, label).toHaveText(new RegExp((locale === 'en' ? tentative ? 'Peak \\(tentative\\), counts faster' : 'Official peak, counts faster' :
          tentative ? '高峰（暂定），扣得快' : '官方高峰，扣得快') + ' · ' + hours[locale] + '$'));
        expect(await legend.evaluate(node => node.scrollWidth - node.clientWidth), label).toBeLessThanOrEqual(0);
      }
    } finally {
      await page.close();
    }
  }
});

test('TS-02 the ruler uses local midnights and Mondays', async ({ browser }) => {
  const page = await browser.newPage({ timezoneId: 'UTC' });
  await open(page);
  const labels = page.locator('.te-tape-days [data-role=tape-day]');
  await expect(labels).toHaveText(['今天', '12:00', '18:00', '四', '06:00']);
  await page.locator('[data-act="7d"]').click();
  await expect(labels).toHaveText(['7天', '四', '五', '六', '日', '一', '二', '三']);
  await page.locator('[data-act="30d"]').click();
  await expect(labels).toHaveText(['30天', '11/09', '11/16', '11/23', '11/30']);
  await page.close();
});

test('TS-13 a wheel notch and Shift Right both advance three hours on the seven-day ruler', async ({ page }) => {
  const deck = await open(page, {}, data => {
    for (const row of data.projection.rows) {
      for (const window of row.accounts[0].windows) window.resetsAt = '2026-11-06T12:00:00Z';
    }
  });
  await page.locator('[data-act="7d"]').click();
  await deck.tape.press('Shift+ArrowRight');
  await expect.poll(async () => await x(deck.line) - deck.band.x).toBeCloseTo(deck.band.width * 3 / 168, 0);
  await page.keyboard.press('Escape');
  await page.mouse.move(deck.band.x + 30, deck.y);
  await page.mouse.wheel(0, 100);
  await expect.poll(async () => await x(deck.line) - deck.band.x).toBeCloseTo(deck.band.width * 3 / 168, 0);
});

test('TS-11 hovering displays the time without starting a preview', async ({ page }) => {
  const deck = await open(page, { reduceMotion: false });
  const tip = page.locator('.te-tape-tip');
  await page.mouse.move(deck.band.x + deck.band.width / 4, deck.y);
  // WebKit quantizes pointer coordinates to whole pixels on the scaled Deck.
  await expect(tip).toHaveText(/^(17:5[5-9]|18:0[0-5])$/);
  await expect(tip).toBeVisible();
  await expect(deck.line).toHaveAttribute('data-hover', 'true');
  const help = page.locator('.te-tape-help');
  await expect(help).toHaveText('拖动或按 ▶ 看以后');
  await expect(help).toBeVisible();
  await expect(deck.plate).toHaveCount(0);
  expect(await deck.said('deckTape')).toEqual([]);

  // Deliver new rows in the same pointer event that starts the fade.
  deck.data.projection.rows[0].name = { en: 'Updated name', zh: '更新的名字' };
  await page.evaluate(raw => {
    window.addEventListener('pointermove', () => {
      const tip = document.querySelector('.te-tape-tip');
      window.modelPlanCockpit.receive(raw);
      window.hoverRedraw = { replaced: !tip.isConnected, visible: !document.querySelector('.te-tape-tip').hidden };
    }, { once: true });
  }, deck.send('display', { data: deck.data }));
  await page.mouse.move(0, 0);
  expect(await page.evaluate(() => window.hoverRedraw)).toEqual({ replaced: true, visible: true });
  await expect(tip).toBeHidden();
  await expect(deck.line).toBeHidden();
  expect(await deck.said('deckTape')).toEqual([]);
});

test('TS-12 dragging snaps with hysteresis and rounds a free release', async ({ page }) => {
  const deck = await open(page, {}, data => {
    for (const [index, row] of data.projection.rows.entries()) {
      for (const window of row.accounts[0].windows) {
        window.resetsAt = index === 0 ? '2026-11-04T13:00:00Z' : '2026-11-20T12:00:00Z';
      }
    }
  });
  const at = deck.band.x + deck.band.width / 24;
  await page.mouse.move(at + 3, deck.y);
  await page.mouse.down();
  await expect.poll(() => x(deck.line)).toBeCloseTo(at, 0);
  await page.mouse.move(at + 5, deck.y);
  await expect.poll(() => x(deck.line)).toBeCloseTo(at, 0);
  await page.mouse.move(at + 8, deck.y);
  await expect.poll(() => x(deck.line)).toBeCloseTo(at + 8, 0);
  await page.mouse.up();
  await expect.poll(() => x(deck.line)).toBeCloseTo(at, 0);
  const distant = deck.band.x + deck.band.width * 8.32 / 24;
  await page.mouse.move(distant, deck.y);
  await page.mouse.down();
  await page.mouse.up();
  await expect.poll(() => x(deck.line)).toBeCloseTo(deck.band.x + deck.band.width * 8.25 / 24, 0);
});

test('TS-03 TS-04 TS-05 next and previous preview the same event as the conclusion', async ({ page }) => {
  await open(page, {}, codexWeekAtOne);
  const previous = page.getByRole('button', { name: '上一个变化' });
  const next = page.getByRole('button', { name: '下一个变化' });
  const conclusion = page.locator('.te-quota-conclusion');
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();
  const event = await conclusion.textContent();
  expect(event).toContain(' 13:00 ');
  await next.click();
  // Spec section 5: the same event, with its time on the plate instead of in the text.
  await expect(conclusion).toContainText(event.trim().replace(' 13:00 ', ''));
  await expect(conclusion).toContainText('预演');
  await expect(page.locator('.te-tape-preview')).toBeVisible();
  await previous.click();
  await expect(conclusion).toHaveText(event);
  await expect(page.locator('.te-tape-preview')).toHaveCount(0);
});

test('TS-15 stale lanes retain their known reset and stay out of the event list', async ({ page }) => {
  await open(page, {}, data => {
    const row = data.projection.rows[0];
    row.accounts[0].observedAt = '2026-11-04T11:35:00Z';
    for (const window of row.accounts[0].windows) window.resetsAt = '2026-11-04T13:00:00Z';
  });
  const lane = page.locator('[data-role=tape-lane]').filter({ hasText: 'Codex' });
  await expect(lane.locator('.te-tape-retained')).toHaveCount(1);
  await expect(lane.locator('.te-tape-retained-reset')).toHaveCount(1);
  await expect(lane.locator('.te-tape-available')).toHaveCount(0);
  await expect(page.locator('.te-quota-conclusion')).not.toContainText('Codex');
});

test('TS-18 next event on the second bank leaves the first bank on screen', async ({ page }) => {
  await open(page, {}, data => {
    for (const [index, row] of data.projection.rows.entries()) {
      for (const window of row.accounts[0].windows) window.resetsAt =
        index === 4 ? '2026-11-04T13:00:00Z' : '2026-11-05T13:00:00Z';
    }
  }, 'multi-page');
  await expect(page.locator('[data-role=page-index]')).toHaveText('1/2');
  await expect(page.locator('.te-quota-conclusion')).toContainText('（第 2 页）');
  await page.getByRole('button', { name: '下一个变化' }).click();
  await expect(page.locator('[data-role=page-index]')).toHaveText('1/2');
  await expect(page.locator('.te-quota-conclusion')).toContainText('（第 2 页）');
});

test('TS-16 overage shows a thin band and the reset says back within quota', async ({ page }) => {
  await open(page, { locale: 'en' }, data => {
    for (const [index, row] of data.projection.rows.entries()) {
      const account = row.accounts[0];
      if (index === 3) row.name = { en: 'Gemini CLI', zh: 'Gemini CLI' };
      for (const window of account.windows) window.resetsAt =
        index === 3 ? '2026-11-04T13:00:00Z' : '2026-11-06T13:00:00Z';
    }
  });
  const lane = page.locator('[data-role=tape-lane]').filter({ hasText: 'Gemini CLI' });
  await expect(lane.locator('.te-tape-metered')).toHaveCount(1);
  await expect(lane.locator('.te-tape-available')).toHaveCount(1);
    // #2501: the whole sentence is wider than the line, so the short form stands and the hover keeps the rest.
  await expect(page.locator('.te-quota-conclusion')).toHaveText('Gemini CLI back within quota 13:00 (PAYG now)');
  await expect(page.locator('.te-quota-conclusion')).toHaveAttribute('title', 'Gemini CLI back within quota 13:00 (pay-as-you-go now)');
});

test('TS-01 the divider sits at glass y 264.5 and four lanes share the ruler origin', async ({ page }) => {
  const deck = await open(page);
  const divider = await deck.tape.boundingBox();
  expect([divider.x, divider.width]).toEqual([114, 436]);
  const tracks = page.locator('.te-tape-track');
  const first = await tracks.nth(0).boundingBox(), second = await tracks.nth(1).boundingBox();
  expect(second.y - first.y).toBeCloseTo(16, 0);
  expect(deck.band.height).toBe(64);
  expect(deck.band.width).toBe(338);
  expect(first.x).toBeCloseTo(deck.band.x, 0);
  const glass = await page.locator('.te-screen').boundingBox();
  expect(deck.band.x - glass.x - 4).toBe(104);
  expect(divider.y - glass.y - 4).toBeCloseTo(264.5, 1);
  expect(deck.band.y - divider.y).toBe(20);
  const clock = deck.tape.getByText('12:00', { exact: true });
  const tick = await clock.evaluate(label => {
    const baseline = document.createElement('i');
    baseline.style.display = 'inline-block';
    label.append(baseline);
    const y = baseline.getBoundingClientRect().top;
    baseline.remove();
    const { x, width } = label.getBoundingClientRect();
    return { x: x + width / 2, y };
  });
  expect(tick.x - glass.x - 4).toBeCloseTo(104, 0);
  expect(tick.y - glass.y - 4).toBeGreaterThanOrEqual(268);
  expect(tick.y - glass.y - 4).toBeLessThanOrEqual(281);
  const lower = await page.locator('.te-lower').boundingBox();
  const labels = deck.tape.locator('.te-tape-lane > span');
  for (let index = 0; index < 4; index++) {
    const track = await tracks.nth(index).boundingBox();
    const label = await labels.nth(index).boundingBox();
    expect(track.y + track.height / 2 - divider.y).toBe(28 + index * 16);
    expect(track.y + track.height).toBeLessThanOrEqual(lower.y + lower.height);
    expect(label.y + label.height).toBeLessThanOrEqual(lower.y + lower.height);
    for (const marker of await tracks.nth(index).locator('.te-tape-reset').all()) {
      const bounds = await marker.boundingBox();
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(lower.y + lower.height);
    }
  }
  const reset = await tracks.nth(0).locator('.te-tape-reset').first().boundingBox();
  const centre = reset.x + reset.width / 2;
  expect(reset.height).toBe(13);
  expect(centre - first.x).toBeCloseTo(deck.band.width / 24, 0);
});

test('TS-07 TS-09 a second push keeps its time and the final edge springs back', async ({ page }) => {
  const deck = await open(page, { reduceMotion: false });
  // The Deck is fixed-width. Give the captured pointer room for a single continuous drag past it.
  await page.setViewportSize({ width: 1700, height: 528 });
  const edge = deck.band.x + deck.band.width, firstHandoff = edge + 27;
  await deck.reachEnd();
  const partialMoment = await deck.moment();
  await page.mouse.move(edge + 15, deck.y);
  expect(await cursorX(page)).toBeCloseTo(edge - 3, 0);
  await page.mouse.up();
  await expect.poll(() => cursorX(page)).toBeCloseTo(edge, 0);
  await expect(deck.tape).toHaveAttribute('data-range', 'today');
  expect(await deck.moment()).toBe(partialMoment);

  await deck.reachEnd();
  const firstMoment = await deck.moment();
  await page.mouse.move(firstHandoff, deck.y);
  await expect(deck.tape).toHaveAttribute('data-range', '7d');
  expect(await deck.moment()).toBe(firstMoment);
  await expect.poll(() => cursorX(page)).toBeCloseTo(deck.band.x + deck.band.width / 7, 0);

  const weekEnd = firstHandoff + Math.ceil(deck.band.width * 6 / 7);
  await page.mouse.move(weekEnd, deck.y);
  await expect(page.locator('.te-tape-more')).toBeVisible();
  const moment = await deck.moment();
  const secondHandoff = weekEnd + 21;
  await page.mouse.move(secondHandoff, deck.y);
  await expect(deck.tape).toHaveAttribute('data-range', '30d');
  expect(await deck.moment()).toBe(moment);
  const monthBand = await page.evaluate(() => {
    const { x, width } = document.querySelector('.te-tape-overlay').getBoundingClientRect();
    return { x, width };
  });
  await expect.poll(() => cursorX(page)).toBeCloseTo(monthBand.x + monthBand.width * 7 / 30, 0);

  const monthEnd = secondHandoff + Math.ceil(deck.band.width * 23 / 30);
  const monthEdge = monthBand.x + monthBand.width;
  await page.mouse.move(monthEnd, deck.y);
  await expect.poll(() => cursorX(page)).toBeCloseTo(monthEdge, 0);
  await page.waitForTimeout(150);
  await page.mouse.move(monthEnd + 10, deck.y);
  expect(await cursorX(page)).toBeCloseTo(monthEdge - 3, 0);
  await page.mouse.move(monthEnd + 21, deck.y);
  expect(await cursorX(page)).toBeCloseTo(monthEdge - 6, 0);
  await expect(page.locator('.te-tape-more')).toHaveCount(0);
  const monthMoment = await deck.moment();
  await page.mouse.up();
  await expect.poll(() => cursorX(page)).toBeCloseTo(monthEdge, 0);
  await expect(deck.tape).toHaveAttribute('data-range', '30d');
  expect(await deck.moment()).toBe(monthMoment);
});

test('designer captures day and night in English and Chinese at Now, the right end and after the handoff', async ({ browser }) => {
  test.skip(!pictures, 'Set TE_TAPE_PICTURES to save designer captures');
  test.setTimeout(90_000);
  for (const theme of ['day', 'night']) {
    for (const locale of ['en', 'zh-CN']) {
      const page = await browser.newPage({ timezoneId: 'UTC', deviceScaleFactor: 2 });
      const deck = await open(page, { theme, locale, reduceMotion: false }, data => {
        data.projection.rows.find(row => row.id === 'zcode').name = { en: 'Z.ai Coding Max', zh: 'Z.ai Coding Max' };
      });
      const shot = async (stage, filenameLocale = locale) => {
        // The headless WebKit clock can leave CSS transitions pending after the tape lands.
        for (const selector of ['.te-range-thumb', '.te-range-ghost']) {
          await page.locator(selector).evaluate(element => element.getAnimations().forEach(animation => animation.finish()));
        }
        if (stage !== 'now') await expect(deck.ghost).toHaveCSS('opacity', '0.55');
        if (stage === 'seven-days') {
          await expect(page.locator('.te-range-thumb')).toHaveCSS('transform', 'matrix(1, 0, 0, 1, 80, 0)');
        }
        await page.screenshot({ path: `${pictures}/${theme}-${filenameLocale}-${stage}.png` });
      };
      await expect(deck.plate).toHaveCount(0);
      await expect(deck.line).toBeHidden();
      await shot('now');
      await deck.reachEnd();
      const moment = locale === 'en' ? 'Thu 12:00' : '周四 12:00';
      await expect(deck.plate).toHaveText(moment);
      if ((theme === 'day' && locale === 'zh-CN') || (theme === 'night' && locale === 'en')) {
        // The designer asked for English in the black capture, with the filename supplied by the brief.
        await page.mouse.move(deck.band.x + deck.band.width + 24.9, deck.y);
        await expect(deck.tape).toHaveAttribute('data-range', 'today');
        await expect(page.locator('.te-tape-more')).toBeVisible();
        await expect.poll(() => cursorX(page)).toBeCloseTo(deck.band.x + deck.band.width - 6, 0);
        await shot('right-end', 'zh-CN');
      }
      await page.mouse.move(deck.band.x + deck.band.width + 27, deck.y);
      await page.mouse.up();
      await expect(deck.tape).toHaveAttribute('data-range', '7d');
      await expect(deck.plate).toHaveText(moment);
      await expect(deck.tape.locator('.te-tape-ruler-plate')).toHaveText(moment);
      await expect(deck.tape.locator('.te-tape-ruler-plate')).toHaveCSS('height', '13px');
      await expect.poll(() => cursorX(page)).toBeCloseTo(deck.band.x + deck.band.width / 7, 0);
      await expect(deck.tape).toHaveCSS('opacity', '1');
      await expect(page.locator('.te-tape-note')).toHaveCount(0);
      const claude = page.getByRole('row').filter({ hasText: 'Claude Code' }).locator('[data-remaining="100"] b');
      await expect(claude).toHaveCSS('color', 'rgb(240, 240, 236)');
      await expect(claude).toHaveCSS('font-size', '19px');
      await shot('seven-days');
      await page.close();
    }
  }
});

test('TS-20 the tour opens on numbered keys and teaches the push on step four', async ({ page }) => {
  await open(page, { teTour: true });
  const tour = page.getByRole('dialog');
  await expect(tour.getByRole('img')).toHaveAccessibleName('第 1 步，共 5 步');
  await expect(tour.getByRole('heading')).toHaveText(/编号键/);
  for (let i = 0; i < 3; i++) await tour.locator('[data-tour=next]').click();
  await expect(tour.getByRole('img')).toHaveAccessibleName('第 4 步，共 5 步');
  await expect(tour.getByRole('heading')).toHaveText(/时间带/);
  await expect(tour).toContainText('到右端再往右推一下，看得更远');
  await tour.locator('[data-tour=next]').click();
  await expect(tour.getByRole('img')).toHaveAccessibleName('第 5 步，共 5 步');
  await expect(tour.getByRole('heading')).toHaveText(/速览/);
});

test('P2-49 across both banks a fact wins only within fifteen minutes, and its name selects it', async ({ page }) => {
  const configure = data => {
    const instant = minutes => new Date(+now + minutes * 60_000).toISOString();
    for (const [index, row] of data.projection.rows.entries()) {
      const [account] = row.accounts;
      for (const window of account.windows) window.resetsAt = instant(48 * 60);
      if (index === 4) account.windows.find(window => window.id === 'week').resetsAt = instant(44);
    }
    const [codex] = data.projection.rows;
    const [account] = codex.accounts;
    data.details.forecasts = [{ source: codex.id, subscriptionRef: account.subscriptionRef,
      windowId: 'week', runsOutAt: instant(30), pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
  };
  const deck = await open(page, { locale: 'en' }, configure, 'multi-page');
  const heading = page.locator('.te-quota-conclusion');
  const row = deck.data.projection.rows[4];
  await expect(heading.getByRole('link')).toHaveText(row.name.en);
  await expect(heading).toContainText('(page 2)');
  await expect(heading).not.toContainText('Codex');
  const reset = row.accounts[0].windows.find(window => window.id === 'week');
  reset.resetsAt = new Date(+now + 46 * 60_000).toISOString();
  expect(await deck.receive('display', { data: deck.data })).toBe(true);
  await expect(heading.getByRole('link')).toHaveText('Codex');
  await expect(heading.locator('[data-estimate=true]')).toContainText('runs out ~12:30');
  await heading.getByRole('link', { name: 'Codex · Quota', exact: true }).click();
  await expect(page.locator('[data-role=te-subscription]').first()).toHaveAttribute('aria-pressed', 'true');
});

test('P2-49 a fact keeps priority over a forecast at the same instant in the preview', async ({ page }) => {
  const configure = data => {
    const instant = minutes => new Date(+now + minutes * 60_000).toISOString();
    for (const [index, row] of data.projection.rows.entries()) {
      const [account] = row.accounts;
      for (const window of account.windows) window.resetsAt = instant(48 * 60);
      if (index === 4) account.windows.find(window => window.id === 'week').resetsAt = instant(30);
    }
    const [codex] = data.projection.rows;
    const [account] = codex.accounts;
    data.details.forecasts = [{ source: codex.id, subscriptionRef: account.subscriptionRef,
      windowId: 'week', runsOutAt: instant(30), pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
  };
  const deck = await open(page, { locale: 'en' }, configure, 'multi-page');
  const heading = page.locator('.te-quota-conclusion');
  const name = deck.data.projection.rows[4].name.en;
  await expect(heading.getByRole('link')).toHaveText(name);
  await page.locator('[data-act=tape-next]').click();
  await expect(page.locator('.te-tape-preview')).toBeVisible();
  await expect(heading.getByRole('link')).toHaveText(name);
  await expect(heading.locator('[data-estimate=false]')).toBeVisible();
});

test('P2-49 unused session reset is drawn and skipped by the event key and scrub snapping', async ({ page }) => {
  const deck = await open(page, { locale: 'en' }, data => {
    data.projection.rows = data.projection.rows.slice(0, 1);
    const [account] = data.projection.rows[0].accounts;
    for (const window of account.windows) {
      window.resetsAt = window.id === 'five' ? '2026-11-04T13:00:00Z' : '2026-11-04T17:00:00Z';
    }
  });
  await expect(deck.tape.locator('.te-tape-reset')).toHaveCount(2);
  await page.mouse.click(deck.band.x + deck.band.width * 1.25 / 24, deck.y);
  await expect.poll(deck.moment).toContain('13:15');
  await deck.tape.press('Escape');
  await page.getByRole('button', { name: 'Next change' }).click();
  await expect.poll(deck.moment).toContain('17:00');
});

test('P2-49 hovering a strip mark shows its legend without starting a preview', async ({ page }) => {
  const deck = await open(page, { locale: 'en' });
  const available = deck.tape.locator('.te-tape-available').first();
  await available.hover();
  const legend = page.locator('[data-role=te-tape-legend]');
  await expect(legend).toContainText('Available');
  await expect(legend).toBeVisible();
  await expect(deck.plate).toHaveCount(0);
  await page.locator('[data-role=te-range-key]').first().hover();
  await expect(legend).toBeHidden();
});

test('P2-51 the ZCode peak is hatched visibly today and in seven days, and not on thirty', async ({ page }) => {
  const deck = await open(page, { locale: 'en' }, data => {
    withZCodeSecond(data);
    data.details.peaks = [
      { rowId: 'zcode', status: 'confirmed', startsAt: '2026-11-04T14:00:00Z', endsAt: '2026-11-04T18:00:00Z' },
      { rowId: 'zcode', status: 'tentative', startsAt: '2026-11-04T19:00:00Z', endsAt: '2026-11-04T22:00:00Z' },
    ];
  });
  const peak = deck.tape.getByRole('group', { name: 'ZCode', exact: true }).locator('.te-tape-peak');
  for (const range of ['today', '7d']) {
    await page.locator(`[data-role=te-range-key][data-act="${range}"]`).click();
    await expect(peak).toHaveCount(2);
    await expect(peak.first()).toBeVisible();
    await expect(peak.last()).toHaveAttribute('data-tip', /tentative/);
    await expect(peak.first()).toHaveCSS('background-image', /^repeating-linear-gradient/);
    expect((await peak.first().boundingBox()).width).toBeGreaterThan(1);
  }
  // The approved design draws none on thirty days: a four-hour window there is under 2 pt wide.
  await page.locator('[data-role=te-range-key][data-act="30d"]').click();
  await expect(deck.tape).toHaveAttribute('data-range', '30d');
  await expect(peak).toHaveCount(0);
});

test('P2-49 the strip paints forecasts dotted and distinguishes open announcements from confirmed resets', async ({ page }) => {
  const deck = await open(page, { locale: 'en' }, data => {
    const [codex] = data.projection.rows;
    const [account] = codex.accounts;
    data.projection.rows = [codex];
    for (const window of account.windows) window.resetsAt = '2026-11-05T12:00:00Z';
    data.details.forecasts = [{ source: codex.id, subscriptionRef: account.subscriptionRef, windowId: 'week',
      runsOutAt: '2026-11-04T14:00:00Z', pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
    const notice = (id, status, time) => ({
      id, version: 1, rowId: codex.id, provider: 'openai', status, kind: 'direct_reset',
      publishedAt: now.toISOString(), expiresAt: '2026-11-05T12:00:00Z',
      schedule: { from: time, through: time, precision: 'deadline' },
      source: { kind: 'publication', publicationId: data.details.publication.publicationId },
    });
    data.details.resetEvents = [
      notice('announced-reset', 'announced', '2026-11-04T16:00:00Z'),
      notice('confirmed-reset', 'confirmed', '2026-11-04T18:00:00Z'),
    ];
  });
  await expect(deck.tape.locator('.te-tape-forecast')).toHaveCSS('background-image', /^repeating-linear-gradient/);
  const openMark = deck.tape.locator('button[data-confirmed=false]');
  const solidMark = deck.tape.locator('button[data-confirmed=true]');
  await expect(openMark).toBeVisible();
  await expect(solidMark).toBeVisible();
  expect(await openMark.evaluate(node => getComputedStyle(node).backgroundColor)).not.toBe(
    await solidMark.evaluate(node => getComputedStyle(node).backgroundColor));
  await openMark.click();
  await expect.poll(deck.moment).toContain('16:00');
  // #2919: the whole sentence does not fit beside the preview's plate and keys, so the line drops "(unconfirmed)", as
  // the approved design does (design review of #2947). The hollow mark and the full text in the title still say it.
  const conclusion = page.locator('.te-quota-conclusion');
  await expect(conclusion.locator('[data-compact]')).toHaveText('announced reset');
  await expect(conclusion).toHaveAttribute('title', /Codex announced reset \(unconfirmed\)/);
  await expect(conclusion.locator('.te-tape-event-mark')).toHaveAttribute('data-mark', '◇');
  expect(await conclusion.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
});

// #2501 design review, item 1: the fourth column counts the home range, and its heading keeps naming it while the ruler is wider.
test('#2501: after a push widens the ruler, the Usage heading and its figures still name the home range', async ({ page }) => {
  const deck = await open(page);
  const header = page.locator('[data-role=quota-home-usage-header]'), cells = page.locator('[data-role=quota-home-usage]');
  await expect(header).toHaveText('用量 · 今天');
  // The rows without an extra window hold usage before and after; the push may only add one back to the column.
  const figures = () => cells.evaluateAll(nodes => Object.fromEntries(nodes.map(node =>
    [node.closest('[role=row]').querySelector('.te-reading-name').textContent, node.textContent])));
  const before = await figures();
  await deck.reachEnd();
  await page.mouse.move(deck.band.x + deck.band.width + 28, deck.y);
  await expect(deck.tape).toHaveAttribute('data-range', '7d');
  await expect(header).toHaveText('用量 · 今天');
  expect(await figures()).toMatchObject(before);
});

// #2501 design review: the conclusion states the time and that use is paid now, in both languages, with the longest names.
for (const [locale, line_] of [['en', name => name + ' back within quota 13:00 (PAYG now)'], ['zh-CN', name => name + ' 13:00 恢复额度（现在按量付费）']]) {
  for (const name of ['Gemini CLI', 'Claude Code', 'GitHub Copilot']) {
    test(`#2501: the ${locale} overage conclusion keeps "${name}" whole and clear of the arrow keys`, async ({ page }) => {
      await open(page, { locale }, data => {
        for (const [index, row] of data.projection.rows.entries()) {
          if (index === 3) row.name = { en: name, zh: name };
          for (const window of row.accounts[0].windows) window.resetsAt = index === 3 ? '2026-11-04T13:00:00Z' : '2026-11-06T13:00:00Z';
        }
      });
      const heading = page.locator('.te-quota-conclusion'), member = heading.locator('.te-tape-event-name');
      // The mark of a row that opens takes the place of the last words here: this one name reads the approved short form,
      // and its title keeps the whole sentence.
      const short = locale === 'en' && name === 'GitHub Copilot';
      await expect(heading).toHaveText(short ? name + ' PAYG until 13:00' : line_(name));
      if (short) await expect(heading).toHaveAttribute('title', name + ' back within quota 13:00 (pay-as-you-go now)');
      expect(await member.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
      expect(await heading.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
      const [line, keys] = await Promise.all([heading.boundingBox(), page.locator('.te-tape-event-controls').boundingBox()]);
      expect(line.x + line.width).toBeLessThanOrEqual(keys.x);
    });
  }
}

// The pointer's label and the ruler's words that are still painted and meet it.
const covered = page => page.evaluate(() => {
  const tip = document.querySelector('.te-tape-tip'), label = tip.getBoundingClientRect();
  const painted = [...document.querySelectorAll('[data-role=tape-day]')].filter(tick => {
    const style = getComputedStyle(tick);
    return style.visibility !== 'hidden' && style.opacity !== '0';
  });
  return {
    shown: !tip.hidden, text: tip.textContent,
    hit: painted.filter(tick => {
      const box = tick.getBoundingClientRect();
      return box.right > label.left && box.left < label.right && box.bottom > label.top && box.top < label.bottom;
    }).map(tick => tick.textContent),
  };
});
// The first visit's help text takes ruler words away on its own; these readings are taken without it.
const helpSeen = page => page.addInitScript(() => localStorage.setItem('te-tape-hover-help', '1'));

for (const theme of ['day', 'night']) for (const locale of ['en', 'zh-CN']) {
  test(`#2926 the pointer label never meets an hour tick or a day name: ${locale}, ${theme}`, async ({ page }) => {
    await helpSeen(page);
    const deck = await open(page, { locale, theme });
    for (const range of ['today', '7d']) {
      await page.locator(`[data-role=te-range-key][data-act="${range}"]`).click();
      await expect(deck.tape).toHaveAttribute('data-range', range);
      const words = await page.locator('[data-role=tape-day]').evaluateAll(ticks => ticks.map(tick => {
        const box = tick.getBoundingClientRect();
        return { text: tick.textContent, left: box.left, right: box.right };
      }));
      // Today has hour ticks and the next day's name; seven days has day names only.
      expect(words.length).toBeGreaterThan(range === 'today' ? 3 : 5);
      for (const word of words) {
        // On the word and just to either side of it, as far as the pointer can go on the band.
        for (const at of [(word.left + word.right) / 2, word.left - 8, word.right + 8]) {
          const spot = Math.max(deck.band.x + 1, Math.min(deck.band.x + deck.band.width - 1, at));
          await page.mouse.move(spot, deck.y);
          const found = await covered(page);
          expect(found.shown).toBe(true);
          expect(found.hit, `${range}: ${found.text} next to ${word.text}`).toEqual([]);
        }
      }
      // A word the label no longer meets comes back.
      await page.mouse.move(0, 0);
      await expect(page.locator('.te-tape-tip')).toBeHidden();
      for (const tick of await page.locator('[data-role=tape-day]').all()) await expect(tick).toBeVisible();
    }
  });
}

test('#2926 on thirty days the pointer label carries its date and stays on the ruler', async ({ page }) => {
  await helpSeen(page);
  const deck = await open(page, { locale: 'en' });
  await page.locator('[data-role=te-range-key][data-act="30d"]').click();
  await expect(deck.tape).toHaveAttribute('data-range', '30d');
  const tip = page.locator('.te-tape-tip');
  // WebKit and the scaled Deck quantize the pointer, so only the form of the stamp is fixed.
  await page.mouse.move(deck.band.x + deck.band.width / 2, deck.y);
  await expect(tip).toHaveText(/^Nov (18|19|20) \d\d:\d\d$/);
  for (const fraction of [0, .25, .5, .75, 1]) {
    await page.mouse.move(deck.band.x + 1 + (deck.band.width - 2) * fraction, deck.y);
    const found = await covered(page), box = await tip.boundingBox();
    expect(found.hit, found.text).toEqual([]);
    expect(box.x).toBeGreaterThanOrEqual(deck.band.x - .5);
    expect(box.x + box.width).toBeLessThanOrEqual(deck.band.x + deck.band.width + .5);
  }
});

// The pointer on every quarter of the band, both ends included.
const QUARTERS = [0, .25, .5, .75, 1];
const along = (deck, fraction) => deck.band.x + 1 + (deck.band.width - 2) * fraction;

for (const [locale, thursday, friday] of [['en', 'Thu', 'Fri'], ['zh-CN', '四', '五']]) {
  test(`#2926 the pointer label names the day of a time that is not today: ${locale}`, async ({ page }) => {
    await helpSeen(page);
    const deck = await open(page, { locale });
    const tip = page.locator('.te-tape-tip');
    // The middle of a day name is the midnight that begins its day.
    const midnight = async name => {
      const box = await page.locator('[data-role=tape-day]', { hasText: new RegExp(`^${name}$`) }).boundingBox();
      return box.x + box.width / 2;
    };
    let at = await midnight(thursday);
    // The tape writes a day as one character; the pointer label writes the whole weekday.
    const said = day => (locale === 'en' ? '' : '周') + day;
    await page.mouse.move(at - 8, deck.y);
    await expect(tip).toHaveText(/^2[23]:\d\d$/);
    await page.mouse.move(at + 8, deck.y);
    await expect(tip).toHaveText(new RegExp(`^${said(thursday)} 0[01]:\\d\\d$`));
    await page.locator('[data-role=te-range-key][data-act="7d"]').click();
    await expect(deck.tape).toHaveAttribute('data-range', '7d');
    at = await midnight(friday);
    await page.mouse.move(at - 3, deck.y);
    await expect(tip).toHaveText(new RegExp(`^${said(thursday)} 2[23]:\\d\\d$`));
    await page.mouse.move(at + 3, deck.y);
    await expect(tip).toHaveText(new RegExp(`^${said(friday)} 0[01]:\\d\\d$`));
    for (const fraction of QUARTERS) {
      await page.mouse.move(along(deck, fraction), deck.y);
      const found = await covered(page), box = await tip.boundingBox();
      expect(found.hit, found.text).toEqual([]);
      expect(box.x).toBeGreaterThanOrEqual(deck.band.x - .5);
      expect(box.x + box.width).toBeLessThanOrEqual(deck.band.x + deck.band.width + .5);
    }
  });

  for (const range of ['today', '7d', '30d']) {
    test(`#2926 the first visit's help text gives way to the pointer label: ${locale}, ${range}`, async ({ page }) => {
      const deck = await open(page, { locale });
      await page.locator(`[data-role=te-range-key][data-act="${range}"]`).click();
      await expect(deck.tape).toHaveAttribute('data-range', range);
      for (const fraction of QUARTERS) {
        await page.mouse.move(along(deck, fraction), deck.y);
        const found = await page.evaluate(() => {
          const tip = document.querySelector('.te-tape-tip'), help = document.querySelector('.te-tape-help');
          return {
            text: tip.textContent, shown: !tip.hidden, help: !help.hidden,
            space: help.getBoundingClientRect().left - tip.getBoundingClientRect().right,
            faded: [...document.querySelectorAll('[data-role=tape-day]')].filter(tick => tick.style.opacity === '0').length,
          };
        });
        expect(found.shown).toBe(true);
        // At the left end there is room for both, so the help is really on its first visit here.
        if (fraction === 0) expect(found.help).toBe(true);
        if (found.help) expect(found.space, found.text).toBeGreaterThanOrEqual(8);
        else expect(found.faded, `ruler words left faded by a hidden help at ${found.text}`).toBe(0);
        // At the right end the label stands where the help does.
        if (fraction === 1) expect(found.help).toBe(false);
      }
    });
  }
}
