// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HOUR, nextUnblockedReset, tapeHTML } from '../../../cockpit/.tmp/compiled/src/skins/te/tape.js';

const now = Date.UTC(2026, 11, 15, 12);
const window = (reset, remaining) => ({
  reset, remaining, runOut: null, full: false,
  wire: { durationSeconds: 604800, label: { en: 'Weekly', zh: '每周' } },
});
const row = windows => ({
  id: 'account', row: { id: 'codex', name: { en: 'Codex', zh: 'Codex' } },
  windows, failed: false, consent: false, stale: true,
});

test('PA-09 keeps an exhausted reading unavailable when its recorded reset is no longer in the future', () => {
  for (const reset of [now, now - HOUR, NaN]) {
    const expired = window(reset, 0);
    const selected = row([expired]);
    for (const range of ['today', '7d']) {
      const tape = tapeHTML({}, [selected], selected, now, range, 'en', value => value.en);
      assert.match(tape, /class="te-tape-unavailable"/);
      assert.doesNotMatch(tape, /class="te-tape-(available|reset)"/);
    }
    assert.equal(nextUnblockedReset([expired, window(now + HOUR, 0)], now), undefined);
  }
});

test('PA-09 a future reset still resumes availability at the measured boundary', () => {
  const reset = now + HOUR, exhausted = window(reset, 0), selected = row([exhausted]);
  const tape = tapeHTML({}, [selected], selected, now, 'today', 'en', value => value.en);
  assert.match(tape, /class="te-tape-unavailable"/);
  assert.match(tape, /class="te-tape-available"/);
  assert.equal(nextUnblockedReset([exhausted], now), reset);
});
