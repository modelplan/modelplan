// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';
import { withEffortComparisons } from '../te-comparison-fixture.mjs';

const now = new Date('2026-11-04T12:30:00Z');
const role = (page, name) => page.locator(`[data-role="${name}"]`);
const effort = (page, name) => page.locator(`[data-act="effort:${name}"]`);
const title = page => page.locator('.te-screen > .te-top .te-screen-title');
const guide = page => page.locator('.te-tour');

test.use({ timezoneId: 'UTC' });

function readings(data, codex = 75, claude = 75) {
  data.projection.rows.slice(0, 2).forEach((row, index) => {
    row.state = 'fresh'; row.consent = 'allowed'; row.expiresAt = null;
    const [account] = row.accounts;
    Object.assign(account, { valueState: 'current', observedAt: '2026-11-04T12:25:00Z', freshUntil: '2026-11-04T13:00:00Z' });
    account.windows = [{ ...account.windows[0], id: 'week', role: 'weekly', durationSeconds: 604800,
      label: { en: 'Week', zh: '周' }, remainingPercent: index ? claude : codex, full: false, current: true,
      resetsAt: '2026-11-08T12:30:00Z', validUntil: account.freshUntil }];
  });
  return data;
}

function unread(data, ...positions) {
  data.projection.unread = { records: positions.map(position => {
    const row = data.projection.rows[position];
    const [account] = row.accounts;
    const [window] = account.windows;
    return { id: String(position + 1).padStart(32, '0'), source: row.id, subscriptionRef: account.subscriptionRef,
      windowId: window.id, severity: 'critical', expiresAt: window.validUntil };
  }) };
}

function models() {
  const data = readings(sampleWithDetails());
  const [model] = data.details.publication.models;
  model.recommended = 'high';
  model.efforts = ['low', 'medium', 'high', 'xhigh', 'max'].map((effort, index) => ({
    effort, label: effort, ability: 40 + index, cost: 1 + index, time: 5 + index, star: effort === 'high',
  }));
  const account = data.projection.rows[0].accounts[0];
  data.details.recentSessions = [{
    subscriptionRef: account.subscriptionRef, sessionRef: '00000000000000a0', source: 'codex',
    model: model.id, effort: 'high', projectLabel: null, lastObservedAt: '2026-11-04T12:25:00Z', totalTokens: 1000,
  }];
  return withEffortComparisons(data);
}

async function open(page, data, { waitForOpening = false, ...options } = {}) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(now);
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = async (type, payload) => {
    expect(await page.evaluate(raw => window.modelPlanCockpit.receive(raw) ? null : window.modelPlanCockpit.reject(),
      send(type, payload)), type).toBeNull();
  };
  const settings = { ...appearance, theme: 'day', ...options };
  await receive('load', { appearance: settings, shell, redBelow: 15 });
  await receive('display', { data });
  await receive('visibility', { visible: true, occluded: false, key: true });
  await role(page, 'te-deck').evaluate((root, wait) => {
    const animations = root.getAnimations();
    if (wait) return Promise.all(animations.map(animation => animation.finished));
    animations.forEach(animation => animation.cancel());
  }, waitForOpening);
  return { receive, settings };
}

async function click(page, locator) {
  await moveTo(page, locator);
  await page.mouse.down();
  await page.mouse.up();
}

