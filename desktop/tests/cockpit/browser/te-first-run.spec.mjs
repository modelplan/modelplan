// SPDX-License-Identifier: MIT
import { mkdirSync } from 'node:fs';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { pageId } from '../fixture.mjs';

// P2-44: the first-run page, then one tool's consent at a time, as the inside of the black glass.
const base = (locale, theme, extra = {}) => ({
  version: 1, locale, theme, reduceMotion: true, appearance: 'system', motion: 'system', contrast: false, channel: 'stable',
  canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3', systemWindowControls: true, ...extra,
});
const tool = (id, name, extra = {}) => ({ id, name, plan: '', status: 'reading', attached: true, routes: ['local'], location: '', last: '', actions: [], ...extra });
const tools = () => [
  tool('codex', 'Codex', { plan: 'Pro', location: '~/.codex/auth.json' }),
  tool('claude', 'Claude Code', { attached: false, status: 'waiting', location: 'Keychain · macOS asks once', actions: ['allow'] }),
  tool('zai', 'ZCode', { plan: 'Coding Max', location: '~/.zcode/config.json' }),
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

const two = () => [
  tool('codex', 'Codex', { plan: 'Pro', location: '~/.codex/auth.json', attached: false, status: 'waiting', actions: ['allow'] }),
  tool('claude', 'Claude Code', { attached: false, status: 'waiting', actions: ['allow'] }),
  tool('kimi', 'Kimi', { attached: false, status: 'not-found', routes: ['key'] }),
];
const push = async (page, state) => expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), state)).toBe(true);

const copy = {
  en: { waiting: 'Sign-in found · waiting for consent',
    heading: 'Found 2 sign-ins; we ask about each one before reading',
    review: 'See what Codex would read ⏎' },
  'zh-CN': { waiting: '找到登录 · 等你同意', heading: '找到 2 个订阅的登录，读之前先逐个问你',
    review: '先看 Codex 要读什么 ⏎' },
};

for (const locale of ['en', 'zh-CN']) {
  test(`P2-44 one page lists each sign-in with its source and one primary key (${locale})`, async ({ page }) => {
    const tools = two();
    // A tool that reads no Keychain and has no path names no place.
    tools[1] = tool('claude', 'Claude Code', { tool: 'other', attached: false, status: 'waiting', actions: ['allow'] });
    await open(page, base(locale, 'night', { subscriptionTools: tools }));
    const words = copy[locale];
    await expect(page.locator('[data-first-row]')).toHaveCount(2);
    await expect(page.locator('[data-first-row=codex] .te-first-name > *')).toHaveText(['Codex · Pro', words.waiting, '~/.codex/auth.json']);
    const waiting = page.locator('[data-first-row=codex] button');
    expect(await waiting.evaluate(node => getComputedStyle(node, '::after').content)).toBe('"›"');
    const mark = waiting.locator('.te-vendor');
    await expect(mark).toHaveCSS('width', '16px');
    await expect(mark).toHaveCSS('height', '16px');
    await expect(page.locator('[data-first-row=claude] .te-first-name > *')).toHaveText(['Claude Code', words.waiting]);
    await expect(page.locator('.te-first-foot h2')).toHaveText(words.heading);
    // The privacy sentence is the window's own footer line (refreshChrome in TEAuxiliaryPanel.swift), so the glass has none.
    await expect(page.locator('.te-first')).not.toContainText(/upload|不上传/i);
    await expect(page.locator('.te-first-foot > *')).toHaveCount(2);
    await expect(page.locator('[data-primary]')).toHaveText([words.review]);
    await expect(page.getByRole('button', { name: /allow|允许|全部/i })).toHaveCount(0);
    // Nothing leaves this 512 by 352 glass, and nothing was sent by showing it.
    expect(await page.locator('.te-first').evaluate(node => [node.scrollWidth - node.clientWidth, node.scrollHeight - node.clientHeight])).toEqual([0, 0]);
    expect(await sent(page)).toEqual([]);
  });
}

test('P2-44 the key opens one tool’s consent, and allowing changes that tool only', async ({ page }) => {
  await open(page, base('en', 'night', { subscriptionTools: two() }));
  await page.getByRole('button', { name: 'See what Codex would read ⏎' }).click();
  await expect(page.locator('[data-first-consent=codex] h2')).toHaveText('Codex · We ask before reading');
  await expect(page.locator('.te-first-detail')).toContainText('~/.codex/auth.json');
  expect(await sent(page)).toEqual([]);
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page.locator('[data-first-consent]')).toHaveCount(0);
  expect(await sent(page)).toEqual([]);
  // Another waiting tool is asked about from its own row.
  await page.locator('[data-first-row=claude] button').click();
  await expect(page.locator('[data-first-consent=claude]')).toHaveCount(1);
  await page.getByRole('button', { name: 'Allow reading Claude Code' }).click();
  expect(await sent(page)).toEqual([{ action: 'manage', key: 'claude', value: 'allow' }]);
  const after = two();
  after[0] = tool('codex', 'Codex', { plan: 'Pro', location: '~/.codex/auth.json' });
  await push(page, base('en', 'night', { subscriptionTools: after }));
  // The allowed row says so, and the primary key moves to the next waiting tool.
  await expect(page.locator('[data-first-row=codex] .te-first-name > *').nth(1)).toHaveText('Allowed');
  await expect(page.locator('[data-first-row=codex] .te-first-name > *').first()).toHaveText('Codex · Pro');
  await expect(page.locator('[data-primary]')).toHaveText(['See what Claude Code would read ⏎']);
  expect(await sent(page)).toHaveLength(1);
});

