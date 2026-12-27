// SPDX-License-Identifier: MIT
import { historyConsentOffer } from '../overlays/consent.js';
import type { TEPage } from '../page.js';
import { pageHeading, rowBrand } from '../page.js';
import { countedDay } from '../usage.js';
import { projectWhere } from '../../../display/where.js';
import { renderWhere } from '../where.js';

export function createWherePage(): TEPage {
  return {
    id: 'where',
    render(c, v) {
      const offer = historyConsentOffer(c, v.selected?.row.id);
      if (offer) return { top: "", lower: offer, labels: "", heading: pageHeading(c, v), showsFailed: true };
      const where = projectWhere(v.model?.data, v.rows, v.visible, v.selected, v.range, v.appearance,
        v.now, countedDay(v.model?.data.calculatedOn), c.detected);
      const view = renderWhere(where, row => rowBrand(c, row));
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
  };
}
