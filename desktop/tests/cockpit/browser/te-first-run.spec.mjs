// SPDX-License-Identifier: MIT
import { mkdirSync } from 'node:fs';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { pageId } from '../fixture.mjs';

// P2-44: the first-run window's three steps (frozen te-windows first-1..3) as the inside of the black glass.
const base = (locale, theme, step, extra = {}) => ({
  version: 1, locale, theme, reduceMotion: true, appearance: 'system', motion: 'system', contrast: false, channel: 'stable',
  canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3', systemWindowControls: true, firstRunStep: step, ...extra,
});
const tool = (id, name, extra = {}) => ({ id, name, plan: '', status: 'reading', attached: true, routes: ['local'], location: '', last: '', actions: [], ...extra });
const tools = () => [
  tool('codex', 'Codex', { plan: 'Pro', location: '~/.codex/auth.json', readout: 'Weekly 62% · resets Fri 09:00' }),
  tool('claude', 'Claude Code', { attached: false, status: 'waiting', location: 'Keychain · macOS asks once', actions: ['allow'] }),
  tool('zai', 'ZCode', { plan: 'Coding Max', location: '~/.zcode/config.json', readout: '5h 80% · resets 14:00' }),
  tool('antigravity', 'Antigravity', { attached: false, status: 'failed', reason: 'file_unreadable', location: '~/Library/Application Support/Antigravity', actions: ['permissions'] }),
  tool('kimi', 'Kimi', { attached: false, status: 'not-found', routes: ['key'] }),
  tool('gemini', 'Gemini CLI', { attached: false, status: 'not-found', routes: ['key'] }),
];
async function open(page, state, size = { width: 512, height: 352 }) {
  await page.setViewportSize(size);
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&panel=first-run&pageId=' + pageId);
  expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), state)).toBe(true);
}
const sent = page => page.evaluate(() => window.sent);

test('P2-44 step 1 is the promise: four items, no header of its own, no Allow all', async ({ page }) => {
  await open(page, base('zh-CN', 'night', 1, { subscriptionTools: tools() }));
  await expect(page.locator('header, .te-panel-close, .te-sub-frame')).toHaveCount(0);
  await expect(page.locator('.te-first-kv')).toHaveCount(4);
  // Prototype .fr: 16 pt above the title and 20 pt from the left edge of the glass.
  const place = await page.evaluate(() => {
    const at = s => { const r = document.querySelector(s).getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y)]; };
    return { screen: at('.te-sub-manage-screen'), title: at('.te-first-promise h2'), kv: at('.te-first-kv') };
  });
  expect(place.screen).toEqual([0, 0]);
  expect(place.title).toEqual([20, 16]);
  expect(place.kv[0]).toBe(20);
  await expect(page.locator('.te-first-promise h2')).toHaveText('ModelPlan 只读额度和用量');
  await expect(page.getByText('过往用量：请求数、令牌数、模型、时间、档位和速度')).toBeVisible();
  await expect(page.getByText('没有“全部允许”')).toBeVisible();
  await expect(page.getByText('首次最多导入 30 天。', { exact: false })).toBeVisible();
  await expect(page.getByRole('button')).toHaveCount(0);
});

