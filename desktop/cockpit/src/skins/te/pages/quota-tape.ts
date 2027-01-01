// SPDX-License-Identifier: MIT
import type { TE } from '../state.js';

/** The tape over a repaint of the lower half. Called before it; the parts it returns run after it, in this order. */
export function keepTape(c: TE) {
  const active = document.activeElement as HTMLElement | null;
  const focused = active?.dataset.role === 'quota-tape';
  const tapeAction = active?.closest('.te-tape-event-controls') ? active.dataset.act : undefined;
  const tapeRange = c.lower.querySelector<HTMLElement>('[data-role=quota-tape]')?.dataset.range;
  c.get('te-tape-legend').hidden = true;
  delete c.lower.dataset.tapeLegend;
  return {
    place() {
      const tape = c.lower.querySelector<HTMLElement>('[data-role=quota-tape]');
      if (tape) tape.style.setProperty('--te-tape-lanes', tape.dataset.lanes!);
      // Reserve a wide first character and an ellipsis before clipping the plan tag.
      for (const label of c.lower.querySelectorAll<HTMLElement>('[data-tape-plan]')) {
        label.style.display = 'flex';
        const [provider, plan] = label.children as HTMLCollectionOf<HTMLElement>;
        provider.style.minWidth = '2em';
        plan.style.maxWidth = 'calc(100% - 2em)';
        plan.style.flexShrink = '0';
        plan.style.whiteSpace = 'pre';
      }
      for (const marker of c.lower.querySelectorAll<HTMLElement>('[data-tape-left]')) {
        marker.style.left = marker.dataset.tapeLeft!;
        if (marker.dataset.tapeRight) marker.style.right = marker.dataset.tapeRight;
      }
    },
    refreshLegend() {
      const tape = c.lower.querySelector<HTMLElement>('[data-role=quota-tape]');
      if (tapeRange && tape && tapeRange !== tape.dataset.range) c.refreshTapeLegend?.();
    },
    focus() {
      if (tapeAction) {
        const control = c.lower.querySelector<HTMLButtonElement>(`[data-act="${tapeAction}"]:not(:disabled)`);
        (control ?? c.lower.querySelector<HTMLElement>('[data-role=quota-tape]'))?.focus({ preventScroll: true });
      } else if (focused) {
        c.lower.querySelector<HTMLElement>('[data-role=quota-tape]')?.focus({ preventScroll: true });
      }
    },
  };
}
