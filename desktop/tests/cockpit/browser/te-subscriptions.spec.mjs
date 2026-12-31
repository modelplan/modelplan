// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { pageId } from '../fixture.mjs';
import { retryAnswers } from '../native-values.mjs';
import { readFileSync } from 'node:fs';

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
  await clickControl(page, page.getByRole('button', { name: 'Remove…', exact: true }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'codex', value: 'remove' });
  await expect(page.getByRole('button', { name: 'Confirm removal' })).toHaveCount(0);

  await clickControl(page, page.getByRole('button', { name: 'Add…' }));
  const back = page.getByRole('button', { name: 'Back' });
  await expect(back).toBeVisible();
  const box = await back.boundingBox();
  expect(box.width).toBeGreaterThanOrEqual(76);
  expect(box.height).toBeGreaterThanOrEqual(24);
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

const permissions = JSON.parse(readFileSync(new URL('../subscription-permission-cases.json', import.meta.url), 'utf8'));

for (const [locale, language] of [['en', 'en'], ['zh-CN', 'zh']]) {
  test(`#3831: permission notices fit their rows and a removed account can ask again (${locale})`, async ({ page }, info) => {
    await page.setViewportSize({ width: 536, height: 448 });
    await page.addInitScript(() => {
      window.sent = [];
      window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
    });
    await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
    const account = { id: 'codex', name: 'Codex', plan: '', last: '', location: '', detected: true, routes: ['local'] };
    const receive = (theme, subscriptionTools) => page.evaluate(state => window.modelPlanTEPanel.receive(state), {
      version: 1, locale, theme, reduceMotion: true, appearance: 'system', motion: 'system', contrast: false,
      channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3', subscriptionTools,
    });
    for (const theme of ['day', 'night']) {
      const neighbor = { ...account, id: 'cursor', name: 'Cursor', status: 'waiting', actions: ['allow'], attached: false };
      for (const state of permissions.filter(row => !['stopped', 'removed'].includes(row.id))) {
        const attached = !state.id.startsWith('allow-');
        const actions = /unknown|unchecked/.test(state.id) ? [] : attached ? ['revoke', 'remove'] : ['allow'];
        expect(await receive(theme, [{ ...account, attached, status: attached ? 'reading' : 'waiting',
          actions, notice: state[language], permissionNotice: true }, neighbor])).toBe(true);
        const notice = page.getByRole('status');
        await expect(notice).toHaveText(state[language]);
        await page.evaluate(() => document.fonts.ready);
        expect(await notice.evaluate(line => {
          const row = line.closest('.te-sub-manage-row').getBoundingClientRect();
          const box = line.getBoundingClientRect();
          const next = line.closest('.te-sub-manage-row').nextElementSibling.getBoundingClientRect();
          const button = line.parentElement.querySelector('.te-sub-row-action button');
          return box.bottom <= row.bottom && box.right <= row.right && line.scrollWidth <= line.clientWidth &&
            row.bottom <= next.top && (!button || box.top >= button.getBoundingClientRect().bottom);
        })).toBe(true);
        if (state.id.startsWith('allow-')) {
          await expect(page.locator('[data-sub-row=codex] .te-sub-row-action button')).toHaveCount(actions.length);
        }
        if (['stop-refused', 'stop-unknown', 'allow-failed', 'allow-unknown'].includes(state.id)) {
          await page.screenshot({ path: info.outputPath(`${state.id}-${language}-${theme}.png`) });
        }
      }
      for (const state of ['stopped', 'removed']) {
        const attached = state === 'stopped';
        expect(await receive(theme, [{ ...account, attached, status: attached ? 'stopped' : 'waiting',
          actions: attached ? ['allow', 'remove'] : ['allow'] }, neighbor])).toBe(true);
        const first = page.locator('[data-sub-row=codex]');
        await expect(first.locator('.te-sub-row-action button')).toBeVisible();
        await expect(page.locator('.te-sub-heading h2').first()).toHaveText(locale === 'en'
          ? (attached ? '1 subscription' : '0 subscriptions') : (attached ? '1 个订阅' : '0 个订阅'));
        if (attached) await expect(first.locator('.te-sub-status')).toHaveText(permissions.find(row => row.id === state)[language]);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: info.outputPath(`${state}-${language}-${theme}.png`) });
      }
    }
    expect(await receive('day', [{ ...account, attached: false, status: 'waiting', actions: ['allow'] }])).toBe(true);
    await clickControl(page, page.locator('[data-sub-action=add]'));
    await clickControl(page, page.locator('.te-sub-grid [data-sub-id=codex]'));
    expect(await page.evaluate(() => window.sent)).toHaveLength(0);
    await clickControl(page, page.locator('[data-sub-action=submit]'));
    expect(await page.evaluate(() => window.sent)).toEqual([{ action: 'manage', key: 'codex', value: 'allow' }]);
  });
}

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
  const mark = page.locator('.te-sub-summary .te-vendor').filter({ has: page.locator('img[src$="openai-white.svg"]') });
  await expect(mark).toHaveCSS('width', '16px');
  await expect(mark).toHaveCSS('height', '16px');
  // Half the source canvas carries the drawing. Measure the resulting span, independent of the transform syntax.
  await expect.poll(() => mark.locator('img').evaluate(node => node.getBoundingClientRect().width / 2)).toBeCloseTo(14.8, 0);
});