async function moveTo(page, locator) {
  const point = await locator.evaluate(node => {
    const box = node.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  await page.mouse.move(point.x, point.y);
}

test('A-03 closes only the reminders visible when opened', async ({ page }) => {
  const data = readings(sampleWithDetails(), 8);
  const claude = data.projection.rows[1];
  const [account] = claude.accounts;
  const subscriptionRef = '0000000000000022';
  account.subscriptionRef = subscriptionRef;
  data.subscriptions.push({ subscriptionRef, accounts: [{ tool: claude.id, account }] });
  unread(data, 0);
  const openedID = data.projection.unread.records[0].id;
  const { receive } = await open(page, data);
  const key = role(page, 'te-alert');
  await expect(key).toHaveAttribute('data-unread', '1');
  await click(page, key);
  readings(data, 8, 7);
  unread(data, 0, 1);
  await receive('display', { data });
  await expect(key).toHaveAttribute('data-unread', '2');
  await click(page, key);
  expect(await page.evaluate(() => window.sent.filter(message => message.action === 'unreadAck').map(message => message.ids)))
    .toEqual([[openedID]]);
  await expect(key).toHaveAttribute('data-unread', '2');
  unread(data, 1);
  await receive('display', { data });
  await expect(key).toHaveAttribute('data-unread', '1', { timeout: 1200 });
  await expect(key).toBeFocused();
});

test('K-15 turns the bank on pointer down and leaves the title drawn', async ({ page }) => {
  const data = readings(sampleWithDetails());
  while (data.projection.rows.length < 5) {
    const row = structuredClone(data.projection.rows[0]);
    const ref = (50 + data.projection.rows.length).toString(16).padStart(16, '0');
    row.id = row.vendorKey = 'zai';
    row.order = data.projection.rows.length + 1;
    row.accounts[0].subscriptionRef = ref;
    data.subscriptions.push({ subscriptionRef: ref, accounts: [{ tool: row.id, account: row.accounts[0] }] });
    data.projection.rows.push(row);
  }
  await open(page, data);
  await expect(role(page, 'page-index')).toHaveText('1/2');
  await moveTo(page, role(page, 'te-next'));
  await page.mouse.down();
  expect(await role(page, 'page-index').textContent()).toBe('2/2');
  expect(await title(page).evaluate(node => node.getAnimations().length)).toBe(0);
  await page.mouse.up();
  await expect(role(page, 'page-index')).toHaveText('2/2');
});

test('MO-04 releases a held comparison back to the preview', async ({ page }) => {
  await open(page, models(), { reduceMotion: true, waitForOpening: true });
  const dial = role(page, 'te-dial');
  await dial.press('ArrowRight');
  await moveTo(page, dial);
  await page.mouse.down();
  await expect(effort(page, 'high')).toHaveAttribute('aria-pressed', 'true');
  await page.mouse.up();
  await expect(effort(page, 'xhigh')).toHaveAttribute('aria-pressed', 'true', { timeout: 1200 });
});

test('MO-07 limits held keyboard repeats to one step per 125 milliseconds', async ({ page }) => {
  await open(page, models(), { reduceMotion: true });
  await role(page, 'te-dial').focus();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(new Date(+now + 1000));
  await page.keyboard.down('ArrowRight');
  await page.keyboard.down('ArrowRight');
  expect(await effort(page, 'xhigh').getAttribute('aria-pressed')).toBe('true');
  await page.clock.runFor(125);
  await page.keyboard.down('ArrowRight');
  expect(await effort(page, 'max').getAttribute('aria-pressed')).toBe('true');
  await page.keyboard.up('ArrowRight');
});

test('K-20 routes four arrows to the focused dial and keeps the range independent', async ({ page }) => {
  await open(page, models(), { reduceMotion: true });
  const dial = role(page, 'te-dial');
  for (const [key, tier] of [['ArrowUp', 'xhigh'], ['ArrowDown', 'high'], ['ArrowLeft', 'medium'], ['ArrowRight', 'high']]) {
    await dial.press(key);
    expect(await effort(page, tier).getAttribute('aria-pressed')).toBe('true');
  }
  await page.locator('[data-act="7d"]').press('ArrowRight');
  await expect(page.locator('[data-act="30d"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(effort(page, 'high')).toHaveAttribute('aria-pressed', 'true');
});

test('T-03 unlocks the highlighted page keys while keeping Alerts locked', async ({ page }) => {
  const { receive, settings } = await open(page, models(), { reduceMotion: true });
  await receive('appearance', { ...settings, teTour: true });
  await guide(page).locator('[data-tour=next]').press('Enter');
  await expect(guide(page)).toHaveAttribute('data-step', '2');
  await click(page, page.locator('[data-act=page1]'));
  await expect(title(page)).toContainText('Usage');
  await moveTo(page, role(page, 'te-alert'));
  await page.mouse.down();
  await page.mouse.up();
  await expect(role(page, 'te-reminder-list')).toHaveCount(0);
});

test('T-07 restores the starting view on Escape and Finish after a live update', async ({ page }) => {
  const data = models();
  const { receive, settings } = await open(page, data, { reduceMotion: true });
  const first = role(page, 'te-subscription').first();
  await first.press('Enter');
  const before = await title(page).textContent();
  for (const finish of [false, true]) {
    await receive('appearance', { ...settings, teTour: true });
    await page.keyboard.press('ArrowRight');
    await click(page, page.locator('[data-act=page3]'));
    await expect(title(page)).toContainText('Models');
    await guide(page).locator('h2').press('ArrowRight');
    await click(page, effort(page, 'xhigh'));
    await expect(effort(page, 'xhigh')).toHaveAttribute('aria-pressed', 'true');
    await guide(page).locator('[data-tour=next]').press('Enter');
    const tape = role(page, 'quota-tape');
    await expect(tape).toBeVisible();
    await click(page, page.locator('[data-act="30d"]'));
    await expect(tape).toHaveAttribute('data-range', '7d');
    for (let step = 0; step < 7 * 24 / 3; step++) await tape.press('Shift+ArrowRight');
    await expect(tape).toHaveAttribute('data-range', '7d');
    await tape.press('Shift+ArrowRight');
    await expect(tape).toHaveAttribute('data-range', '30d');
    const remaining = finish ? 63 : 61;
    data.projection.rows[0].accounts[0].windows[0].remainingPercent = remaining;
    await receive('display', { data });
    if (finish) {
      await guide(page).locator('[data-tour=next]').press('Enter');
      await guide(page).locator('[data-tour=next]').press('Enter');
    } else await page.keyboard.press('Escape');
    await expect(title(page)).toHaveText(before);
    await expect(role(page, 'reading-number').first()).toHaveText(remaining + '%');
    await expect(effort(page, 'high')).toHaveAttribute('aria-pressed', 'true');
    await expect(first).toBeFocused();
    await expect(page.locator('[data-act="7d"]')).toHaveAttribute('aria-pressed', 'true');
    await receive('appearance', { ...settings, teTour: false });
  }
});

test('A-01 pulses once when unread changes from zero to one', async ({ page }) => {
  const data = readings(sampleWithDetails());
  const { receive } = await open(page, data);
  const lamp = role(page, 'te-alert').locator('.te-reminder-lamp');
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches('.te-reminder-lamp') && options.duration === 500) animation.pause();
      return animation;
    };
  });
  readings(data, 8);
  unread(data, 0);
  await receive('display', { data });
  const pulse = () => lamp.evaluate(node => node.getAnimations().filter(animation => animation.effect.getTiming().duration === 500).length);
  expect(await pulse()).toBe(1);
  await lamp.evaluate(node => node.getAnimations().forEach(animation => animation.finish()));
  await receive('display', { data });
  expect(await pulse()).toBe(0);
});

