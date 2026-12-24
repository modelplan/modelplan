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
/** Design review #2479 B2: one conclusion line above the divider, never a second line across it. Design review #2785: the
 *  grey part after the heading is drawn whole or left out with its " · ", never cut; the hover title keeps it. */
async function expectOneLine(page, detail) {
  await expect(page.locator('.te-tape-note')).toHaveCount(0);
  const boxes = () => page.locator('.te-quota-conclusion').evaluate((heading, text) => {
    const box = element => element.getBoundingClientRect();
    const more = heading.querySelector('.te-conclusion-more');
    const head = box(heading);
    const drawn = !!more && getComputedStyle(more).display !== 'none';
    return { aboveDivider: head.bottom <= box(document.querySelector('[data-role=quota-tape]')).top,
      oneLine: heading.clientHeight < 2 * parseFloat(getComputedStyle(heading).lineHeight),
      detail: !drawn ? 'absent' : more.textContent.includes(text) && more.scrollWidth <= more.clientWidth &&
        box(more).right <= head.right + 1 ? 'whole' : 'cut',
      titled: heading.title.includes(text) };
  }, detail.text);
  await expect.poll(boxes).toEqual({ aboveDivider: true, oneLine: true, detail: detail.shown, titled: true });
}

for (const [theme, reduceMotion] of ['night', 'day'].flatMap(theme => [false, true].map(reduceMotion => [theme, reduceMotion]))) {
  const finish = theme === 'day' ? 'silver' : 'black';
  test.describe(`${finish}, ${reduceMotion ? 'reduced motion' : 'motion'}`, () => {
    for (const locale of ['en', 'zh-CN']) {
      test(`D791 D26 TE Deck explains expired quota in ${locale}`, async ({ page }) => {
        await page.clock.setFixedTime(now);
        await page.addInitScript(() => {
          window.webkit = { messageHandlers: { cockpit: { postMessage() {} } } };
        });
        await page.goto('/?skin=te&pageId=' + pageId + '&form=deck');
        const send = rawCommands();
        const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
        expect(await receive('load', { appearance: { ...appearance, locale, theme, reduceMotion }, shell })).toBe(true);
        expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);

        const data = sampleWithDetails();
        data.projection.rows = data.projection.rows.slice(0, 2);
        const [codex, claude] = data.projection.rows;
        const [codexAccount] = codex.accounts;
        const [claudeAccount] = claude.accounts;
        const observedAt = now.toISOString();
        const until = new Date(+now + 60_000).toISOString();
        for (const row of [codex, claude]) {
          Object.assign(row, { state: 'fresh', expiresAt: null });
          Object.assign(row.accounts[0], { observedAt, freshUntil: until, valueState: 'current' });
          for (const window of row.accounts[0].windows) {
            Object.assign(window, { observedAt, current: true, validUntil: until, resetsAt: until, displayUntil: until });
          }
        }
        const withdrawn = { ...captured.quotaDisplay.at(-1) };
        delete withdrawn.from;
        const codexDeadline = new Date(deadline).toISOString();
        Object.assign(codexAccount, {
          observedAt: captured.observedAt, valueState: 'retained',
          quotaDisplay: [captured.quotaDisplay[0], { ...withdrawn, from: codexDeadline }],
        });
        for (const window of codexAccount.windows) window.displayUntil = codexDeadline;
        codex.state = 'stale';
        // P2-49 excludes unused session resets from the headline.
        for (const window of claudeAccount.windows) Object.assign(window, { role: 'weekly', durationSeconds: 604_800 });
        claudeAccount.quotaDisplay = quotaTimeline(claude, claudeAccount, [], +now);
        expect(await receive('display', { data })).toBe(true);
        const headline = page.locator('.te-quota-conclusion');
        const zh = locale === 'zh-CN';
        const screenshot = async state => {
          if (process.env.QUOTA_EXPIRY_SHOTS) {
            await page.screenshot({ animations: 'disabled', path: `${process.env.QUOTA_EXPIRY_SHOTS}/${state}-deck-${finish}-${zh ? 'zh' : 'en'}.png` });
          }
        };
        await expect(headline).toHaveText(zh ? /重置/ : /resets/);

        const expired = zh ? '读数已过期' : 'Readings are out of date';
        const updates = zh ? '下次成功读取后更新' : 'Updates after the next successful read.';
        const nextRead = page.getByText(updates, { exact: true });
        const line = `${expired} · ${updates}`;
        // #2708: beside a usable reading the All view names the old subscription.
        const named = `${zh ? 'Codex 读数过期' : 'Codex reading is out of date'} · ${updates}`;
        expect(await receive('tick', { nowUnixMs: String(deadline), reason: 'deadline' })).toBe(true);
        await expect(headline).toHaveText(named);
        await expect(headline).toHaveAttribute('title', named);
        // The English detail does not fit beside the heading; the Chinese one does.
        const detail = { text: updates, shown: zh ? 'whole' : 'absent' };
        await expectOneLine(page, detail);
        await expect(nextRead).toBeVisible({ visible: zh });
        await screenshot('one-expired');

        for (const account of [codexAccount, claudeAccount]) {
          Object.assign(account, { observedAt: captured.observedAt, freshUntil: null, valueState: 'none', windows: [], quotaDisplay: [withdrawn] });
        }
        claude.state = 'stale';
        expect(await receive('display', { data })).toBe(true);
        await expect(headline).toHaveText(line);
        await expectOneLine(page, detail);
        await expect(nextRead).toBeVisible({ visible: zh });
        expect(await headline.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
        await screenshot('expired');
      });
    }
  });
}

