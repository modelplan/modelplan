// SPDX-License-Identifier: MIT
// D815 review macrevb-1798-2: the default report covers every fixture state on both sides. No browser needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURES } from './fixtures.mjs';
import { SCENARIOS } from './scenarios.mjs';
import { readFileSync } from 'node:fs';
import { renderMarkdown, renderHTML } from './report.mjs';

test('D815: every fixture state with a prototype counterpart has a scenario in the default run', () => {
  const covered = new Set(SCENARIOS.map(s => s.fixture));
  for (const id of ['normal', 'pending-consent', 'read-failed', 'warning', 'exhausted', 'multi-page']) assert.ok(covered.has(id), 'no scenario runs fixture ' + id);
});
test('D815: stale has no prototype state and is listed as a prototype gap by a scenario', () => {
  assert.equal(FIXTURES.stale.proto, null);
  assert.ok(SCENARIOS.some(s => s.fixture === 'stale'), 'stale must be a scenario so the report lists the gap');
});

// The existing report is the evidence handed from the author to the designer.

test('TE design self-check shows the revision, reference, paired states and known mismatch', () => {
  const known = JSON.parse(readFileSync(new URL('./known-mismatches.json', import.meta.url)));
  const mismatch = known.known.find(d => d.part === 'knob.detent-hysteresis');
  const revision = '1234567890abcdef1234567890abcdef12345678';
  const report = {
    meta: { revision, snapshot: known.snapshot, theme: 'silver', when: '2026-12-20', frameTimes: [0, 40] },
    scenarios: [
      { id: 'knob-drag-hold', fixture: 'normal', traces: { proto: { rest: {}, held: {} }, skin: { rest: {}, held: {} } }, rows: [], frames: [] },
      { id: 'state-stale', fixture: 'stale', rows: [], frames: [] },
    ],
    tokens: [{ ...mismatch, impl: mismatch.skin }], gaps: [{ scenario: 'state-stale', note: 'prototype gap' }], errors: [],
  };
  assert.match(renderMarkdown(report), /\| 0\.56 \| 0\.5 \|/);
  assert.match(renderHTML(report), /<td>0\.56<\/td><td>0\.5<\/td>/);
  for (const rendered of [renderMarkdown(report), renderHTML(report)]) {
    for (const expected of [revision, known.snapshot, 'knob-drag-hold', 'normal', 'rest, held', 'No paired traces', 'knob.detent-hysteresis', mismatch.proto, mismatch.skin]) {
      assert.ok(rendered.includes(expected), expected);
    }
  }
});
