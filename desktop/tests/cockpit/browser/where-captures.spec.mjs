// SPDX-License-Identifier: MIT
// #4239 Page-only states are captured here, alongside the hosted Deck scene.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance } from '../fixture.mjs';
import { teEdgeFixture } from '../te-edge-fixture.mjs';
import { deck, LOCALES, session, whereData } from '../page-states-fixture.mjs';

test.use({ timezoneId: 'UTC' });

const scene = () => whereData(ref => [
  session('a', 3_600_000, { ref, title: 'Fix sign-in redirect and add regression tests' }),
  session('b', 5_200_000, { ref, title: 'Tidy import script', last: '2026-12-30T12:20:00Z' }),
  session('c', 2_800_000, { ref, last: '2026-12-30T12:15:00Z' }),
  session('d', 700_000, { ref: null, title: 'Resize the icons', last: '2026-12-30T12:10:00Z' }),
], { running: { 0: 41 }, usual: { 0: 86 }, unbound: true });

const dotSelector = '.te-where-running > i';
for (const locale of LOCALES) for (const theme of ['day', 'night']) {
  test(`Hosted Where details fixture in ${locale} on ${theme}`, async ({ page }) => {
    const d = deck(page, locale, { expect });
    const data = teEdgeFixture('where-details', '2026-12-30T12:30:00Z');
    await d.open({ page: 'where', data, range: 'today', appearance: { theme } });
    const rows = page.locator('.te-where-session');
    await expect(rows).toHaveCount(5);
    await expect(rows.locator('.te-vendor')).toHaveCount(5);
    const projects = page.locator('.te-where-projects');
    await expect(projects.locator('li small')).toHaveCount(4);
    await expect(projects.locator('li strong')).toHaveText(['10M', '5.3M', '3.6M', '100K']);
    await expect(projects.locator('h2')).toContainText(locale === 'en' ? '4 sessions · 4 projects' : '4 个会话 · 4 个项目');
    await expect(rows.nth(1)).toContainText('1%');
    await expect(rows.nth(1)).toContainText('38 t/s');
    await expect(rows.first()).toHaveAttribute('aria-label', locale === 'en' ? /Session 1, first recorded 2026-12-30 at/ : /Session 1，首次记录于 2026-12-30/);
    await expect(rows.nth(1)).toHaveAttribute('aria-label', locale === 'en' ? /Session, first recorded 2026-12-30 at/ : /会话，首次记录于 2026-12-30/);
    await expect(rows.nth(2)).toContainText('123 t/s');
    await expect(rows.nth(4).locator('.te-where-model .te-lead-mark')).toHaveCount(1);
    await expect(rows.nth(4).locator('.te-where-tool .te-lead-mark')).toHaveCount(0);
    const details = page.locator('.te-where-details');
    const today = async (scope, expected) => {
      const line = details.locator('dd span:has(strong)');
      await expect(line).toHaveText(expected);
      await page.evaluate(() => document.fonts.ready);
      expect(await line.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      if (locale === 'zh-CN') {
        const name = `where-details-${scope}-today-${theme}-zh-CN.png`;
        const body = await page.locator('[data-role=te-deck]').screenshot({ animations: 'disabled' });
        await test.info().attach(name, { body, contentType: 'image/png' });
      }
    };
    await rows.first().locator('[data-session-title]').click();
    const figure = details.locator('dd strong');
    await expect(figure).toHaveText('18%');
    await expect(figure).toHaveCSS('font-weight', '700');
    await expect(details.locator('[data-model]')).toContainText('Alpha');
    await expect(details.locator('[data-model]')).not.toContainText('≈');
    await today('all', locale === 'en' ? '18% of all tokens today' : '占全部订阅今天 token 的 18%');
    await rows.nth(3).locator('[data-session-title]').click();
    await expect(details.locator('dd [title]').filter({ hasText: '$4.20' })).toHaveAttribute('title',
      locale === 'en' ? /other models in this session have no published price/ : /其余模型没有公开价格/);
    await rows.nth(2).locator('[data-session-title]').click();
    await expect(details).toHaveAttribute('data-wrapped', '');
    await page.locator('[data-role=te-subscription]').first().click();
    await expect(page.locator('.te-where-unconfirmed')).toBeVisible();
    await rows.first().locator('[data-session-title]').click();
    await expect(figure).toHaveText('19%');
    await today('subscription', locale === 'en' ? '19% of tokens used here today' : '占本订阅今天 token 的 19%');
  });

  test(`The notices scene excludes unknown accounts from its shared project in ${locale} on ${theme}`, async ({ page }) => {
    const d = deck(page, locale, { expect });
    await d.open({ page: 'where', data: teEdgeFixture('where-notices', '2026-12-30T12:30:00Z'), appearance: { theme } });
    const projects = page.locator('.te-where-projects');
    await expect(projects.locator('h2')).toContainText(locale === 'en' ? '3 sessions · 1 project' : '3 个会话 · 1 个项目');
    await expect(projects.locator('li small')).toHaveText(locale === 'en' ? '3 sessions' : '3 个会话');
    await expect(projects.locator('li strong')).toHaveText('21K');
    await expect(page.locator('.te-where-session .te-vendor')).toHaveCount(6);
    await expect(page.locator('.te-where-tool [role=link]')).toHaveCount(3);
  });

  test(`Capped records show the unknown-account lower bound in ${locale} on ${theme}`, async ({ page }) => {
    const d = deck(page, locale, { expect });
    await d.open({ page: 'where', data: teEdgeFixture('where-unknown-at-least', '2026-12-30T12:30:00Z'), appearance: { theme } });
    const sessions = page.locator('.te-where-sessions');
    await expect(sessions).toContainText(locale === 'en' ? 'At least 2 sessions with an unknown account' : '至少 2 个会话账号不明');
    await expect(sessions.getByRole('row')).toHaveCount(0);
  });

  test(`Retained Where capture with the date and account note in ${locale} on ${theme}`, async ({ page }) => {
    const d = deck(page, locale, { expect });
    await d.open({ page: 'where', data: teEdgeFixture('where-details', '2026-12-29T10:00:00Z'), appearance: { theme } });
    const heading = page.locator('.te-where-projects h2');
    await expect(heading.locator('[data-role=te-where-account]')).toBeVisible();
    await expect(heading.locator('[data-role=te-where-retained]')).toBeVisible();
    await expect(heading).toHaveAttribute('data-wrapped', '');
    await expect(heading).not.toContainText(locale === 'en' ? 'sessions listed' : '已列出');
    await expect(page.locator('.te-where-projects li small')).toHaveCount(4);
    await page.locator('[data-session-title]').first().click();
    const title = page.locator('.te-where-details h2 > span:first-child');
    const date = page.locator('.te-where-details [data-role=te-where-retained]');
    await expect(title).toHaveCSS('border-left-width', '2px');
    await expect(date).toHaveCSS('border-left-width', '0px');
    await expect(date).toHaveCSS('white-space', 'nowrap');
    await page.locator('[data-session-title]').nth(2).click();
    await expect(page.locator('.te-where-details')).toHaveAttribute('data-wrapped', '');
    await expect(date).toHaveCSS('border-left-width', '0px');
    await expect(date).toBeVisible();
    await page.locator('[data-session-title]').first().click();
    await page.locator('[data-role=te-model-key]').first().click();
    await expect(page.locator('.te-compare-head [data-role=te-where-retained]')).toBeVisible();
    await expect(page.locator('.te-compare-head [role=link]')).toContainText('›');
    const link = page.locator('.te-compare-head [role=link]');
    await expect(link).toContainText('Alpha');
    await expect(link).toHaveCSS('cursor', 'pointer');
    await expect(link).toHaveCSS('border-left-width', '0px');
    for (const action of ['hover', 'focus']) {
      await link[action]();
      await expect(link).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
      await expect(link).toHaveCSS('color', 'rgb(240, 240, 236)');
    }
  });
}

for (const locale of LOCALES) for (const [theme, finish] of [['day', 'silver'], ['night', 'black']]) {
  test(`Where rows, dot extremes and details in ${locale} on ${finish}`, async ({ page }, info) => {
    const d = deck(page, locale, { expect });
    await d.open({ page: 'where', data: scene(), appearance: { theme, reduceMotion: false } });
    const root = page.locator('[data-role=te-deck]');
    await expect(root).toHaveAttribute('data-finish', finish);
    const capture = async name => {
      await page.mouse.move(0, 0);
      await expect(page.locator('.te-ghost')).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);
      const id = `where-${name}-${finish}-${locale}`;
      const path = info.outputPath(id + '.png');
      await root.screenshot({ path });
      await info.attach(id, { path, contentType: 'image/png' });
    };
    const dot = d.session('3.6M').locator(dotSelector);
    await expect(dot).toHaveCSS('width', '5px');
    await expect(dot).toHaveCSS('height', '5px');
    await expect(dot).toHaveCSS('animation-duration', '4s');
    for (const [phase, opacity] of [[0, '1'], [2400, '0.35']]) {
      await dot.evaluate((node, time) => {
        const [pulse] = node.getAnimations();
        pulse.pause();
        pulse.currentTime = time;
      }, phase);
      await expect(dot).toHaveCSS('opacity', opacity);
      await capture(phase ? 'low' : 'high');
    }
    for (const [tokens, name] of [['3.6M', 'long-title'], ['700K', 'unknown-account']]) {
      await d.session(tokens).locator('[role=rowheader] b').click();
      const details = page.locator('[data-role=te-where-details]');
      await expect(details).toBeVisible();
      await expect(details).toContainText(name === 'long-title' ? 'regression tests' : 'Resize the icons');
      await capture(name);
    }
  });
}

test('Where running dot respects Reduce Motion, Steady and a hidden Deck', async ({ page }) => {
  const d = deck(page, 'en', { expect });
  await d.open({ page: 'where', data: scene() });
  const dot = d.session('3.6M').locator(dotSelector);
  await expect(dot).toHaveCSS('animation-name', 'none');
  await d.receive('appearance', { ...appearance, teSteadyLamp: true });
  await expect(dot).toHaveCSS('animation-name', 'none');
  await d.receive('appearance', { ...appearance, teSteadyLamp: false });
  await expect(dot).toHaveCSS('animation-duration', '4s');
  await d.receive('visibility', { visible: false, occluded: false, key: false });
  await expect.poll(() => page.evaluate(selector => document.querySelector(selector)?.getAnimations().length ?? 0, dotSelector)).toBe(0);
});
