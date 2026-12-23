// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

// Spec 1.3 (速览 352 × 396) and D695: the Glance form of the TE page (form=glance), drawn by the same renderer as the Deck.
const now = new Date('2026-11-04T12:00:00Z');
const unreadID = 'a'.repeat(32);

// The top key as the prototype draws it: mark first, then the word, nothing after it, margin on both sides.
function keyParts(key) {
  return key.evaluate(node => {
    const svgs = [...node.querySelectorAll('svg')], last = node.lastChild, box = node.getBoundingClientRect();
    const range = document.createRange(); range.selectNodeContents(node);
    const rects = [...range.getClientRects()].filter(rect => rect.width > 0);
    const left = svgs[0].getBoundingClientRect().left - box.left, right = box.right - Math.max(...rects.map(rect => rect.right));
    const style = getComputedStyle(node);
    return {
      type: `${style.fontSize} ${style.fontWeight} ${style.columnGap}`, lamp: getComputedStyle(node, '::after').content,
      first: node.firstChild.nodeName.toLowerCase(), last: last.nodeType === 3 ? 'text' : last.nodeName.toLowerCase(), marks: svgs.length,
      filled: [...svgs[0].querySelectorAll('rect[fill=currentColor]')].map(rect => ['x', 'y', 'width', 'height'].map(name => +rect.getAttribute(name))),
      fits: style.paddingLeft === '9px' && style.paddingRight === '9px' && left >= 9 && right >= 9 && Math.abs(left - right) <= 2 && new Set(rects.map(rect => Math.round(rect.top))).size <= 2 && node.scrollWidth <= node.clientWidth,
    };
  });
}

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
        { ...seed, id: 'five', role: 'session', durationSeconds: 18_000, label: { en: '5 hours', zh: '5 小时' } },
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
  data.projection.unread = { records: [{ id: unreadID, source: 'codex', subscriptionRef: ref,
    windowId: 'extra', severity: 'critical', expiresAt: codex.freshUntil }] };
  return data;
}


async function open(page, theme = 'day', locale = 'en', form = 'glance') {
  await page.setViewportSize({ width: 352, height: 396 });
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&form=' + form + '&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, theme, locale }, shell })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data: readings() })).toBe(true);
  return { receive, send };
}
const actions = page => page.evaluate(() => window.sent.filter(message => message.type === 'action').map(message => message.action));

test('D667: a visible non-key Deck reads the lamp from the engine display', async ({ page }) => {
  const { receive } = await open(page, 'day', 'en', 'deck');
  const key = page.locator('[data-role=te-alert]');
  const clearQuota = readings();
  clearQuota.projection.unread.records = [];
  expect(await receive('display', { data: clearQuota })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '0');
  expect(await receive('shell', { ...shell, attached: false })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: false })).toBe(true);
  expect(await receive('display', { data: readings() })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '1');
  expect(await receive('display', { data: clearQuota })).toBe(true);
  await expect(key).toHaveAttribute('data-unread', '0');
  expect(await actions(page)).toEqual([]);
});

test('Glance sends the displayed record IDs on the second Alerts press and waits for Go', async ({ page }) => {
  const { receive } = await open(page);
  const alerts = page.locator('[data-role=te-alert]');
  const acks = () => page.evaluate(() => window.sent.filter(message => message.action === 'unreadAck'));
  await expect(alerts).toHaveAttribute('data-unread', '1');
  await alerts.press('Enter');
  expect(await acks()).toHaveLength(0);
  await alerts.press('Enter');
  expect((await acks()).map(message => message.ids)).toEqual([[unreadID]]);
  await expect(alerts).toHaveAttribute('data-unread', '1');
  const read = readings();
  read.projection.unread.records = [];
  expect(await receive('display', { data: read })).toBe(true);
  await expect(alerts).toHaveAttribute('data-unread', '0');
});

test('F06: Glance Alerts follows the shared news clock for a published reset', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const id = 'glance-reset';
  data.details.resetEvents = [{ version: 1, id, provider: 'openai', rowId: 'codex', status: 'announced',
    publishedAt: '2026-11-04T11:00:00Z', expiresAt: '2026-11-05T11:00:00Z',
    source: { kind: 'publication', publicationId: '0123456789abcdef01234567' } }];
  const news = until => receive('news', { items: [{ id, status: 'announced', untilUnixMs: until }] });
  expect(await news(null)).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  await page.locator('[data-role=te-alert]').press('Enter');
  const reset = page.locator('[data-role=te-reminder-list] li[data-level=blue]');
  await expect(reset).toHaveCount(0);
  expect(await news(String(now.getTime() + 60_000))).toBe(true);
  await expect(reset).toContainText('Codex');
  expect(await news(null)).toBe(true);
  await expect(reset).toHaveCount(0);
});

test('D695: keys 1–4 select a subscription in Glance like on the Deck', async ({ page }) => {
  await open(page);
  await expect(page.locator('[data-role=te-subscription]')).toHaveCount(0);
  await expect(page.locator('[data-role=te-screen]')).toHaveCSS('height', '340px');
  const rows = page.locator('[data-role=glance-row-open]');
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toHaveCSS('height', '48px');
  await expect(rows.first().locator('.te-window-name')).toHaveText('5h');
  await expect(rows.first().locator('[data-role=glance-usage]')).toHaveText('No record');
  const messages = () => page.evaluate(() => window.sent.filter(message => message.type === 'action').map(({ action, key }) => ({ action, key })));
  const member = readings().subscriptions[0].subscriptionRef;
  const box = await rows.first().boundingBox();
  await page.mouse.click(box.x + 5, box.y + box.height / 2);
  await page.keyboard.press('1');
  await rows.first().focus();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(rows.first()).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await messages()).toEqual(Array.from({ length: 3 }, () => ({ action: 'glanceOpenMember', key: member })));
});

