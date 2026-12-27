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

test('Models capture registration covers each state exactly once for both finishes and locales', () => {
  const result = plan('Design-captures: 2525-te-models, 2487-te-deck-waiting', registry);
  assert.equal(result.npm, true);
  const [models, waiting] = result.scenarios;
  assert.equal(models.filter, 'G1SettingsJourneys/testHostedDesignCaptureModels2525');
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
  assert.equal(waiting.outputs.filter(name => name.startsWith('deck-waiting-models-')).length, 4);

  // The Swift harness and registry come from the same head. Their image IDs must match.
  const harness = models.harnessFiles.map(file => readFileSync(new URL(file, root), 'utf8')).join('\n');
  assert.match(harness, /func testHostedDesignCaptureModels2525\(\)/);
  const captured = [...harness.matchAll(/image\("deck-models-([\w-]+)"\)/g)].map(match => match[1]);
  assert.deepEqual(captured, states);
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
