// SPDX-License-Identifier: MIT
// P2-22: the page as the native shell loads it (main.ts, `hardware=native`), reached only through the bridge's messages.
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { scenes } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { appearance, capture, commands, pageId, sessionId, shell } from '../fixture.mjs';
import { FIXTURES } from '../fidelity/fixtures.mjs';
import { withEffortComparisons } from '../te-comparison-fixture.mjs';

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
  const request = { kind: 'focusRequest', partId: 'key-sub-1' };
  expect((await frames()).at(-1)).toMatchObject({ through: JSON.parse(shown).sequence, frame: { focus: request } });
  const clear = async revision => {
    expect(await page.evaluate(raw => window.modelPlanCockpit.clear(raw), send('clear', { viewRevision: String(revision) }))).toBe(true);
    return (await frames()).findLast(message => message.viewRevision === String(revision));
  };
  expect((await clear(4)).frame).toMatchObject({ viewRevision: 4, focus: request });
  expect(await receive(input({ kind: 'focusChanged', partId: 'key-sub-1' }, { head: { viewRevision: '4' }, viewRevision: 4 }))).toBe(true);
  expect((await clear(5)).frame.focus).toBeUndefined();
});

test('the mode is off unless the host asks for it, and the Glance has none', async ({ page }) => {
  for (const query of ['', '&hardware=on', '&form=glance&hardware=native']) {
    const { receive, input, frames } = await load(page, query);
    expect(await page.evaluate(() => document.querySelector('[data-hardware]'))).toBeNull();
    expect(await receive(input(commit('key-page-usage', 1)))).toBe('hardware.off');
    expect(await frames()).toEqual([]);
  }
});

test('keyboard help takes Deck focus and blocks hardware until it closes', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-11-04T12:00:00Z'));
  const { send, receive, input, frames } = await load(page, '&hardware=native');
  const { scene, mut } = FIXTURES.normal.skin;
  const data = withEffortComparisons(mut(scenes[scene]().data));
  expect(await receive(send('display', { data }))).toBe(true);
  const key = (key, modifiers = []) => ({ kind: 'key', key, code: key === '?' ? 'Slash' : key, modifiers, isRepeat: false });
  const help = page.getByRole('dialog');
  const frame = async () => (await frames()).at(-1).frame;
  await receive(input({ kind: 'focusChanged', partId: 'range-lever' }));
  expect(await receive(input({ kind: 'knobStep', partId: 'knob', tier: 'XH' }))).toBe(true);
  const before = (await frames()).at(-1);
  expect(before.frame.previewTier).toBe('XH');

  await receive(input(key('?', ['shift'])));
  await expect(help.getByRole('button')).toBeFocused();
  expect(await frame()).toMatchObject({ modalOpen: true, focus: { kind: 'focusRequest', partId: 'lcd-main' } });
  await receive(input({ kind: 'focusChanged', partId: 'key-page-usage' }));
  for (const event of [commit('key-page-usage', 1), key('3', ['meta']),
    { kind: 'slider', partId: 'range-lever', phase: 'committed', position: 2 },
    { kind: 'knobStep', partId: 'knob', tier: 'MAX' }]) {
    expect(await receive(input(event))).toBe(true);
  }
  expect(lit((await frames()).at(-1))).toEqual(lit(before));
  expect(await frame()).toMatchObject({ sliderPosition: before.frame.sliderPosition });
  expect((await frame()).previewTier).toBe(before.frame.previewTier);
  await page.keyboard.press('Tab');
  await expect(help.getByRole('button')).toBeFocused();
  expect((await frame()).focus?.kind).not.toBe('focusExit');
  await help.getByRole('button').click();
  await expect.poll(frame).toMatchObject({ focus: { kind: 'focusRequest', partId: 'range-lever' } });
  expect((await frame()).modalOpen).toBeFalsy();
  expect(await receive(input(commit('key-page-usage', 2)))).toBe(true);
  expect(lit((await frames()).at(-1))).toContain('key-page-usage-lamp');
});
