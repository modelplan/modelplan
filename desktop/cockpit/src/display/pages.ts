// SPDX-License-Identifier: MIT
import type { WireCockpitData } from '../../generated/wire.js';
import type { Appearance } from '../bridge.js';
import type { DetectedTool } from '../first-run-detection.js';
import { COCKPIT_RANGES, type CockpitRange } from '../range.js';
import { hasConnected, hiddenState } from '../members.js';
import { cautionItems } from '../caution.js';
import { resetAlertName } from './quota-events.js';
import { tapeInputs } from './events.js';
import { projectModelChart, projectModels, type ModelOptions } from './model-facts.js';
import { projectModelsPage, type ChartOptions } from './models-page.js';
import { publishedModelLookup, type ModelKey } from './models.js';
import type { QuotaRow } from './quota.js';
import { countedDay, projectUsage, sameLocalDay } from './usage.js';
import { observation, type ObservationFormat } from './observation.js';
import { historyConsentPending, historyWaiting, localCountUnit, localCountWindows, providerHistoryNotice, usageNumber } from './usage-data.js';
import { teUsageWords } from '../strings/te/usage.js';
import { projectWhere } from './where.js';
import { projectQuotaPage, type QuotaPage, type QuotaPageInputs } from './quota-page.js';
import { projectHomeUsage } from './home-usage.js';
import { projectReminders } from './reminders.js';
import { summarySentence, summaryText } from './messages.js';

export interface DisplayContext {
  readonly now: number;
  readonly appearance: Appearance;
  readonly range: CockpitRange;
  readonly rows: readonly QuotaRow[];
  readonly visible: readonly QuotaRow[];
  readonly selected?: QuotaRow;
  readonly models: readonly ModelKey[];
  readonly chartModels?: readonly ModelKey[];
  readonly modelKey?: ModelKey;
  readonly tapeOffset: number;
}

type Detection = readonly DetectedTool[];

/** Project only the page being drawn. Scope and preferences can change between host deliveries. */
function displayFacts(data?: WireCockpitData) {
  const deliveredAt = countedDay(data?.calculatedOn);
  return {
    deliveredAt,
    publication: () => publishedModelLookup(data?.details),
    tape: tapeInputs(data ?? {}),
    summary: data?.projection?.rowsSummary && { state: data.projection.rowsSummary.state, text: summaryText(data),
      sentence: (locale: string) => summarySentence(data, locale) },
    connected: () => !!data && hasConnected(data),
    /** P2-44: a history-only tool can have consent without a quota reader. Whether local history alone can fill Usage
     *  and Where: any range holds an unassigned record or a count. Each page decides what it shows for its own range. */
    historyOnly(rows: readonly QuotaRow[]) {
      if (data?.history?.coverage !== 'local-history' || hasConnected(data, 'quota')) return false;
      const { usage } = data.history;
      return [usage?.today, usage?.recent7d, usage?.recent30d]
        .some(window => window?.bindings?.some(binding => binding.subscriptionRef === null)) ||
        COCKPIT_RANGES.some(range => localCountWindows(data, rows, undefined, range).length);
    },
    hidden: (detected: Detection) => data && hiddenState(data, detected),
    models: (options: Omit<ModelOptions, 'currentDay'>) => projectModels(data, {
      ...options, currentDay: sameLocalDay(new Date(options.now), new Date(deliveredAt)),
    }),
    homeUsage: (rows: readonly QuotaRow[], range: CockpitRange, now: number, locale: Appearance['locale'],
      currentDay: boolean, countedAt: number) => projectHomeUsage(data, rows, range, now, locale, currentDay, countedAt),
    usage: (v: DisplayContext, detected: Detection, format?: ObservationFormat) =>
      projectUsage(data, v.selected ? [v.selected] : v.rows, v.visible,
        v.selected, v.models, v.now, deliveredAt, v.range, v.appearance.locale, detected,
        row => observation(v.appearance.locale, row, v.now, true, format)),
    where: (v: DisplayContext, detected: Detection) => projectWhere(data, v.rows, v.visible, v.selected, v.range,
      v.appearance, v.now, deliveredAt, detected, new Set(v.models.map(entry => entry.model.id))),
    chart(v: DisplayContext, range: CockpitRange, detected: Detection, options: ChartOptions = {}) {
      const waiting = historyWaiting(v.selected ? undefined : data, v.rows, v.appearance.locale, v.selected ? [] : detected);
      const chart = projectModelChart(data, v.selected ? [v.selected] : v.rows, !!v.selected,
        range, v.now, v.chartModels ?? v.models, waiting.tools);
      const providerNotice = providerHistoryNotice(data, v.selected, v.appearance.locale);
      const notice = v.models.length ? undefined : providerNotice ??
        (chart.keys.length ? undefined : waiting.notice || undefined);
      const locale = v.appearance.locale;
      const currentDay = sameLocalDay(new Date(v.now), new Date(deliveredAt));
      const retained = range !== 'today' && !currentDay && Number.isFinite(deliveredAt);
      const asOf = retained ? teUsageWords[locale].asOf.replace('{date}',
        new Date(deliveredAt).toLocaleDateString(locale, { month: 'short', day: 'numeric' })) : '';
      const counts = v.selected && (currentDay || retained) ?
        localCountWindows(data, [v.selected], v.selected, range).filter(({ source }) => source.subscriptionRef === null) : [];
      const toolUse = counts.map(({ source, window }) => [
        teUsageWords[locale].toolWide, usageNumber(window.tokens!).join('') + ' ' + localCountUnit(window.measure, locale),
        asOf,
        source.availability === 'partial' ? teUsageWords[locale].incomplete : '',
      ].filter(Boolean).join(' · ')).join(' · ');
      const offerHistory = historyConsentPending(detected, v.selected?.row.id);
      const settingsNotice = providerNotice === teUsageWords[locale].historyConsent ? providerNotice : undefined;
      return projectModelsPage(v.modelKey, { ...chart, waiting, notice, providerNotice, toolUse, offerHistory, settingsNotice }, options);
    },
    alerts(rows: readonly QuotaRow[], now: number, red: number, yellow: number | undefined, managed: boolean,
        locale: Appearance['locale'], shortTime?: (at: number) => string) {
      const visible = managed ? new Set(rows.map(row => row.id)) : null;
      const items = data ? cautionItems(data, now, red, yellow, true, (member, window) =>
        rows.find(row => row.id === member)?.windows.find(entry => entry.wire.id === window)?.runOut ?? null,
        (member, language) => resetAlertName({ rows }, member, language))
        .filter(item => item.topic !== 'advice' && (!visible || visible.has(item.member))) : [];
      return projectReminders(items, rows, now, locale, shortTime);
    },
  } as const;
}

export type DisplayFacts = ReturnType<typeof displayFacts>;

export function displayPages(data?: WireCockpitData) {
  const facts = displayFacts(data);
  return { ...facts, quotaPage: (...args: QuotaPageInputs): QuotaPage => projectQuotaPage(facts, !!data, ...args) };
}

export type DisplayPages = ReturnType<typeof displayPages>;
const empty = displayPages();

/** Standalone callers from before the page migration supply a delivery instead of a projected deck. */
export function pagesFor(model: DisplayPages | null | undefined): DisplayPages;
export function pagesFor(model: DisplayPages | { data?: WireCockpitData } | null | undefined): DisplayPages {
  if (!model) return empty;
  return 'usage' in model ? model : displayPages(model.data);
}
