// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { teEdgeFixture } from '../../desktop/tests/cockpit/te-edge-fixture.mjs';
import { plan, readCaptures } from '../design-captures-plan.mjs';

const root = new URL('../../', import.meta.url);
const registry = readCaptures();
const states = [
  'knob-hint-long-name',
  'nine-used', 'overflow', 'ninth-selected', 'show-all', 'five-used-rings',
  'preview-max', 'compare-hover-preview', 'preview-restored', 'compare-hover',
  'compare-ring-focus', 'ring-selected', '3d', 'capped', 'compare-close',
  'long-name', 'unlisted', 'unlisted-more', 'provisional', 'recommended', 'empty-range', 'unscored-range', 'no-chart',
  'mixed-history', 'two-accounts-one-history',
  'outside-tier-entry', 'outside-tier-preview', 'outside-tier-3d', 'below-low-tier-preview',
  'combined-reasons', 'wide-gain', 'no-speed',
  'current-h-preview-xh',
  'level-focus', 'level-after-enter',
];

const offDock = ['off-dock-order', 'off-dock-history-level', 'off-dock-session-level'];

function checkImages(models, states) {
  assert.ok(models.swiftFlags.includes('-DMODELPLAN_TEST_ONLY_SPI'));
  assert.equal(models.verifier, 'desktop/native/tools/ci/design-capture-pilot/verify2487.py');
  const expected = ['manifest.json', 'contact-sheet.html'];
  for (const state of states) {
    for (const finish of ['silver', 'black']) {
      for (const locale of ['en-US', 'zh-CN']) expected.push(`deck-models-${state}-${finish}-${locale}.png`);
    }
  }
  assert.deepEqual(models.outputs, expected);
  assert.equal(new Set(models.outputs).size, models.outputs.length);
}

test('Models capture registration covers each state exactly once for both finishes and locales', () => {
  const result = plan('Design-captures: 2525-te-models, 2487-te-deck-waiting, 3987-te-models-off-dock', registry);
  assert.equal(result.npm, true);
  const [models, waiting, hidden] = result.scenarios;
  assert.equal(models.filter, 'G1SettingsJourneys/testHostedDesignCaptureModels2525');
  assert.equal(hidden.filter, 'G1SettingsJourneys/testHostedDesignCaptureModels3987');
  checkImages(models, states);
  checkImages(hidden, offDock);
  assert.equal(waiting.outputs.filter(name => name.startsWith('deck-waiting-models-')).length, 4);

  // The Swift harness and registry come from the same head. Their image IDs must match.
  const harness = models.harnessFiles.map(file => readFileSync(new URL(file, root), 'utf8')).join('\n');
  assert.deepEqual(hidden.harnessFiles, models.harnessFiles);
  assert.match(harness, /func testHostedDesignCaptureModels2525\(\)/);
  assert.match(harness, /func testHostedDesignCaptureModels3987\(\).*edgeCaptures\("models-off-dock"\)/);
  const captured = [...harness.matchAll(/image\("deck-models-([\w-]+)"(?:, holdingComparison: true)?\)/g)].map(match => match[1]);
  assert.deepEqual(captured, [...states, ...offDock]);
});

test('#3217: the release note names the knob hint and the level keys, and no flat comparison', () => {
  const fragment = new URL('changelog.d/te-models-all-scope-one-read-3217.md', root);
  const note = readFileSync(existsSync(fragment) ? fragment : new URL('CHANGELOG.md', root), 'utf8');
  assert.match(note, /the knob hint stays inside the screen when the entry hint is hidden, and Tab, Enter and Space work on the chart’s level buttons\./);
  // With quota only, a second press on Models opens 3D (#4059), so the note must not say the flat chart stays.
  assert.doesNotMatch(note, /keeps the comparison chart and verdict/);
});

