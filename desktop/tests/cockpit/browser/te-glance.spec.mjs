// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

// #2607 (速览 368 × 424) and D695: the Glance form of the TE page (form=glance), drawn by the same renderer as the Deck.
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
  await page.setViewportSize({ width: 368, height: 424 });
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
  await expect(page.locator('[data-role=te-screen]')).toHaveCSS('height', '360px');
  const rows = page.locator('[data-role=glance-row-open]');
  await expect(rows).toHaveCount(4);
  await expect(rows.first()).toHaveCSS('height', '48px');
  await expect(rows.first().locator('[data-role=quota-value]')).toHaveCount(2);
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
    expect(header.image).toContain(`/assets/te/logo/ring-${theme === 'day' ? 'silver' : 'black'}-ink-32.svg`);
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
    expect(after.logo).toContain(`/assets/te/logo/ring-${theme === 'day' ? 'silver' : 'black'}-ink-32.svg`);
    expect(after.logo).not.toBe(before.logo);
    expect(after.wordmark).not.toBe(before.wordmark);
  });

  test(`D695: the Glance form sits on the grid of the approved scene at 368 × 424 (${theme})`, async ({ page }, testInfo) => {
    await open(page, theme);
    const glance = page.locator('[data-role=te-deck]');
    await expect(glance).toHaveAttribute('data-form', 'glance');
    await expect(glance).toHaveAttribute('data-finish', theme === 'day' ? 'silver' : 'black');
    const title = glance.locator('.te-screen-title > b');
    await expect(title).toHaveCSS('font-size', '11px');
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
    expect(layout.size).toEqual([368, 424]);
    for (const edges of layout.grid) for (const edge of edges) expect(edge % 4).toBe(0);
    expect(layout.brand).toEqual([12, 16, 44, 48]);
    expect(layout.baseline).toBe(44); // TE-D26-156: the Deck's title row, 4 above the logo box
    expect(layout.roles['te-alert']).toEqual([196, 20, 272, 44]);
    expect(layout.roles['te-expand']).toEqual([280, 20, 356, 44]);
    expect(layout.roles['te-screen']).toEqual([12, 52, 356, 412]);
    expect(layout.keys).toEqual([]);
    expect(layout.hidden).toEqual([]);
    // One row per subscription with its 5 hours and its week; Gemini has the one window.
    const rows = page.locator('.te-glance-row');
    await expect(rows).toHaveCount(4);
    for (const [index, count] of [2, 2, 2, 1].entries()) await expect(rows.nth(index).locator('[data-role=quota-value]')).toHaveCount(count);
    // Must-check §2: nothing is cut off. The columns read 5h and Week, never "5 ho…".
    await expect(page.locator('.te-glance-labels small')).toHaveText(['5h', 'Week']);
    expect(await page.locator('.te-glance-labels small, .te-glance-row .te-reading-name, .te-glance-row .te-value > small').evaluateAll(nodes => nodes.every(node => node.scrollWidth <= node.clientWidth))).toBe(true);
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
    // Design review #1716 r3: a window at its limit that may run over (AUD-07) reads 0%, with the narrow "PAYG · in 1h" below: two columns stand there now.
    await expect(page.locator('.te-glance-row').nth(3).locator('[data-role=reading-number]')).toHaveText('0%');
    await expect(page.locator('.te-glance-row').nth(3).locator('.te-value > small')).toHaveText('PAYG · in 1h');
    await glance.evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished)));
    await page.screenshot({ path: testInfo.outputPath(`te-glance-${theme === 'day' ? 'silver' : 'black'}-1x.png`), scale: 'css' });
  });
}

// D908: one word in both states; the mark and the spoken label say that the Deck is open elsewhere.
test('D695: 展开 keeps its word but swaps its mark when the Deck is open elsewhere, and both ask the host for the Deck', async ({ page }, testInfo) => {
  const { receive } = await open(page);
  const expand = page.locator('[data-role=te-expand]');
  await expect(expand).toHaveText('Expand');
  // Prototype key: the mark first (a window with a small filled window inside), then the word, no trailing arrow.
  expect(await keyParts(expand)).toEqual({ type: '11px 500 3px', lamp: 'none', first: 'svg', last: 'text', marks: 1, filled: [[2.8, 3.8, 5, 4]], fits: true });
  await expect(expand).toHaveAccessibleName('Expand to the Deck (⌘↩)');
  expect(await receive('glance', { offersDeck: true })).toBe(true);
  await expect(expand).toHaveText('Expand');
  await expect(expand).toHaveAccessibleName('Expand — bring the Deck forward (⌘↩)');
  expect(await keyParts(expand)).toEqual({ type: '11px 500 3px', lamp: 'none', first: 'svg', last: 'text', marks: 1, filled: [[1, 2, 12, 2.6]], fits: true });
  expect(await receive('glance', { offersDeck: 'yes' })).toBe(false);
  await page.screenshot({ path: testInfo.outputPath('te-glance-silver-to-deck-1x.png'), scale: 'css' });
  await expand.click();
  await page.locator('[data-role=te-deck]').press('Meta+Enter');
  expect(await actions(page)).toEqual(['glanceToDeck', 'glanceToDeck']);
});

for (const [locale, word, closed, elsewhere] of [
  ['en', 'Expand', 'Expand to the Deck (⌘↩)', 'Expand — bring the Deck forward (⌘↩)'],
  ['zh-CN', '展开', '展开为完整面板（⌘↩）', '展开，切换到完整面板（⌘↩）'],
]) {
  test(`D908: the top key reads ${word} behind its window mark, whether the Deck is closed or open elsewhere (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', locale);
    const expand = page.locator('[data-role=te-expand]');
    for (const [offersDeck, name] of [[false, closed], [true, elsewhere], [false, closed]]) {
      expect(await receive('glance', { offersDeck })).toBe(true);
      await expect(expand).toHaveText(word);
      await expect(expand).toHaveAccessibleName(name);
      expect(await expand.evaluate(node => [node.firstChild.nodeName, node.lastChild.textContent])).toEqual(['svg', word]);
    }
  });
}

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
    await page.setViewportSize({ width: 368, height: 424 });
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
    await expect(expand).toHaveText('展开');
    await expect(expand).toHaveAccessibleName('展开，切换到完整面板（⌘↩）');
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
    await expect(page.locator('.te-glance-labels small')).toHaveText(['5时', '周']);
    const line = page.locator('[data-role=glance-conclusion]');
    expect(await line.evaluate(node => node.scrollWidth <= node.clientWidth && node.getBoundingClientRect().height <= 25)).toBe(true);
    await expect(line).toHaveAccessibleName(/^Gemini CLI .+ 恢复额度（现在按量付费）$/);
    await expect(page.locator('.te-glance-row').nth(3).locator('.te-value > small')).toHaveText('按量 · 1时后');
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
  await expect(row(1).locator('[data-role=reading-number]')).toHaveText(['30%', '30%']);
  await expect(row(1).locator('.te-bar .lit')).toHaveCount(8);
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

test('#2067: an ordinary reset stays on the Glance strip and is no news in the conclusion', async ({ page }) => {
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

  // With one subscription each of its windows has a lane.
  const markers = page.locator('[data-role=tape-lane] .te-tape-reset');
  const conclusion = page.locator('[data-role=glance-conclusion]');
  expect(await receive('display', { data })).toBe(true);
  await expect(markers).toHaveCount(1);
  await expect(markers.first()).toBeVisible();
  await expect(conclusion).toHaveAccessibleName('Nothing looks set to run out early');

  account.windows.push(week);
  expect(await receive('display', { data })).toBe(true);
  await expect(markers).toHaveCount(2);
  await expect(conclusion).toHaveAccessibleName('Nothing looks set to run out early');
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
  await expect(conclusion).toHaveText('None available · Codex back ' + clock);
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
    await expect(conclusion).toHaveText('None available · Codex back ' + clock);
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
  await expect(conclusion.locator('[data-estimate=true]')).toContainText(`weekly runs out ~${clock}`);
  await expect(conclusion.locator('[data-role=pace-lead]')).toHaveText('At this pace,');
  week.resetsAt = null;
  expect(await receive('display', { data })).toBe(true);
  // The row's other window still names a reset, so the sentence does not say that nothing changes.
  await expect(conclusion).toHaveText('Nothing looks set to run out early');
  week.resetsAt = '2026-11-04T12:15:00Z';
  expect(await receive('display', { data })).toBe(true);
  await expect(conclusion).toHaveText('Nothing looks set to run out early');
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
    await expect(conclusion.locator('[data-estimate=true]')).toContainText('每周额度约 周四 04:00 用完');
    // An ordinary reset, with quota left: the strip still marks it on its local day, and it is not the conclusion (D926).
    data.details.forecasts = [];
    expect(week.remainingPercent).toBeGreaterThan(0);
    expect(await receive('display', { data })).toBe(true);
    const reset = page.locator('[data-role=tape-lane] .te-tape-reset');
    await expect(reset).toHaveCount(1);
    await expect(reset).toBeVisible();
    await expect(reset).toHaveAttribute('data-tip', /周五 04:08$/);
    await expect(conclusion).toHaveText('还看不出会提前用完');
    // Used up, the same reset is what comes back.
    week.remainingPercent = 0;
    expect(await receive('display', { data })).toBe(true);
    await expect(conclusion).toHaveText('现在都用不了 · 最早 Codex 周五 04:08 恢复');
  } finally {
    await page.close();
  }
});

// #2919: where the whole sentence does not fit, the line keeps the name and drops "(unconfirmed)". With the bracket at 10 pt
// (#2067) it fits only beside "Codex" with a day alone. The Glance lists every subscription on one page, so the fifth one's
// announcement carries no page note either.
for (const theme of ['day', 'night']) {
  test(`#2919: the Glance announced-reset line keeps the name and the time uncut (${theme})`, async ({ browser }, testInfo) => {
    const page = await browser.newPage({ baseURL: testInfo.project.use.baseURL, timezoneId: 'UTC' });
    try {
      const { receive } = await open(page, theme);
      const line = page.locator('[data-role=glance-conclusion]');
      for (const [name, place] of [['Codex', 1], ['Claude Code', 1], ['Codex', 5], ['Claude Code', 5]]) {
        // Monday midnight is the widest weekday and time the seven days ahead of this fixed Wednesday can name.
        for (const [precision, at, shown] of [['deadline', '2026-11-05T20:42:00Z', 'Thu 20:42'],
          ['deadline', '2026-11-09T00:00:00Z', 'Mon 00:00'], ['date', '2026-11-05T00:00:00Z', 'Thu']]) {
          const data = readings();
          data.projection.rows[0].name = { en: name, zh: name };
          // The announcement is the next event: every measured reset comes after it.
          for (const row of data.projection.rows) for (const account of row.accounts) {
            account.windows = [{ ...account.windows.find(window => window.role === 'weekly') ?? account.windows[0],
              full: false, remainingPercent: 50, resetsAt: '2026-11-10T12:00:00Z' }];
          }
          data.details.forecasts = [];
          data.projection.unread = { records: [] };
          // A fourth row moved ahead of the announced one makes it the fifth.
          if (place === 5) {
            const filler = structuredClone(data.projection.rows[1]);
            Object.assign(filler, { id: 'filler', vendorKey: 'filler', name: { en: 'Filler', zh: 'Filler' } });
            data.projection.rows.push(filler, data.projection.rows.shift());
          }
          data.details.resetEvents = [{ version: 1, id: 'announced', rowId: 'codex', provider: 'openai', kind: 'direct_reset',
            status: 'announced', publishedAt: now.toISOString(), expiresAt: '2026-11-11T00:00:00Z',
            schedule: { from: at, through: at, precision }, source: { kind: 'publication', publicationId: '0123456789abcdef01234567' } }];
          expect(await receive('display', { data })).toBe(true);
          const sentence = line.locator('span[data-compact]');
          const whole = name === 'Codex' && precision === 'date' ? ' (unconfirmed)' : '';
          await expect(sentence).toHaveText('announced reset ' + shown + whole);
          await expect(sentence).toHaveAttribute('title', `announced reset ${shown} (unconfirmed)`);
          await expect(line.locator('b')).toHaveText(name);
          // Neither the line nor the name is clipped, and the sentence's last letter is inside the line.
          expect(await line.evaluate(node => {
            const width = element => {
              const range = document.createRange();
              range.selectNodeContents(element);
              return range.getBoundingClientRect();
            };
            const bold = node.querySelector('b'), text = node.querySelector('[data-compact]');
            return [node.scrollWidth <= node.clientWidth, width(bold).width <= bold.getBoundingClientRect().width + 0.05,
              width(text).right <= node.getBoundingClientRect().right];
          }), `${name}, ${shown}, row ${place}`).toEqual([true, true, true]);
        }
      }
    } finally {
      await page.close();
    }
  });
}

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
  await expect(row.locator('.te-value > small')).toHaveText(/^mo · /);
  await expect(row.locator('[data-role=reading-number]')).toHaveText('60%');
});

