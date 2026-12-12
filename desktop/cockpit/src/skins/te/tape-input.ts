// SPDX-License-Identifier: MIT
import { teQuotaWords } from '../../strings/te/quota.js';
import { after } from './state.js';
import type { TE } from './state.js';
import { tapeSpan, tapeStep } from './tape.js';

export function resetTape(c: TE) {
  c.tapeTimer?.cancel();
  c.tapeOffset = 0; c.tapeHover = null; c.gap = null;
}

export function scrub(c: TE, value: number) {
  c.tapeOffset = Math.min(tapeSpan(c.range), Math.max(0, value));
  c.tapeHover = c.tapeOffset / tapeSpan(c.range);
  c.tapeTimer?.cancel();
  c.tapeTimer = after(c, c.screen, 4000, () => { resetTape(c); c.refresh(); });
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
  let tapeDrag: number | null = null;
  let tapeLearned = false;
  c.screen.addEventListener('pointerdown', event => {
    if (!c.active || !event.isTrusted || event.button !== 0 || !insideTape(c, event) || (event.target as Element).closest('button')) return;
    tapeDrag = event.pointerId;
    tapeLearned = true;
    c.screen.setPointerCapture(event.pointerId);
    scrub(c, tapePosition(c, event) * tapeSpan(c.range));
  }, { signal: c.abort.signal });
  c.screen.addEventListener('pointermove', event => {
    if (tapeDrag === event.pointerId) { scrub(c, tapePosition(c, event) * tapeSpan(c.range)); return; }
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
  c.screen.addEventListener('lostpointercapture', () => { tapeDrag = null; }, { signal: c.abort.signal });
  c.screen.addEventListener('wheel', event => {
    if (!c.active || !event.isTrusted || !insideTape(c, event)) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!delta) return;
    scrub(c, c.tapeOffset + Math.sign(delta) * tapeStep(c.range));
    event.preventDefault();
  }, { passive: false, signal: c.abort.signal });
}
