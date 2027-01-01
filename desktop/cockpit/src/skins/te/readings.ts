// SPDX-License-Identifier: MIT
import { memberName } from '../../display/messages.js';
import { canPlayRefill, showFull } from './controls.js';
import { planWide, type QuotaRow } from '../../display/quota.js';
import type { TE } from './state.js';

/** The same row may stay visible while what its number says changes: then no number moves from the old reading. */
export function changeReadingContext(c: TE, readingContext: string) {
  if (c.readingContext === readingContext) return false;
  c.numbers.clear();
  c.readingContext = readingContext;
  for (const number of c.top.querySelectorAll('[data-role=reading-number]')) {
    number.getAnimations().forEach(animation => animation.cancel());
  }
  return true;
}

export function animateReadings(c: TE, selected: QuotaRow | undefined, canShowFull: boolean) {
  const previousReadings = new Map(c.numbers);
  c.numbers.clear();
  if (!c.active || c.tapeOffset) return;
  for (const reading of c.top.querySelectorAll<HTMLElement>('[data-reading][data-reading-value]')) {
    const id = JSON.stringify([reading.dataset.reading, reading.dataset.readingOwner]);
    const number = reading.querySelector<HTMLElement>('[data-role=reading-number]')!;
    const segments = reading.querySelectorAll('.te-bar .lit');
    const next = { text: number.textContent ?? '', value: Number(reading.dataset.readingValue), lit: segments.length,
      unit: reading.dataset.readingUnit, remaining: Number(reading.dataset.remaining), reset: Number(reading.dataset.reset) };
    const previous = previousReadings.get(id);
    c.numbers.set(id, next);
    if (!previous) continue;
    const reduced = c.root.dataset.reduceMotion === 'true';
    if (next.reset > previous.reset && next.remaining > previous.remaining &&
        selected && selected.id === reading.dataset.readingOwner && canPlayRefill(c)) {
      [...segments].slice(previous.lit).forEach((segment, index) =>
        segment.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 60, delay: index * 30, fill: 'backwards' }));
      // Only a plan-wide window speaks for the whole subscription; a side window lights its new cells alone.
      const restarted = selected.windows.find(window => selected.id + ':' + window.wire.id === reading.dataset.reading);
      if (next.remaining === 100 && canShowFull && restarted && planWide(restarted)) showFull(c, memberName(selected, c.appearance.locale));
    }
    if (next.unit === undefined || previous.unit !== next.unit || previous.text === next.text ||
        previous.value === next.value || !Object.is(previous.reset, next.reset)) continue;
    const offset = next.value > previous.value ? 6 : -6;
    number.animate(reduced ? [{ opacity: 0 }, { opacity: 1 }] : [
      { transform: `translateY(${offset}px)`, opacity: 0 },
      { transform: 'translateY(0)', opacity: 1 },
    ], { duration: 150, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
}
