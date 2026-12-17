// SPDX-License-Identifier: MIT
import type { TEPage } from '../page.js';
import { pageHeading, rowBrand } from '../page.js';
import { countedDay } from '../usage.js';
import { whereHTML } from '../where.js';

export function createWherePage(): TEPage {
  let historyDeadline = Infinity;
  return {
    id: 'where',
    render(c, v) {
      const view = whereHTML(v.model?.data, v.rows, v.visible, v.selected, v.range, v.appearance, v.now, countedDay(v.model?.data.calculatedOn), row => rowBrand(c, row));
      historyDeadline = view.historyDeadline;
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
    nextDeadline(c) { return c.top.dataset.where === 'true' ? historyDeadline : Infinity; },
  };
}