test('a dismissed mark fits on disclosure and stays fitted when the panel refreshes', async ({ page }) => {
  const tool = reviewTool('codex', { attached: false, dismissed: true, actions: ['restore'] });
  await openReview(page, 'en', [tool]);
  const disclosure = page.locator('details.te-sub-disclosure');
  const mark = disclosure.locator('.te-vendor img');
  await mark.evaluate(image => image.decode());
  await expect(disclosure).not.toHaveAttribute('open');
  await disclosure.locator('summary').click();
  const span = () => mark.evaluate(image => image.getBoundingClientRect().width / 2);
  await expect.poll(span).toBeCloseTo(14.8, 0);
  expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), reviewState('en', [tool]))).toBe(true);
  await expect(disclosure).toHaveAttribute('open', '');
  await expect.poll(span).toBeCloseTo(14.8, 0);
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

// #3344: the app writes the answer to Retry in one line under the row's state; no picture shows this line.
test('every short answer to Retry fits the state column in both languages', async ({ page }) => {
  const answers = retryAnswers.map(([en, zh]) => ({ en, 'zh-CN': zh }));
  // The digits differ in width: every digit takes each place of the time once.
  const times = [...'0123456789'].map(digit => `${digit}${digit}:${digit}${digit}`);
  await page.setViewportSize({ width: 536, height: 448 });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  const overflow = (locale, status, notice) => page.evaluate(([locale, status, notice]) => {
    const accepted = window.modelPlanTEPanel.receive({
      version: 1, locale, theme: 'day', reduceMotion: true, appearance: 'system', motion: 'system',
      contrast: false, channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
      subscriptionTools: [{ id: 'kiro', name: 'Kiro', plan: '', last: '', location: '', status, reason: status === 'failed' ? 'rpc_error' : 'not_signed_in',
        attached: true, routes: ['local'], actions: ['retry'], notice }],
    });
    const line = document.querySelector('.te-sub-status small[role=status]');
    const text = document.createRange();
    text.selectNodeContents(line);
    const column = line.closest('.te-sub-status').getBoundingClientRect();
    return { accepted, shown: line.textContent, lines: text.getClientRects().length,
      over: text.getBoundingClientRect().right - column.right };
  }, [locale, status, notice]);
  await overflow('en', 'failed', 'Offline');
  expect(await page.evaluate(async () => (await document.fonts.load("500 11px 'DM Sans'")).length)).toBeGreaterThan(0);
  for (const locale of ['en', 'zh-CN']) for (const status of ['failed', 'signed-out']) {
    for (const answer of answers) for (const time of answer[locale].includes('{at}') ? times : ['']) {
      const text = answer[locale].replace('{at}', time);
      const fit = await overflow(locale, status, text);
      expect(fit, `${locale} ${status} "${text}"`).toMatchObject({ accepted: true, shown: text, lines: 1 });
      expect(fit.over, `${locale} ${status} "${text}" past the column by`).toBeLessThanOrEqual(0);
    }
    // The long sentence of the native rows does not fit: this measurement can fail.
    const long = locale === 'en' ? 'Asked too recently; it will retry on its own at 14:06' : '没有读取：读取服务没有回应，请再试一次';
    expect((await overflow(locale, status, long)).over).toBeGreaterThan(0);
  }
});

