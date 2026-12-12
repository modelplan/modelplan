// SPDX-License-Identifier: MIT
import type { TEPage } from '../page.js';
import { pageHeading, rowBrand } from '../page.js';
import { whereHTML } from '../where.js';

export function createWherePage(): TEPage {
  let deliveredAt = 0;
  return {
    id: 'where',
    render(c, v) {
      const view = whereHTML(v.model?.data, v.rows, v.visible, v.selected, v.range, v.appearance, v.now, deliveredAt, row => rowBrand(c, row));
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
    onDelivery(now) { deliveredAt = now; },
  };
}
