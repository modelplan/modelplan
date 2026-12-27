// SPDX-License-Identifier: MIT
// D863: the product audit's fast subset in the PR's WebKit shard (silver, Chinese, the scenarios that carry the consent, read-failure and
// unknown-reset rules). Every state of every scenario is asserted against the invariants in tests/cockpit/audit/invariants.mjs; a violation
// listed in audit/known-bugs.json is expected and the full matrix (audit/run.mjs --full, nightly) judges whether it still reproduces.
import { test, expect } from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appearance, pageId, rawCommands, shell } from '../fixture.mjs';
import { FAST, auditScenario, brandFilesOf } from '../audit/matrix.mjs';
import { classify } from '../audit/known.mjs';
import { judge, providerWithData, snapshot, whoIs } from '../audit/invariants.mjs';
import { openState, SCENARIOS } from '../audit/open.mjs';
import { optionalReason } from '../../../../scripts/train/journey-surfaces.mjs';

const official = fileURLToPath(new URL('../../../cockpit/.tmp/official', import.meta.url));

for (const scenario of FAST.scenarios) {
  test('TE audit: ' + scenario + ' keeps every invariant on every page', async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const { states, violations } = await auditScenario(browser, baseURL, scenario, 'silver', 'zh', FAST, brandFilesOf(official));
    expect(states.length).toBeGreaterThan(4);
    const { unexpected } = classify(violations, new Set([scenario]));
    expect(unexpected.map(v => v.invariant + ' ' + v.view.kind + ':p' + v.view.page + ' ' + v.view.scope + ': ' + v.detail)).toEqual([]);
  });
}

test('TE audit rejects a provider dropped from Usage after a valid bridge delivery', async ({ page, baseURL }) => {
  const scenario = 'provider-codex-bound';
  const { provider, variant } = SCENARIOS[scenario];
  const { data, errors } = await openState(page, baseURL, scenario);
  const usagePage = page.locator('[data-role=te-page-key]').nth(1);
  await usagePage.press('Enter');
  await page.locator('[data-role=te-range-key]').first().press('Enter');
  const reading = page.locator('[data-role=te-usage-rows] [data-reading]');
  await expect(reading).toHaveCount(1);
  const ctx = {
    scenario, view: { kind: 'deck', page: 1, range: 'today', scope: 'all' },
    who: { ...whoIs(data, 'zh'), withData: providerWithData(data, provider, 'today') },
    expect: { provider, variant }, errors, brandFiles: brandFilesOf(official),
  };
  const violations = async () => classify(judge(await page.evaluate(snapshot), ctx)
    .map(v => ({ ...v, scenario, view: ctx.view })), new Set([scenario])).unexpected;
  await expect.poll(violations).toEqual([]);
  await reading.evaluate(node => node.closest('[role=row]').remove());
  expect(await violations()).toContainEqual(expect.objectContaining({
    invariant: 'provider-data-visible', detail: 'Usage: Codex has no matching rendered data',
  }));
});

// #3422: the Deck draws the figure of every reading of the reader journeys. The answers are those of the journeys' own
// fixtures: the Go journey replays them through the real engine and keeps what the Deck is sent after each reading. The
// expected figures are the ones in the route registry; there is no second set.
const repo = path => fileURLToPath(new URL('../../../../' + path, import.meta.url));
const registry = JSON.parse(readFileSync(repo('cli/internal/quota/routes.registry.json'), 'utf8'));
const figureScript = readFileSync(repo('desktop/tests/shared/deck-quota-figures.js'), 'utf8');
const deckFigures = `(() => {
  const rendered = window.requestedDisplay && window.drawnDisplay === window.requestedDisplay;
  ${figureScript}
})()`;
// A required journey needs the Deck; one of an optional route is checked here only when its `surfaces` name the Deck.
const deckJourneys = ({ routes, supplementaryJourneys }) => [
  ...routes.flatMap(route => (route.journey.cases ?? []).filter(entry => !optionalReason(route.candidate) || entry.surfaces?.includes('deck'))
    .map(entry => ({ ...entry, route: route.id, reader: route.reader }))),
  ...supplementaryJourneys.map(entry => ({ ...entry, route: entry.scope })),
];
const journeys = deckJourneys(registry);

test('an optional reader journey is checked on the Deck only when it names the Deck', () => {
  // An entry in the registry's own format: d507_route_registry_test.go decodes the same file as it does the registry.
  const added = JSON.parse(readFileSync(repo('cli/internal/quota/testdata/optional-journey.registry.json'), 'utf8')).routes;
  expect(added.flatMap(route => route.journey.cases.map(entry => entry.surfaces))).toEqual([['deck', 'glance'], ['glance', 'widget'], undefined]);
  const fixtures = deckJourneys({ ...registry, routes: [...registry.routes, ...added] }).map(entry => entry.fixture);
  expect(fixtures.filter(fixture => !journeys.some(entry => entry.fixture === fixture))).toEqual(['on-the-deck']);
  // Every journey of a required route stays checked, whatever it names.
  const required = registry.routes.filter(route => !optionalReason(route.candidate)).flatMap(route => (route.journey.cases ?? []).map(entry => entry.fixture));
  expect(journeys.map(entry => entry.fixture)).toEqual(expect.arrayContaining(required));
});

