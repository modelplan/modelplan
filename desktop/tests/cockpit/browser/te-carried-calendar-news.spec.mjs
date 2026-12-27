// SPDX-License-Identifier: MIT
// #3354: the news-clock cap of D466, checked on the TE Deck's Alerts list. Synthetic data only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:30:00Z').getTime();
const minute = 60_000, hour = 3_600_000;
const iso = at => new Date(at).toISOString();

// A banked reset confirmed `age` ago whose own expiry is weeks away: only the news clock can end it. A banked reset is
// never retired by a restarted window.
function banked(age) {
  const data = sampleWithDetails();
  data.details.resetEvents = [{ version: 1, id: 'banked-news', provider: 'openai', rowId: data.projection.rows[0].id,
    kind: 'reset_credit', status: 'confirmed', publishedAt: iso(now - age - hour), confirmedAt: iso(now - age),
    expiresAt: iso(now + 28 * 24 * hour), source: { kind: 'publication', publicationId: '0123456789abcdef01234567' } }];
  return data;
}

async function open(page, data) {
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage(raw) { window.sent.push(JSON.parse(raw)); } } } };
  });
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date(now));
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell })).toBe(true);
  // The cockpit is hidden while the news arrives: nothing was looked at.
  expect(await receive('visibility', { visible: false, occluded: false, key: false })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  return receive;
}

const newsLine = page => page.locator('[data-role=te-reminder-list] li[data-level=blue]');

test('D466 unseen news is capped at 24 h after its start even with the cockpit hidden', async ({ page }) => {
  // Confirmed 23 h 59 min ago; the cockpit stays hidden until the cap has passed.
  const receive = await open(page, banked(24 * hour - minute));
  const later = now + minute;
  await page.clock.setFixedTime(new Date(later));
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('tick', { nowUnixMs: String(later), reason: 'deadline' })).toBe(true);
  await page.locator('[data-role=te-alert]').press('Enter');
  await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
  await expect(newsLine(page)).toHaveCount(0);
});

test('TE Alerts still lists hidden-time news inside its 24 h', async ({ page }) => {
  // The control of the cap test: one minute earlier in its life, the same news is listed.
  const receive = await open(page, banked(24 * hour - 2 * minute));
  const later = now + minute;
  await page.clock.setFixedTime(new Date(later));
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('tick', { nowUnixMs: String(later), reason: 'deadline' })).toBe(true);
  await page.locator('[data-role=te-alert]').press('Enter');
  await expect(newsLine(page)).toHaveCount(1);
});
