// SPDX-License-Identifier: MIT
// D875: "rest at the end, push once more" on the real page. The state table itself is in unit/te-tape-push.test.mjs.
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { FIXTURES } from '../fidelity/fixtures.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:00:00Z');
const pictures = process.env.TE_TAPE_PICTURES;

async function open(page, look = {}) {
  const { scene, mut } = FIXTURES.normal.skin;
  const made = scenes[scene](), data = mut ? mut(made.data) : made.data;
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
  await page.evaluate(() => document.fonts.ready);
  const band = await page.locator('.te-tape-overlay').boundingBox();
  const plate = page.locator('.te-tape-preview .te-badge');
  return {
    receive, today, band, plate, y: band.y + 12,
    tape: page.locator('[data-role=quota-tape]'), line: page.locator('[data-role=tape-handle]'), ghost: page.locator('.te-range-ghost'),
    range: () => page.locator('[data-role=te-range-key][aria-pressed=true]').getAttribute('data-act'),
    said: action => page.evaluate(name => window.sent.filter(message => message.action === name).map(message => message.key), action),
    moment: async () => (await plate.textContent()).replace('›', ''),
    /** Drags to just past the end and rests until the mark shows. */
    async reachEnd() {
      await page.mouse.move(band.x + band.width * .6, band.y + 12);
      await page.mouse.down();
      await page.mouse.move(band.x + band.width + 2, band.y + 12, { steps: 4 });
      await expect(page.locator('.te-tape-more')).toBeVisible();
    },
  };
}
const x = async locator => (await locator.boundingBox()).x;

test('a push at the end widens the range once, the moment and the faint line stay, Esc restores it', async ({ page }) => {
  const deck = await open(page);
  await deck.reachEnd();
  const moment = await deck.moment(), ghost = await x(deck.ghost), reading = await page.locator('.te-top').textContent();
  const end = deck.band.x + deck.band.width + 2;
  await page.mouse.move(end + 15, deck.y);
  expect(await deck.range()).toBe('today');
  await page.mouse.move(end + 23, deck.y);
  expect(await deck.range()).toBe('7d');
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

test('Shift and the right arrow reach the end first; a new press widens; 60 s without input goes back', async ({ page }) => {
  const deck = await open(page);
  for (let i = 0; i < 6; i++) await deck.tape.press('Shift+ArrowRight');
  const moment = await deck.moment();
  expect(await deck.range()).toBe('today');
  await page.keyboard.down('Shift');
  await page.keyboard.down('ArrowRight');
  expect(await deck.range()).toBe('7d');
  expect(await deck.moment()).toBe(moment);
  await page.keyboard.up('ArrowRight');
  await page.keyboard.up('Shift');
  await page.locator('[data-role=te-screen]').evaluate(screen =>
    screen.getAnimations().find(animation => animation.effect?.getTiming().duration === 60_000).finish());
  await expect(deck.plate).toHaveCount(0);
  expect(await deck.range()).toBe('today');
});

test('a click on the lever during the preview is the user choice and keeps the moment', async ({ page }) => {
  const deck = await open(page);
  await deck.tape.press('Shift+ArrowRight');
  const moment = await deck.moment();
  await page.locator('[data-role=te-range-key][data-act="30d"]').click();
  expect(await deck.moment()).toBe(moment);
  expect(await deck.said('rangeSelect')).toEqual(['30d']);
  await page.keyboard.press('Escape');
  expect(await deck.range()).toBe('30d');
});

test('turning the knob goes back to now first', async ({ page }) => {
  const deck = await open(page);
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
  const end = deck.band.x + deck.band.width, rested = await x(deck.line);
  await page.mouse.move(end + 17, deck.y);
  expect(rested - await x(deck.line)).toBeCloseTo(4.5, 0);
  await shot('2-push');
  await page.mouse.move(end + 25, deck.y);
  expect(await deck.range()).toBe('7d');
  // Hold the change at 40 % of its time for the picture; the loop paints it.
  await page.locator('[data-role=te-screen]').evaluate(screen => {
    const zoom = screen.getAnimations().find(animation => animation.effect?.getTiming().duration === 220);
    if (zoom) { zoom.pause(); zoom.currentTime = 70; window.zoom = zoom; }
  });
  expect(await page.evaluate(() => !!window.zoom)).toBe(true);
  await page.waitForTimeout(60);
  await shot('3-zoom');
  const passing = await x(deck.line);
  expect(passing).toBeLessThan(end - 20);
  expect(passing).toBeGreaterThan(deck.band.x + deck.band.width / 7 + 20);
  await page.evaluate(() => window.zoom.finish());
  await expect.poll(() => x(deck.line)).toBeCloseTo(deck.band.x + deck.band.width / 7, 0);
  await page.mouse.up();
  await shot('4-after');
  expect(await deck.said('deckDetent')).toHaveLength(1);
  await page.keyboard.press('Escape');
  await page.locator('[data-role=te-screen]').evaluate(screen => screen.getAnimations().forEach(animation => animation.finish()));
  await expect(deck.line).toBeHidden();
  await page.waitForTimeout(200);
  await shot('5-now');
  expect(await deck.range()).toBe('today');
});