test('D791 D887 TE Deck explains rebuilt quota expiry alone and beside a current subscription', async ({ page }) => {
  const rebuilt = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/rows-quota-display-rebuilt.json', import.meta.url)));
  const [expired] = rebuilt.result.data.projection.rows;
  const at = Date.parse(captured.quotaDisplay.at(-1).from);
  await page.clock.setFixedTime(at);
  await page.addInitScript(() => {
    window.webkit = { messageHandlers: { cockpit: { postMessage() {} } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId + '&form=deck');
  const send = rawCommands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance, shell })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('seen', { ids: [] })).toBe(true);

  const data = sampleWithDetails();
  data.subscriptions = [];
  const current = data.projection.rows[1];
  const observedAt = new Date(at).toISOString();
  const until = new Date(at + 60_000).toISOString();
  Object.assign(current, { state: 'fresh', expiresAt: null });
  const [account] = current.accounts;
  Object.assign(account, { observedAt, freshUntil: until, valueState: 'current' });
  for (const window of account.windows) {
    Object.assign(window, { role: 'weekly', durationSeconds: 604_800, observedAt, current: true, validUntil: until, resetsAt: until, displayUntil: until });
  }
  account.quotaDisplay = quotaTimeline(current, account, [], at);

  const headline = page.locator('.te-quota-conclusion');
  data.projection.rows = [current];
  expect(await receive('display', { data })).toBe(true);
  await expect(headline).toHaveText(/resets/);

  const second = structuredClone(expired);
  Object.assign(second, { id: 'codex', name: { en: 'Codex', zh: 'Codex' } });
  second.accounts[0].subscriptionRef = null;
  for (const [name, rows, heading] of [['sole expired subscription', [expired], 'Readings are out of date'],
    ['expired beside current', [expired, current], 'Kimi Code reading is out of date'],
    ['two expired beside current', [expired, second, current], 'Kimi Code, Codex readings are out of date']]) {
    await test.step(name, async () => {
      data.projection.rows = rows;
      expect(await receive('display', { data })).toBe(true);
      await expect.soft(headline).toHaveText(`${heading} · Updates after the next successful read.`, { timeout: 1500 });
      await expectOneLine(page, { text: 'Updates after the next successful read.', shown: 'absent' });
    });
  }
});