test('Signed Glance usage follows the host range and verified subscription binding', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const member = data.subscriptions[0].subscriptionRef;
  const sums = { inputTokens: null, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null, eligibleRequests: 0,
    observedRequests: 0, generationTps: null, cacheHitRatio: null };
  const bucket = (at, source, pricedTokens) => ({ at, source, pricedTokens, unpricedTokens: 0, estimatedUsd: pricedTokens / 1e6 });
  const blank = { entities: 0, top: [], totalObservedOutputTokens: 0 };
  const ranking = { attribution: 'source', measure: 'observed-output-tokens', recent7d: blank, recent30d: blank };
  data.history = {
    version: 1, coverage: 'local-history', dailyFrom: null, recordingSince: null, cycles: [], daily: [], hourly: [],
    sources: ['codex', 'claude'], tools: ranking, models: ranking, projects: { recent7d: [], recent30d: [] },
    subscriptions: [{ subscriptionRef: member, sources: [{ source: 'codex', bindingBasis: 'source-wide-current-binding', recent7d: sums, recent30d: sums }] }],
    cost: { basis: 'api-list-price', currency: 'USD', pricesAsOf: null, models: { today: [], recent7d: [], recent30d: [] }, hourly: [],
      daily: [bucket('2026-11-03', 'codex', 2_000_000), bucket('2026-11-04', 'codex', 1_000_000), bucket('2026-11-04', 'claude', 9_000_000)] },
  };
  expect(await receive('display', { data })).toBe(true);
  const title = page.locator('[data-role=glance-range]');
  const usage = page.locator('[data-role=glance-usage]');
  expect(await receive('shell', { ...shell, range: 'today', scope: member })).toBe(true);
  await expect(title).toHaveText('Usage · Today');
  await expect(usage).toHaveCount(4);
  await expect(usage.first()).toHaveText(/1 M≈\$1/);
  await expect(usage.nth(1)).toHaveText('No record');
  expect(await receive('shell', { ...shell, range: '7d', scope: member })).toBe(true);
  await expect(title).toHaveText(/Usage · 7/);
  await expect(usage.first()).toHaveText(/3 M≈\$3/);

  data.history.subscriptions[0].usage = {
    today: { state: 'measured', tokens: 0, unit: 'total' },
    recent7d: { state: 'measured', tokens: 42_000, unit: 'total', estimatedUsd: 2 },
    recent30d: { state: 'not-reported', tokens: 0, unit: 'total' },
  };
  expect(await receive('display', { data })).toBe(true);
  await expect(usage.first()).toHaveText(/42 K≈\$2/);
  expect(await receive('shell', { ...shell, range: 'today', scope: member })).toBe(true);
  await expect(usage.first()).toHaveText('0');
  expect(await receive('shell', { ...shell, range: '30d', scope: member })).toBe(true);
  await expect(usage.first()).toHaveText('No record');
  expect(await receive('shell', { ...shell, range: '7d', scope: member })).toBe(true);
  data.history.subscriptions = [];
  expect(await receive('display', { data })).toBe(true);
  await expect(usage.first()).toHaveText('No record');
});

for (const theme of ['day', 'night']) {
  test(`Glance draws the ringed logo from the library (${theme})`, async ({ page }) => {
    await open(page, theme);
    const header = await page.locator('[data-form=glance]').evaluate(root => {
      const logo = getComputedStyle(root.querySelector('.te-brand'));
      return {
        image: logo.backgroundImage,
        mask: logo.maskImage,
      };
    });
    expect(header.image).toContain(`/assets/te/logo/ring-${theme === 'day' ? 'silver' : 'black'}-ink-24.svg`);
    expect(header.mask).toBe('none');
  });

  test(`the Glance page takes the finish of a later appearance message, not only of its load (${theme})`, async ({ page }) => {
    const other = theme === 'day' ? 'night' : 'day';
    const { receive } = await open(page, other);
    const glance = page.locator('[data-role=te-deck][data-form=glance]');
    const paint = () => glance.evaluate(root => ({
      finish: root.dataset.finish,
      logo: getComputedStyle(root.querySelector('.te-brand')).backgroundImage,
      wordmark: getComputedStyle(root.querySelector('[data-role=wordmark]')).fill,
    }));
    const before = await paint();
    expect(before.finish).toBe(other === 'day' ? 'silver' : 'black');
    expect(await receive('appearance', { ...appearance, theme })).toBe(true);
    await expect(glance).toHaveAttribute('data-finish', theme === 'day' ? 'silver' : 'black');
    const after = await paint();
    expect(after.logo).toContain(`/assets/te/logo/ring-${theme === 'day' ? 'silver' : 'black'}-ink-24.svg`);
    expect(after.logo).not.toBe(before.logo);
    expect(after.wordmark).not.toBe(before.wordmark);
  });

  test(`D695 spec 1.3: the Glance form sits on the 4 pt grid at 352 × 396 (${theme})`, async ({ page }, testInfo) => {
    await open(page, theme);
    const glance = page.locator('[data-role=te-deck]');
    await expect(glance).toHaveAttribute('data-form', 'glance');
    await expect(glance).toHaveAttribute('data-finish', theme === 'day' ? 'silver' : 'black');
    const title = glance.locator('.te-screen-title > b');
    await expect(title).toHaveCSS('font-size', '14px');
    await expect(title).toHaveCSS('font-weight', '700');
    const layout = await glance.evaluate(root => {
      const origin = root.getBoundingClientRect();
      const box = node => { const r = node.getBoundingClientRect(); return [r.left - origin.left, r.top - origin.top, r.right - origin.left, r.bottom - origin.top]; };
      const shown = [...root.querySelectorAll('[data-grid]')].filter(node => node.getClientRects().length);
      const mark = root.querySelector('[data-role=wordmark]');
      return {
        size: [origin.width, origin.height], grid: shown.map(box),
        roles: Object.fromEntries(['te-alert', 'te-expand', 'te-screen'].map(role => [role, box(root.querySelector(`[data-role=${role}]`))])),
        brand: box(root.querySelector('.te-brand')),
        keys: [...root.querySelectorAll('[data-role=te-subscription]')].map(box),
        baseline: mark.ownerSVGElement.getBoundingClientRect().top + Number(mark.getAttribute('y')) - origin.top,
        hidden: ['te-close', 'te-all', 'te-next', 'te-dial', 'te-dot', 'te-range-key', 'te-page-key', 'te-model-key']
          .filter(role => [...root.querySelectorAll(`[data-role=${role}]`)].some(node => node.getClientRects().length)),
      };
    });
    expect(layout.size).toEqual([352, 396]);
    for (const edges of layout.grid) for (const edge of edges) expect(edge % 4).toBe(0);
    expect(layout.brand).toEqual([12, 12, 36, 36]);
    expect(layout.baseline).toBe(32);
    expect(layout.roles['te-alert']).toEqual([180, 12, 256, 36]);
    expect(layout.roles['te-expand']).toEqual([264, 12, 340, 36]);
    expect(layout.roles['te-screen']).toEqual([12, 44, 340, 384]);
    expect(layout.keys).toEqual([]);
    expect(layout.hidden).toEqual([]);
    // One line per subscription, its tightest window only (prototype compactSVG).
    const rows = page.locator('.te-glance-row');
    await expect(rows).toHaveCount(4);
    for (const row of await rows.all()) await expect(row.locator('[data-role=quota-value]')).toHaveCount(1);
    // Must-check §2: nothing is cut off. The window column reads 5h, never "5 ho…".
    expect(await page.locator('.te-glance-row .te-window-name').allInnerTexts()).toEqual(['5h', '5h', '5h', '5h']);
    expect(await page.locator('.te-glance-row .te-window-name').evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth))).toBe(true);
    await expect(page.locator('[data-role=glance-conclusion]')).toHaveAccessibleName(/^Gemini CLI back within quota /);
    const tape = page.locator('[data-role=quota-tape]');
    await expect(tape.locator('[data-role=tape-lane]')).toHaveCount(4);
    await expect(tape.locator('.te-tape-now')).toBeVisible();
    await expect(tape.locator('button, [tabindex]')).toHaveCount(0);
    await page.keyboard.press('ArrowRight');
    await expect(tape.locator('[data-role=tape-lane]')).toHaveCount(4);
    expect(await actions(page)).toEqual([]);
    const screen = await page.locator('[data-role=te-screen]').boundingBox();
    const lastLane = await tape.locator('[data-role=tape-lane]').last().boundingBox();
    expect(lastLane.y + lastLane.height).toBeLessThanOrEqual(screen.y + screen.height - 4);
    // Design review #1716 r3: a window at its limit that may run over (AUD-07) reads 0%, with "Overage · resets in 1h" below.
    await expect(page.locator('.te-glance-row').nth(3).locator('[data-role=reading-number]')).toHaveText('0%');
    await expect(page.locator('.te-glance-row').nth(3).locator('.te-value > small')).toHaveText('Overage · resets in 1h');
    await glance.evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished)));
    await page.screenshot({ path: testInfo.outputPath(`te-glance-${theme === 'day' ? 'silver' : 'black'}-1x.png`), scale: 'css' });
  });
}

