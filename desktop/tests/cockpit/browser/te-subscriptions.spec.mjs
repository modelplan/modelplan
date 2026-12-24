// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { pageId } from '../fixture.mjs';

// D24 changes the DOM on pointer-down. Send the physical gesture to a verified on-screen hit target.
async function clickControl(page, control) {
  await expect(control).toBeVisible();
  await expect(control).toBeEnabled();
  const point = await control.evaluate(button => {
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const rect = button.getBoundingClientRect();
    const x = rect.x + rect.width / 2;
    const y = rect.y + rect.height / 2;
    return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
  });
  expect(point).not.toBeNull();
  await page.mouse.click(point.x, point.y);
}

test('D25: TE subscription management discloses one route at a time and waits for the host to confirm removal', async ({ page }) => {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  await expect(page.getByRole('heading', { name: 'Subscriptions', exact: true })).toBeVisible({ timeout: 2500 });
  const snapshot = {
    version: 1, locale: 'en', theme: 'day', reduceMotion: false, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: true, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
    subscriptionTools: [
      { id: 'codex', name: 'Codex', plan: 'Pro', status: 'waiting', attached: true, routes: ['local'],
        location: 'Local runtime interface', last: '', actions: ['allow', 'remove'] },
      { id: 'zai', name: 'ZCode', plan: '', status: 'waiting', attached: false, routes: ['local', 'key'],
        location: '~/.zcode/config.json', last: '', actions: ['allow', 'key'] },
    ],
  };
  const receive = payload => page.evaluate(value => window.modelPlanTEPanel.receive(value), payload);
  expect(await receive(snapshot)).toBe(true);
  await clickControl(page, page.getByRole('button', { name: 'Allow reading' }));
  await expect(page.getByText('Local runtime interface')).toBeVisible();
  expect(await page.evaluate(() => window.sent)).toHaveLength(0);
  await clickControl(page, page.getByRole('button', { name: 'Agree and connect' }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'codex', value: 'allow' });
  await clickControl(page, page.getByRole('button', { name: 'Remove', exact: true }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'codex', value: 'remove' });
  expect(await receive({ ...snapshot, subscriptionPending: { id: 'codex', action: 'remove' } })).toBe(true);
  await clickControl(page, page.getByRole('button', { name: 'Confirm removal' }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'codex', value: 'confirm' });

  await clickControl(page, page.getByRole('button', { name: 'Add…' }));
  await clickControl(page, page.getByRole('button', { name: /ZCode/ }));
  await clickControl(page, page.getByRole('button', { name: 'Paste an API key' }));
  await clickControl(page, page.getByRole('button', { name: 'Back' }));
  await expect(page.getByRole('heading', { name: '1 subscription' })).toBeVisible();
  await clickControl(page, page.getByRole('button', { name: 'Add…' }));
  await clickControl(page, page.getByRole('button', { name: /ZCode/ }));
  await clickControl(page, page.getByRole('button', { name: 'Paste an API key' }));
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await clickControl(page, page.getByRole('button', { name: 'Continue to secure entry' }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'zai', value: 'key' });

  const keyOnly = { ...snapshot.subscriptionTools[1], attached: true, routes: ['key'], actions: ['key'] };
  expect(await receive({ ...snapshot, subscriptionTools: [keyOnly], subscriptionFocus: keyOnly.id })).toBe(true);
  await clickControl(page, page.getByRole('button', { name: 'Paste an API key' }));
  await expect(page.getByRole('heading', { name: 'Add ZCode' })).toBeVisible();
  await clickControl(page, page.getByRole('button', { name: 'Continue to secure entry' }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'zai', value: 'key' });
});