test('K-09 shortens the key shadow without moving the cap', async ({ page }) => {
  await open(page, readings(sampleWithDetails()));
  const key = role(page, 'te-subscription').first();
  await moveTo(page, key);
  const state = () => page.evaluate(() => {
    const node = document.querySelector('[data-role=te-subscription]');
    node.style.transition = 'none';
    return { y: node.getBoundingClientRect().y, down: node.dataset.down, shadow: getComputedStyle(node).boxShadow };
  });
  const before = await state();
  await page.mouse.down();
  const pressed = await state();
  expect(pressed.down).toBe('true');
  expect(pressed.y).toBe(before.y);
  expect(pressed.shadow).not.toBe(before.shadow);
  await page.mouse.up();
});

test('L-06 recomputes the strip legend on pointer movement after a subscription switch', async ({ page }) => {
  await open(page, readings(sampleWithDetails()), { reduceMotion: true });
  const tape = role(page, 'quota-tape');
  const legend = role(page, 'te-tape-legend');
  await moveTo(page, tape.getByRole('group', { name: 'Codex', exact: true }).locator('.te-tape-available').first());
  await expect(legend).toHaveText('Codex · Available');
  await page.keyboard.press('2');
  const week = tape.getByRole('group', { name: 'Week', exact: true });
  await week.locator('.te-tape-available').first().hover({ position: { x: 8, y: 3 } });
  await expect(legend).toHaveText('Week · Available');
});