test('D695: Glance keeps six subscriptions on one page and opens the fifth and sixth by pointer and arrows', async ({ page }) => {
  const { receive } = await open(page, 'day', 'zh-CN');
  const data = scene([codex, max, zcode, antigravity, kimi, gemini]), targets = page.locator('[data-role=glance-row-open]');
  expect(await receive('display', { data })).toBe(true);
  await expect(targets).toHaveCount(6);
  await expect(page.locator('[data-role=page-index]')).toHaveCount(0);
  await page.keyboard.press('Alt+ArrowDown');
  await expect(targets).toHaveCount(6);
  await targets.nth(4).click();
  await targets.nth(4).focus();
  await page.keyboard.press('ArrowDown');
  await expect(targets.nth(5)).toBeFocused();
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => window.sent.filter(m => m.type === 'action').map(({ action, key }) => ({ action, key })))).toEqual(
    [4, 5].map(index => ({ action: 'glanceOpenMember', key: 'c' + String(index).padStart(15, '0') })));
});

test('#2644: waiting, failed and pay-as-you-go rows keep to the columns and never read as a number', async ({ page }) => {
  const { receive } = await open(page);
  const data = scene([codex, max, antigravity, kimi]);
  const [, claude, failed, api] = data.projection.rows;
  claude.consent = 'unset'; claude.accounts = [];
  Object.assign(failed, { state: 'needs_action' });
  Object.assign(failed.accounts[0], { route: 'unknown', valueState: 'none', windows: [], observedAt: null, lastFailure: { code: 'login_expired', at: '2026-11-04T11:59:00Z' } });
  Object.assign(api.accounts[0], { kind: 'api', windows: [], credits: { unit: 'money', currency: 'USD', balance: 3.4 } });
  expect(await receive('display', { data })).toBe(true);
  const row = name => page.locator('.te-glance-row').filter({ hasText: name });
  await expect(row('Claude').locator('[data-act="consent-review:claude"]')).toContainText('not read yet · see what first');
  await expect(row('Antigravity')).toContainText("? Can't read");
  await expect(row('Kimi')).toContainText('$3.40');
  await expect(row('Kimi')).toContainText('Wallet balance');
  for (const name of ['Claude', 'Antigravity', 'Kimi']) await expect(row(name).locator('[data-role=reading-number]')).toHaveCount(0);
});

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

test('P2-51 the Glance hatches a peak with the Deck strip dark pattern at its own 7 pt height', async ({ page }) => {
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
  expect(glance).toEqual({ pattern: strip.pattern, opacity: '1', height: '7px', strip: false });
});

test('TE-D26-156 the Deck and the Glance share one title row: 13 pt wordmark, 8 pt after the logo, baseline 4 pt above the logo box, all on the 4 pt grid', async ({ page }) => {
  const rows = {};
  for (const form of ['glance', 'deck']) {
    await open(page, 'day', 'en', form);
    rows[form] = await page.locator('[data-role=te-deck]').evaluate(root => {
      const origin = root.getBoundingClientRect(), scale = origin.width / root.offsetWidth;
      const box = node => {
        const rect = node.getBoundingClientRect();
        return { x: (rect.left - origin.left) / scale, y: (rect.top - origin.top) / scale, right: (rect.right - origin.left) / scale, bottom: (rect.bottom - origin.top) / scale };
      };
      const logo = box(root.querySelector('.te-brand'));
      const mark = root.querySelector('[data-role=wordmark]');
      const svg = box(mark.ownerSVGElement);
      const pages = [...root.querySelectorAll('[data-role=te-page-key]')].map(node => box(node).y);
      return { logo, size: getComputedStyle(mark).fontSize, gap: svg.x - logo.right, above: logo.bottom - (svg.y + Number(mark.getAttribute('y'))),
        left: svg.x, top: svg.y, pages, all: box(root.querySelector('[data-role=te-all]')).y };
    });
  }
  for (const row of Object.values(rows)) {
    expect(row.size).toBe('13px');
    expect(row.gap).toBeCloseTo(8, 1);
    expect(row.above).toBeCloseTo(4, 1);
    for (const edge of [row.logo.x, row.logo.y, row.logo.right, row.logo.bottom, row.left, row.top]) expect(Math.abs(edge / 4 - Math.round(edge / 4)) * 4).toBeLessThanOrEqual(0.05);
  }
  expect(rows.deck.all).toBeCloseTo(52, 1);
  expect(rows.deck.pages.map(top => Math.round(top * 10) / 10)).toEqual([420, 420, 420, 420]);
});

test('D831: the Glance keeps an acknowledged update as a read row with the lamp off', async ({ page }) => {
  const offer = '00000000-0000-4000-8000-000000000123';
  const { receive } = await open(page);
  expect(await receive('appearance', { ...appearance, teUpdateReminder: offer, teUpdateRead: true })).toBe(true);
  const key = page.locator('[data-role=te-alert]');
  await key.press('Enter');
  await expect(page.locator('[data-role=te-reminder-list] li', { hasText: 'A ModelPlan update is available' })).toHaveAttribute('data-unread', 'false');
  await expect(key).toHaveAttribute('data-unread', '1'); // the fixture's one unread quota record, not the update
});

// #2607, #2644: the subscriptions of the approved scene, with made-up numbers. `windows`: [kind, percent left, hours to the reset, hours to a run-out].
const HOUR = 3_600_000;
const kinds = { h: ['session', 18_000, 'main', '5 hours', '5 小时'], w: ['weekly', 604_800, 'main', 'Weekly', '每周'],
  d: ['daily', 86_400, 'main', 'Daily', '每日'], t: ['other', 259_200, 'main', 'Three days', '三天'],
  m: ['monthly', 2_592_000, 'main', 'Monthly', '每月'], mcp: ['monthly', 2_592_000, 'mcp', 'MCP', 'MCP'] };
function scene(members, { judged = true } = {}) {
  const data = readings(), seed = data.projection.rows[0], account = seed.accounts[0], at = hours => new Date(now.getTime() + hours * HOUR).toISOString();
  data.details.forecasts = []; data.details.resetEvents = []; data.details.recentSessions = []; data.projection.unread = { records: [] };
  data.subscriptions = [];
  data.projection.rows = [];
  members.forEach(([id, name, plan, ...windows], index) => {
    const subscriptionRef = 'c' + String(index).padStart(15, '0');
    const own = { ...structuredClone(account), subscriptionRef, accountLocator: null, plan: { id: plan.toLowerCase(), name: { en: plan, zh: plan } },
      windows: windows.map(([kind, left, reset]) => {
        const [role, durationSeconds, limitKey, en, zh] = kinds[kind];
        return { ...account.windows[0], id: kind, role, durationSeconds, limitKey, poolKey: 'main', label: { en, zh }, remainingPercent: left, full: false, resetsAt: reset === null ? null : at(reset) };
      }) };
    windows.forEach(([kind, , , out]) => (out || judged) && data.details.forecasts.push({ source: id, subscriptionRef, windowId: kind, observedAt: account.observedAt,
      ...(out ? { runsOutAt: at(out), pace: 'tight', basis: 'recent-rate' } : { runsOutAt: null, pace: 'on_track', basis: 'cycle-average' }) }));
    const row = data.projection.rows.find(entry => entry.id === id);
    if (row) row.accounts.push(own);
    else data.projection.rows.push({ ...structuredClone(seed), id, vendorKey: id, name: { en: name, zh: name }, accounts: [own] });
    data.subscriptions.push({ subscriptionRef, accounts: [{ tool: id, account: own }] });
  });
  return data;
}
const codex = ['codex', 'Codex', 'Pro 200', ['w', 38, 111, 38]], max = ['claude', 'Claude', 'Max', ['h', 62, 3], ['w', 71, 99]],
  pro = ['claude', 'Claude', 'Pro', ['h', 90, 4], ['w', 18, 21]], zcode = ['zai', 'ZCode', 'GLM Pro', ['h', 68, 3.1], ['w', 61, 96], ['mcp', 2, 300]],
  antigravity = ['antigravity', 'Antigravity', 'Pro', ['w', 100, 166]], kimi = ['kimi', 'Kimi', 'Plus', ['w', 66, 72]],
  gemini = ['gemini', 'Gemini', 'Ultra', ['h', 90, 4], ['w', 81, 120]];
const boxes = (page, selector) => page.locator(selector).evaluateAll(nodes => {
  const glass = document.querySelector('.te-top').getBoundingClientRect();
  return nodes.map(node => { const box = node.getBoundingClientRect(); return { text: node.textContent.trim(), x: Math.round(box.x - glass.x), y: Math.round(box.y - glass.y), right: Math.round(box.right - glass.x), cut: node.scrollWidth > node.clientWidth + 1 }; });
});
const settle = page => page.evaluate(async () => { await document.fonts.ready; await new Promise(requestAnimationFrame); });

