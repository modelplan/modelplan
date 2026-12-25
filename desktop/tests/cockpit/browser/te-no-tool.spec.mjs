// SPDX-License-Identifier: MIT
// #2030: no subscription, on a Mac where the host's detection found no supported tool. The Glance and the Deck share one
// empty state (P2-44), drawn in the upper glass.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { acceptanceFixture, NOW } from '../acceptance-fixture.mjs';
import { appearance, commands, pageId, shell } from '../fixture.mjs';
import { readFileSync } from 'node:fs';

test.use({ timezoneId: 'UTC' });

// The source the page's catalogue is generated from: this file must load without a build (the specs are listed before one).
const providerCatalogue = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/provider-descriptors.json', import.meta.url), 'utf8'));
const local = (field, separator) => providerCatalogue.providers
  .filter(provider => provider.routeIds.some(route => !route.endsWith('.api_key'))).map(provider => provider[field]).join(separator);
const keys = (field, separator) => providerCatalogue.providers
  .filter(provider => provider.consentScopes.some(scope => scope.endsWith('.account_usage.api_key'))).map(provider => provider[field]).join(separator);

const words = {
  en: {
    title: 'Quota',
    lines: ['Add a tool', 'No supported tools found on this Mac',
      `On this Mac ${local('en', ', ')}`, `API key ${keys('en', ', ')}`, 'Connect… ⏎', '',
      'Installed but not found? Run in Terminal', 'modelplan doctor'],
    short: 'Add one in Subscriptions',
  },
  'zh-CN': {
    title: '额度',
    lines: ['接入一个工具', '本机没找到支持的工具',
      `本机读取 ${local('zh', '、')}`, `API 密钥 ${keys('zh', '、')}`, '接入… ⏎', '',
      '装了却没找到？在终端里运行', 'modelplan doctor'],
    short: '在订阅管理里接入一家',
  },
};

// The host's list: every supported tool, none found. It says `idle` when no tool reads.
const absent = [['codex', 'Codex'], ['claude', 'Claude Code'], ['kimi', 'Kimi']].map(([id, name]) => ({ id, name, detected: false }));
const nothingFound = { tools: absent, idle: true };

const block = page => page.locator('.te-top [data-role=te-no-tool]');

async function open(page, { locale = 'en', finish = 'day', form = 'deck' } = {}) {
  const { data, load } = acceptanceFixture('empty');
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date(NOW));
  await page.addInitScript(() => {
    window.sent = [];
    window.webkit = { messageHandlers: { cockpit: { postMessage: raw => window.sent.push(JSON.parse(raw)) } } };
  });
  await page.goto('/?skin=te&pageId=' + pageId + '&form=' + form);
  const send = commands();
  const receive = async (type, payload) => {
    const error = await page.evaluate(raw => window.modelPlanCockpit.receive(raw)
      ? null : window.modelPlanCockpit.reject(), send(type, payload));
    expect(error, type + ' rejected').toBeNull();
  };
  await receive('load', { shell, ...load, appearance: { ...appearance, theme: finish, locale, reduceMotion: true } });
  await receive('visibility', { visible: true, occluded: false, key: true });
  await receive('display', { data });
  return { receive, data };
}

const actions = page => page.evaluate(() => window.sent.filter(item => item.action).map(item => item.action));

/** The short empty state: what the quota page says whenever "no supported tool" is not known to be true. */
async function expectShortBlock(page, locale = 'en') {
  await expect(page.locator('.te-top .te-empty-state')).toContainText(words[locale].short);
  await expect(block(page)).toHaveCount(0);
}

for (const locale of ['en', 'zh-CN']) for (const finish of ['day', 'night']) {
  test(`#2030 the empty Deck with no supported tool shows the approved block (${locale}, ${finish})`, async ({ page }) => {
    const { receive } = await open(page, { locale, finish });
    await receive('detected', nothingFound);
    await expect(page.locator('.te-top .te-screen-title b')).toHaveText(words[locale].title);
    await expect(block(page)).toBeVisible();
    expect(await block(page).evaluate(node => [...node.querySelectorAll('h2, p, button, hr, code')].map(line => line.textContent.replace(/\s+/g, ' ').trim())))
      .toEqual(words[locale].lines);

    const command = block(page).locator('code');
    expect(await command.evaluate(node => { const style = getComputedStyle(node); return [style.fontWeight, style.fontSize, style.fontFamily]; }))
      .toEqual(['500', '11px', expect.stringContaining('monospace')]);
    // A white key on the dark glass: filled with the ink colour, not outlined.
    const key = block(page).getByRole('button');
    expect(await key.evaluate(node => getComputedStyle(node).backgroundColor)).toBe('rgb(240, 240, 236)');
    await expect(block(page).locator('hr')).toHaveCSS('border-top-style', 'solid');
    // The whole block is on the glass without scrolling.
    const top = page.locator('.te-top');
    expect(await top.evaluate(node => [node.scrollHeight - node.clientHeight, node.scrollWidth - node.clientWidth])).toEqual([0, 0]);
    const [glass, last] = await Promise.all([top.boundingBox(), command.boundingBox()]);
    expect(last.y + last.height).toBeLessThanOrEqual(glass.y + glass.height);

    await key.click();
    expect(await actions(page)).toEqual(['openSettingsSubscriptions']);
    await page.evaluate(() => { window.sent = []; document.activeElement?.blur(); });
    await page.keyboard.press('Enter');
    expect(await actions(page)).toEqual(['openSettingsSubscriptions']);
  });
}