test('P2-44 one Enter or one double-click cannot open a consent and allow it', async ({ page }) => {
  await open(page, base('en', 'day', { subscriptionTools: two() }));
  await page.keyboard.down('Enter');
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  await expect(page.locator('[data-first-consent=codex]')).toHaveCount(1);
  expect(await sent(page)).toEqual([]);
  await page.keyboard.press('Enter');
  expect(await sent(page)).toEqual([{ action: 'manage', key: 'codex', value: 'allow' }]);
  // The second press of a double-click on the list key lands on the consent that just opened, here on its allow key.
  await page.getByRole('button', { name: 'See what Codex would read ⏎' }).click();
  const box = await page.getByRole('button', { name: 'Allow reading Codex' }).boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  expect(await sent(page)).toHaveLength(1);
  await expect(page.locator('[data-first-consent=codex]')).toHaveCount(1);
});

test('P2-44 a row that cannot be read keeps its own way to repair it', async ({ page }) => {
  await open(page, base('en', 'night', { subscriptionTools: tools() }));
  await expect(page.locator('[data-first-row=antigravity] .te-first-name > *').nth(1)).toHaveText('Needs Full Disk Access');
  await page.getByRole('button', { name: 'Open System Settings' }).click();
  expect(await sent(page)).toEqual([{ action: 'manage', key: 'antigravity', value: 'permissions' }]);
});

for (const [locale, key] of [['en', 'Update ModelPlan'], ['zh-CN', '更新 ModelPlan']]) {
  test(`#2953 a row whose only action is update has a key that sends it (${locale})`, async ({ page }) => {
    const failed = actions => [tool('kiro', 'Kiro', { attached: false, status: 'failed', reason: 'schema_changed',
      reasonLabel: 'The interface changed', quotaConsent: 'allowed', actions })];
    await open(page, base(locale, 'night', { subscriptionTools: failed(['update']) }));
    const row = page.locator('[data-first-row=kiro]');
    await expect(row.getByRole('button')).toHaveText([key]);
    // The key stands beside the words, not over them.
    const [words, button] = await Promise.all([row.locator('.te-first-cause').boundingBox(), row.getByRole('button').boundingBox()]);
    expect(words.x + words.width).toBeLessThanOrEqual(button.x);
    await row.getByRole('button').click();
    expect(await sent(page)).toEqual([{ action: 'manage', key: 'kiro', value: 'update' }]);
    // An action the page does not know draws no key, and the row's words name it.
    await push(page, base(locale, 'night', { subscriptionTools: failed(['reinstall']) }));
    await expect(row.getByRole('button')).toHaveCount(0);
    await expect(row.locator('.te-first-cause')).toHaveText('The interface changed · reinstall');
  });
}

test('P2-44 with no tool found the page shows the approved block, and claims nothing before the list is in', async ({ page }) => {
  const none = [['codex', 'Codex'], ['kimi', 'Kimi']].map(([id, name]) => tool(id, name, { attached: false, status: 'not-found' }));
  await open(page, base('en', 'night'));
  await expect(page.locator('.te-first')).toHaveText('Looking for sign-ins on this Mac');
  await push(page, base('en', 'night', { subscriptionTools: none }));
  expect(await page.locator('[data-role=te-no-tool]').evaluate(node => [...node.querySelectorAll('h2, p, button, code')]
    .map(line => line.textContent.replace(/\s+/g, ' ').trim()))).toEqual(['Add a tool', 'No supported tools found on this Mac',
    'Local sign-in Claude Code, Codex, Cursor, GitHub Copilot, Gemini CLI, Grok Build, Kimi Code, ZCode / GLM, OpenCode Go, Kiro, Antigravity',
    'API key Kimi Code, ZCode / GLM, OpenCode Go, MiniMax, DeepSeek API', 'Subscriptions ⏎',
    'Installed but not found? Run in Terminal', 'modelplan doctor']);
  // The longer lines wrap, and the command stays on the 512 by 352 glass without scrolling.
  expect(await page.locator('.te-first').evaluate(node => [node.scrollWidth - node.clientWidth, node.scrollHeight - node.clientHeight])).toEqual([0, 0]);
  const [glass, command] = await Promise.all([page.locator('.te-first').boundingBox(), page.locator('.te-first code').boundingBox()]);
  expect(command.y + command.height).toBeLessThanOrEqual(glass.y + glass.height);
  await page.keyboard.press('Enter');
  expect(await sent(page)).toEqual([{ action: 'firstRunSubscriptions' }]);
  // A found tool the user dismissed is still a found tool.
  await push(page, base('en', 'night', { subscriptionTools: [tool('codex', 'Codex', { dismissed: true })] }));
  await expect(page.locator('.te-first h2')).toHaveText('No subscriptions yet');
  await expect(page.locator('[data-role=te-no-tool]')).toHaveCount(0);
});