/** What is wrong with the drawn figures, or null. A case with one figure names no window; a case with several names each one's. */
function wrongFigures({ remaining, remainingPercent, state }, { figures, lost }) {
  const drawn = figures.map(({ role, text }) => (remaining ? role + ' ' : '') + (text || 'nothing')).sort();
  const wanted = remaining ? Object.entries(remaining).map(([role, percent]) => role + ' ' + percent + '%').sort()
    : remainingPercent === undefined ? [] : [remainingPercent + '%'];
  if (drawn.join() !== wanted.join()) return 'draws [' + drawn.join(', ') + '], the provider answered [' + wanted.join(', ') + ']';
  const wantedLost = state === 'failed-no-valid-reading-must-act' ? 1 : 0;
  return lost === wantedLost ? null : lost + ' lost readings stand on the Deck, expected ' + wantedLost;
}

test.describe('reader journeys on the Deck', () => {
  let replies;
  test.beforeAll(() => {
    test.setTimeout(300_000);
    replies = mkdtempSync(join(tmpdir(), 'reader-journeys-'));
    const go = spawnSync('go', ['test', './cmd/modelplan', '-run', '^TestD726_ReaderRefreshLeavesPublishedFactsUnchanged$', '-count=1'],
      { cwd: repo('cli'), encoding: 'utf8', env: { ...process.env, MODELPLAN_READER_JOURNEY_REPLIES: replies } });
    if (go.status !== 0) throw new Error('the Go reader journey gave no answers: ' + (go.error?.message ?? go.stdout + go.stderr));
  });
  test.afterAll(() => { if (replies) rmSync(replies, { recursive: true, force: true }); });

  const answerOf = (journey, number) => {
    const saved = JSON.parse(readFileSync(join(replies, journey.fixture + '.' + number + '.json'), 'utf8'));
    expect(saved).toMatchObject({ fixture: journey.fixture, answer: journey.steps[number - 1]?.answer ?? '' });
    return saved.data;
  };
  /** Opens the Deck on the subscription, as its widget tile does, or on all of them when the reader has none left. */
  async function draw(page, baseURL, reader, data) {
    const send = rawCommands();
    const deliver = async (type, body) => {
      const accepted = await page.evaluate(raw => {
        const message = JSON.parse(raw);
        if (message.type === 'display') window.requestedDisplay = message.requestId;
        return window.modelPlanCockpit.receive(raw);
      }, send(type, body));
      expect(accepted, type).toBe(true);
    };
    const account = data.projection.rows.find(row => row.id === reader)?.accounts.find(entry => entry.windows.length);
    const scope = account ? account.subscriptionRef ?? reader + '#' + account.route : 'all';
    await page.goto(baseURL + '/?skin=te&pageId=' + pageId + '&form=deck');
    await page.evaluate(() => {
      window.webkit = { messageHandlers: { cockpit: { postMessage(raw) {
        const message = JSON.parse(raw);
        if (message.type === 'rendered') window.drawnDisplay = message.requestId;
      } } } };
    });
    await deliver('load', { appearance: { ...appearance, reduceMotion: true }, shell });
    await deliver('visibility', { visible: true, occluded: false, key: true });
    await deliver('display', { data });
    await deliver('shell', { ...shell, scope });
    return deliver;
  }
  /** What is wrong on the Deck once its figures have faded in, for an expectation. */
  const onDeck = (page, expected, message) => expect.poll(async () => wrongFigures(expected, JSON.parse(await page.evaluate(deckFigures))), { message });

  for (const journey of journeys) {
    test('reader journey ' + journey.fixture + ' (' + journey.route + ') draws its figure after every answer', async ({ page, baseURL }) => {
      test.setTimeout(60_000);
      for (const [number, expected] of [journey, ...journey.steps].entries()) {
        await draw(page, baseURL, journey.reader, answerOf(journey, number));
        await onDeck(page, expected, journey.route + ', deck, ' + (expected.answer ?? 'first reading')).toBeNull();
      }
    });
  }

  test('#3782: a second sign-in needs its own rendered receipt before the Deck can show its subscription', async ({ page, baseURL }) => {
    const journey = journeys.find(entry => entry.fixture === 'kiro-acp');
    const signedOut = journey.steps.findIndex(step => step.answer === 'signed-out');
    const current = journey.steps[signedOut + 1];
    const data = answerOf(journey, signedOut + 2);
    const account = data.projection.rows.find(row => row.id === journey.reader).accounts[0];
    expect(account.subscriptionRef).toBeNull();
    const scope = journey.reader + '#' + account.route;
    await page.setViewportSize({ width: 580, height: 528 });
    const deliver = await draw(page, baseURL, journey.reader, answerOf(journey, signedOut + 1));
    expect(JSON.parse(await page.evaluate(deckFigures))).toEqual({ figures: [], lost: 0 });
    // Hold back the new receipt. The host still knows only All, so it cannot send the new scope yet.
    await page.evaluate(() => {
      const host = window.webkit.messageHandlers.cockpit;
      const accept = host.postMessage;
      host.postMessage = raw => {
        if (JSON.parse(raw).type === 'rendered') window.admit = () => accept(raw);
      };
    });
    await deliver('display', { data });
    expect(await page.evaluate(deckFigures)).toBeNull();
    await page.evaluate(() => window.admit());
    await deliver('shell', { ...shell, scope });
    expect(wrongFigures(current, JSON.parse(await page.evaluate(deckFigures)))).toBeNull();
  });

  test('a changed and a missing figure on the Deck make a route fail', async ({ page, baseURL }) => {
    const journey = journeys.find(entry => entry.fixture === 'claude-file');
    const session = data => data.projection.rows.find(row => row.id === journey.reader).accounts[0].windows.find(window => window.role === 'session');
    const changed = answerOf(journey, 0), missing = answerOf(journey, 0);
    session(changed).remainingPercent -= 1;
    await draw(page, baseURL, journey.reader, changed);
    await onDeck(page, journey)
      .toBe('draws [session 74%, weekly 60%], the provider answered [session 75%, weekly 60%]');
    const { accounts } = missing.projection.rows.find(row => row.id === journey.reader);
    accounts[0].windows = accounts[0].windows.filter(window => window.role !== 'session');
    await draw(page, baseURL, journey.reader, missing);
    await onDeck(page, journey)
      .toBe('draws [weekly 60%], the provider answered [session 75%, weekly 60%]');
  });

  test('a page whose animations stand still draws the figures its fades end with', async ({ page, baseURL }) => {
    // As in the native journey, whose page is in no window: the entrance of the Deck stays at its first frame, opacity 0.
    await page.addInitScript(() => {
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...input) { const animation = animate.apply(this, input); animation.pause(); return animation; };
    });
    const journey = journeys.find(entry => entry.fixture === 'zcode-signin');
    await draw(page, baseURL, journey.reader, answerOf(journey, 0));
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('[data-role=te-deck]')).opacity)).toBe('0');
    await onDeck(page, journey).toBeNull();
    // A figure that a fade leaves hidden does not count, nor one that a loop holds hidden.
    for (const timing of [{ duration: 150, fill: 'forwards' }, { duration: 150, iterations: Infinity }]) {
      await page.locator('[data-role=te-deck] [data-role=quota-value][data-reading*=session] [data-role=reading-number]')
        .evaluate((node, timing) => { node.getAnimations().forEach(animation => animation.cancel()); node.animate([{ opacity: 0 }, { opacity: 0 }], timing); }, timing);
      expect(wrongFigures(journey, JSON.parse(await page.evaluate(deckFigures))), JSON.stringify(timing))
        .toBe('draws [weekly 88%], the provider answered [session 63%, weekly 88%]');
    }
  });

  test('a hidden figure on the Deck makes a route fail', async ({ page, baseURL }) => {
    const journey = journeys.find(entry => entry.fixture === 'claude-file');
    await draw(page, baseURL, journey.reader, answerOf(journey, 0));
    await onDeck(page, journey).toBeNull();
    const number = '[data-role=te-deck] [data-role=quota-value][data-reading*=session] [data-role=reading-number]';
    expect(await page.locator(number).count()).toBe(1);
    for (const [target, css] of [['number', 'visibility: hidden'], ['number', 'display: none'], ['number', 'display: inline-block; width: 0; height: 0; overflow: hidden'],
      ['number', 'font-size: 0'], ['value', 'visibility: hidden'], ['value', 'display: none'], ['value', 'display: block; width: 0; height: 0; overflow: hidden'],
      ['number', 'opacity: 0'], ['parent', 'opacity: 0'], ['sign', 'visibility: hidden'], ['sign', 'display: none']]) {
      const hide = style => page.locator(number).evaluate((node, [target, style]) => {
        const box = { number: node, parent: node.parentElement, value: node.closest('[data-role=quota-value]'), sign: node.querySelector('sup') }[target];
        if (style === null) box.style.cssText = box.dataset.styleBefore;
        else { box.dataset.styleBefore = box.getAttribute('style') ?? ''; box.style.cssText += ';' + style.replaceAll(';', ' !important;') + ' !important'; }
      }, [target, style]);
      await hide(css);
      expect.soft(wrongFigures(journey, JSON.parse(await page.evaluate(deckFigures))), target + ' ' + css)
        .toBe('draws [weekly 60%], the provider answered [session 75%, weekly 60%]');
      await hide(null);
      await onDeck(page, journey).toBeNull();
    }
  });
});
