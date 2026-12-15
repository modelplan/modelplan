// SPDX-License-Identifier: MIT
// D815 review macrevb-1798-2: the default report covers every fixture state on both sides. No browser needed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { FIXTURES } from './fixtures.mjs';
import { SCENARIOS } from './scenarios.mjs';

test('D815: every fixture state with a prototype counterpart has a scenario in the default run', () => {
  const covered = new Set(SCENARIOS.map(s => s.fixture));
  for (const id of ['normal', 'pending-consent', 'read-failed', 'warning', 'exhausted', 'multi-page']) assert.ok(covered.has(id), 'no scenario runs fixture ' + id);
});
test('D815: stale has no prototype state and is listed as a prototype gap by a scenario', () => {
  assert.equal(FIXTURES.stale.proto, null);
  assert.ok(SCENARIOS.some(s => s.fixture === 'stale'), 'stale must be a scenario so the report lists the gap');
});
