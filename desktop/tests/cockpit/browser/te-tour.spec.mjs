// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, sessionId, shell } from '../fixture.mjs';
import { decodePng } from '../png-pixel.mjs';

test('Q22: TE tour shows five accessible steps, no n / 5 in the title, finishes once, and can replay after the host resets it', async ({ page }) => {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell })).toBe(true);
  expect(await receive('display', { data: sampleWithDetails() })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('appearance', { ...appearance, teTour: true })).toBe(true);
  const guide = page.getByRole('dialog', { name: 'Deck tour' });
  await expect(guide).toBeVisible();
  await expect(guide.getByRole('heading')).toBeFocused();
  await expect(guide.getByRole('heading')).toHaveText('Number keys = pick a subscription');
  await expect(guide).toContainText('Press 1–4 to pick one. All goes back. Next shows the next four');
  await expect(guide).toContainText('Orange lamp: where you are. White lamp on a number key: running');
  await expect(guide.locator('.te-tour-progress i')).toHaveCount(5);
  await expect(guide.locator('.te-tour-progress i.on')).toHaveCount(1);
  for (let step = 2; step <= 5; step++) {
    await page.keyboard.press('ArrowRight');
    await expect(guide).toHaveAttribute('data-step', String(step));
    await expect(guide.getByRole('heading')).not.toContainText('/ 5');
    if (step === 2) {
      await expect(page.locator('[data-role=te-page-key][data-act=page2]')).toHaveText('Where');
      await expect(guide.getByRole('heading')).toHaveText('Page keys = switch the view');
      await expect(guide).toContainText('Quota, Usage, Where, Models. Keys ⌘1–⌘4');
      await expect(guide).toContainText('The key with the orange lamp is this page');
    }
    if (step === 5) {
      await expect(guide.locator('[data-tour=skip]')).toHaveCount(0);
      await expect(guide.getByRole('heading')).toHaveText('Glance, Deck, Quota Bar');
      await expect(guide).toContainText('Menu bar mark: Glance. Quota Bar tile: Deck on that one');
      await expect(guide).toContainText('⌘↩ switches Glance and Deck. Close or ⌘W closes');
    }
  }
  await page.keyboard.press('ArrowLeft');
  await expect(guide).toHaveAttribute('data-step', '4');
  await page.keyboard.press('ArrowRight');
  await guide.getByRole('button', { name: 'Enter Finish' }).click();
  await expect(guide).toHaveCount(0);
  const completions = () => page.evaluate(() => window.sent.filter(message => message.action === 'teTourDone'));
  expect(await completions()).toHaveLength(1);
  expect(await receive('appearance', { ...appearance, teTour: false })).toBe(true);
  expect(await receive('appearance', { ...appearance, teTour: true })).toBe(true);
  await expect(guide).toHaveAttribute('data-step', '1');
  await page.keyboard.press('Escape');
  await expect(guide).toHaveCount(0);
  expect(await completions()).toHaveLength(2);
});

