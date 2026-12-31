// SPDX-License-Identifier: MIT
import { after, type TE } from './state.js';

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

export function animateReadings(c: TE) {
  const previousReadings = new Map(c.numbers);
  c.numbers.clear();
  if (!c.active || c.tapeOffset) return;
  for (const reading of c.top.querySelectorAll<HTMLElement>('[data-reading][data-reading-value]')) {
    const id = JSON.stringify([reading.dataset.reading, reading.dataset.readingOwner]);
    const number = reading.querySelector<HTMLElement>('[data-role=reading-number]')!;
    const next = { text: number.textContent ?? '', value: Number(reading.dataset.readingValue),
      unit: reading.dataset.readingUnit, remaining: Number(reading.dataset.remaining), reset: Number(reading.dataset.reset) };
    const previous = previousReadings.get(id);
    c.numbers.set(id, next);
    if (!previous) continue;
    const reduced = c.root.dataset.reduceMotion === 'true';
    if (next.reset > previous.reset && previous.remaining === 0 && next.remaining === 100 &&
        !reduced && c.scope === reading.dataset.readingOwner && !c.preview && !c.holdingDial &&
        c.root.dataset.tourStep === undefined) {
      [...reading.querySelectorAll('.te-bar .lit')].forEach((segment, index) =>
        segment.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 60, delay: index * 30, fill: 'backwards' }));
      const dot = c.get('te-dot'), original = dot.innerHTML;
      if (dot.textContent !== '100 FULL') {
        dot.textContent = '100 FULL';
        after(c, dot, 1000, () => { if (dot.textContent === '100 FULL') dot.innerHTML = original; });
      }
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
