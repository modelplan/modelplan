// SPDX-License-Identifier: MIT
import { expect, test } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

const instant = '2026-11-04T12:30:00Z';
const privateValues = /WaitingPrivateModel|WaitingPrivateSession|9[,.]?(?:876[,.]?543|88M|9M)|10[,.]?(?:876[,.]?543|88M|9M)/i;
const allowedValues = /AllowedOnlyModel|AllowedOnlySession|1[.,]?234[.,]?567|1\.2M|67%/;

function mixedDisplay() {
  const data = sampleWithDetails();
  const [allowed, waiting] = data.projection.rows;
  const account = allowed.accounts[0];
  const subscriptionRef = account.subscriptionRef;
  const expiresAt = '2026-11-04T13:00:00Z';
  const observedAt = '2026-11-04T12:25:00Z';
  Object.assign(allowed, { state: 'fresh', consent: 'allowed', expiresAt });
  Object.assign(account, { observedAt, valueState: 'current', freshUntil: expiresAt });
  Object.assign(account.windows[0], { current: true, validUntil: expiresAt, resetsAt: expiresAt, remainingPercent: 67 });
  Object.assign(waiting, { consent: 'unset', state: 'needs_consent', accounts: [], expiresAt: null });
  data.projection.rows = [allowed, waiting];
  data.subscriptions = [{ subscriptionRef, accounts: [{ tool: allowed.id, account }] }];
  const [visible, publicCatalogue] = data.details.publication.models;
  visible.name = 'AllowedOnlyModel';
  // The full public catalogue can travel separately; it is not observation evidence.
  publicCatalogue.name = 'WaitingPrivateModel';
  data.details.publishedModels = [visible, publicCatalogue];
  data.details.publication.models = [visible];
  data.details.recentSessions = [{ sessionRef: '00000000000000a1', subscriptionRef, source: allowed.id, model: visible.id,
    effort: 'medium', projectLabel: 'AllowedOnlySession', lastObservedAt: observedAt, totalTokens: 1_234_567 }];
  const bucket = { at: '2026-11-04T12:00:00Z', source: allowed.id, pricedTokens: 0, unpricedTokens: 1_234_567, estimatedUsd: 0 };
  const ranking = { attribution: 'source', measure: 'observed-output-tokens',
    recent7d: { entities: 0, top: [], totalObservedOutputTokens: 0 }, recent30d: { entities: 0, top: [], totalObservedOutputTokens: 0 } };
  data.calculatedOn = '2026-11-04';
  const sums = { inputTokens: null, outputTokens: 0, cacheReadTokens: null, cacheWriteTokens: null,
    eligibleRequests: 0, observedRequests: 0, generationTps: null, cacheHitRatio: null };
  const binding = { subscriptionRef, sources: [{ source: allowed.id, bindingBasis: 'source-wide-current-binding',
    recent7d: sums, recent30d: sums }] };
  data.history = { version: 1, coverage: 'local-history', dailyFrom: null, recordingSince: null, cycles: [], daily: [], hourly: [],
    sources: [allowed.id], subscriptions: [binding], models: ranking, tools: ranking, projects: { recent7d: [], recent30d: [] },
    cost: { basis: 'api-list-price', currency: 'USD', pricesAsOf: null, models: { today: [], recent7d: [], recent30d: [] }, hourly: [bucket], daily: [] } };
  return data;
}