test('TE Settings requests replay from the app', async ({ page }) => {
  await page.setViewportSize({ width: 456, height: 416 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { tePanel: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&panel=settings&pageId=' + pageId);
  expect(await page.evaluate(() => window.modelPlanTEPanel.receive({
    version: 1, locale: 'en', theme: 'day', reduceMotion: false, appearance: 'system', motion: 'system',
    contrast: false, channel: 'stable', canUpdate: true, keySounds: false, haptics: true, selfTest: true, appVersion: '1.2.3',
  }))).toBe(true);
  await page.getByRole('button', { name: 'Replay tour' }).click();
  expect(await page.evaluate(() => window.sent)).toEqual([{ action: 'replayTour' }]);
});

test('D712: tour copy belongs to the lower display and the dial demonstration remains read-only', async ({ page }) => {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, locale: 'zh-CN' }, shell })).toBe(true);
  const firstRun = sampleWithDetails();
  firstRun.projection.rows = [];
  firstRun.details.recentSessions = [];
  expect(await receive('display', { data: firstRun })).toBe(true);
  expect(await receive('detected', { tools: [
    { id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'], quotaLocations: ['saved-login'] },
    { id: 'zai', name: 'ZCode', detected: true, quotaSources: ['status'], quotaLocations: ['saved-login'] },
    { id: 'anti', name: 'Antigravity', detected: true, quotaSources: ['runtime'] },
  ] })).toBe(true);
  expect(await receive('appearance', { ...appearance, locale: 'zh-CN', teTour: true })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  const heading = page.getByRole('heading', { name: '编号键 = 选订阅' });
  await expect(heading).toBeVisible();
  const [titleBox, screenBox] = await Promise.all([heading.boundingBox(), page.locator('[data-role=te-screen]').boundingBox()]);
  expect(titleBox.y).toBeGreaterThanOrEqual(screenBox.y + screenBox.height / 2);
  await expect(page.locator('.te-screen-title')).toContainText('第一次打开');
  const firstRows = page.locator('.te-first-row');
  await expect(firstRows).toHaveCount(3);
  await expect(firstRows.nth(0)).toContainText('~/.codex/auth.json');
  await expect(firstRows.nth(1)).toContainText('~/.zcode/v2/ 或 ~/.zcode/config.json');
  await expect(firstRows.nth(2)).toContainText('该工具的本机运行时接口');
  for (let step = 0; step < 2; step++) await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-role=te-dial]')).toHaveCSS('opacity', '1');
  await expect(page.locator('[data-role=te-dial]')).toBeDisabled();
  expect(await receive('display', { data: sampleWithDetails() })).toBe(true);
  await page.keyboard.press('ArrowRight');
  const tape = page.locator('[data-role=quota-tape]');
  await expect(tape).toBeVisible();
  await expect(page.locator('.te-tour')).toHaveAttribute('data-step', '4');
  const copy = page.locator('.te-tour p');
  await expect(copy).toHaveCount(2);
  await expect(copy.first()).toContainText('点 ◇ 看重置来源');
  expect(await copy.first().evaluate(node => getComputedStyle(node).lineHeight)).toBe('15.4px');
  const [title, lastRow, keys, tapeBox, lastLine] = await Promise.all([
    page.locator('.te-tour h2').boundingBox(), page.locator('.te-top > [role=row]').last().boundingBox(),
    page.locator('.te-tour-controls').boundingBox(), tape.boundingBox(), copy.last().boundingBox(),
  ]);
  expect(title.y).toBeGreaterThanOrEqual(lastRow.y + lastRow.height);
  await expect(copy.last()).toHaveText('到右端再往右推一下，看得更远');
  expect(keys.y + keys.height).toBeLessThanOrEqual(tapeBox.y);
  expect(lastLine.x + lastLine.width).toBeLessThanOrEqual(keys.x);
  expect(await copy.last().evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await page.keyboard.press('ArrowRight');
  await expect(page.getByText(/^点菜单栏图标打开速览/)).toBeVisible();
});

async function openTour(page, locale = 'en', theme = 'day', native = false, send = commands()) {
  await page.setViewportSize({ width: 580, height: 528 });
  if (native) {
    await page.addInitScript(() => {
      window.webkit = { messageHandlers: { cockpit: { postMessage() {} } } };
    });
  }
  await page.goto('/?skin=te&pageId=' + pageId + (native ? '&hardware=native' : ''));
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, locale, theme, reduceMotion: true }, shell })).toBe(true);
  expect(await receive('display', { data: sampleWithDetails() })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('appearance', { ...appearance, locale, theme, reduceMotion: true, teTour: true })).toBe(true);
  return page.locator('.te-tour');
}

