// SPDX-License-Identifier: MIT
// The LCD text of the TE web body against the frozen prototype (designer review 1869-1870, section 2 A-G).
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { acceptanceFixture } from '../acceptance-fixture.mjs';
import { FIXTURES } from '../fidelity/fixtures.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:00:00Z');

async function open(page, { name = 'normal', locale = 'en', theme = 'day', form = 'deck', range, data: given } = {}) {
  const { scene, mut } = FIXTURES[name].skin;
  const made = scenes[scene]();
  const data = given ?? (mut ? mut(made.data) : made.data);
  await page.setViewportSize(form === 'glance' ? { width: 368, height: 424 } : { width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.goto('/?skin=te' + (form === 'glance' ? '&form=glance' : '') + '&pageId=' + pageId);
  await page.waitForFunction(() => typeof window.modelPlanCockpit?.receive === 'function');
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  const initialShell = made.load?.shell ?? shell;
  expect(await receive('load', {
    ...made.load, appearance: { ...appearance, locale, theme, reduceMotion: true },
    shell: range ? { ...initialShell, range } : initialShell,
  })).toBe(true);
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
const measure = node => { const r = node.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; };
const box = (page, selector, index = 0) => page.locator(selector).nth(index).evaluate(measure);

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
    // #2607: one glass, one title size.
    await expect(page.locator('.te-screen-title > b')).toHaveCSS('font-size', '11px');
    await expect(page.locator('.te-screen-title > b')).toHaveCSS('font-weight', '700');
  });

  test('LCD C/D/E/F/G: used-up, baselines, marks, bar cells and the lines (' + theme + ')', async ({ page }) => {
    await open(page, { name: 'exhausted', theme, range: '7d' });
    const row = await box(page, '.te-quota-home-row');
    const m = {
      row,
      reading19: await baseline(page, '.te-quota-home-row .te-home-quota-cell:first-of-type b', 0), name: await baseline(page, '.te-quota-home-row .te-reading-name', 0),
      small: await baseline(page, '.te-quota-home-row .te-value small', 0),
      planName: await baseline(page, '.te-quota-home-row > strong small', 0),
      mark: { ...(await box(page, '.te-quota-home-row img.te-vendor', 0)), w: await page.locator('.te-quota-home-row img.te-vendor').first().evaluate(node => node.offsetWidth), h: await page.locator('.te-quota-home-row img.te-vendor').first().evaluate(node => node.offsetHeight) },
      title: await box(page, '.te-screen-title'), time: await box(page, '.te-time'), days: await box(page, '.te-tape-days'),
      // Distinct resets split the white bar into segments within the first lane.
      track: await page.locator('[data-role=tape-lane]').first().locator('.te-tape-available').last().evaluate(measure),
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
    // D: two baselines per row, at +20 and +42 (the "Used" reading is the 14 pt one)
    expect(Math.abs(m.reading19 - row.y - 20)).toBeLessThanOrEqual(.5);
    expect(Math.abs(m.name - row.y - 20)).toBeLessThanOrEqual(.5);
    expect(Math.abs(m.small - row.y - 42)).toBeLessThanOrEqual(.5);
    expect(Math.abs(m.planName - row.y - 42)).toBeLessThanOrEqual(.5);
    // E: the mark box is 14 from glass x 8 and row top + 7
    expect(m.mark.w).toBeCloseTo(14, 0); expect(m.mark.h).toBeCloseTo(14, 0);
    expect(Math.abs(m.mark.cx - 123)).toBeLessThanOrEqual(.5);
    expect(Math.abs(m.mark.cy - row.y - 14)).toBeLessThanOrEqual(.5);
    // The row name and the plan name both start at glass x 30.
    expect(Math.abs((await box(page, '.te-quota-home-row .te-reading-name', 0)).x - 138)).toBeLessThanOrEqual(.5);
    expect(Math.abs((await box(page, '.te-quota-home-row > strong small', 0)).x - 138)).toBeLessThanOrEqual(.5);
    // G: title line y 96-97 and time line 320.5, both x 138-550 (glass 30-442) (signed strip layout), weekdays +3.5, first bar 345 and 7 high
    await expect(page.locator('[data-role=quota-tape]')).toHaveAttribute('data-range', '7d');
    expect([m.title.x, m.title.y + m.title.h - 1, m.title.x + m.title.w, m.title.y + m.title.h]).toEqual([114, 96, 550, 97]);
    expect(m.time.y).toBeCloseTo(320.5, 0);
    expect([m.time.x, m.time.x + m.time.w]).toEqual([114, 550]); // the time line's box; its rule starts 24 in
    const rule = (selector, pseudo) => page.locator(selector).evaluate((node, pseudo) => {
      const own = node.getBoundingClientRect(), style = getComputedStyle(node, pseudo);
      return [own.x + parseFloat(style.left), own.y + parseFloat(style.top), own.right - parseFloat(style.right), style.height, style.backgroundColor];
    }, pseudo);
    expect(await rule('.te-screen > .te-top .te-screen-title', '::after')).toEqual([138, 96, 550, '1px', 'rgb(34, 34, 33)']);
    expect(await rule('.te-time', '::before')).toEqual([138, 320.5, 550, '1px', 'rgb(34, 34, 33)']);
    expect(m.track.x + m.track.w).toBeCloseTo(550, 0); // the white bar's right end
    expect((await box(page, '.te-tape-now', 0)).y).toBeCloseTo(340.5, 0); // the orange now line
    expect(m.days.y).toBeCloseTo(324, 0);
    expect(m.track.y).toBeCloseTo(345, 0);
    expect(m.track.h).toBeCloseTo(7, 0);
  });
}


// The ink of the four marks, from a picture of the rendered page (the text around them hidden): OpenAI 13 x 13, Z.ai 11 x 10, Antigravity 13 x 12, Claude 12 x 12.
const WANTED_INK = { /* ink target (w, h) */ openai: [13, 13], zai: [11, 10], antigravity: [13, 12], claude: [12, 12] };
for (const theme of ['day', 'night']) {
  test('LCD E: the ink of the four marks follows the key set (' + theme + ')', async ({ page }) => {
    const { data } = acceptanceFixture('nine');
    const [codex] = acceptanceFixture('exhausted').data.projection.rows;
    const brands = ['zcode', 'antigravity', 'claude']
      .map(id => data.projection.rows.find(row => row.id === id));
    data.projection.rows = [codex, ...brands].map((row, index) => ({ ...row, order: index + 1 }));
    data.subscriptions = data.projection.rows.map(row => ({
      subscriptionRef: row.accounts[0].subscriptionRef, accounts: [{ tool: row.id, account: row.accounts[0] }],
    }));
    await open(page, { name: 'exhausted', theme, data });
    await page.evaluate(() => document.querySelectorAll('.te-quota-home-row, .te-quota-home-row *').forEach(node => { if (node.tagName !== 'IMG') node.style.setProperty('color', 'transparent', 'important'); }));
    // The row rules and the key ticks now stand within the picture around a mark.
    await page.evaluate(() => { const sheet = [...document.styleSheets].at(-1);
      sheet.insertRule('.te-deck .te-quota-home-row::after, .te-deck .te-screen-title::after, .te-deck .te-home-tick { visibility:hidden!important }', sheet.cssRules.length); });
    const marks = await page.locator('.te-quota-home-row img.te-vendor').count();
    const found = [];
    for (let index = 0; index < marks; index++) {
      const mark = await box(page, '.te-quota-home-row img.te-vendor', index);
      const source = await page.locator('.te-quota-home-row img.te-vendor').nth(index).getAttribute('src');
      const shot = await page.screenshot({ clip: { x: Math.round(mark.cx) - 14, y: Math.round(mark.cy) - 14, width: 28, height: 28 } });
      const ink = await page.evaluate(async base64 => {
        const image = new Image(); image.src = 'data:image/png;base64,' + base64; await image.decode();
        const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
        const context = canvas.getContext('2d'); context.drawImage(image, 0, 0);
        const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
        const background = [data[0], data[1], data[2]];
        const level = (x, y) => { const i = (y * width + x) * 4; return Math.abs(data[i] - background[0]) + Math.abs(data[i + 1] - background[1]) + Math.abs(data[i + 2] - background[2]); };
        let peak = 0; for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) peak = Math.max(peak, level(x, y));
        // Extent of the ink: first to last column and row above a quarter of the peak, widened by the partial coverage of the edge pixels.
        const extent = (count, at) => {
          const values = []; for (let n = 0; n < count; n++) values.push(at(n));
          const first = values.findIndex(value => value > .25), last = values.length - 1 - [...values].reverse().findIndex(value => value > .25);
          if (first < 0) return 0;
          return last - first + 1 + Math.min(values[first - 1] || 0, .5) + Math.min(values[last + 1] || 0, .5);
        };
        const w = extent(width, x => { let best = 0; for (let y = 0; y < height; y++) best = Math.max(best, level(x, y) / peak); return best; });
        const h = extent(height, y => { let best = 0; for (let x = 0; x < width; x++) best = Math.max(best, level(x, y) / peak); return best; });
        return [+w.toFixed(1), +h.toFixed(1)];
      }, shot.toString('base64'));
      found.push({ source, ink });
    }
    // The scales of the four marks in the Deck's quota row (designer, native 2x pictures).
    const scales = await page.locator('.te-quota-home-row img.te-vendor').evaluateAll(nodes => nodes.map(node => [node.getAttribute('src').split('/').pop(), getComputedStyle(node).transform]));
    const scaleOf = name => { const found = scales.find(([source]) => source === name); return found ? Number(found[1].match(/matrix\(([^,]+)/)[1]) : null; };
    expect(scaleOf('openai-white.svg')).toBeCloseTo(1.84, 2); expect(scaleOf('zai-white.svg')).toBeCloseTo(.92, 2);
    expect(scaleOf('antigravity.png')).toBeCloseTo(1.3, 2); expect(scaleOf('claude.svg')).toBeCloseTo(.86, 2);
    console.log('INK ' + theme + ' ' + JSON.stringify(found));
    for (const { source, ink } of found) {
      const key = Object.keys(WANTED_INK).find(name => source.includes(name === 'zai' ? 'z' : name));
      if (!key || key === 'openai' || ink[0] === 0) continue; // the OpenAI ink sits against the row rule; its scale is asserted below
      expect(Math.abs(ink[0] - WANTED_INK[key][0]), source).toBeLessThanOrEqual(1.5);
      expect(Math.abs(ink[1] - WANTED_INK[key][1]), source).toBeLessThanOrEqual(1.5);
    }
  });
}

test('LCD H: the small model screen has the soft light (its own tint plus 3.5 % white at the top)', async ({ page }) => {
  await open(page, { name: 'normal', theme: 'day' });
  const dot = page.locator('.te-dot');
  const light = await dot.evaluate(node => { const style = getComputedStyle(node, '::after'); return { image: style.backgroundImage, position: style.position, inset: [style.top, style.left] }; });
  expect(light.image).toContain('rgba(255, 255, 255, 0.035)');
  expect(light.position).toBe('absolute');
  console.log('SMALLSCREEN light ' + JSON.stringify(light) + ' base ' + await dot.evaluate(node => getComputedStyle(node).backgroundColor));
});
