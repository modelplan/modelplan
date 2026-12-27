// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { teEdgeFixture } from '../../desktop/tests/cockpit/te-edge-fixture.mjs';
import { plan } from '../design-captures-plan.mjs';

const root = new URL('../../', import.meta.url);
const registry = JSON.parse(readFileSync(new URL('desktop/native/tools/ci/design-capture-registry.json', root), 'utf8'));
const states = [
  'knob-hint-long-name',
  'nine-used', 'overflow', 'ninth-selected', 'show-all', 'five-used-rings',
  'preview-max', 'compare-hover-preview', 'preview-restored', 'compare-hover',
  'compare-ring-focus', 'ring-selected', '3d', 'capped', 'compare-close',
  'long-name', 'unlisted', 'unlisted-more', 'provisional', 'recommended', 'empty-range', 'unscored-range', 'no-chart',
  'mixed-history',
  'outside-tier-entry', 'outside-tier-preview', 'outside-tier-3d', 'below-low-tier-preview',
  'level-focus', 'level-after-enter',
];

test('#3217: the release note limits the flat comparison to quota only with no lit key', () => {
  const fragment = new URL('changelog.d/te-models-all-scope-one-read-3217.md', root);
  const note = readFileSync(existsSync(fragment) ? fragment : new URL('CHANGELOG.md', root), 'utf8');
  assert.match(note, /keeps the comparison chart and verdict when only quota data is available and no model key is lit\./);
});

test('#3217: the Models capture waits for the empty-chart words the Deck draws', () => {
  const harness = readFileSync(new URL('desktop/native/tools/ci/design-capture-pilot/DesignCapture2487.swift', root), 'utf8');
  const strings = readFileSync(new URL('desktop/cockpit/src/strings/te/models.ts', root), 'utf8');
  for (const [constant, key] of [['empty', 'noModels'], ['unscored', 'empty'], ['noChart', 'noChart']]) {
    const waited = harness.match(new RegExp(`let ${constant} = locale == "en-US" \\? "([^"]+)" : "([^"]+)"`));
    for (const words of waited.slice(1)) assert.ok(strings.includes(`${key}: "${words}"`), `${key}: ${words}`);
  }
});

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