test('D895 B3: the tour progress is five solid 8 x 4 cells, gap 2, x 378-426, y 246-250; walked and current #f0f0ec, the rest #3c3c3a, no border, no orange', async ({ page }) => {
  const guide = await openTour(page);
  for (let step = 1; step <= 5; step++) {
    await expect(guide).toHaveAttribute('data-step', String(step));
    const cells = await page.locator('.te-tour-progress i').evaluateAll(nodes => {
      const outer = document.querySelector('[data-role=te-screen]').getBoundingClientRect(), ox = outer.left + 4, oy = outer.top + 4;
      return nodes.map(node => { const r = node.getBoundingClientRect(), s = getComputedStyle(node);
        return { x: +(r.left - ox).toFixed(1), right: +(r.right - ox).toFixed(1), top: +(r.top - oy).toFixed(1), bottom: +(r.bottom - oy).toFixed(1),
          background: s.backgroundColor, border: s.borderTopWidth + ' ' + s.borderLeftWidth }; });
    });
    expect(cells, 'step ' + step).toHaveLength(5);
    expect(cells.map(cell => cell.x), 'step ' + step + JSON.stringify(cells[0])).toEqual([378, 388, 398, 408, 418]);
    for (const cell of cells) { expect(cell.right - cell.x).toBe(8); expect([cell.top, cell.bottom], 'step ' + step + JSON.stringify(cell)).toEqual([246, 250]); expect(cell.border).toBe('0px 0px'); }
    expect(cells.map(cell => cell.background), 'step ' + step).toEqual(cells.map((_, index) => index < step ? 'rgb(240, 240, 236)' : 'rgb(60, 60, 58)'));
    await page.keyboard.press('ArrowRight');
  }
});

test('D895 B4: tour steps 3 and 4 have no sentence-final full stop in English and Chinese, the middle one stays', async ({ page }) => {
  for (const [locale, middle] of [['en', 'to look ahead. Select'], ['zh-CN', '看那时谁能用。点']]) {
    const guide = await openTour(page, locale);
    for (let step = 1; step <= 2; step++) await page.keyboard.press('ArrowRight');
    await expect(guide).toHaveAttribute('data-step', '3');
    for (const text of await guide.locator('p').allTextContents()) expect(text, locale + ' step 3').not.toMatch(/[.。]$/);
    await page.keyboard.press('ArrowRight');
    await expect(guide).toHaveAttribute('data-step', '4');
    const lines = await guide.locator('p').allTextContents();
    expect(lines.length).toBeGreaterThan(0);
    for (const text of lines) expect(text, locale + ' step 4').not.toMatch(/[.。]$/);
    expect(lines.join(' '), locale + ' step 4 keeps the middle stop').toContain(middle);
  }
});

test('P2-46: the tour dims the deck by 28 %, step 1 has no Back, and step 5 finishes without a Skip', async ({ page }) => {
  const guide = await openTour(page);
  await expect(page.locator('.te-tour-shade')).toHaveCSS('box-shadow', /^rgba\(4, 7, 8, 0\.28\) 0px 0px 0px 800px$/);
  const keys = guide.locator('.te-tour-controls button');
  await expect(keys).toHaveText(['→ Next', 'Esc Skip']);
  await keys.first().focus();
  await page.keyboard.press('Tab');
  await expect(keys.last()).toHaveCSS('outline-width', '1px');
  await guide.getByRole('heading').focus();
  for (let step = 2; step <= 4; step++) {
    await page.keyboard.press('ArrowRight');
    await expect(keys).toHaveText(['→ Next', '← Back', 'Esc Skip']);
  }
  await page.keyboard.press('ArrowRight');
  await expect(guide).toHaveAttribute('data-step', '5');
  await expect(keys).toHaveText(['Enter Finish', '← Back']);
  await page.keyboard.press('Escape');
  await expect(guide).toHaveCount(0);
});

