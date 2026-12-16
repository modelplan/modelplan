// SPDX-License-Identifier: MIT
import { teQuotaWords } from '../../strings/te/quota.js';
import { allowsAction } from './input.js';
import { after } from './state.js';
import type { TE } from './state.js';
import { tapeSpan, tapeStep } from './tape.js';

export function resetTape(c: TE) {
  const pointer = c.tapeDrag;
  c.tapeDrag = null;
  if (pointer !== null && c.screen.hasPointerCapture(pointer)) c.screen.releasePointerCapture(pointer);
  c.tapeTimer?.cancel();
  c.tapeOffset = 0; c.tapeHover = null; c.gap = null;
  if (c.widgetTapeMinute !== null) c.actions.action('deckTape', 'now');
  c.widgetTapeMinute = null;
}

function armTapeReturn(c: TE) {
  c.tapeTimer?.cancel();
  if (c.tapeOffset) c.tapeTimer = after(c, c.screen, 4000, () => { resetTape(c); c.refresh(); });
}

export function scrub(c: TE, value: number) {
  c.tapeOffset = Math.min(tapeSpan(c.range), Math.max(0, value));
  c.tapeHover = c.tapeOffset / tapeSpan(c.range);
  const minute = c.model && c.tapeOffset ? Math.floor((c.model.now + c.tapeOffset) / 60_000) * 60_000 : null;
  if (minute !== c.widgetTapeMinute) {
    c.widgetTapeMinute = minute;
    c.actions.action('deckTape', minute === null ? 'now' : String(minute));
  }
  if (c.tapeDrag === null) armTapeReturn(c);
  c.refresh();
}

export function paintTapeCursor(c: TE) {
  const handle = c.lower.querySelector<HTMLElement>('[data-role=tape-handle]');
  if (!handle) return;
  const position = c.tapeOffset ? c.tapeOffset / tapeSpan(c.range) : c.tapeHover;
  handle.hidden = position === null;
  if (position !== null) handle.style.left = position * 100 + '%';
}

export function insideTape(c: TE, event: Event) {
  return (event.target as Element).closest<HTMLElement>('[data-role=quota-tape]');
}
export function tapePosition(c: TE, event: PointerEvent) {
  const view = c.lower.querySelector('.te-tape-overlay')?.getBoundingClientRect();
  return view ? Math.max(0, Math.min(1, (event.clientX - view.left) / view.width)) : 0;
}

export function wireTape(c: TE) {
  let tapeLearned = false;
  c.screen.addEventListener('pointerdown', event => {
    if (!allowsAction(c, 'tape') || !event.isTrusted || event.button !== 0 || !insideTape(c, event) || (event.target as Element).closest('button')) return;
    c.tapeDrag = event.pointerId;
    tapeLearned = true;
    c.tapeTimer?.cancel();
    c.screen.setPointerCapture(event.pointerId);
    scrub(c, tapePosition(c, event) * tapeSpan(c.range));
  }, { signal: c.abort.signal });
  c.screen.addEventListener('pointermove', event => {
    if (!allowsAction(c, 'tape')) return;
    if (c.tapeDrag === event.pointerId) { scrub(c, tapePosition(c, event) * tapeSpan(c.range)); return; }
    const tape = insideTape(c, event);
    c.tapeHover = tape ? tapePosition(c, event) : null;
    paintTapeCursor(c);
    const tip = c.lower.querySelector<HTMLOutputElement>('.te-tape-tip');
    if (!tip) return;
    const label = tape ? (event.target as Element).closest<HTMLElement>('[data-tip]')?.dataset.tip ||
      (tapeLearned ? '' : teQuotaWords[c.appearance.locale].dragHelp) : '';
    tip.hidden = !label;
    tip.textContent = label;
  }, { signal: c.abort.signal });
  c.screen.addEventListener('pointerleave', () => {
    c.tapeHover = null; paintTapeCursor(c);
    const tip = c.lower.querySelector<HTMLOutputElement>('.te-tape-tip');
    if (tip) tip.hidden = true;
  }, { signal: c.abort.signal });
  c.screen.addEventListener('lostpointercapture', event => {
    if (c.tapeDrag !== event.pointerId) return;
    c.tapeDrag = null;
    armTapeReturn(c);
  }, { signal: c.abort.signal });
  c.screen.addEventListener('wheel', event => {
    if (!allowsAction(c, 'tape') || !event.isTrusted || !insideTape(c, event)) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!delta) return;
    scrub(c, c.tapeOffset + Math.sign(delta) * tapeStep(c.range));
    event.preventDefault();
  }, { passive: false, signal: c.abort.signal });
}