const scenes = () => [
  tool('codex', 'Codex', { plan: 'Pro', location: '~/.codex/auth.json', attached: false, status: 'waiting', actions: ['allow'] }),
  tool('claude', 'Claude Code', { location: 'Claude login in the macOS Keychain or .credentials.json in the Claude profile', attached: false, status: 'waiting', actions: ['allow'] }),
  tool('kiro', 'Kiro', { localLocation: 'Quota from Kiro on this Mac', attached: false, status: 'waiting', actions: ['allow'] }),
];
const consentCopy = {
  en: { keeps: 'Quota history without identity information; no tokens or content',
    codex: 'Sign-in token in ~/.codex/auth.json; quota endpoints: windows, remaining amounts, reset times', quota: 'Quota endpoints: windows, remaining amounts, reset times',
    withdraw: 'You can withdraw this in Settings › Subscriptions', key: 'Subscriptions', later: 'Not now Esc',
    add: '+ Add a subscription · Settings › Subscriptions' },
  'zh-CN': { keeps: '去掉身份信息的额度记录；不存凭据、不存内容',
    codex: '~/.codex/auth.json 里的登录凭据；额度接口：窗口、余量、重置时间', quota: '额度接口：窗口、余量、重置时间',
    withdraw: '以后可以在 设置 › 订阅 里撤销', key: '订阅管理', later: '以后再说 Esc', add: '+ 接入订阅 · 在设置 › 订阅 里加' },
};

for (const [locale, words] of Object.entries(consentCopy)) {
  test(`P2-44 a consent keeps quota only, names the token it reads and says how to withdraw (${locale})`, async ({ page }) => {
    await open(page, base(locale, 'night', { subscriptionTools: scenes() }));
    for (const id of ['codex', 'claude', 'kiro']) {
      await page.locator(`[data-first-row=${id}] button`).click();
      const lines = page.locator('.te-first-detail p');
      await expect(lines.nth(2)).toContainText(words.keeps);
      if (id === 'codex') await expect(lines.nth(0)).toContainText(words.codex);
      if (id === 'claude') await expect(lines.nth(0)).toContainText('Claude Code-credentials');
      if (id === 'kiro') await expect(lines.nth(0)).toContainText(words.quota);
      await expect(page.locator('.te-first-withdraw p')).toHaveText(words.withdraw);
      await expect(page.locator('.te-first-actions button').nth(1)).toHaveText(words.later);
      expect(await page.locator('.te-first-consent').evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);
      await page.locator('.te-first-withdraw').getByRole('button', { name: words.key }).click();
      expect((await sent(page)).at(-1)).toEqual({ action: 'firstRunSubscriptions' });
      await page.locator('[data-first-action=back]').click();
    }
    expect((await sent(page)).filter(message => message.action === 'manage')).toEqual([]);
  });

  for (const count of [1, 2, 4]) {
    test(`P2-44 the list ends with a way to add a subscription (${locale}, ${count} found)`, async ({ page }) => {
      const four = [...scenes(), tool('zai', 'ZCode', { plan: 'Coding Max', location: '~/.zcode/config.json' })];
      await open(page, base(locale, 'day', { subscriptionTools: four.slice(0, count) }));
      const add = page.locator('.te-first-list > :last-child');
      await expect(add).toHaveText(words.add);
      await expect(add).toBeInViewport({ ratio: 1 });
      expect(await page.locator('.te-first-list').evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);
      expect(await page.locator('.te-first').evaluate(node => node.scrollHeight - node.clientHeight)).toBe(0);
      await add.click();
      expect(await sent(page)).toEqual([{ action: 'firstRunSubscriptions' }]);
    });
  }
}

test('P2-44 Escape goes back from a consent, then closes; Cmd-W closes from a consent', async ({ page }) => {
  await open(page, base('en', 'night', { subscriptionTools: two() }));
  await page.getByRole('button', { name: 'See what Codex would read ⏎' }).click();
  // A held Escape goes back once and does not go on to close the window.
  await page.keyboard.down('Escape');
  await page.keyboard.down('Escape');
  await page.keyboard.up('Escape');
  await expect(page.locator('[data-first-consent]')).toHaveCount(0);
  await expect(page.locator('[data-first-row]')).toHaveCount(2);
  expect(await sent(page)).toEqual([]);
  await page.keyboard.press('Escape');
  expect(await sent(page)).toEqual([{ action: 'close' }]);
  await page.getByRole('button', { name: 'See what Codex would read ⏎' }).click();
  await page.keyboard.press('Meta+w');
  expect(await sent(page)).toEqual([{ action: 'close' }, { action: 'close' }]);
});

test('P2-44 a host update keeps the focused key, so Enter does not become Allow', async ({ page }) => {
  await open(page, base('en', 'night', { subscriptionTools: two() }));
  await page.getByRole('button', { name: 'See what Codex would read ⏎' }).click();
  await page.locator('[data-first-action=back]').focus();
  await push(page, base('en', 'night', { subscriptionTools: two() }));
  await expect(page.locator('[data-first-action=back]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-first-consent]')).toHaveCount(0);
  expect(await sent(page)).toEqual([]);
});

// Each tool's saved sign-in as the Deck consent's table names it; the host may give no path, or one of its own.
const unnamed = 'See the native consent details for this tool’s reading locations';
const saved = [
  ['cursor', 'Cursor', unnamed, '~/Library/Application Support/Cursor/User/globalStorage/state.vscdb'],
  ['grok', 'Grok', unnamed, '~/.grok/auth.json'],
  ['kimi', 'Kimi Code', unnamed, '~/.kimi-code/credentials/kimi-code.json'],
  ['grok', 'Grok', '/Volumes/work/grok/auth.json', '/Volumes/work/grok/auth.json'],
  ['codex', 'Codex', '/Users/sam/My Codex/auth.json', '/Users/sam/My Codex/auth.json'],
  ['codex', 'Codex', 'Quota token in /srv/codex/auth.json', '/srv/codex/auth.json'],
  ['zai', 'ZCode', unnamed, '~/.zcode/v2/ or ~/.zcode/config.json', '~/.zcode/v2/ 或 ~/.zcode/config.json'],
];
const reads = {
  en: file => `ReadsSign-in token in ${file}; quota endpoints: windows, remaining amounts, reset times`,
  'zh-CN': file => `要读${file} 里的登录凭据；额度接口：窗口、余量、重置时间`,
};