test('P2-46: the step 4 card stays off the subscription table in both languages and finishes', async ({ page }) => {
  for (const locale of ['en', 'zh-CN']) {
    for (const theme of ['day', 'night']) {
      const guide = await openTour(page, locale, theme);
      await expect(page.locator('.te-deck')).toHaveAttribute('data-finish', theme === 'day' ? 'silver' : 'black');
      for (let step = 1; step < 4; step++) await page.keyboard.press('ArrowRight');
      await expect(guide).toHaveAttribute('data-step', '4');
      const rows = page.locator('.te-top > [role=row]');
      expect(await rows.count()).toBeGreaterThanOrEqual(4);
      const card = await guide.boundingBox();
      for (const row of await rows.all()) {
        const box = await row.boundingBox();
        expect(card.y, `${locale} ${theme}`).toBeGreaterThanOrEqual(box.y + box.height);
      }
      const controls = await guide.locator('.te-tour-controls').boundingBox();
      const tape = page.locator('[data-role=quota-tape]');
      const strip = await tape.boundingBox();
      expect(controls.y + controls.height, `${locale} ${theme}`).toBeLessThanOrEqual(strip.y);
      // Keyboard focus on the strip must not scroll it up into the card.
      await page.keyboard.press('Tab');
      await expect(tape).toBeFocused();
      expect((await tape.boundingBox()).y, `${locale} ${theme}`).toBe(strip.y);
    }
  }
});

test('P2-60: the keyboard focus line of a tour control stays clear of its letters and the separator dot', async ({ page }) => {
  for (const locale of ['en', 'zh-CN']) {
    const guide = await openTour(page, locale);
    for (let step = 1; step <= 5; step++) {
      await expect(guide).toHaveAttribute('data-step', String(step));
      if ([1, 4, 5].includes(step)) {
        const buttons = guide.locator('.te-tour-controls button');
        await guide.getByRole('heading').focus();
        const seen = new Set();
        for (let presses = 0; presses < 20 && seen.size < await buttons.count(); presses++) {
          await page.keyboard.press('Tab');
          const focus = await page.evaluate(() => {
            const node = document.activeElement;
            if (!node.matches('.te-tour-controls button')) return null;
            const style = getComputedStyle(node), box = node.getBoundingClientRect();
            const deck = node.closest('.te-deck'), scale = deck.getBoundingClientRect().width / deck.offsetWidth;
            const gap = parseFloat(style.outlineOffset), reach = (gap + parseFloat(style.outlineWidth)) * scale;
            const dots = [...node.parentElement.querySelectorAll(':scope > span')].map(span => {
              const range = document.createRange(), at = span.textContent.indexOf('·');
              range.setStart(span.firstChild, at);
              range.setEnd(span.firstChild, at + 1);
              return range.getBoundingClientRect();
            });
            return { act: node.dataset.tour, gap, width: style.outlineWidth,
              // The dot's advance box carries at least 0.25 pt of side bearing before its ink.
              clear: dots.every(dot => dot.left >= box.right + reach - 0.25 || dot.right <= box.left - reach + 0.25) };
          });
          if (!focus) continue;
          seen.add(focus.act);
          const where = `${locale} step ${step} ${focus.act}`;
          expect(focus.width, where).toBe('1px');
          expect(focus.gap, where).toBeGreaterThanOrEqual(1);
          expect(focus.clear, where).toBe(true);
        }
        expect(seen.size, `${locale} step ${step}`).toBe(await buttons.count());
      }
      await guide.getByRole('heading').focus();
      await page.keyboard.press('ArrowRight');
    }
  }
});