// #3344: "Retries at" alone would say that waiting is enough, but a signed-out tool still needs its sign-in.
test('a signed-out row keeps the sign-in line above the answer to Retry, clear of the button and the next row', async ({ page }) => {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  const tool = (id, name, notice) => ({ id, name, plan: 'Pro', last: '', location: '', status: 'signed-out', reason: 'not_signed_in',
    attached: true, routes: ['local'], actions: ['retry', 'dismiss'], ...(notice ? { notice } : {}) });
  for (const theme of ['day', 'night']) for (const [locale, signIn, answer] of [
    ['en', 'Sign in from Terminal first', 'Retries at 14:06'], ['zh-CN', '先去终端登录', '14:06 自动重试'],
  ]) {
    expect(await page.evaluate(([locale, theme, subscriptionTools]) => window.modelPlanTEPanel.receive({
      version: 1, locale, theme, reduceMotion: true, appearance: 'system', motion: 'system',
      contrast: false, channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
      subscriptionTools,
    }), [locale, theme, [tool('kiro', 'Kiro', answer), tool('cursor', 'Cursor', answer), tool('copilot', 'GitHub Copilot')]])).toBe(true);
    await page.evaluate(() => document.fonts.ready);
    const rows = await page.locator('.te-sub-manage-row').evaluateAll(rows => rows.map(row => {
      const box = node => { const { left, right, top, bottom } = node.getBoundingClientRect(); return { left, right, top, bottom }; };
      const column = row.querySelector('.te-sub-status'), words = document.createRange();
      words.selectNodeContents(column.querySelector('span'));
      return { row: box(row), column: box(column), button: box(row.querySelector('.te-sub-row-action button')), words: box(words),
        lines: [...column.querySelectorAll('small')].map(line => {
          const text = document.createRange();
          text.selectNodeContents(line);
          return { text: line.textContent, rects: text.getClientRects().length, ...box(text) };
        }) };
    }));
    const where = `${theme} ${locale}`;
    expect(rows.map(row => row.lines.map(line => line.text)), where).toEqual([[signIn, answer], [signIn, answer], [signIn]]);
    rows.forEach((row, index) => {
      for (const line of row.lines) {
        expect(line.rects, `${where} "${line.text}" lines`).toBe(1);
        expect(line.right, `${where} "${line.text}" beside the button`).toBeLessThanOrEqual(row.button.left);
      }
      // The English sign-in line is 131 px wide and passes the column's end by 16 px with or without an answer, into the
      // free part before the button. The answer itself stays in the column and moves nothing sideways.
      expect(row.lines[0].right, `${where} the sign-in line stays where it was`).toBeCloseTo(rows[2].lines[0].right, 1);
      if (row.lines.length > 1) {
        expect(row.lines[1].right, `${where} the answer in its column`).toBeLessThanOrEqual(row.column.right);
        expect(row.lines[1].top, `${where} answer under the sign-in line`).toBeGreaterThanOrEqual(row.lines[0].bottom - 0.5);
      }
      expect(row.words.top, `${where} row ${index} above`).toBeGreaterThanOrEqual(row.row.top);
      expect(row.words.bottom, `${where} row ${index} below`).toBeLessThanOrEqual(row.row.bottom);
      if (rows[index + 1]) expect(row.words.bottom, `${where} next row`).toBeLessThanOrEqual(rows[index + 1].words.top);
    });
  }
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
  // The frozen prototype (te-windows-final, subsWin) puts the status column 8 px gap and 132/116 px columns from the right edge.
  expect(d24).toEqual([512, 356, 48, 252]);
  expect(await receive({ ...state, subscriptionTools: [...accounts, failed] })).toBe(true);
  await page.getByRole('button', { name: /Cursor/ }).press('Enter');
  await page.getByRole('button', { name: '隐藏', exact: true }).press('Enter');
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'cursor', value: 'dismiss' });

  expect(await receive({ ...state, subscriptionTools: [...accounts, { ...failed, dismissed: true, actions: ['restore'] }] })).toBe(true);
  // Prototype: a hidden subscription stays in the main list at its place, dimmed, with the state 已隐藏 · 已停止读取 and a 显示 key.
  await expect(page.getByRole('heading', { name: '5 个订阅' })).toBeVisible();
  await expect(page.locator('details')).toHaveCount(0);
  await expect(page.locator('[data-sub-row=cursor] .te-sub-status')).toContainText('已隐藏 · 已停止读取');
  await page.getByRole('button', { name: '显示 Cursor', exact: true }).press('Enter');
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

test('P2-43: subscription handles send row identities in order and alias opens native entry', async ({ page }) => {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  expect(await page.evaluate(() => window.modelPlanTEPanel.receive({
    version: 1, locale: 'en', theme: 'day', reduceMotion: true, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
    subscriptionTools: ['codex', 'claude'].map(id => ({
      id, name: id, plan: '', status: 'reading', attached: true, routes: [], location: '', last: '', actions: ['move', 'alias'],
    })),
  }))).toBe(true);
  await page.getByRole('button', { name: 'Reorder codex' }).press('ArrowDown');
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'move', key: 'codex', value: 'claude' });
  await page.locator('button[data-sub-action=expand][data-sub-id=codex]').press('Enter');
  await page.getByRole('button', { name: 'Edit alias…' }).press('Enter');
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'codex', value: 'alias' });
});

test('P2-43: the opened row keeps history, system permission and update as secondary actions without repeating the primary one', async ({ page }) => {
  await openZCode(page, { status: 'failed', reason: 'file_unreadable', routes: ['local'], activeRoute: 'local',
    actions: ['permissions', 'update', 'history', 'revoke', 'remove', 'dismiss'] });
  const disclosure = page.locator('#te-sub-zai');
  await expect(disclosure.getByRole('button', { name: 'Check for updates' })).toHaveCount(1);
  await expect(disclosure.getByRole('button', { name: 'Also read local history…' })).toHaveCount(1);
  await expect(disclosure.getByRole('button', { name: 'Open System Settings' })).toHaveCount(0);
  await clickControl(page, disclosure.getByRole('button', { name: 'Check for updates' }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'zai', value: 'update' });
});

