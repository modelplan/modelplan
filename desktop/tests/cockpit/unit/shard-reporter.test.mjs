// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import ShardReporter from '../shard-reporter.mjs';

const spec = { titlePath: () => ['', 'behaviour', 'example.spec.mjs', 'group', 'opens the panel'] };
const name = 'behaviour › example.spec.mjs › group › opens the panel';

test('the shard logs the full running test and stops reporting finished attempts', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const log = t.mock.method(console, 'log', () => {});
  const clock = t.mock.method(performance, 'now', () => 100);
  const reporter = new ShardReporter();
  const first = { retry: 0, status: 'timedOut' };
  reporter.onTestBegin(spec, first);
  clock.mock.mockImplementation(() => 30_100);
  t.mock.timers.tick(30_000);
  reporter.onTestEnd(spec, first);
  const retry = { retry: 1, status: 'passed' };
  reporter.onTestBegin(spec, retry);
  clock.mock.mockImplementation(() => 30_350);
  reporter.onTestEnd(spec, retry);
  t.mock.timers.tick(12 * 60_000);
  assert.deepEqual(log.mock.calls.map(call => call.arguments[0].trim()), [
    `Running ${name} (attempt 1) after 0 ms`,
    `Running ${name} (attempt 1) after 30000 ms`,
    `timedOut ${name} (attempt 1) after 30000 ms`,
    `Running ${name} (attempt 2) after 0 ms`,
    `passed ${name} (attempt 2) after 250 ms`,
  ]);
});

test('a missing test end fails the runner by name before the step limit', t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  t.mock.method(console, 'log', () => {});
  const exit = t.mock.method(process, 'exit', () => {});
  const reporter = new ShardReporter();
  reporter.onTestBegin(spec, { retry: 0 });
  t.mock.timers.tick(12 * 60_000 - 1);
  assert.equal(exit.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.deepEqual(exit.mock.calls.map(call => call.arguments), [[1]]);
  reporter.onEnd();
});
