// SPDX-License-Identifier: MIT
// P2-22: the page as the native shell loads it (main.ts, `hardware=native`), reached only through the bridge's messages.
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, capture, commands, pageId, sessionId, shell } from '../fixture.mjs';
import { acceptanceFixture, NOW } from '../acceptance-fixture.mjs';
import { FIXTURES } from '../fidelity/fixtures.mjs';
import { withEffortComparisons, withFiveEffortSessions } from '../te-comparison-fixture.mjs';
import { edgeClock, teEdgeFixture, verifyQuotaComparison } from '../te-edge-fixture.mjs';

const CONTEXT = [pageId, sessionId, '41', 'epoch-z'].join('/');

async function load(page, query, presentation = { theme: 'day' }) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.addInitScript(() => {
    window.posted = [];
    Object.defineProperty(window, 'webkit', { configurable: true, value: { messageHandlers: { cockpit: { postMessage: raw => window.posted.push(JSON.parse(raw)) } } } });
  });
  await page.goto('/?pageId=' + pageId + '&skin=te' + query);
  await page.waitForFunction(() => window.modelPlanCockpit);
  const send = commands();
  const receive = raw => page.evaluate(raw => window.modelPlanCockpit.receive(raw) || window.modelPlanCockpit.reject(), raw);
  expect(await receive(send('load', { appearance: { ...appearance, ...presentation }, shell }))).toBe(true);
  const window_ = { visible: true, occluded: false, key: true };
  const input = (event, { head = {}, ...view } = {}) => send('hardware', { ...window_, ...head, input: { context: CONTEXT, viewRevision: 3, ...view, event } });
  return { send, receive, input, frames: () => page.evaluate(() => window.posted.filter(message => message.type === 'hardwareFrame')) };
}
const commit = (partId, pointerGen) => ({ kind: 'commit', partId, pointerGen });
const lit = message => message.frame.lamps.filter(lamp => lamp.state === 'orange').map(lamp => lamp.partId);

test('#4063 the native Models lamp requests steady light throughout 3D', async ({ page }) => {
  await page.clock.setFixedTime(new Date(edgeClock));
  const { send, receive, input, frames } = await load(page, '&hardware=native');
  expect(await receive(send('display', { data: teEdgeFixture('models-five') }))).toBe(true);
  const id = 'key-page-models-lamp';
  const check = async expected => {
    const { frame } = (await frames()).at(-1);
    const valid = await page.evaluate(async frame => {
      const { conforms } = await import('/src/schema.js');
      const { definitions } = await import('/generated/hardware.js');
      return conforms(frame, { $ref: '#/$defs/HardwareFrame' }, definitions);
    }, frame);
    expect(valid).toBe(true);
    expect(frame).toMatchObject({ context: CONTEXT, viewRevision: 3 });
    expect(frame.lamps.find(lamp => lamp.partId === id)).toEqual({ partId: id, ...expected });
  };
  let generation = 0;
  const press = async part => {
    const packet = input(commit(part, ++generation));
    expect(await receive(packet)).toBe(true);
    expect((await frames()).at(-1).through).toBe(JSON.parse(packet).sequence);
  };
  const flat = { state: 'orange' }, steady = { state: 'orange', breathing: false };
  await press('key-page-models');
  await check(flat);
  await press('key-model-1');
  await press('key-page-models');
  const chart = page.locator('svg[data-view=wireframe]');
  await expect(chart.locator('[aria-pressed=true]')).toHaveCount(1);
  await check(steady);
  expect(lit((await frames()).at(-1))).toContain('key-model-1-lamp');
  await chart.locator('[aria-pressed=true]').press('Enter');
  await expect(chart.locator('[aria-pressed=true]')).toHaveCount(0);
  await check(steady);
  expect(lit((await frames()).at(-1)).filter(id => id.startsWith('key-model-'))).toEqual([]);
  await press('key-page-models');
  await check(flat);
  await press('key-page-models');
  await check(steady);
  await press('key-page-quota');
  await check({ state: 'off' });
});

