// SPDX-License-Identifier: MIT
// Draw individual parts with the same projection as the mounted page.
import { pagesFor } from '../../cockpit/.tmp/compiled/src/display/pages.js';
import { quotaContext } from '../../cockpit/.tmp/compiled/src/display/quota-context.js';
import { projectConclusion } from '../../cockpit/.tmp/compiled/src/display/quota-conclusion.js';
import { projectQuotaRows, projectWindow, projectValue, quotaPace as pace } from '../../cockpit/.tmp/compiled/src/display/quota-rows.js';
import { projectUsageLines } from '../../cockpit/.tmp/compiled/src/display/quota-usage.js';
import { readingHTML, renderConclusion, rowsHTML, windowRow as drawWindow } from '../../cockpit/.tmp/compiled/src/skins/te/pages/quota.js';
import { usageColumn, usageDetail } from '../../cockpit/.tmp/compiled/src/skins/te/quota-home-usage.js';
import { quotaScale } from '../../cockpit/.tmp/compiled/src/skins/te/tape-input.js';

const context = (c, now) => quotaContext(c, pagesFor(c.model), now, !!c.model);

export const quotaPace = (c, window, row, now) => pace(context(c, now), window, row, now);
export const value = (c, window, row, now, ...args) => readingHTML(projectValue(context(c, now), window, row, now, ...args));
export const windowRow = (c, window, row, now) => drawWindow(projectWindow(context(c, now), window, row, now, true));
export const quotaRowsHTML = (c, selected, visible, now, currentDay, countedAt = NaN) =>
  rowsHTML(projectQuotaRows(context(c, now), selected, visible, now, currentDay, countedAt));
export const conclusions = (c, selected, visible, now, waiting) =>
  renderConclusion(c, projectConclusion(context(c, now), selected, visible, now, waiting, quotaScale(c)));

export function renderHomeUsage(c, currentDay, countedAt, now = countedAt) {
  const lines = projectUsageLines(context(c, now), currentDay, countedAt, now);
  return { column: row => usageColumn(lines.column(row)), detailRows: row => lines.detailRows(row).map(usageDetail) };
}
