// SPDX-License-Identifier: MIT
// #4694: the data of the TE display captures agrees with itself, as the engine's does.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sampleWithDetails } from '../fixture.mjs';
import { mutators } from '../../../cockpit/tools/te-proto-diff-scenes.mjs';
import { listedBindings, listedRange, withTodayModels } from '../te-capture-totals.mjs';

const both = entry => [entry.pricedTokens, entry.unpricedTokens];
const add = entries => entries.map(both).reduce(([priced, unpriced], [p, u]) => [priced + p, unpriced + u], [0, 0]);
const total = entries => entries.reduce((sum, entry) => sum + entry.tokens.total, 0);

test('#4694: every tool\'s models of today add up to its hours, and the captured tool\'s to its day', () => {
  const data = mutators.rich(sampleWithDetails());
  const { cost } = data.history;
  const day = '2026-11-04';
  withTodayModels(cost, 'codex', day);
  for (const source of data.history.sources) {
    assert.deepEqual(add(cost.models.today.filter(entry => entry.source === source)),
      add(cost.hourly.filter(bucket => bucket.source === source)), source);
  }
  assert.deepEqual(add(cost.daily.filter(bucket => bucket.source === 'codex' && bucket.at === day)), [2_600_000, 400_000]);
});

test('#4694: the project and the bindings of a captured list count every listed session', () => {
  const range = mutators.rich(sampleWithDetails()).history.usage.today;
  const [first] = range.sessions;
  const sessions = Array.from({ length: 6 }, (_, index) =>
    index < 3 ? first : { ...first, subscriptionRef: null });
  const listed = listedRange(range, sessions);
  assert.equal(listed.tokens.total, total(sessions));
  assert.equal(listed.sessionCount, 6);
  assert.deepEqual(listed.projects.map(project => [project.tokens.total, project.sessions]), [[48_000, 6]]);
  const bindings = listedBindings(sessions, ['signed_out_at_read', 'two_accounts', 'imported_without_session']);
  assert.deepEqual(bindings.map(binding => [binding.state, binding.subscriptionRef, binding.sessions]),
    [['bound', first.subscriptionRef, 3], ...Array(3).fill(['unbound', null, 1])]);
  assert.equal(total(bindings), total(sessions));
});