for (const locale of ['en', 'zh-CN']) {
  const zh = locale === 'zh-CN', name = zh ? 'zh' : 'en';
  const show = async (page, data, testInfo, file) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    expect(await receive('display', { data })).toBe(true);
    await settle(page);
    await page.screenshot({ path: testInfo.outputPath(`scene-${file}-${name}.png`) });
    return receive;
  };
  const line = page => page.locator('[data-role=glance-conclusion]');
  const back = page => page.locator('[data-role=glance-back]').allTextContents();

  test(`#2644: three subscriptions stand on the grid of the scene (${locale})`, async ({ page }, testInfo) => {
    await show(page, scene([codex, zcode, antigravity]), testInfo, 'three');
    expect(await page.locator('#cockpit').evaluate(node => [node.offsetWidth, node.offsetHeight])).toEqual([368, 424]);
    expect((await boxes(page, '.te-glance-labels small')).map(({ text, x }) => [text, x])).toEqual([[zh ? '5时' : '5h', 150], [zh ? '周' : 'Week', 246]]);
    expect((await boxes(page, '.te-glance-row')).map(({ y }) => y)).toEqual([40, 88, 136]);
    expect((await boxes(page, '.te-glance-row .te-reading-name')).map(({ text, x, cut }) => [text, x, cut])).toEqual([['Codex', 30, false], ['ZCode', 30, false], ['Antigravity', 30, false]]);
    expect((await boxes(page, '.te-glance-row .te-bar')).map(({ x, right }) => [x, right])).toEqual([[246, 326], [150, 230], [246, 326], [246, 326]]);
    await expect(page.locator('[data-role=glance-usage], [data-role=page-index]')).toHaveCount(0);
    await expect(page.locator('.te-glance-row').nth(1)).not.toContainText('MCP');
    await expect(line(page)).toContainText(zh ? '每周额度约 周五 02:00 用完' : 'weekly runs out ~Fri 02:00');
    expect(await line(page).evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    expect((await boxes(page, '[data-role=tape-lane] .te-tape-track')).map(({ x, right }) => [x, right])).toEqual([[104, 330], [104, 330], [104, 330]]);
    await expect(page.locator('[data-role=tape-day]').first()).toHaveText(zh ? '7天' : '7d');
  });

  test(`#2644: from five subscriptions every row says when its white quota is back (${locale})`, async ({ page }, testInfo) => {
    const receive = await show(page, scene([codex, max, pro, zcode, antigravity]), testInfo, 'five');
    const title = page.locator('.te-screen-title b');
    await expect(title).toHaveText(zh ? '额度 · 全部 5 个' : 'Quota · All 5');
    expect((await boxes(page, '.te-glance-row')).map(({ y }) => y)).toEqual([40, 72, 104, 136, 168]);
    expect(await back(page)).toEqual(zh ? ['5天后', '3时后', '21时后', '4天后', '7天后'] : ['in 5d', 'in 3h', 'in 21h', 'in 4d', 'in 7d']);
    // Right of the number, at the bar's end, inside its column.
    expect((await boxes(page, '[data-role=glance-back]')).map(({ right }) => right)).toEqual([326, 230, 326, 326, 326]);
    await expect(page.locator('.te-glance-row strong small')).toHaveText(['Max', 'Pro']);
    await expect(page.locator('[data-role=tape-lane]')).toHaveCount(3);
    await expect(page.locator('[data-role=glance-lanes-rest]')).toHaveText(zh ? '其余 2 个都够用到下次重置' : 'The other 2 last to their reset');
    // Eight fit without a second page; nothing is said to last without the engine's judgement.
    expect(await receive('display', { data: scene([codex, max, pro, zcode, antigravity, kimi, gemini, ['grok', 'Grok', 'Pro', ['m', 40, 400]]], { judged: false }) })).toBe(true);
    await settle(page);
    expect((await boxes(page, '.te-glance-row')).map(({ y }) => y)).toEqual([40, 64, 88, 112, 136, 160, 184, 208]);
    expect(await back(page)).toHaveLength(8);
    await expect(page.locator('[data-role=glance-lanes-rest]')).toHaveText(zh ? '其余 5 个看不出会提前用完' : 'No early run-out known for the other 5');
    await expect(page.locator('[data-role=page-index], [data-role=glance-rest]')).toHaveCount(0);
    await page.keyboard.press('Alt+ArrowDown');
    await expect(page.locator('.te-glance-row')).toHaveCount(8);
    await page.screenshot({ path: testInfo.outputPath(`scene-eight-${name}.png`) });
  });

  test(`#2644: the last line names the others, used up first, and opens the Deck (${locale})`, async ({ page }, testInfo) => {
    const others = [['cursor', 'Cursor', 'Pro', ['w', 44, 50]], ['grok', 'Grok', 'Pro', ['m', 5, 400, 40]], ['minimax', 'MiniMax', 'Pro', ['w', 0, 60]]];
    await show(page, scene([codex, max, pro, zcode, antigravity, kimi, gemini, ...others]), testInfo, 'ten');
    await expect(page.locator('[data-role=glance-row-open]')).toHaveCount(7);
    const last = page.locator('[data-role=glance-rest]');
    await expect(last.locator('span span')).toHaveText(zh ? '另外 3 个' : '3 more');
    await expect(last.locator('small')).toHaveText(zh ? 'MiniMax 用完、Grok !、Cursor' : 'MiniMax used, Grok !, Cursor');
    expect((await boxes(page, '.te-glance-rest'))[0].y).toBe(208);
    await page.locator('[data-role=glance-row-open]').nth(6).focus();
    await page.keyboard.press('ArrowDown');
    await expect(last).toBeFocused();
    await last.click();
    expect(await actions(page)).toEqual(['glanceToDeck']);
  });

  test(`#2644: weeks and months share the second Glance column; used up, short and unknown stay apart (${locale})`, async ({ page }, testInfo) => {
    const month = (plan, ...window) => ['kimi', 'Kimi', plan, ['m', ...window]];
    await show(page, scene([codex, month('Plus', 0, 60), month('Pro', 9, 284, 40), zcode, ['gemini', 'Gemini', 'Ultra', ['m', 50, null]], antigravity]), testInfo, 'months');
    await expect(page.locator('.te-glance-labels small')).toHaveText(zh ? ['5时', '周 / 月'] : ['5h', 'Week / Month']);
    expect(await back(page)).toEqual(zh ? ['5天后', '月 · 2天12时后', '月 12天', '4天后', '月 · ?天后', '7天后'] :
      ['in 5d', 'mo · in 2d 12h', 'mo 12d', 'in 4d', 'mo · in ?', 'in 7d']);
    expect((await boxes(page, '.te-glance-row')).map(({ y }) => y)).toEqual([40, 72, 104, 136, 168, 200]);
    expect((await boxes(page, '[data-role=glance-back]')).every(({ right, cut }) => right <= 326 && !cut)).toBe(true);
    await expect(page.locator('.te-screen')).not.toContainText('MCP');
  });

  test(`#2644: only monthly quotas: 30 days, and a single one by its windows (${locale})`, async ({ page }, testInfo) => {
    const only = ['kimi', 'Kimi', 'Plus', ['m', 72, 284]];
    const receive = await show(page, scene([only]), testInfo, 'month-only');
    const tape = page.locator('[data-role=quota-tape]');
    await expect(page.locator('.te-screen-title b')).toHaveText(zh ? '额度 · Kimi' : 'Quota · Kimi');
    await expect(page.locator('.te-home-plan')).toHaveText('Plus');
    await expect(page.locator('.te-glance-row .te-reading-name')).toHaveText(zh ? '月' : 'Month');
    await expect(page.locator('[data-role=glance-row-open]')).toHaveAccessibleName(/^Kimi /);
    await expect(tape).toHaveAttribute('data-range', '30d');
    await expect(page.locator('[data-role=tape-day]')).toHaveText(zh ? ['30天', '11/9', '11/16', '11/23', '11/30'] : ['30d', 'Nov 9', 'Nov 16', 'Nov 23', 'Nov 30']);
    await expect(line(page).locator('span')).toHaveText(zh ? '够用到下次重置' : 'Lasts to the reset');
    expect(await receive('display', { data: scene([only, ['gemini', 'Gemini', 'Pro', ['m', 41, 500]]]) })).toBe(true);
    await settle(page);
    await expect(page.locator('.te-glance-labels small')).toHaveText([zh ? '月' : 'Month']);
    await expect(page.locator('.te-glance-row .te-value > small').first()).toHaveText(zh ? '11天20时后' : 'In 11d 20h');
    await expect(line(page).locator('span')).toHaveText(zh ? '都够用到下次重置' : 'All last to their reset');
    // One week among them, and the strip is seven days again.
    expect(await receive('display', { data: scene([only, codex]) })).toBe(true);
    await expect(tape).toHaveAttribute('data-range', '7d');
    await expect(page.locator('.te-glance-row .te-value > small').first()).toHaveText(zh ? '月 · 11天20时后' : 'mo · in 11d 20h');
  });
}

// #2733, design review of 90543ea2: what the rows show when they cannot all show everything.
const grok = ['grok', 'Grok', 'Pro', ['m', 40, 400]];
// A subscription of the scene turned into a pay-as-you-go account with a balance.
const asWallet = (data, id, balance) => Object.assign(data.projection.rows.find(row => row.id === id).accounts[0],
  { kind: 'api', windows: [], credits: { unit: 'money', currency: 'USD', balance } });
const failRead = (account, observedAt = '2026-11-04T11:55:00Z') =>
  Object.assign(account, { valueState: 'retained', observedAt, lastFailure: { code: 'network', at: '2026-11-04T11:59:00Z' } });
const uncut = locator => locator.evaluateAll(nodes => nodes.every(node => node.getClientRects().length > 0 && node.scrollWidth <= node.clientWidth));

