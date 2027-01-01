// SPDX-License-Identifier: MIT
import type { DisplayContext, DisplayPages } from '../../display/pages.js';
import { memberBrand, memberName, pageTitle } from '../../display/messages.js';
import { brand } from './brand.js';
import { observation, readTime } from '../../display/observation.js';
import type { QuotaRow } from './quota.js';
import type { TE } from './state.js';

export type PageId = 'quota' | 'usage' | 'where' | 'models';

/** What a page may read when it draws; the shell owns all of it. */
export interface PageContext extends DisplayContext {
  readonly model: DisplayPages | null;
  /** The effort being previewed, or null while nothing is previewed or the dial is held. */
  readonly preview: string | null;
  readonly showUsed: boolean;
  readonly firstRun: boolean;
  readonly focusedTool: boolean;
  /** The rows are the tools still waiting for consent. */
  readonly detectionList: boolean;
}

export interface PageView {
  /** A history offer leaves the upper half empty. */
  offersHistory?: boolean;
  /** The screen title when this page is open. */
  heading?: string;
  /** Attributes with the title's shorter forms, for a title that must fit; empty when it has none. */
  titleForms?: (heading: string, paged: boolean) => string;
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
  /** The page draws local history: without any it shows the Quota page's empty state, and a new day starts its numbers afresh. */
  readonly drawsHistory?: boolean;
  /** The page draws all subscriptions at once, so its title counts no rows. */
  readonly unpaged?: boolean;
  render(c: TE, v: PageContext): PageView | undefined;
  onReselect?(): void;
  onLeave?(): void;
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

/** The lower heading can disappear while the history rows stay visible. */
export function lowerCovered(c: TE, v: PageContext) {
  return c.alerts || !!c.more || !!c.keyComparison || !!v.preview || !!c.lockHint;
}

/** "<page> · <scope>": the open page's name and the selected subscription (or All). */
export const pageHeading = (c: TE, v: PageContext, scope?: string) =>
  pageTitle(v.appearance.locale, c.screenPage, v.selected, scope);

export const percent = (number: number) => Math.max(0, Math.min(100, number));

export const bar = (value: number, count = 12, needle?: number) =>
  `<span class="te-bar" aria-hidden="true">${Array.from({length: count}, (_, index) =>
    `<i class="${index < Math.round(percent(value) * count / 100) ? 'lit' : ''}${needle === index ? ' needle' : ''}"></i>`).join('')}</span>`;

export const brandID = memberBrand;
export const rowBrand = (c: TE, row: QuotaRow) => brand(brandID(row), memberName(row, c.appearance.locale));

/** Q2: when the number on screen was read. Today a time, yesterday the word, earlier the month and day (12/13). */
export function readAt(c: TE, observed: number, now: number): string {
  return readTime(c.appearance.locale, observed, now, c.shortTime);
}

export { keptAfterFailure, nothingReadable } from '../../display/events.js';

/** A row in an All list is narrow: a failed reading takes the short words there, so its time or day is not cut off. */
export function observe(c: TE, row: QuotaRow, now: number, narrow = false): string {
  return observation(c.appearance.locale, row, now, narrow, c);
}
