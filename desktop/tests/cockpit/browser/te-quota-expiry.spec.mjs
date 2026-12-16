// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, pageId, rawCommands, sampleWithDetails, shell } from '../fixture.mjs';
import { quotaTimeline } from '../quota-display-fixture.mjs';

const snapshot = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/rows-quota-display.json', import.meta.url)));
const captured = snapshot.result.data.projection.rows[0].accounts[0];
const deadline = Date.parse(captured.quotaDisplay.find(entry => entry.availabilityNotice?.showWithAvailable).from);
const now = new Date(deadline - 1);

test.use({ viewport: { width: 580, height: 528 }, deviceScaleFactor: 2 });
for (const locale of ['en', 'zh-CN']) {
  test(`D791 D26 TE Deck explains expired quota in ${locale}`, async ({ page }) => {
    await page.clock.setFixedTime(now);
    await page.addInitScript(() => {
      window.webkit = { messageHandlers: { cockpit: { postMessage() {} } } };
    });
    await page.goto('/?skin=te&pageId=' + pageId + '&form=deck');
    const send = rawCommands();
    const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
    expect(await receive('load', { appearance: { ...appearance, locale, theme: 'night' }, shell })).toBe(true);
    expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);

    const data = sampleWithDetails();
    data.projection.rows = data.projection.rows.slice(0, 2);
    const [codex, claude] = data.projection.rows;
    const [codexAccount] = codex.accounts;
    const [claudeAccount] = claude.accounts;
    const until = new Date(+now + 60_000).toISOString();
    for (const row of [codex, claude]) {
      Object.assign(row, { state: 'fresh', expiresAt: null });
      Object.assign(row.accounts[0], { observedAt: now.toISOString(), freshUntil: until, valueState: 'current' });
      for (const window of row.accounts[0].windows) {
        Object.assign(window, { current: true, validUntil: until, resetsAt: until, displayUntil: until });
      }
    }
    claudeAccount.quotaDisplay = quotaTimeline(claude, claudeAccount, [], +now);
    const withdrawn = { ...captured.quotaDisplay.at(-1) };
    delete withdrawn.from;
    const codexDeadline = new Date(deadline).toISOString();
    Object.assign(codexAccount, {
      observedAt: captured.observedAt, valueState: 'retained',
      quotaDisplay: [captured.quotaDisplay[0], { ...withdrawn, from: codexDeadline }],
    });
    for (const window of codexAccount.windows) window.displayUntil = codexDeadline;
    codex.state = 'stale';
    expect(await receive('display', { data })).toBe(true);
    const headline = page.locator('.te-quota-conclusion');
    const zh = locale === 'zh-CN';
    const screenshot = async state => {
      if (process.env.QUOTA_EXPIRY_SHOTS) {
        await page.screenshot({ animations: 'disabled', path: `${process.env.QUOTA_EXPIRY_SHOTS}/${state}-deck-black-${zh ? 'zh' : 'en'}.png` });
      }
    };
    await expect(headline).toHaveText(zh ? /^能用：/ : /^Available:/);

    const expired = zh ? '读数已过期' : 'Readings are out of date';
    const nextRead = page.getByText(zh ? '下次成功读取后更新' : 'Updates after the next successful read.', { exact: true });
    expect(await receive('tick', { nowUnixMs: String(deadline), reason: 'deadline' })).toBe(true);
    await expect(headline).toHaveText(expired);
    await expect(nextRead).toBeVisible();
    await screenshot('one-expired');

    for (const account of [codexAccount, claudeAccount]) {
      Object.assign(account, { observedAt: captured.observedAt, freshUntil: null, valueState: 'none', windows: [], quotaDisplay: [withdrawn] });
    }
    for (const row of [codex, claude]) row.state = 'empty';
    expect(await receive('seen', { ids: [] })).toBe(true);
    expect(await receive('display', { data })).toBe(true);
    await expect(headline).toHaveText(expired);
    await expect(nextRead).toBeVisible();
    expect(await headline.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await screenshot('expired');
  });
}