for (const [locale, line] of Object.entries(reads)) {
  test(`#3391 a first-run source label stays on the list and the consent names the file (${locale})`, async ({ page }) => {
    const location = locale === 'en' ? 'Saved sign-in on this Mac' : '这台 Mac 上保存的登录信息';
    const term = locale === 'en' ? 'Location' : '位置';
    await open(page, base(locale, 'night'));
    for (const [id, name, , file] of saved.slice(0, 3)) {
      const row = tool(id, name, { location, activeRoute: 'local', quotaConsent: 'ask', attached: false, status: 'waiting', actions: ['allow'] });
      await push(page, base(locale, 'night', { subscriptionTools: [row] }));
      await expect(page.locator(`[data-first-row=${id}] small`).last()).toHaveText(location);
      await page.locator(`[data-first-row=${id}] button`).click();
      await expect(page.locator('.te-first-detail p').first()).toHaveText(line(file));
      await expect(page.locator('.te-first-detail p').nth(1)).toHaveText(term + file);
      await page.locator('[data-first-action=back]').click();
    }
  });

  test(`P2-44 a consent names the sign-in token and its file for every tool whose sign-in is read (${locale})`, async ({ page }) => {
    await open(page, base(locale, 'night'));
    for (const [id, name, location, file, chinese] of saved) {
      await push(page, base(locale, 'night', { subscriptionTools: [tool(id, name, { location, attached: false, status: 'waiting', actions: ['allow'] })] }));
      await page.locator(`[data-first-row=${id}] button`).click();
      await expect(page.locator('.te-first-detail p').first()).toHaveText(line(locale === 'en' ? file : chinese ?? file));
      await page.locator('[data-first-action=back]').click();
    }
  });
}

// The host's words where it has no path to give: this window has no other details to send the person to.
const unnamedWords = { en: unnamed, 'zh-CN': '在原生授权说明里查看这家的读取位置' };

for (const [locale, sentence] of Object.entries(unnamedWords)) {
  test(`P2-44 where the host names no path, the list and the consent show the saved sign-in file (${locale})`, async ({ page }) => {
    await open(page, base(locale, 'night'));
    const term = locale === 'en' ? 'Location' : '位置';
    for (const [id, name, , file] of saved.slice(0, 3)) {
      await push(page, base(locale, 'night', { subscriptionTools: [tool(id, name, { location: sentence, attached: false, status: 'waiting', actions: ['allow'] })] }));
      await expect(page.locator(`[data-first-row=${id}] .te-first-name > *`).nth(2)).toHaveText(file);
      await page.locator(`[data-first-row=${id}] button`).click();
      await expect(page.locator('.te-first-detail p').nth(1)).toHaveText(term + file);
      await page.locator('[data-first-action=back]').click();
    }
    // A path the host does name stays.
    const own = '/Volumes/work/codex/auth.json';
    await push(page, base(locale, 'night', { subscriptionTools: [tool('codex', 'Codex', { location: own, attached: false, status: 'waiting', actions: ['allow'] })] }));
    await expect(page.locator('[data-first-row=codex] .te-first-name > *').nth(2)).toHaveText(own);
    await page.locator('[data-first-row=codex] button').click();
    await expect(page.locator('.te-first-detail p').nth(1)).toHaveText(term + own);
  });
}

const ring = locator => locator.evaluate(node => {
  const style = getComputedStyle(node);
  return style.outlineStyle === 'none' ? 'none' : `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`;
});

test('P2-44 the key that has keyboard focus shows a ring, and a mouse press leaves none', async ({ page }) => {
  await open(page, base('en', 'night', { subscriptionTools: two() }));
  const shown = 'solid 2px rgb(223, 96, 76)';
  const walk = async count => {
    for (let at = 0; at < count; at++) {
      await page.keyboard.press('Tab');
      expect(await ring(page.locator(':focus'))).toBe(shown);
    }
  };
  // Two rows, the add row and the review key.
  await walk(4);
  await page.getByRole('button', { name: 'See what Codex would read ⏎' }).click();
  // The withdraw key, allow and not now.
  await walk(3);
  await expect(page.locator('[data-first-action=back]')).toBeFocused();
  await push(page, base('en', 'night', { subscriptionTools: two() }));
  expect(await ring(page.locator('[data-first-action=back]'))).toBe(shown);
  expect(await ring(page.locator('[data-first-action=allow]'))).toBe('none');
  const key = page.locator('.te-first-withdraw button');
  await key.click();
  expect(await ring(key)).toBe('none');
  await push(page, base('en', 'night', { subscriptionTools: two() }));
  expect(await ring(key)).toBe('none');
});

test('#2976 the page opens once on the tool an empty Deck, Glance or widget named', async ({ page }) => {
  const state = base('en', 'night', { subscriptionTools: two(), subscriptionFocus: 'claude' });
  await open(page, state);
  await expect(page.locator('[data-first-consent]')).toHaveAttribute('data-first-consent', 'claude');
  // Opening it is not consent.
  expect(await sent(page)).toEqual([]);
  await page.keyboard.press('Escape');
  // The host repeats the focus in every snapshot; the consent the user left stays closed.
  await push(page, { ...state, contrast: true });
  await expect(page.locator('[data-first-consent]')).toHaveCount(0);
  await push(page, { ...state, subscriptionFocus: 'codex' });
  await expect(page.locator('[data-first-consent]')).toHaveAttribute('data-first-consent', 'codex');
});