for (const locale of ['en', 'zh-CN']) {
  const zh = locale === 'zh-CN', name = zh ? 'zh' : 'en';
  const clock = (page, at) => page.evaluate(([at, locale]) => new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false }), [at, locale]);

  test(`#2733: from five rows a kept figure keeps the time it was read and twins keep their plan (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const read = await clock(page, '2026-11-04T11:55:00Z'), earlier = await clock(page, '2026-11-04T11:40:00Z');
    const failed = zh ? '读不到 · 上次成功 ' : "Can't read · last read ", none = zh ? '没有当前读数 · ' : 'No current reading · ';
    const kept = ['codex', 'Codex', 'Pro 200', ['h', 80, 3], ['w', 38, 111]];
    const build = members => {
      const data = scene(members);
      for (const id of ['zai', 'antigravity', 'claude']) for (const account of data.projection.rows.find(row => row.id === id).accounts) failRead(account);
      // The 5-hour window has the most left, so it is kept while the row itself has a current reading.
      Object.assign(data.projection.rows.find(row => row.id === 'codex').accounts[0].windows[0], { current: false, observedAt: '2026-11-04T11:40:00Z' });
      return data;
    };
    const five = [zcode, antigravity, max, pro, kept];
    for (const [count, members] of [[5, five], [8, [...five, kimi, gemini, grok]]]) {
      expect(await receive('display', { data: build(members) })).toBe(true);
      await settle(page);
      await page.screenshot({ path: testInfo.outputPath(`glance-kept-rows-${count}-${name}.png`) });
      await expect(page.locator('.te-glance-row')).toHaveCount(count);
      // ZCode, Antigravity, the two Claude plans and the kept window: each bare time, and the plan that tells twins apart.
      await expect(page.locator('.te-glance-read')).toHaveText([read, read, read, read, earlier]);
      await expect(page.locator('.te-glance-row strong small:not(.te-glance-read)')).toHaveText(['Max', 'Pro']);
      expect(await uncut(page.locator('.te-glance-row strong > .te-reading-name, .te-glance-row strong small'))).toBe(true);
      for (const { right } of await boxes(page, '.te-glance-row strong small')) expect(right).toBeLessThanOrEqual(148);
      const row = index => page.locator('.te-glance-row').nth(index).locator('.te-glance-row-target');
      await expect(row(0)).toHaveAccessibleName(new RegExp('^ZCode ' + failed + read));
      await expect(row(2)).toHaveAccessibleName(new RegExp('^Claude Max ' + failed + read));
      await expect(row(3)).toHaveAccessibleName(new RegExp('^Claude Pro ' + failed + read));
      await expect(row(4)).toHaveAccessibleName(new RegExp('^Codex .*' + none + earlier));
      await expect(page.locator('.te-glance-read').nth(2)).toHaveAttribute('title', 'Max · ' + failed + read);
      await expect(page.locator('.te-glance-read').nth(4)).toHaveAttribute('title', new RegExp(none + earlier + '$'));
    }
    // A reading of another day is written as its date, which fits where the word would not.
    const data = build(five);
    failRead(data.projection.rows.find(row => row.id === 'antigravity').accounts[0], '2026-11-03T12:00:00Z');
    expect(await receive('display', { data })).toBe(true);
    await settle(page);
    await expect(page.locator('.te-glance-read').nth(1)).toHaveText('11/3');
    await expect(page.locator('.te-glance-read').nth(1)).toHaveAttribute('title', failed + (zh ? '昨天' : 'yesterday'), { ignoreCase: true });
    expect(await uncut(page.locator('.te-glance-row strong > .te-reading-name, .te-glance-row strong small'))).toBe(true);
  });

  test(`#2733: from five rows the label of a wallet is read whole beside its amount (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const wallets = [['deepseek', 'DeepSeek', 'API', ['w', 50, 60]], ['openrouter', 'OpenRouter', 'API', ['w', 50, 60]]];
    for (const [count, members] of [[5, [codex, max, zcode]], [8, [codex, max, zcode, antigravity, kimi, gemini]]]) {
      const data = scene([...members, ...wallets]);
      asWallet(data, 'deepseek', 3.4);
      asWallet(data, 'openrouter', 128);
      expect(await receive('display', { data })).toBe(true);
      await settle(page);
      await page.screenshot({ path: testInfo.outputPath(`glance-wallet-rows-${count}-${name}.png`) });
      await expect(page.locator('.te-glance-row')).toHaveCount(count);
      const labels = page.locator('.te-glance-wallet-label'), amounts = page.locator('.te-glance-wallet b');
      await expect(labels).toHaveText(Array(2).fill(zh ? '钱包余额' : 'Wallet balance'));
      await expect(amounts).toHaveText(zh ? ['US$3.40', 'US$128.00'] : ['$3.40', '$128.00']);
      expect(await uncut(labels)).toBe(true);
      expect(await uncut(page.locator('.te-glance-wallet .te-reading-clip'))).toBe(true);
      const label = await boxes(page, '.te-glance-wallet-label'), amount = await boxes(page, '.te-glance-wallet b');
      const names = await boxes(page, '.te-glance-row:has(.te-glance-wallet) strong');
      for (const index of [0, 1]) {
        expect([label[index].x, amount[index].x]).toEqual([150, 246]);
        expect(label[index].right).toBeLessThan(amount[index].x);
        expect(names[index].right).toBeLessThan(label[index].x);
      }
    }
  });

  test(`#2733: a waiting row says what opening it shows, whole and above the row line (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const build = members => {
      const data = scene(members);
      const waiting = data.projection.rows.find(row => row.id === 'claude');
      waiting.consent = 'unset'; waiting.accounts = [];
      failRead(data.projection.rows.find(row => row.id === 'antigravity').accounts[0]);
      Object.assign(data.projection.rows.find(row => row.id === 'gemini').accounts[0].windows[0], { remainingPercent: 0, full: true });
      return data;
    };
    const state = page.locator('.te-glance-state');
    // The words sit above the row line (the row's own bottom edge), with at least 3 to spare.
    const spare = () => state.evaluate(node => node.closest('.te-glance-row').getBoundingClientRect().bottom -
      Math.max(...[node, ...node.querySelectorAll('small')].map(part => part.getBoundingClientRect().bottom)));
    const four = build([codex, max, antigravity, gemini]), five = build([codex, max, antigravity, gemini, kimi]);
    for (const [count, data, words] of [[4, four, zh ? '还没读 · 打开看要读什么' : 'not read yet · see what first'], [5, five, zh ? '等你同意' : 'waiting for consent']]) {
      expect(await receive('display', { data })).toBe(true);
      for (const theme of ['day', 'night']) {
        expect(await receive('appearance', { ...appearance, theme, locale })).toBe(true);
        await settle(page);
        await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished)));
        const finish = theme === 'day' ? 'silver' : 'black';
        await page.screenshot({ path: testInfo.outputPath(`glance-failed-waiting-overage-rows-${count === 4 ? '' : count + '-'}${finish}-${name}.png`) });
      }
      await expect(page.locator('.te-glance-row')).toHaveCount(count);
      expect(await state.first().evaluate(node => node.firstChild.textContent)).toBe(words);
      expect(await uncut(state.first())).toBe(true);
      await expect(state.first()).not.toContainText(/key|number|编号|按键/i);
      await expect(state.first().locator(':scope > small')).toHaveCount(count === 4 ? 1 : 0);
      expect(await spare()).toBeGreaterThanOrEqual(3);
    }
    // Two found sources share the one second line.
    expect(await receive('detected', { tools: [{ id: 'claude', name: 'Claude', detected: true, quotaSources: ['runtime', 'status'] }] })).toBe(true);
    expect(await receive('display', { data: four })).toBe(true);
    await settle(page);
    await expect(state.first().locator(':scope > small > small')).toHaveCount(2);
    expect(await spare()).toBeGreaterThanOrEqual(3);
  });
}

// #2733, design review of ba5446dd.
const spent = (data, id, index = 0, full = true) => Object.assign(data.projection.rows.find(row => row.id === id).accounts[0].windows[index], { remainingPercent: 0, full });
// Each text stays inside its own box and left of the column's right limit.
const inside = locator => locator.evaluateAll(nodes => {
  const glass = document.querySelector('.te-top').getBoundingClientRect();
  return nodes.map(node => {
    const clip = node.closest('.te-reading-clip'), box = node.getBoundingClientRect();
    return { over: clip.scrollWidth - clip.clientWidth, past: Math.max(0, box.right - clip.getBoundingClientRect().right, box.right - glass.x - 330) };
  });
});
const finishes = async (page, receive, locale, check) => {
  for (const theme of ['day', 'night']) {
    expect(await receive('appearance', { ...appearance, theme, locale })).toBe(true);
    await settle(page);
    await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations({ subtree: true }).map(animation => animation.finished)));
    await check(theme === 'day' ? 'silver' : 'black');
  }
};

for (const locale of ['en', 'zh-CN']) {
  const zh = locale === 'zh-CN', name = zh ? 'zh' : 'en';

  test(`#2733: from five rows a quota now billed says so with its return time (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    for (const [count, members] of [[5, [codex, max, zcode, antigravity, gemini]], [8, [codex, max, pro, zcode, antigravity, kimi, grok, gemini]]]) {
      const data = scene(members);
      spent(data, 'gemini');
      expect(await receive('display', { data })).toBe(true);
      await finishes(page, receive, locale, async finish => {
        await page.screenshot({ path: testInfo.outputPath(`glance-billed-rows-${count}-${finish}-${name}.png`) });
        await expect(page.locator('.te-glance-row')).toHaveCount(count);
        const row = page.locator('.te-glance-row').filter({ hasText: 'Gemini' });
        const short = row.locator('[data-column=short]'), back = short.locator('[data-role=glance-back]');
        await expect(back).toHaveText(zh ? /^按量( · | )4时(后)?$/ : /^PAYG( · | )(in )?4h$/);
        for (const { over, past } of await inside(back)) expect([over <= 0, past]).toEqual([true, 0]);
        // The same white as the week's number beside it.
        const color = locator => locator.evaluate(node => getComputedStyle(node).color);
        expect(await color(back)).toBe(await color(row.locator('[data-column=long] [data-role=reading-number]')));
        await expect(row.locator('[data-column=long] [data-role=reading-number]')).toHaveText('81%');
        await expect(row.locator('[data-column=long] [data-role=glance-back]')).toHaveText(zh ? '5天后' : 'in 5d');
      });
    }
  });

  test(`#2733: from five rows a long amount and a used-up month are shortened, never cut (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const month = ['kimi', 'Kimi', 'Pro', ['m', 0, 500]];
    const wallets = [['deepseek', 'DeepSeek', 'API', ['w', 50, 60]], ['openrouter', 'OpenRouter', 'API', ['w', 50, 60]]];
    for (const [count, members] of [[5, [codex, max, month]], [8, [codex, max, month, zcode, antigravity, gemini]]]) {
      for (const currency of ['USD', 'CNY']) {
        for (const balances of [[2500, 12345.67], [123456789.01, 3.4]]) {
          const data = scene([...members, ...wallets]);
          wallets.forEach(([id], index) => { asWallet(data, id, balances[index]); data.projection.rows.find(row => row.id === id).accounts[0].credits.currency = currency; });
          expect(await receive('display', { data })).toBe(true);
          await finishes(page, receive, locale, async finish => {
            await page.screenshot({ path: testInfo.outputPath(`glance-long-rows-${count}-${currency}-${Math.round(balances[0])}-${finish}-${name}.png`) });
            await expect(page.locator('.te-glance-row')).toHaveCount(count);
            const texts = page.locator('.te-glance-wallet b, b.te-glance-used');
            await expect(texts).toHaveCount(3);
            // Half a point is the rounding of a text box, not a cut glyph.
            for (const { over, past } of await inside(texts)) expect([over <= 0, past < 0.5]).toEqual([true, true]);
          });
          const amounts = await page.locator('.te-glance-wallet b').allTextContents();
          // Cents go first; what is written is never more than the balance.
          if (balances[0] === 2500) {
            expect(amounts[0]).toMatch(/2,500(\.00)?$/);
            expect(amounts[1]).toMatch(/12,345(\.67)?$/);
          } else expect(amounts[0]).toMatch(zh ? /1\.2亿$/ : /123\.4M$/);
        }
      }
      await expect(page.locator('b.te-glance-used')).toHaveText(zh ? /^月 · 20天(20时)?后$/ : /^mo · in 20d( 20h)?$/);
    }
  });

  test(`#2733: one subscription does not say it lasts for a listed count that is ahead of pace (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const line = page.locator('[data-role=glance-conclusion] > span'), lanes = page.locator('[data-role=tape-lane]');
    expect(await receive('display', { data: scene([zcode]) })).toBe(true);
    await finishes(page, receive, locale, async finish => {
      await page.screenshot({ path: testInfo.outputPath(`glance-one-subscriptions-${finish}-${name}.png`) });
      await expect(page.locator('.te-glance-row')).toContainText(['', '', 'MCP']);
      await expect(line).toHaveText(zh ? '5时和周都够用到下次重置' : '5h and week last to their reset');
      expect(await page.locator('[data-role=glance-conclusion]').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await expect(lanes).toHaveCount(2);
      await expect(page.locator('[data-role=quota-tape]')).not.toContainText('MCP');
    });
    // On pace, the count does not change the sentence or the strip.
    const calm = scene([['zai', 'ZCode', 'GLM Pro', ['h', 68, 3.1], ['w', 61, 96], ['mcp', 80, 300]]]);
    expect(await receive('display', { data: calm })).toBe(true);
    await settle(page);
    await expect(line).toHaveText(zh ? '够用到下次重置' : 'Lasts to the reset');
    await expect(lanes).toHaveCount(3);
  });
}