test('PA-05 keeps pending observations out of the four Deck pages and retires the allowed delivery', async ({ page }) => {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(new Date(instant));
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell: { ...shell, range: 'today' } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  const data = mixedDisplay();
  expect(await receive('display', { data })).toBe(true);
  const deck = page.locator('[data-role=te-deck]');
  const assertAbsent = async pattern => {
    await expect(deck).not.toContainText(pattern, { useInnerText: true });
    expect(await deck.ariaSnapshot()).not.toMatch(pattern);
    expect(await deck.locator('[title], [aria-label], [aria-description]').evaluateAll(nodes =>
      nodes.map(node => ['title', 'aria-label', 'aria-description'].map(key => node.getAttribute(key)).join(' ')).join('\n'))).not.toMatch(pattern);
  };
  for (const scope of ['All', 'Codex']) {
    await (scope === 'All' ? page.locator('[data-role=te-all]') : page.getByRole('button', { name: /1 · Codex/ })).press('Enter');
    for (const title of ['Models', 'Usage', 'Where']) {
      await page.getByRole('button', { name: title, exact: true }).press('Enter');
      await expect(deck.locator('[data-' + title.toLowerCase() + '=true]')).toBeVisible();
      await assertAbsent(privateValues);
      if (title === 'Usage' && scope === 'All') {
        await expect(page.locator('[data-role=te-usage-chart]')).toContainText('1.2M');
        const bar = page.locator('[data-role=te-usage-bar][title*="1.2M"]');
        await expect(bar).toHaveCount(1);
        await expect(bar).toHaveAttribute('title', /1\.2M tokens$/);
      }
    }
    await page.locator('[data-role=te-alert]').press('Enter');
    await expect(page.locator('[data-role=te-reminder-list]')).toBeVisible();
    await assertAbsent(privateValues);
    await page.getByRole('button', { name: 'Quota', exact: true }).press('Enter');
  }
  const revoked = structuredClone(data);
  Object.assign(revoked.projection.rows[0], { consent: 'denied', state: 'needs_consent', accounts: [] });
  revoked.subscriptions = [];
  revoked.details = null;
  revoked.history = null;
  expect(await receive('display', { data: revoked })).toBe(true);
  await assertAbsent(allowedValues);
  expect(await page.evaluate(raw => window.modelPlanCockpit.clear(raw), send('clear', { generation: '51', viewRevision: '5' }))).toBe(true);
  await assertAbsent(privateValues);
  await assertAbsent(allowedValues);
  await expect(deck.getByText('Claude Code', { exact: true })).toHaveCount(0);
});

for (const surface of ['web page', 'native shell']) {
  test(`#2856 no Deck model key names a model before a read is allowed: ${surface}`, async ({ page }) => {
    const logged = 'SyntheticLog-1', observedAt = '2026-11-04T12:25:00Z';
    // A new profile: default-on Codex history was read, and no grant is recorded.
    const at = consent => {
      const data = mixedDisplay();
      const [codex] = data.projection.rows;
      Object.assign(codex, { consent, ...(consent === 'denied' ? { state: 'needs_consent', accounts: [] } : {}) });
      for (const account of codex.accounts) account.subscriptionRef = null;
      Object.assign(data, { subscriptions: [], history: null });
      data.projection.rows = [codex];
      data.details.recentSessions = [];
      data.details.sessions = [{ sessionRef: '00000000000000a1', subscriptionRef: null, source: 'codex', model: 'unknown', modelDisplay: logged,
        effort: 'high', projectLabel: null, projectState: 'none', lastObservedAt: observedAt, state: 'idle', rate: null }];
      return data;
    };
    await page.setViewportSize({ width: 580, height: 528 });
    await page.clock.setFixedTime(new Date(instant));
    await page.addInitScript(() => {
      window.posted = [];
      Object.defineProperty(window, 'webkit', { configurable: true, value: { messageHandlers: { cockpit: { postMessage: raw => window.posted.push(JSON.parse(raw)) } } } });
    });
    const native = surface === 'native shell';
    await page.goto('/?skin=te&pageId=' + pageId + (native ? '&hardware=native' : ''));
    const send = commands();
    const receive = async (type, payload) => expect(await page.evaluate(raw => window.modelPlanCockpit.receive(raw) || window.modelPlanCockpit.reject(), send(type, payload))).toBe(true);
    // What a key prints: the web body draws it, the native shell gets it as `legends`.
    const keys = () => native ?
      page.evaluate(() => window.posted.filter(message => message.type === 'hardwareFrame').at(-1).frame.legends
        .filter(legend => legend.partId.startsWith('key-model-')).map(legend => legend.text)) :
      page.locator('[data-role=te-model-key]').evaluateAll(buttons => buttons.filter(button => button.textContent.trim())
        .map(button => button.title));
    await receive('load', { appearance: { ...appearance, reduceMotion: true }, shell: { ...shell, range: 'today' } });
    await receive('visibility', { visible: true, occluded: false, key: true });
    for (const showAllModels of [false, true]) {
      await receive('appearance', { ...appearance, reduceMotion: true, showAllModels });
      await receive('display', { data: at('implicit') });
      expect(await keys()).toEqual([]);
      await receive('display', { data: at('allowed') });
      expect((await keys()).map(text => text.replace('\n', ''))).toEqual([logged]);
      await receive('display', { data: at('denied') });
      expect(await keys()).toEqual([]);
    }
  });
}