test('#2976 asking again for the same tool shows its consent again', async ({ page }) => {
  const state = base('en', 'night', { subscriptionTools: two(), subscriptionFocus: 'claude', subscriptionFocusRequest: 'one' });
  await open(page, state);
  await page.getByRole('button', { name: 'Not now' }).click();
  // A later snapshot of the same request leaves the list.
  await push(page, { ...state, contrast: true });
  await expect(page.locator('[data-first-consent]')).toHaveCount(0);
  // The Deck asks for the same tool again while the window is open.
  await push(page, { ...state, contrast: true, subscriptionFocusRequest: 'two' });
  await expect(page.locator('[data-first-consent]')).toHaveAttribute('data-first-consent', 'claude');
  expect(await sent(page)).toEqual([]);
});

test('#2976 a named tool that does not wait for consent opens no consent', async ({ page }) => {
  await open(page, base('en', 'night', { subscriptionTools: tools(), subscriptionFocus: 'codex' }));
  await expect(page.locator('[data-first-row=codex]')).toBeVisible();
  await expect(page.locator('[data-first-consent]')).toHaveCount(0);
});

const states = {
  en: { waiting: 'Sign-in found · waiting for consent', reading: /Reading/, none: 'No quota to read here', byDefault: 'Already read by default · you decide',
    looking: 'Looking for sign-ins on this Mac', failed: 'ModelPlan could not look for sign-ins', nothing: 'Nothing was read.', again: 'Try again',
    one: 'Found 1 sign-in; we ask before reading it', two: 'Found 2 sign-ins; we ask about each one before reading',
    twoReading: 'Found 2 sign-ins; we ask about each one', before: /before/, titleReading: 'Claude Code · Already read by default', noCount: 'No quota to show',
    unread: 'Allowed · no reading yet', done: 'Done ⏎', doneSpoken: 'Done', openDeck: 'Open Deck ⏎', openDeckSpoken: 'Open Deck', allowed: 'Allowed', allowedOne: '1 sign-in allowed', allowedFour: '4 sign-ins allowed',
    ask: /\bask/i, notSaved: 'Not saved · try again', failedRow: 'Can’t read', network: 'Can’t reach the service',
    cause: 'Never read successfully; automatic reading is paused. Last try: the provider service is unavailable. No subscription any more?' },
  'zh-CN': { waiting: '找到登录 · 等你同意', reading: /读取中/, none: '这里没有额度可读', byDefault: '默认已在读 · 由你决定',
    looking: '正在这台 Mac 上找登录', failed: '没能查找这台 Mac 上的登录', nothing: '什么都没读。', again: '重试',
    one: '找到 1 个订阅的登录，读之前先问你', two: '找到 2 个订阅的登录，读之前先逐个问你',
    twoReading: '找到 2 个订阅的登录，逐个问你', before: /读之前/, titleReading: 'Claude Code · 默认已在读', noCount: '没有额度可以显示',
    unread: '已允许 · 还没读到', done: '完成 ⏎', doneSpoken: '完成', openDeck: '打开完整面板 ⏎', openDeckSpoken: '打开完整面板', allowed: '已允许', allowedOne: '已允许读取 1 个订阅', allowedFour: '已允许读取 4 个订阅',
    ask: /问/, notSaved: '没能保存 · 请再试一次', failedRow: '读不到', network: '连不上服务',
    cause: '从未读取成功，已暂停自动读取。上次尝试：服务商暂时不可用。订阅已经停了？' },
};
const line = (page, id) => page.locator(`[data-first-row=${id}] .te-first-name > *`).nth(1);