test('MO-09 darkens the hovered tier glyph without a coloured target fill', async ({ page }) => {
  await open(page, models());
  await moveTo(page, effort(page, 'xhigh'));
  await expect(effort(page, 'xhigh')).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(role(page, 'te-detent').nth(3)).toHaveCSS('fill', 'rgb(28, 29, 31)');
});

test('C-08 shows three cells during a sustained user read and clears them on completion', async ({ page }) => {
  const { receive } = await open(page, models(), { waitForOpening: true });
  const cells = page.locator('.te-reading-progress i');
  const deck = role(page, 'te-deck');
  await expect(cells).toHaveCount(0);
  await receive('shell', { ...shell, busy: true, refreshing: true });
  expect(await deck.evaluate(node => node.getAnimations().map(animation => animation.effect.getTiming().duration)))
    .toContain(400);
  await expect(cells).toHaveCount(3);
  await receive('shell', { ...shell, busy: true, refreshing: false });
  await expect(cells).toHaveCount(0);
});

test('C-10 reduces motion to the content fade', async ({ page }) => {
  await open(page, models(), { reduceMotion: true });
  const key = page.locator('[data-act=page1]');
  await moveTo(page, key);
  await page.mouse.down();
  await expect(key).toHaveCSS('transition-duration', '0s');
  expect(await title(page).evaluate(node => node.getAnimations().some(animation =>
    animation.effect.getTiming().duration === 150 && animation.effect.getKeyframes()[0].opacity === '0'))).toBe(true);
  await page.mouse.up();
});

test('Q-17 draws no lamp in an empty subscription slot', async ({ page }) => {
  const data = readings(sampleWithDetails());
  data.projection.rows.splice(1);
  data.subscriptions.splice(1);
  await open(page, data);
  const keys = role(page, 'te-subscription');
  await expect(keys.first().locator('.te-running-lamp')).toHaveCount(1);
  for (const key of (await keys.all()).slice(1)) {
    await expect(key).toBeDisabled();
    await expect(key.locator('.te-running-lamp')).toHaveCount(0);
  }
});

// P2-60: the feedback rows, each against the value in the frozen prototype.
const inkOnLight = 'rgb(133, 65, 47)', inkOnDark = 'rgb(255, 241, 222)';
// Surface by surface: a light page key, a dark function key, a dark subscription key, a button on the screen, the range lever and the dial.
for (const [theme, rings] of [
  ['day', { page: inkOnLight, close: inkOnDark, sub: inkOnDark, screen: inkOnDark, range: inkOnLight, dial: inkOnLight }],
  ['night', { page: 'rgb(17, 17, 17)', close: inkOnDark, sub: inkOnDark, screen: inkOnDark, range: inkOnDark, dial: inkOnDark }],
]) {
  test(`TE-D26-020 draws no focus ring for a pointer and one 1 px ring for the keyboard (${theme})`, async ({ page }) => {
    const { receive, settings } = await open(page, models(), { reduceMotion: true, theme });
    const key = page.locator('[data-act=page1]');
    await click(page, key);
    await expect(key).toBeFocused();
    await expect(key).toHaveCSS('outline-style', 'none');
    await page.keyboard.press('Tab');
    const controls = [
      ['page', '[data-act=page1]', '-2px'], ['close', '[data-role=te-close]', '-2px'], ['sub', '[data-role=te-subscription][data-act="0"]', '-2px'],
      ['range', '[data-act="30d"]', '-1px'], ['dial', '[data-role=te-dial]', '-3px'],
    ];
    for (const [name, selector, offset] of controls) {
      const control = page.locator(selector).first();
      await control.focus();
      await expect(control, name).toHaveCSS('outline-style', 'solid');
      await expect(control, name).toHaveCSS('outline-width', '1px');
      await expect(control, name).toHaveCSS('outline-color', rings[name]);
      await expect(control, name).toHaveCSS('outline-offset', offset);
    }
    await click(page, page.locator('[data-act=page2]'));
    await expect(page.locator(':focus')).toHaveCSS('outline-style', 'none');
    await receive('appearance', { ...settings, teTour: true });
    const next = page.locator('.te-screen [data-tour=next]');
    await next.focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(next).toBeFocused();
    await expect(next).toHaveCSS('outline-color', rings.screen);
    await expect(next).toHaveCSS('outline-offset', '0px');
  });
}

