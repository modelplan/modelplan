// SPDX-License-Identifier: MIT
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const instant = '2026-11-04T12:30:00Z';

function failedDisplay() {
  const data = sampleWithDetails();
  const [row] = data.projection.rows;
  const [account] = row.accounts;
  const expiresAt = '2026-11-04T13:00:00Z';
  row.expiresAt = expiresAt;
  account.freshUntil = expiresAt;
  account.windows = [{ ...account.windows[0], remainingPercent: 67, label: { en: '5 hours', zh: '5 小时' },
    durationSeconds: 18000, role: 'session', resetsAt: expiresAt, validUntil: expiresAt, displayUntil: expiresAt }];
  data.projection.rows = [row];
  data.subscriptions = data.subscriptions.filter(group => group.subscriptionRef === account.subscriptionRef);
  return data;
}

test('PA-10 keeps the last successful reading dated and never forecasts a failed read in Deck or Glance', async ({ browser }) => {
  for (const form of ['deck', 'glance']) {
    const page = await browser.newPage({ timezoneId: 'UTC' });
    try {
      await page.clock.setFixedTime(new Date(instant));
      await page.goto('/?skin=te&form=' + form + '&pageId=' + pageId);
      const send = commands();
      const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
      expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell })).toBe(true);
      expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
      const data = failedDisplay();
      const [row] = data.projection.rows;
      const [account] = row.accounts;
      data.projection.rows = [row];
      row.state = 'failed';
      Object.assign(account, { observedAt: '2026-11-04T11:52:00Z', valueState: 'retained',
        lastFailure: { code: 'network', at: '2026-11-04T12:29:00Z' } });
      Object.assign(account.windows[0], { current: false, displayUntil: '2026-11-04T13:00:00Z' });
      expect(await receive('display', { data })).toBe(true);
      const screen = page.locator('[data-role=te-screen]');
      await expect(screen).toContainText('67%');
      await expect(screen).toContainText('11:52');
      await expect(screen).not.toContainText(/12:29|available:|runs? out|at current pace/i);
      await expect(screen.locator('.te-warning')).toHaveCount(0);
      // #2837: the lane keeps the grey band and the reset mark of the value the row still shows.
      const lane = screen.locator('[data-role=tape-lane]');
      await expect(lane.locator('.te-tape-retained')).toBeVisible();
      await expect(lane.locator('.te-tape-retained-reset')).toBeVisible();

      Object.assign(account, { observedAt: null, valueState: 'none', windows: [] });
      expect(await receive('display', { data })).toBe(true);
      await expect(screen).toContainText(/can't read/i);
      // With no last value the lane itself says so, in one line inside the strip.
      const unread = lane.locator('.te-tape-unread');
      await expect(unread).toHaveText("Can't read");
      await expect(unread).toBeVisible();
      const [word, box] = [await unread.boundingBox(), await lane.boundingBox()];
      expect(word.height).toBeLessThanOrEqual(box.height);
      expect(word.x + word.width).toBeLessThanOrEqual(box.x + box.width);
      // The "now" line must not run through the words.
      const line = await screen.locator('.te-tape-now').boundingBox();
      expect(word.x).toBeGreaterThanOrEqual(line.x + line.width);
      await expect(lane.locator('.te-tape-retained, .te-tape-retained-reset')).toHaveCount(0);
      await expect(screen).not.toContainText(/greyed numbers|67%|11:52|12:29|available:|runs? out|at current pace/i);
    } finally {
      await page.close();
    }
  }
});
