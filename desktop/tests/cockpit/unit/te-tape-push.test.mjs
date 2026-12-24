// SPDX-License-Identifier: MIT
// D875: the state table of "rest at the end, push once more" (te-round-1215/proposal-zh.md section 1), with an injected clock.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

// The compiled page code imports the plain-JS modules that tsc does not emit; link them before loading it.
linkCompiledStudy();
const { HOUR } = await import('../../../cockpit/.tmp/compiled/src/skins/te/tape.js');
const { backToNow, canPush, choose, drag, follow, grab, leverPosition, release, rest, shownSpan, step } =
  await import('../../../cockpit/.tmp/compiled/src/skins/te/tape-push.js');

const W = 338, start = (range = 'today') => ({ range, tapeOffset: 0, tapeHome: null, tapeDrag: null });
/** A hand: move(points, ms later), in events of at most `grain` points. */
function hand(s, position = .5) {
  let now = 1000;
  grab(s, position, W, now);
  return {
    move(dx, ms, grain = Math.abs(dx) || 1) {
      const events = Math.max(1, Math.ceil(Math.abs(dx) / grain));
      let changes = 0;
      for (let i = 0; i < events; i++) { now += ms / events; changes += Number(drag(s, dx / events, now)); }
      return changes;
    },
    wait(ms) { now += ms; return rest(s, now); },
  };
}
const atEnd = (s, h) => { h.move(200, 30); h.wait(130); assert.equal(s.tapeDrag.end.rested, true); };

test('a drag is 1:1 and the line waits for a hand that went left of now', () => {
  const s = start(), h = hand(s, .5);
  h.move(W / 4, 50);
  assert.equal(s.tapeOffset, 18 * HOUR);
  h.move(-W, 50);
  assert.equal(s.tapeOffset, 0);
  h.move(W / 2, 50);
  assert.ok(Math.abs(s.tapeOffset - 6 * HOUR) < 1);
});

test('the end stops the line and the mark appears after 120 ms', () => {
  const s = start(), h = hand(s);
  h.move(200, 30);
  assert.equal(s.tapeOffset, 24 * HOUR);
  assert.equal(h.wait(119), false);
  assert.equal(canPush(s), false);
  assert.equal(h.wait(1), true);
  assert.equal(canPush(s), true);
  assert.equal(s.range, 'today');
});

test('a fast flick never changes the range, however far or long it overshoots', () => {
  for (const [distance, ms] of [[330, 40], [900, 300], [2000, 900]]) {
    const s = start(), h = hand(s, .1);
    assert.equal(h.move(distance, ms, 8), 0);
    assert.equal(s.range, 'today');
    assert.equal(s.tapeOffset, 24 * HOUR);
    h.wait(130);
    assert.equal(s.tapeDrag.end.push, 0, 'the overshoot does not count as a push');
  }
});

test('only a full 20 pt push after the rest changes the range, and the moment stays', () => {
  const s = start(), h = hand(s);
  atEnd(s, h);
  assert.equal(h.move(19.9, 80), 0);
  assert.equal(s.range, 'today');
  assert.equal(h.move(.1, 10), 1);
  assert.equal(s.range, '7d');
  assert.equal(s.tapeHome, 'today');
  assert.equal(s.tapeOffset, 24 * HOUR);
  h.move(W / 7, 40);
  assert.ok(Math.abs(s.tapeOffset - 48 * HOUR) < 1, 'the same drag goes on 1:1 in the new scale');
});

test('a slow hand that never stops also gets through', () => {
  const s = start(), h = hand(s, .95);
  assert.equal(h.move(80, 800, 1), 1);
});

test('the ruler gives way by 6 pt at most, and 2 pt back clears the push', () => {
  const s = start(), h = hand(s);
  atEnd(s, h);
  h.move(19.99, 50);
  assert.ok(Math.abs(W - s.tapeOffset / shownSpan(s) * W - 6) < .01);
  h.move(-1.9, 10);
  assert.ok(s.tapeDrag.end.push > 0);
  h.move(-.1, 10);
  assert.equal(s.tapeDrag.end, null);
  assert.equal(shownSpan(s), 24 * HOUR);
  assert.ok(Math.abs(s.tapeOffset - (1 - 2 / W) * 24 * HOUR) < 1);
});

