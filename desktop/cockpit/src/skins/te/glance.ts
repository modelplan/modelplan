// SPDX-License-Identifier: MIT
import { teShortWindow } from '../../strings/te/quota.js';
import { icon } from './controls.js';
import { value } from './pages/quota.js';
import { limiting, planWide } from './quota.js';
import type { QuotaRow, QuotaWindow } from './quota.js';
import type { TE } from './state.js';
import { escapeHTML as html } from './tape.js';

/** Glance's window column (prototype compactSVG): 5h / 7d / 30d, 5时 / 周 / 30天; never truncated. */
export function shortWindow(c: TE, window: QuotaWindow): string {
  return teShortWindow(c.appearance.locale, window.wire.durationSeconds) ?? c.local(window.wire.label);
}

export function paintExpand(c: TE) {
  const expand = c.get('te-expand');
  expand.innerHTML = icon(c.offersDeck ? 7 : 8) + c.text(c.offersDeck ? 'toDeck' : 'expand');
  expand.setAttribute('aria-label', c.offersDeck ? c.text('toDeck') + ' (⌘↩)' : c.text('expandLabel'));
}

/** Spec 1.3 / prototype compactSVG: one line per subscription, its tightest window only. */
export function glanceRowHTML(c: TE, row: QuotaRow, summary: string, readingClass: string, now: number) {
  // Glance (Codex review #1716): its one reading comes from all plan-wide windows, not the Deck's lossy column slots,
  // so a model-scoped window never stands in for the plan. A full window is never the limiting one; then the first
  // plan-wide window with a reading is shown.
  const planWindows = row.windows.filter(planWide);
  const shown = limiting(planWindows) ?? planWindows.find(window => window.remaining !== null) ?? planWindows[0];
  // Spec 1.3 / prototype compactSVG: one line per subscription, its tightest window only.
  return `<div role="row" class="${readingClass} te-glance-row">${summary}
          <small class="te-window-name">${shown ? html(shortWindow(c, shown)) : ''}</small>
          ${value(c, shown, row, now, false, true)}</div>`;
}
