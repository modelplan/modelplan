// SPDX-License-Identifier: MIT
import { observedModelName, shortModelName } from '../../shared/runtime/model-display.js';
import { providerCatalogue } from '../../generated/providers.js';
import type { WireCockpitData, WireCockpitUsageProject, WireCockpitUsageSession } from '../../generated/wire.js';
import type { Appearance } from '../bridge.js';
import type { CockpitRange } from '../range.js';
import { sessionTool } from '../session-binding.js';
import { historyRunningUntil } from '../session-activity.js';
import { teDuration, teRangeNames } from '../strings/te/common.js';
import { joinSentences, teWhereWords, unconfirmedReason } from '../strings/te/where.js';
import {
  whereListedUnknownSessions, whereQuotaUnaffected, whereUnknownRecords, whereUnknownRecordsSentence, whereUnknownSessions, whereUnknownSessionsAtLeast,
  whereUnknownSessionsSentence,
} from '../../generated/catalogue.js';
import { PAGE_SIZE, type QuotaRow } from './quota.js';
import { publishedModelLookup } from './models.js';
import { planLabel, retainedDate } from './messages.js';
import { sameLocalDay } from './usage.js';
import { currentReading, historyConsentPending, historyWaiting, localCountWindows, providerHistoryNotice, usageModelRows, usageSourceBindings, usageSourceName } from './usage-data.js';

const zcodeHistorySource = providerCatalogue.providers.find(provider =>
  provider.consentScopes.some(scope => scope === 'zai.local_history'))?.historySources[0];

const largest = (a: { tokens: number }, b: { tokens: number }) => b.tokens - a.tokens;
const windowKey = { today: 'today', '7d': 'recent7d', '30d': 'recent30d' } as const;
// The wire bounds the pre-cap scope metadata independently of the session rows.
const projectScopeCap = 128;

export type WherePageModel = ReturnType<typeof projectWhere>;