test('a declared plan stays visible without consent actions and leaves other subscriptions manageable', async ({ page }) => {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  const declaredID = 'declared:' + 'a'.repeat(64);
  expect(await page.evaluate(id => window.modelPlanTEPanel.receive({
    version: 1, locale: 'en', theme: 'day', reduceMotion: true, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
    subscriptionTools: [
      { id, name: 'Team / EU', plan: '', status: 'reading', attached: true,
        routes: [], location: 'Manual reading', last: '10:00', actions: [] },
      { id: 'codex', tool: 'codex', name: 'Codex', plan: '', status: 'failed', attached: true,
        routes: [], location: '', last: '', actions: ['dismiss'] },
    ],
  }), declaredID)).toBe(true);
  await expect(page.getByRole('heading', { name: '2 subscriptions' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Team \/ EU/ })).toContainText('Manual reading');
  await page.getByRole('button', { name: /Team \/ EU/ }).press('Enter');
  await expect(page.locator('.te-sub-disclosure').getByRole('button')).toHaveCount(0);
  await page.getByRole('button', { name: /Codex/ }).press('Enter');
  await page.getByRole('button', { name: 'Hide', exact: true }).press('Enter');
  expect(await page.evaluate(() => window.sent)).toEqual([{ action: 'manage', key: 'codex', value: 'dismiss' }]);
  await page.getByRole('button', { name: 'Add…' }).press('Enter');
  await expect(page.getByRole('button', { name: /Team \/ EU/ })).toHaveCount(0);
});