test('#3217: the Models capture takes the level focus, the level after Enter and the long-name knob hint', () => {
  const scene = registry.scenarios['2525-te-models'];
  const harness = readFileSync(new URL('desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift', root), 'utf8');
  // The level states and the web Deck's hint each have a Deck of their own, in the run of the nine used models.
  assert.match(harness, /if area == "models-nine" \{\s*for state in \["models-level-focus", "models-knob-hint"\] \{\s*images \+= try await edgeDeck\(capture, area: state,/);
  const block = (from, to) => harness.split(from)[1]?.split(to)[0] ?? '';
  const level = block('case "models-level-focus":', 'case "models-off-dock":');
  const hint = block('if area == "models-knob-hint" {\n            XCTAssertNil', 'return images');
  for (const [state, taken] of [['level-focus', level], ['level-after-enter', level], ['knob-hint-long-name', hint]]) {
    assert.ok(taken.includes(`images.append(try await image("deck-models-${state}"))`), state);
    for (const finish of ['silver', 'black']) {
      for (const locale of ['en-US', 'zh-CN']) assert.ok(scene.outputs.includes(`deck-models-${state}-${finish}-${locale}.png`), `${state} ${finish} ${locale}`);
    }
  }
});

test('only the two held comparisons require the knob alone to be pressed while the lamps settle', () => {
  const harness = readFileSync(new URL('desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift', root), 'utf8');
  const scene = harness.split('case "models-off-dock":')[1].split('case "deck-waiting":')[0];
  const captures = [...scene.matchAll(/image\("deck-models-off-dock-([\w-]+)"(, holdingComparison: true)?\)/g)];
  assert.deepEqual(captures.map(([, name, held]) => [name, !!held]), [
    ['order', false], ['history-level', true], ['session-level', true],
  ]);
  assert.match(harness, /edgeLampsSettled\(window, mount, web, scenario: [^\n]+\n\s*holdingComparison: holdingComparison/);
  const settle = harness.split('private func edgeLampsSettled')[1].split('let end = ContinuousClock')[0];
  assert.match(settle, /if holdingComparison \{[\s\S]*knob\.holdingSpace, knob\.comparing/);
  assert.match(settle, /pressed == \["knob": \.knob\]/);
  assert.match(settle, /else if !mount\.input\.pressed\.isEmpty/);
  assert.match(settle, /native != page[\s\S]*drawn == expected/);
});

test('off the Dock, unbound usage moves A onto the first key and only B has a session', () => {
  const { projection, history, details } = teEdgeFixture('models-off-dock');
  assert.deepEqual(projection.rows.map(row => row.surfaces.includes('dock')), [true, false]);
  const { unboundModels, subscriptionProjects } = history.usage.today;
  const [a] = subscriptionProjects[0].models;
  assert.deepEqual([a.model, a.tokens, a.effort], ['off-dock-A', 60, 'high']);
  assert.deepEqual(unboundModels, [{ ...a, tokens: 90 }]);
  const { today: [all, visible], ladders, fallbackLadders } = details.effortComparisons;
  assert.deepEqual(visible.models.map(entry => entry.tokens), [100, 95, 80, 60]);
  assert.deepEqual(all.models.map(entry => entry.tokens), [150, 100, 95, 80]);
  assert.equal(visible.models[3].model, a.model);
  assert.equal(all.models[0].model, a.model);
  assert.deepEqual(details.recentSessions.map(entry => [entry.model, entry.effort]), [['off-dock-B', 'high']]);
  assert.deepEqual(ladders, []);
  assert.ok(fallbackLadders.every(ladder => ladder.baseline.effort === 'medium'));
});

test('Models capture waits for the current empty chart messages in both locales', () => {
  const harness = readFileSync(new URL('desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift', root), 'utf8');
  const words = readFileSync(new URL('desktop/cockpit/src/strings/te/models.ts', root), 'utf8');
  for (const [variable, key] of [['empty', 'noModels'], ['unscored', 'empty'], ['noChart', 'noChart']]) {
    const messages = [...words.matchAll(new RegExp(`\\b${key}: "([^"]+)"`, 'g'))].map(match => match[1]);
    const wait = harness.match(new RegExp(`let ${variable} = locale == "en-US" \\? "([^"]+)" : "([^"]+)"`));
    assert.deepEqual(wait?.slice(1), messages, key);
  }
});

test('the mixed-history scene has one read tool, one that waits, and models of both', () => {
  const { projection, history, details } = teEdgeFixture('models-mixed');
  const [read, waiting] = projection.rows;
  assert.equal(projection.rows.length, 2);
  assert.deepEqual(history.providerHistory,
    [{ tool: read.id, availability: 'ok' }, { tool: waiting.id, availability: 'consent_required' }]);
  const [readRef, waitingRef] = projection.rows.map(row => row.accounts[0].subscriptionRef);
  assert.deepEqual(history.subscriptions.map(entry => entry.subscriptionRef), [readRef]);
  const offered = ref => details.subscriptions.find(entry => entry.subscriptionRef === ref).reportedModels;
  const used = details.recentSessions.map(session => session.model);
  assert.ok(details.recentSessions.every(session => session.subscriptionRef === readRef));
  assert.ok(used.length && offered(readRef).some(model => !used.includes(model)) && used.every(model => offered(readRef).includes(model)));
  assert.ok(offered(waitingRef).includes('mixed-5') && !offered(readRef).includes('mixed-5'));
  assert.match(readFileSync(new URL('desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift', root), 'utf8'),
    /edgeData\("models-mixed"[\s\S]*data-model-id=mixed-5/);
});

test('two accounts of one tool offer separate models and only the first has history', () => {
  const { projection, subscriptions, history, details } = teEdgeFixture('models-two-accounts');
  const [tool] = projection.rows;
  assert.equal(projection.rows.length, 1);
  assert.equal(tool.consent, 'allowed');
  const refs = tool.accounts.map(account => account.subscriptionRef);
  assert.equal(new Set(refs).size, 2);
  assert.deepEqual(subscriptions.map(entry => entry.subscriptionRef), refs);
  assert.deepEqual(history.providerHistory, [{ tool: tool.id, availability: 'ok' }]);
  assert.deepEqual(history.subscriptions.map(entry => entry.subscriptionRef), [refs[0]]);
  assert.deepEqual(details.subscriptions.map(entry => [entry.subscriptionRef, entry.reportedModels]), [
    [refs[0], ['mixed-1', 'mixed-4']], [refs[1], ['mixed-5']],
  ]);
  assert.deepEqual(details.recentSessions.map(session => [session.subscriptionRef, session.model]), [[refs[0], 'mixed-1']]);
});