for (const [finish, theme] of [['silver', 'day'], ['black', 'night']]) {
  for (const locale of ['en', 'zh-CN']) {
    test(`#4136: released Quota comparison fits in ${finish}, ${locale}`, async ({ page }) => {
      await page.clock.setFixedTime(Date.parse(NOW));
      const { send, receive, input, frames } = await load(page, '&hardware=native', { locale, theme, reduceMotion: true });
      expect(await receive(send('visibility', { visible: true, occluded: false, key: true }))).toBe(true);
      expect(await receive(send('display', { data: teEdgeFixture('models-current-high', NOW) }))).toBe(true);
      const drag = async (phase, tier) => {
        const event = { kind: 'knobDrag', partId: 'knob', pointerGen: 1, mode: 'capCentre', phase, ...(tier ? { tier } : {}) };
        expect(await receive(input(event))).toBe(true);
      };
      await drag('began');
      await drag('changed', 'XH');
      expect((await frames()).at(-1).frame.previewTier).toBe('XH');
      await drag('changed', 'H');
      await drag('ended');
      const released = (await frames()).at(-1);
      expect(lit(released)).toContain('key-page-quota-lamp');
      expect(released.frame).toMatchObject({ currentTier: 'H', recommendedTier: 'M', previewTier: 'H' });
      await expect(page.locator('[data-role=te-deck]')).toHaveAttribute('data-finish', finish);
      await page.evaluate(() => document.fonts.ready);
      const verify = async () => {
        const errors = await page.evaluate(verifyQuotaComparison);
        for (const error of errors) console.log(finish, locale, error);
        return errors;
      };
      expect(await verify()).toEqual([]);

      const captions = page.locator('.te-lower .te-comparison > div > small');
      await captions.nth(1).evaluate(node => { node.textContent = node.textContent.repeat(12); });
      const clipped = await verify();
      expect(clipped).toHaveLength(1);
      expect(clipped[0]).toMatch(/^column 1 caption: .*outside column.*clipped by element/);

      await captions.nth(1).evaluate(node => { node.textContent = node.title; });
      await captions.nth(2).evaluate(node => { node.style.top = '61px'; });
      const overlap = await verify();
      expect(overlap).toHaveLength(1);
      expect(overlap[0]).toMatch(/^column 2 caption: .*overlaps marker/);
    });
  }
}

test('#4136: Quota echoes the current preview through release and refresh until the native exit', async ({ page }) => {
  const data = withEffortComparisons(withFiveEffortSessions(FIXTURES.normal.skin.mut(acceptanceFixture().data)));
  const start = Date.parse(NOW);
  await page.clock.setFixedTime(start);
  const { send, receive, input, frames } = await load(page, '&hardware=native');
  expect(await receive(send('visibility', { visible: true, occluded: false, key: true }))).toBe(true);
  expect(await receive(send('display', { data }))).toBe(true);
  const selected = page.locator('[data-role=te-model-key][aria-pressed=true]');
  const model = await selected.innerText();
  const actions = () => page.evaluate(() => window.posted.filter(message => message.type === 'action'));
  const initialActions = await actions();
  const values = page.locator('.te-lower [data-role=comparison-value]');
  const check = async tier => {
    const { frame } = (await frames()).at(-1);
    expect(frame).toMatchObject({ currentTier: 'H', recommendedTier: 'H' });
    expect(frame.previewTier).toBe(tier);
    expect(await selected.innerText()).toBe(model);
    if (!tier) {
      expect(await values.count()).toBe(0);
      return;
    }
    expect(await values.count()).toBe(3);
    expect(await page.locator('.te-lower .te-comparison').isVisible()).toBe(true);
    expect(await page.locator('[data-role=te-dot] .cur').count()).toBe(1);
    if (tier === 'H') expect(await values.allTextContents()).toEqual(['±0%', '×1.0', '×1.0']);
  };
  const take = async (event, tier) => {
    const raw = input(event.kind === 'key' ? event : { partId: 'knob', ...event });
    expect(await receive(raw)).toBe(true);
    expect((await frames()).at(-1).through).toBe(JSON.parse(raw).sequence);
    await check(tier);
  };
  const drag = (pointerGen, phase, tier) => take({
    kind: 'knobDrag', pointerGen, mode: 'capCentre', phase, ...(phase === 'changed' ? { tier } : {}),
  }, tier);
  const refresh = async elapsed => {
    await page.clock.setFixedTime(start + elapsed);
    expect(await receive(send('display', { data }))).toBe(true);
    await check('H');
  };

  await check();
  // With no control focused, the page handles both arrows and the shell sees only their frames.
  await take({ kind: 'key', key: 'ArrowRight', code: 'ArrowRight', modifiers: [], isRepeat: false }, 'XH');
  await take({ kind: 'key', key: 'ArrowLeft', code: 'ArrowLeft', modifiers: [], isRepeat: false }, 'H');
  await take({ kind: 'knobPreviewExit' });
  await drag(1, 'began');
  await drag(1, 'changed', 'M');
  await drag(1, 'changed', 'H');
  await drag(1, 'changed', 'XH');
  await drag(1, 'changed', 'H');
  await drag(1, 'ended', 'H');
  // The native clock test supplies the timing of this exit. A display alone never dismisses it.
  await refresh(3999);
  await refresh(4000);
  await take({ kind: 'knobPreviewExit' });
  await take({ kind: 'knobStep', tier: 'M' }, 'M');
  await take({ kind: 'knobStep', tier: 'H' }, 'H');
  await take({ kind: 'knobScroll', source: 'wheel', tier: 'XH' }, 'XH');
  await take({ kind: 'knobStep', tier: 'H' }, 'H');
  await take({ kind: 'knobPreviewExit' });
  expect(await actions()).toEqual(initialActions);
});