// D695's test title is retained for the decision-test gate; #2232 changes its wording expectation.
test('D695: 展开 keeps its word but swaps its mark when the Deck is open elsewhere, and both ask the host for the Deck', async ({ page }, testInfo) => {
  const { receive } = await open(page);
  const expand = page.locator('[data-role=te-expand]');
  await expect(expand).toHaveText('Expand');
  // Prototype key: the mark first (a window with a small filled window inside), then the word, no trailing arrow.
  expect(await keyParts(expand)).toEqual({ type: '11px 500 3px', lamp: 'none', first: 'svg', last: 'text', marks: 1, filled: [[2.8, 3.8, 5, 4]], fits: true });
  await expect(expand).toHaveAccessibleName('Expand to the Deck (⌘↩)');
  expect(await receive('glance', { offersDeck: true })).toBe(true);
  await expect(expand).toHaveText('Deck');
  await expect(expand).toHaveAccessibleName('Deck — bring the Deck forward (⌘↩)');
  expect(await keyParts(expand)).toEqual({ type: '11px 500 3px', lamp: 'none', first: 'svg', last: 'text', marks: 1, filled: [[1, 2, 12, 2.6]], fits: true });
  expect(await receive('glance', { offersDeck: 'yes' })).toBe(false);
  await page.screenshot({ path: testInfo.outputPath('te-glance-silver-to-deck-1x.png'), scale: 'css' });
  await expand.click();
  await page.locator('[data-role=te-deck]').press('Meta+Enter');
  expect(await actions(page)).toEqual(['glanceToDeck', 'glanceToDeck']);
});

test('D695: Esc closes a layer first and only then asks to close Glance; ⌘W closes it; Deck-only keys do nothing', async ({ page }) => {
  await open(page);
  const glance = page.locator('[data-role=te-deck]');
  await page.locator('[data-role=te-alert]').click();
  await expect(page.locator('[data-role=te-alert]')).toHaveAttribute('aria-pressed', 'true');
  await glance.press('Escape');
  await expect(page.locator('[data-role=te-alert]')).toHaveAttribute('aria-pressed', 'false');
  expect(await actions(page)).toEqual([]);
  await glance.press('Escape');
  for (const key of ['t', 'q', 'w', 'e']) await glance.press(key);
  await glance.press('Meta+w');
  expect(await actions(page)).toEqual(['glanceEscape', 'glanceDismiss']);
});

test('D695: Chinese Glance fits 展开 and 5时 without cutting (silver and black)', async ({ page }, testInfo) => {
  for (const theme of ['day', 'night']) {
    await page.setViewportSize({ width: 352, height: 396 });
    await page.clock.setFixedTime(now);
    await page.addInitScript(() => {
      window.sent = [];
      window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
    });
    await page.goto('/?skin=te&form=glance&pageId=' + pageId);
    const send = commands();
    const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
    expect(await receive('load', { appearance: { ...appearance, theme, locale: 'zh-CN' }, shell })).toBe(true);
    expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
    expect(await receive('display', { data: readings() })).toBe(true);
    expect(await receive('glance', { offersDeck: true })).toBe(true);
    const expand = page.locator('[data-role=te-expand]');
    await expect(expand).toHaveText('到面板');
    await expect(expand).toHaveAccessibleName('到面板，切换到完整面板（⌘↩）');
    expect(await keyParts(expand)).toEqual({ type: '11px 500 3px', lamp: 'none', first: 'svg', last: 'text', marks: 1, filled: [[1, 2, 12, 2.6]], fits: true });
    await receive('glance', { offersDeck: false });
    await expect(expand).toHaveText('展开');
    expect(await keyParts(expand)).toEqual({ type: '11px 500 3px', lamp: 'none', first: 'svg', last: 'text', marks: 1, filled: [[2.8, 3.8, 5, 4]], fits: true });
    await page.screenshot({ path: testInfo.outputPath(`te-glance-${theme === 'day' ? 'silver' : 'black'}-zh-expand-1x.png`), scale: 'css' });
    await receive('glance', { offersDeck: true });
    // One line, not cut: the key's text sits on a single line box.
    expect(await expand.evaluate(node => {
      const range = document.createRange(); range.selectNode(node.lastChild);
      return new Set([...range.getClientRects()].filter(rect => rect.width > 0).map(rect => Math.round(rect.top))).size === 1 && node.scrollWidth <= node.clientWidth;
    })).toBe(true);
    expect(await page.locator('.te-glance-row .te-window-name').allInnerTexts()).toEqual(['5时', '5时', '5时', '5时']);
    const line = page.locator('[data-role=glance-conclusion]');
    expect(await line.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().height <= 24)).toBe(true);
    await expect(line).toHaveAccessibleName(/^Gemini CLI .+ 回到额度内（现在按量）$/);
    await expect(page.locator('.te-glance-row').nth(3).locator('.te-value > small')).toHaveText('超额按量 · 1时后恢复');
    await page.screenshot({ path: testInfo.outputPath(`te-glance-${theme === 'day' ? 'silver' : 'black'}-zh-to-deck-1x.png`), scale: 'css' });
  }
});

