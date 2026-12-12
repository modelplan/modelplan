// SPDX-License-Identifier: MIT
import { bar, observe, rowBrand } from '../page.js';
import type { TEPage } from '../page.js';
import { usageHTML } from '../usage.js';

export function createUsagePage(): TEPage {
  return {
    id: 'usage',
    render(c, v) {
      return usageHTML(v.model?.data, v.selected ? [v.selected] : [...v.rows], [...v.visible],
        v.selected, v.now, v.range, v.appearance.locale, row => rowBrand(c, row), row => observe(c, row, v.now), bar);
    },
  };
}
