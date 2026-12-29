// SPDX-License-Identifier: MIT
import { historyConsentOffer } from '../overlays/consent.js';
import type { TEPage } from '../page.js';
import { pageHeading, rowBrand } from '../page.js';
import { countedDay } from '../usage.js';
import { whereHTML } from '../where.js';

export function createWherePage(): TEPage {
  return {
    id: 'where',
    render(c, v) {
      const offer = historyConsentOffer(c, v.selected?.row.id);
      if (offer) return { top: "", lower: offer, labels: "", heading: pageHeading(c, v), showsFailed: true };
      const view = whereHTML(v.model?.data, v.rows, v.visible, v.selected, v.range, v.appearance, v.now, countedDay(v.model?.data.calculatedOn),
        row => rowBrand(c, row), c.detected, new Set(v.models.map(entry => entry.model.id)));
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
  };
}
