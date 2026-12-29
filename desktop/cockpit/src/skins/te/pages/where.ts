// SPDX-License-Identifier: MIT
import { historyConsentOffer } from '../overlays/consent.js';
import type { TEPage } from '../page.js';
import { pageHeading, rowBrand } from '../page.js';
import { pagesFor } from '../../../display/pages.js';
import { renderWhere } from '../where.js';

export function createWherePage(): TEPage {
  return {
    id: 'where',
    render(c, v) {
      const offer = historyConsentOffer(c, v.selected?.row.id);
      if (offer) return { top: "", lower: offer, labels: "", heading: pageHeading(c, v), showsFailed: true };
      const where = pagesFor(v.model).where(v, c.detected);
      const view = renderWhere(where, row => rowBrand(c, row), new Set(v.models.map(entry => entry.model.id)));
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
  };
}
