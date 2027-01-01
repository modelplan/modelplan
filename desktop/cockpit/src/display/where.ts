// SPDX-License-Identifier: MIT
import * as catalogue from '../../generated/catalogue.js';
import { sharedKeySuffix } from './quota-events.js';
import { effortMark } from './effort-mark.js';
import { sessionShare, sessionSpeed, sessionTitle, sessionUsage, recordAge } from './where-session.js';
import { observedModelName, shortModelName } from '../../shared/runtime/model-display.js';
import { providerCatalogue } from '../../generated/providers.js';
import type { WireCockpitData, WireCockpitUsageProject, WireCockpitUsageSession } from '../../generated/wire.js';
import type { Appearance } from '../bridge.js';
import type { CockpitRange } from '../range.js';
import { sessionTool } from '../session-binding.js';
import { historyRunningUntil } from '../session-activity.js';
import { teDuration, teRangeNames } from '../strings/te/common.js';
import { teWhereWords, unconfirmedReason } from '../strings/te/where.js';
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
    if (hidden || !appearance.showProjectNames) return words.hidden;
    return label || words.unnamed;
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
  const confirmed = sessionList.filter(session => session.subscriptionRef !== null);
  // Project totals can mix accounts even when subscriptionRefs names only the confirmed ones.
  const unconfirmedCount = unbound.reduce((sum, binding) => sum + binding.sessions, 0);
  const mixed = unconfirmedCount > 0 || confirmed.length !== sessionList.length;
  const partial = !scopedRanking && (!!selected || mixed || confirmed.some(session => !projectRows.has(groupingKey(session))));
  const scoped = new Map<string, { kind: WireCockpitUsageSession['projectKind']; name: string; tokens: number; sessions: number; lastObservedAt: number; span?: string }>();
  for (const session of partial ? confirmed : []) {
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
  const count = (n: number) => (n === 1 ? words.oneSession : words.count).replace('{n}', String(n));
  const locale = appearance.locale;
  const language = locale === 'en' ? 'en' : 'zh';
  const lastModel = (session: WireCockpitUsageSession) => session.lastModel ?? session;
  const modelNames = sessionList.map(session => labels.get(lastModel(session).model ?? '')?.name ?? '');
  const projectSession = (session: WireCockpitUsageSession) => {
    const row = members.get(session.subscriptionRef ?? '');
    const running = isRunning(session);
    if (row && !selected && !visibleRefs.has(row.id)) return undefined;
    if (row) listedBySubscription.set(row.id, (listedBySubscription.get(row.id) ?? 0) + 1);
    const toolRow = row ?? selected;
    const name = toolRow?.row.name ?? providerCatalogue.providers.find(provider => provider.id === sessionTool(session.source));
    const toolName = toolRow || rows.length ? name?.[language] ?? session.source :
      usageSourceName(data, sessionTool(session.source) ?? session.source, locale);
    const unknownAccount = !row;
    const planName = row?.account?.plan?.name?.[language];
    const sameTool = row ? rows.filter(other => other.row.id === row.row.id && other.account) : [];
    const key = row && sameTool.length > 1 ? sharedKeySuffix(rows, row, name => name[language], locale) : '';
    const tag = (planName ?? '') + key;
    const plan = tag ? ' · ' + tag : '';
    const tool = sameTool.length > 1 ? toolName + plan : toolName;
    const project = projectName(session.projectKind, session.projectLabel, session.projectState === 'hidden');
    const privateProject = session.projectKind === 'none' ||
      (session.projectKind !== 'independent' && session.projectKind !== 'home' &&
        (!appearance.showProjectNames || session.projectState === 'hidden'));
    const title = sessionTitle(session, privateProject ? undefined : project, appearance, now);
    const first = recordAge(session.firstObservedAt, locale, now);
    const last = recordAge(session.lastObservedAt, locale, now);
    const live = recent.get(session.sessionRef);
    const speed = running && live?.subscriptionRef === session.subscriptionRef ? sessionSpeed(live.liveSpeed, locale) : undefined;
    const share = sessionShare(session, locale, range, toolName, !!selected);
    const { tokensLabel, usage, costHint } = sessionUsage(session, locale, share);
    const used = lastModel(session);
    const published = used.model && labels.get(used.model);
    const observed = observedModelName(published ? published.name : null, used.modelDisplay);
    const effort = published ? used.effort ?? null : null;
    const modelName = observed.kind === 'unknown' ? words.unknownModel : observed.name;
    const approximate = session.lastModel ? session.lastModel.approx : session.modelApprox;
    const model = (approximate ? '≈' : '') + modelName +
      (observed.kind === 'unlisted' ? words.unlistedModel : '');
    const mark = effort ? effortMark(effort) : '';
    const details = {
      project, tool: unknownAccount ? catalogue.whereUnknownTool(locale, { tool: toolName }) : toolName,
      toolSpoken: unknownAccount ? catalogue.whereUnknownSpoken(locale, { tool: toolName }) : toolName + plan,
      plan, model, effort: session.lastModel?.fast ? catalogue.whereFastEffort(locale, { effort: mark ? mark + ' · ' : '' }) : mark,
      status: running ? words.running : catalogue.whereIdle(locale), usage, costHint,
      records: first && last ? catalogue.whereRecordTimes(locale, { first, last }) : '',
    };
    return {
      row, running, tool, source: session.source, ...title, observed, model: published ? used.model : undefined, effort,
      shortName: observed.kind === 'published' ? shortModelName(observed.name, modelNames) : '',
      last: !running && last ? words.last.replace('{at}', last) : '',
      recommended: !!published && !!effort && effort === published.recommended,
      sessionRef: session.sessionRef, tokens: session.tokens.total, tokensLabel, share, speed, details, unknownAccount,
      openSession: catalogue.whereOpenSession(locale, { title: title.spokenTitle }),
      openTool: catalogue.whereOpenTool(locale, { tool: details.toolSpoken }),
      openModel: effort ? catalogue.whereOpenEffort(locale, { model: modelName, effort }) : catalogue.whereOpenModel(locale, { model: modelName }),
      current: currentReading(row, retained),
      member: !selected && row ? row.id : undefined,
      modelID: published && used.model && modelIDs.has(used.model) ? used.model : undefined,
    };
  };
  const listedRows = sessionList.map(projectSession).filter(row => row !== undefined);
  const sessions = listedRows.length > 0;
  const filled = listedRows.length >= 4;
  const projectReadings = partial ? [...scoped.values()].sort((a, b) => largest(a, b) || b.lastObservedAt - a.lastObservedAt) :
    (scopedRanking ? (selection?.projects ?? []).map(project => ({
      kind: project.kind, name: projectName(project.kind, project.label, false), tokens: project.tokens, sessions: project.sessions, span: '',
    })) : [...projectRows.values()]).sort(largest);
  const sessionCount = scopedRanking ? selection?.sessionCount ?? 0 : confirmed.length;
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
  // #2501: what the 100 wide box at the list's foot can hold; the account sentences need the full line under the projects.
  const listClause = sessionNotice;
  let accountNotice: { line: string; full: string } | undefined;
  // #2610: with an account selected, only history from its tool's sources concerns it.
  // Imports and background reviews have no listed session: without a session count the label names records.
  const unboundLabel = (n: number, atLeast = false) => {
    if (!n) return catalogue.whereUnknownRecords(locale);
    if (atLeast) return words.unboundAtLeast(n);
    return n === 1 ? words.unboundOne : words.unboundCount(n);
  };
  const group = selected && unbound.length ? {
    label: unconfirmedCount || filled ? words.unknownAccount : unboundLabel(0),
    reason: unconfirmedReason(appearance.locale, unbound),
    sessions: unconfirmed.map(projectSession).filter(row => row !== undefined),
  } : undefined;
  if (group && unconfirmedCount > unconfirmed.length) sessionNotice = words.moreSessions;
  const accountHeading = unconfirmedCount ? {
    line: catalogue.whereUnknownNote(locale, { count: String(unconfirmedCount) }),
    full: unconfirmedCount === 1 ? catalogue.whereUnknownHint(locale) : catalogue.whereUnknownHintMany(locale),
  } : undefined;
  if (accountHeading) accountNotice = accountHeading;
  else if (unbound.length) {
    const line = unboundLabel(unconfirmedCount);
    const notice = [line, unconfirmedReason(appearance.locale, unbound)].join(' · ');
    accountNotice = { line, full: notice };
    if (!group) sessionNotice = [sessionNotice, notice].filter(Boolean).join(' · ');
  } else if (!usage?.bindings && dated && !legacyCapped && !sessions && sessionCount === 0) {
    const bindings = usageSourceBindings(data, rows);
    const zcodeOwner = zcodeHistorySource ? bindings.owner(zcodeHistorySource) : null;
    if (zcodeOwner && belongs(zcodeOwner) && (!pagedAll || visibleRefs.has(zcodeOwner)) && usageModelRows(bindings, range)
      .some(entry => entry.source === zcodeHistorySource && entry.pricedTokens + entry.unpricedTokens > 0)) {
      const unbound = usage?.sessions.filter(session =>
        session.source === zcodeHistorySource && session.subscriptionRef === null && session.tokens.total > 0).length ?? 0;
      sessionNotice = unboundLabel(unbound, !!usage?.otherSessions.count);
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
  // The count is not "listed" beside unknown-account rows: the list then holds more rows than it counts.
  const everyRowCounted = confirmed.length === sessionList.length && !group?.sessions.length;
  const listedCount = everyRowCounted && (otherSessions && !scopedRanking || showsDate && listedSubtotal);
  const summaryCount = group && !sessionCount ? words.zeroConfirmed : listedCount ?
    words.listedSessionCount.replace('{count}', count(sessionCount)) : count(sessionCount);
  // Without a subscription or a session there is only a notice: no columns to name and no count to state.
  const noticeOnly = !rows.length && !listedRows.length;
  // A zero is a record too: none is claimed beside a history notice or a waiting tool, or when the day of the records is unknown.
  const uncounted = noticeOnly || !!historyNotice && !listedRows.length && !projectReadings.length || !usage && range !== 'today' && !counted ||
    !!waiting && !sessionCount;
  // The headline counts confirmed sessions. The note at its right accounts for the unconfirmed ones.
  const heading = locale === 'en' && range !== 'today' ? range : teRangeNames[locale][range];
  const conclusion = heading + (uncounted ? '' : words.countSeparator + summaryCount +
    (projectTotal ? ' · ' + (projectTotal === 1 ? words.oneProject : words.projectCount).replace('{n}', String(projectTotal)) : ''));
  const columnLabel = listedRows.some(session => session.share) ? catalogue.whereShareHeader(locale) : words.tokens;
  const scrollScope = JSON.stringify([range, selected?.id ?? visible.map(row => row.id)]);
  const offerHistory = historyConsentPending(detected, selected?.row.id);
  // Four session rows and five project lines fit on the Deck. Reserve space for the notices first.
  // The no-project bucket occupies a row even when the heading counts zero projects.
  const hasProjectRows = projectReadings.length > 0 || otherProjects;
  const waitingLine = !!waiting && filled && (hasProjectRows || legacyCapped || !!historyNotice);
  const accountLine = filled && !accountHeading ? accountNotice : undefined;
  const localLine = localCounts && filled;
  const moreProjects = otherProjects && partial;
  const lines = 5 - [moreProjects, accountLine, waitingLine, localLine].filter(Boolean).length;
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
    words, columnLabel, counterSeparator: catalogue.whereCounterSeparator(locale), accountHeading,
    offerHistory, shownProjects: shownProjects.map(project => ({ ...project, sessionLabel: count(project.sessions) })),
    remainder: remainder && { ...remainder, sessionLabel: remainder.totals ? count(remainder.totals.sessions) : '' },
    plan: overflow || fixedNotice ? undefined : planLabel(locale, selected),
    date: showsDate ? retainedDate(locale, new Date(deliveredAt)) : undefined,
    moreProjects, accountLine, localLine, waitingLine,
    overflow, fixedNotice, listText, emptyProjects,
    range, locale: appearance.locale, deliveredAt, selected, noticeOnly, modelNames, listedRows, group, sessionNotice, listClause,
    permission, projectReadings, otherProjects, partial, unlistedProjects, projectTotal, accountNotice, legacyCapped,
    localCounts, noRecords, historyNotice, showsDate, conclusion, listedSubtotal, currentDay, scrollScope,
    sessionCount, unconfirmedCount, bindingBasis: usage?.bindings ? 'session' : 'current-source',
    omittedSessions: scopedRanking ? Math.max(0, sessionCount - sessionList.length) :
      selected && otherSessions ? null : usage?.otherSessions.count ?? 0,
    coverage: !usage ? 'unavailable' : partial || otherProjects || otherSessions ? 'partial' : 'complete',
    scopeLabel: pagedAll ? words.allCount.replace('{count}', String(rows.length)) : undefined,
  } as const;
}