test('P2-43: with a host-drawn frame the page is the black glass only, with the prototype row on one line', async ({ page }) => {
  await page.setViewportSize({ width: 512, height: 352 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&panel=subscriptions&chrome=host&pageId=' + pageId);
  await expect(page.locator('[data-panel=subscriptions]')).toHaveAttribute('data-chrome', 'host');
  await expect(page.locator('header, .te-sub-frame, .te-sub-panel-note')).toHaveCount(0);
  const tool = (id, name, extra = {}) => ({ id, name, plan: 'Pro', status: 'reading', attached: true, routes: ['local'], location: '',
    last: '', actions: ['move', 'dismiss', 'alias'], ...extra });
  const state = {
    version: 1, locale: 'en', theme: 'night', reduceMotion: true, appearance: 'system', motion: 'system', contrast: false,
    channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3', systemWindowControls: true,
    subscriptionTools: [tool('codex', 'Codex'), tool('claude', 'Claude Code'),
      tool('gemini', 'Gemini CLI', { attached: false, status: 'waiting', location: '~/.gemini', actions: ['allow'] })],
  };
  expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), state)).toBe(true);
  // No title, Add key, close key, plate or footer of its own.
  await expect(page.locator('header, h1, .te-sub-frame, .te-sub-panel-note, .te-panel-close')).toHaveCount(0);
  const screen = await page.locator('.te-sub-manage-screen').boundingBox();
  expect([screen.x, screen.y, screen.width, screen.height]).toEqual([0, 0, 512, 352]);
  // The host's Add key reaches the page through setAdding.
  expect(await page.evaluate(() => window.modelPlanTEPanel.setAdding(true))).toBe(true);
  await expect(page.getByRole('heading', { name: 'Add a subscription' })).toBeVisible();
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'adding', value: 'true' });
  expect(await page.evaluate(() => window.modelPlanTEPanel.setAdding(false))).toBe(true);
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'adding', value: 'false' });

  // Prototype row: 48 pt, grip x 10, checkbox x 26, mark x 46, name x 70, all on one line; the plan line leaves room to the next row.
  const geometry = await page.locator('[data-sub-row=codex]').evaluate(row => {
    const origin = row.getBoundingClientRect();
    const at = selector => { const r = row.querySelector(selector).getBoundingClientRect(); return [r.x - origin.x, r.y - origin.y, r.width, r.height]; };
    const name = at('.te-sub-name b'), plan = at('.te-sub-name small');
    return { height: origin.height, grip: at('.te-sub-grip'), check: at('.te-sub-check'), mark: at('.te-sub-mark'), name, plan };
  });
  expect(geometry.height).toBe(48);
  expect(geometry.grip.slice(0, 1)).toEqual([10]);
  expect(geometry.check.slice(0, 1)).toEqual([26]);
  expect(geometry.mark[0]).toBe(46);
  expect(geometry.name[0]).toBe(70);
  expect(Math.abs(geometry.name[1] - 9)).toBeLessThanOrEqual(0.5); // 16 + 14 pt of text centred in a 48 pt row with a 1 pt rule
  expect(48 - (geometry.plan[1] + geometry.plan[3])).toBeGreaterThanOrEqual(8);
  const middle = row => row[1] + row[3] / 2;
  for (const part of [geometry.grip, geometry.check, geometry.mark]) expect(Math.abs(middle(part) - 24)).toBeLessThanOrEqual(1);

  // The display checkbox hides the row through the same native request as the Hide key.
  await clickControl(page, page.getByRole('checkbox', { name: /Codex/ }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'codex', value: 'dismiss' });

  // The Add control of a found tool is a small key, not a box across its column.
  const add = await page.locator('[data-sub-row=gemini] .te-sub-outline').boundingBox();
  expect(add.width).toBeLessThan(80);
  expect(add.height).toBe(18);
  await clickControl(page, page.getByRole('button', { name: 'Add Gemini CLI' }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'adding', value: 'true' });
  await clickControl(page, page.getByRole('button', { name: /Agree and connect/ }));
  expect(await page.evaluate(() => window.sent.slice(-2))).toEqual([
    { action: 'manage', key: 'gemini', value: 'allow' },
    { action: 'adding', value: 'false' },
  ]);
});

