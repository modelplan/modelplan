// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const tools = [
  { id: 'codex', name: 'Codex', plan: 'Pro', status: 'reading', attached: true, routes: ['local'],
    location: '~/.codex/auth.json', last: '', actions: [] },
  { id: 'claude', name: 'Claude Code', plan: '', status: 'waiting', attached: false, routes: ['local'],
    location: 'Keychain · macOS asks once', last: '', actions: ['allow'] },
  { id: 'zai', name: 'ZCode', plan: '', status: 'reading', attached: true, routes: ['local'],
    location: '~/.zcode/config.json', last: '', actions: [] },
  { id: 'antigravity', name: 'Antigravity', plan: '', status: 'failed', reason: 'file_unreadable',
    attached: false, routes: ['local'], location: '~/Library/Application Support/Antigravity', last: '', actions: ['permissions'] },
  ...[['kimi', 'Kimi'], ['gemini', 'Gemini CLI']].map(([id, name]) => ({
    id, name, plan: '', status: 'not-found', attached: false, routes: ['key'], location: '', last: '', actions: [],
  })),
];

async function firstRun(page, locale = 'zh-CN', consent = 'claude', claudeLocation = '') {
  await page.setViewportSize({ width: 512, height: 352 });
  await page.goto('/?skin=te&panel=first-run&pageId=' + pageId);
  const list = tools.map(tool => tool.id === 'codex' ? { ...tool, status: 'waiting', attached: false, actions: ['allow'] } :
    tool.id === 'claude' && claudeLocation ? { ...tool, location: claudeLocation } : tool);
  const state = { version: 1, locale, theme: 'night', reduceMotion: true, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true,
    appVersion: '1.2.3', systemWindowControls: true, subscriptionTools: list };
  expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), state)).toBe(true);
  if (consent) await page.locator(`[data-first-row=${consent}] button.te-first-open`).click();
}

async function quota(page, form, detected = true, locale = 'zh-CN', managed = true) {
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
  // The Mac app sends its own subscription list; without one, detected tools are listed as waiting rows.
  if (managed) expect(await receive('seen', { ids: [] })).toBe(true);
  if (detected === 'history') {
    expect(await receive('detected', { tools: [{ id: 'antigravity', name: 'Antigravity', detected: true, historyConsentPending: true }] })).toBe(true);
    return;
  }
  expect(await receive('detected', { tools: detected ? tools.slice(0, 2).map(({ id, name }) =>
    ({ id, name, detected: true, quotaSources: ['runtime'] })) : [{ id: 'codex', name: 'Codex', detected: false }], ...detected ? {} : { idle: true } })).toBe(true);
  return receive;
}

test('P2-44 B empty 1 places a 48 pt first row and 18 pt action under the title in both forms', async ({ page }) => {
  // The Glance glass sits at y 52 since main's two-column Glance; the row keeps its place inside it.
  // A tool that waits for quota consent is listed as a waiting row (#2086, consent-first-run); this block is for a history-only one.
  for (const [form, y, state, key] of [['glance', 89, 'history', '接入 Antigravity ⏎'], ['deck', 96, 'history', '接入 Antigravity ⏎']]) {
    await quota(page, form, state);
    const intro = page.locator('.te-empty-intro');
    await expect(intro).toBeVisible();
    const row = await intro.boundingBox();
    const button = await page.getByRole('button', { name: key }).boundingBox();
    expect(row.y).toBeCloseTo(y, -1);
    expect(row.height).toBe(48);
    expect(button.y - row.y - row.height).toBe(4);
    expect(button.height).toBe(18);
  }
});

test('P2-44 B empty 2 keeps only the left title in both headers', async ({ page }) => {
  for (const [form, state] of [['glance', 'history'], ['deck', 'history']]) {
    await quota(page, form, state);
    const title = page.locator('.te-screen-title');
    await expect(title).toHaveText('额度');
    expect(await title.evaluate(node => getComputedStyle(node, '::before').content)).toBe('none');
    await expect(page.locator('.te-quota-home-labels')).toHaveCount(0);
    // The title starts on the same left edge as the block under it.
    const left = async locator => (await locator.boundingBox()).x;
    expect(await left(title.locator('b')), form).toBe(await left(page.locator('.te-empty-intro h2')));
  }
});