// #2733, design review of 1ec2ba5c.
for (const locale of ['en', 'zh-CN']) {
  const zh = locale === 'zh-CN', name = zh ? 'zh' : 'en';
  const kimiMonth = ['kimi', 'Kimi', 'Pro', ['m', 40, 284]];
  const account = (data, id) => data.projection.rows.find(row => row.id === id).accounts[0];
  const states = [
    // The kept window has the most left, so the row itself still has a current reading.
    ['kept-five', [['codex', 'Codex', 'Pro 200', ['h', 80, 3], ['w', 38, 111]], max], data => Object.assign(account(data, 'codex').windows[0], { current: false }), zh ? /^\d\d:\d\d 读到$/ : /^read \d\d:\d\d$/],
    ['kept-week', [['codex', 'Codex', 'Pro 200', ['h', 38, 3], ['w', 80, 111]], max], data => Object.assign(account(data, 'codex').windows[1], { current: false }), zh ? /^\d\d:\d\d 读到$/ : /^read \d\d:\d\d$/],
    ['month-unknown', [kimiMonth, codex], data => Object.assign(account(data, 'kimi').windows[0], { resetsAt: null }), zh ? /^月 · 时间未知$/ : /^mo · unknown$/],
    ['month-billed', [kimiMonth, codex], data => Object.assign(account(data, 'kimi').windows[0], { remainingPercent: 0, full: true }), zh ? /^月 · 按量 11天$/ : /^mo · PAYG 11d$/],
  ];

  test(`#2733: with two to four rows a small line stays in its column (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    for (const [state, members, change, words] of states) {
      for (const all of [members, [...members, zcode], [...members, zcode, antigravity]]) {
        const data = scene(all);
        change(data);
        expect(await receive('display', { data })).toBe(true);
        await finishes(page, receive, locale, async finish => {
          await page.screenshot({ path: testInfo.outputPath(`glance-${state}-rows-${all.length}-${finish}-${name}.png`) });
          await expect(page.locator('.te-glance-row')).toHaveCount(all.length);
          const lines = await page.locator('.te-glance-row .te-value > small').evaluateAll(nodes => {
            const glass = document.querySelector('.te-top').getBoundingClientRect();
            return nodes.map(node => {
              const range = document.createRange(); range.selectNodeContents(node);
              return { text: node.textContent, column: node.closest('[data-column]').dataset.column, right: range.getBoundingClientRect().right - glass.x };
            });
          });
          for (const line of lines) expect(line.right, line.text).toBeLessThanOrEqual(line.column === 'short' ? 240 : 330);
          expect(lines.some(line => words.test(line.text)), `${state} ${all.length} ${finish} ${JSON.stringify(lines)}`).toBe(true);
        });
      }
    }
  });

  test(`#2733: with no current reading the last line speaks of no other subscription (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    for (const [kind, retain] of [['failed', failRead], ['old', own => Object.assign(own, { valueState: 'retained', observedAt: '2026-11-04T09:00:00Z' })]]) {
      for (const members of [[codex, max, pro, zcode, antigravity], [codex, max, pro, zcode, antigravity, kimi, gemini, grok]]) {
        const data = scene(members);
        for (const row of data.projection.rows) row.accounts.forEach(own => retain(own));
        expect(await receive('display', { data })).toBe(true);
        await finishes(page, receive, locale, async finish => {
          await page.screenshot({ path: testInfo.outputPath(`glance-none-current-${kind}-rows-${members.length}-${finish}-${name}.png`) });
          await expect(page.locator('[data-role=tape-lane]')).toHaveCount(0);
          await expect(page.locator('[data-role=glance-lanes-rest]')).toHaveText(zh ? `${members.length} 个都没有当前读数` : `None of the ${members.length} has a current reading`);
          await expect(page.locator('[data-role=te-screen]')).not.toContainText(zh ? '其余' : /\bother\b/);
        });
      }
    }
  });
}

// #2733, design round 4 at 6fa9a59d: R1 (the time a kept figure was read), R2 with F1 (the sentences), R3 (wide times).
for (const locale of ['en', 'zh-CN']) {
  const zh = locale === 'zh-CN', name = zh ? 'zh' : 'en';
  const account = (data, id) => data.projection.rows.find(row => row.id === id).accounts[0];
  const spanWords = zh ? /天内没有已知变化/ : /No known changes/;

  test(`#2733 R1: with two to four rows a kept figure says when it was read (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    for (const [kind, windows, index] of [['five', [['h', 80, 3], ['w', 38, 111]], 0], ['week', [['h', 38, 3], ['w', 80, 111]], 1]]) {
      const members = [['codex', 'Codex', 'Pro 200', ...windows], max];
      for (const [day, observedAt, when] of [['', '2026-11-04T11:40:00Z', '11:40'], ['-yesterday', '2026-11-03T11:40:00Z', '11/3']]) {
        for (const all of [members, [...members, zcode], [...members, zcode, antigravity]]) {
          const data = scene(all);
          Object.assign(account(data, 'codex').windows[index], { current: false, observedAt });
          expect(await receive('display', { data })).toBe(true);
          await finishes(page, receive, locale, async finish => {
            await page.screenshot({ path: testInfo.outputPath(`glance-kept-${kind}${day}-rows-${all.length}-${finish}-${name}.png`) });
            const line = page.locator('.te-glance-row .te-value.te-muted > small');
            await expect(line).toHaveText(zh ? `${when} 读到` : `read ${when}`);
            expect(await uncut(line)).toBe(true);
            await expect(page.locator('[data-role=te-screen]')).not.toContainText(zh ? /没有当前读数|没有读数/ : /no reading/i);
            await expect(page.locator('[data-role=te-screen]')).not.toContainText(spanWords);
          });
        }
      }
    }
  });

  test(`#2733 R2 and F1: the sentences claim no more than is known (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const conclusion = page.locator('[data-role=glance-conclusion]'), rest = page.locator('[data-role=glance-lanes-rest]');
    const fits = () => conclusion.evaluate(node => node.scrollWidth <= node.clientWidth);
    const five = [codex, max, pro, zcode, antigravity], eight = [...five, kimi, gemini, grok];
    for (const members of [five, eight]) {
      for (const [kind, retain, words] of [['old', own => Object.assign(own, { valueState: 'retained', observedAt: '2026-11-04T09:00:00Z' }), zh ? '没有当前读数' : 'No current reading'],
        ['failed', failRead, zh ? '现在都读不到' : 'Nothing can be read now']]) {
        const data = scene(members);
        for (const row of data.projection.rows) row.accounts.forEach(own => retain(own));
        expect(await receive('display', { data })).toBe(true);
        await settle(page);
        await page.screenshot({ path: testInfo.outputPath(`glance-none-current-${kind}-rows-${members.length}-${name}.png`) });
        await expect(conclusion).toHaveText(words);
        expect(await fits()).toBe(true);
      }
    }
    // Current readings with ordinary resets ahead, and rows nobody judged.
    const data = scene([kimi, max, pro, zcode, antigravity], { judged: false });
    for (const id of ['zai', 'antigravity', 'claude']) for (const own of data.projection.rows.find(row => row.id === id).accounts) failRead(own);
    expect(await receive('display', { data })).toBe(true);
    await settle(page);
    await expect(conclusion).toHaveText(zh ? '还看不出会提前用完' : 'Nothing looks set to run out early');
    await expect(rest).toHaveText(zh ? '其余 4 个看不出会提前用完' : 'No early run-out known for the other 4');
    expect(await fits()).toBe(true);
    expect(await uncut(rest)).toBe(true);
    await expect(page.locator('[data-role=te-screen]')).not.toContainText(spanWords);
  });

  test(`#2733 R3: with five and eight rows a wide time cuts no name or plan (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    for (const [hours, minutes] of [['09', '00'], ['08', '08'], ['20', '48']]) {
      await page.clock.setFixedTime(new Date(`2026-11-04T${hours === '20' ? '21' : '12'}:00:00Z`));
      for (const members of [[codex, max, pro, zcode, antigravity], [codex, max, pro, zcode, antigravity, kimi, gemini, grok]]) {
        const data = scene(members);
        for (const row of data.projection.rows) row.accounts.forEach(own => Object.assign(own, { valueState: 'retained', observedAt: `2026-11-04T${hours}:${minutes}:00Z` }));
        expect(await receive('display', { data })).toBe(true);
        await finishes(page, receive, locale, async finish => {
          await page.screenshot({ path: testInfo.outputPath(`glance-none-current-old-rows-${members.length}-${hours}${minutes}-${finish}-${name}.png`) });
          const read = await page.evaluate(([at, locale]) => new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false }),
            [`2026-11-04T${hours}:${minutes}:00Z`, locale]);
          await expect(page.locator('.te-glance-read').first()).toHaveText(read);
          expect(await uncut(page.locator('.te-glance-row strong > .te-reading-name, .te-glance-row strong small'))).toBe(true);
          await expect(page.locator('.te-glance-row strong small:not(.te-glance-read)')).toHaveText(['Max', 'Pro']);
        });
      }
    }
  });
}

// #2733, review of 239057e0: from five rows no cell shows another window under a column title without naming it.
for (const locale of ['en', 'zh-CN']) {
  const zh = locale === 'zh-CN', name = zh ? 'zh' : 'en';
  const row = (page, member) => page.locator('[data-role=glance-row-open]').filter({ hasText: member });
  const cell = (page, member, column) => row(page, member).locator(`.te-glance-dense[data-column=${column}]`);
  // Claude Max has a model's week tighter than its plan week.
  const scoped = data => {
    const own = data.projection.rows.find(entry => entry.id === 'claude').accounts[0];
    own.windows.push({ ...own.windows[1], id: 'extra', poolKey: 'models', remainingPercent: 5, label: { en: 'Extra model', zh: '专项型号' } });
    return data;
  };
  const members = [['codex', 'Codex', 'Pro 200', ['d', 20, 9], ['w', 38, 111]], max, ['claude', 'Claude', 'Pro', ['h', 90, 4], ['d', 5, 9], ['w', 18, 21]],
    zcode, ['antigravity', 'Antigravity', 'Pro', ['h', 70, 2], ['t', 55, 50]]];
  const more = [kimi, ['gemini', 'Gemini', 'Ultra', ['d', 90, 9], ['w', 10, 120]], ['grok', 'Grok', 'Pro', ['d', 0, 9], ['w', 80, 100]]];

  test(`#2733: from five rows a cell holds the window its title names, or says which it holds (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    for (const all of [members, [...members, ...more]]) {
      expect(await receive('display', { data: scoped(scene(all)) })).toBe(true);
      await settle(page);
      await page.screenshot({ path: testInfo.outputPath(`glance-titles-rows-${all.length}-${name}.png`) });
      await expect(page.locator('.te-glance-labels small')).toHaveText(zh ? ['5时', '周'] : ['5h', 'Week']);
      // The plan's own window takes the cell from a tighter daily one, which is named as left out (#2932).
      const pro = cell(page, /Pro(?! 200)/, 'short').and(page.locator('[data-reading$=":h"]'));
      await expect(pro).toContainText('90%');
      await expect(pro).toHaveAttribute('title', zh ? '每日更紧，这里没显示' : 'Daily is tighter, not shown here');
      // The model's tighter week is left out, and the cell says so to the pointer and to a screen reader.
      const week = cell(page, 'Max', 'long'), hidden = zh ? '专项型号更紧，这里没显示' : 'Extra model is tighter, not shown here';
      await expect(week).toHaveAttribute('data-reading', /:w$/);
      await expect(week).toContainText('71%');
      await expect(week).toHaveAttribute('title', hidden);
      await expect(row(page, 'Max')).toHaveAccessibleName(new RegExp(hidden));
      // Without a 5-hour or week of its own, the window is named in short on the row and in full off it.
      for (const [member, column, word, full] of [['Codex', 'short', zh ? '日' : 'day', zh ? '每日' : 'Daily'],
        ['Antigravity', 'long', zh ? '3天' : '3d', zh ? '三天' : 'Three days'],
        ...(all.length > 5 ? [['Gemini', 'short', zh ? '日' : 'day', zh ? '每日' : 'Daily'], ['Grok', 'short', zh ? '日' : 'day', zh ? '每日' : 'Daily']] : [])]) {
        const own = cell(page, member, column);
        // In Chinese "3天 · 3天后" has no room, so the wait stands alone.
        await expect(own.locator('[data-role=glance-back]')).toHaveText(zh && word === '3天' ? '3天后' : new RegExp(`^${word}($| )`));
        await expect(own).toHaveAttribute('title', full);
        await expect(row(page, member)).toHaveAccessibleName(new RegExp(full));
        expect(await uncut(own.locator('.te-reading-clip'))).toBe(true);
      }
      await expect(page.locator('.te-glance-row')).toHaveCount(all.length);
    }
  });

  test(`#2733: a month used up for more than 30 days still says when it is back (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const line = page.locator('[data-role=glance-conclusion]');
    expect(await receive('display', { data: scene([['kimi', 'Kimi', 'Plus', ['m', 0, 732]]]) })).toBe(true);
    await settle(page);
    await expect(line).toContainText('Kimi');
    await expect(line).toContainText(zh ? /12月5日|12\/5/ : /Dec 5|12\/5/);
  });

  test(`#2733: focus stays on its row through a repaint (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const others = [['cursor', 'Cursor', 'Pro', ['w', 44, 50]], ['grok', 'Grok', 'Pro', ['m', 5, 400, 40]], ['minimax', 'MiniMax', 'Pro', ['w', 0, 60]]];
    const many = left => scene([['codex', 'Codex', 'Pro 200', ['w', left, 111]], max, pro, zcode, antigravity, kimi, gemini, ...others]);
    expect(await receive('display', { data: many(38) })).toBe(true);
    const rest = page.locator('[data-role=glance-rest]');
    await rest.focus();
    expect(await receive('display', { data: many(37) })).toBe(true);
    await expect(page.locator('.te-glance-row').first()).toContainText('37%');
    await expect(rest).toBeFocused();
    // One subscription: every row opens the same one, and each row is its own target.
    const one = left => scene([['zai', 'ZCode', 'GLM Pro', ['h', left, 3.1], ['w', 61, 96], ['mcp', 2, 300]]]);
    expect(await receive('display', { data: one(68) })).toBe(true);
    const second = page.locator('[data-role=glance-row-open]').nth(1);
    await second.focus();
    const window = await second.getAttribute('data-window');
    expect(await receive('display', { data: one(67) })).toBe(true);
    await expect(page.locator('.te-glance-row').filter({ hasText: '67%' })).toHaveCount(1);
    await expect(page.locator(`[data-role=glance-row-open][data-window="${window}"]`)).toBeFocused();
  });
}