test('P2-43: a hidden subscription stays in the list at its place, dimmed, unchecked, and keyboard and drag order include it', async ({ page }) => {
  await page.setViewportSize({ width: 512, height: 352 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  const tool = (id, name, extra = {}) => ({ id, name, plan: 'Pro', status: 'reading', attached: true, routes: ['local'], location: '',
    last: '', actions: ['move', 'dismiss', 'alias'], ...extra });
  const base = { version: 1, locale: 'en', theme: 'night', reduceMotion: true, appearance: 'system', motion: 'system', contrast: false,
    channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3', systemWindowControls: true };
  const receive = tools => page.evaluate(value => window.modelPlanTEPanel.receive(value), { ...base, subscriptionTools: tools });
  const ids = () => page.locator('[data-sub-row]').evaluateAll(rows => rows.map(row => row.dataset.subRow));
  const live = [tool('codex', 'Codex'), tool('claude', 'Claude Code'), tool('gemini', 'Gemini CLI')];
  expect(await receive(live)).toBe(true);
  expect(await ids()).toEqual(['codex', 'claude', 'gemini']);
  const box = await page.locator('[data-sub-row=claude]').boundingBox();

  // Unchecking asks native to hide it; the row stays under the pointer until native answers, and then stays at its index.
  await clickControl(page, page.getByRole('checkbox', { name: /Claude Code/ }));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'claude', value: 'dismiss' });
  expect(await ids()).toEqual(['codex', 'claude', 'gemini']);
  const hidden = [live[0], tool('claude', 'Claude Code', { dismissed: true, actions: ['move', 'alias', 'restore'] }), live[2]];
  expect(await receive(hidden)).toBe(true);
  expect(await ids()).toEqual(['codex', 'claude', 'gemini']);
  expect(await page.locator('[data-sub-row=claude]').boundingBox()).toEqual(box);
  await expect(page.locator('details')).toHaveCount(0);
  const check = page.getByRole('checkbox', { name: /Claude Code/ });
  await expect(check).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('[data-sub-row=claude] .te-sub-status')).toContainText('Hidden · reading paused');
  expect(await page.locator('[data-sub-row=claude] .te-sub-name b').evaluate(el => getComputedStyle(el).opacity)).toBe('0.4');
  expect(await page.locator('[data-sub-row=claude] .te-sub-mark').evaluate(el => getComputedStyle(el).opacity)).toBe('0.4');
  expect(await page.locator('[data-sub-row=codex] .te-sub-name b').evaluate(el => getComputedStyle(el).opacity)).toBe('1');
  await expect(page.getByRole('heading', { name: '3 subscriptions' })).toBeVisible();

  // Keyboard and drag order include the hidden row.
  await page.getByRole('button', { name: 'Reorder Codex' }).press('ArrowDown');
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'move', key: 'codex', value: 'claude' });
  await page.getByRole('button', { name: 'Reorder Gemini CLI' }).press('ArrowUp');
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'move', key: 'gemini', value: 'claude' });
  await page.locator('[data-sub-move=gemini]').dragTo(page.locator('[data-sub-row=claude]'));
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'move', key: 'gemini', value: 'claude' });

  // Checking again restores in place.
  await clickControl(page, check);
  expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'claude', value: 'restore' });
  expect(await receive(live)).toBe(true);
  expect(await ids()).toEqual(['codex', 'claude', 'gemini']);
  expect(await page.locator('[data-sub-row=claude]').boundingBox()).toEqual(box);
  await expect(page.getByRole('checkbox', { name: /Claude Code/ })).toHaveAttribute('aria-checked', 'true');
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

// PR #2413 design review, changes 1 to 3.
const reviewState = (locale, subscriptionTools) => ({
  version: 1, locale, theme: 'night', reduceMotion: true, appearance: 'system', motion: 'system', contrast: false, channel: 'stable',
  canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3', systemWindowControls: true, subscriptionTools,
});

async function openReview(page, locale, tools) {
  await page.setViewportSize({ width: 512, height: 352 });
  await page.goto('/?skin=te&panel=subscriptions&chrome=host&pageId=' + pageId);
  expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), reviewState(locale, tools))).toBe(true);
}

const reviewTool = (id, extra = {}) => ({ id, name: id, plan: '', status: 'reading', attached: true, routes: ['local'],
  location: '', last: '', actions: [], ...extra });

for (const [locale, word] of [['en', 'Reading'], ['zh-CN', '读取中']]) {
  test(`the reading state claims nothing about how old the figures are (${locale})`, async ({ page }) => {
    // Fresh, stale without a cause, and permitted but never read all arrive as "reading".
    await openReview(page, locale, [reviewTool('codex', { age: '2 min ago' }), reviewTool('claude', { age: '3d ago' }), reviewTool('kimi')]);
    await expect(page.locator('.te-sub-status')).toHaveText([`${word} · 2 min ago`, `${word} · 3d ago`, word]);
  });
}

for (const [locale, heading, keys] of [['en', 'Found on this Mac, not connected', ['Add codex', 'Add gemini']],
  ['zh-CN', '本机找到，还没接入', ['接入 codex', '接入 gemini']]]) {
  test(`with nothing connected the found tools are in view without scrolling (${locale})`, async ({ page }) => {
    await openReview(page, locale, ['codex', 'gemini'].map(id => reviewTool(id, { attached: false, status: 'waiting', actions: ['allow'] })));
    await expect(page.locator('.te-sub-empty')).toHaveCount(0);
    for (const target of [page.getByRole('heading', { name: heading }), ...keys.map(name => page.getByRole('button', { name }))]) {
      await expect(target).toBeInViewport({ ratio: 1 });
    }
    expect(await page.locator('.te-sub-manage-screen').evaluate(screen => screen.scrollTop)).toBe(0);
  });
}

for (const locale of ['en', 'zh-CN']) {
  for (const history of [false, true]) {
    test(`an opened row keeps its wrapped key lines apart (${locale}, history key ${history})`, async ({ page }) => {
      const actions = ['alias', ...history ? ['history'] : [], 'revoke', 'remove', 'paths', 'dismiss'];
      await openReview(page, locale, [reviewTool('codex', { actions })]);
      await page.locator('button[data-sub-action=expand]').press('Enter');
      const keys = page.locator('.te-sub-disclosure-actions button');
      await expect(keys).toHaveCount(actions.length);
      const boxes = await keys.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON()));
      const tops = [...new Set(boxes.map(box => box.top))].sort((a, b) => a - b);
      expect(tops.length).toBeGreaterThan(1);
      for (let line = 1; line < tops.length; line++) {
        const above = Math.max(...boxes.filter(box => box.top === tops[line - 1]).map(box => box.bottom));
        expect(tops[line] - above).toBeGreaterThanOrEqual(6);
      }
    });
  }
}

