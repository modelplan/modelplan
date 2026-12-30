// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import test from 'node:test';
import ShardReporter from '../shard-reporter.mjs';

const spec = { titlePath: () => ['', 'behaviour', 'example.spec.mjs', 'group', 'opens the panel'] };
const name = 'behaviour › example.spec.mjs › group › opens the panel';

// Node 18 and newer releases use different MockTimers APIs. Drive the
// reporter's two timers and monotonic clock together without real waits.
function fakeClock(t) {
  let now = 0;
  const timers = new Set();
  t.mock.method(performance, 'now', () => now);
  for (const kind of ['Interval', 'Timeout']) {
    t.mock.method(globalThis, 'set' + kind, (callback, delay) => {
      const timer = { callback, delay, due: now + delay, repeat: kind === 'Interval' };
      timers.add(timer);
      return timer;
    });
    t.mock.method(globalThis, 'clear' + kind, timer => timers.delete(timer));
  }
  return ms => {
    const end = now + ms;
    while (timers.size) {
      const [timer] = [...timers].sort((a, b) => a.due - b.due);
      if (timer.due > end) break;
      now = timer.due;
      if (timer.repeat) timer.due += timer.delay;
      else timers.delete(timer);
      timer.callback();
    }
    now = end;
  };
}

test('the shard logs the full running test and stops reporting finished attempts', t => {
  const advance = fakeClock(t);
  const log = t.mock.method(console, 'log', () => {});
  const exit = t.mock.method(process, 'exit', () => {});
  const reporter = new ShardReporter();
  const first = { retry: 0, status: 'timedOut' };
  reporter.onTestBegin(spec, first);
  advance(30_000);
  reporter.onTestEnd(spec, first);
  const retry = { retry: 1, status: 'passed' };
  reporter.onTestBegin(spec, retry);
  advance(250);
  reporter.onTestEnd(spec, retry);
  advance(12 * 60_000);
  assert.equal(exit.mock.callCount(), 0);
  assert.deepEqual(log.mock.calls.map(call => call.arguments[0].trim()), [
    `Running ${name} (attempt 1) after 0 ms`,
    `Running ${name} (attempt 1) after 30000 ms`,
    `timedOut ${name} (attempt 1) after 30000 ms`,
    `Running ${name} (attempt 2) after 0 ms`,
    `passed ${name} (attempt 2) after 250 ms`,
  ]);
});

test('a missing test end fails the runner by name before the step limit', t => {
  const advance = fakeClock(t);
  t.mock.method(console, 'log', () => {});
  const exit = t.mock.method(process, 'exit', () => {});
  // The reporter imports writeSync by name, so refresh the built-in ESM binding.
  const write = t.mock.method(fs, 'writeSync', () => {});
  syncBuiltinESMExports();
  t.after(() => {
    write.mock.restore();
    syncBuiltinESMExports();
  });
  const reporter = new ShardReporter();
  reporter.onTestBegin(spec, { retry: 0 });
  advance(12 * 60_000 - 1);
  assert.equal(exit.mock.callCount(), 0);
  assert.equal(write.mock.callCount(), 0);
  advance(1);
  assert.deepEqual(write.mock.calls.map(call => call.arguments), [
    [2, `\nTimed out ${name} (attempt 1) after 720000 ms (shard attempt limit)\n`],
  ]);
  assert.deepEqual(exit.mock.calls.map(call => call.arguments), [[1]]);
  reporter.onEnd();
});
