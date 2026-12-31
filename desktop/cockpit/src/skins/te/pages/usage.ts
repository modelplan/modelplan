// SPDX-License-Identifier: MIT
import { historyConsentOffer } from '../overlays/consent.js';
import type { TEPage } from '../page.js';
import { bar, observe, pageHeading, rowBrand } from '../page.js';
import { nextUsageDeadline } from '../../../display/usage.js';
import { pagesFor } from '../../../display/pages.js';
import { renderUsage } from '../usage.js';

/** Give the chart's columns their heights after a repaint of the lower half. */
export function placeUsageColumns(lower: HTMLElement) {
  for (const column of lower.querySelectorAll<HTMLElement>('[data-role=te-usage-bar]')) {
    column.parentElement!.style.setProperty('--te-bar-height', column.dataset.height! + 'px');
  }
  for (const column of lower.querySelectorAll<HTMLElement>('[data-role=te-usage-unconfirmed]')) {
    column.parentElement!.style.setProperty('--te-grey-height', column.dataset.height! + 'px');
  }
}

export function createUsagePage(): TEPage {
  return {
    id: 'usage',
    drawsHistory: true,
    render(c, v) {
      const offer = historyConsentOffer(c, v.selected?.row.id);
      if (offer) return { top: "", lower: offer, labels: "", heading: pageHeading(c, v), showsFailed: true };
      const usage = pagesFor(v.model).usage(v, c.detected);
      const view = renderUsage(usage, row => rowBrand(c, row), row => observe(c, row, v.now, true), bar,
        c.alerts || !!c.more || !!v.preview || !!c.lockHint);
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
    nextDeadline(c) {
      return c.model?.localHistory ?
        nextUsageDeadline(c.model.now, c.screenPage === 1 ? c.range : '30d') : Infinity;
    },
  };
}