test('P2-44 step 2 asks per tool: allowing one sends one request naming that tool, the rest stay as they were', async ({ page }) => {
  await open(page, base('en', 'night', 2, { subscriptionTools: tools() }));
  await expect(page.locator('.te-sub-heading h2')).toHaveText('4 tools found on this Mac');
  await expect(page.locator('.te-sub-heading small')).toHaveText('Allow one by one · 2 allowed');
  // The first waiting tool is open and says what it reads.
  await expect(page.locator('[data-first-row=claude][data-open=true]')).toHaveCount(1);
  await expect(page.locator('.te-first-detail')).toContainText('Quota token (Keychain item Claude Code-credentials)');
  await expect(page.getByRole('button', { name: /allow all/i })).toHaveCount(0);
  // Geometry of the prototype row: name column, state column 120, action column 104, all inside the 512 glass.
  const box = await page.evaluate(() => {
    const row = document.querySelector('[data-first-row=claude]'), at = s => { const r = row.querySelector(s).getBoundingClientRect(); return [Math.round(r.x), Math.round(r.right)]; };
    return { row: Math.round(row.getBoundingClientRect().height), state: at('.te-first-state'), action: at('.te-sub-row-action') };
  });
  expect(box.row).toBe(48);
  expect(await page.evaluate(() => Math.round(document.querySelector('.te-sub-heading').getBoundingClientRect().y))).toBe(0);
  expect(box.state[0]).toBeGreaterThan(240);
  expect(box.state[1]).toBeLessThanOrEqual(box.action[0]);
  expect(box.action[1]).toBeLessThanOrEqual(500);
  await page.getByRole('button', { name: 'Allow reading Claude Code' }).click();
  expect(await sent(page)).toEqual([{ action: 'manage', key: 'claude', value: 'allow' }]);
  // Nothing else changed until the host answers: the other rows keep their state.
  await expect(page.locator('[data-first-row=codex] .te-first-state')).toHaveText('Allowed · Pro');
  await expect(page.locator('[data-first-row=antigravity] .te-first-state')).toHaveText('Needs Full Disk Access');
  await page.getByRole('button', { name: 'Open Settings' }).click();
  expect((await sent(page)).at(-1)).toEqual({ action: 'manage', key: 'antigravity', value: 'permissions' });
  // Not found tools are named once, with the API key way in.
  await expect(page.locator('.te-first-missing')).toContainText('Not found: Kimi, Gemini CLI');
  await page.getByRole('button', { name: 'Connect with an API key…' }).click();
  expect((await sent(page)).at(-1)).toEqual({ action: 'firstRunSubscriptions' });
  // The host's answer for Claude Code changes that row only.
  const after = tools();
  after[1] = tool('claude', 'Claude Code', { plan: 'Max 5x', location: 'Keychain · macOS asks once' });
  expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), base('en', 'night', 2, { subscriptionTools: after }))).toBe(true);
  await expect(page.locator('.te-sub-heading small')).toHaveText('Allow one by one · 3 allowed');
  await expect(page.locator('[data-first-row=claude] .te-first-state')).toHaveText('Allowed · Max 5x');
  await expect(page.locator('[data-first-row=antigravity] .te-first-state')).toHaveText('Needs Full Disk Access');
  await expect(page.locator('[data-first-row=codex] .te-first-state')).toHaveText('Allowed · Pro');
});

test('P2-44 step 3 shows the first numbers, names what is not connected, and says the history import in one line only when there is one', async ({ page }) => {
  await open(page, base('en', 'day', 3, { subscriptionTools: tools(), firstRunHistory: true }), { width: 512, height: 188 });
  await expect(page.locator('.te-first-reading')).toHaveCount(2);
  await expect(page.locator('[data-first-row=codex]')).toContainText('Weekly 62% · resets Fri 09:00');
  await expect(page.locator('.te-first-note')).toHaveCount(2);
  await expect(page.getByText('First run imports up to 30 days.', { exact: false })).toBeVisible();
  expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), base('en', 'day', 3, { subscriptionTools: tools(), firstRunHistory: false }))).toBe(true);
  await expect(page.locator('.te-first-note')).toHaveCount(1);
  await expect(page.getByText('Past usage')).toHaveCount(0);
});

test.describe('P2-44 first-run pictures', () => {
  test.use({ deviceScaleFactor: 2 });
  for (const locale of ['zh-CN', 'en']) for (const theme of ['day', 'night']) {
    test(`P2-44 pictures of the three steps (${theme}, ${locale})`, async ({ page }) => {
      test.skip(!process.env.FIRST_RUN_SHOTS, 'set FIRST_RUN_SHOTS to a directory to write the pictures');
      test.setTimeout(90000);
      mkdirSync(process.env.FIRST_RUN_SHOTS, { recursive: true });
      for (const step of [1, 2, 3]) {
        await open(page, base(locale, theme, step, { subscriptionTools: tools(), firstRunHistory: step === 3 }),
          { width: 512, height: step === 3 ? 188 : 352 });
        await page.screenshot({ animations: 'disabled',
          path: `${process.env.FIRST_RUN_SHOTS}/first-${step}-${theme === 'day' ? 'silver' : 'black'}-${locale === 'en' ? 'en' : 'zh'}.png` });
      }
    });
  }
});
