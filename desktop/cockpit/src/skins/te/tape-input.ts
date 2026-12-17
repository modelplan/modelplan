// SPDX-License-Identifier: MIT
import { COCKPIT_RANGES } from '../../range.js';
import { teQuotaWords } from '../../strings/te/quota.js';
import { inputOwner } from './input.js';
import { after, focusElement } from './state.js';
import type { TE } from './state.js';
import { HOUR, tapeSpan, tapeStep } from './tape.js';

const RETURN_MS = 60_000;
const EDGE_SETTLE_MS = 120;
const EDGE_PUSH_PT = 20;

export function resetTape(c: TE) {
  const pointer = c.tapeDrag;
  c.tapeDrag = null;
  if (pointer !== null && c.screen.hasPointerCapture(pointer)) c.screen.releasePointerCapture(pointer);
  c.tapeTimer?.cancel();
  c.tapeTimer = undefined;
  c.tapePointer = undefined;
  if (c.tapeBaseRange !== null) c.range = c.tapeBaseRange;
  c.tapeBaseRange = null;
  c.tapeOffset = 0; c.tapeHover = null; c.gap = null;
  if (c.widgetTapeMinute !== null && c.root.dataset.tourStep === undefined) c.actions.action('deckTape', 'now');
  c.widgetTapeMinute = null;
}

export function armTapeReturn(c: TE) {
  if (!c.tapeOffset || c.tapeDrag !== null) return;
  c.tapeTimer?.cancel();
  c.tapeTimer = after(c, c.screen, RETURN_MS, () => { resetTape(c); c.refresh(); });
}

export function widenTape(c: TE) {
  const wider = COCKPIT_RANGES[COCKPIT_RANGES.indexOf(c.range) + 1];
  if (!wider) return false;
  c.tapeBaseRange ??= c.range;
  c.range = wider;
  return true;
}

export function scrub(c: TE, value: number) {
  c.tapeOffset = Math.min(tapeSpan(c.range), Math.max(0, value));
  c.tapeHover = c.tapeOffset / tapeSpan(c.range);
  if (c.tapeOffset === 0 && c.tapeDrag === null) resetTape(c);
  const minute = c.model && c.tapeOffset ? Math.floor((c.model.now + c.tapeOffset) / 60_000) * 60_000 : null;
  if (minute !== c.widgetTapeMinute && c.root.dataset.tourStep === undefined) {
    c.widgetTapeMinute = minute;
    c.actions.action('deckTape', minute === null ? 'now' : String(minute));
  }
  armTapeReturn(c);
  c.refresh();
}

export function paintTapeCursor(c: TE) {
  const pointer = c.tapePointer;
  const target = pointer ? document.elementFromPoint(pointer.x, pointer.y) : null;
  const tape = target?.closest('[data-role=quota-tape]');
  if (c.tapeDrag === null) c.tapeHover = tape && pointer ? tapePosition(c, pointer.x) : null;
  const tip = c.lower.querySelector<HTMLOutputElement>('.te-tape-tip');
  if (tip) {
    const label = tape ? target?.closest<HTMLElement>('[data-tip]')?.dataset.tip ||
      (c.tapeLearned ? '' : teQuotaWords[c.appearance.locale].dragHelp) : '';
    tip.hidden = !label;
    tip.textContent = label;
  }
  const handle = c.lower.querySelector<HTMLElement>('[data-role=tape-handle]');
  if (!handle) return;
  const position = c.tapeOffset ? c.tapeOffset / tapeSpan(c.range) : c.tapeHover;
  handle.hidden = position === null;
  if (position !== null) handle.style.left = position * 100 + '%';
}

function canUseTape(c: TE) {
  const owner = inputOwner(c);
  return c.active && owner !== 'help' && owner !== 'alerts';
}

function insideTape(event: Event) {
  return (event.target as Element).closest<HTMLElement>('[data-role=quota-tape]');
}

function tapePosition(c: TE, x: number) {
  const view = c.lower.querySelector('.te-tape-overlay')?.getBoundingClientRect();
  return view?.width ? Math.max(0, Math.min(1, (x - view.left) / view.width)) : 0;
}