test('#2030 the block needs a finished detection that found nothing', async ({ page }) => {
  const { receive } = await open(page);
  // No list yet: nothing is known about this Mac.
  await expectShortBlock(page);
  await receive('detected', nothingFound);
  await expect(block(page)).toBeVisible();
  // A found tool: the Deck asks before reading it, as before.
  await receive('detected', { tools: [{ id: 'codex', name: 'Codex', detected: true }, ...absent.slice(1)] });
  await expect(page.locator('.te-lower')).toContainText('We ask before reading');
  await expect(block(page)).toHaveCount(0);
  // Not idle: a tool already reads, and the host leaves it out of the list. The host writes `idle` only when it is true.
  await receive('detected', { tools: absent.slice(1) });
  await expect(page.locator('.te-top .te-empty-state h2')).toHaveText('No quota to show');
  await expect(block(page)).toHaveCount(0);
  await receive('detected', nothingFound);
  await expect(block(page)).toBeVisible();
  // The host dropped its facts.
  await receive('detected', { tools: [], idle: true });
  await expectShortBlock(page);
  // The Mac app (it sends `seen`) asks for consent in Subscriptions, so a found tool that nothing reads yet gets this far.
  await receive('seen', { ids: [] });
  await receive('detected', nothingFound);
  await expect(block(page)).toBeVisible();
  // A found tool is listed as waiting instead (main's #2086).
  await receive('detected', { tools: [{ id: 'codex', name: 'Codex', detected: true }, ...absent.slice(1)], idle: true });
  await expect(page.locator('.te-top .te-first-row')).toContainText('Codex');
  await expect(page.locator('.te-top .te-empty-state')).toHaveCount(0);
  await expect(block(page)).toHaveCount(0);
});

test('#2030 a cleared Deck forgets the detection', async ({ page }) => {
  const { receive, data } = await open(page);
  await receive('detected', nothingFound);
  await expect(block(page)).toBeVisible();
  await receive('clear', { viewRevision: '4' });
  await receive('display', { viewRevision: '4', data });
  await expectShortBlock(page);
});

test('#2030 readers off and a busy engine stand before the block', async ({ page }) => {
  const { receive } = await open(page);
  await receive('detected', nothingFound);
  await expect(block(page)).toBeVisible();
  await receive('shell', { ...shell, busy: true });
  await expect(page.locator('[data-role=te-engine-busy]')).toBeVisible();
  await expect(block(page)).toHaveCount(0);
  await receive('shell', { ...shell, readersOffText: { en: 'Tool readers are disabled', zh: '工具读取器已停用' } });
  await expect(page.getByRole('heading', { name: 'Tool readers are disabled' })).toBeVisible();
  await expect(block(page)).toHaveCount(0);
  await receive('shell', shell);
  await expect(block(page)).toBeVisible();
});

test('#2030 only the quota page draws the block, in Glance and Deck, and a subscription takes it away', async ({ page }) => {
  let { receive } = await open(page);
  const height = part => page.locator(part).evaluate(node => node.getBoundingClientRect().height);
  const usual = [await height('.te-top'), await height('.te-lower')];
  await receive('detected', nothingFound);
  await expect(block(page)).toBeVisible();
  await page.keyboard.press('Meta+4');
  await expect(block(page)).toHaveCount(0);
  expect([await height('.te-top'), await height('.te-lower')]).toEqual(usual);
  await page.keyboard.press('Meta+1');
  await expect(block(page)).toBeVisible();
  await receive('display', { data: acceptanceFixture('one').data });
  await expect(page.locator('.te-quota-home-row')).toHaveCount(1);
  await expect(block(page)).toHaveCount(0);
  // With a subscription the glass has the time strip's own split again.
  expect([await height('.te-top'), await height('.te-lower')]).toEqual([236, 116]);

  ({ receive } = await open(page, { form: 'glance' }));
  await receive('detected', nothingFound);
  await expect(block(page)).toBeVisible();
});

