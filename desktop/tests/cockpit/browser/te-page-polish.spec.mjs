// SPDX-License-Identifier: MIT
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { acceptanceFixture, NOW } from '../acceptance-fixture.mjs';
import { appearance, commands, pageId } from '../fixture.mjs';

test.use({ timezoneId: 'UTC' });

async function openDeck(page, fixture, theme = 'day', locale = 'en') {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date(NOW));
  await page.goto('/?skin=te&form=deck&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { ...fixture.load, appearance: { ...appearance, theme, locale, reduceMotion: true } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data: fixture.data })).toBe(true);
  await page.evaluate(() => document.fonts.ready);
}

test('#2028: retained readings are identified below the all-failed quota conclusion', async ({ page }) => {
  const fixture = acceptanceFixture();
  for (const row of fixture.data.projection.rows) {
    row.state = 'failed';
    Object.assign(row.accounts[0], { valueState: 'retained', lastFailure: { code: 'network', at: NOW } });
  }
  await openDeck(page, fixture);
  await expect(page.locator('.te-reading.stale [data-role=reading-number]').first()).toBeVisible();
  await expect(page.locator('.te-quota-conclusion'))
    .toHaveText("Can't read the latest quota · the greyed numbers below are the last read");
});

test('#2029: unavailable model keys are blank opaque grey slots in both finishes', async ({ page }) => {
  for (const [theme, colour] of [['day', 'rgb(178, 179, 180)'], ['night', 'rgb(52, 54, 58)']]) {
    await test.step(theme, async () => {
      const fixture = acceptanceFixture();
      fixture.data.details.publication.models = fixture.data.details.publication.models.slice(0, 1);
      await openDeck(page, fixture, theme);
      await expect(page.locator('[data-role=te-model-key]:enabled').first()).toBeVisible();
      const keys = page.locator('[data-role=te-model-key]:disabled');
      await expect(keys).toHaveCount(3);
      for (const key of await keys.all()) {
        await expect(key).toHaveText('');
        await expect(key.locator('.te-model-window')).toHaveCount(0);
        expect(await key.evaluate(node => getComputedStyle(node, '::after').content)).toBe('none');
        await expect.soft(key).toHaveCSS('background-color', colour, { timeout: 750 });
        await expect.soft(key).toHaveCSS('opacity', '1', { timeout: 750 });
      }
    });
  }
});

test('#2032: Chinese Usage shows the entire Claude Code name in both finishes', async ({ page }) => {
  for (const theme of ['day', 'night']) {
    await test.step(theme, async () => {
      await openDeck(page, acceptanceFixture(), theme, 'zh-CN');
      await page.locator('[data-act=page1]').click();
      const name = page.locator('.te-usage-name > b').filter({ hasText: /^Claude Code$/ });
      await expect(name).toBeVisible();
      const width = await name.evaluate(node => ({ content: node.scrollWidth, available: node.clientWidth }));
      expect.soft(width.content).toBeLessThanOrEqual(width.available);
    });
  }
});

test('#2033: selected Where breaks listed project token ties by newest session', async ({ page }) => {
  const fixture = acceptanceFixture();
  const today = fixture.data.history.usage.today;
  const source = today.sessions.find(session => session.source === 'codex');
  // Running sessions are listed first, so a running session puts Split ahead of the newer Recent in the session list.
  today.sessions = [
    ['Split', 700, 11, 55, true], ['Split', 300, 9, 0], ['Recent', 550, 8, 0], ['Recent', 450, 11, 57], ['Largest', 1100, 8, 0],
  ].map(([name, total, hour, minute, running = false], index) => {
    const at = new Date(NOW);
    at.setUTCHours(hour, minute, 0, 0);
    return { ...source, running, projectRef: 'project-' + name, projectLabel: name, title: name,
      sessionRef: (index + 16).toString(16).padStart(16, '0'), firstObservedAt: at.toISOString(), lastObservedAt: at.toISOString(),
      tokens: { ...source.tokens, total, input: total } };
  });
  delete today.subscriptionProjects;
  await openDeck(page, fixture);
  await page.locator('[data-act=page2]').click();
  await page.locator('[data-role=te-subscription][data-act="0"]').click();
  const projects = page.locator('[data-role=te-where-projects]');
  await expect(projects.locator('h2')).toHaveAttribute('aria-description', 'From the listed sessions');
  await expect(page.locator('.te-where-session b').first()).toHaveText('Split');
  await expect(projects.locator('li b')).toHaveText(['Largest', 'Recent', 'Split']);
  await expect(projects.locator('li strong')).toHaveText(['1.1K', '1K', '1K']);
});