test('TE-D26-073 a disabled key tells why after 350 ms of hovering, for 3 s, fading over 90 ms', async ({ page }) => {
  const data = readings(sampleWithDetails());
  data.projection.rows.splice(1);
  data.subscriptions.splice(1);
  await open(page, data, { reduceMotion: false });
  const deck = role(page, 'te-deck');
  const timers = () => deck.evaluate(root => root.getAnimations().map(animation => animation.effect.getTiming().duration));
  const hint = page.locator('.te-lock-hint');
  const empty = role(page, 'te-subscription').nth(1);
  await expect(empty).toBeDisabled();
  await moveTo(page, empty);
  await expect.poll(timers).toContain(350);
  await expect(hint).toHaveCount(0);
  await deck.evaluate(root => root.getAnimations().find(animation => animation.effect.getTiming().duration === 350).finish());
  await expect(hint).toHaveCount(1);
  await expect(hint).toHaveText(/\S/);
  expect(await hint.evaluate(node => {
    const [fade] = node.getAnimations();
    return [fade.effect.getTiming().duration, fade.effect.getKeyframes().map(frame => frame.offset)];
  })).toEqual([3000, [0, 0.03, 0.97, 1]]);
  expect(await timers()).toContain(3000);
  await deck.evaluate(root => root.getAnimations().find(animation => animation.effect.getTiming().duration === 3000).finish());
  await expect(hint).toHaveCount(0);
});

test('TE-D26-083 TE-INT-020 the new-alert halo grows to 7 px in 500 ms, once per 2 s, and not during the tour', async ({ page }) => {
  const data = readings(sampleWithDetails());
  const { receive, settings } = await open(page, data);
  await page.evaluate(() => {
    window.halos = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches('.te-reminder-lamp') && options.duration === 500) {
        window.halos.push({ end: frames.at(-1).boxShadow, ms: options.duration });
        animation.pause();
      }
      return animation;
    };
  });
  const halos = () => page.evaluate(() => window.halos);
  readings(data, 8);
  unread(data, 0);
  await receive('display', { data });
  expect(await halos()).toEqual([{ end: expect.stringMatching(/ 7px /), ms: 500 }]);
  unread(data);
  await receive('display', { data });
  unread(data, 0);
  await receive('display', { data });
  expect(await halos()).toHaveLength(1);
  const quiet = readings(sampleWithDetails());
  await receive('display', { data: quiet });
  await receive('appearance', { ...settings, teTour: true });
  await page.waitForTimeout(2100);
  readings(quiet, 8);
  unread(quiet, 0);
  await receive('display', { data: quiet });
  expect(await halos()).toHaveLength(1);
});