for (const [locale, words] of Object.entries(states)) {
  test(`#2976 a row says what its status is, also while no grant can be sent (${locale})`, async ({ page }) => {
    // The first grant is on its way: the host offers no `allow` for any tool.
    const held = two().map(entry => entry.status === 'waiting' ? { ...entry, actions: [], quotaConsent: 'ask' } : entry);
    await open(page, base(locale, 'night', { subscriptionTools: held }));
    for (const id of ['codex', 'claude']) {
      await expect(line(page, id)).toHaveText(words.waiting);
      await expect(page.locator(`[data-first-row=${id}] button`)).toBeDisabled();
      await expect(page.locator(`[data-first-row=${id}] button`)).toHaveCSS('opacity', '1');
    }
    await expect(page.locator('.te-first')).not.toContainText(words.reading);
    // The key is disabled, not gone, and Enter does not press it.
    await expect(page.locator('[data-primary]')).toBeDisabled();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-first-consent]')).toHaveCount(0);
    expect(await sent(page)).toEqual([]);
    // Its answer is in: allowed and not read yet, then read.
    const next = two();
    next[0] = tool('codex', 'Codex', { quotaConsent: 'allowed' });
    await push(page, base(locale, 'night', { subscriptionTools: next }));
    // The host cannot tell whether a read runs, so the row claims none.
    await expect(line(page, 'codex')).toHaveText(words.unread);
    await expect(page.locator('.te-first')).not.toContainText(words.reading);
    await expect(line(page, 'claude')).toHaveText(words.waiting);
    await expect(page.locator('[data-primary]')).toBeEnabled();
  });

  test(`#3391 when nothing waits and a sign-in is allowed, the main key opens the Deck (${locale})`, async ({ page }) => {
    const allowed = (id, name, extra) => tool(id, name, { quotaConsent: 'allowed', ...extra });
    const four = [allowed('codex', 'Codex', { plan: 'Pro 100' }), allowed('zai', 'ZCode', { status: 'failed', actions: ['retry'] }),
      allowed('antigravity', 'Antigravity'), allowed('kiro', 'Kiro', { last: '14:20' })];
    await open(page, base(locale, 'night', { subscriptionTools: four }));
    const heading = page.locator('.te-first-foot h2');
    await expect(heading).toHaveText(words.allowedFour);
    await expect(heading).not.toHaveText(words.ask);
    // The plan stands once, in the name; only a reading that came is plainly "Allowed".
    await expect(page.locator('[data-first-row=codex] .te-first-name > *').first()).toHaveText('Codex · Pro 100');
    await expect(line(page, 'codex')).toHaveText(words.allowed);
    await expect(line(page, 'kiro')).toHaveText(words.allowed);
    await expect(line(page, 'antigravity')).toHaveText(words.unread);
    await expect(page.locator('[data-primary]')).toHaveText([words.openDeck]);
    expect(await page.locator('.te-first').evaluate(node => [node.scrollWidth - node.clientWidth, node.scrollHeight - node.clientHeight])).toEqual([0, 0]);
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: words.openDeckSpoken, exact: true }).click();
    expect(await sent(page)).toEqual([{ action: 'firstRunDeck' }, { action: 'firstRunDeck' }]);
    await push(page, base(locale, 'night', { subscriptionTools: four.slice(0, 1) }));
    await expect(heading).toHaveText(words.allowedOne);
    // One tool waits: the page asks again, and its key is that tool's consent.
    await push(page, base(locale, 'night', { subscriptionTools: [two()[0], four[1]] }));
    await expect(heading).toHaveText(words.two);
    await expect(page.locator('[data-primary]')).not.toHaveText([words.openDeck]);
  });

  test(`#2976 an allow that was not saved is said on its row (${locale})`, async ({ page }) => {
    const refused = two();
    refused[1] = { ...refused[1], quotaConsent: 'ask', notSaved: true };
    await open(page, base(locale, 'night', { subscriptionTools: refused }));
    await expect(line(page, 'claude')).toHaveText(words.notSaved);
    await expect(line(page, 'codex')).toHaveText(words.waiting);
    await page.locator('[data-first-row=claude] button').click();
    await expect(page.locator('[data-first-consent=claude]')).toBeVisible();
    await page.locator('[data-first-action=back]').click();
    const saved = two();
    saved[1] = tool('claude', 'Claude Code', { quotaConsent: 'allowed' });
    await push(page, base(locale, 'night', { subscriptionTools: saved }));
    await expect(page.locator('.te-first')).not.toContainText(words.notSaved);
    expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value),
      base(locale, 'night', { subscriptionTools: [{ ...refused[1], notSaved: 'yes' }] }))).toBe(false);
  });

  test(`#2976 a row that cannot be read names its cause in full (${locale})`, async ({ page }) => {
    const failed = extra => tool('kiro', 'Kiro', { status: 'failed', quotaConsent: 'allowed', actions: ['retry'], ...extra });
    await open(page, base(locale, 'night', { subscriptionTools: [failed({ reason: 'never_read', reasonLabel: words.cause })] }));
    await expect(line(page, 'kiro')).toHaveText(words.cause);
    // The longest cause the app has wraps instead of ending in dots, and stays clear of the row's key.
    expect(await line(page, 'kiro').evaluate(node => [node.scrollWidth - node.clientWidth, node.scrollHeight - node.clientHeight])).toEqual([0, 0]);
    const [cause, key] = await Promise.all([line(page, 'kiro').boundingBox(), page.locator('[data-first-row=kiro] button').boundingBox()]);
    expect(cause.x + cause.width).toBeLessThanOrEqual(key.x);
    // A cause without a sentence of its own has the words Subscriptions gives it.
    await push(page, base(locale, 'night', { subscriptionTools: [failed({ reason: 'network', reasonLabel: '' })] }));
    await expect(line(page, 'kiro')).toHaveText(words.network);
    await push(page, base(locale, 'night', { subscriptionTools: [failed({})] }));
    await expect(line(page, 'kiro')).toHaveText(words.failedRow);
  });

  test(`#2976 a tool without a quota path says so and is not counted (${locale})`, async ({ page }) => {
    const none = tool('kiro', 'Kiro', { attached: false, status: 'waiting', quotaConsent: 'none' });
    const refused = tool('antigravity', 'Antigravity', { attached: false, status: 'failed' });
    const notOpen = tool('cursor', 'Cursor', { attached: false, status: 'not-open' });
    await open(page, base(locale, 'night', { subscriptionTools: [two()[0], none, refused, notOpen] }));
    await expect(line(page, 'kiro')).toHaveText(words.none);
    // Its name and that sentence are all the row says, also where the host names a place: none is read.
    await expect(page.locator('[data-first-row=kiro] .te-first-name > *')).toHaveText(['Kiro', words.none]);
    await push(page, base(locale, 'night', { subscriptionTools: [two()[0], { ...none, location: '~/.kiro/settings.json' }, refused, notOpen] }));
    await expect(page.locator('[data-first-row=kiro] .te-first-name > *')).toHaveText(['Kiro', words.none]);
    // A key-only tool after "Allow reading", with no place from the host, draws no third line either.
    const keyOnly = tool('minimax', 'MiniMax', { routes: ['key'], quotaConsent: 'allowed' });
    await push(page, base(locale, 'night', { subscriptionTools: [keyOnly] }));
    await expect(page.locator('[data-first-row=minimax] .te-first-name > *')).toHaveCount(2);
    await push(page, base(locale, 'night', { subscriptionTools: [two()[0], none, refused, notOpen] }));
    await expect(page.locator('[data-first-row=kiro] button')).toHaveCount(0);
    await expect(page.locator('.te-first')).not.toContainText(words.reading);
    await expect(page.locator('.te-first-foot h2')).toHaveText(words.one);
    const allowed = tool('zai', 'ZCode', { status: 'failed', quotaConsent: 'allowed' });
    await push(page, base(locale, 'night', { subscriptionTools: [two()[0], none, allowed] }));
    await expect(page.locator('.te-first-foot h2')).toHaveText(words.two);
    await push(page, base(locale, 'night', { subscriptionTools: [none, refused] }));
    await expect(page.locator('.te-first-foot h2')).toHaveText(words.noCount);
    await expect(page.locator('[data-primary]')).toHaveText([words.done]);
  });

  test(`#2976 a sign-in that is read by default offers its consent and promises nothing (${locale})`, async ({ page }) => {
    const list = two();
    list[1] = { ...list[1], attached: true, quotaConsent: 'default' };
    await open(page, base(locale, 'night', { subscriptionTools: list }));
    await expect(line(page, 'claude')).toHaveText(words.byDefault);
    await expect(page.locator('.te-first-foot h2')).toHaveText(words.twoReading);
    await expect(page.locator('.te-first-foot h2')).not.toHaveText(words.before);
    // Not known: the row says what is known, and the heading still promises nothing.
    await push(page, base(locale, 'night', { subscriptionTools: [list[0], { ...list[1], quotaConsent: 'unsure' }] }));
    await expect(line(page, 'claude')).toHaveText(words.waiting);
    await expect(page.locator('.te-first-foot h2')).toHaveText(words.twoReading);
    await push(page, base(locale, 'night', { subscriptionTools: list }));
    await page.locator('[data-first-row=claude] button').click();
    await expect(page.locator('[data-first-consent=claude] h2')).toHaveText(words.titleReading);
    await page.locator('[data-first-action=allow]').click();
    expect(await sent(page)).toEqual([{ action: 'manage', key: 'claude', value: 'allow' }]);
  });

  test(`#2976 waiting for the engine and its failure have their own words and one key (${locale})`, async ({ page }) => {
    // The page was opened for one tool; its consent opens once the list is in.
    const state = extra => base(locale, 'night', { subscriptionFocus: 'claude', ...extra });
    await open(page, state({ firstRunEngine: 'looking', subscriptionTools: [] }));
    await expect(page.locator('.te-first')).toHaveText(words.looking);
    await expect(page.locator('.te-first')).not.toContainText(words.reading);
    await push(page, state({ firstRunEngine: 'failed', subscriptionTools: [] }));
    await expect(page.locator('.te-first h2')).toHaveText(words.failed);
    await expect(page.locator('.te-first p')).toHaveText(words.nothing);
    await expect(page.getByRole('button')).toHaveCount(1);
    await page.getByRole('button', { name: words.again, exact: true }).click();
    await page.keyboard.press('Tab');
    await push(page, state({ firstRunEngine: 'looking', subscriptionTools: [] }));
    await push(page, state({ firstRunEngine: 'failed', subscriptionTools: [] }));
    await page.keyboard.press('Enter');
    expect(await sent(page)).toEqual([{ action: 'firstRunRetry' }, { action: 'firstRunRetry' }]);
    // An engine that stopped later has read before: nothing is claimed about that.
    await push(page, state({ firstRunEngine: 'stopped', subscriptionTools: [] }));
    await expect(page.locator('.te-first h2')).toHaveText(words.failed);
    await expect(page.locator('.te-first')).not.toContainText(words.nothing);
    expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), state({ firstRunEngine: 'other' }))).toBe(false);
    // The engine answered and found no tool: that is an answer, not a wait. The host names a tool only with its row.
    await push(page, base(locale, 'night', { firstRunEngine: 'ready', subscriptionTools: [] }));
    await expect(page.locator('[data-role=te-no-tool]')).toBeVisible();
    await expect(page.locator('.te-first')).not.toContainText(words.looking);
    await push(page, state({ firstRunEngine: 'ready', subscriptionTools: two() }));
    await expect(page.locator('[data-first-consent]')).toHaveAttribute('data-first-consent', 'claude');
  });
}

