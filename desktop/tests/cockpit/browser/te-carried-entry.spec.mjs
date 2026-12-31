// SPDX-License-Identifier: MIT
// The page-level contracts still apply when opening the TE Deck through the host bridge.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

async function open(page) {
  await page.addInitScript(() => {
    window.posts = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.posts.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  await page.waitForFunction(() => !!window.modelPlanCockpit);
  const send = commands();
  const receive = async (type, fields) => {
    expect(await page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, fields))).toBe(true);
  };
  await receive('load', { appearance, shell });
  await receive('visibility', { visible: true, occluded: false, key: true });
  return data => receive('display', { data });
}

test('C-09 page accepts absent and valid publication', async ({ page }) => {
  const display = await open(page);
  const data = sampleWithDetails();
  const publication = data.details.publication;
  delete data.details.publication;
  await display(data);
  data.details.publication = publication;
  await display(data);
  await expect(page.locator('[data-role=te-deck]')).toBeVisible();
});

test('CKP-SHELL-22 missing bridge data stays empty and the page makes no external requests', async ({ page }) => {
  const requests = [];
  page.on('request', request => requests.push(request.url()));
  const display = await open(page);
  const data = sampleWithDetails();
  await display({ ...data, projection: { ...data.projection, rows: [] }, subscriptions: [], details: null });
  const rows = page.locator('.te-reading');
  await expect(rows).toHaveCount(0);
  await display(data);
  await expect(rows.first()).toBeVisible();
  const origin = new URL(page.url()).origin;
  expect(requests.filter(url => new URL(url).origin !== origin)).toEqual([]);
});

test('CKP-ENT-02 the TE Deck and Models page create no GL context or canvas element', async ({ page }) => {
  await page.addInitScript(() => {
    window.gpu = [];
    for (const prototype of [HTMLCanvasElement.prototype, window.OffscreenCanvas?.prototype]) {
      if (!prototype) continue;
      const context = prototype.getContext;
      prototype.getContext = function (kind, ...args) {
        if (/webgl|webgpu|bitmaprenderer/i.test(kind)) window.gpu.push(kind);
        return context.call(this, kind, ...args);
      };
    }
  });
  const display = await open(page);
  await display(sampleWithDetails());
  await page.getByRole('button', { name: 'Models', exact: true }).click();
  await expect(page.locator('canvas,iframe,webview,embed,object')).toHaveCount(0);
  expect(await page.evaluate(() => window.gpu)).toEqual([]);
});

test('CKP-SHELL-50 Deck shortcuts ignore Ctrl combinations and typing outside the Deck', async ({ page }) => {
  const display = await open(page);
  await display(sampleWithDetails());
  const actions = () => page.evaluate(() => window.posts.filter(post => post.type === 'action'));
  const before = await actions();
  // Command+digit now chooses a TE page. Only Ctrl is excluded by the Deck input handler.
  for (const combo of ['Control+1', 'Control+t', 'Control+Alt+1'])
    await page.keyboard.press(combo);
  expect(await actions()).toEqual(before);
  await page.evaluate(() => {
    const field = document.createElement('input');
    field.id = 'typing';
    document.body.append(field);
    field.focus();
  });
  await page.keyboard.type('12t0');
  await expect(page.locator('#typing')).toHaveValue('12t0');
  expect(await actions()).toEqual(before);
});