test('D692: English Never fits in both route disclosures and Chinese Reads uses the current read location', async ({ page }) => {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  const state = { version: 1, locale: 'en', theme: 'day', reduceMotion: true, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3' };
  const provider = { id: 'gemini', name: 'Gemini CLI', plan: '', status: 'waiting', attached: false,
    routes: ['local', 'key'], location: '~/.gemini/oauth_creds.json', last: '', actions: ['allow', 'key'] };
  const receive = (appearance, subscription) => page.evaluate(value => window.modelPlanTEPanel.receive(value),
    { ...state, ...appearance, subscriptionTools: [subscription] });
  const disclose = page.locator('.te-sub-disclosure');
  for (const theme of ['day', 'night']) {
    expect(await receive({ theme }, provider)).toBe(true);
    await page.getByRole('button', { name: 'Add…' }).press('Enter');
    await page.getByRole('button', { name: /Gemini CLI/ }).press('Enter');
    for (const route of ['Use local sign-in', 'Paste an API key']) {
      await page.getByRole('button', { name: route }).press('Enter');
      const label = disclose.locator('dt').filter({ hasText: /^Never$/ });
      await expect(label).toBeVisible();
      const spacing = await label.evaluate(term => {
        const text = document.createRange();
        text.selectNodeContents(term);
        return term.nextElementSibling.getBoundingClientRect().left - text.getBoundingClientRect().right;
      });
      expect(spacing).toBeGreaterThanOrEqual(8);
    }
    await page.getByRole('button', { name: 'Back' }).press('Enter');
  }

  const active = { ...provider, id: 'codex', name: 'Codex', attached: true, routes: ['local'],
    activeRoute: 'local', location: '~/.codex/auth.json 里的额度令牌',
    localLocation: 'Codex 本机服务的额度接口（account/rateLimits/read）', actions: ['allow'] };
  expect(await receive({ locale: 'zh-CN' }, active)).toBe(true);
  await page.getByRole('button', { name: /Codex/ }).press('Enter');
  await expect(disclose.getByText(active.location, { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '允许读取', exact: true }).press('Enter');
  await expect(disclose.getByText(active.localLocation, { exact: true })).toBeVisible();
});

test('D712: subscription rows show the route, failure reason, retry and scoped storage disclosure', async ({ page }) => {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  expect(await page.evaluate(() => window.modelPlanTEPanel.receive({
    version: 1, locale: 'zh-CN', theme: 'day', reduceMotion: false, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
    subscriptionTools: [
      { id: 'zai', name: 'ZCode', plan: 'GLM Pro', status: 'signed-out', attached: true, routes: ['local', 'key'],
        activeRoute: 'local', location: '~/.zcode/config.json', last: '14:20', actions: ['permissions', 'retry'] },
      { id: 'codex', name: 'Codex', plan: '', status: 'failed', reason: 'file_unreadable', attached: true, routes: ['local'],
        activeRoute: 'local', location: '本机运行时接口', last: '', actions: ['permissions'] },
      { id: 'claude', name: 'Claude Code', plan: '', status: 'waiting', attached: true, routes: ['local'],
        location: '钥匙串', last: '', actions: ['allow'] },
    ],
  }))).toBe(true);
  await expect(page.locator('.te-sub-manage-row img')).toHaveCount(3);
  await expect(page.getByText('GLM Pro · 本机登录')).toBeVisible();
  await expect(page.getByText('没有读取权限')).toBeVisible();
  await expect(page.getByText('先去终端登录')).toBeVisible();
  await expect(page.getByRole('button', { name: '打开系统设置' })).toHaveCount(1);
  await clickControl(page, page.getByRole('button', { name: '重试', exact: true }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'zai', value: 'retry' });
  await clickControl(page, page.getByRole('button', { name: /ZCode/ }));
  await expect(page.getByText('~/.zcode/config.json')).toBeVisible();
  await expect(page.getByText('窗口、余量、重置时间（去掉身份信息）')).toBeVisible();
  await expect(page.getByText('14:20')).toBeVisible();
});

test('designer round 2: the subscription heading spaces its count and the OpenAI mark matches 16 px', async ({ page }) => {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.addInitScript(() => { window.webkit = { messageHandlers: { tePanel: { postMessage() {} } } }; });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  expect(await page.evaluate(() => window.modelPlanTEPanel.receive({
    version: 1, locale: 'zh-CN', theme: 'day', reduceMotion: false, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
    subscriptionTools: ['codex', 'claude', 'zai', 'anti'].map((id, index) => ({
      id, name: ['Codex', 'Claude Code', 'ZCode', 'Antigravity'][index], plan: '', last: '',
      location: '本机运行时接口', attached: true, status: 'reading', routes: ['local'], actions: [],
    })),
  }))).toBe(true);
  await expect(page.locator('.te-sub-heading h2')).toHaveText('4 个订阅');
  await expect(page.locator('.te-sub-summary img[src$="openai-white.svg"]')).toHaveCSS('transform', 'matrix(1.7, 0, 0, 1.7, 0, 0)');
});

test('D712: English subscription actions fit and login help stays in the status column', async ({ page }) => {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  expect(await page.evaluate(() => window.modelPlanTEPanel.receive({
    version: 1, locale: 'en', theme: 'night', reduceMotion: true, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
    subscriptionTools: [
      { id: 'zai', name: 'ZCode', plan: '', last: '', location: '', status: 'signed-out', attached: true, routes: ['local'], actions: ['retry'] },
      { id: 'codex', name: 'Codex', plan: '', last: '', location: '', status: 'failed', reason: 'file_unreadable', attached: true, routes: ['local'], actions: ['permissions'] },
    ],
  }))).toBe(true);
  const screen = page.locator('[data-role=te-sub-manager]');
  const action = page.getByRole('button', { name: 'Open System Settings', exact: true });
  await expect(action).toBeVisible();
  expect(await action.evaluate(button => {
    const screen = button.closest('[data-role=te-sub-manager]');
    const label = document.createRange();
    label.selectNodeContents(button);
    const right = screen.getBoundingClientRect().left + screen.clientLeft + screen.clientWidth;
    return button.getBoundingClientRect().right <= right && label.getClientRects().length === 1 &&
      label.getBoundingClientRect().right <= button.getBoundingClientRect().right;
  })).toBe(true);
  const status = screen.locator('.te-sub-status[data-state=signed-out]');
  const hint = status.getByText('Sign in from Terminal first', { exact: true });
  await expect(hint).toBeVisible();
  expect(await hint.evaluate(node => {
    const box = node.getBoundingClientRect();
    return box.height <= parseFloat(getComputedStyle(node).lineHeight) + 1 &&
      box.top > node.parentElement.getBoundingClientRect().top;
  })).toBe(true);
});

const zcode = {
  id: 'zai', name: 'ZCode', plan: 'GLM Pro', status: 'reading', attached: true,
  location: '~/.zcode/config.json', last: '14:20',
};

async function openZCode(page, subscription) {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  const snapshot = {
    version: 1, locale: 'en', theme: 'day', reduceMotion: false, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
    subscriptionTools: [{ ...zcode, ...subscription }],
  };
  const receive = pending => page.evaluate(value => window.modelPlanTEPanel.receive(value),
    pending ? { ...snapshot, subscriptionPending: pending } : snapshot);
  expect(await receive()).toBe(true);
  await clickControl(page, page.getByRole('button', { name: /ZCode/ }));
  return receive;
}

test('a ZCode subscription reading local history can start native secure key entry', async ({ page }) => {
  await openZCode(page, { routes: ['local', 'key'], activeRoute: 'local', actions: ['key', 'revoke'] });
  const disclosure = page.locator('#te-sub-zai');
  await clickControl(page, disclosure.getByRole('button', { name: 'Paste an API key' }));
  expect(await page.evaluate(() => window.sent)).toEqual([{ action: 'manage', key: 'zai', value: 'key' }]);
  await expect(page.locator('input[type=password]')).toHaveCount(0);
});

test('a ZCode subscription reading quota by key can confirm local history separately', async ({ page }) => {
  const receive = await openZCode(page, { routes: ['key'], activeRoute: 'key', actions: ['history', 'revoke'] });
  const disclosure = page.locator('#te-sub-zai');
  const confirm = disclosure.getByRole('button', { name: 'Confirm local history access' });
  await expect(confirm).toHaveCount(0);
  await clickControl(page, disclosure.getByRole('button', { name: 'Also read local history…' }));
  expect(await page.evaluate(() => window.sent)).toEqual([{ action: 'manage', key: 'zai', value: 'history' }]);
  await expect(confirm).toHaveCount(0);
  expect(await receive({ id: 'zai', action: 'history' })).toBe(true);
  await expect(disclosure.getByText('Usage and the 7/30-day views')).toBeVisible();
  await expect(disclosure.getByText('~/.zcode/cli/db/db.sqlite')).toBeVisible();
  await clickControl(page, confirm);
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'zai', value: 'confirm-history' });
});

