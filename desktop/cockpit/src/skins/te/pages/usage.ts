// SPDX-License-Identifier: MIT
import { historyConsentOffer } from '../overlays/consent.js';
import type { TEPage } from '../page.js';
import { bar, observe, pageHeading, rowBrand } from '../page.js';
import { countedDay, nextUsageDeadline, projectUsage } from '../../../display/usage.js';
import { renderUsage } from '../usage.js';

export function createUsagePage(): TEPage {
  return {
    id: 'usage',
    render(c, v) {
      const offer = historyConsentOffer(c, v.selected?.row.id);
      if (offer) return { top: "", lower: offer, labels: "", heading: pageHeading(c, v), showsFailed: true };
      const usage = projectUsage(v.model?.data, v.selected ? [v.selected] : v.rows, v.visible,
        v.selected, v.models, v.now, countedDay(v.model?.data.calculatedOn), v.range, v.appearance.locale, c.detected);
      const view = renderUsage(usage, row => rowBrand(c, row), row => observe(c, row, v.now, true), bar);
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
    nextDeadline(c) {
      return c.model?.data.history?.coverage === 'local-history' ?
        nextUsageDeadline(c.model.now, c.screenPage === 1 ? c.range : '30d') : Infinity;
    },
  };
}
