// SPDX-License-Identifier: MIT
import { historyConsentOffer } from '../overlays/consent.js';
import type { TEPage } from '../page.js';
import { bar, observe, pageHeading, rowBrand } from '../page.js';
import { countedDay, nextUsageDeadline, usageHTML } from '../usage.js';

export function createUsagePage(): TEPage {
  return {
    id: 'usage',
    render(c, v) {
      const offer = historyConsentOffer(c, v.selected?.row.id);
      if (offer) return { top: "", lower: offer, labels: "", heading: pageHeading(c, v), showsFailed: true };
      const view = usageHTML(v.model?.data, v.selected ? [v.selected] : [...v.rows], [...v.visible],
        v.selected, [...v.models], v.now, countedDay(v.model?.data.calculatedOn), v.range, v.appearance.locale,
        row => rowBrand(c, row), row => observe(c, row, v.now, true), bar, c.detected,
        c.alerts || c.more || !!v.preview || !!c.lockHint);
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
    nextDeadline(c) {
      return c.model?.data.history?.coverage === 'local-history' ?
        nextUsageDeadline(c.model.now, c.screenPage === 1 ? c.range : '30d') : Infinity;
    },
  };
}
