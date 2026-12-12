// SPDX-License-Identifier: MIT
import type { TEPage } from '../page.js';
import { whereHTML } from '../where.js';

export function createWherePage(): TEPage {
  return {
    id: 'where',
    render(_c, v) {
      return whereHTML(v.model?.data, [...v.rows], v.selected, v.range, v.appearance, v.now);
    },
  };
}