test('Design review #1716 r2: the cell bar follows the actual remaining amount; at 100% all 12 cells light and the needle stays', async ({ page }, testInfo) => {
  const { receive } = await open(page);
  const data = readings();
  const gemini = data.projection.rows[3].accounts[0];
  gemini.windows = [{ ...gemini.windows[0], full: false, remainingPercent: 100 }];
  const claude = data.projection.rows[1].accounts[0];
  claude.windows = claude.windows.map(window => ({ ...window, full: true, remainingPercent: 30 }));
  expect(await receive('display', { data })).toBe(true);
  const row = index => page.locator('.te-glance-row').nth(index);
  await expect(row(3).locator('[data-role=reading-number]')).toHaveText('100%');
  await expect(row(3).locator('.te-bar .lit')).toHaveCount(12);
  await expect(row(3).locator('.te-bar .needle')).toHaveCount(1);
  // A window the engine calls full (it may run over) but with 30% left reads and draws 30%: 4 of 12 cells.
  await expect(row(1).locator('[data-role=reading-number]')).toHaveText('30%');
  await expect(row(1).locator('.te-bar .lit')).toHaveCount(4);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished)));
  await page.screenshot({ path: testInfo.outputPath('te-glance-silver-100-1x.png'), scale: 'css' });
});

test('A Glance lane at its limit stays usable on overage', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  data.projection.rows = [data.projection.rows[3], data.projection.rows[0]];
  expect(await receive('display', { data })).toBe(true);
  const lane = page.locator('[data-role=tape-lane][aria-label="Gemini CLI"]');
  await expect(lane.locator('.te-tape-metered').first()).toBeVisible();
  await expect(lane.locator('.te-tape-empty-rail')).toHaveCount(0);
});

test('Codex review #1716: the Glance strip lets an exhausted hard limit win over an overage-enabled window', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const gemini = data.projection.rows[3].accounts[0];
  const seed = gemini.windows[0];
  gemini.windows = [{ ...seed, id: 'five', full: true, remainingPercent: 0 },
    { ...seed, id: 'week', role: 'weekly', durationSeconds: 604_800, label: { en: 'Week', zh: '周' }, full: false, remainingPercent: 0 }];
  data.projection.rows = [data.projection.rows[0], data.projection.rows[3]];
  expect(await receive('display', { data })).toBe(true);
  const lane = page.locator('[data-role=tape-lane][aria-label="Gemini CLI"]');
  await expect(lane.locator('.te-tape-empty-rail').first()).toBeVisible();
  await expect(lane.locator('.te-tape-available').first()).toBeVisible();
});

test('D757: Glance announces a known five-hour reset without a run-out forecast', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const row = data.projection.rows[0];
  const account = row.accounts[0];
  const [session, week] = account.windows;
  Object.assign(session, { remainingPercent: 50, resetsAt: '2026-11-04T13:00:00Z' });
  week.resetsAt = '2026-11-04T15:00:00Z';
  account.windows = [session];
  data.projection.rows = [row];
  data.details.forecasts = [];
  data.details.resetEvents = [];

  const markers = page.locator('[data-role=tape-lane][aria-label=Codex] .te-tape-reset');
  const conclusion = page.locator('[data-role=glance-conclusion]');
  expect(await receive('display', { data })).toBe(true);
  await expect(markers).toHaveCount(1);
  await expect(markers.first()).toBeVisible();
  await expect(conclusion).toHaveAccessibleName('No known change in 7 days');

  account.windows.push(week);
  expect(await receive('display', { data })).toBe(true);
  await expect(markers).toHaveCount(2);
  await expect(conclusion).toHaveAccessibleName('No known change in 7 days');

  const reset = session.resetsAt;
  const clock = await page.evaluate(at => new Date(at).toLocaleTimeString('en', {
    hour: '2-digit', minute: '2-digit', hour12: false,
  }), reset);
  const announcement = {
    version: 1, id: 'published-five-hour-reset', rowId: 'codex', provider: 'openai', status: 'announced',
    publishedAt: '2026-11-04T11:00:00Z', expiresAt: '2026-11-05T11:00:00Z',
    schedule: { from: reset, through: reset, precision: 'deadline' },
    source: { kind: 'publication', publicationId: '0123456789abcdef01234567' },
  };
  data.details.resetEvents = [announcement];
  expect(await receive('display', { data })).toBe(true);
  // The bracket carries the confirmation status, so it stays in the visible line.
  await expect(conclusion).toHaveAccessibleName(`Codex announced reset ${clock} (unconfirmed)`);
  await expect(conclusion.locator('span[data-estimate]')).toHaveAttribute('title', `announced reset ${clock} (unconfirmed)`);

  data.details.resetEvents = [{ ...announcement, status: 'confirmed' }];
  expect(await receive('display', { data })).toBe(true);
  await expect(conclusion).toHaveAccessibleName(`Codex extra reset ${clock} (confirmed)`);
});

test('D757: the Glance conclusion waits for all currently exhausted windows', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const row = data.projection.rows[0];
  const account = row.accounts[0];
  const first = '2026-11-04T13:00:00Z', last = '2026-11-04T15:00:00Z';
  account.windows = [
    { ...account.windows[0], full: false, remainingPercent: 0, resetsAt: first },
    { ...account.windows[1], full: false, remainingPercent: 0, resetsAt: last },
  ];
  data.projection.rows = [row];
  expect(await receive('display', { data })).toBe(true);
  const clock = await page.evaluate(at => new Date(at).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hour12: false }), last);
  const conclusion = page.locator('[data-role=glance-conclusion]');
  await expect(conclusion).toHaveText('Nothing available now · earliest: Codex back ' + clock);
  account.windows[1].resetsAt = null;
  expect(await receive('display', { data })).toBe(true);
  await expect(conclusion).toHaveText('Nothing available now · return time unknown');
});