// #2733: three text faults in the pictures of 1ce9f2e4.
for (const locale of ['en', 'zh-CN']) {
  const zh = locale === 'zh-CN';
  const show = async (page, receive, members) => {
    expect(await receive('display', { data: scene(members) })).toBe(true);
    await settle(page);
  };

  test(`#2733: with everything used up the line keeps its time (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const words = page.locator('[data-role=glance-conclusion] .te-name');
    await show(page, receive, [['codex', 'Codex', 'Pro', ['w', 0, 1]]]);
    const time = await page.evaluate(([at, locale]) => new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false }),
      [new Date(now.getTime() + HOUR).toISOString(), locale]);
    await expect(words).toHaveText(zh ? `现在都用不了 · 最早 Codex ${time} 恢复` : `None available · Codex back ${time}`);
    expect(await uncut(words)).toBe(true);
    if (zh) return;
    // A long name and a date leave no room for the opening words; the time stays, and the whole sentence is the tooltip.
    await show(page, receive, [['copilot', 'GitHub Copilot', 'Pro', ['m', 0, 732]]]);
    await expect(words).toHaveText(/^GitHub Copilot back Dec [4-6] \d\d:\d\d$/);
    expect(await uncut(words)).toBe(true);
    await expect(words).toHaveAttribute('title', /^None available · GitHub Copilot back Dec /);
  });

  test(`#2733: the run-out beside a single subscription's window is whole, without its basis (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const pace = page.locator('.te-glance-pace').first();
    for (const [window, words] of [[['h', 40, 4, 2], zh ? /^约 \d\d:\d\d 用完$/ : /^Runs out ~\d\d:\d\d$/],
      [['m', 40, 480, 240], zh ? /^约 11月1[3-5]日 \d\d:\d\d 用完$/ : /^Out ~Nov 1[3-5] \d\d:\d\d$/]]) {
      await show(page, receive, [['kimi', 'Kimi', 'Pro', window]]);
      await expect(pace).toHaveText(words);
      expect(await pace.evaluate(node => node.scrollHeight <= node.clientHeight && node.scrollWidth <= node.clientWidth)).toBe(true);
    }
  });

  test(`#2733: a three-day window does not read its length twice (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const cell = page.locator('.te-glance-dense[data-reading$=":t"]');
    for (const [left, words] of [[80, zh ? '3天后' : '3d · in 3d'], [100, zh ? '3天后' : 'in 3d']]) {
      await show(page, receive, [codex, max, pro, zcode, ['antigravity', 'Antigravity', 'Pro', ['t', left, 62]]]);
      await expect(cell.locator('[data-role=glance-back]')).toHaveText(words);
      expect(await uncut(cell.locator('.te-reading-clip'))).toBe(true);
    }
  });
}

// #2067: the order of the Glance conclusion, and what a long line gives up. Fixed zone: the words name clock times and days.
test.describe('#2067 Glance conclusion and row states', () => {
  test.use({ timezoneId: 'UTC' });
  const conclusionOf = page => page.locator('[data-role=glance-conclusion]');
  const pair = () => { const data = readings(); data.projection.rows = data.projection.rows.slice(0, 2); return data; };

  for (const locale of ['en', 'zh-CN']) {
    const zh = locale === 'zh-CN';

    test(`#2067: a later run-out goes ahead of an ordinary reset, and a used-up week is said when it is back (${locale})`, async ({ page }) => {
      const { receive } = await open(page, 'day', locale);
      const line = conclusionOf(page);
      let data = pair();
      let account = data.projection.rows[0].accounts[0];
      let [session, week] = account.windows;
      session.resetsAt = '2026-11-04T16:00:00Z';
      week.resetsAt = '2026-11-05T15:00:00Z';
      data.details.forecasts = [{ source: data.projection.rows[0].id, subscriptionRef: account.subscriptionRef, windowId: session.id,
        runsOutAt: '2026-11-04T14:00:00Z', pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
      expect(await receive('display', { data })).toBe(true);
      await expect(line.locator('b')).toHaveText('Codex');
      await expect(line.locator('[data-estimate=true]')).toHaveAttribute('title', zh ? /^5 小时额度约 14:00 用完/ : /^5-hour runs out ~14:00/);
      data = pair();
      week = data.projection.rows[0].accounts[0].windows[1];
      Object.assign(week, { remainingPercent: 0, resetsAt: '2026-11-05T15:00:00Z' });
      expect(await receive('display', { data })).toBe(true);
      await expect(line.locator('b')).toHaveText('Codex');
      await expect(line.locator('[data-estimate=false]')).toContainText(zh ? '恢复' : 'back');
    });

    test(`#2067: the line says the weekly quota runs out, not only its title (${locale})`, async ({ page }) => {
      const { receive } = await open(page, 'day', locale);
      for (const [runsOutAt, words] of [['2026-11-04T14:00:00Z', zh ? '每周额度约 14:00 用完' : 'weekly runs out ~14:00'],
        ['2026-11-05T14:00:00Z', zh ? '每周额度约 周四 14:00 用完' : 'weekly runs out ~Thu 14:00']]) {
        const data = pair();
        const [row] = data.projection.rows, [account] = row.accounts, [session, week] = account.windows;
        session.resetsAt = week.resetsAt = '2026-11-06T15:00:00Z';
        data.details.forecasts = [{ source: row.id, subscriptionRef: account.subscriptionRef, windowId: week.id,
          runsOutAt, pace: 'tight', basis: 'recent-rate', observedAt: account.observedAt }];
        expect(await receive('display', { data })).toBe(true);
        await settle(page);
        await expect(conclusionOf(page).locator('span[data-estimate]')).toHaveText(words);
        expect(await conclusionOf(page).evaluate(node => node.scrollWidth <= node.clientWidth && node.querySelector('b').scrollWidth <= node.querySelector('b').clientWidth)).toBe(true);
      }
    });

    test(`#2067: a pay-as-you-go return gives up its bracket before the name (${locale})`, async ({ page }) => {
      const { receive } = await open(page, 'day', locale);
      const data = readings();
      data.projection.rows[3].name = { en: 'Synthetic subscription with a long name', zh: 'Synthetic subscription with a long name' };
      expect(await receive('display', { data })).toBe(true);
      await settle(page);
      const line = conclusionOf(page);
      await expect(line.locator('span[data-estimate]')).toHaveText(zh ? '13:00 恢复额度' : 'back within quota 13:00');
      const full = zh ? '13:00 恢复额度（现在按量付费）' : 'back within quota 13:00 (pay-as-you-go now)';
      await expect(line.locator('span[data-estimate]')).toHaveAttribute('title', full);
      await expect(line).toHaveAccessibleName(`Synthetic subscription with a long name ${full}`);
    });

    test(`#2067: the Glance row shows a compact reserve (${locale})`, async ({ page }) => {
      const { receive } = await open(page, 'day', locale);
      const data = pair();
      const account = data.projection.rows[0].accounts[0];
      account.plan.name = { en: 'Pro 200', zh: 'Pro 200' };
      data.details.subscriptions = [{ subscriptionRef: account.subscriptionRef, credits: null, resetCounts: [], today: [], resetCards: { state: 'complete', count: 1,
        truncated: false, sources: [], items: [{ id: '1'.padStart(64, '0'), expiresAt: '2026-11-07T12:00:00Z' }] } }];
      expect(await receive('display', { data })).toBe(true);
      await expect(page.locator('.te-glance-row .te-glance-plan').first()).toHaveText(zh ? 'Pro 200 · 可重置 1' : 'Pro 200 · res. 1');
    });

    for (const theme of ['day', 'night']) {
      test(`#2067: an announced or confirmed reset keeps its name and its status (${locale}, ${theme})`, async ({ page }, testInfo) => {
        const { receive } = await open(page, theme, locale);
        const line = conclusionOf(page), text = line.locator('span[data-estimate]');
        const days = [['today', '2026-11-04T16:00:00Z', '16:00'], ['later', '2026-11-06T16:00:00Z', zh ? '周五 16:00' : 'Fri 16:00']];
        const show = async (status, name, at, id) => {
          const data = pair();
          const [row] = data.projection.rows;
          row.name = { en: name, zh: name };
          data.details.forecasts = [];
          data.details.resetEvents = [{ version: 1, id, rowId: row.id, provider: 'openai', status,
            publishedAt: '2026-11-04T11:00:00Z', expiresAt: '2026-11-09T11:00:00Z', schedule: { from: at, through: at, precision: 'deadline' },
            source: { kind: 'publication', publicationId: '0123456789abcdef01234567' } }];
          expect(await receive('display', { data })).toBe(true);
          await settle(page);
        };
        const words = (status, time) => {
          const bracket = status === 'announced' ? (zh ? '（待确认）' : ' (unconfirmed)') : (zh ? '（已确认）' : ' (confirmed)');
          // #2919: a cut announced line drops its bracket ("announced" says it); a cut confirmed line keeps it and drops "extra".
          const announced = status === 'announced';
          const sentence = announced ? (zh ? `官方公告 ${time} 重置` : `announced reset ${time}`) : (zh ? `${time} 额外重置` : `extra reset ${time}`);
          return { full: sentence + bracket, bracket, short: announced ? sentence : (zh ? `${time} 重置` : `reset ${time}`) + bracket };
        };
        const fit = () => line.evaluate(node => {
          const name = node.querySelector('b'), bracket = node.querySelector('small').getBoundingClientRect();
          return { nameWhole: name.scrollWidth <= name.clientWidth, lineWhole: node.scrollWidth <= node.clientWidth,
            statusShown: bracket.width > 0 && bracket.right <= node.getBoundingClientRect().right };
        });
        for (const status of ['announced', 'confirmed']) for (const name of ['Codex', 'Claude Code', 'Gemini CLI']) for (const [day, at, time] of days) {
          await show(status, name, at, `${status}-${day}-${name.length}`);
          const { full, short, bracket } = words(status, time), scene = `${status} ${name} ${day}`;
          await expect(line.locator('b'), scene).toHaveText(name);
          await expect(text, scene).toHaveAttribute('title', full);
          expect([full, short], scene).toContain(await text.textContent());
          const statusShown = status === 'confirmed' || await text.textContent() === full;
          expect(await fit(), scene).toEqual({ nameWhole: true, lineWhole: true, statusShown });
          await expect(line, scene).toHaveAccessibleName(`${name} ${full}`);
          // A word is dropped only when the whole sentence does not fit beside the name.
          if (await text.textContent() === short) expect(await text.evaluate((node, [whole, bracket]) => {
            const words = node.firstChild, small = node.querySelector('small'), shown = [words.textContent, small.textContent, node.hasAttribute('data-tight')];
            [words.textContent, small.textContent] = [whole.slice(0, -bracket.length), bracket];
            node.removeAttribute('data-tight');
            const heading = node.closest('h2'), name = heading.querySelector('b');
            const cut = heading.scrollWidth > heading.clientWidth || name.scrollWidth > name.clientWidth;
            [words.textContent, small.textContent] = shown;
            node.toggleAttribute('data-tight', shown[2]);
            return cut;
          }, [full, bracket]), scene).toBe(true);
          if (name === 'Codex' && day === 'today') await page.screenshot({
            path: testInfo.outputPath(`conclusion-${status}-reset-${theme === 'day' ? 'silver' : 'black'}-${zh ? 'zh' : 'en'}.png`) });
        }
        // A very long name: the word goes first, the name is shortened last, the status stays.
        const long = 'Synthetic subscription with a long name';
        for (const status of ['announced', 'confirmed']) {
          await show(status, long, days[1][1], `${status}-long`);
          const { full, short } = words(status, days[1][2]);
          await expect(text, status).toHaveText(short);
          expect(await fit(), status).toEqual({ nameWhole: false, lineWhole: true, statusShown: status === 'confirmed' });
          await expect(line, status).toHaveAccessibleName(`${long} ${full}`);
        }
      });
    }

    test(`#2067: a failed read is said apart from an old reading, with its day (${locale})`, async ({ page }) => {
      const { receive } = await open(page, 'day', locale);
      // [reading taken, failed row, old row]
      for (const [observedAt, failed, old] of [
        ['2026-11-04T11:35:00Z', zh ? '读不到 · 上次 11:35' : "Can't read · last 11:35", zh ? /^25\s?分.*前$/ : /^25\s?m.* ago$/],
        ['2026-11-04T02:00:00Z', zh ? '读不到 · 上次 02:00' : "Can't read · last 02:00", zh ? '上次 02:00' : 'Last 02:00'],
        ['2026-11-03T10:00:00Z', zh ? '读不到 · 上次 昨天' : "Can't read · last yday", zh ? '上次 昨天' : 'Last yesterday'],
      ]) {
        const data = pair();
        const [broken, quiet] = data.projection.rows;
        broken.state = 'failed';
        Object.assign(broken.accounts[0], { observedAt, valueState: 'retained', lastFailure: { code: 'network', at: '2026-11-04T11:59:00Z' } });
        quiet.state = 'stale';
        Object.assign(quiet.accounts[0], { observedAt, valueState: 'retained' });
        expect(await receive('display', { data })).toBe(true);
        const status = row => page.locator('.te-glance-row').filter({ hasText: row.name.en }).locator('.te-glance-plan');
        await expect(status(broken), observedAt).toHaveText(failed);
        await expect(status(quiet), observedAt).toHaveText(old);
      }
    });
  }
});

