// SPDX-License-Identifier: MIT
import { historyConsentHTML } from '../overlays/consent.js';
import type { TEPage } from '../page.js';
import { lowerCovered, pageHeading, rowBrand } from '../page.js';
import { pagesFor } from '../../../display/pages.js';
import { bindRowRange } from '../row-range.js';
import { keepWhereScroll, renderWhere } from '../where.js';

/** The session list over a repaint: its place and focus, then the range of rows in view. */
export function keepSessions(top: HTMLElement) {
  const restoreWhereScroll = keepWhereScroll(top);
  return () => {
    restoreWhereScroll();
    const sessions = top.querySelector<HTMLElement>('.te-where-sessions');
    if (sessions) bindRowRange(top, sessions, 'te-where');
  };
}

export function createWherePage(): TEPage {
  return {
    id: 'where',
    drawsHistory: true,
    render(c, v) {
      const where = pagesFor(v.model).where(v, c.detected);
      if (where.offerHistory) return { top: '', lower: historyConsentHTML(where.locale), labels: '',
        heading: pageHeading(c, v), showsFailed: true, offersHistory: true };
      const view = renderWhere(where, row => rowBrand(c, row), lowerCovered(c, v));
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
  };
}
