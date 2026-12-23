// SPDX-License-Identifier: MIT
// CKP-02 (#2512) through the normal bridge: with every subscription hidden the built TE page says so, is not taken for a
// first run, and its key asks native for the Subscriptions list, where hidden entries are restored.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sample, shell } from '../fixture.mjs';

const COPY = { en: 'All subscriptions are hidden', 'zh-CN': '订阅已全部隐藏' };

for (const [locale, title] of Object.entries(COPY)) for (const form of ['deck', 'glance']) for (const managed of [true, false]) {
  test(`all hidden (${locale}, ${form}, ${managed ? 'host with seen' : 'older host'}) leads to the Subscriptions list`, async ({ page }) => {
    await page.setViewportSize(form === 'glance' ? { width: 352, height: 396 } : { width: 580, height: 528 });
    await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
    await page.addInitScript(() => {
      window.sent = [];
      window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
    });
    await page.goto('/?skin=te&pageId=' + pageId + '&form=' + form);
    const send = commands();
    const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
    const data = sample();
    const verified = data.subscriptions.map(item => item.subscriptionRef);
    // A row without a verified ref is keyed by row and route, as members.ts numbers it.
    const hidden = data.projection.rows.flatMap(row => row.accounts.map(account =>
      verified.includes(account.subscriptionRef) ? account.subscriptionRef : `${row.id}#${account.route}`));
    expect(await receive('load', { appearance: { ...appearance, locale }, shell, hiddenMembers: hidden })).toBe(true);
    expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
    if (managed) expect(await receive('seen', { ids: verified })).toBe(true);
    // A connected tool is also reported as detected; it must not come back as a tool waiting for consent.
    expect(await receive('detected', { tools: [{ id: 'codex', name: 'Codex', detected: true }] })).toBe(true);
    expect(await receive('display', { data })).toBe(true);
    const state = page.locator('[data-role=te-all-hidden]');
    await expect(state).toHaveText(title);
    await expect(page.locator('.te-consent, .te-focused-consent, [data-act^="consent-settings:"]')).toHaveCount(0);
    await state.locator('xpath=..').locator('[data-act=subscriptions]').click();
    const actions = await page.evaluate(() => window.sent.filter(m => m.type === 'action' && /Settings/.test(m.action))
      .map(m => m.key === undefined ? m.action : m.action + ':' + m.key));
    expect(actions).toEqual(['openSettingsSubscriptions']);
  });
}

const MIXED = { en: 'No quota to show', 'zh-CN': '没有可显示的额度' };

for (const [locale, title] of Object.entries(MIXED)) for (const form of ['deck', 'glance']) {
  test(`some hidden (${locale}, ${form}): not called all hidden or a first run`, async ({ page }) => {
    await page.setViewportSize(form === 'glance' ? { width: 352, height: 396 } : { width: 580, height: 528 });
    await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
    await page.addInitScript(() => {
      window.sent = [];
      window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
    });
    for (const managed of [true, false]) for (const visible of ['failed', 'consent']) {
      const scene = `${visible} tool, ${managed ? 'host with seen' : 'older host'}`;
      await page.goto('/?skin=te&pageId=' + pageId + '&form=' + form);
      const send = commands();
      const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
      const data = sample();
      const codex = data.projection.rows[0], hidden = [data.subscriptions[0].subscriptionRef];
      data.projection.rows = [codex];
      // A failed reader has a row without an account; an undecided tool may only be in the detected list.
      if (visible === 'failed') data.projection.rows.push({ ...structuredClone(codex), id: 'claude', name: { en: 'Claude Code', zh: 'Claude Code' },
        state: 'failed', surfaces: ['menu', 'settings'], accounts: [] });
      const tools = [{ id: 'codex', name: 'Codex', detected: true }];
      if (visible === 'consent') tools.push({ id: 'claude', name: 'Claude Code', detected: true });
      expect(await receive('load', { appearance: { ...appearance, locale }, shell, hiddenMembers: hidden }), scene).toBe(true);
      expect(await receive('visibility', { visible: true, occluded: false, key: true }), scene).toBe(true);
      if (managed) expect(await receive('seen', { ids: hidden }), scene).toBe(true);
      expect(await receive('detected', { tools }), scene).toBe(true);
      expect(await receive('display', { data }), scene).toBe(true);
      const state = page.locator('[data-role=te-some-hidden]');
      await expect(state, scene).toHaveText(title);
      await expect(page.locator('[data-role=te-all-hidden]'), scene).toHaveCount(0);
      await expect(page.locator('.te-consent, .te-focused-consent, [data-act^="consent-settings:"]'), scene).toHaveCount(0);
      await state.locator('xpath=..').locator('[data-act=subscriptions]').click();
      const actions = await page.evaluate(() => window.sent.filter(m => m.type === 'action' && /Settings/.test(m.action))
        .map(m => m.key === undefined ? m.action : m.action + ':' + m.key));
      expect(actions, scene).toEqual(['openSettingsSubscriptions']);
    }
  });
}

for (const [locale, title] of Object.entries(COPY)) {
  test(`all hidden (${locale}): the Subscriptions panel shows Restore without opening or scrolling anything`, async ({ page }) => {
    await page.setViewportSize({ width: 536, height: 448 });
    await page.addInitScript(() => {
      window.sent = [];
      window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
    });
    await page.goto('/?skin=te&panel=subscriptions&pageId=' + pageId);
    await page.waitForFunction(() => !!window.modelPlanTEPanel);
    const snapshot = {
      version: 1, locale, theme: 'day', reduceMotion: false, appearance: 'system', motion: 'system', contrast: false,
      channel: 'stable', canUpdate: true, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
      subscriptionTools: [{ id: 'codex', name: 'Codex', plan: 'Pro', status: 'reading', attached: true, dismissed: true,
        routes: ['local'], location: '', last: '', actions: ['restore'] }],
    };
    expect(await page.evaluate(value => window.modelPlanTEPanel.receive(value), snapshot)).toBe(true);
    await expect(page.getByRole('heading', { name: title, exact: true })).toBeInViewport();
    const restore = page.locator('[data-sub-action=restore]');
    await expect(restore).toBeInViewport({ ratio: 1 });
    await restore.click();
    expect(await page.evaluate(() => window.sent.at(-1))).toEqual({ action: 'manage', key: 'codex', value: 'restore' });
  });
}
