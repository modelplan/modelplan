// SPDX-License-Identifier: MIT
import { historyConsentHTML } from '../overlays/consent.js';
import type { TEPage } from '../page.js';
import { bar, pageHeading, rowBrand } from '../page.js';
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
      const usage = pagesFor(v.model).usage(v, c.detected, { shortTime: c.shortTime, since: c.since });
      if (usage.offerHistory) return { top: '', lower: historyConsentHTML(usage.locale), labels: '',
        heading: pageHeading(c, v), showsFailed: true, offersHistory: true };
      const view = renderUsage(usage, row => rowBrand(c, row), bar,
        c.alerts || !!c.more || !!v.preview || !!c.lockHint);
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
  };
}