// PR #2413 second design review: the header tip is true only when a connected row can be clicked.
for (const [locale, count, tip] of [['en', ['0 subscriptions', '1 subscription'], 'Click a row for details'],
  ['zh-CN', ['0 个订阅', '1 个订阅'], '点一行看详情']]) {
  test(`the header offers row details only with a connected row (${locale})`, async ({ page }) => {
    const found = ['codex', 'gemini'].map(id => reviewTool(id, { attached: false, status: 'waiting', actions: ['allow'] }));
    await openReview(page, locale, found);
    const heading = page.locator('.te-sub-heading').first();
    await expect(heading.locator('h2')).toHaveText(count[0]);
    await expect(heading.locator('small')).toHaveText('');
    await expectCenteredHeadings(page, 2);
    expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value),
      reviewState(locale, [reviewTool('claude'), ...found]))).toBe(true);
    await expect(heading.locator('h2')).toHaveText(count[1]);
    await expect(heading.locator('small')).toHaveText(tip);
    await expectCenteredHeadings(page, 2);
  });
}

for (const [locale, add, pick, connect, route] of [
  ['en', 'Add a subscription', 'Pick a provider', 'Add ZCode', 'Choose how to read'],
  ['zh-CN', '接入新订阅', '选一家', '接入 ZCode', '选择读取方式'],
]) {
  test(`Add and connection headings center their titles and hints (${locale})`, async ({ page }) => {
    await openReview(page, locale, [reviewTool('zcode', {
      name: 'ZCode', attached: false, status: 'waiting', routes: ['local', 'key'], actions: ['allow', 'key'],
    })]);
    expect(await page.evaluate(() => window.modelPlanTEPanel.setAdding(true))).toBe(true);
    const heading = page.locator('.te-sub-heading');
    await expect(heading.locator('h2')).toHaveText(add);
    await expect(heading.locator('small')).toHaveText(pick);
    await expectCenteredHeadings(page, 1);
    await clickControl(page, page.locator('.te-sub-grid [data-sub-id=zcode]'));
    await expect(heading.locator('h2')).toHaveText(connect);
    await expect(heading.locator('small')).toHaveText(route);
    await expectCenteredHeadings(page, 1);
  });
}

async function expectCenteredHeadings(page, count) {
  const headings = page.locator('.te-sub-heading');
  await expect(headings).toHaveCount(count);
  const labels = await headings.evaluateAll(async rows => {
    await document.fonts.ready;
    return rows.flatMap(row => {
      const bounds = row.getBoundingClientRect();
      const middle = bounds.top + bounds.height / 2;
      const title = row.querySelector('h2').getBoundingClientRect();
      return Array.from(row.querySelectorAll('h2, small:not(:empty)'), label => {
        const text = label.getBoundingClientRect();
        return {
          name: label.textContent,
          offset: Math.abs(text.top + text.height / 2 - middle),
          fits: text.top >= bounds.top && text.bottom <= bounds.bottom && label.scrollWidth <= label.clientWidth,
          overlaps: label.matches('small') && text.left < title.right,
        };
      });
    });
  });
  for (const label of labels) {
    expect(label.offset, label.name).toBeLessThanOrEqual(1);
    expect(label.fits, label.name).toBe(true);
    expect(label.overlaps, label.name).toBe(false);
  }
}

// Merge of #2986 into this list: the refused-key step is the longest row key and must be read whole.
for (const [locale, label] of [['en', 'Replace or remove key…'], ['zh-CN', '更换或移除密钥…']]) {
  test(`the refused-key row key is not cut (${locale})`, async ({ page }) => {
    await openReview(page, locale, [reviewTool('codex', { status: 'failed', reason: 'saved_key_refused', keyRefused: true,
      routes: ['local', 'key'], actions: ['move', 'alias', 'key', 'paths', 'dismiss'] })]);
    const key = page.locator('.te-sub-row-action button');
    await expect(key).toHaveText(label);
    expect(await key.evaluate(node => [node.scrollWidth <= node.clientWidth, node.scrollHeight <= node.clientHeight]))
      .toEqual([true, true]);
  });
}

