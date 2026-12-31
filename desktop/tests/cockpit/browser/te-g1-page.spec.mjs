// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

async function open(page) {
  await page.addInitScript(() => {
    window.webkit = { messageHandlers: { cockpit: { postMessage() {} } } };
    window.glRequests = [];
    for (const Canvas of [HTMLCanvasElement, window.OffscreenCanvas].filter(Boolean)) {
      const original = Canvas.prototype.getContext;
      Canvas.prototype.getContext = function (kind, ...args) {
        if (/webgl|webgpu|bitmaprenderer/i.test(kind)) window.glRequests.push(kind);
        return original.call(this, kind, ...args);
      };
    }
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  await page.waitForFunction(() => !!window.modelPlanCockpit);
  const send = commands();
  const receive = raw => page.evaluate(raw => window.modelPlanCockpit.receive(raw), raw);
  expect(await receive(send('load', { appearance, shell }))).toBe(true);
  expect(await receive(send('visibility', { visible: true, occluded: false, key: true }))).toBe(true);
  return async data => expect(await receive(send('display', { data }))).toBe(true);
}

test('G3-55 right-click on the cockpit raises no browser context menu', async ({ page }) => {
  const display = await open(page);
  await display(sampleWithDetails());
  for (const role of ['te-deck', 'te-page-key', 'te-subscription']) {
    const prevented = await page.locator('[data-role=' + role + ']').first().evaluate(element =>
      !element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })));
    expect(prevented, role).toBe(true);
  }
});

test('CKP-SHELL-22 missing bridge data stays empty and the page makes no external requests', async ({ page }) => {
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  const display = await open(page);
  const data = sampleWithDetails();
  data.projection.rows = [];
  data.subscriptions = [];
  data.details = null;
  await display(data);
  const members = page.locator('[data-role=te-subscription]:enabled');
  await expect(members).toHaveCount(0);
  await expect(page.locator('.te-reading')).toHaveCount(0);
  await display(sampleWithDetails());
  await expect(members.first()).toBeVisible();
  const origin = new URL(page.url()).origin;
  expect(requests.filter(url => new URL(url).origin !== origin)).toEqual([]);
});

test('CKP-ENT-02 opening the TE Deck creates no GL context, canvas or window mask animation', async ({ page }) => {
  const display = await open(page);
  await display(sampleWithDetails());
  await page.locator('[data-role=te-page-key]').last().click();
  expect(await page.evaluate(() => window.glRequests)).toEqual([]);
  await expect(page.locator('canvas,iframe,webview,embed,object')).toHaveCount(0);
  // The Deck's internal page transition in screen.ts clips its rows. The window reveal stays unmasked.
  const animated = await page.evaluate(() => document.getAnimations().filter(a =>
    a.effect?.target?.matches('html,body,#cockpit,[data-role=te-deck]')).flatMap(a =>
    (a.effect?.getKeyframes?.() ?? []).flatMap(k => Object.keys(k))).filter(k => /clip|mask/i.test(k)));
  expect(animated).toEqual([]);
  expect(await page.evaluate(() => [document.documentElement, document.body, document.getElementById('cockpit')].map(el => {
    const style = getComputedStyle(el);
    return [style.clipPath, style.maskImage || style.webkitMaskImage || 'none'];
  }))).toEqual([['none', 'none'], ['none', 'none'], ['none', 'none']]);
});