test('D771 b14-owner-11/12: Subscriptions asks for native state and lets a user dismiss and restore an unreadable tool', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 536, height: 448 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: {
      tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) },
      tePanelReady: { postMessage: raw => window.sent.push(JSON.parse(raw)) },
    } };
  });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  expect(await page.evaluate(() => window.sent)).toEqual([{ action: 'ready' }]);
  const reading = { id: 'codex', name: 'Codex', plan: 'Pro', status: 'reading', attached: true,
    routes: ['local'], location: 'Local runtime interface', last: '', actions: [] };
  const accounts = [reading, { ...reading, id: 'codex#runtime_rpc#2', tool: 'codex', plan: 'Team' },
    { ...reading, id: 'claude', name: 'Claude Code' }, { ...reading, id: 'gemini', name: 'Gemini CLI' }];
  const failed = { ...reading, id: 'cursor', name: 'Cursor', status: 'failed', actions: ['dismiss'] };
  const state = { version: 1, locale: 'zh-CN', theme: 'day', reduceMotion: true, appearance: 'system',
    motion: 'system', contrast: false, channel: 'stable', canUpdate: false, keySounds: false,
    haptics: true, selfTest: true, appVersion: '1.0.0-beta.2', subscriptionTools: accounts };
  const receive = value => page.evaluate(snapshot => window.modelPlanTEPanel.receive(snapshot), value);
  expect(await receive(state)).toBe(true);
  await expect(page.getByRole('heading', { name: '订阅', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '4 个订阅' })).toBeVisible();
  const d24 = await page.locator('.te-sub-manage-row').first().evaluate(row => {
    const frame = row.closest('[data-panel=subscriptions]').querySelector('.te-sub-frame').getBoundingClientRect();
    return [frame.width, frame.height, row.getBoundingClientRect().height,
      row.querySelector('.te-sub-status').getBoundingClientRect().left];
  });
  expect(d24).toEqual([512, 356, 48, 230]);
  expect(await receive({ ...state, subscriptionTools: [...accounts, failed] })).toBe(true);
  await page.getByRole('button', { name: /Cursor/ }).press('Enter');
  await page.getByRole('button', { name: '隐藏', exact: true }).press('Enter');
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'cursor', value: 'dismiss' });

  expect(await receive({ ...state, subscriptionTools: [...accounts, { ...failed, dismissed: true, actions: ['restore'] }] })).toBe(true);
  await expect(page.getByRole('heading', { name: '4 个订阅' })).toBeVisible();
  await page.getByText('已隐藏的订阅', { exact: true }).press('Enter');
  await page.getByRole('button', { name: '恢复', exact: true }).press('Enter');
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'cursor', value: 'restore' });
});