// #3761: the plugin offer at the end. The host words each line; these are the sentences the state table settles.
const offered = {
  en: { openDeck: 'Open Deck ⏎', install: 'Install', confirm: 'Confirm plugin installation', cancel: 'Cancel',
    codex: 'Codex can warn you before your quota runs out, and suggest a stronger model when there is room.',
    claude: 'Claude Code can warn you before your quota runs out, and suggest a stronger model when there is room.',
    codexName: 'Install Codex plugin', claudeName: 'Install Claude Code plugin',
    question: 'Confirm installing the plugin for Claude Code? This does not grant reading permissions.',
    longest: 'The plugin installation did not finish. Check the target tool and try again.' },
  'zh-CN': { openDeck: '打开完整面板 ⏎', install: '安装', confirm: '确认安装插件', cancel: '取消',
    codex: '让 Codex 自己知道额度：快用完时提醒，宽裕时建议用更强的模型。',
    claude: '让 Claude Code 自己知道额度：快用完时提醒，宽裕时建议用更强的模型。',
    codexName: '安装 Codex 插件', claudeName: '安装 Claude Code 插件',
    question: '确认安装 Claude Code 插件？这不会授予读取权限。',
    longest: '插件安装未完成，请检查目标工具后重试。' },
};
for (const [locale, words] of Object.entries(offered)) {
  for (const theme of ['day', 'night']) {
    test(`#3761 the end offers each plugin in the host's words and asks for one step per press (${locale}, ${theme})`, async ({ page }) => {
      // Four rows of three lines each: with the block under the list they are what the page has to hold.
      const all = [['codex', 'Codex'], ['claude', 'Claude Code'], ['kiro', 'Kiro'], ['antigravity', 'Antigravity']]
        .map(([id, name]) => tool(id, name, { quotaConsent: 'allowed', activeRoute: 'local', location: name + ' on this Mac' }));
      const install = (tool, spoken) => ({ step: 'install', label: words.install, spoken, enabled: true });
      const lines = [{ tool: 'codex', text: words.codex, keys: [install('codex', words.codexName)] },
        { tool: 'claude-code', text: words.claude, keys: [install('claude-code', words.claudeName)] }];
      const state = (offers, tools = all) => base(locale, theme, { subscriptionTools: tools, firstRunOffers: offers });
      await open(page, state(lines));
      const line = id => page.locator(`[data-first-offer=${id}]`);
      await expect(line('codex').locator('p')).toHaveText(words.codex);
      await expect(line('claude-code').locator('p')).toHaveText(words.claude);
      for (const { id } of all) await expect(page.locator(`[data-first-row=${id}] .te-first-name > *`)).toHaveCount(3);
      // Open Deck stays the main key; Install is a second key, named for its own tool.
      await expect(page.locator('[data-primary]')).toHaveText([words.openDeck]);
      await page.getByRole('button', { name: words.codexName, exact: true }).click();
      await page.getByRole('button', { name: words.claudeName, exact: true }).click();
      const step = (key, value) => ({ action: 'firstRunPlugin', key, value });
      expect(await sent(page)).toEqual([step('codex', 'install'), step('claude-code', 'install')]);
      // Going on needs no press on the offer.
      await page.locator('body').click({ position: { x: 1, y: 1 } });
      await page.keyboard.press('Enter');
      expect((await sent(page)).at(-1)).toEqual({ action: 'firstRunDeck' });
      // Every text and key is inside the glass, whole and apart, with the question and with the longest sentence.
      const whole = async () => page.evaluate(() => {
        const inside = [...document.querySelectorAll('.te-first-foot h2, .te-first-offer p, .te-first-foot button')];
        const boxes = inside.map(node => node.getBoundingClientRect());
        return {
          outside: boxes.filter(box => box.left < 0 || box.top < 0 || box.right > 512 || box.bottom > 352).length,
          cut: inside.filter(node => node.scrollWidth > node.clientWidth || node.scrollHeight > node.clientHeight + 1).length,
          overlapping: boxes.filter((a, i) => boxes.some((b, j) => j > i && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom)).length,
          listCovered: document.querySelector('.te-first-list').getBoundingClientRect().bottom > boxes[0].top,
          // The list shrinks to make room for that block; the key under its rows stays whole inside it.
          addCut: (list => add => add.top < list.top || add.bottom > list.bottom)(
            document.querySelector('.te-first-list').getBoundingClientRect())(document.querySelector('.te-first-add').getBoundingClientRect()),
        };
      });
      const clean = { outside: 0, cut: 0, overlapping: 0, listCovered: false, addCut: false };
      expect(await whole()).toEqual(clean);
      const asked = [lines[0], { tool: 'claude-code', text: words.question, keys: [
        { step: 'confirm', label: words.confirm, enabled: true }, { step: 'cancel', label: words.cancel, enabled: true }] }];
      await push(page, state(asked));
      await expect(line('claude-code').locator('p')).toHaveText(words.question);
      await expect(line('claude-code').getByRole('button')).toHaveText([words.confirm, words.cancel]);
      expect(await whole()).toEqual(clean);
      // Escape answers the question with Cancel and leaves the page open; the confirming key sends its own step.
      await page.evaluate(() => { window.sent.length = 0; });
      await page.keyboard.press('Escape');
      await line('claude-code').getByRole('button', { name: words.confirm, exact: true }).click();
      expect(await sent(page)).toEqual([step('claude-code', 'cancel'), step('claude-code', 'confirm')]);
      const failed = lines.map(entry => ({ ...entry, text: words.longest }));
      await push(page, state(failed));
      await expect(line('codex').locator('p')).toHaveText(words.longest);
      expect(await whole()).toEqual(clean);
      // Without a question, Escape closes the page as before.
      await page.evaluate(() => { window.sent.length = 0; });
      await page.keyboard.press('Escape');
      expect(await sent(page)).toEqual([{ action: 'close' }]);
      // While a tool waits there is no offer, whatever the host sent.
      await push(page, state(lines, [...all, tool('cursor', 'Cursor', { attached: false, status: 'waiting', actions: ['allow'] })]));
      await expect(page.locator('[data-first-offer]')).toHaveCount(0);
      for (const bad of [[{ ...lines[0], tool: 'Not a tool' }], [{ ...lines[0], keys: [{ ...lines[0].keys[0], step: 'run' }] }], 'codex']) {
        expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), state(bad))).toBe(false);
      }
    });
  }
}