// #4292: two saved keys wait for the user. The row names that, never the Keychain, and its key opens the sheet at once.
for (const [locale, reason, label, step] of [
  ['en', 'Key save not confirmed', 'Remove saved keys…', 'Remove both keys in Settings, then paste your key again'],
  ['zh-CN', '密钥保存未确认', '移除已存密钥…', '在设置中移除两个密钥，再重新粘贴']]) {
  test(`an unconfirmed key save has its own reason and an uncut row key (${locale})`, async ({ page }) => {
    await page.addInitScript(() => {
      window.sent = [];
      window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
    });
    await openReview(page, locale, [reviewTool('zai', { status: 'failed', reason: 'key_save_unconfirmed', reasonLabel: reason,
      reasonClass: 'user_must_act', keyUnconfirmed: true, routes: ['key'], actions: ['move', 'alias', 'key', 'paths', 'dismiss'] })]);
    const status = page.locator('.te-sub-status');
    await expect(status).toContainText(reason);
    await expect(status).toContainText('?');
    await expect(status).not.toContainText(/Keychain|钥匙串/);
    const key = page.locator('.te-sub-row-action button');
    await expect(key).toHaveText(label);
    expect(await key.evaluate(node => [node.scrollWidth <= node.clientWidth, node.scrollHeight <= node.clientHeight]))
      .toEqual([true, true]);
    await key.press('Enter');
    expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'zai', value: 'key' });
    await page.locator('button[data-sub-action=expand]').press('Enter');
    await expect(page.locator('.te-sub-disclosure dl')).toContainText(reason);
  });
  for (const theme of ['day', 'night']) {
    test(`an unconfirmed key save is whole in the manager, closed and opened (${locale}, ${theme})`, async ({ page }) => {
      const tool = reviewTool('zai', { name: 'GLM Coding Plan', status: 'failed', reason: 'key_save_unconfirmed', reasonLabel: reason,
        reasonStep: step, reasonClass: 'user_must_act', keyUnconfirmed: true, savedInKeychain: true, routes: ['key'], activeRoute: 'key',
        last: 'Dec 30, 14:20', actions: ['move', 'alias', 'key', 'paths', 'remove', 'dismiss'] });
      await openReview(page, locale, []);
      for (const opened of [false, true]) {
        expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value),
          { ...reviewState(locale, [tool]), theme, ...(opened ? { subscriptionFocus: 'zai' } : {}) })).toBe(true);
        await expect(page.locator('.te-sub-manage-row')).toHaveAttribute('data-expanded', String(opened));
        await page.evaluate(() => document.fonts.ready);
        const seen = await page.evaluate(({ opened, reason }) => {
          const line = opened ? [...document.querySelectorAll('.te-sub-disclosure dl > div')]
            .find(node => node.querySelector('dd').textContent.trim() === reason) : null;
          const nodes = [document.querySelector('.te-sub-status > span'), document.querySelector('.te-sub-row-action button'),
            ...(line ? line.children : [])];
          const inside = nodes.every(node => {
            const range = document.createRange(); range.selectNodeContents(node);
            const text = range.getBoundingClientRect(), box = node.getBoundingClientRect();
            return node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight && box.width > 0 &&
              text.left >= box.left - 1 && text.right <= box.right + 1 && box.left >= 0 && box.top >= 0 &&
              box.right <= innerWidth && box.bottom <= innerHeight;
          });
          const boxes = [document.querySelector('.te-sub-name'), ...nodes].map(node => node.getBoundingClientRect());
          const apart = boxes.every((x, index) => boxes.slice(index + 1).every(y =>
            x.left >= y.right || y.left >= x.right || x.top >= y.bottom || y.top >= x.bottom));
          return { parts: nodes.length, inside, apart };
        }, { opened, reason });
        expect(seen).toEqual({ parts: opened ? 4 : 2, inside: true, apart: true });
      }
    });
  }
}

// Ruling on the design check at fa876a0d: the key that opens the removal sheet says more is to come.
for (const [locale, label] of [['en', 'Remove…'], ['zh-CN', '移除…']]) {
  test(`the row key that opens the removal sheet carries an ellipsis (${locale})`, async ({ page }) => {
    await openReview(page, locale, [reviewTool('codex', { actions: ['remove'] })]);
    await page.locator('button[data-sub-action=expand]').press('Enter');
    await expect(page.locator('.te-sub-disclosure-actions button[data-sub-action=remove]')).toHaveText(label);
  });
}

for (const [locale, hide, title, show] of [['en', 'Hide', 'Hidden subscriptions', 'Show gemini'],
  ['zh-CN', '隐藏', '已隐藏的订阅', '显示 gemini']]) {
  test(`a found, not connected row is hidden from its opened row and shown again (${locale})`, async ({ page }) => {
    const found = reviewTool('gemini', { attached: false, status: 'waiting', actions: ['allow', 'dismiss'] });
    await page.addInitScript(() => {
      window.sent = [];
      window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
    });
    await openReview(page, locale, [reviewTool('codex', { actions: ['dismiss'] }), found]);
    const row = page.locator('[data-sub-row=gemini]');
    await row.locator('button[data-sub-action=expand]').press('Enter');
    const key = page.locator('#te-sub-gemini .te-sub-disclosure-actions').getByRole('button', { name: hide, exact: true });
    await expect(key).toHaveClass('te-sub-outline');
    await key.press('Enter');
    expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'gemini', value: 'dismiss' });

    const receive = tool => page.evaluate(value => window.modelPlanTEPanel.receive(value),
      reviewState(locale, [reviewTool('codex', { actions: ['dismiss'] }), tool]));
    expect(await receive({ ...found, dismissed: true, actions: ['restore'] })).toBe(true);
    const hidden = page.locator('details');
    await expect(hidden.locator('summary')).toHaveText(title);
    await expect(hidden.locator('[data-sub-row=gemini]')).toHaveCount(1);
    await expect(row).toBeHidden();
    await hidden.locator('summary').click();
    await hidden.getByRole('button', { name: show, exact: true }).press('Enter');
    expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'gemini', value: 'restore' });
    expect(await receive(found)).toBe(true);
    await expect(page.locator('details')).toHaveCount(0);
    await expect(row.locator('button[data-sub-action=pick]')).toBeVisible();
  });
}