test('P2-44 B empty 3 names detected tools in both languages', async ({ page }) => {
  await quota(page, 'glance', 'history');
  await expect(page.getByText('本机找到 Antigravity', { exact: true })).toBeVisible();
  await quota(page, 'glance', 'history', 'en');
  await expect(page.getByText('Found on this Mac: Antigravity', { exact: true })).toBeVisible();
  // Tools that wait for quota consent are named as waiting rows in both forms (#2086, consent-first-run).
  for (const form of ['glance', 'deck']) {
    await quota(page, form, true, 'en');
    await expect(page.locator('.te-top .te-first-row button')).toHaveText(['Codex', 'Claude Code']);
    await expect(page.locator('.te-empty-state')).toHaveCount(0);
  }
});

// The host sends history-only waiting for one tool (first-run-detection.ts), so the block has one connect key.
test('P2-44 B empty 4 marks the first action and places management on a separate row', async ({ page }) => {
  await quota(page, 'glance', 'history');
  const primary = page.getByRole('button', { name: '接入 Antigravity ⏎' });
  await expect(primary).toBeVisible();
  const [first, note, manage] = await Promise.all([
    primary.boundingBox(), page.getByText('别的工具，或用 API 密钥').boundingBox(),
    page.getByRole('button', { name: '订阅管理 › 接入…' }).boundingBox(),
  ]);
  expect(note.y).toBeGreaterThan(first.y + first.height);
  expect(manage.y).toBeGreaterThanOrEqual(note.y + note.height);
});

test('P2-44 B empty 5 puts the white monospace command below the hint and separator', async ({ page }) => {
  await quota(page, 'glance', 'history');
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
  for (const text of ['这台 Mac 上没有找到能读的工具', '本机读取 Claude Code、Codex、Cursor、GitHub Copilot、Gemini CLI、Grok Build、Kimi Code、ZCode / GLM、OpenCode Go、Kiro、Antigravity',
    'API 密钥 Kimi Code、ZCode / GLM、OpenCode Go、MiniMax、DeepSeek API', '装了却没找到？在终端里运行']) await expect(page.getByText(text, { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '接入… ⏎' })).toBeVisible();
});

test('P2-44 B first run 1 localizes the Claude Code source', async ({ page }) => {
  await firstRun(page, 'zh-CN', '');
  await expect(page.locator('[data-first-row=claude] small').last()).toHaveText('钥匙串 · 允许后 macOS 会询问');
});

test('P2-44 B first run 2 names the credential before consent', async ({ page }) => {
  await firstRun(page);
  await expect(page.locator('.te-first-detail p').nth(0)).toHaveText('要读额度读取凭据（钥匙串条目 Claude Code-credentials）');
  await firstRun(page, 'en');
  await expect(page.locator('.te-first-detail p').nth(0)).toContainText('Quota token (Keychain item Claude Code-credentials)');
});