function committedOffset(c: TE, width: number) {
  if (!c.model || c.tapeOffset <= 0 || c.tapeOffset >= tapeSpan(c.range)) return c.tapeOffset;
  const now = c.model.now, at = now + c.tapeOffset;
  const threshold = 12 / width * tapeSpan(c.range);
  let closest: number | undefined;
  for (const mark of c.lower.querySelectorAll('[data-tape-event]')) {
    const event = Number(mark.getAttribute('data-tape-event'));
    if (Math.abs(at - event) <= threshold && (closest === undefined || Math.abs(at - event) < Math.abs(at - closest))) closest = event;
  }
  if (closest !== undefined) return closest - now;
  const step = c.range === 'today' ? HOUR / 4 : c.range === '7d' ? HOUR : 6 * HOUR;
  const timezone = new Date(at).getTimezoneOffset() * 60_000;
  return Math.round((at - timezone) / step) * step + timezone - now;
}

export function wireTape(c: TE) {
  let drag: { x: number; width: number; scale: number; position: number; edgeSince: number;
    push: number; widenedAtPointer: boolean } | undefined;
  const signal = c.abort.signal;

  for (const type of ['pointerdown', 'keydown', 'wheel']) {
    c.root.addEventListener(type, event => { if (event.isTrusted && c.active) armTapeReturn(c); }, { capture: true, signal });
  }
  c.screen.addEventListener('pointerdown', event => {
    const tape = insideTape(event);
    const overlay = tape?.querySelector<HTMLElement>('.te-tape-overlay');
    if (!canUseTape(c) || !event.isTrusted || event.button !== 0 || c.tapeDrag !== null || !tape || !overlay ||
        !overlay.offsetWidth || !c.tour.allows(tape) || (event.target as Element).closest('button')) return;
    // Scrubbing can replace the tape before the browser's default pointer focus runs.
    event.preventDefault();
    focusElement(c, tape);
    c.tapeDrag = event.pointerId;
    c.tapeLearned = true;
    c.tapeTimer?.cancel();
    const position = tapePosition(c, event.clientX);
    drag = { x: event.clientX, width: overlay.offsetWidth, scale: overlay.getBoundingClientRect().width / overlay.offsetWidth,
      position, edgeSince: position === 1 ? performance.now() : Infinity, push: 0, widenedAtPointer: false };
    c.screen.setPointerCapture(event.pointerId);
    scrub(c, position * tapeSpan(c.range));
  }, { signal });
  c.screen.addEventListener('pointermove', event => {
    if (!canUseTape(c)) return;
    if (c.tapeDrag === event.pointerId && drag) {
      const delta = ((event.clientX - drag.x) || event.movementX) / drag.scale;
      drag.x = event.clientX;
      if (!delta) return;
      drag.widenedAtPointer = false;
      const now = performance.now();
      if (drag.position === 1 && delta > 0) {
        if (now - drag.edgeSince >= EDGE_SETTLE_MS) drag.push += delta;
        if (drag.push >= EDGE_PUSH_PT) {
          const offset = tapeSpan(c.range);
          if (widenTape(c)) {
            drag.position = offset / tapeSpan(c.range);
            drag.widenedAtPointer = true;
            scrub(c, offset);
          }
        }
        return;
      }
      drag.position = Math.min(1, Math.max(0, drag.position + delta / drag.width));
      drag.edgeSince = drag.position === 1 ? now : Infinity;
      drag.push = 0;
      scrub(c, drag.position * tapeSpan(c.range));
      return;
    }
    c.tapePointer = { x: event.clientX, y: event.clientY };
    paintTapeCursor(c);
  }, { signal });
  c.screen.addEventListener('pointerleave', () => {
    c.tapePointer = undefined;
    paintTapeCursor(c);
  }, { signal });
  c.screen.addEventListener('pointerup', event => {
    if (c.tapeDrag !== event.pointerId || !drag) return;
    const offset = drag.widenedAtPointer ? c.tapeOffset : committedOffset(c, drag.width);
    c.tapeDrag = null;
    drag = undefined;
    scrub(c, offset);
  }, { signal });
  c.screen.addEventListener('lostpointercapture', event => {
    if (c.tapeDrag !== event.pointerId) return;
    c.tapeDrag = null;
    drag = undefined;
    armTapeReturn(c);
  }, { signal });
  c.screen.addEventListener('wheel', event => {
    const tape = insideTape(event);
    if (!canUseTape(c) || !event.isTrusted || c.tapeDrag !== null || !tape || !c.tour.allows(tape)) return;
    // D755: the prototype advances on rightward horizontal or upward vertical motion.
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : -event.deltaY;
    if (!delta) return;
    scrub(c, c.tapeOffset + Math.sign(delta) * tapeStep(c.range));
    event.preventDefault();
  }, { passive: false, signal });
}