test('the second range needs its own arrival, rest and push', () => {
  const s = start(), h = hand(s);
  atEnd(s, h);
  assert.equal(h.move(400, 60, 4), 1);
  assert.equal(s.range, '7d');
  assert.equal(s.tapeOffset, 168 * HOUR);
  h.wait(130);
  assert.equal(h.move(20, 60), 1);
  assert.equal(s.range, '30d');
  assert.equal(s.tapeHome, 'today');
  assert.equal(s.tapeOffset, 168 * HOUR);
});

test('the end of 30 days gives way but has no mark and goes nowhere', () => {
  const s = start('30d'), h = hand(s);
  atEnd(s, h);
  assert.equal(h.move(60, 90, 5), 0);
  assert.equal(canPush(s), false);
  assert.equal(s.tapeDrag.end.push, 20);
  assert.ok(shownSpan(s) > 720 * HOUR);
  assert.equal(s.range, '30d');
});

test('letting go half way springs back and stays at the end', () => {
  const s = start(), h = hand(s);
  atEnd(s, h);
  h.move(12, 50);
  release(s);
  assert.equal(shownSpan(s), 24 * HOUR);
  assert.deepEqual([s.range, s.tapeHome, s.tapeOffset], ['today', null, 24 * HOUR]);
});

test('dragging back does not narrow the range, letting go keeps it, now restores it', () => {
  const s = start(), h = hand(s);
  atEnd(s, h);
  h.move(20, 50);
  h.move(-24, 50);
  assert.equal(s.range, '7d');
  assert.ok(s.tapeOffset > 0 && s.tapeOffset < 24 * HOUR);
  assert.ok(leverPosition(s.tapeOffset) < 1, 'the faint line is back in the Today stop');
  release(s);
  assert.equal(s.range, '7d');
  backToNow(s);
  assert.deepEqual([s.range, s.tapeHome, s.tapeOffset, s.tapeDrag], ['today', null, 0, null]);
});

test('momentum and the wheel stop at the end; a key repeat never crosses, a new press does', () => {
  const s = start();
  for (let i = 0; i < 100; i++) assert.equal(step(s, HOUR, false), false);
  assert.deepEqual([s.range, s.tapeOffset], ['today', 24 * HOUR]);
  assert.equal(step(s, 4 * HOUR, true), true);
  assert.deepEqual([s.range, s.tapeOffset, s.tapeHome], ['7d', 24 * HOUR, 'today']);
  assert.equal(step(s, 200 * HOUR, true), false, 'the press that reaches the end only reaches it');
  assert.equal(s.range, '7d');
  assert.equal(step(s, 12 * HOUR, true), true);
  assert.equal(step(s, 800 * HOUR, true), false);
  assert.equal(step(s, 800 * HOUR, true), false);
  assert.equal(s.range, '30d');
});

test('the user choice on the lever wins: the moment stays if it fits, otherwise now', () => {
  const s = { ...start('30d'), tapeOffset: 100 * HOUR, tapeHome: 'today' };
  choose(s, '7d');
  assert.deepEqual([s.range, s.tapeOffset, s.tapeHome], ['7d', 100 * HOUR, null]);
  choose(s, 'today');
  assert.deepEqual([s.range, s.tapeOffset], ['today', 0]);
});

test('the previewed moment is a time of day: a later clock shortens the way to it', () => {
  const s = { ...start(), tapeOffset: 2 * HOUR };
  follow(s, HOUR / 2);
  assert.equal(s.tapeOffset, 1.5 * HOUR);
  follow(s, 5 * HOUR);
  assert.equal(s.tapeOffset, 0);
});

test('the lever is one fixed scale, so its line stands still when the range changes', () => {
  assert.deepEqual([0, 12, 24, 96, 168, 444, 720].map(hours => leverPosition(hours * HOUR)), [0, .5, 1, 1.5, 2, 2.5, 3]);
});
