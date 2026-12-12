// SPDX-License-Identifier: MIT
import type { TEPage } from '../page.js';
import { bar, observe, pageHeading, rowBrand } from '../page.js';
import { nextUsageDeadline, usageHTML } from '../usage.js';

export function createUsagePage(): TEPage {
  let deliveredAt = 0;
  return {
    id: 'usage',
    render(c, v) {
      const view = usageHTML(v.model?.data, v.selected ? [v.selected] : [...v.rows], [...v.visible],
        v.selected, [...v.models], v.now, deliveredAt, v.range, v.appearance.locale, row => rowBrand(c, row), row => observe(c, row, v.now), bar);
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true,
        header: marker => `<span class="te-usage-header-meta"><small data-role="te-usage-header-range">${view.rangeLabel}</small>${marker}</span>` };
    },
    onDelivery(now) { deliveredAt = now; },
    nextDeadline(c) {
      return !c.glance && c.model?.data.history?.coverage === 'local-history' ?
        nextUsageDeadline(c.model.now, c.screenPage === 1 ? c.range : '30d') : Infinity;
    },
  };
}
