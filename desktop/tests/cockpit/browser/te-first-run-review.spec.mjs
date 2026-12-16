// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const tools = [
  { id: 'codex', name: 'Codex', plan: 'Pro', status: 'reading', attached: true, routes: ['local'],
    location: '~/.codex/auth.json', last: '', actions: [], readout: 'Weekly 62% · resets Fri 09:00' },
  { id: 'claude', name: 'Claude Code', plan: '', status: 'waiting', attached: false, routes: ['local'],
    location: 'Keychain · macOS asks once', last: '', actions: ['allow'] },
  { id: 'zai', name: 'ZCode', plan: '', status: 'reading', attached: true, routes: ['local'],
    location: '~/.zcode/config.json', last: '', actions: [], readout: '5h 80% · resets 14:00' },
  { id: 'antigravity', name: 'Antigravity', plan: '', status: 'failed', reason: 'file_unreadable',
    attached: false, routes: ['local'], location: '~/Library/Application Support/Antigravity', last: '', actions: ['permissions'] },
  ...[['kimi', 'Kimi'], ['gemini', 'Gemini CLI']].map(([id, name]) => ({
    id, name, plan: '', status: 'not-found', attached: false, routes: ['key'], location: '', last: '', actions: [],
  })),
];

async function firstRun(page, firstRunStep, locale = 'zh-CN') {
  await page.setViewportSize({ width: 512, height: 352 });
  await page.goto('/?skin=te&panel=first-run&pageId=' + pageId);
  const state = { version: 1, locale, theme: 'night', reduceMotion: true, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true,
    appVersion: '1.2.3', systemWindowControls: true, firstRunStep, firstRunHistory: true, subscriptionTools: tools };
  expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), state)).toBe(true);
}

async function quota(page, form, detected = true, locale = 'zh-CN') {
  await page.setViewportSize(form === 'glance' ? { width: 352, height: 396 } : { width: 580, height: 528 });
  await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
  await page.goto('/?skin=te&pageId=' + pageId + '&form=' + form);
  const data = sampleWithDetails();
  data.projection.rows = [];
  data.subscriptions = [];
  data.details = null;
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, locale, reduceMotion: true }, shell })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  expect(await receive('seen', { ids: [] })).toBe(true);
  expect(await receive('detected', { tools: detected ? tools.slice(0, 2).map(({ id, name }) =>
    ({ id, name, detected: true, quotaSources: ['runtime'] })) : [] })).toBe(true);
}

test('P2-44 B empty 1 places a 48 pt first row and 18 pt action under the title in both forms', async ({ page }) => {
  for (const [form, y] of [['glance', 81], ['deck', 96]]) {
    await quota(page, form);
    const intro = page.locator('.te-empty-intro');
    await expect(intro).toBeVisible();
    const row = await intro.boundingBox();
    const button = await page.getByRole('button', { name: '接入 Codex ⏎' }).boundingBox();
    expect(row.y).toBeCloseTo(y, -1);
    expect(row.height).toBe(48);
    expect(button.y - row.y - row.height).toBe(4);
    expect(button.height).toBe(18);
  }
});

test('P2-44 B empty 2 keeps only the left title in both headers', async ({ page }) => {
  for (const form of ['glance', 'deck']) {
    await quota(page, form);
    const title = page.locator('.te-screen-title');
    await expect(title).toHaveText('额度');
    expect(await title.evaluate(node => getComputedStyle(node, '::before').content)).toBe('none');
    await expect(page.locator('.te-quota-home-labels')).toHaveCount(0);
  }
});

test('P2-44 B empty 3 names detected tools in both languages', async ({ page }) => {
  await quota(page, 'deck');
  await expect(page.getByText('本机找到 Codex、Claude Code', { exact: true })).toBeVisible();
  await quota(page, 'deck', true, 'en');
  await expect(page.getByText('Found on this Mac: Codex, Claude Code', { exact: true })).toBeVisible();
});

test('P2-44 B empty 4 marks the first action and places management on a separate row', async ({ page }) => {
  await quota(page, 'glance');
  const primary = page.getByRole('button', { name: '接入 Codex ⏎' });
  const secondary = page.getByRole('button', { name: '接入 Claude Code', exact: true });
  await expect(primary).toBeVisible();
  await expect(secondary).toBeVisible();
  const [first, second, note, manage] = await Promise.all([
    primary.boundingBox(), secondary.boundingBox(), page.getByText('别的工具，或用 API 密钥').boundingBox(),
    page.getByRole('button', { name: '订阅管理 › 接入…' }).boundingBox(),
  ]);
  expect(first.y).toBe(second.y);
  expect(note.y).toBeGreaterThan(first.y + first.height);
  expect(manage.y).toBeGreaterThanOrEqual(note.y + note.height);
});

test('P2-44 B empty 5 puts the white monospace command below the hint and separator', async ({ page }) => {
  await quota(page, 'glance');
  const hint = page.getByText('读不到、找不到工具？在终端里运行');
  const command = page.locator('.te-empty-state code');
  await expect(hint).toBeVisible();
  await expect(command).toHaveText('modelplan doctor');
  await expect(command).toHaveCSS('font-size', '11px');
  await expect(command).toHaveCSS('font-weight', '500');
  await expect(command).toHaveCSS('font-family', /mono/i);
  expect(await command.evaluate(node => getComputedStyle(node).color === getComputedStyle(node.parentElement).color)).toBe(true);
  expect((await page.locator('.te-empty-state hr').boundingBox()).y).toBeLessThan((await hint.boundingBox()).y);
  expect((await command.boundingBox()).y).toBeGreaterThan((await hint.boundingBox()).y);
});

