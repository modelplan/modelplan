// SPDX-License-Identifier: MIT
// #4311: every state of the design capture 4380-te-quota-moment, reached with the keys the Mac harness presses and
// waited for with the same expression. A wait that no page can meet would cost the Mac run its picture.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { openDeck } from '../quota-states-fixture.mjs';
import { MOMENT_SCENES, momentState } from '../te-moment-capture-fixture.mjs';

test.use({ timezoneId: 'UTC', viewport: { width: 580, height: 528 } });

for (const locale of ['en', 'zh-CN']) for (const [name, state] of Object.entries(MOMENT_SCENES)) {
  test(`capture state: ${name} (${locale})`, async ({ page }) => {
    const { check, hours, events, key, ready } = momentState(name, locale === 'en' ? 'en-US' : locale);
    const what = state.what();
    expect(!!key).toBe(what.scope !== 'all');
    // As the harness does: the page opens on All, and a subscription's key then changes the page the host shows.
    const { receive, shell } = await openDeck(page, { ...what, scope: 'all' }, locale, { expect });
    await expect.poll(() => page.evaluate(ready)).toBe(true);
    if (key) await receive('shell', { ...shell, scope: what.scope });
    await page.evaluate(() => document.fonts.ready);
    const strip = page.locator('[data-role=quota-tape]');
    if (hours || events) await strip.focus();
    for (let step = 0; step < hours; step++) await page.keyboard.press('Shift+ArrowRight');
    for (let step = 0; step < events; step++) await page.keyboard.press('ArrowRight');
    await expect.poll(() => page.evaluate(check)).toBe(true);
  });
}
