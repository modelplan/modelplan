// SPDX-License-Identifier: MIT
// P2-22: the page as the native shell loads it (main.ts, `hardware=native`), reached only through the bridge's messages.
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, capture, commands, pageId, sessionId, shell } from '../fixture.mjs';
import { acceptanceFixture, NOW } from '../acceptance-fixture.mjs';
import { FIXTURES } from '../fidelity/fixtures.mjs';
import { withEffortComparisons, withFiveEffortSessions } from '../te-comparison-fixture.mjs';

const CONTEXT = [pageId, sessionId, '41', 'epoch-z'].join('/');

async function load(page, query) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.addInitScript(() => {
    window.posted = [];
    Object.defineProperty(window, 'webkit', { configurable: true, value: { messageHandlers: { cockpit: { postMessage: raw => window.posted.push(JSON.parse(raw)) } } } });
  });
  await page.goto('/?pageId=' + pageId + '&skin=te' + query);
  await page.waitForFunction(() => window.modelPlanCockpit);
  const send = commands();
  const receive = raw => page.evaluate(raw => window.modelPlanCockpit.receive(raw) || window.modelPlanCockpit.reject(), raw);
  expect(await receive(send('load', { appearance: { ...appearance, theme: 'day' }, shell }))).toBe(true);
  const window_ = { visible: true, occluded: false, key: true };
  const input = (event, { head = {}, ...view } = {}) => send('hardware', { ...window_, ...head, input: { context: CONTEXT, viewRevision: 3, ...view, event } });
  return { send, receive, input, frames: () => page.evaluate(() => window.posted.filter(message => message.type === 'hardwareFrame')) };
}
const commit = (partId, pointerGen) => ({ kind: 'commit', partId, pointerGen });
const lit = message => message.frame.lamps.filter(lamp => lamp.state === 'orange').map(lamp => lamp.partId);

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
