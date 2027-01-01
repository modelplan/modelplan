// SPDX-License-Identifier: MIT
// #4239 Page-only states are captured here, alongside the hosted Deck scene.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance } from '../fixture.mjs';
import { deck, LOCALES, session, whereData } from '../page-states-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const scene = () => whereData(ref => [
  session('a', 3_600_000, { ref, title: 'Fix sign-in redirect and add regression tests' }),
  session('b', 5_200_000, { ref, title: 'Tidy import script', last: '2026-12-30T12:20:00Z' }),
  session('c', 2_800_000, { ref, last: '2026-12-30T12:15:00Z' }),
  session('d', 700_000, { ref: null, title: 'Resize the icons', last: '2026-12-30T12:10:00Z' }),
], { running: { 0: 41 }, usual: { 0: 86 }, unbound: true });

const dotSelector = '.te-where-running > i';
for (const locale of LOCALES) for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  test(`Where rows, dot extremes and details in ${locale} on ${finish}`, async ({ page }, info) => {
    const d = deck(page, locale, { expect });
    await d.open({ page: 'where', data: scene(), appearance: { theme, reduceMotion: false } });
    const root = page.locator('[data-role=te-deck]');
    await expect(root).toHaveAttribute('data-finish', finish);
    const capture = async name => {
      await page.mouse.move(0, 0);
      await expect(page.locator('.te-ghost')).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      const id = `where-${name}-${finish}-${locale}`;
      const path = info.outputPath(id + '.png');
      await root.screenshot({ path });
      await info.attach(id, { path, contentType: 'image/png' });
    };
    const dot = d.session('3.6M').locator(dotSelector);
    await expect(dot).toHaveCSS('width', '5px');
    await expect(dot).toHaveCSS('height', '5px');
    await expect(dot).toHaveCSS('animation-duration', '4s');
    for (const [phase, opacity] of [[0, '1'], [2400, '0.35']]) {
      await dot.evaluate((node, time) => {
        const [pulse] = node.getAnimations();
        pulse.pause();
        pulse.currentTime = time;
      }, phase);
      await expect(dot).toHaveCSS('opacity', opacity);
      await capture(phase ? 'low' : 'high');
    }
    for (const [tokens, name] of [['3.6M', 'long-title'], ['700K', 'unknown-account']]) {
      await d.session(tokens).locator('[role=rowheader] b').click();
      const details = page.locator('[data-role=te-where-details]');
      await expect(details).toBeVisible();
      await expect(details).toContainText(name === 'long-title' ? 'regression tests' : 'Resize the icons');
      await capture(name);
    }
  });
}

test('Where running dot respects Reduce Motion, Steady and a hidden Deck', async ({ page }) => {
  const d = deck(page, 'en', { expect });
  await d.open({ page: 'where', data: scene() });
  const dot = d.session('3.6M').locator(dotSelector);
  await expect(dot).toHaveCSS('animation-name', 'none');
  await d.receive('appearance', { ...appearance, teSteadyLamp: true });
  await expect(dot).toHaveCSS('animation-name', 'none');
  await d.receive('appearance', { ...appearance, teSteadyLamp: false });
  await expect(dot).toHaveCSS('animation-duration', '4s');
  await d.receive('visibility', { visible: false, occluded: false, key: false });
  await expect.poll(() => page.evaluate(selector => document.querySelector(selector)?.getAnimations().length ?? 0, dotSelector)).toBe(0);
});