test('P2-44 B empty 6 renders the frozen E2 routes and primary action', async ({ page }) => {
  await quota(page, 'glance', false);
  for (const text of ['本机没找到支持的工具', '本机登录 Codex、Claude Code、ZCode、Antigravity、Gemini CLI',
    'API 密钥 Kimi、DeepSeek', '装了却没找到？在终端里运行']) await expect(page.getByText(text, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '接入… ⏎' })).toBeVisible();
});

test('P2-44 B first run 1 localizes the Claude Code source', async ({ page }) => {
  await firstRun(page, 2);
  await expect(page.locator('[data-first-row=claude] small')).toHaveText('钥匙串 · 允许后 macOS 会询问');
});

test('P2-44 B first run 2 names the credential before consent', async ({ page }) => {
  await firstRun(page, 2);
  await expect(page.locator('.te-first-detail p').nth(0)).toHaveText('要读额度令牌（钥匙串条目 Claude Code-credentials）');
  await firstRun(page, 2, 'en');
  await expect(page.locator('.te-first-detail p').nth(0)).toContainText('Quota token (Keychain item Claude Code-credentials)');
});

test('P2-44 B first run 3 gives Keychain instructions and a file location', async ({ page }) => {
  await firstRun(page, 2);
  await expect(page.locator('.te-first-detail p').nth(1)).toHaveText('钥匙串在 macOS 提示中选“始终允许”');
  await page.getByRole('button', { name: /Codex.*auth.json/ }).click();
  await expect(page.locator('.te-first-detail p').nth(1)).toHaveText('位置~/.codex/auth.json');
  await firstRun(page, 2, 'en');
  const source = page.locator('.te-first-detail p').nth(1);
  await expect(source).toHaveText('KeychainChoose “Always Allow” when macOS asks');
  expect(await source.evaluate(row => {
    const range = document.createRange();
    range.selectNodeContents(row.firstElementChild);
    const labelEnd = range.getBoundingClientRect().right;
    range.selectNode(row.lastChild);
    return range.getBoundingClientRect().left - labelEnd;
  })).toBeGreaterThanOrEqual(4);
});

test('P2-44 B first run 4 discloses imported history in the Keeps row', async ({ page }) => {
  await firstRun(page, 2);
  await expect(page.locator('.te-first-detail p').nth(2))
    .toContainText('过往用量：请求数、令牌数、模型、时间、档位和速度');
  await expect(page.locator('.te-first-detail p').nth(2)).toContainText('只保存在这台 Mac');
});

test('P2-44 B first run 5 uses the selected provider in the no-upload statement', async ({ page }) => {
  await firstRun(page, 2);
  await expect(page.locator('.te-first-detail p').nth(3)).toHaveText('不做不上传，不改 Claude Code 的设置');
  await page.getByRole('button', { name: /Codex.*auth.json/ }).click();
  await expect(page.locator('.te-first-detail p').nth(3)).toHaveText('不做不上传，不改 Codex 的设置');
});

test('P2-44 B first run 6 fits the English settings action in the button', async ({ page }) => {
  await firstRun(page, 2, 'en');
  const button = page.getByRole('button', { name: 'Open Settings', exact: true });
  await expect(button).toBeVisible();
  expect(await button.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test('P2-44 B first run 7 centers headings at y14 on the same line as the hint', async ({ page }) => {
  for (const step of [2, 3]) {
    await firstRun(page, step);
    const [title, hint] = await Promise.all([page.locator('.te-sub-heading h2').boundingBox(), page.locator('.te-sub-heading small').boundingBox()]);
    expect(title.y + title.height / 2).toBeCloseTo(14, 0);
    expect(hint.y + hint.height / 2).toBeCloseTo(14, 0);
  }
});

test('P2-44 B first run 8 renders Chinese quota readouts in step 3', async ({ page }) => {
  await firstRun(page, 3);
  await expect(page.locator('[data-first-row=codex]')).toContainText('周余 62% · 周五 09:00 重置');
  await expect(page.locator('[data-first-row=zai]')).toContainText('5时余 80% · 14:00 重置');
});

test('P2-44 B first run 9 omits Chinese sentence-final full stops in steps 1 and 3', async ({ page }) => {
  await firstRun(page, 1);
  for (const line of await page.locator('.te-first-lead').allTextContents()) expect(line).not.toMatch(/。$/);
  await firstRun(page, 3);
  await expect(page.locator('.te-first-note').last()).not.toHaveText(/。$/);
});

test('P2-44 B first run 10 uses English commas in both tool lists', async ({ page }) => {
  await firstRun(page, 2, 'en');
  await expect(page.locator('.te-first-missing')).toContainText('Kimi, Gemini CLI');
  await firstRun(page, 3, 'en');
  await expect(page.locator('.te-first-note').first()).toContainText('Claude Code, Antigravity');
});