// #4295: the four seconds of a released preview run in the shell. No way of leaving the Deck may keep the page's half of it.
test('#4295: a comparison resting on the current tier ends when the Deck is covered, loses its page or the shell ends it', async ({ page }) => {
  const data = withEffortComparisons(withFiveEffortSessions(FIXTURES.normal.skin.mut(acceptanceFixture().data)));
  const start = Date.parse(NOW);
  await page.clock.setFixedTime(start);
  const { send, receive, input, frames } = await load(page, '&hardware=native');
  const shown = { visible: true, occluded: false, key: true };
  const visibility = state => receive(send('visibility', { ...shown, ...state }));
  const take = async (event, head) => expect(await receive(input({ partId: 'knob', ...event }, { head }))).toBe(true);
  const frame = async () => (await frames()).at(-1).frame;
  const values = page.locator('.te-lower [data-role=comparison-value]');
  expect(await visibility()).toBe(true);
  expect(await receive(send('display', { data }))).toBe(true);
  const model = await page.locator('[data-role=te-model-key][aria-pressed=true]').innerText();
  const covered = [{ occluded: true, key: false }, { visible: false, key: false }];
  let pointerGen = 0;
  const ends = {
    'covered, and no exit reaches the page': async () => {
      expect(await visibility(covered[0])).toBe(true);
      expect((await frame()).previewTier).toBeUndefined();
    },
    'hidden, and no exit reaches the page': async () => { expect(await visibility(covered[1])).toBe(true); },
    'covered, and the exit comes late': async () => {
      expect(await visibility(covered[0])).toBe(true);
      await take({ kind: 'knobPreviewExit' }, covered[0]);
    },
    // Sleep and a change of the display: the Deck stays in sight, and another app can have the keyboard.
    'an exit while the Deck is key': () => take({ kind: 'knobPreviewExit' }),
    'an exit while another window is key': async () => {
      expect(await visibility({ key: false })).toBe(true);
      expect((await frame()).previewTier, 'losing the keyboard alone ends nothing').toBeDefined();
      await take({ kind: 'knobPreviewExit' }, { key: false });
    },
    'another page and back': async () => {
      await take({ kind: 'commit', partId: 'key-page-usage', pointerGen: ++pointerGen });
      expect((await frame()).previewTier).toBeUndefined();
      await take({ kind: 'commit', partId: 'key-page-quota', pointerGen: ++pointerGen });
    },
  };
  for (const [way, end] of Object.entries(ends)) {
    for (const tier of ['XH', 'H']) await take({ kind: 'knobStep', tier });
    expect((await frame()).previewTier, way).toBe('H');
    await expect(values, way).toHaveCount(3);
    await end();
    await page.clock.setFixedTime(start + 5000);
    expect(await visibility()).toBe(true);
    const after = await frame();
    expect(after, way).toMatchObject({ currentTier: 'H' });
    expect(after.previewTier, way).toBeUndefined();
    expect(await page.locator('[data-role=te-model-key][aria-pressed=true]').innerText(), way).toBe(model);
    await expect(values, way).toHaveCount(0);
    await expect(page.locator('.te-lower .te-quota-conclusion'), way).toBeVisible();
    await expect(page.locator('.te-lower [data-role=quota-tape]'), way).toBeVisible();
    await page.clock.setFixedTime(start);
  }
});

test('#4295: Alerts accepts the resting exit and keeps a different tier', async ({ page }) => {
  await page.clock.setFixedTime(Date.parse(NOW));
  const { send, receive, input, frames } = await load(page, '&hardware=native', { theme: 'day', reduceMotion: true });
  expect(await receive(send('visibility', { visible: true, occluded: false, key: true }))).toBe(true);
  expect(await receive(send('display', { data: teEdgeFixture('models-current-high', NOW) }))).toBe(true);
  const take = async event => {
    expect(await receive(input(event))).toBe(true);
    return (await frames()).at(-1).frame;
  };
  const values = page.locator('.te-lower [data-role=comparison-value]');
  let pointerGen = 0;
  for (const resting of [true, false]) {
    await take({ kind: 'knobStep', partId: 'knob', tier: 'XH' });
    if (resting) await take({ kind: 'knobStep', partId: 'knob', tier: 'H' });
    const opened = await take(commit('key-alert', ++pointerGen));
    expect(opened.inputLock.allowedParts).not.toContain('knob');
    expect(opened.previewTier).toBe(resting ? 'H' : 'XH');
    if (resting) expect((await take({ kind: 'knobPreviewExit', partId: 'knob' })).previewTier).toBeUndefined();
    const closed = await take(commit('key-alert', ++pointerGen));
    expect(closed.inputLock).toBeUndefined();
    expect(closed.previewTier).toBe(resting ? undefined : 'XH');
    expect(closed.lamps).toContainEqual(expect.objectContaining({ partId: 'key-model-1-lamp', state: 'orange' }));
    await expect(values).toHaveCount(resting ? 0 : 3);
    if (resting) {
      await expect(page.locator('.te-lower .te-quota-conclusion')).toBeVisible();
      await expect(page.locator('.te-lower [data-role=quota-tape]')).toBeVisible();
    }
  }
});

