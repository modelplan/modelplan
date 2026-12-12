// SPDX-License-Identifier: MIT
import type { TEPage } from '../page.js';
import { pageHeading, rowBrand } from '../page.js';
import { whereHTML } from '../where.js';

export function createWherePage(): TEPage {
  let deliveredAt = 0;
  return {
    id: 'where',
    onDelivery(now) { deliveredAt = now; },
    render(c, v) {
      return { ...whereHTML(v.model?.data, [...v.rows], v.selected, v.range, v.appearance, v.now, deliveredAt, row => rowBrand(c, row)),
        heading: pageHeading(c, v), showsFailed: true };
    },
  };
}
