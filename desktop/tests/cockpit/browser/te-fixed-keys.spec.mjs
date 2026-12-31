// SPDX-License-Identifier: MIT
// #4268: the native Deck prints the fixed key names before the page's first frame. This holds the recorded legends of that
// frame to the page; unit/native-source.test.mjs and NativeDeckInputTests hold the native names to the record.
// `UPDATE_DECK_FIRST_FRAME=1` records them again.
import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';

const recorded = new URL('../deck-first-frame-legends.json', import.meta.url);

for (const locale of ['en', 'zh-CN']) {
  test(`the first frame of the page prints the recorded legends: ${locale}`, async ({ page }) => {
    await page.addInitScript(() => {
      window.posted = [];
      Object.defineProperty(window, 'webkit', { configurable: true, value: { messageHandlers: { cockpit: { postMessage: raw => window.posted.push(JSON.parse(raw)) } } } });
    });
    await page.goto('/?pageId=' + pageId + '&skin=te&hardware=native');
    await page.waitForFunction(() => window.modelPlanCockpit);
    const send = commands();
    expect(await page.evaluate(raw => window.modelPlanCockpit.receive(raw), send('load', { appearance: { ...appearance, locale }, shell }))).toBe(true);
    // No display was sent: this is the frame the native Deck shows first.
    const { frame } = await page.evaluate(() => window.posted.find(message => message.type === 'hardwareFrame'));
    if (process.env.UPDATE_DECK_FIRST_FRAME) {
      const all = { ...JSON.parse(readFileSync(recorded, 'utf8')), [locale]: frame.legends };
      writeFileSync(recorded, '{\n' + Object.entries(all).map(([key, legends]) => `  ${JSON.stringify(key)}: [\n` +
        legends.map(legend => '    ' + JSON.stringify(legend)).join(',\n') + '\n  ]').join(',\n') + '\n}\n');
    }
    expect(frame.legends).toEqual(JSON.parse(readFileSync(recorded, 'utf8'))[locale]);
    // The native Deck prints Next as unavailable until this frame.
    expect(frame.disabled.map(part => part.partId)).toContain('key-next');
  });
}