test.describe('at 2x', () => {
  test.use({ deviceScaleFactor: 2 });

  async function stepFour(page, locale, theme, native = false, send = commands()) {
    const guide = await openTour(page, locale, theme, native, send);
    for (let step = 1; step < 4; step++) await page.keyboard.press('ArrowRight');
    await expect(guide).toHaveAttribute('data-step', '4');
    await page.evaluate(() => document.fonts.ready);
    return guide;
  }

  async function expectChineseNext(next) {
    await expect(next).toBeFocused();
    await expect(next).toContainText('下一步');
    await expect(next).toHaveCSS('outline-style', 'solid');
    expect(await next.evaluate(node => parseFloat(getComputedStyle(node).outlineWidth))).toBeGreaterThan(0);
  }

  test('Native Deck step 4 shows keyboard focus on Chinese Next', async ({ page }) => {
    for (const theme of ['day', 'night']) {
      const guide = await stepFour(page, 'zh-CN', theme, true);
      await expect(page.locator('.te-deck')).toHaveAttribute('data-finish', theme === 'day' ? 'silver' : 'black');
      const next = guide.locator('[data-tour=next]');
      const back = guide.locator('[data-tour=back]');
      await back.focus();
      await expect(back).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expectChineseNext(next);
    }
  });

  async function hardwareTab(page, send, modifiers = []) {
    const raw = send('hardware', {
      visible: true, occluded: false, key: true,
      input: {
        context: [pageId, sessionId, '41', 'epoch-z'].join('/'), viewRevision: 3,
        event: { kind: 'key', key: 'Tab', code: 'Tab', modifiers, isRepeat: false },
      },
    });
    expect(await page.evaluate(message => window.modelPlanCockpit.receive(message), raw)).toBe(true);
  }

  test('Native Deck step 4 handles Shift+Tab from the hardware bridge', async ({ page }) => {
    for (const theme of ['day', 'night']) {
      const send = commands();
      const guide = await stepFour(page, 'zh-CN', theme, true, send);
      const back = guide.locator('[data-tour=back]');
      await back.focus();
      await expect(back).toBeFocused();
      await hardwareTab(page, send, ['shift']);
      await expectChineseNext(guide.locator('[data-tour=next]'));
    }
  });

  test('Native Deck step 4 paints Chinese Next after forward Tabs from the heading', async ({ page }) => {
    for (const theme of ['day', 'night']) {
      const send = commands();
      const guide = await stepFour(page, 'zh-CN', theme, true, send);
      const next = guide.locator('[data-tour=next]');
      await expect(guide.getByRole('heading')).toBeFocused();
      await hardwareTab(page, send);
      await expect(page.locator('[data-role=quota-tape]')).toBeFocused();
      for (let count = 1; count < 20 && !await next.evaluate(node => node === document.activeElement); count++) {
        await hardwareTab(page, send);
      }
      await expectChineseNext(next);
      const top = await next.evaluate(node => {
        const box = node.getBoundingClientRect(), style = getComputedStyle(node);
        const height = parseFloat(style.outlineWidth);
        const reach = height + parseFloat(style.outlineOffset);
        return { x: box.x - reach, y: box.y - reach, width: box.width + 2 * reach, height };
      });
      expect(inkBottom(decodePng(await page.screenshot()), top)).toBeGreaterThan(top.y);
    }
  });

  // Measure the last painted row in a shared coordinate system, at half-point resolution.
  function inkBottom(png, box) {
    const { width, channels, data } = png;
    for (let y = Math.ceil((box.y + box.height) * 2) - 1; y >= Math.floor(box.y * 2); y--) {
      for (let x = Math.ceil(box.x * 2); x < Math.floor((box.x + box.width) * 2); x++) {
        if (data[(y * width + x) * channels + 1] > 60) return (y + 1) / 2;
      }
    }
    throw new Error('No tour text ink found');
  }

  test('Tour step 4 aligns the controls with the last sentence', async ({ page }, testInfo) => {
    for (const locale of ['en', 'zh-CN']) {
      for (const theme of ['day', 'night']) {
        const guide = await stepFour(page, locale, theme);
        const finish = theme === 'day' ? 'silver' : 'black';
        await expect(page.locator('.te-deck')).toHaveAttribute('data-finish', finish);
        const controls = guide.locator('.te-tour-controls');
        const next = controls.locator('button').first();
        const sentence = guide.locator('p').last();
        const where = `${locale} ${finish}`;
        const path = testInfo.outputPath(`step-4-${locale}-${finish}.png`);
        // Wait for WebKit to paint the new step before reading its pixels.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const png = decodePng(await page.screenshot(locale === 'en' ? { path } : {}));
        // Compare the same glyph in English so the descenders in “Push” and “Skip”
        // cannot shift the measured baseline. Chinese uses the full text runs.
        const inkBox = locator => locator.evaluate((node, english) => {
          if (!english) return node.getBoundingClientRect().toJSON();
          const text = node.firstChild;
          const offset = text.data.indexOf('e');
          const range = document.createRange();
          range.setStart(text, offset);
          range.setEnd(text, offset + 1);
          return range.getBoundingClientRect().toJSON();
        }, locale === 'en');
        const baseline = inkBottom(png, await inkBox(sentence));
        const keyInk = inkBottom(png, await inkBox(locale === 'en' ? next : controls));
        // Allow one device pixel for rounding the two different line heights at 2x.
        expect.soft(Math.abs(keyInk - baseline), where).toBeLessThanOrEqual(0.5);
        if (locale === 'zh-CN') {
          await expect(next).toContainText('下一步');
          await next.focus();
          await page.keyboard.press('Shift+Tab');
          await page.keyboard.press('Tab');
          await expect(next).toBeFocused();
          const focused = decodePng(await page.screenshot({ path }));
          const focus = await next.evaluate(node => {
            const box = node.getBoundingClientRect();
            const style = getComputedStyle(node);
            const stroke = parseFloat(style.outlineWidth);
            const reach = parseFloat(style.outlineOffset) + stroke;
            return { x: box.left - reach, width: box.width + 2 * reach, top: box.top - reach, stroke };
          });
          const first = await guide.locator('p').first().boundingBox();
          // The bottom of the painted outline's top edge is one stroke below its top.
          const above = { x: focus.x, width: focus.width, y: first.y, height: focus.top - first.y };
          const stroke = { ...above, y: focus.top, height: focus.stroke };
          const lineTop = inkBottom(focused, stroke) - stroke.height;
          expect.soft(lineTop - inkBottom(png, above), where).toBeGreaterThanOrEqual(1.5);
        }
      }
    }
  });

  test('Tour step 4 keeps the final push on one line', async ({ page }) => {
    for (const theme of ['day', 'night']) {
      const guide = await stepFour(page, 'en', theme);
      const sentence = guide.locator('p').last();
      expect.soft(await sentence.textContent(), theme).toBe('Push once more at the right end to see further');
      const fits = await sentence.evaluate(node => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getClientRects().length === 1 && range.getBoundingClientRect().right <= node.getBoundingClientRect().right;
      });
      expect(fits, theme).toBe(true);
    }
  });

  test('P2-60: no ink of the step 4 paragraphs falls on the focus line of a tour control, in both languages and finishes', async ({ page }) => {
    for (const locale of ['en', 'zh-CN']) {
      for (const theme of ['day', 'night']) {
        const guide = await openTour(page, locale, theme);
        for (let step = 1; step < 4; step++) await page.keyboard.press('ArrowRight');
        await expect(guide).toHaveAttribute('data-step', '4');
        const buttons = guide.locator('.te-tour-controls button');
        await expect(buttons).toHaveCount(3);
        const lines = [];
        for (const button of await buttons.all()) {
          await guide.getByRole('heading').focus();
          for (let presses = 0; presses < 20 && !await button.evaluate(node => node === document.activeElement); presses++) {
            await page.keyboard.press('Tab');
          }
          await expect(button).toBeFocused();
          lines.push(await button.evaluate(node => {
            const style = getComputedStyle(node), box = node.getBoundingClientRect();
            const reach = parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth);
            return { act: node.dataset.tour, left: box.left - reach, right: box.right + reach, top: box.top - reach };
          }));
        }
        // Without the controls, everything bright above a line's top edge is the ink of the paragraphs.
        await guide.locator('.te-tour-controls').evaluate(node => { node.style.visibility = 'hidden'; });
        const card = await guide.boundingBox();
        for (const line of lines) {
          const clip = { x: Math.floor(line.left), y: Math.floor(card.y), width: Math.ceil(line.right) - Math.floor(line.left), height: Math.ceil(line.top - card.y) + 2 };
          const { width, height, channels, data } = decodePng(await page.screenshot({ clip }));
          let inkBottom = -1;
          for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) if (data[(y * width + x) * channels + 1] > 60) inkBottom = y;
          }
          const lineRow = Math.floor((line.top - clip.y) * 2);
          const where = `${locale} ${theme} ${line.act}`;
          expect(inkBottom, where).toBeGreaterThan(-1);
          expect(inkBottom, where).toBeLessThan(lineRow);
        }
      }
    }
  });
});