export function projectWhere(data: WireCockpitData | undefined, rows: readonly QuotaRow[], visible: readonly QuotaRow[],
  selected: QuotaRow | undefined, range: CockpitRange, appearance: Pick<Appearance, 'locale' | 'showProjectNames'>,
  now: number, deliveredAt: number, detected: Parameters<typeof historyWaiting>[3] = [], modelIDs: ReadonlySet<string> = new Set()) {
  const words = teWhereWords[appearance.locale];
  const pagedAll = !selected && rows.length > PAGE_SIZE;
  const visibleRefs = new Set(visible.map(row => row.id));
  const history = data?.history;
  // The day the engine counted on, not the day the reply arrived; NaN when the engine did not say.
  const counted = sameLocalDay(new Date(now), new Date(deliveredAt));
  const currentDay = range !== 'today' || counted;
  // Longer ranges stay after local midnight, under the day they were counted on, as on Usage. Without that day, none show.
  const retained = range !== 'today' && !counted && Number.isFinite(deliveredAt);
  const dated = counted || retained;
  // Why the selected tool has no local history; it replaces the lists' "nothing recorded" sentences.
  const historyNotice = providerHistoryNotice(data, selected, appearance.locale);
  // Q20: after local midnight today's lists are empty at once and say so, until a new delivery brings today's records.
  // Counts follow the same day rule as the records: none without a known day.
  const localCounts = dated && localCountWindows(data, rows, selected, range).length > 0;
  const emptyToday = range === 'today' && (!currentDay || !rows.length && !localCounts);
  const noRecords = historyNotice ?? (emptyToday ? words.noToday : localCounts ? words.localUnattributed : words.noSessions);
  const usage = dated && history?.coverage === 'local-history' && history.usage?.measure === 'total-tokens' ?
    history.usage[windowKey[range]] : null;
  const admitted = new Set(data?.subscriptions.map(subscription => subscription.subscriptionRef));
  const members = new Map(rows.filter(row => !row.consent && row.account?.subscriptionRef === row.id && admitted.has(row.id))
    .map(row => [row.id, row]));
  const labels = publishedModelLookup(data?.details);
  const belongs = (ref: string | null) => ref === null ? !selected && !!usage?.bindings : members.has(ref) && (!selected || selected.id === ref);
  const projectName = (kind: WireCockpitUsageProject['kind'], label: string | null, hidden: boolean) => {
    if (kind === 'independent') return words.independent;
    if (kind === 'home') return words.home;
    if (kind === 'none') return words.noProject;
    return appearance.showProjectNames && label ? label : hidden || !appearance.showProjectNames ? words.hidden : words.unnamed;
  };
  const groupingKey = (session: WireCockpitUsageSession) => session.projectRef ?? 'kind:' + session.projectKind;
  const recent = new Map((data?.details?.sessions ?? []).map(session => [session.sessionRef, session]));
  const isRunning = (session: WireCockpitUsageSession) => {
    const local = recent.get(session.sessionRef);
    return local?.subscriptionRef === session.subscriptionRef ? local.state === 'running' :
      historyRunningUntil(session, now) !== null;
  };
  // Running sessions first, then by most recent activity; token count does not order sessions (#2050).
  const sessionList = (usage?.sessions ?? []).filter(session => belongs(session.subscriptionRef) && session.tokens.total > 0)
    .sort((a, b) => Number(isRunning(b)) - Number(isRunning(a)) || Date.parse(b.lastObservedAt) - Date.parse(a.lastObservedAt));
  // As on Usage, records without an account go by the selected tool alone, with or without a confirmed subscription.
  const unbound = usage?.bindings?.filter(binding => binding.subscriptionRef === null &&
    (!selected || sessionTool(binding.source) === selected.row.id)) ?? [];
  const unconfirmed = selected && unbound.length ?
    (usage?.sessions ?? []).filter(session => session.subscriptionRef === null && session.tokens.total > 0 &&
      sessionTool(session.source) === selected.row.id)
      .sort((a, b) => Number(isRunning(b)) - Number(isRunning(a)) || Date.parse(b.lastObservedAt) - Date.parse(a.lastObservedAt)) : [];
  const subscriptionProjects = usage?.subscriptionProjects;
  const selection = selected && members.has(selected.id) ? subscriptionProjects?.find(scope => scope.subscriptionRef === selected.id) : undefined;
  // A truncated list cannot assert a measured zero for a scope outside the list.
  const scopedRanking = selected && (selection || !usage?.otherSubscriptionProjects) ? subscriptionProjects : undefined;
  const legacyCapped = !!selected && !scopedRanking && !!usage?.otherSessions.count;
  const covered = (project: WireCockpitUsageProject) => project.subscriptionRefs.length > 0 &&
    project.subscriptionRefs.every(belongs) && !selected;
  const projectRows = new Map((usage?.projects ?? []).filter(project => covered(project) && project.tokens.total > 0)
    .map(project => {
      const minutes = Math.floor((Date.parse(project.lastObservedAt) - Date.parse(project.firstObservedAt)) / 60_000);
      const span = minutes >= 0 ? teDuration(appearance.locale, minutes) : '';
      return [project.ref, { kind: project.kind, name: projectName(project.kind, project.label, false), tokens: project.tokens.total, sessions: project.sessions, span }];
    }));
  const partial = !scopedRanking && (!!selected || sessionList.some(session => !projectRows.has(groupingKey(session))));
  const scoped = new Map<string, { kind: WireCockpitUsageSession['projectKind']; name: string; tokens: number; sessions: number; lastObservedAt: number; span?: string }>();
  for (const session of partial ? sessionList : []) {
    const key = groupingKey(session);
    const lastObservedAt = Date.parse(session.lastObservedAt);
    const entry = scoped.get(key) ?? {
      kind: session.projectKind, name: projectName(session.projectKind, session.projectLabel, session.projectState === 'hidden'), tokens: 0, sessions: 0,
      lastObservedAt,
    };
    entry.tokens += session.tokens.total;
    entry.sessions++;
    entry.lastObservedAt = Math.max(entry.lastObservedAt, lastObservedAt);
    scoped.set(key, entry);
  }
  const listedBySubscription = new Map<string, number>();
  let active = 0;
  const count = (n: number) => (n === 1 ? words.oneSession : words.count).replace('{n}', String(n));
  const duration = (at: string, running: boolean) => {
    const minutes = Math.floor((now - Date.parse(at)) / 60_000);
    if (running && appearance.locale === 'en' && minutes >= 0 && minutes < 60) return minutes + ' min';
    if (!Number.isFinite(minutes) || minutes < 0) return '';
    const span = teDuration(appearance.locale, minutes);
    return running ? span : words.elapsed(minutes, span);
  };
  const modelNames = sessionList.map(session => session.model ? labels.get(session.model)?.name ?? '' : '');
  const projectSession = (session: WireCockpitUsageSession) => {
    const row = members.get(session.subscriptionRef ?? '');
    const running = isRunning(session);
    if (running && (!selected || row)) active++;
    if (row && !selected && !visibleRefs.has(row.id)) return undefined;
    if (row) listedBySubscription.set(row.id, (listedBySubscription.get(row.id) ?? 0) + 1);
    const toolRow = row ?? selected;
    const name = toolRow?.row.name ?? providerCatalogue.providers.find(provider => provider.id === sessionTool(session.source));
    const tool = toolRow || rows.length ? (appearance.locale === 'en' ? name?.en : name?.zh) ?? session.source :
      usageSourceName(data, sessionTool(session.source) ?? session.source, appearance.locale);
    const title = appearance.showProjectNames && session.title ? session.title :
      projectName(session.projectKind, session.projectLabel, session.projectState === 'hidden');
    const elapsed = duration(running ? session.firstObservedAt : session.lastObservedAt, running);
    const published = session.model && labels.get(session.model);
    const observed = observedModelName(published ? published.name : null, session.modelDisplay);
    return {
      row, running, tool, title, elapsed, observed,
      shortName: observed.kind === 'published' ? shortModelName(observed.name, modelNames) : '',
      last: !running && elapsed ? words.last.replace('{at}', elapsed) : '',
      model: published ? session.model : undefined, effort: published ? session.effort : null,
      recommended: !!published && !!session.effort && session.effort === published.recommended,
      sessionRef: session.sessionRef, tokens: session.tokens.total,
      current: currentReading(row, retained),
      member: !selected && row && !row.consent ? row.id : undefined,
      modelID: selected && row && session.model && modelIDs.has(session.model) ? session.model : undefined,
    };
  };
  const listedRows = sessionList.map(projectSession).filter(row => row !== undefined);
  const sessions = listedRows.length > 0;
  const projectReadings = partial ? [...scoped.values()].sort((a, b) => largest(a, b) || b.lastObservedAt - a.lastObservedAt) :
    (scopedRanking ? (selection?.projects ?? []).map(project => ({
      kind: project.kind, name: projectName(project.kind, project.label, false), tokens: project.tokens, sessions: project.sessions, span: '',
    })) : [...projectRows.values()]).sort(largest);
  const sessionCount = scopedRanking ? selection?.sessionCount ?? 0 : sessionList.length;
  const otherSessions = scopedRanking ? sessionCount > sessionList.length : !!usage?.otherSessions.count;
  let sessionNotice: string = otherSessions ? words.moreSessions : '';
  if (pagedAll && otherSessions) {
    const totals = new Map(subscriptionProjects?.map(scope => [scope.subscriptionRef, scope.sessionCount]));
    const incompleteScopes = !subscriptionProjects || (history?.usage?.accountingVersion ?
      !!usage?.otherSubscriptionProjects : subscriptionProjects.length === projectScopeCap);
    let omitted = 0;
    let countUnknown = false;
    for (const ref of visibleRefs) {
      if (!members.has(ref)) continue;
      const total = totals.get(ref);
      if (total === undefined) countUnknown ||= incompleteScopes;
      else omitted += Math.max(0, total - (listedBySubscription.get(ref) ?? 0));
    }
    sessionNotice = countUnknown ? words.sessionsMayBeUnlisted : omitted === 0 ? '' :
      (omitted === 1 ? words.oneSessionNotListed : words.sessionsNotListed).replace('{n}', String(omitted));
  }
  // #2501: what the 100 wide box at the list's foot can hold.
  const listClause = sessionNotice;
  // #2610: with an account selected, only history from its tool's sources concerns it.
  const unconfirmedCount = unbound.reduce((sum, binding) => sum + binding.sessions, 0);
  // The note on sessions with an unknown account (where.json, where-unknown-account-note): their count, and on hover a
  // whole sentence with the reason. Imports and background reviews have no listed session: their note names records.
  // Under All the unknown sessions are rows of the list and count in the headline, so the words do not say "more". A
  // chosen account leaves them out; where none is listed, as with older data without bindings, they are more too.
  const amongListed = !selected && sessionList.some(session => session.subscriptionRef === null);
  const unknownNote = (count: number, atLeast = false) => {
    const { locale } = appearance;
    const line = !count ? whereUnknownRecords(locale) :
      (atLeast ? whereUnknownSessionsAtLeast : amongListed ? whereListedUnknownSessions : whereUnknownSessions)(locale, { count });
    const sentence = count ? whereUnknownSessionsSentence(locale, { count }) : whereUnknownRecordsSentence(locale);
    const reason = unbound.length ? unconfirmedReason(locale, unbound) : '';
    return { line, full: joinSentences(locale, [sentence, reason, whereQuotaUnaffected(locale)]) };
  };
  let unknown: { line: string; full: string } | undefined;
  let group = selected && unbound.length ? {
    ...unknownNote(unconfirmedCount),
    sessions: unconfirmed.map(projectSession).filter(row => row !== undefined),
  } : undefined;
  if (group && unconfirmedCount > unconfirmed.length) sessionNotice = words.moreSessions;
  if (unbound.length) {
    unknown = unknownNote(unconfirmedCount);
  } else if (!usage?.bindings && dated && !legacyCapped && !sessions && sessionCount === 0) {
    const bindings = usageSourceBindings(data, rows);
    const zcodeOwner = zcodeHistorySource ? bindings.owner(zcodeHistorySource) : null;
    if (zcodeOwner && belongs(zcodeOwner) && (!pagedAll || visibleRefs.has(zcodeOwner)) && usageModelRows(bindings, range)
      .some(entry => entry.source === zcodeHistorySource && entry.pricedTokens + entry.unpricedTokens > 0)) {
      const unbound = usage?.sessions.filter(session =>
        session.source === zcodeHistorySource && session.subscriptionRef === null && session.tokens.total > 0).length ?? 0;
      // Older history has no session to list: the note stands alone where the sessions would.
      group = { ...unknownNote(unbound, !!usage?.otherSessions.count), sessions: [] };
      sessionNotice = '';
    } else if (!sessionNotice && usageModelRows(bindings, range).some(entry => {
      const ref = bindings.owner(entry.source);
      return ref && belongs(ref) && (!pagedAll || visibleRefs.has(ref)) &&
        entry.pricedTokens + entry.unpricedTokens > 0;
    })) {
      sessionNotice = words.noLinkedSessions;
    }
  }
  // All names the tools still waiting for history permission: their sessions are unknown, not zero.
  const permission = historyWaiting(selected ? undefined : data, rows, appearance.locale, selected ? [] : detected);
  const waiting = permission.notice;
  // Count-only reads have no session to sit on, so listed sessions carry the same kind of notice, and so does a history
  // or waiting notice that would otherwise hide it on an empty list.
  if (localCounts && (sessions || historyNotice || waiting)) {
    sessionNotice = [sessionNotice, words.localUnattributed].filter(Boolean).join(' · ');
  }
  if (waiting) sessionNotice = [waiting, sessionNotice].filter(Boolean).join(' · ');
  const otherProjects = scopedRanking ? !!selection?.otherProjects : !legacyCapped && !!usage?.otherProjects.count;
  const listedSubtotal = partial && projectReadings.length > 0;
  // Subtotals from the listed sessions cannot say how many projects are missing; the engine's own counts can.
  const unlistedProjects = !otherProjects || partial ? 0 : scopedRanking ? selection!.otherProjects : usage!.otherProjects.count;
  // Keep the unassigned sessions in their own row without counting that bucket as a project.
  const countProjects = (projects: typeof projectReadings) =>
    projects.filter(project => project.kind !== 'none').length;
  const projectTotal = countProjects(projectReadings) + unlistedProjects;
  // #2501: with sessions missing from the list, a count of the rows says "listed"; only a selected subscription's own tally
  // is the total. A dated line says it too, so that it stays on one line without the longer words at the right edge.
  const showsDate = retained && !!usage;
  const summaryCount = group && !sessionCount ? words.zeroConfirmed : otherSessions && !scopedRanking || showsDate && listedSubtotal ?
    words.listedSessionCount.replace('{count}', count(sessionCount)) : count(sessionCount);
  // Without a subscription or a session there is only a notice: no columns to name and no count to state.
  const noticeOnly = !rows.length && !listedRows.length;
  // A zero is a record too: none is claimed beside a history notice or a waiting tool, or when the day of the records is unknown.
  const uncounted = noticeOnly || !!historyNotice && !listedRows.length && !projectReadings.length || !usage && range !== 'today' && !counted ||
    !!waiting && !sessionCount;
  // The first line of the lower area states the page's answer; activity and provenance stand grey at the right edge.
  const conclusion = teRangeNames[appearance.locale][range] + (uncounted ? '' : words.countSeparator + summaryCount +
    (projectTotal ? ' · ' + (projectTotal === 1 ? words.oneProject : words.projectCount).replace('{n}', String(projectTotal)) : ''));
  // A running unconfirmed row is not counted, and no "all idle" is written over it.
  const activity = active ? (selected ? words.activeCount : words.activeFirstCount).replace('{n}', String(active)) :
    sessionList.length && !unconfirmed.some(isRunning) ? words.idle : '';
  const scrollScope = JSON.stringify([range, selected?.id ?? visible.map(row => row.id)]);
  const offerHistory = historyConsentPending(detected, selected?.row.id);
  // Four session rows and five project lines fit on the Deck. Reserve space for the notices first.
  const filled = listedRows.length >= 4;
  // The no-project bucket occupies a row even when the heading counts zero projects.
  const hasProjectRows = projectReadings.length > 0 || otherProjects;
  const waitingLine = !!waiting && filled && (hasProjectRows || legacyCapped || !!historyNotice);
  // With a chosen account the heading above the unconfirmed sessions is the note; the lower half repeats it when four
  // listed sessions push the heading out of view.
  const note = group && !filled ? undefined : unknown ?? group;
  const localLine = localCounts && filled;
  const moreProjects = otherProjects && partial;
  // The lower half with the note at the right of the headline, as in the approved Where page, or on a line of its own at
  // the foot. `footListed` puts the provenance of listed subtotals on a foot line too, instead of beside the headline.
  const arrange = (atHeadline: boolean, footListed: boolean) => {
    const footNote = atHeadline ? undefined : note;
    const lines = 5 - [moreProjects, footNote, footListed, waitingLine, localLine].filter(Boolean).length;
    const shownProjects = projectReadings.length > lines || unlistedProjects ? projectReadings.slice(0, lines - 1) : projectReadings;
    const rest = projectReadings.slice(shownProjects.length);
    const restCount = countProjects(rest) + unlistedProjects;
    const otherLabel = restCount ? (restCount === 1 ? words.oneOtherProject : words.otherProjects)
      .replace('{n}', String(restCount)) : '';
    const restLabel = [otherLabel, rest.some(project => project.kind === 'none') && words.noProject]
      .filter(Boolean).join(' · ');
    // A remainder with omitted projects has no exact subtotal.
    const remainder = restLabel ? {
      count: restCount,
      label: restLabel,
      totals: unlistedProjects ? undefined : {
        sessions: rest.reduce((sum, project) => sum + project.sessions, 0),
        tokens: rest.reduce((sum, project) => sum + project.tokens, 0),
      },
    } : undefined;
    return {
      headNote: atHeadline ? note : undefined, footNote, footListed,
      shownProjects: shownProjects.map(project => ({ ...project, sessionLabel: count(project.sessions) })),
      remainder: remainder && { ...remainder, sessionLabel: remainder.totals ? count(remainder.totals.sessions) : '' },
    };
  };
  // A headline that says a date or a listed count has no room for the note. One too long to stand beside it is known only
  // once drawn: the Deck then takes the foot layout (skins/te/pages/where.ts). There the note alone moves, while a project
  // line is still left; the headline that is too long for it has no room for those words either.
  const atHeadline = !!note && !showsDate && !otherSessions;
  const listedRoom = [moreProjects, waitingLine, localLine].filter(Boolean).length < 3;
  const drawnRows = listedRows.length + (group ? group.sessions.length + 1 : 0);
  const overflow = drawnRows > 4;
  const fixedNotice = drawnRows >= 4 ? (group ? sessionNotice : listClause) : '';
  const listNotice = drawnRows >= 4 ? '' : sessionNotice;
  const emptyList = !listedRows.length && !group;
  const listText = emptyList ? [historyNotice, listNotice].filter(Boolean).join(' · ') || noRecords : listNotice;
  const emptyProjects = hasProjectRows ? undefined :
    legacyCapped ? words.projectTotalsUnavailable : historyNotice ??
    (waiting ? permission : group ? words.noConfirmedProjects : currentDay ? words.noProjects : words.noToday);
  return {
    offerHistory, ...arrange(atHeadline, atHeadline && listedSubtotal),
    noteAtFoot: atHeadline ? arrange(false, listedSubtotal && listedRoom) : undefined,
    plan: overflow ? undefined : planLabel(appearance.locale, selected),
    date: showsDate ? retainedDate(appearance.locale, new Date(deliveredAt)) : undefined, moreProjects, localLine, waitingLine,
    overflow, fixedNotice, listText, emptyProjects,
    range, locale: appearance.locale, deliveredAt, selected, noticeOnly, modelNames, listedRows, group, sessionNotice, listClause,
    permission, projectReadings, otherProjects, partial, unlistedProjects, projectTotal, unknown, legacyCapped,
    localCounts, noRecords, historyNotice, activity, showsDate, conclusion, listedSubtotal, currentDay, scrollScope,
    sessionCount, unconfirmedCount, bindingBasis: usage?.bindings ? 'session' : 'current-source',
    omittedSessions: scopedRanking ? Math.max(0, sessionCount - sessionList.length) :
      selected && otherSessions ? null : usage?.otherSessions.count ?? 0,
    coverage: !usage ? 'unavailable' : partial || otherProjects || otherSessions ? 'partial' : 'complete',
    scopeLabel: pagedAll ? words.allCount.replace('{count}', String(rows.length)) : undefined,
  } as const;
}
