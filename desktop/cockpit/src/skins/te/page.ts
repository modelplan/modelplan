// SPDX-License-Identifier: MIT
import type { Appearance } from '../../bridge.js';
import type { DeckModel } from '../../deck-model.js';
import type { CockpitRange } from '../../range.js';
import { tePageNames } from '../../strings/te/common.js';
import { brand, brandMarks } from './brand.js';
import type { TEForm } from './index.js';
import type { ModelKey, QuotaRow } from './quota.js';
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
}

export interface TEPage {
  readonly id: PageId;
  render(c: TE, v: PageContext): PageView | undefined;
  onReselect?(): void;
  onLeave?(): void;
  /** A new delivery arrived from the host. `deliveredAt` is the local day its ranges were counted on (countedDay). */
  onDelivery?(deliveredAt: number): void;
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

export const rowBrand = (c: TE, row: QuotaRow) => brand(row.row.vendorKey && Object.hasOwn(brandMarks, row.row.vendorKey) ?
  row.row.vendorKey : row.row.id, c.local(row.row.name));

export function observe(c: TE, row: QuotaRow, now: number): string {
  if (!Number.isFinite(row.observed)) return row.failed ? c.text('cannotRead') : '';
  if (row.failed) return c.text('failed') + (now - row.observed >= 86_400_000 ? c.text('yesterday') : c.shortTime(row.observed));
  if (!row.stale) return '';
  const minutes = (now - row.observed) / 60_000;
  return minutes < 60 ? c.since(minutes) + c.text('ago') : c.text('last') + c.shortTime(row.observed);
}