for (const [locale, key, add] of [['en', 'API key', 'Add deepseek'], ['zh-CN', 'API 密钥', '接入 deepseek']]) {
  test(`a detected tool that connects by API key is listed as found (${locale})`, async ({ page }) => {
    const keyOnly = (id, extra) => reviewTool(id, { attached: false, status: 'waiting', routes: ['key'], actions: ['key'], ...extra });
    await openReview(page, locale, [keyOnly('deepseek', { detected: true }), keyOnly('kimi')]);
    await expect(page.locator('[data-sub-row]')).toHaveCount(1);
    await expect(page.locator('[data-sub-row=deepseek] .te-sub-name small')).toContainText(key);
    await expect(page.getByRole('button', { name: add })).toBeVisible();
  });
}

for (const [locale, hidden, paused] of [['en', 'Hidden', 'Hidden · reading paused'], ['zh-CN', '已隐藏', '已隐藏 · 已停止读取']]) {
  test(`a dismissed row that is still read does not say reading is paused (${locale})`, async ({ page }) => {
    const dismissed = (id, extra) => reviewTool(id, { dismissed: true, actions: ['restore'], ...extra });
    await openReview(page, locale, [dismissed('codex', { hidden: false }), dismissed('claude')]);
    await expect(page.locator('[data-sub-row=codex] .te-sub-status')).toHaveText(hidden);
    await expect(page.locator('[data-sub-row=claude] .te-sub-status')).toHaveText(paused);
  });
}

for (const [locale, route, paused] of [['en', 'Local sign-in', 'Hidden · reading paused'], ['zh-CN', '本机登录', '已隐藏 · 已停止读取']]) {
  test(`found and hidden rows are read whole (${locale})`, async ({ page }) => {
    const found = (id, extra) => reviewTool(id, { attached: false, status: 'waiting', actions: ['allow'], ...extra });
    await openReview(page, locale, [
      found('codex', { localLocation: 'Codex local app server (account/rateLimits/read)' }),
      found('antigravity', { localLocation: 'Antigravity language server at 127.0.0.1 or the local Antigravity CLI' }),
      found('kimi', { dismissed: true, actions: ['restore'] })]);
    await page.locator('details > summary').click();
    const lines = page.locator('.te-sub-manage-row .te-sub-name small');
    await expect(lines).toHaveCount(3);
    for (const line of await lines.all()) await expect(line).toBeVisible();
    for (const line of await lines.all()) await expect(line).toContainText(route);
    const status = page.locator('[data-sub-row=kimi] .te-sub-status');
    await expect(status).toHaveText(paused);
    for (const box of [...await lines.all(), status]) {
      expect(await box.evaluate(node => [node, ...node.querySelectorAll('*')]
        .every(part => part.scrollWidth <= part.clientWidth || getComputedStyle(part).display === 'inline'))).toBe(true);
    }
    expect((await status.boundingBox()).height).toBeLessThan(20);
  });
}


// #3344: a held Retry keeps its tool's row while the app knows nothing else of it.
test('a row kept by a held Retry shows its name and what the press waits for, and no state or route', async ({ page }) => {
  await page.setViewportSize({ width: 536, height: 448 });
  await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
  const kept = { id: 'codex', tool: 'codex', name: 'Codex', plan: '', last: '', location: '', status: 'not-found', attached: true,
    routes: [], actions: [], held: true, notice: 'Not running; will send' };
  expect(await page.evaluate(row => window.modelPlanTEPanel.receive({
    version: 1, locale: 'en', theme: 'day', reduceMotion: true, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: false, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
    subscriptionTools: [row], subscriptionFocus: 'codex',
  }), kept)).toBe(true);
  const line = page.locator('[data-sub-row="codex"]');
  await expect(line.locator('.te-sub-name b')).toHaveText('Codex');
  await expect(line.locator('.te-sub-status')).toHaveText('Not running; will send');
  await expect(line.locator('.te-sub-status i')).toHaveCount(0);
  await expect(line).not.toContainText(/No local sign-in|No quota route/);
  await expect(line.locator('button')).toHaveCount(0);
  await expect(page.locator('.te-sub-disclosure')).toHaveCount(0);
  // The note keeps to the state column of the other rows.
  const fit = await line.locator('.te-sub-status').evaluate(column => {
    const range = document.createRange();
    range.selectNodeContents(column.querySelector('small'));
    return { lines: range.getClientRects().length, over: range.getBoundingClientRect().right - column.getBoundingClientRect().right };
  });
  expect(fit.lines).toBe(1);
  expect(fit.over).toBeLessThanOrEqual(0);
});