test('TE-D26-082 TE-INT-024 the reading mark is three 3 x 3 squares, 2 apart, lit one more every 240 ms, shown after 2 s of background work', async ({ page }) => {
  const { receive } = await open(page, models(), { waitForOpening: true, reduceMotion: false });
  const deck = role(page, 'te-deck');
  const cells = page.locator('.te-reading-progress i');
  const durations = () => deck.evaluate(root => root.getAnimations().map(animation => animation.effect.getTiming().duration));
  await receive('shell', { ...shell, busy: true, refreshing: false });
  expect(await durations()).toContain(2000);
  expect(await durations()).not.toContain(400);
  await expect(cells).toHaveCount(0);
  await deck.evaluate(root => root.getAnimations().find(animation => animation.effect.getTiming().duration === 2000).finish());
  await expect(cells).toHaveCount(3);
  expect(await cells.evaluateAll(nodes => nodes.map(node => {
    const { x, width, height } = node.getBoundingClientRect();
    return [x, width, height];
  }))).toEqual([[expect.any(Number), 3, 3], [expect.any(Number), 3, 3], [expect.any(Number), 3, 3]]);
  const xs = await cells.evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().x));
  expect([xs[1] - xs[0], xs[2] - xs[1]]).toEqual([5, 5]);
  const colours = at => cells.evaluateAll((nodes, time) => nodes.map(node => {
    const [animation] = node.getAnimations();
    animation.pause();
    animation.currentTime = time;
    return getComputedStyle(node).backgroundColor;
  }), at);
  const lit = 'rgb(240, 240, 236)', dark = 'rgb(60, 60, 58)';
  expect(await colours(1)).toEqual([lit, dark, dark]);
  expect(await colours(241)).toEqual([lit, lit, dark]);
  expect(await colours(481)).toEqual([lit, lit, lit]);
});

test('TE-D26-129 the lever label is drawn twice and cut at the thumb: #515254 500 outside, white 600 inside', async ({ page }) => {
  await open(page, models(), { reduceMotion: false });
  const thumb = page.locator('.te-range-thumb');
  const outer = page.locator('.te-range > .te-range-ink span');
  const inner = page.locator('.te-range-thumb .te-range-ink span');
  await expect(outer).toHaveCount(3);
  await expect(inner).toHaveCount(3);
  for (const span of await outer.all()) await expect(span).toHaveCSS('color', 'rgb(81, 82, 84)');
  for (const span of await outer.all()) await expect(span).toHaveCSS('font-weight', '500');
  for (const span of await inner.all()) await expect(span).toHaveCSS('color', 'rgb(255, 255, 255)');
  for (const span of await inner.all()) await expect(span).toHaveCSS('font-weight', '600');
  await expect(page.locator('[data-role=te-range-key]').first()).toHaveCSS('-webkit-text-fill-color', 'rgba(0, 0, 0, 0)');
  const centre = async locator => locator.evaluate(node => { const box = node.getBoundingClientRect(); return box.x + box.width / 2; });
  const inside = async index => {
    const box = await thumb.boundingBox();
    const x = await centre(inner.nth(index));
    return x >= box.x && x <= box.x + box.width;
  };
  expect([await inside(0), await inside(1), await inside(2)]).toEqual([false, true, false]);
  await click(page, page.locator('[data-act="30d"]'));
  // Halfway through the glide both layers sit where the labels are, so a label is never half dark on dark.
  await page.evaluate(() => document.querySelectorAll('.te-range-thumb, .te-range-thumb .te-range-ink').forEach(node => {
    node.getAnimations().forEach(animation => { animation.pause(); animation.currentTime = 75; });
  }));
  for (let index = 0; index < 3; index++) {
    expect(Math.abs(await centre(inner.nth(index)) - await centre(outer.nth(index)))).toBeLessThan(0.01);
  }
  await page.evaluate(() => document.querySelectorAll('.te-range-thumb, .te-range-thumb .te-range-ink').forEach(node => {
    node.getAnimations().forEach(animation => animation.finish());
  }));
  expect([await inside(0), await inside(1), await inside(2)]).toEqual([false, false, true]);
});