test('D772 ports D24’s layered window and selects a subscription from its whole row on pointer down', async ({ page }) => {
  await openZCode(page, { routes: ['local', 'key'], activeRoute: 'local', actions: ['key', 'revoke'] });
  const window = page.locator('[data-panel=subscriptions]');
  const boxes = await window.evaluate(panel => {
    const origin = panel.getBoundingClientRect();
    const box = selector => {
      const child = panel.querySelector(selector);
      if (!child) return null;
      const { x, y, width, height } = child.getBoundingClientRect();
      return [x - origin.x, y - origin.y, width, height];
    };
    return ['.te-sub-frame', '.te-sub-manage-screen', 'header [data-sub-action]', '.te-panel-close', '.te-sub-panel-note'].map(box);
  });
  expect(boxes.slice(0, 4)).toEqual([[12, 44, 512, 356], [16, 48, 504, 348], [360, 12, 76, 24], [444, 12, 76, 24]]);
  expect(boxes[4].slice(0, 2)).toEqual([20, 412]);

  const disclosure = page.locator('#te-sub-zai');
  await expect(disclosure).toBeVisible();
  const status = await page.locator('.te-sub-status').boundingBox();
  await page.mouse.move(status.x + status.width / 2, status.y + status.height / 2);
  await page.mouse.down();
  await expect(disclosure).toHaveCount(0);
  await page.mouse.up();
  expect(await page.evaluate(() => window.sent)).toEqual([]);

  await page.getByRole('button', { name: 'Add…' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Add a subscription' })).toBeVisible();
  await page.getByRole('button', { name: 'Back' }).press('Enter');
  await expect(page.getByRole('heading', { name: '1 subscription' })).toBeVisible();
});

// #2145: independent OpenCode permissions have distinct native confirmations.
test('OpenCode Go quota route permissions are individually actionable', async ({ page }) => {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  const snapshot = {
    version: 1, locale: 'en', theme: 'day', reduceMotion: true, appearance: 'system', motion: 'system', contrast: false,
    channel: 'stable', canUpdate: true, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
    subscriptionFocus: 'opencodego', subscriptionTools: [{ id: 'opencodego', tool: 'opencodego', name: 'OpenCode Go',
      plan: '', status: 'waiting', attached: true, routes: ['key'], location: '', last: '',
      routeFacts: ['Local history · Permission granted', 'OpenCode stored key · Permission undecided'],
      actions: ['key-consent', 'store-consent', 'store-decline', 'paths'] }],
  };
  const receive = payload => page.evaluate(value => window.modelPlanTEPanel.receive(value), payload);
  expect(await receive(snapshot)).toBe(true);
  await expect(page.getByText('Local history · Permission granted')).toBeVisible();
  await expect(page.getByText('OpenCode stored key · Permission undecided')).toBeVisible();
  await clickControl(page, page.getByRole('button', { name: 'Reading paths and Forget…' }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'opencodego', value: 'paths' });
  await clickControl(page, page.getByRole('button', { name: 'Read OpenCode stored key…' }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'opencodego', value: 'store-consent' });
  expect(await receive({ ...snapshot, subscriptionPending: { id: 'opencodego', action: 'store-consent' } })).toBe(true);
  await clickControl(page, page.getByRole('button', { name: 'Confirm stored key access' }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'opencodego', value: 'confirm-store-consent' });
});
