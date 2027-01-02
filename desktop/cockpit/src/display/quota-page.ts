// SPDX-License-Identifier: MIT
import { foundTools } from '../first-run-guide.js';
import { teFirstRunWords } from '../strings/te/first-run.js';
import { teCommonWords, tePageNames } from '../strings/te/common.js';
import { PAGE_SIZE, monthlyOnly, planWide, type QuotaRow } from './quota.js';
import { projectQuotaRows, quotaLabels, quotaPlan } from './quota-rows.js';
import { projectConclusion } from './quota-conclusion.js';
import { teEdgeWords } from '../strings/te/quota.js';
import { quotaContext, type QuotaContext } from './quota-context.js';
import type { DisplayFacts } from './pages.js';
import { pendingTools } from './quota-consent.js';
import type { TapeView } from './tape.js';

export interface QuotaPageContext {
  readonly selected?: QuotaRow;
  readonly visible: readonly QuotaRow[];
  readonly now: number;
  readonly detectionList: boolean;
  readonly firstRun: boolean;
  readonly focusedTool: boolean;
}

export function quotaSelection(c: QuotaContext, pages: DisplayFacts, selected?: QuotaRow, managed = false) {
  const pending = pendingTools(c);
  const focusedTool = pending.find(tool => c.scope === 'consent:' + tool.id);
  const managedWaiting = !c.engineBusy && !c.readersOff && pages.summary?.state !== 'readers_off';
  // Hidden subscriptions are connected, so a page they leave without a column is not a first run.
  const detectionList = (!c.managedSubscriptions || managedWaiting) && pending.length > 0 && c.rows.every(row => row.consent) &&
    !(!c.rows.length && pages.hidden(c.detected));
  const resetScope = managed && !selected && !focusedTool;
  const firstRun = (resetScope || c.scope === 'all') && detectionList;
  return { pending, focusedTool, detectionList, firstRun, resetScope,
    exhausted: selected?.windows.some(window => planWide(window) && window.remaining === 0),
    consent: !!selected?.consent || firstRun || !resetScope && c.scope.startsWith('consent:') };
}

export type QuotaPageInputs = [input: QuotaContext, page: QuotaPageContext, view: () => TapeView];

export function projectQuotaPage(pages: DisplayFacts, hasDelivery: boolean, input: QuotaContext, v: QuotaPageContext, view: () => TapeView) {
  const c = quotaContext(input, pages, v.now, hasDelivery);
  const { selected, visible, now } = v;
  const pageName = tePageNames[c.appearance.locale][0];
  const named = selected ? c.local(selected.row.name) : '';
  const title = selected ? c.text('quotaPrefix') + named :
    !c.rows.length ? pageName : !v.detectionList && c.rows.length > PAGE_SIZE ?
      c.text('quotaAllCount').replace('{n}', String(c.rows.length)) : c.text('quotaAll');
  const stamp = c.screenPage === 0 && !v.firstRun && !v.focusedTool && c.rows.length ? c.stamp : '';
  const heading = stamp ? title + ' · ' + stamp : title;
  const busy = selected && c.readingIndicator ? teEdgeWords[c.appearance.locale].busy : '';
  const plan = selected ? quotaPlan(c, selected, now) : '';
  return {
    heading, named, busy, plan,
    forms: (heading: string, paged: boolean) => !stamp ? [] : [heading, ...(named ? [named + ' · ' + stamp] :
      [...(paged ? [c.text('quotaAll') + ' · ' + stamp] : []), pageName + ' · ' + stamp, stamp])],
    labels: c.rows.length && !selected && !v.firstRun && !v.focusedTool ? quotaLabels(c, visible) : undefined,
    get rows() { return projectQuotaRows(c, selected, visible, now); },
    get conclusion() { return projectConclusion(c, selected, [...visible], now, v.firstRun, view()); },
  };
}

export type QuotaPage = ReturnType<typeof projectQuotaPage>;

export function monthlyScope(c: QuotaContext) {
  if (c.screenPage !== 0) return undefined;
  const selected = c.rows.find(row => row.id === c.scope);
  if (selected) return monthlyOnly(selected) ? selected.id : undefined;
  return c.scope === 'all' && c.rows.length && c.rows.every(monthlyOnly) ? 'all' : undefined;
}

export const canPreview = (c: QuotaContext) => c.rows.some(row => !row.failed && !row.consent &&
  (row.windows.some(window => window.remaining !== null || window.wire.usedCredits != null) || typeof row.account?.credits?.balance === 'number'));

export const keyExhausted = (row: QuotaRow | undefined) => !!row && (row.failed || row.display.state === 'used_up');

export function fullRefill(selected: QuotaRow, reading: string | undefined, remaining: number) {
  const restarted = selected.windows.find(window => selected.id + ':' + window.wire.id === reading);
  return remaining === 100 && !!restarted && planWide(restarted);
}

export function quotaEmpty(c: QuotaContext & { detectedIdle: boolean; detectedReading: boolean }) {
  const locale = c.appearance.locale, words = teFirstRunWords[locale];
  const found = foundTools(c.detected ?? []);
  // #2030: only a finished detection can prove that no supported tool was found.
  if (!found.length && c.detectedIdle && c.detected.length) return { kind: 'none', locale } as const;
  const title = c.detectedReading ? words.emptyUnread : teEdgeWords[locale].noSubscriptions;
  if (!found.length) return { kind: 'empty', title, lead: c.detectedReading ? '' : teEdgeWords[locale].empty,
    button: teCommonWords[locale].subscriptions } as const;
  return { kind: 'found', title, lead: words.emptyFound.replace('{names}', () => found.map(tool => tool.name).join(words.toolSeparator)),
    tools: found.slice(0, 2).map(tool => ({ id: tool.id, text: words.emptyConnect.replace('{name}', () => tool.name) })),
    other: words.emptyOther, manage: words.emptyManage, doctor: words.emptyDoctor } as const;
}