test('P2-44 B first run 3 gives Keychain instructions and a file location', async ({ page }) => {
  await firstRun(page);
  await expect(page.locator('.te-first-detail p').nth(1)).toHaveText('钥匙串在 macOS 提示中选“始终允许”');
  await firstRun(page, 'zh-CN', 'codex');
  await expect(page.locator('.te-first-detail p').nth(1)).toHaveText('位置~/.codex/auth.json');
  await firstRun(page, 'en');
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

test('P2-44 B first run 4 keeps only what allowing reads in the Keeps row', async ({ page }) => {
  // Allowing here grants quota routes only and imports no history, so no past usage is claimed.
  await firstRun(page);
  await expect(page.locator('.te-first-detail p').nth(2))
    .toHaveText('保存窗口、余量、重置时间，去掉身份信息；不存凭据、不存内容');
});

test('P2-44 B first run 5 uses the selected provider in the no-upload statement', async ({ page }) => {
  await firstRun(page);
  await expect(page.locator('.te-first-detail p').nth(3)).toHaveText('不做不上传，不改 Claude Code 的设置');
  await firstRun(page, 'zh-CN', 'codex');
  await expect(page.locator('.te-first-detail p').nth(3)).toHaveText('不做不上传，不改 Codex 的设置');
});

test('P2-44 B first run 6 fits the English settings action in the button', async ({ page }) => {
  await firstRun(page, 'en', '');
  const button = page.getByRole('button', { name: 'Open System Settings', exact: true });
  await expect(button).toBeVisible();
  expect(await button.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
});

for (const [locale, waiting] of [['zh-CN', '找到登录 · 等你同意'], ['en', 'Sign-in found · waiting for consent']]) {
  test(`P2-44 each Glance row waiting for consent is one line over the full row (${locale})`, async ({ page }) => {
    const receive = await quota(page, 'glance', true, locale, false);
    // A known reading place, an unknown one, and the longest tool name.
    expect(await receive('detected', { tools: [
      { id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'] },
      { id: 'claude', name: 'Claude Code', detected: true },
      { id: 'copilot', name: 'GitHub Copilot', detected: true, quotaLocations: ['saved-login'] },
    ] })).toBe(true);
    const rows = page.locator('.te-top .te-first-row');
    await expect(rows).toHaveCount(3);
    await page.evaluate(() => document.fonts.ready);
    for (const row of await rows.all()) {
      await expect(row.locator(':scope > span:last-child')).toHaveText(waiting);
      const drawn = await row.evaluate(node => {
        const name = node.querySelector('button'), status = node.querySelector(':scope > span:last-child');
        const range = document.createRange();
        range.selectNodeContents(status);
        const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
        const [row, title, text, box] = [node, name, range, status].map(part => part.getBoundingClientRect());
        return { lines, sameLine: text.top < title.bottom && title.top < text.bottom,
          clipped: status.scrollWidth - status.clientWidth, spare: Math.abs(row.right - box.right) };
      });
      expect(drawn).toEqual({ lines: 1, sameLine: true, clipped: 0, spare: 0 });
    }
  });
}

for (const [locale, pages] of [['zh-CN', ['用量', '去向']], ['en', ['Usage', 'Where']]]) {
  test(`P2-44 Usage and Where without subscriptions draw the Quota empty state and no column names (${locale})`, async ({ page }) => {
    for (const detected of ['history', false]) {
      await quota(page, 'deck', detected, locale);
      const top = page.locator('[data-role=te-screen] > .te-top');
      const lower = page.locator('[data-role=te-screen] > .te-lower');
      const block = top.locator('.te-empty-state');
      await expect(block).toBeVisible();
      const words = await block.innerText();
      for (const [index, title] of pages.entries()) {
        await page.keyboard.press(`Meta+${index + 2}`);
        await expect(top.locator('.te-screen-title')).toHaveText(title);
        await expect(block).toBeVisible();
        expect(await block.innerText()).toBe(words);
        // The title and the block are all the glass draws: no column names above, nothing stuck to the bottom.
        expect(await top.evaluate(node => node.children.length)).toBe(2);
        await expect(lower).toHaveText('');
      }
    }
  });
}

for (const [locale, pages, off] of [['zh-CN', ['用量', '去向'], '工具读取器已停用'], ['en', ['Usage', 'Where'], 'Tool readers are disabled']]) {
  test(`P2-44 Usage and Where without subscriptions keep their title under Alerts, a busy reader and readers off (${locale})`, async ({ page }) => {
    const receive = await quota(page, 'deck', false, locale);
    const title = page.locator('[data-role=te-screen] > .te-top .te-screen-title b');
    const lower = page.locator('[data-role=te-screen] > .te-lower');
    for (const [index, name] of pages.entries()) {
      await page.keyboard.press(`Meta+${index + 2}`);
      await expect(title).toHaveText(name);
      await page.keyboard.press('l');
      await expect(lower).toContainText(locale === 'en' ? 'No reminders' : '没有提醒');
      await expect(title).toHaveText(name);
      await page.keyboard.press('l');
      expect(await receive('shell', { ...shell, busy: true })).toBe(true);
      await expect(page.locator('[data-role=te-engine-busy]')).toBeVisible();
      await expect(title).toHaveText(name);
      expect(await receive('shell', { ...shell, readersOffText: { en: 'Tool readers are disabled', zh: '工具读取器已停用' } })).toBe(true);
      await expect(lower.locator('h2')).toHaveText(off);
      await expect(title).toHaveText(name);
      expect(await receive('shell', shell)).toBe(true);
    }
  });
}

test('P2-44 a history-pending tool on an empty list opens its Subscriptions row', async ({ page }) => {
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  for (const form of ['deck', 'glance']) {
    await quota(page, form, 'history', 'en');
    const sent = () => page.evaluate(() => window.sent.filter(item => item.action === 'openSettingsRow').map(item => item.key));
    await page.getByRole('button', { name: 'Connect Antigravity ⏎' }).click();
    expect(await sent()).toEqual(['antigravity']);
    await page.evaluate(() => { window.sent = []; document.activeElement?.blur(); });
    await page.keyboard.press('Enter');
    expect(await sent()).toEqual(['antigravity']);
  }
});

test('P2-44 "Subscriptions › Connect…" opens the general screen, not the first found tool’s row', async ({ page }) => {
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  const sent = () => page.evaluate(() => window.sent.filter(item => item.action?.startsWith('openSettings')).map(({ action, key }) => ({ action, key })));
  for (const [form, state, id, name] of [['deck', 'history', 'antigravity', 'Antigravity'], ['glance', 'history', 'antigravity', 'Antigravity']]) {
    await quota(page, form, state, 'en');
    await page.getByRole('button', { name: 'Subscriptions › Connect…' }).click();
    expect(await sent()).toEqual([{ action: 'openSettingsSubscriptions', key: undefined }]);
    await page.evaluate(() => { window.sent = []; });
    await page.getByRole('button', { name: `Connect ${name} ⏎` }).click();
    expect(await sent()).toEqual([{ action: 'openSettingsRow', key: id }]);
  }
});

// The host's own words for a Claude sign-in that may sit in either place (TEManagedSubscriptions.localSource).
for (const [locale, location, reads] of [
  ['en', 'Claude login in the macOS Keychain or .credentials.json in the Claude profile',
    'ReadsQuota token (Keychain item Claude Code-credentials, or .credentials.json)'],
  ['zh-CN', 'macOS 钥匙串中的 Claude 登录，或 Claude 配置目录中的 .credentials.json',
    '要读额度读取凭据（钥匙串条目 Claude Code-credentials，或 .credentials.json）'],
]) {
  test(`P2-44 the Claude consent keeps both places the host names for the sign-in (${locale})`, async ({ page }) => {
    await firstRun(page, locale, '', location);
    const source = page.locator('[data-first-row=claude] small').last();
    await expect(source).toHaveText(location);
    expect(await source.evaluate(node => node.scrollWidth - node.clientWidth)).toBe(0);
    await page.locator('[data-first-row=claude] button.te-first-open').click();
    const detail = page.locator('.te-first-detail p');
    await expect(detail.nth(0)).toHaveText(reads);
    await expect(detail.nth(1)).toContainText(location);
    // No promise of a Keychain prompt: the sign-in may be the file.
    await expect(page.locator('.te-first-consent')).not.toContainText(/Always Allow|始终允许/);
    await expect(page.getByRole('button', { name: /Claude Code/ })).toBeInViewport({ ratio: 1 });
  });
}
