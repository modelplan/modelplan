// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { teEdgeFixture } from '../../desktop/tests/cockpit/te-edge-fixture.mjs';
import { plan } from '../design-captures-plan.mjs';

const root = new URL('../../', import.meta.url);
const registry = JSON.parse(readFileSync(new URL('desktop/native/tools/ci/design-capture-registry.json', root), 'utf8'));
const states = [
  'nine-used', 'overflow', 'ninth-selected', 'show-all', 'five-used-rings',
  'preview-max', 'compare-hover-preview', 'preview-restored', 'compare-hover',
  'compare-ring-focus', 'ring-selected', '3d', 'capped', 'compare-close',
  'long-name', 'unlisted', 'unlisted-more', 'provisional', 'recommended', 'empty-range', 'unscored-range', 'no-chart',
  'mixed-history',
  'outside-tier-entry', 'outside-tier-preview', 'outside-tier-3d', 'below-low-tier-preview',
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

test('#2490 registers every key, dot and Usage picture for both finishes and locales', () => {
  const [scene] = plan('Design-captures: 2490-te-model-names', registry).scenarios;
  assert.equal(scene.filter, 'G1SettingsJourneys/testHostedDesignCaptureModelNames2490');
  assert.equal(scene.verifier, 'desktop/native/tools/ci/design-capture-pilot/verify2487.py');
  const keys = ['keys-split-first-h', 'keys-split-first-xh', 'keys-split-second-h', 'keys-split-second-xh'];
  const views = [...keys, 'dot-unlisted-condensed', 'dot-unlisted-long', 'usage-unlisted-effort'];
  const expected = ['manifest.json', 'contact-sheet.html'];
  for (const view of views) {
    for (const finish of ['silver', 'black']) {
      for (const locale of ['en-US', 'zh-CN']) expected.push(`${view}-${finish}-${locale}.png`);
    }
  }
  assert.deepEqual(scene.outputs, expected);
  const harness = scene.harnessFiles.map(file => readFileSync(new URL(file, root), 'utf8')).join('\n');
  assert.match(harness, /func testHostedDesignCaptureModelNames2490\(\).*edgeCaptures\("2490-te-model-names"\)/);
  for (const key of keys) {
    assert.ok(harness.includes(`"${key}"`));
    const data = teEdgeFixture(key);
    const models = data.details.effortComparisons.today.find(scope => scope.scope === 'all').models;
    assert.equal(models.length, 3);
    const effort = key.endsWith('-xh') ? 'xhigh' : 'high';
    assert.ok(models.every(model => model.current.effort === effort));
  }
  for (const view of views.slice(keys.length)) assert.ok(harness.includes(`image("${view}")`));
  const rows = teEdgeFixture('unlisted-effort').history.usage.today.subscriptionProjects[0].models;
  assert.equal(rows[1].modelDisplay, 'Aurora Labs 3');
  assert.equal(rows[2].effort, 'high');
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