test('Glance recovery follows overlapping hard-limit forecasts and preserves gaps', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const row = data.projection.rows[0];
  const account = row.accounts[0];
  const first = '2026-11-04T13:00:00Z', last = '2026-11-04T15:00:00Z';
  const [session, week] = account.windows;
  Object.assign(session, { remainingPercent: 0, resetsAt: first });
  week.resetsAt = last;
  data.projection.rows = [row];
  const forecast = { source: row.id, subscriptionRef: account.subscriptionRef, windowId: week.id,
    runsOutAt: '2026-11-04T12:30:00Z', pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt };
  data.details.forecasts = [forecast];
  const conclusion = page.locator('[data-role=glance-conclusion]');
  const expectRecovery = async at => {
    expect(await receive('display', { data })).toBe(true);
    const clock = await page.evaluate(value => new Date(value).toLocaleTimeString('en', {
      hour: '2-digit', minute: '2-digit', hour12: false,
    }), at);
    await expect(conclusion).toHaveText('Nothing available now · earliest: Codex back ' + clock);
  };
  await expectRecovery(last);
  forecast.runsOutAt = first;
  await expectRecovery(last);
  forecast.runsOutAt = '2026-11-04T13:30:00Z';
  await expectRecovery(first);
  week.resetsAt = null;
  await expectRecovery(first);
  // D26 §7.4 (P2-28): a run-out with no known reset is not trusted, so it cannot keep the subscription blocked.
  forecast.runsOutAt = '2026-11-04T12:30:00Z';
  await expectRecovery(first);
});

test('P2-28: Glance announces a run-out only before a known reset', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const row = data.projection.rows[0];
  const account = row.accounts[0];
  const week = account.windows[1];
  week.resetsAt = '2026-11-04T15:00:00Z';
  data.projection.rows = [row];
  const runsOutAt = '2026-11-04T12:30:00Z';
  data.details.forecasts = [{ source: row.id, subscriptionRef: account.subscriptionRef, windowId: week.id,
    runsOutAt, pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
  expect(await receive('display', { data })).toBe(true);
  const clock = await page.evaluate(at => new Date(at).toLocaleTimeString('en', {
    hour: '2-digit', minute: '2-digit', hour12: false,
  }), runsOutAt);
  const conclusion = page.locator('[data-role=glance-conclusion]');
  // Too long with its bracket: the quota name stays, and the pace moves to the title.
  await expect(conclusion.locator('[data-estimate=true]')).toHaveText(`weekly runs out ~${clock}`);
  await expect(conclusion.locator('[data-estimate=true]')).toHaveAttribute('title', `weekly runs out ~${clock} (at current pace)`);
  week.resetsAt = null;
  expect(await receive('display', { data })).toBe(true);
  await expect(conclusion).not.toContainText('runs out');
  await expect(conclusion).toHaveText('No known change in 7 days');
  week.resetsAt = '2026-11-04T12:15:00Z';
  expect(await receive('display', { data })).toBe(true);
  await expect(conclusion).toHaveText('No known change in 7 days');
});

test('D895 x51: Glance names the local day of a forecast and reset', async ({ browser }, testInfo) => {
  const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL, timezoneId: 'UTC' });
  try {
    const { receive } = await open(page, 'day', 'zh-CN');
    const data = readings();
    const [row] = data.projection.rows;
    data.projection.rows = [row];
    const [account] = row.accounts;
    account.windows = [account.windows[1]];
    const [week] = account.windows;
    week.resetsAt = '2026-11-06T04:08:00Z';
    data.details.forecasts = [{ source: row.id, subscriptionRef: account.subscriptionRef, windowId: week.id,
      runsOutAt: '2026-11-05T04:07:00Z', pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
    expect(await receive('display', { data })).toBe(true);
    const conclusion = page.locator('[data-role=glance-conclusion]');
    await expect(conclusion.locator('[data-estimate=true]')).toContainText('约 周四 04:00 用完');
    data.details.forecasts = [];
    week.remainingPercent = 0;
    expect(await receive('display', { data })).toBe(true);
    await expect(conclusion).toHaveText('现在都用不了 · 最早 Codex 周五 04:08 恢复');
  } finally {
    await page.close();
  }
});

test('Codex review #1716: Glance reads the plan-wide window, never a model-scoped one in its place', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  const codex = data.projection.rows[0].accounts[0];
  const seed = codex.windows[0];
  codex.windows = [
    { ...seed, id: 'month', role: 'monthly', durationSeconds: 2_592_000, label: { en: 'Month', zh: '月' }, remainingPercent: 60 },
    { ...seed, id: 'scoped', poolKey: 'models', durationSeconds: 18_000, label: { en: 'Extra model', zh: '专项型号' }, remainingPercent: 0 },
  ];
  expect(await receive('display', { data })).toBe(true);
  const row = page.locator('.te-glance-row').first();
  await expect(row.locator('.te-window-name')).toHaveText('30d');
  await expect(row.locator('[data-role=reading-number]')).toHaveText('60%');
});

