// SPDX-License-Identifier: MIT
// Standalone page callers supply a delivery and drawing callbacks together. Keep
// their signatures here so the same renderer can also draw a mounted Deck page.
import { projectUsage, type UsagePageModel } from './usage.js';
import { projectWhere, type WherePageModel } from './where.js';
import type { QuotaRow } from './quota.js';

type Usage = Parameters<typeof projectUsage>;
type Where = Parameters<typeof projectWhere>;
type RowLabel = (row: QuotaRow) => string;
type Bar = (value: number) => string;

export function standaloneUsage<T>(draw: (view: UsagePageModel, brand: RowLabel, observe: RowLabel, bar: Bar) => T) {
  return (data: Usage[0], rows: Usage[1], visible: Usage[2], selected: Usage[3], keys: Usage[4],
    instant: number, deliveredAt: number, range: Usage[7], locale: Usage[8], brand: RowLabel, observe: RowLabel,
    shareBar: Bar, detected: Usage[9] = []) =>
    draw(projectUsage(data, rows, visible, selected, keys, instant, deliveredAt, range, locale, detected), brand, observe, shareBar);
}

export function standaloneWhere<T>(draw: (view: WherePageModel, brand: RowLabel, modelIDs: ReadonlySet<string>) => T) {
  return (data: Where[0], rows: Where[1], visible: Where[2], selected: Where[3], range: Where[4],
    appearance: Where[5], now: number, deliveredAt: number, brand: RowLabel, detected: Where[8] = [],
    modelIDs: ReadonlySet<string> = new Set()) =>
    draw(projectWhere(data, rows, visible, selected, range, appearance, now, deliveredAt, detected), brand, modelIDs);
}
