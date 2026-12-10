// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, capture, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const now = new Date('2026-11-04T12:00:00Z');

function readings() {
  const data = sampleWithDetails();
  const ref = data.subscriptions[0].subscriptionRef;
  data.details.recentSessions = [{ sessionRef: '00000000000000a1', subscriptionRef: ref, source: 'codex', model: 'model-a',
    effort: 'medium', projectLabel: null, lastObservedAt: '2026-11-04T11:59:00Z', totalTokens: 1000 }];
  for (const [index, row] of data.projection.rows.entries()) {
    const stamp = '2026-11-04T11:55:00Z';
    row.expiresAt = null;
    row.state = 'fresh';
    for (const account of row.accounts) {
      account.observedAt = stamp;
      account.freshUntil = '2026-11-04T13:00:00Z';
      account.valueState = 'current';
      const seed = account.windows[0];
      account.windows = [
        { ...seed, id: 'five', role: 'session', durationSeconds: 18_000, label: { en: '5 hours', zh: '5时' } },
        { ...seed, id: 'week', role: 'weekly', durationSeconds: 604_800, label: { en: 'Week', zh: '周' } },
      ];
      for (const window of account.windows) {
        window.current = true;
        window.validUntil = account.freshUntil;
        window.resetsAt = account.freshUntil;
        window.remainingPercent = 79 - index * 19;
      }
    }
  }
  const codex = data.projection.rows[0].accounts[0];
  codex.windows.push({ ...codex.windows[0], id: 'extra', poolKey: 'models', remainingPercent: 0,
    label: { en: 'Extra model', zh: '专项型号' } });
  const gemini = data.projection.rows[3].accounts[0];
  gemini.windows = [{ ...gemini.windows[0], full: true, remainingPercent: 0 }];
  return data;
}

async function open(page, theme = 'day') {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, theme }, shell })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  return { receive, send };
}

for (const theme of ['day', 'night']) {
  test(`D700: GRIDALL and GRID22 at 1x (${theme})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, theme);
    expect(await receive('display', { data: readings() })).toBe(true);
    const deck = page.locator('[data-role=te-deck]');
    await expect(deck).toHaveAttribute('data-finish', theme === 'day' ? 'silver' : 'black');
    const geometry = await deck.evaluate(root => {
      const { left, top, width, height } = root.getBoundingClientRect();
      const boxes = [...root.querySelectorAll('[data-grid]')].map(node => {
        const rect = node.getBoundingClientRect();
        return [rect.left - left, rect.top - top, rect.right - left, rect.bottom - top];
      });
      const mark = root.querySelector('[data-role=wordmark]');
      const baseline = mark.ownerSVGElement.getBoundingClientRect().top + Number(mark.getAttribute('y'));
      return { width, height, boxes, wordmarkBottom: baseline - top };
    });
    expect([geometry.width, geometry.height]).toEqual([580, 528]);
    expect(geometry.boxes).toHaveLength(24);
    for (const edges of geometry.boxes) for (const edge of edges) expect(edge % 4).toBe(0);
    expect(geometry.wordmarkBottom).toBe(44);
    const bbox = async role => page.locator(`[data-role=${role}]`).boundingBox();
    const [all, alert, screen] = await Promise.all(['te-all', 'te-alert', 'te-screen'].map(bbox));
    expect(all.y).toBe(screen.y);
    expect(alert.y + alert.height).toBe(screen.y + screen.height);
    const dial = await bbox('te-dial');
    const labels = await deck.locator('[data-role=te-detent]').evaluateAll(nodes => Object.fromEntries(nodes.map(node => {
      const rect = node.getBoundingClientRect();
      return [node.textContent, [rect.x + rect.width / 2, rect.y + rect.height / 2]];
    })));
    expect(Object.keys(labels)).toEqual(['L', 'M', 'H', 'XH', 'MAX']);
    const cx = dial.x + dial.width / 2, cy = dial.y + dial.height / 2;
    for (const [x, y] of Object.values(labels)) expect(Math.abs(Math.hypot(x - cx, y - cy) - 51)).toBeLessThanOrEqual(0.5);
    for (const [left, right] of [['L', 'MAX'], ['M', 'XH']]) {
      expect(labels[left][0] + labels[right][0]).toBeCloseTo(2 * cx, 0);
      expect(labels[left][1]).toBeCloseTo(labels[right][1], 0);
    }
    await expect(deck).toContainText('Available: Codex, Claude Code, Cursor, Gemini CLI');
    await deck.screenshot({ path: testInfo.outputPath(`te-deck-${theme}-1x.png`), scale: 'css' });
  });
}

test('D700: an exhausted model-scoped window leaves the subscription available', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const [codex] = data.projection.rows;
  codex.accounts[0].lastFailure = null;
  data.projection.rows = [codex];
  expect(await receive('display', { data })).toBe(true);
  await expect(page.getByRole('heading', { name: 'Available: Codex' })).toBeVisible();
});

test('D700: a full window that allows overage leaves the subscription available', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const copilot = data.projection.rows[3];
  copilot.id = 'copilot';
  copilot.name.en = 'Copilot';
  copilot.accounts[0].lastFailure = null;
  data.projection.rows = [copilot];
  expect(await receive('display', { data })).toBe(true);
  await expect(page.getByRole('heading', { name: 'Available: Copilot' })).toBeVisible();
});

test('D692: a consent state shows no quota and clear erases the previous delivery', async ({ page }) => {
  const { receive, send } = await open(page);
  const data = capture();
  const pending = { ...data.projection.rows[0], id: 'test-consent', name: { en: 'Pending Test', zh: '待同意测试' },
    consent: 'unset', state: 'needs_consent', accounts: [], vendorKey: null };
  data.projection.rows = [pending, ...data.projection.rows];
  expect(await receive('display', { data })).toBe(true);
  const row = page.getByRole('row').filter({ hasText: 'Pending Test' });
  await expect(row).toContainText(/waiting for consent|等你同意/i);
  await expect(row.locator('[data-role=quota-value]')).toHaveCount(0);
  const raw = send('clear', { generation: '51', viewRevision: '5' });
  expect(await page.evaluate(value => window.modelPlanCockpit.clear(value), raw)).toBe(true);
  await expect(page.getByText('Pending Test')).toHaveCount(0);
});


test('D697: knob preview compares efforts without posting an intent', async ({ page }) => {
  const { receive } = await open(page);
  expect(await receive('display', { data: readings() })).toBe(true);
  const dial = page.locator('[data-role=te-dial]');
  await expect(dial).toBeEnabled();
  const before = await page.evaluate(() => window.sent.length);
  await dial.press('ArrowLeft');
  await expect(page.getByText(/Compare only, nothing changes/)).toBeVisible();
  await expect(page.getByText('Alpha · Low')).toBeVisible();
  await dial.press('Escape');
  await expect(page.getByText(/Compare only, nothing changes/)).toHaveCount(0);
  expect(await page.evaluate(() => window.sent.length)).toBe(before);
});
