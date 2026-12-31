// SPDX-License-Identifier: MIT
// #3354: D525's OpenCode mark, checked on the TE Deck's subscription key. Synthetic data only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';
import { decodePng } from '../png-pixel.mjs';

function data() {
  const value = sampleWithDetails();
  const row = value.projection.rows[0];
  row.id = 'opencodego';
  row.name = { en: 'OpenCode Go', zh: 'OpenCode Go' };
  row.vendorKey = 'opencode';
  return value;
}

test('D525 the OpenCode key shows a white square outline with a transparent centre', async ({ page }) => {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.goto('/?skin=te&pageId=' + pageId);
  await page.waitForFunction(() => !!window.modelPlanCockpit);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data: data() })).toBe(true);
  const mark = page.getByRole('button', { name: /OpenCode Go$/ }).locator('.te-vendor > img');
  await expect(mark).toBeVisible();
  await expect.poll(() => mark.evaluate(img => img.complete && img.naturalWidth > 0)).toBe(true);

  // The artwork: square, an opaque outline, a transparent centre.
  const art = await mark.evaluate(img => {
    const canvas = document.createElement('canvas'); canvas.width = 24; canvas.height = 24;
    const context = canvas.getContext('2d'); context.drawImage(img, 0, 0, 24, 24);
    const alpha = (x, y) => context.getImageData(x, y, 1, 1).data[3];
    return { src: img.getAttribute('src'), square: img.naturalWidth === img.naturalHeight, centre: alpha(12, 12), edge: alpha(3, 12) };
  });
  expect(art).toEqual({ src: 'assets/brands/opencode.svg', square: true, centre: 0, edge: 255 });

  // The key as painted: the outline is white, the centre shows the darker key through.
  const shot = decodePng(await mark.screenshot());
  const brightest = (x, y) => Math.min(...shot.data.subarray((y * shot.width + x) * shot.channels, (y * shot.width + x) * shot.channels + 3));
  const at = (x, y) => brightest(Math.floor(x * shot.width / 24), Math.floor(y * shot.height / 24));
  expect(at(3, 12)).toBeGreaterThanOrEqual(200);
  expect(at(12, 12)).toBeLessThan(150);
});
