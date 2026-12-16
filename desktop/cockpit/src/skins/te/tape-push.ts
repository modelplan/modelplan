// SPDX-License-Identifier: MIT
import { COCKPIT_RANGES, type CockpitRange } from '../../range.js';
import { tapeSpan } from './tape.js';

/**
 * D875: rest at the end of the tape, push once more, and the scale widens. No DOM here; the caller gives the clock.
 * The previewed moment is the state and its place on the tape is derived, so a new scale cannot move the moment.
 * Distances are points of hand travel, times are milliseconds.
 */
export const TAPE_PUSH = { settle: 120, push: 20, yield: 6, reverse: 2 } as const;

interface TapeEnd {
  since: number;
  /** The hand has rested here: travel counts as a push from now on. */
  rested: boolean;
  /** Travel past the end; before the rest it is overshoot and is thrown away. */
  push: number;
  back: number;
}

export interface TapeDrag {
  width: number;
  /** How far (<= 0) the hand is left of now, so that the line waits for it to come back. */
  before: number;
  end: TapeEnd | null;
}

export interface TapeState {
  range: CockpitRange;
  /** The previewed moment, ms after now; 0 = now. */
  tapeOffset: number;
  /** The range the user chose, while the tape shows a wider one for this preview only (D758). */
  tapeHome: CockpitRange | null;
  tapeDrag: TapeDrag | null;
}

const within = (value: number, high: number) => Math.min(high, Math.max(0, value));
const wider = (range: CockpitRange): CockpitRange | undefined => COCKPIT_RANGES[COCKPIT_RANGES.indexOf(range) + 1];

function widen(s: TapeState): boolean {
  const next = wider(s.range);
  if (!next) return false;
  s.tapeHome ??= s.range;
  s.range = next;
  return true;
}

const arrive = (now: number): TapeEnd => ({ since: now, rested: false, push: 0, back: 0 });

/** The press: the line goes to the pointer. `position` is 0..1 along a tape `width` points long. */
export function grab(s: TapeState, position: number, width: number, now: number) {
  s.tapeOffset = within(position, 1) * tapeSpan(s.range);
  s.tapeDrag = { width, before: 0, end: position >= 1 ? arrive(now) : null };
}

/** True once the hand has rested at the end for the settle time. */
export function rest(s: TapeState, now: number): boolean {
  const end = s.tapeDrag?.end;
  if (!end) return false;
  if (!end.rested && now - end.since >= TAPE_PUSH.settle) { end.rested = true; end.push = 0; }
  return end.rested;
}

/** One pointer movement, by distance and not by place, so it works against the edge of the display. True: the range widened. */
export function drag(s: TapeState, dx: number, now: number): boolean {
  const held = s.tapeDrag;
  if (!held) return false;
  const span = tapeSpan(s.range), point = span / held.width;
  if (!held.end) {
    const place = s.tapeOffset + (held.before + dx) * point;
    held.before = Math.min(0, place / point);
    s.tapeOffset = within(place, span);
    if (place >= span) held.end = arrive(now);
    return false;
  }
  const end = held.end;
  rest(s, now);
  if (dx < 0) {
    end.back -= dx;
    if (end.back >= TAPE_PUSH.reverse) { held.end = null; s.tapeOffset = within(span - end.back * point, span); }
    return false;
  }
  if (dx === 0) return false;
  end.back = 0;
  end.push += dx;
  if (!end.rested) {
    // A flick is still travelling: the rest starts when it has slowed down.
    if (end.push >= TAPE_PUSH.push) { end.since = now; end.push = 0; }
    return false;
  }
  end.push = Math.min(TAPE_PUSH.push, end.push);
  if (end.push < TAPE_PUSH.push || !widen(s)) return false;
  held.end = null;
  return true;
}

export function release(s: TapeState) { s.tapeDrag = null; }

/** Keys and the wheel stop at the end. Only a new press (`mayWiden`), never a repeat or momentum, goes past it. */
export function step(s: TapeState, delta: number, mayWiden: boolean): boolean {
  const span = tapeSpan(s.range);
  if (mayWiden && delta > 0 && s.tapeOffset >= span) return widen(s);
  s.tapeOffset = within(s.tapeOffset + delta, span);
  return false;
}

export function backToNow(s: TapeState) {
  s.tapeOffset = 0;
  s.tapeDrag = null;
  if (s.tapeHome) s.range = s.tapeHome;
  s.tapeHome = null;
}

/** The user's own choice on the lever wins; the moment stays if the new range still holds it. */
export function choose(s: TapeState, range: CockpitRange) {
  s.range = range;
  s.tapeHome = null;
  if (s.tapeDrag) s.tapeDrag.end = null;
  if (s.tapeOffset > tapeSpan(range)) s.tapeOffset = 0;
}

/** The clock moved on: the previewed moment is a time of day and stays. */
export function follow(s: TapeState, elapsed: number) {
  if (s.tapeOffset && !s.tapeDrag?.end) s.tapeOffset = within(s.tapeOffset - elapsed, tapeSpan(s.range));
}

/** "›": the hand rests at the end and a wider range follows. */
export const canPush = (s: TapeState) => !!s.tapeDrag?.end?.rested && !!wider(s.range);

/** The length of time the band shows: a push makes the ruler give way by up to 6 points. */
export function shownSpan(s: TapeState): number {
  const held = s.tapeDrag, span = tapeSpan(s.range);
  if (!held?.end?.rested) return span;
  return span * (1 + (held.width / (held.width - TAPE_PUSH.yield) - 1) * held.end.push / TAPE_PUSH.push);
}

/** The faint line on the lever: one fixed scale of 0..3 stops (0-24 h, 24-168 h, 168-720 h), whatever the range is. */
export function leverPosition(offset: number): number {
  let from = 0;
  for (const [index, range] of COCKPIT_RANGES.entries()) {
    const to = tapeSpan(range);
    if (offset <= to) return index + (offset - from) / (to - from);
    from = to;
  }
  return COCKPIT_RANGES.length;
}
