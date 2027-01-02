// SPDX-License-Identifier: MIT
// #2866: a one-time grant (Kiro bonus credits) lapses at `expiresAt`. The Deck says so and draws no reset for it.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { HOUR, tapeHTML } = await import('../../../cockpit/.tmp/compiled/src/skins/te/tape.js');
const { value, windowRow } = await import('../quota-page-fixture.mjs');

const now = Date.UTC(2026, 11, 15, 12), DAY = 24 * HOUR;
const label = { en: 'Other limit', zh: '其他限额' };
const grant = (remaining, lapse = now + 2 * DAY) => ({
  reset: NaN, remaining, runOut: null, full: false, stale: false, pace: null,
  wire: { id: 'other:unknown:other:other', role: 'other', durationSeconds: null, poolKey: 'other', resetMode: 'unknown', resetsAt: null,
    expiresAt: new Date(lapse).toISOString(), label },
});
const row = windows => ({
  id: 'kiro', row: { id: 'kiro', name: { en: 'Kiro', zh: 'Kiro' } }, windows, failed: false, consent: false, stale: false,
  display: { readingUsable: true, windows: windows.map(window => ({ id: window.wire.id, state: 'normal' })) },
});
const visible = html => html.replace(/<[^>]*>/g, ' ');
const deck = (locale, more = {}) => ({
  appearance: { locale }, showUsed: false, glance: false, tapeOffset: 0,
  shortTime: at => new Date(at).toISOString().slice(11, 16), text: key => key, local: name => locale === 'en' ? name.en : name.zh, since: minutes => Math.round(minutes / 1440) + 'd', ...more,
});

test('the Deck words a grant as expiring, never as a reset or an unknown time', () => {
  for (const [locale, words, wrong] of [['en', 'Expires in 2d', /[Rr]eset|\bIn 2d|[Tt]ime unknown/], ['zh-CN', '2d后到期', /恢复|重置|时间未知/]]) {
    const window = grant(80);
    for (const html of [value(deck(locale), window, row([window]), now, false, true), windowRow(deck(locale), window, row([window]), now)]) {
      const text = visible(html);
      assert.ok(text.includes(words), text);
      assert.doesNotMatch(text, wrong);
    }
    // A spent grant still only expires: nothing comes back.
    const spent = grant(0);
    assert.doesNotMatch(visible(windowRow(deck(locale), spent, row([spent]), now)), wrong);
  }
});

test('the time strip draws no reset for a grant and ends its band at the expiry', () => {
  const selected = row([grant(80)]);
  for (const range of ['7d', '30d']) {
    const tape = tapeHTML({}, [selected], selected, now, range, 'en', name => name.en);
    assert.doesNotMatch(tape, /te-tape-reset|data-tape-event/);
    assert.equal(tape.match(/te-tape-available/g)?.length, 1, tape);
  }
  const week = tapeHTML({}, [selected], selected, now, '7d', 'en', name => name.en);
  const right = Number(week.match(/te-tape-available"[^>]*data-tape-right="([\d.]+)%"/)[1]);
  assert.ok(Math.abs(right - 100 * 5 / 7) < 0.01, String(right));
  const month = tapeHTML({}, [selected], selected, now, '30d', 'en', name => name.en);
  assert.ok(Math.abs(Number(month.match(/te-tape-available"[^>]*?width="([\d.]+)"/)[1]) - 338 * 2 / 30) < 0.1);
});

test('the same date as a reset still draws one, so the check above can fail', () => {
  const window = { ...grant(80), reset: now + 2 * DAY };
  window.wire = { ...window.wire, expiresAt: undefined };
  const selected = row([window]);
  assert.match(tapeHTML({}, [selected], selected, now, '7d', 'en', name => name.en), /te-tape-reset/);
  assert.match(value(deck('en'), window, selected, now, false, true), /in 2d/);
});

test('a preview on a forecast counts to the expiry from the time it shows, as it does for a reset', () => {
  // The plan runs out in 2 h 52 min (14:52); the preview reads that as 14:45, and the grant lapses at 17:07.
  const runOut = now + 172 * 60_000, lapse = now + 307 * 60_000;
  const plan = { ...grant(50), reset: now + 6 * HOUR, runOut,
    wire: { ...grant(50).wire, id: 'plan', role: 'session', durationSeconds: 18_000, poolKey: 'main', expiresAt: undefined } };
  const bonus = grant(80, lapse), kiro = row([plan, bonus]);
  const c = deck('en', { model: { now, data: { details: { resetEvents: [] } } }, rows: [{ ...kiro, account: { valueState: 'current' } }], scope: 'kiro', range: '7d',
    tapeOffset: runOut - now, tapeReadingAt: runOut, since: minutes => Math.round(minutes) + 'min' });
  assert.match(visible(value(c, bonus, kiro, now, false, true)), /Expires in 142min/);
  // Past the expiry itself there is no quota to show.
  assert.match(value({ ...c, tapeOffset: lapse - now, tapeReadingAt: lapse }, bonus, kiro, now, false, true), /te-missing/);
});

test('an ordinary window with no known reset still says so, whatever expiry its data carries', () => {
  for (const role of ['session', 'weekly', 'monthly']) {
    const ordinary = grant(80);
    ordinary.wire.role = role;
    for (const [locale, words, wrong] of [['en', 'Time unknown', /Expires/], ['zh-CN', '恢复时间未知', /到期/]]) {
      const text = visible(value(deck(locale), ordinary, row([ordinary]), now, false, true));
      assert.ok(text.includes(words), text);
      assert.doesNotMatch(text, wrong);
    }
  }
});
