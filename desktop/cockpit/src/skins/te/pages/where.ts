// SPDX-License-Identifier: MIT
import { historyConsentHTML } from '../overlays/consent.js';
import type { TEPage } from '../page.js';
import { pageHeading, rowBrand } from '../page.js';
import { pagesFor } from '../../../display/pages.js';
import { bindRowRange, fitWhereCounter } from '../row-range.js';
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
      if (where.offerHistory) {
        c.whereSession = undefined;
        return { top: '', lower: historyConsentHTML(where.locale), labels: '',
          heading: pageHeading(c, v), showsFailed: true, offersHistory: true };
      }
      const view = renderWhere(where, row => rowBrand(c, row), c.whereSession);
      if (!view.hasDetails) c.whereSession = undefined;
      return { ...view, heading: pageHeading(c, v, view.scopeLabel), showsFailed: true };
    },
  };
}

/** Retry at full length when the final font arrives. Only the display model supplies the shorter forms. */
function fitShortForms(parent: HTMLElement) {
  const nodes = parent.querySelectorAll<HTMLElement>('.te-where-status [data-short], .te-where-details [data-short]');
  for (const node of nodes) {
    node.dataset.full ??= node.textContent ?? '';
    node.textContent = node.dataset.full;
  }
  const long = [...nodes].filter(node => node.scrollWidth > node.clientWidth);
  for (const node of long) node.textContent = node.dataset.short!;
}

export function fitWhereTop(top: HTMLElement) {
  if (top.dataset.where !== 'true') return;
  fitShortForms(top);
  fitWhereCounter(top);
}

export function fitWhereLower(lower: HTMLElement) {
  fitShortForms(lower);
  const details = lower.querySelector<HTMLElement>('.te-where-details');
  if (details) details.toggleAttribute('data-wrapped', details.querySelector('h2')!.offsetHeight > 20);
  const header = lower.querySelector<HTMLElement>('.te-where-projects h2');
  if (header) {
    header.removeAttribute('data-wrapped');
    const datedNote = header.querySelector('[data-role=te-where-retained]') && header.querySelector('[data-role=te-where-account]');
    if (datedNote || header.scrollWidth > header.clientWidth) header.setAttribute('data-wrapped', '');
  }
}
