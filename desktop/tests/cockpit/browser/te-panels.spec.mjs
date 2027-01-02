// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { pageId } from '../fixture.mjs';

const state = {
  version: 1, locale: 'en', theme: 'day', reduceMotion: false, appearance: 'system',
  motion: 'system', contrast: false, channel: 'stable', canUpdate: true,
  keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3', appBuild: '42',
};

async function openPanel(page, panel) {
  await page.setViewportSize(panel === 'settings' ? { width: 456, height: 416 } : { width: 360, height: 332 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&panel=' + panel + '&pageId=' + pageId);
  await expect(page.getByRole('heading', { name: panel === 'settings' ? 'Settings' : 'About ModelPlan' })).toBeVisible({ timeout: 2500 });
  return payload => page.evaluate(snapshot => window.modelPlanTEPanel.receive(snapshot), payload);
}

test('#2608 line 3: TE Settings offers no key sound switch until samples ship', async ({ page }) => {
  const receive = await openPanel(page, 'settings');
  expect(await receive({ ...state, keySounds: true })).toBe(true);
  await expect(page.locator('[data-setting=haptics]')).toHaveCount(2);
  await expect(page.locator('[data-setting=keySounds]')).toHaveCount(0);
  await expect(page.getByText('Key sounds')).toHaveCount(0);
});

test('TE Settings sends a typed preference request and applies the finish only when the host confirms', async ({ page }) => {
  const receive = await openPanel(page, 'settings');
  expect(await receive(state)).toBe(true);
  const chrome = page.locator('[data-role=te-panel]');
  await expect(chrome).toHaveAttribute('data-finish', 'silver');
  const night = page.getByRole('button', { name: 'Black', exact: true });
  await night.click();
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'set', key: 'appearance', value: 'night' });
  await expect(chrome).toHaveAttribute('data-finish', 'silver');
  await expect(night).toHaveAttribute('aria-pressed', 'false');
  expect(await receive({ ...state, theme: 'night', appearance: 'night' })).toBe(true);
  await expect(chrome).toHaveAttribute('data-finish', 'black');
  await expect(night).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Manage…' }).click();
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'subscriptions' });
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'close' });
});

test('#4240 the About sentence fits the Deck panel in both languages', async ({ page }) => {
  const receive = await openPanel(page, 'about');
  for (const [locale, sentence] of [
    ['en', "Don't run out mid-task. Don't let quota go to waste."],
    ['zh-CN', '不被额度卡住，也不让额度白白过期。'],
  ]) {
    expect(await receive({ ...state, locale })).toBe(true);
    const line = page.getByText(sentence, { exact: true });
    await expect(line).toBeInViewport({ ratio: 1 });
    const fits = await line.evaluate(async node => {
      await document.fonts.ready;
      const range = document.createRange();
      range.selectNodeContents(node);
      const text = range.getBoundingClientRect();
      const panel = node.closest('.te-panel').getBoundingClientRect();
      return range.getClientRects().length === 1 && text.left >= panel.left && text.right <= panel.right;
    });
    expect(fits, locale).toBe(true);
  }
});

test('TE About shows the app version and sends a fixed link identifier', async ({ page }) => {
  const receive = await openPanel(page, 'about');
  expect(await receive(state)).toBe(true);
  await expect(page.getByText('Version 1.2.3 (42) · Stable channel', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Privacy' })).toHaveAccessibleDescription('Reads local sign-ins, uploads nothing');
  expect(await receive({ ...state, locale: 'zh-CN', channel: 'beta' })).toBe(true);
  await expect(page.getByText('版本 1.2.3（42）· 测试通道', { exact: true })).toBeVisible();
  const license = page.getByRole('button', { name: '许可' });
  await expect(license).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: '隐私' }).click();
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'link', key: 'privacy' });
});

// #2618: while the key sound switch is hidden, an enabled choice makes no click either (expected count was 1).
test('D696: TE does not make key sounds until the app enables them on the live page', async ({ page }) => {
  const { appearance, commands, shell } = await import('../fixture.mjs');
  await page.setViewportSize({ width: 580, height: 528 });
  await page.addInitScript(() => {
    window.audioStarts = 0;
    const value = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
    window.AudioContext = class {
      destination = {};
      currentTime = 0;
      createOscillator() { return { frequency: value, connect: node => node, start: () => window.audioStarts++, stop() {} }; }
      createGain() { return { gain: value, connect: node => node }; }
      async close() {}
    };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  await page.getByRole('button', { name: 'Usage', exact: true }).click();
  expect(await page.evaluate(() => window.audioStarts)).toBe(0);
  expect(await receive('appearance', { ...appearance, teKeySounds: true })).toBe(true);
  await page.getByRole('button', { name: 'Quota', exact: true }).click();
  expect(await page.evaluate(() => window.audioStarts)).toBe(0);
});

test('D712: every English rocker label stays on a single line at 1×', async ({ page }) => {
  const receive = await openPanel(page, 'settings');
  for (const theme of ['day', 'night']) {
    expect(await receive({ ...state, theme })).toBe(true);
    const lines = await page.locator('.te-panel-rocker button').evaluateAll(async buttons => {
      await document.fonts.ready;
      return buttons.map(button => {
        const text = document.createRange();
        text.selectNodeContents(button);
        return Array.from(text.getClientRects()).filter(rect => rect.width > 0).length;
      });
    });
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every(count => count === 1)).toBe(true);
  }
});

test('D753: About uses the approved artwork ink on both live finishes', async ({ page }) => {
  const receive = await openPanel(page, 'about');
  const mark = page.locator('.te-panel-mark');
  const colours = { day: [65, 66, 68], night: [185, 187, 190] };
  for (const theme of ['day', 'night']) {
    expect(await receive({ ...state, theme, reduceMotion: true })).toBe(true);
    const art = await mark.evaluate(async node => {
      const style = getComputedStyle(node);
      const url = style.backgroundImage.match(/^url\("(.+)"\)$/)?.[1];
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 128;
      const context = canvas.getContext('2d');
      if (!url || !context) return null;
      const image = new Image();
      image.src = url;
      await image.decode();
      context.drawImage(image, 0, 0, 128, 128);
      const pixels = context.getImageData(0, 0, 128, 128).data;
      const opaque = new Set();
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i + 3] === 255) opaque.add(pixels.slice(i, i + 3).join(','));
      }
      return { mask: style.maskImage, opaque: [...opaque] };
    });
    expect(art?.mask).toBe('none');
    expect(art.opaque).toContain(colours[theme].join(','));
    // Premultiplied alpha can round a channel by one at an overlapping edge.
    for (const pixel of art.opaque) {
      expect(pixel.split(',').every((channel, i) => Math.abs(Number(channel) - colours[theme][i]) <= 1)).toBe(true);
    }
  }
});
