// SPDX-License-Identifier: MIT
import type { Appearance } from '../../bridge.js';
import type { DeckModel } from '../../deck-model.js';
import type { CockpitRange } from '../../range.js';
import { tePageNames } from '../../strings/te/common.js';
import { teGlanceWords } from '../../strings/te/quota.js';
import { providerMarkFile } from '../../provider-marks.js';
import { brand } from './brand.js';
import type { TEForm } from './index.js';
import { lastReadFailed, type ModelKey, type QuotaRow } from './quota.js';
import type { TE } from './state.js';

export type PageId = 'quota' | 'usage' | 'where' | 'models';

/** What a page may read when it draws; the shell owns all of it. */
export interface PageContext {
  readonly model: DeckModel | null;
  readonly now: number;
  readonly appearance: Appearance;
  readonly form: TEForm;
  readonly range: CockpitRange;
  readonly rows: readonly QuotaRow[];
  readonly visible: readonly QuotaRow[];
  readonly selected?: QuotaRow;
  readonly models: readonly ModelKey[];
  readonly chartModels?: readonly ModelKey[];
  readonly modelKey?: ModelKey;
  /** The effort being previewed, or null while nothing is previewed or the dial is held. */
  readonly preview: string | null;
  readonly tapeOffset: number;
  readonly showUsed: boolean;
  readonly firstRun: boolean;
  readonly focusedTool: boolean;
}

export interface PageView {
  /** The screen title when this page is open. */
  heading?: string;
  labels: string;
  top: string;
  lower: string;
  /** The title bar's right-hand part; receives the page-bank marker ("1/2") to place. */
  header?: (marker: string) => string;
  /** The page keeps its lower area when the selected subscription failed to read. */
  showsFailed?: boolean;
  /** The page's temporary comparison takes precedence over the selected effort preview. */
  overridesEffortPreview?: boolean;
}

export interface TEPage {
  readonly id: PageId;
  render(c: TE, v: PageContext): PageView | undefined;
  onReselect?(): void;
  onLeave?(): void;
  /** The next instant this page's reading changes by itself; Infinity when it never does. */
  nextDeadline?(c: TE): number;
  clear?(): void;
  dispose?(): void;
}

/** Models keeps the 3D / flat choice to itself. */
export interface ModelsPage extends TEPage {
  readonly wireframe: boolean;
  onReselect(): void;
  onLeave(): void;
  clear(): void;
}

/** "<page> · <scope>": the open page's name and the selected subscription (or All). */
export const pageHeading = (c: TE, v: PageContext, scope?: string) =>
  tePageNames[v.appearance.locale][c.screenPage] + ' · ' + (scope ?? (v.selected ? c.local(v.selected.row.name) : c.text('all')));

export const percent = (number: number) => Math.max(0, Math.min(100, number));

export const bar = (value: number, count = 12, needle?: number) =>
  `<span class="te-bar" aria-hidden="true">${Array.from({length: count}, (_, index) =>
    `<i class="${index < Math.round(percent(value) * count / 100) ? 'lit' : ''}${needle === index ? ' needle' : ''}"></i>`).join('')}</span>`;

export const brandID = (row: QuotaRow) => row.row.vendorKey && providerMarkFile(row.row.vendorKey) ? row.row.vendorKey : row.row.id;
export const rowBrand = (c: TE, row: QuotaRow) => brand(brandID(row), c.local(row.row.name));

/** Calendar days, not 24 hours. */
function daysBefore(observed: number, now: number): number {
  const day = (at: number) => { const date = new Date(at); return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(); };
  return Math.round((day(now) - day(observed)) / 86_400_000);
}

/** Q2: when the number on screen was read. Today a time, yesterday the word, earlier the month and day (12/13). */
export function readAt(c: TE, observed: number, now: number): string {
  const days = daysBefore(observed, now);
  if (days <= 0) return c.shortTime(observed);
  if (days === 1) return c.text('yesterday');
  const date = new Date(observed);
  return (date.getMonth() + 1) + '/' + date.getDate();
}

/** #2592: a kept reading whose last read failed. Go draws it as old, so it keeps its numbers and its lane, and its status
 * says it could not be read. A failed verdict is not one: it draws no grey numbers. */
export const keptAfterFailure = (row: QuotaRow) => !row.failed && row.stale && lastReadFailed(row.account);

/** #2592, #2990: the last read of everything listed failed, so the list is no calm one and draws no conclusion from its kept
 * numbers. A row that waits for consent is read by nobody and does not count. */
export const nothingReadable = (rows: readonly QuotaRow[]) =>
  rows.some(row => !row.consent) && rows.every(row => row.consent || row.failed || keptAfterFailure(row));

/** Keep the time separate so the single Quota title can shorten only the words before it. */
export function observation(c: TE, row: QuotaRow, now: number, narrow = false) {
  if (!Number.isFinite(row.observed)) return { lead: row.failed ? c.text('cannotRead') : '', time: '' };
  if (row.failed || keptAfterFailure(row)) {
    if (!narrow) return { lead: c.text('failed'), time: readAt(c, row.observed, now) };
    const lead = c.glance ? teGlanceWords[c.appearance.locale].failedRead : c.text('failedShort');
    return { lead, time: daysBefore(row.observed, now) === 1 ? c.text('yesterdayShort') : readAt(c, row.observed, now) };
  }
  if (!row.stale) return { lead: '', time: '' };
  const minutes = (now - row.observed) / 60_000;
  return minutes < 60 ? { lead: '', time: c.since(minutes) + c.text('ago') } :
    { lead: c.text('last'), time: readAt(c, row.observed, now) };
}

/** A row in an All list is narrow: a failed reading takes the short words there, so its time or day is not cut off. */
export function observe(c: TE, row: QuotaRow, now: number, narrow = false): string {
  const { lead, time } = observation(c, row, now, narrow);
  return lead + time;
}
