// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { plan } from '../design-captures-plan.mjs';

const root = new URL('../../', import.meta.url);
const registry = JSON.parse(readFileSync(new URL('desktop/native/tools/ci/design-capture-registry.json', root), 'utf8'));
const states = [
  'nine-used', 'overflow', 'ninth-selected', 'show-all', 'five-used-rings',
  'preview-max', 'compare-hover-preview', 'preview-restored', 'compare-hover',
  'compare-ring-focus', 'ring-selected', '3d', 'capped', 'compare-close',
  'long-name', 'unlisted', 'unlisted-more', 'provisional', 'recommended', 'empty-range', 'unscored-range', 'no-chart',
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

  // The Swift harness is copied from trusted main. Its literal image IDs must match the registry.
  const harness = models.harnessFiles.map(file => readFileSync(new URL(file, root), 'utf8')).join('\n');
  assert.match(harness, /func testHostedDesignCaptureModels2525\(\)/);
  const captured = [...harness.matchAll(/image\("deck-models-([\w-]+)"\)/g)].map(match => match[1]);
  assert.deepEqual(captured, states);
});