test('a press before any visibility message lights its lamp once, and a clear ends its view', async ({ page }) => {
  const { send, receive, input, frames } = await load(page, '&hardware=native');
  expect(await page.evaluate(() => window.posted.map(message => message.type).slice(0, 2))).toEqual(['ready', 'hardwareFrame']);
  expect(await receive(send('display', { data: capture() }))).toBe(true);
  // The host vouches for the page in the header; the input itself still has to name this page's own view.
  for (const context of [[sessionId, '41', 'epoch-z'].join('/'), ['00000000-0000-4000-8000-0000000000ff', sessionId, '41', 'epoch-z'].join('/')]) {
    expect(await receive(input(commit('key-page-where', 1), { context }))).toBe('hardware.refused');
  }
  expect(lit((await frames()).at(-1))).not.toContain('key-page-where-lamp');
  const usage = input(commit('key-page-usage', 1)), key = input({ kind: 'key', key: '3', code: 'Digit3', modifiers: ['meta'], isRepeat: false }), old = input(commit('key-page-quota', 2));
  expect(await receive(usage)).toBe(true);
  let last = (await frames()).at(-1);
  expect(lit(last)).toContain('key-page-usage-lamp');
  expect(last).toMatchObject({ through: JSON.parse(usage).sequence, frame: { context: CONTEXT, viewRevision: 3 } });
  expect(await receive(usage)).toBe('recv.sequence');
  expect(await receive(key)).toBe(true);
  expect(lit((await frames()).at(-1))).toContain('key-page-where-lamp');

  expect(await page.evaluate(raw => window.modelPlanCockpit.clear(raw), send('clear', { generation: '42', viewRevision: '4' }))).toBe(true);
  const all = await frames();
  last = all.at(-1);
  expect(last).toMatchObject({ viewRevision: '4', frame: { context: [pageId, sessionId, '42', 'epoch-z'].join('/'), viewRevision: 4 } });
  // Whatever the page drew on its way to the clear still says so in both places, so the host can drop it.
  for (const message of all) expect(message.frame.viewRevision).toBe(Number(message.viewRevision));
  expect(await receive(old)).toBe('recv.sequence');
  const next = { generation: '42', viewRevision: '4' };
  expect(await receive(input(commit('key-page-usage', 1), { head: next, context: last.frame.context, viewRevision: 4 }))).toBe('hardware.refused');
  expect(await receive(input(commit('key-close', 3), { head: next, context: last.frame.context, viewRevision: 4 }))).toBe(true);
  expect(await page.evaluate(() => window.posted.filter(message => message.action === 'close').length)).toBe(1);
});

test('a key on the glass asks for focus in a frame that answers no input, again in the next view until it is confirmed', async ({ page }) => {
  const { send, receive, input, frames } = await load(page, '&hardware=native');
  expect(await receive(send('display', { data: capture() }))).toBe(true);
  const shown = input({ kind: 'focusChanged', partId: 'lcd-main' });
  expect(await receive(shown)).toBe(true);
  await page.keyboard.press('ArrowDown');
  const request = { kind: 'focusRequest', partId: 'lcd-main' };
  expect((await frames()).at(-1)).toMatchObject({ through: JSON.parse(shown).sequence, frame: { focus: request } });
  const clear = async revision => {
    expect(await page.evaluate(raw => window.modelPlanCockpit.clear(raw), send('clear', { viewRevision: String(revision) }))).toBe(true);
    return (await frames()).findLast(message => message.viewRevision === String(revision));
  };
  expect((await clear(4)).frame).toMatchObject({ viewRevision: 4, focus: request });
  expect(await receive(input({ kind: 'focusChanged', partId: 'lcd-main' }, { head: { viewRevision: '4' }, viewRevision: 4 }))).toBe(true);
  expect((await clear(5)).frame.focus).toBeUndefined();
});

test('the mode is off unless the host asks for it', async ({ page }) => {
  for (const query of ['', '&hardware=on']) {
    const { receive, input, frames } = await load(page, query);
    expect(await page.evaluate(() => document.querySelector('[data-hardware]'))).toBeNull();
    expect(await receive(input(commit('key-page-usage', 1)))).toBe('hardware.off');
    expect(await frames()).toEqual([]);
  }
});
