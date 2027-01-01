// SPDX-License-Identifier: MIT
import type { Appearance, ShellState } from '../bridge.js';
import type { DetectedTool } from '../first-run-detection.js';
import type { CockpitRange } from '../range.js';
import { teCopy } from '../strings/te/common.js';
import type { ModelKey } from './models.js';
import type { DisplayFacts } from './pages.js';
import type { QuotaRow } from './quota.js';
import { tapeEventTime, tapePlateTime, type TapeNote } from './tape.js';
import { HOUR, quotaEvents, tapeNeighbours } from './events.js';

export interface QuotaContext {
  readonly appearance: Appearance;
  readonly rows: readonly QuotaRow[];
  readonly models: readonly ModelKey[];
  readonly modelID: string;
  readonly range: CockpitRange;
  readonly tapeHome: CockpitRange | null;
  readonly tapeOffset: number;
  readonly tapeDrag: { readonly snapped?: number; readonly end: unknown } | null;
  readonly tapeZoom?: unknown;
  readonly tapeReadingAt: number | null;
  readonly scope: string;
  readonly page: number;
  readonly screenPage: number;
  readonly showUsed: boolean;
  readonly readingIndicator?: boolean;
  readonly engineBusy: boolean;
  readonly readersOffText?: ShellState['readersOffText'];
  readonly detected: readonly DetectedTool[];
  readonly managedSubscriptions: boolean;
  readonly preview: string | null;
  readonly holdingDial: boolean;
  readonly gap: { row: string; window: string } | null;
  readonly note: TapeNote | null;
  readonly local: (value: { en: string; zh: string }) => string;
  readonly shortTime: (at: number) => string;
  readonly since: (minutes: number) => string;
  readonly text: (key: keyof typeof teCopy.en) => string;
}

export interface QuotaDisplayContext extends QuotaContext {
  readonly hasDelivery: boolean;
  readonly pages: DisplayFacts;
  readonly readingOffset: number;
  readonly countdownOffset: number;
  readonly stamp: string;
  readonly plateOffset: number;
}

export function roundOffset(offset: number, range: CockpitRange) {
  const unit = range === 'today' ? HOUR / 4 : range === '7d' ? HOUR : 6 * HOUR;
  return Math.round(offset / unit) * unit;
}

export function tapeEventList(c: QuotaContext, pages: DisplayFacts, now: number) {
  const selected = c.rows.find(row => row.id === c.scope);
  return quotaEvents({ model: pages }, selected ? [selected] : c.rows, now).ordered;
}

/** D759: the reading stays on the forecast instant while the plate and countdown use the earlier quarter hour. */
export function quotaClock(c: QuotaContext, pages: DisplayFacts, now: number) {
  const readingOffset = c.tapeReadingAt == null ? 0 : Math.max(0, c.tapeReadingAt - now);
  if (!c.tapeOffset) return { readingOffset, countdownOffset: readingOffset, plateOffset: 0, stamp: '', quoted: 0 };
  const { current } = tapeNeighbours(tapeEventList(c, pages, now), now, c.tapeOffset);
  const quarter = HOUR / 4;
  const rounded = Math.floor((now + c.tapeOffset) / quarter) * quarter - now;
  const quoted = current?.kind === 'forecast' && rounded > 0 ? rounded : c.tapeOffset;
  const held = c.tapeDrag;
  const plateOffset = held && held.snapped === undefined && !held.end && !c.tapeZoom ? roundOffset(c.tapeOffset, c.range) : quoted;
  const locale = c.appearance.locale, at = now + plateOffset;
  // #2702: a date-only announcement has no clock.
  const stamp = current?.dateOnly ? tapeEventTime(locale, current.at, now, false, true).text :
    tapePlateTime(locale, at, now, c.shortTime(at));
  return { readingOffset, countdownOffset: quoted === c.tapeOffset ? readingOffset : quoted, plateOffset, stamp, quoted };
}

export function quotaContext(c: QuotaContext, pages: DisplayFacts, now: number, hasDelivery: boolean): QuotaDisplayContext {
  const { appearance, rows, models, modelID, range, tapeHome, tapeOffset, tapeReadingAt, tapeDrag, tapeZoom,
    scope, page, screenPage, showUsed, readingIndicator, engineBusy, readersOffText, detected, managedSubscriptions,
    preview, holdingDial, gap, note, local, shortTime, since, text } = c;
  return { appearance, rows, models, modelID, range, tapeHome, tapeOffset, tapeReadingAt, tapeDrag, tapeZoom,
    scope, page, screenPage, showUsed, readingIndicator, engineBusy, readersOffText, detected, managedSubscriptions,
    preview, holdingDial, gap, note, local, shortTime, since, text, pages, hasDelivery, ...quotaClock(c, pages, now) };
}
