// SPDX-License-Identifier: MIT
import { historyConsentHTML } from '../overlays/consent.js';
import type { TEPage } from '../page.js';
import { pageHeading, rowBrand } from '../page.js';
import { pagesFor } from '../../../display/pages.js';
import { bindRowRange } from '../row-range.js';
import { keepWhereScroll, renderWhere } from '../where.js';
import { cut } from './quota-lines.js';

/** When the headline and the note on unknown accounts do not fit on one line, the note takes a line of its own at the
 * foot, in the layout the section carries for that. */
export function fitWhereHeadline(lower: HTMLElement) {
  const foot = lower.querySelector<HTMLTemplateElement>('.te-where-projects > template');
  const headline = foot?.parentElement!.querySelector(':scope > h2 > span');
  // Measuring starts any font load; a stand-in font decides nothing, and the pass after the fonts load does.
  if (!foot || !headline || !cut(headline) || document.fonts.status === 'loading') return;
  foot.parentElement!.replaceChildren(foot.content);
}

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
      const view = renderWhere(where, row => rowBrand(c, row));
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
  };
}