for (const theme of ['day', 'night']) {
  test(`D695: Glance title pages six subscriptions by pointer and keyboard (${theme})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, theme, 'zh-CN');
    const data = readings();
    for (const [index, [id, name]] of [['kimi', 'Kimi'], ['antigravity', 'Antigravity']].entries()) {
      const subscriptionRef = '000000000000001' + index;
      const row = structuredClone(data.projection.rows[0]);
      Object.assign(row, { id, vendorKey: id, name: { en: name, zh: name } });
      Object.assign(row.accounts[0], { subscriptionRef, accountLocator: null });
      data.projection.rows.push(row);
      data.subscriptions.push({ ...data.subscriptions[0], subscriptionRef });
    }
    const pager = page.locator('[data-role=page-index]');
    const rows = page.locator('.te-glance-row .te-reading-name');
    const targets = page.locator('[data-role=glance-row-open]');
    const marker = expected => expect(pager).toHaveText(expected, { timeout: 1500 });
    const first = ['Codex', 'Claude Code', 'Cursor', 'Gemini CLI'];
    const second = ['Kimi', 'Antigravity'];
    const finish = theme === 'day' ? 'silver' : 'black';
    const capture = async bank => {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: testInfo.outputPath(`glance-${finish}-${bank}.png`), scale: 'css' });
    };

    await expect(pager).toHaveCount(0);
    expect(await receive('display', { data })).toBe(true);
    await expect(rows).toHaveText(first);
    await expect(page.locator('[data-role=tape-lane]')).toHaveCount(4);
    const firstPage = /.+ · 1\/2 ›/;
    const secondPage = /.+ · 2\/2 ›/;
    await marker(firstPage);
    await page.keyboard.press('Alt+ArrowDown');
    await expect(rows).toHaveText(second);
    await expect(page.locator('[data-role=tape-lane]')).toHaveCount(2);
    await page.keyboard.press('Alt+ArrowDown');
    await expect(rows).toHaveText(first);

    await capture('1-of-2');
    await pager.click();
    await marker(secondPage);
    await expect(rows).toHaveText(second);
    await expect(targets).toHaveCount(2);
    await expect(targets.nth(0)).toHaveAccessibleName(/Kimi/);
    await expect(targets.nth(1)).toHaveAccessibleName(/Antigravity/);
    await page.keyboard.press('3');
    expect(await actions(page)).toEqual([]);
    await page.keyboard.press('2');
    expect(await page.evaluate(() => window.sent.filter(m => m.type === 'action').map(({ action, key }) => ({ action, key })))).toEqual([
      { action: 'glanceOpenMember', key: '0000000000000011' },
    ]);
    await capture('2-of-2');
    await expect(pager).toHaveAccessibleName(/翻页.*2\/2/);
    await pager.focus();
    await page.keyboard.press('Space');
    await marker(firstPage);
    await expect(pager).toBeFocused();
    await page.keyboard.press('Enter');
    await marker(secondPage);
    await expect(pager).toBeFocused();

    data.projection.rows.splice(4);
    data.subscriptions.splice(1);
    expect(await receive('display', { data })).toBe(true);
    await expect(pager).toHaveCount(0);
    await expect(rows).toHaveText(first);
  });
}

test('#1756 macrevb-1756-1: Glance hands the consent disclosure for that tool to the Deck and never grants by itself', async ({ page }) => {
  const { receive } = await open(page);
  const data = readings();
  for (const row of data.projection.rows) { row.consent = 'unset'; row.accounts = []; }
  data.subscriptions = [];
  data.details.recentSessions = [];
  expect(await receive('detected', { tools: data.projection.rows.map(row => ({ id: row.id, name: row.name.en, detected: true, quotaSources: ['runtime'] })) })).toBe(true);
  expect(await receive('display', { data })).toBe(true);
  const first = data.projection.rows[0];
  await page.getByRole('row').filter({ hasText: first.name.en }).getByRole('button', { name: first.name.en, exact: true }).click();
  await expect(page.getByRole('button', { name: /Allow and read/ })).toHaveCount(0);
  const handoff = page.getByRole('button', { name: /Allow in the Deck/ });
  await expect(handoff).toBeVisible();
  await page.keyboard.press('Enter');
  await handoff.click();
  const sent = await page.evaluate(() => window.sent.filter(message => message.type === 'action').map(({ action, key }) => ({ action, key })));
  expect(sent.length).toBeGreaterThanOrEqual(1);
  for (const message of sent) expect(message).toEqual({ action: 'glanceConsent', key: first.id });
});

test('b15-owner-16 (D879): the Glance shows every subscription, its conclusion and its tape for all, whatever the Deck selected', async ({ page }) => {
  const { receive } = await open(page, 'day', 'en');
  const screen = page.locator('[data-role=te-screen]');
  const rows = page.locator('[data-role=glance-row-open]');
  await expect(rows).toHaveCount(4);
  const everyone = await screen.innerText();
  const member = readings().subscriptions[0].subscriptionRef;
  for (const revision of [1, 2]) {
    expect(await receive('shell', { ...shell, scope: member, scopeRevision: revision })).toBe(true);
    await expect(rows).toHaveCount(4);
    expect(await screen.innerText()).toBe(everyone);
  }
  // Following the Deck's selection is not a request: no scope is sent back, and a row still opens the Deck on its subscription.
  expect(await page.evaluate(() => window.sent.filter(message => message.action === 'scopeSelect').length)).toBe(0);
  await rows.first().click();
  expect(await page.evaluate(() => window.sent.filter(message => message.action === 'glanceOpenMember').map(message => message.key))).toEqual([member]);
});

test('D887: TE Glance strip keeps seven days when the Deck changes range', async ({ page }) => {
  const { receive } = await open(page);
  const tape = page.locator('[data-role=quota-tape]');
  const scale = tape.locator('[data-role=tape-day]');
  const days = await scale.allTextContents();
  expect(days.length).toBeGreaterThan(5);
  for (const range of ['today', '30d']) {
    expect(await receive('shell', { ...shell, range })).toBe(true);
    await expect(scale).toHaveText(days);
  }
  await expect(tape).toHaveAttribute('data-read-only', '');
});

test('P2-51 the Glance hatches a peak with the Deck strip dark pattern at its own 5 pt height', async ({ page }) => {
  const data = readings();
  data.details.peaks = [{ rowId: data.projection.rows[0].id, status: 'tentative', startsAt: '2026-11-05T12:00:00Z', endsAt: '2026-11-05T18:00:00Z' }];
  const drawn = async form => {
    const { receive } = await open(page, 'day', 'en', form);
    expect(await receive('display', { data })).toBe(true);
    return page.locator('[data-role=quota-tape] .te-tape-peak').first().evaluate(node => {
      const style = getComputedStyle(node);
      return { pattern: style.backgroundImage, opacity: style.opacity, height: style.height, strip: !!node.closest('[data-strip]') };
    });
  };
  const strip = await drawn('deck'), glance = await drawn('glance');
  expect(strip.strip).toBe(true);
  expect(glance).toEqual({ pattern: strip.pattern, opacity: '1', height: '5px', strip: false });
});

test('D831: the Glance keeps an acknowledged update as a read row with the lamp off', async ({ page }) => {
  const offer = '00000000-0000-4000-8000-000000000123';
  const { receive } = await open(page);
  expect(await receive('appearance', { ...appearance, teUpdateReminder: offer, teUpdateRead: true })).toBe(true);
  const key = page.locator('[data-role=te-alert]');
  await key.press('Enter');
  await expect(page.locator('[data-role=te-reminder-list] li', { hasText: 'App update available' })).toHaveAttribute('data-unread', 'false');
  await expect(key).toHaveAttribute('data-unread', '1'); // the fixture's one unread quota record, not the update
});

for (const locale of ['en', 'zh-CN']) {
  test(`Glance prioritizes a later forecast over a healthy reset (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', locale);
    const data = readings();
    const [row, healthy] = data.projection.rows;
    data.projection.rows = [row, healthy];
    const [account] = row.accounts;
    const [session, week] = account.windows;
    session.resetsAt = '2026-11-04T16:00:00Z';
    week.resetsAt = '2026-11-05T15:00:00Z';
    data.details.forecasts = [{ source: row.id, subscriptionRef: account.subscriptionRef, windowId: session.id,
      runsOutAt: '2026-11-04T14:00:00Z', pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
    expect(await receive('display', { data })).toBe(true);
    const conclusion = page.locator('[data-role=glance-conclusion]');
    await expect(conclusion.locator('b')).toHaveText('Codex');
    await expect(conclusion.locator('[data-estimate=true]')).toHaveAttribute('title', locale === 'en' ? /5-hour runs out/ : /5 小时额约/);
    await expect(page.locator('.te-glance-row').first().locator('.te-window-name')).toHaveText(locale === 'en' ? '5h' : '5时');
  });

  test(`Glance names a used-up week alongside a healthy plan (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', locale);
    const data = readings();
    const [row, healthy] = data.projection.rows;
    data.projection.rows = [row, healthy];
    const week = row.accounts[0].windows[1];
    Object.assign(week, { remainingPercent: 0, resetsAt: '2026-11-05T15:00:00Z' });
    expect(await receive('display', { data })).toBe(true);
    const conclusion = page.locator('[data-role=glance-conclusion]');
    await expect(conclusion.locator('b')).toHaveText('Codex');
    await expect(conclusion.locator('[data-estimate=false]')).toContainText(locale === 'en' ? 'back' : '恢复');
  });
}

for (const locale of ['en', 'zh-CN']) {
  test(`Glance keeps the subscription name on a long conclusion (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', locale);
    const zh = locale === 'zh-CN';
    const line = page.locator('[data-role=glance-conclusion]');
    const name = line.locator('b'), text = line.locator('span[data-estimate]');
    // Spec section 5: the verb and time stay whole, and the name is shortened only when nothing else can give way.
    const fit = () => line.evaluate(node => {
      const b = node.querySelector('b');
      return { lineWhole: node.scrollWidth <= node.clientWidth, nameWhole: b.scrollWidth <= b.clientWidth, nameShown: b.clientWidth >= 40 };
    });
    const clock = await page.evaluate(at => new Date(at).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hour12: false }), '2026-11-04T13:00:00Z');
    const back = zh ? `${clock} 回到额度内` : `back within quota ${clock}`;
    const basis = zh ? '（现在按量）' : ' (pay-as-you-go now)';
    await expect(name).toHaveText('Gemini CLI');
    await expect(text).toHaveText(zh ? back + basis : back);
    await expect(text).toHaveAttribute('title', back + basis);
    expect(await fit()).toEqual({ lineWhole: true, nameWhole: true, nameShown: true });

    const long = readings();
    long.projection.rows[3].name = { en: 'Synthetic subscription with a long name', zh: 'Synthetic subscription with a long name' };
    expect(await receive('display', { data: long })).toBe(true);
    await expect(text).toHaveText(back);
    expect(await fit()).toEqual({ lineWhole: true, nameWhole: false, nameShown: true });

    const data = readings();
    const [row, healthy] = data.projection.rows;
    data.projection.rows = [row, healthy];
    const [account] = row.accounts;
    const [session, week] = account.windows;
    session.resetsAt = week.resetsAt = '2026-11-06T15:00:00Z';
    data.details.forecasts = [{ source: row.id, subscriptionRef: account.subscriptionRef, windowId: session.id,
      runsOutAt: '2026-11-05T14:00:00Z', pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
    expect(await receive('display', { data })).toBe(true);
    await expect(name).toHaveText('Codex');
    await expect(text).toHaveText(zh ? /^5 小时额约 \S+ \d\d:\d\d 用完$/ : /^5-hour runs out ~\S+ \d\d:\d\d$/);
    await expect(text).toHaveAttribute('title', zh ? /^5 小时额约 .+（按当前速度）$/ : /^5-hour runs out ~.+ \(at current pace\)$/);
    expect(await fit()).toEqual({ lineWhole: true, nameWhole: true, nameShown: true });
  });
}

test.describe('Glance conclusion and row states on a fixed clock', () => {
  test.use({ timezoneId: 'UTC' });

  for (const locale of ['en', 'zh-CN']) {
    const zh = locale === 'zh-CN';

    test(`Glance shows compact reserve and reading age (${locale})`, async ({ page }) => {
      const { receive } = await open(page, 'day', locale);
      const data = readings();
      const row = data.projection.rows[0], account = row.accounts[0];
      data.projection.rows = [row];
      account.plan.name = { en: 'Pro 200', zh: 'Pro 200' };
      data.details.subscriptions = [{ subscriptionRef: account.subscriptionRef, credits: null, resetCounts: [], today: [], resetCards: { state: 'complete', count: 1,
        truncated: false, sources: [], items: [{ id: '1'.padStart(64, '0'), expiresAt: '2026-11-07T12:00:00Z' }] } }];
      expect(await receive('display', { data })).toBe(true);
      const plan = page.locator('.te-glance-row strong small');
      await expect(plan).toHaveText(locale === 'en' ? 'Pro 200 · res. 1' : 'Pro 200 · 储备 1');
      account.observedAt = '2026-11-04T11:35:00Z';
      row.state = 'failed';
      account.valueState = 'retained';
      account.lastFailure = { code: 'network', at: '2026-11-04T11:59:00Z' };
      expect(await receive('display', { data })).toBe(true);
      const failed = locale === 'en' ? 'failed ' : '读不到 · ';
      const at = value => page.evaluate(at => new Date(at).toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit', hour12: false }), value);
      await expect(plan).toHaveText(failed + await at(account.observedAt));
      account.observedAt = '2026-11-04T02:00:00Z';
      expect(await receive('display', { data })).toBe(true);
      await expect(plan).toHaveText(failed + await at(account.observedAt));
      await open(page, 'day', locale, 'deck');
      await expect(page.locator('.te-quota-home-labels small').first()).toHaveText(locale === 'en' ? '5h' : '5时');
    });

    test(`Glance says the weekly quota runs out while the row shows 5h (${locale})`, async ({ page }) => {
      const { send } = await open(page, 'day', locale);
      const line = page.locator('[data-role=glance-conclusion]');
      // The short Chinese line for today fits whole; the others give up the pace bracket and keep the quota name.
      for (const [runsOutAt, words] of [['2026-11-04T14:00:00Z', zh ? '周额约 14:00 用完（按当前速度）' : 'weekly runs out ~14:00'],
        ['2026-11-05T14:00:00Z', zh ? '周额约 周四 14:00 用完' : 'weekly runs out ~Thu 14:00']]) {
        const data = readings();
        const [row] = data.projection.rows;
        data.projection.rows = [row];
        const [account] = row.accounts;
        const [session, week] = account.windows;
        session.resetsAt = week.resetsAt = '2026-11-06T15:00:00Z';
        data.details.forecasts = [{ source: row.id, subscriptionRef: account.subscriptionRef, windowId: week.id,
          runsOutAt, pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
        // The row holds the 5-hour reading while the weekly one is the forecast, as in the unit test of this state.
        const message = JSON.parse(send('display', { data }));
        for (const verdict of message.data.projection.rows[0].accounts[0].quotaDisplay) verdict.limitingWindowId = session.id;
        expect(await page.evaluate(raw => window.modelPlanCockpit.receive(raw), JSON.stringify(message))).toBe(true);
        await expect(page.locator('.te-glance-row .te-window-name')).toHaveText(zh ? '5时' : '5h');
        await expect(line.locator('b')).toHaveText('Codex');
        await expect(line.locator('span[data-estimate]')).toHaveText(words);
        expect(await line.evaluate(node => {
          const b = node.querySelector('b');
          return b.scrollWidth <= b.clientWidth && node.scrollWidth <= node.clientWidth;
        })).toBe(true);
      }
    });
  }

  for (const theme of ['day', 'night']) for (const locale of ['en', 'zh-CN']) {
    const zh = locale === 'zh-CN';

    test(`Glance keeps the name and the status of an announced or confirmed reset (${locale}, ${theme})`, async ({ page }, testInfo) => {
      const { receive } = await open(page, theme, locale);
      const line = page.locator('[data-role=glance-conclusion]');
      const text = line.locator('span[data-estimate]');
      const days = [['today', '2026-11-04T16:00:00Z', '16:00'], ['later', '2026-11-06T16:00:00Z', zh ? '周五 16:00' : 'Fri 16:00']];
      // The only English lines too long with "announced" or "extra"; the Chinese ones fit whole.
      const shortened = zh ? [] : ['announced Codex later', 'announced Claude Code today', 'announced Claude Code later',
        'announced Gemini CLI today', 'announced Gemini CLI later', 'confirmed Claude Code later'];
      const show = async (status, name, at, id) => {
        const data = readings();
        const [row] = data.projection.rows;
        data.projection.rows = [row];
        row.name = { en: name, zh: name };
        data.details.forecasts = [];
        data.details.resetEvents = [{ version: 1, id, rowId: row.id, provider: 'openai', status,
          publishedAt: '2026-11-04T11:00:00Z', expiresAt: '2026-11-09T11:00:00Z',
          schedule: { from: at, through: at, precision: 'deadline' },
          source: { kind: 'publication', publicationId: '0123456789abcdef01234567' } }];
        expect(await receive('display', { data })).toBe(true);
      };
      // The name is measured, the words and the status bracket must end inside the line.
      const fit = () => line.evaluate(node => {
        const b = node.querySelector('b'), status = node.querySelector('small').getBoundingClientRect();
        return { nameWhole: b.scrollWidth <= b.clientWidth, lineWhole: node.scrollWidth <= node.clientWidth,
          statusShown: status.width > 0 && status.right <= node.getBoundingClientRect().right };
      });
      const words = (status, time) => {
        const bracket = status === 'announced' ? (zh ? '（待确认）' : ' (unconfirmed)') : (zh ? '（已确认）' : ' (confirmed)');
        const full = (status === 'announced' ? (zh ? `官宣 ${time} 重置` : `announced reset ${time}`)
          : (zh ? `${time} 额外重置` : `extra reset ${time}`)) + bracket;
        return { full, short: (zh ? `${time} 重置` : `reset ${time}`) + bracket };
      };
      for (const status of ['announced', 'confirmed']) for (const name of ['Codex', 'Claude Code', 'Gemini CLI']) for (const [day, at, time] of days) {
        await show(status, name, at, `${status}-${day}-${name.length}`);
        const { full, short } = words(status, time);
        const scene = `${status} ${name} ${day}`;
        await expect(line.locator('b'), scene).toHaveText(name);
        await expect(text, scene).toHaveText(shortened.includes(scene) ? short : full);
        expect(await fit(), scene).toEqual({ nameWhole: true, lineWhole: true, statusShown: true });
        await expect(text, scene).toHaveAttribute('title', full);
        await expect(line, scene).toHaveAccessibleName(`${name} ${full}`);
        if (name === 'Codex' && day === 'today') await page.screenshot({
          path: testInfo.outputPath(`conclusion-${status}-reset-${theme === 'day' ? 'silver' : 'black'}-${zh ? 'zh' : 'en'}.png`) });
      }
      // A very long name: the word goes first, the name is shortened last, the status stays.
      const long = 'Synthetic subscription with a long name';
      for (const status of ['announced', 'confirmed']) {
        await show(status, long, days[1][1], `${status}-long`);
        const { full, short } = words(status, days[1][2]);
        await expect(text, status).toHaveText(short);
        expect(await fit(), status).toEqual({ nameWhole: false, lineWhole: true, statusShown: true });
        await expect(line, status).toHaveAccessibleName(`${long} ${full}`);
      }
    });

    test(`Glance says a failed read apart from an old reading, with its day (${locale}, ${theme})`, async ({ page }) => {
      const { receive } = await open(page, theme, locale);
      // [reading taken, failed row, old row]
      const ages = [
        ['2026-11-04T11:35:00Z', zh ? '读不到 · 11:35' : 'failed 11:35', zh ? '25 分钟前' : '25 min ago'],
        ['2026-11-04T02:00:00Z', zh ? '读不到 · 02:00' : 'failed 02:00', zh ? '上次 02:00' : 'Last 02:00'],
        ['2026-11-03T10:00:00Z', zh ? '读不到 · 昨天' : 'failed yday', zh ? '上次 昨天' : 'Last yesterday'],
        ['2026-11-01T12:00:00Z', zh ? '读不到 · 11/1' : 'failed 11/1', zh ? '上次 11/1' : 'Last 11/1'],
      ];
      for (const [observedAt, failed, old] of ages) {
        const data = readings();
        const [broken, quiet] = data.projection.rows;
        data.projection.rows = [broken, quiet];
        broken.state = 'failed';
        Object.assign(broken.accounts[0], { observedAt, valueState: 'retained',
          lastFailure: { code: 'network', at: '2026-11-04T11:59:00Z' } });
        quiet.accounts[0].observedAt = observedAt;
        expect(await receive('display', { data })).toBe(true);
        for (const [row, words] of [[broken, failed], [quiet, old]]) {
          const status = page.locator('.te-glance-row').filter({ hasText: row.name.en }).locator('strong small');
          await expect(status, observedAt).toHaveText(words);
          expect(await status.evaluate(node => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth), words).toBe(true);
        }
      }
    });
  }
});