// #2932: the wording gaps left by the two-column layout.
// The words matching `words` are painted whole: nothing that clips them, and not the line itself, ends before they do.
const shownWhole = (locator, words) => locator.evaluate((root, words) => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    const found = node.data.match(new RegExp(words));
    if (!found) continue;
    const range = document.createRange();
    range.setStart(node, found.index);
    range.setEnd(node, found.index + found[0].length);
    const right = range.getBoundingClientRect().right;
    for (let part = node.parentElement; part !== root; part = part.parentElement)
      if (getComputedStyle(part).overflowX !== 'visible' && right > part.getBoundingClientRect().right + .5) return false;
    return right <= root.getBoundingClientRect().right + .5;
  }
  return false;
}, words);

for (const locale of ['en', 'zh-CN']) {
  const zh = locale === 'zh-CN', name = zh ? 'zh' : 'en';
  // Every quota used up; the first one back is a month, on a date more than a week away.
  const allUsed = (count, first) => scene([['kimi', first, 'Pro', ['m', 0, 732]], ...['codex', 'claude', 'zai', 'antigravity', 'gemini', 'grok', 'cursor']
    .slice(0, count - 1).map(id => [id, id, 'Pro', ['w', 0, 1500]])]);

  test(`#2932: with everything used up the date is whole, however long the name (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const line = page.locator('[data-role=glance-conclusion]');
    const date = zh ? '1[12]月\\d+日( \\d\\d:\\d\\d)? 恢复' : 'back Dec [4-6]( \\d\\d:\\d\\d)?';
    const day = zh ? '12月[4-6]日' : 'Dec [4-6]';
    // The sentence as it is written when there is room, and what is left of it for each name.
    const whole = who => new RegExp(zh ? `^现在都用不了 · 最早 ${who} ${day} \\d\\d:\\d\\d 恢复$` : `^None available · ${who} back ${day} \\d\\d:\\d\\d$`);
    const forms = [
      ['Kimi', whole('Kimi')],
      ['GitHub Copilot', new RegExp(zh ? `^GitHub Copilot ${day} \\d\\d:\\d\\d 恢复$` : `^GitHub Copilot back ${day} \\d\\d:\\d\\d$`)],
      ['GitHub Copilot Business Enterprise', new RegExp(zh ? `^GitHub Copilot Business Enterprise ${day} 恢复$` : `^GitHub Copilot Business Enterprise back ${day}$`)],
    ];
    for (const count of [5, 8]) {
      for (const [first, words] of forms) {
        expect(await receive('display', { data: allUsed(count, first) })).toBe(true);
        await settle(page);
        await page.screenshot({ path: testInfo.outputPath(`glance-all-used-rows-${count}-${first.length}-${name}.png`) });
        await expect(page.locator('.te-glance-row')).toHaveCount(count);
        await expect(line).toHaveText(words);
        expect(await shownWhole(line, date), `${count} ${first}`).toBe(true);
        expect(await line.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        // The whole sentence, with its clock, stays in the tooltip.
        await expect(line.locator('.te-name').first()).toHaveAttribute('title', whole(first));
      }
    }
  });

  test(`#2932: from five rows a tighter daily window that the 5-hour one stands before is named (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const left = window => zh ? `${window}更紧，这里没显示` : `${window} is tighter, not shown here`;
    const daily = left(zh ? '每日' : 'Daily'), model = left(zh ? '专项型号' : 'Extra model');
    const row = member => page.locator('[data-role=glance-row-open]').filter({ hasText: member });
    const short = member => row(member).locator('.te-glance-dense[data-column=short]');
    const members = [['codex', 'Codex', 'Pro 200', ['h', 90, 4], ['d', 5, 9]], ['claude', 'Claude', 'Max', ['h', 62, 3], ['d', 0, 9]],
      ['zai', 'ZCode', 'GLM Pro', ['h', 68, 3], ['d', 90, 9]], ['gemini', 'Gemini', 'Ultra', ['h', 80, 4], ['d', 30, 9]], antigravity];
    for (const all of [members, [...members, kimi, grok, ['cursor', 'Cursor', 'Pro', ['w', 44, 50]]]]) {
      const data = scene(all);
      // Gemini has a model's 5 hours tighter still: the daily window is named beside it, not hidden behind it.
      const own = data.projection.rows.find(entry => entry.id === 'gemini').accounts[0];
      own.windows.push({ ...own.windows[0], id: 'extra', poolKey: 'models', remainingPercent: 10, label: { en: 'Extra model', zh: '专项型号' } });
      expect(await receive('display', { data })).toBe(true);
      await settle(page);
      await expect(page.locator('.te-glance-row')).toHaveCount(all.length);
      // The daily limit is already used up on Claude. Gemini has two hidden limits, one specific to a model.
      await expect(short('Claude')).toContainText('62%');
      await expect(short('Gemini')).toContainText('80%');
      for (const [member, words] of [['Codex', daily], ['Claude', daily], ['Gemini', `${model} · ${daily}`]]) {
        await expect(short(member)).toHaveAttribute('data-reading', /:h$/);
        await expect(short(member)).toHaveAttribute('title', words);
        await expect(row(member)).toHaveAccessibleName(new RegExp(words));
      }
      // A daily window with more left is no news.
      await expect(short('ZCode')).not.toHaveAttribute('title');
      await expect(row('ZCode')).not.toHaveAccessibleName(new RegExp(daily));
    }
  });

  test(`#2932: with two to four rows a used-up month keeps its mark whole (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const words = zh ? '月 · 20天20时后' : 'mo · in 20d 20h';
    for (const full of [false, true]) {
      for (const others of [[codex], [codex, zcode], [codex, zcode, antigravity]]) {
        const data = scene([['kimi', 'Kimi', 'Pro', ['m', 0, 500]], ...others]);
        data.projection.rows.find(row => row.id === 'kimi').accounts[0].windows[0].full = full;
        expect(await receive('display', { data })).toBe(true);
        await settle(page);
        await page.screenshot({ path: testInfo.outputPath(`glance-month-mark-${full ? 'billed' : 'used'}-${others.length + 1}-${name}.png`) });
        const small = page.locator('.te-glance-row').filter({ hasText: 'Kimi' }).locator('.te-value > small');
        await expect(small).toHaveText(full ? (zh ? '月 · 按量 20天' : 'mo · PAYG 20d') : words);
        // The mark and the time are both painted whole, inside their column.
        expect(await small.evaluate(node => [node, ...node.querySelectorAll('*')].every(part => part.scrollWidth <= part.clientWidth))).toBe(true);
        const right = await small.evaluate(node => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getBoundingClientRect().right - document.querySelector('.te-top').getBoundingClientRect().x;
        });
        expect(right).toBeLessThanOrEqual(330);
      }
    }
  });

  test(`#2932: a three-day cell with a two-day wait never reads as two durations (${locale})`, async ({ page }) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const back = page.locator('.te-glance-dense[data-reading$=":t"] [data-role=glance-back]');
    for (const members of [[codex, max, pro, zcode], [codex, max, pro, zcode, kimi, gemini, grok]]) {
      // With quota left the Chinese column has no room for both; used up, the word and the wait stand apart.
      for (const [left, words] of [[80, zh ? '2天后' : '3d · in 2d'], [0, zh ? '3天 · 2天后' : '3d · in 2d']]) {
        expect(await receive('display', { data: scene([...members, ['antigravity', 'Antigravity', 'Pro', ['t', left, 48]]]) })).toBe(true);
        await settle(page);
        await expect(back).toHaveText(words);
        expect(await uncut(back)).toBe(true);
      }
    }
  });

  // From the review of #2733: the two pictures of a failed read in the lanes.
  test(`#2932: a failed read keeps a grey lane for its old value and says so where it has none (${locale})`, async ({ page }, testInfo) => {
    const { receive } = await open(page, 'day', locale);
    await page.evaluate(() => document.fonts.ready);
    const cannot = zh ? '读不到' : "Can't read";
    const data = scene([codex, max, antigravity]);
    const account = id => data.projection.rows.find(row => row.id === id).accounts[0];
    failRead(account('claude'));
    data.projection.rows.find(row => row.id === 'antigravity').state = 'failed';
    // #2990: only a failure the user must act on keeps a place without a value; this is the engine's placeholder.
    Object.assign(account('antigravity'), { route: 'unknown', valueState: 'none', windows: [], observedAt: null, lastFailure: { code: 'login_expired', at: '2026-11-04T11:59:00Z' } });
    expect(await receive('display', { data })).toBe(true);
    await settle(page);
    await page.screenshot({ path: testInfo.outputPath(`glance-failed-lanes-${name}.png`) });
    const lane = member => page.locator(`[data-role=tape-lane][aria-label="${member}"]`);
    // With an old value: the grey band without words; the quota row above names the failed read.
    await expect(lane('Claude').locator('.te-tape-retained').first()).toBeVisible();
    await expect(lane('Claude')).not.toContainText(cannot);
    await expect(page.locator('.te-glance-row').filter({ hasText: 'Claude' }).locator('.te-glance-plan')).toHaveText(zh ? /^读不到 · 上次 \d\d:\d\d$/ : /^Can't read · last \d\d:\d\d$/);
    // Without one: the lane says it.
    await expect(lane('Antigravity').locator('.te-tape-unread')).toHaveText(cannot);
    await expect(lane('Antigravity').locator('.te-tape-retained')).toHaveCount(0);
  });
}

