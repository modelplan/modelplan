// SPDX-License-Identifier: MIT
// D63 carried to the TE Deck (#3354): the Where page lists the recorded sessions of the range. Built page through its
// normal bridge; synthetic data only.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { appearance, commands, pageId, sampleWithDetails, shell } from '../fixture.mjs';

test.use({ timezoneId: 'UTC' });

const NOW = new Date('2026-11-08T12:00:00Z');
const ago = hours => new Date(NOW.getTime() - hours * 3_600_000).toISOString().replace('.000Z', 'Z');
const tokens = total => ({ total, input: total, output: 0, cacheRead: 0, cacheWrite: 0, complete: true });
const none = { tokens: tokens(0), costUsd: null, costState: 'unpriced', count: 0, share: 0 };
const LIVE = '00000000000000a1', OLDER = '00000000000000b2', UNBOUND = '00000000000000c3';

function fixture() {
  const data = sampleWithDetails();
  const ref = data.subscriptions[0].subscriptionRef;
  data.calculatedOn = '2026-11-08';
  const session = (sessionRef, subscriptionRef, hours, label, total) => ({ sessionRef, subscriptionRef, source: 'codex',
    title: label + ' title', projectRef: 'ref-' + label, projectKind: 'repo', projectState: 'named', projectLabel: label,
    model: 'model-a', effort: 'medium', modelApprox: false, tokens: tokens(total), costUsd: null, costState: 'unpriced',
    firstObservedAt: ago(hours + 1), lastObservedAt: ago(hours), running: false, share: 0.3 });
  const live = session(LIVE, ref, 0.01, 'live-project', 1_000);
  const older = session(OLDER, ref, 50, 'older-project', 9_000);
  const unbound = session(UNBOUND, null, 140, 'loose-project', 3_000);
  const window = sessions => {
    const total = sessions.reduce((sum, entry) => sum + entry.tokens.total, 0);
    return { tokens: tokens(total), costUsd: null, costState: 'unpriced', projectCount: sessions.length,
      sessionCount: sessions.length, projects: [], sessions, otherProjects: none, otherSessions: none, backgroundReview: null,
      bindings: [[ref, 'bound'], [null, 'unbound']].map(([subscriptionRef, state]) => ({ source: 'codex', subscriptionRef,
        state, ...(state === 'unbound' && { reason: 'two_accounts' }), sessions: 1, tokens: tokens(1_000),
        costUsd: null, pricedTokens: 0 })) };
  };
  const entity = { entities: 0, top: [], totalObservedOutputTokens: 0 };
  const ranking = { attribution: 'source', measure: 'observed-output-tokens', recent7d: entity, recent30d: entity };
  data.details.sessions = [{ sessionRef: LIVE, source: 'codex', subscriptionRef: ref, model: 'model-a', effort: 'medium',
    projectLabel: 'live-project', lastObservedAt: ago(0.01), state: 'running', rate: null }];
  data.details.recentSessions = [live, older, unbound].map(entry => ({ sessionRef: entry.sessionRef, source: 'codex',
    subscriptionRef: entry.subscriptionRef, model: 'model-a', effort: 'medium', projectLabel: entry.projectLabel,
    lastObservedAt: entry.lastObservedAt }));
  data.history = { version: 1, coverage: 'local-history', dailyFrom: null, recordingSince: null, cycles: [], daily: [],
    hourly: [], sources: ['codex'], tools: ranking, models: ranking, projects: { recent7d: [], recent30d: [] },
    subscriptions: [], usage: { measure: 'total-tokens', today: window([live]), recent7d: window([older, unbound, live]),
      recent30d: window([older, unbound, live]) } };
  return data;
}

async function open(page, range, names = true) {
  await page.setViewportSize({ width: 580, height: 528 });
  await page.clock.setFixedTime(NOW);
  await page.goto('/?skin=te&pageId=' + pageId);
  const send = commands();
  const receive = (type, payload) => page.evaluate(raw => window.modelPlanCockpit.receive(raw), send(type, payload));
  expect(await receive('load', { appearance: { ...appearance, showProjectNames: names }, shell: { ...shell, range } })).toBe(true);
  expect(await receive('visibility', { visible: true, occluded: false, key: true })).toBe(true);
  expect(await receive('display', { data: fixture() })).toBe(true);
  await page.locator('[data-role=te-deck]').evaluate(root => Promise.all(root.getAnimations().map(a => a.finished)));
  await page.getByRole('button', { name: 'Where', exact: true }).click();
  return receive;
}

/** The sessions on the glass, in the order drawn. */
const listed = page => page.locator('[data-role=te-where-sessions] .te-where-session')
  .evaluateAll(rows => rows.map(row => row.dataset.session));

test('D63 the 7-day view lists last week’s recorded sessions after the live one, once each', async ({ page }) => {
  await open(page, '7d');
  // The engine's list is older-first and the live one last: the page leads with the running session, then by time.
  await expect.poll(() => listed(page)).toEqual([LIVE, OLDER, UNBOUND]);
  const first = page.locator('[data-role=te-where-sessions] .te-where-session').first();
  await expect(first.locator('.te-where-running')).toHaveCount(1);
  await expect(page.locator('[data-role=te-where-sessions] .te-where-running')).toHaveCount(1);
});

test('D63 the Today view keeps only today’s sessions', async ({ page }) => {
  await open(page, 'today');
  await expect.poll(() => listed(page)).toEqual([LIVE]);
});

test('D63 a subscription scope separates its recorded sessions from sessions without an account', async ({ page }) => {
  await open(page, '7d');
  await page.getByRole('button', { name: '1 · Codex' }).click();
  await expect.poll(() => listed(page)).toEqual([LIVE, OLDER, UNBOUND]);
  await expect(page.locator('.te-where-unconfirmed')).toContainText('Unknown account');
  await expect(page.locator('[data-role=te-where-account]')).toHaveText('1 more with an unknown account');
  const scope = page.getByRole('table', { name: 'Where · Codex' });
  await expect(scope.locator('[data-reading-owner=unbound]')).toHaveAttribute('data-reading', 'where:7d:' + UNBOUND);
  await page.locator('[data-role=te-all]').click();
  await expect(page.locator('.te-where-unconfirmed')).toHaveCount(0);
  await expect.poll(() => listed(page)).toEqual([LIVE, OLDER, UNBOUND]);
});

test('D63 project names off hide the recorded sessions’ labels too', async ({ page }) => {
  const receive = await open(page, '7d');
  const glass = page.locator('.te-screen');
  await expect(glass).toContainText('older-project title');
  expect(await receive('appearance', { ...appearance, showProjectNames: false })).toBe(true);
  await expect.poll(() => listed(page)).toEqual([LIVE, OLDER, UNBOUND]);
  await expect(glass).not.toContainText(/live-project|older-project|loose-project/);
  expect(await glass.evaluate(node => node.innerHTML.match(/(live|older|loose)-project/g))).toBeNull();
});