const reading = { en: ['No quota to show', 'Subscriptions ⏎'], 'zh-CN': ['没有额度可以显示', '订阅管理 ⏎'] };

for (const locale of ['en', 'zh-CN']) for (const form of ['deck', 'glance']) {
  test(`P2-44 a list without idle means a tool reads, so it does not say there is no subscription (${form}, ${locale})`, async ({ page }) => {
    const { receive } = await open(page, { locale, form });
    const empty = page.locator('.te-top .te-empty-state');
    // With no list delivered nothing is known, and the block stays as it was.
    await expect(empty.locator('h2')).toHaveText(locale === 'en' ? 'No subscriptions yet' : '还没有订阅');
    // The host leaves a reading tool out; with every supported tool reading, nothing is left in the list.
    for (const tools of [[], absent.slice(1)]) {
      await receive('detected', { tools });
      await expect(empty.locator('h2, p, button')).toHaveText(reading[locale]);
    }
    await empty.getByRole('button').click();
    expect(await actions(page)).toContain('openSettingsSubscriptions');
    // The same heading when another tool is found and waits (the Mac app sends `seen`, so the block is drawn).
    await receive('seen', { ids: [] });
    await receive('detected', { tools: [{ id: 'codex', name: 'Codex', detected: true }, ...absent.slice(1)] });
    // Both forms list it as waiting (main's #2086; consent-first-run), so neither says anything about subscriptions.
    await expect(page.locator('.te-top .te-first-row')).toContainText('Codex');
    await expect(empty).toHaveCount(0);
  });
}

// The two lines name every tool the catalogue has a route for, so none reads as unsupported (design review of 5c462e8b).
for (const form of ['deck', 'glance']) {
  test(`P2-44 the no-tool block names every tool with a local or key route, and fits the glass (${form})`, async ({ page }) => {
    const { receive } = await open(page, { form });
    await receive('detected', nothingFound);
    const routes = page.locator('.te-top [data-role=te-no-tool] p');
    await expect(routes.nth(1)).toHaveText(`On this Mac ${local('en', ', ')}`);
    await expect(routes.nth(2)).toHaveText(`API key ${keys('en', ', ')}`);
    for (const name of ['Cursor', 'Grok Build', 'Kimi Code', 'GitHub Copilot']) await expect(routes.nth(1)).toContainText(name);
    const top = page.locator('.te-top');
    expect(await top.evaluate(node => [node.scrollHeight - node.clientHeight, node.scrollWidth - node.clientWidth])).toEqual([0, 0]);
  });
}

test('P2-44 a consent review from the Glance opens the consent on the Deck, not Settings', async ({ page }) => {
  const { receive } = await open(page);
  await receive('seen', { ids: [] });
  await receive('detected', { tools: [{ id: 'codex', name: 'Codex', detected: true, quotaSources: ['runtime'] }] });
  await receive('consentReview', { tool: 'codex' });
  await expect(page.locator('[data-role=consent-title]')).toContainText('Codex');
  expect(await actions(page)).not.toContain('openSettingsRow');
});

for (const [locale, one, many] of [['en', '1 sign-in found; we ask first', '2 sign-ins found; we ask first'],
  ['zh-CN', '找到 1 个订阅的登录，读之前先问你', '找到 2 个订阅的登录，读之前先逐个问你']]) {
  test(`P2-44 the Glance list of waiting sign-ins says how many, on one line (${locale})`, async ({ page }) => {
    const { receive } = await open(page, { locale, form: 'glance' });
    await receive('seen', { ids: [] });
    const found = [['codex', 'Codex'], ['claude', 'Claude Code']].map(([id, name]) => ({ id, name, detected: true, quotaSources: ['runtime'] }));
    for (const [count, sentence] of [[1, one], [2, many]]) {
      await receive('detected', { tools: found.slice(0, count) });
      await expect(page.locator('.te-top .te-first-row')).toHaveCount(count);
      const line = page.locator('.te-lower h2');
      await expect(line).toHaveText(sentence);
      expect(await line.evaluate(node => {
        const range = document.createRange(); range.selectNodeContents(node);
        return new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size;
      })).toBe(1);
      await expect(page.locator('.te-empty-state')).toHaveCount(0);
    }
  });
}
