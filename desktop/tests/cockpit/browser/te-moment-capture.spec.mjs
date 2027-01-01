// SPDX-License-Identifier: MIT
// #4311: every state of the design capture 4380-te-quota-moment, loaded as the Mac harness loads it: the native-hardware
// page, only Date.now frozen, the fixture's data sent as it is, the subscription's key pressed on the hardware, the same
// keys on the strip, and the same three scripts. A wait that no page can meet would cost the Mac run its picture.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, pageId, rawCommands, sessionId, shell } from '../fixture.mjs';
import { MOMENT_SCENES, momentState } from '../te-moment-capture-fixture.mjs';

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });

/** `raw` sends another payload in the data's place. */
async function load(page, name, language, raw) {
  const state = momentState(name, language);
  // The hosted Macs run with Reduce Motion on.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(now => {
    Date.now = () => now;
    window.posted = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: text => window.posted.push(JSON.parse(text)) } } };
  }, state.now);
  await page.goto('/?pageId=' + pageId + '&skin=te&hardware=native');
  await expect.poll(() => page.evaluate(() => !!window.modelPlanCockpit)).toBe(true);
  const send = rawCommands();
  const receive = async (type, payload) => expect(await page.evaluate(text =>
    window.modelPlanCockpit.receive(text) ? null : window.modelPlanCockpit.reject(), send(type, payload)), type).toBeNull();
  const shown = { ...shell, range: '7d' }, window_ = { visible: true, occluded: false, key: true };
  await receive('load', { appearance: { ...appearance, theme: 'day', locale: language === 'zh-CN' ? 'zh-CN' : 'en',
    reduceMotion: true }, shell: shown, ...(state.showUsed ? { showUsedPercent: true } : {}) });
  await receive('visibility', window_);
  await receive('display', { data: raw ?? state.data });
  return { state, receive, shown, window_ };
}

/** A script as the harness hands it to `callAsyncJavaScript`: the body of an async function. */
const run = (page, body) => page.evaluate(body => Object.getPrototypeOf(async () => {}).constructor(body)(), body);

for (const language of ['en-US', 'zh-CN']) for (const name of Object.keys(MOMENT_SCENES)) {
  test(`capture state: ${name} (${language})`, async ({ page }) => {
    const { state, receive, shown, window_ } = await load(page, name, language);
    await expect.poll(() => run(page, 'return ' + state.ready)).toBe(true);
    const scope = MOMENT_SCENES[name].what().scope;
    expect(!!state.key).toBe(scope !== 'all');
    if (state.key) {
      await receive('hardware', { ...window_, input: { context: [pageId, sessionId, '41', 'epoch-z'].join('/'),
        viewRevision: 3, event: { kind: 'commit', partId: state.key, pointerGen: 1 } } });
      // The page asks the host for the subscription's page, and the host answers in the shell, as the harness does.
      const asked = () => page.evaluate(() => window.posted.find(message => message.action === 'scopeSelect')?.key);
      await expect.poll(asked).toBeTruthy();
      await receive('shell', { ...shown, scope: await asked() });
      await expect.poll(() => run(page, "return !!document.querySelector('[data-role=te-subscription][aria-pressed=true]')")).toBe(true);
    }
    if (state.hours || state.events) await run(page, "document.querySelector('[data-role=quota-tape]').focus(); return true");
    for (let step = 0; step < state.hours; step++) await page.keyboard.press('Shift+ArrowRight');
    for (let step = 0; step < state.events; step++) await page.keyboard.press('ArrowRight');
    await expect.poll(() => run(page, 'return ' + state.check)).toBe(true);
    expect(await run(page, state.settle)).toBe(true);
  });
}

// The payload is part of the wait: without the facts the engine adds, the page draws no forecast and the state never
// comes, so the harness would wait out its limit on it.
test('a capture state needs the engine facts in its data', async ({ page }) => {
  const { state } = await load(page, 'expected-all', 'en-US', MOMENT_SCENES['expected-all'].what().data);
  await expect.poll(() => run(page, 'return ' + state.ready)).toBe(true);
  await run(page, "document.querySelector('[data-role=quota-tape]').focus(); return true");
  for (let step = 0; step < state.hours; step++) await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(() => run(page, "return (document.querySelector('.te-quota-conclusion')?.textContent ?? '').includes('Fri 10:40')")).toBe(true);
  expect(await run(page, 'return ' + state.check)).toBe(false);
});
