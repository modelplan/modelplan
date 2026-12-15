// SPDX-License-Identifier: MIT
// The LCD text of the TE web body against the frozen prototype (designer review 1869-1870, section 2 A-G).
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { FIXTURES } from '../fidelity/fixtures.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:00:00Z');

async function open(page, { name = 'normal', locale = 'en', theme = 'day', form = 'deck' } = {}) {
  const { scene, mut } = FIXTURES[name].skin;
  const made = scenes[scene]();
  const data = mut ? mut(made.data) : made.data;
  await page.setViewportSize(form === 'glance' ? { width: 352, height: 396 } : { width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te' + (form === 'glance' ? '&form=glance' : '') + '&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, locale, theme, reduceMotion: true }, shell, ...(made.load ?? {}) })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.evaluate(() => document.fonts.ready);
  return receive;
}

// The baseline of an element's first line, from a zero-size inline probe.
const baseline = (page, selector, index = 0) => page.locator(selector).nth(index).evaluate(node => {
  const probe = document.createElement('i');
  probe.style.display = 'inline-block'; probe.style.width = '0'; probe.style.height = '0'; probe.style.verticalAlign = 'baseline';
  node.insertBefore(probe, node.firstChild);
  const y = probe.getBoundingClientRect().bottom;
  probe.remove();
  return y;
});
const box = (page, selector, index = 0) => page.locator(selector).nth(index).evaluate(node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; });

for (const theme of ['day', 'night']) {
  test('LCD A/B: the deck draws antialiased text, the title is 11/700 with its spaces, the Glance title stays 14 (' + theme + ')', async ({ page }) => {
    await open(page, { locale: 'zh-CN', theme });
    const root = page.locator('[data-role=te-deck]');
    await expect(root).toHaveCSS('-webkit-font-smoothing', 'antialiased');
    await expect(page.locator('.te-screen-title > b')).toHaveCSS('font-size', '11px');
    await expect(page.locator('.te-screen-title > b')).toHaveCSS('font-weight', '700');
    await expect(page.locator('.te-screen-title > b')).toHaveCSS('letter-spacing', 'normal');
    await expect(page.locator('.te-screen-title > b')).toHaveCSS('word-spacing', '0px');
    expect((await box(page, '.te-screen-title > b')).x).toBeCloseTo(138, 0);
    await open(page, { form: 'glance', theme });
    await expect(page.locator('[data-role=te-deck]')).toHaveCSS('-webkit-font-smoothing', 'antialiased');
    await expect(page.locator('.te-screen-title > b')).toHaveCSS('font-size', '14px');
  });

  test('LCD C/D/E/F/G: used-up, baselines, marks, bar cells and the lines (' + theme + ')', async ({ page }) => {
    await open(page, { name: 'exhausted', theme });
    const row = await box(page, '.te-quota-home-row');
    const m = {
      row,
      reading19: await baseline(page, '.te-quota-home-row .te-home-quota-cell:first-of-type b', 0), name: await baseline(page, '.te-quota-home-row .te-reading-name', 0),
      small: await baseline(page, '.te-quota-home-row .te-value small', 0),
      planName: await baseline(page, '.te-quota-home-row > strong small', 0),
      mark: { ...(await box(page, '.te-quota-home-row img.te-vendor', 0)), w: await page.locator('.te-quota-home-row img.te-vendor').first().evaluate(node => node.offsetWidth), h: await page.locator('.te-quota-home-row img.te-vendor').first().evaluate(node => node.offsetHeight) },
      title: await box(page, '.te-screen-title'), time: await box(page, '.te-time'), days: await box(page, '.te-tape-days'),
      track: await box(page, '.te-tape-available', 0),
    };
    console.log('MEASURE ' + theme + ' ' + JSON.stringify(m));
    // F: the unlit cell, the needle
    expect(await page.locator('.te-bar i:not(.lit)').first().evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgb(60, 60, 58)');
    expect(await page.locator('.te-bar .needle').first().evaluate(node => getComputedStyle(node, '::after').backgroundColor)).toBe('rgb(240, 240, 236)');
    // C: used-up is 14/700 grey, the recovery time below it white
    const used = page.locator('.te-used-up').first();
    await expect(used).toHaveCSS('font-size', '14px');
    await expect(used).toHaveCSS('font-weight', '700');
    await expect(used).toHaveCSS('color', 'rgb(149, 149, 146)');
    expect(await page.locator('.te-value[data-remaining="0"] > small').first().evaluate(node => getComputedStyle(node).color)).toBe('rgb(240, 240, 236)');
    // D: two baselines per row, at +20 and +41 (the "Used" reading is the 14 pt one)
    expect(Math.abs(m.reading19 - row.y - 20)).toBeLessThanOrEqual(.5);
    expect(Math.abs(m.name - row.y - 20)).toBeLessThanOrEqual(.5);
    expect(Math.abs(m.small - row.y - 41)).toBeLessThanOrEqual(.5);
    expect(Math.abs(m.planName - row.y - 41)).toBeLessThanOrEqual(.5);
    // E: the mark box is 14, centred at x 127, row top + 14
    expect(m.mark.w).toBeCloseTo(14, 0); expect(m.mark.h).toBeCloseTo(14, 0);
    expect(Math.abs(m.mark.cx - 127)).toBeLessThanOrEqual(.5);
    expect(Math.abs(m.mark.cy - row.y - 14)).toBeLessThanOrEqual(.5);
    // G: title line y 96-97 and x 114-550, time line 336, weekdays +3.5, first bar 354.5 and 7 high
    expect([m.title.x, m.title.y + m.title.h - 1, m.title.x + m.title.w, m.title.y + m.title.h]).toEqual([114, 96, 550, 97]);
    expect(m.time.y).toBeCloseTo(336, 0);
    expect(m.days.y).toBeCloseTo(339.5, 0);
    expect(m.track.y).toBeCloseTo(354.5, 0);
    expect(m.track.h).toBeCloseTo(7, 0);
  });
}

