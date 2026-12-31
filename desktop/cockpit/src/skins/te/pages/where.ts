// SPDX-License-Identifier: MIT
import { historyConsentOffer } from '../overlays/consent.js';
import type { TEPage } from '../page.js';
import { pageHeading, rowBrand } from '../page.js';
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
      const offer = historyConsentOffer(c, v.selected?.row.id);
      if (offer) return { top: "", lower: offer, labels: "", heading: pageHeading(c, v), showsFailed: true };
      const where = pagesFor(v.model).where(v, c.detected);
      const view = renderWhere(where, row => rowBrand(c, row), new Set(v.models.map(entry => entry.model.id)));
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
  };
}