// #2708: from five rows the tag behind the name of an expired row says its words, not the bare time.
// The engine's expiry notice is added to the fixture's verdict, which has none of its own.
async function showExpired(page, send, data, isOld) {
  const raw = JSON.parse(send('display', { data }));
  for (const account of raw.data.projection.rows.flatMap(row => row.accounts).filter(isOld)) for (const entry of account.quotaDisplay) entry.availabilityNotice = {
    priority: 3, showWithAvailable: true, heading: { en: 'Readings are out of date', zh: '读数已过期' } };
  expect(await page.evaluate(raw => window.modelPlanCockpit.receive(raw), JSON.stringify(raw))).toBe(true);
  await settle(page);
}

for (const locale of ['en', 'zh-CN']) {
  const zh = locale === 'zh-CN', name = zh ? 'zh' : 'en';

  test(`#2708: from five rows an expired row says when it was last read, whole and on its own line (${locale})`, async ({ page }, testInfo) => {
    const { send } = await open(page, 'day', locale);
    const observedAt = '2026-11-04T09:07:00Z';
    const read = await page.evaluate(([at, locale]) => new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false }), [observedAt, locale]);
    const twins = [['codex', 'Codex', 'Max', ['w', 38, 111]], ['codex', 'Codex', 'Pro', ['h', 90, 4], ['w', 18, 21]]];
    const tag = page.locator('.te-glance-expired');
    const rowsAt = () => boxes(page, '.te-glance-row');
    for (const [members, plan] of [[[kimi, zcode, antigravity, max, pro], null], [[...twins, zcode, antigravity, kimi], 'Max'],
      [[kimi, zcode, antigravity, max, pro, gemini, grok, ['cursor', 'Cursor', 'Pro', ['w', 44, 50]]], null]]) {
      for (const [at, words] of [[observedAt, zh ? `上次 ${read}` : `Last read ${read}`], [null, zh ? '读数过期' : 'Out of date']]) {
        // Nothing of the old reading is left to draw.
        const data = scene(members);
        const old = data.projection.rows[plan ? 0 : data.projection.rows.findIndex(row => row.id === 'kimi')].accounts[0];
        Object.assign(old, { valueState: 'none', windows: [], observedAt: at });
        data.details.forecasts = data.details.forecasts.filter(forecast => forecast.subscriptionRef !== old.subscriptionRef);
        await showExpired(page, send, data, account => account.subscriptionRef === old.subscriptionRef);
        await page.screenshot({ path: testInfo.outputPath(`glance-expired-rows-${members.length}-${plan ?? 'kimi'}-${at ? 'read' : 'never'}-${name}.png`) });
        await expect(page.locator('.te-glance-row')).toHaveCount(members.length);
        await expect(tag).toHaveText(words);
        const title = page.locator('.te-glance-row strong').filter({ has: tag });
        expect(await uncut(title.locator('.te-reading-name, small'))).toBe(true);
        // One line, behind the name, inside the screen; the row is as high as its neighbours.
        const [box] = await boxes(page, '.te-glance-expired'), line = await tag.evaluate(node => node.getClientRects().length);
        expect(line).toBe(1);
        expect(box.right).toBeLessThanOrEqual(330);
        expect(new Set((await rowsAt()).slice(1).map((row, index, all) => index ? row.y - all[index - 1].y : 0).filter(Boolean)).size).toBeLessThanOrEqual(1);
        if (plan) await expect(title.locator('small:not(.te-glance-read)')).toHaveText(plan);
        await expect(title.locator('xpath=..')).toHaveAccessibleName(new RegExp(words));
      }
    }
  });

  test(`#2708: an expired row that still draws grey numbers keeps its name, its tag and its numbers apart (${locale})`, async ({ page }, testInfo) => {
    const { send } = await open(page, 'day', locale);
    const observedAt = '2026-11-04T09:07:00Z';
    const read = await page.evaluate(([at, locale]) => new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false }), [observedAt, locale]);
    const words = zh ? `上次 ${read}` : `Last read ${read}`;
    // With a week only the 5-hour column is free and the words stand whole. With both columns drawn there may be no
    // room for them; then the bare time stays, and a screen reader still hears the words.
    for (const [first, roomy] of [[kimi, true], [['claude', 'Claude', 'Max', ['h', 62, 3], ['w', 71, 99]], false]]) {
      const data = scene([first, zcode, antigravity, gemini, grok]);
      const old = data.projection.rows[0].accounts[0];
      Object.assign(old, { valueState: 'retained', observedAt });
      await showExpired(page, send, data, account => account.subscriptionRef === old.subscriptionRef);
      await page.screenshot({ path: testInfo.outputPath(`glance-expired-grey-${first[0]}-${name}.png`) });
      const tag = page.locator('.te-glance-expired'), title = page.locator('.te-glance-row strong').filter({ has: tag });
      await expect(tag).toHaveText(roomy ? words : new RegExp(`^(${words}|${read})$`));
      expect(await uncut(title.locator('.te-reading-name, small'))).toBe(true);
      const [box] = await boxes(page, '.te-glance-row:has(.te-glance-expired) strong');
      for (const cell of await boxes(page, '.te-glance-row:has(.te-glance-expired) .te-glance-dense')) expect(box.right).toBeLessThanOrEqual(cell.x);
      await expect(title.locator('xpath=..')).toHaveAccessibleName(new RegExp(words));
    }
  });
}
