// SPDX-License-Identifier: MIT
import { observedModelName } from '../../../shared/runtime/model-display.js';
import { lastColumnHTML, leadName, leadRow, modelNameHTML, nameHTML } from './label.js';
import { providerCatalogue } from '../../../generated/providers.js';
import type { WireCockpitData, WireCockpitUsageProject, WireCockpitUsageSession } from '../../../generated/wire.js';
import type { Appearance } from '../../bridge.js';
import type { CockpitRange } from '../../range.js';
import { sessionTool } from '../../session-binding.js';
import { historyRunningUntil } from '../../session-activity.js';
import { teDuration, teRangeNames } from '../../strings/te/common.js';
import { teUsageWords } from '../../strings/te/usage.js';
import { teWhereWords, unconfirmedReason } from '../../strings/te/where.js';
import { effortMark } from './dot.js';
import { PAGE_SIZE, publishedModelLookup, type QuotaRow } from './quota.js';
import { escapeHTML as html } from './tape.js';
import { sameLocalDay } from './usage.js';
import { historyWaiting, localCountWindows, providerHistoryNotice, usageModelRows, usageSourceBindings } from './usage-data.js';

const zcodeHistorySource = providerCatalogue.providers.find(provider =>
  provider.consentScopes.some(scope => scope === 'zai.local_history'))?.historySources[0];

const formatTokens = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const tokenHTML = (total: number) => formatTokens.formatToParts(total).map(part =>
  part.type === 'compact' ? `<sup>${html(part.value)}</sup>` : html(part.value)).join('');
const largest = (a: { tokens: number }, b: { tokens: number }) => b.tokens - a.tokens;
const windowKey = { today: 'today', '7d': 'recent7d', '30d': 'recent30d' } as const;
// The wire bounds the pre-cap scope metadata independently of the session rows.
const projectScopeCap = 128;

// Four 48 px rows fill the upper area under the column header; the rest of the list scrolls (#2044).
const rowsInView = 4;
// The lower area has five project lines, y 280 to 344.
const projectLines = 5;
const listSelector = '[data-role=te-where-sessions]';

/** A repaint replaces the list: keep its place and focus while it still shows the same scope. */
export function keepWhereScroll(top: HTMLElement) {
  const old = top.querySelector<HTMLElement>(listSelector);
  const scope = old?.dataset.scope, offset = old?.scrollTop ?? 0;
  const focused = !!old && document.activeElement === old;
  return () => {
    const next = top.querySelector<HTMLElement>(listSelector);
    if (!next || next === old || next.dataset.scope !== scope) return;
    next.scrollTop = offset;
    if (focused && next.tabIndex === 0) next.focus({ preventScroll: true });
  };
}

/** Page, End, Home and, once the list has the focus, the arrows move through the sessions. */
export function scrollWhere(top: HTMLElement, key: string, target: Element) {
  const list = top.querySelector<HTMLElement>(listSelector);
  if (!list || list.tabIndex !== 0) return false;
  const row = list.querySelector<HTMLElement>('.te-where-session')?.offsetHeight ?? 0;
  const arrows = list === target;
  const to: Record<string, number> = { pageup: list.scrollTop - list.clientHeight, pagedown: list.scrollTop + list.clientHeight,
    home: 0, end: list.scrollHeight, ...(arrows && { arrowup: list.scrollTop - row, arrowdown: list.scrollTop + row }) };
  if (!Object.hasOwn(to, key)) return false;
  list.scrollTop = to[key]!;
  return true;
}

/** Bind the rendered list to its title indicator, including after a repaint. */
export function updateWhereIndicator(top: HTMLElement) {
  const list = top.querySelector<HTMLElement>(listSelector);
  const indicator = top.querySelector<HTMLElement>('[data-role=te-where-position]');
  if (!list || !indicator) return;
  const update = () => {
    const rows = [...list.querySelectorAll<HTMLElement>('.te-where-session')];
    // The session rows really in view: the unconfirmed group's heading takes a row's place and counts for none.
    const box = list.getBoundingClientRect();
    const shown = rows.flatMap((row, index) => {
      const { top, bottom } = row.getBoundingClientRect();
      const middle = (top + bottom) / 2;
      return middle > box.top && middle < box.bottom ? [index + 1] : [];
    });
    if (shown.length) indicator.textContent = `${shown[0]}–${shown.at(-1)} / ${rows.length}`;
  };
  list.addEventListener('scroll', update);
  update();
}

export function whereHTML(data: WireCockpitData | undefined, rows: readonly QuotaRow[], visible: readonly QuotaRow[],
  selected: QuotaRow | undefined, range: CockpitRange, appearance: Appearance, now: number,
  deliveredAt: number, brand: (row: QuotaRow) => string, detected: Parameters<typeof historyWaiting>[3] = [],
  modelIDs: ReadonlySet<string> = new Set()) {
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
  const noRecords = historyNotice ?? (!currentDay ? words.noToday : localCounts ? words.localUnattributed : words.noSessions);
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
  const scopedRanking = selected ? subscriptionProjects : undefined;
  const selection = selected && members.has(selected.id) ? scopedRanking?.find(scope => scope.subscriptionRef === selected.id) : undefined;
  const legacyCapped = !!selected && !scopedRanking && !!usage?.otherSessions.count;
  const covered = (project: WireCockpitUsageProject) => project.subscriptionRefs.length > 0 &&
    project.subscriptionRefs.every(belongs) && !selected;
  const projectRows = new Map((usage?.projects ?? []).filter(project => covered(project) && project.tokens.total > 0)
    .map(project => {
      const minutes = Math.floor((Date.parse(project.lastObservedAt) - Date.parse(project.firstObservedAt)) / 60_000);
      const span = minutes >= 0 ? teDuration(appearance.locale, minutes) : '';
      return [project.ref, { name: projectName(project.kind, project.label, false), tokens: project.tokens.total, sessions: project.sessions, span }];
    }));
  const partial = !scopedRanking && (!!selected || sessionList.some(session => !projectRows.has(groupingKey(session))));
  const scoped = new Map<string, { name: string; tokens: number; sessions: number; lastObservedAt: number; span?: string }>();
  for (const session of partial ? sessionList : []) {
    const key = groupingKey(session);
    const lastObservedAt = Date.parse(session.lastObservedAt);
    const entry = scoped.get(key) ?? {
      name: projectName(session.projectKind, session.projectLabel, session.projectState === 'hidden'), tokens: 0, sessions: 0,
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
  const renderSession = (session: WireCockpitUsageSession) => {
    const row = members.get(session.subscriptionRef ?? '');
    const running = isRunning(session);
    if (running && (!selected || row)) active++;
    if (row && !selected && !visibleRefs.has(row.id)) return '';
    if (row) listedBySubscription.set(row.id, (listedBySubscription.get(row.id) ?? 0) + 1);
    const toolRow = row ?? selected;
    const name = toolRow?.row.name ?? providerCatalogue.providers.find(provider => provider.id === sessionTool(session.source));
    const tool = (appearance.locale === 'en' ? name?.en : name?.zh) ?? session.source;
    const title = appearance.showProjectNames && session.title ? session.title :
      projectName(session.projectKind, session.projectLabel, session.projectState === 'hidden');
    const elapsed = duration(running ? session.firstObservedAt : session.lastObservedAt, running);
    const published = session.model && labels.get(session.model);
    const observed = observedModelName(published ? published.name : null, session.modelDisplay);
    const mark = effortMark(session.effort);
    const recommended = published && session.effort && session.effort === published.recommended;
    const member = !selected && row && !row.consent ? row.id : undefined;
    // An unconfirmed session of a scoped list is not this subscription's: it opens nothing.
    const modelID = selected && row && session.model && modelIDs.has(session.model) ? session.model : undefined;
    const model = (observed.kind === 'published' ? leadName(modelNameHTML(observed.name, modelNames), !!modelID) :
      observed.kind === 'unlisted' ? nameHTML(observed.name) + `<span>${html(words.unlistedModel)}</span>` :
      nameHTML(words.unknownModel, 'span', 'te-muted')) + (!session.effort || !published ? '' :
      ` <span>${recommended ? '<i class="star">★</i>' : ''}${html(mark)}</span>`);
    const link = leadRow(session.sessionRef, member, modelID);
    const attributes = link || ` data-session="${html(session.sessionRef)}" tabindex="-1"`;
    return `<div class="te-where-session" role="row"${attributes}><span role="rowheader">${selected || !row ? '' : brand(row)}${nameHTML(title, 'b')}
      <small class="te-where-tool">${leadName(nameHTML(tool), !!member)}</small></span>
      <small class="te-where-status${running ? ' te-where-running' : ''}" role="cell">${running ? words.running + '<i aria-hidden="true"></i>' +
        (elapsed ? `<span>${html(elapsed)}</span>` : '') : elapsed ? html(words.last.replace('{at}', elapsed)) : ''}</small>
      <small class="te-where-model" role="cell">${model}</small><strong class="te-reading-clip" role="cell"
        data-reading="${html('where:' + range + ':' + session.sessionRef)}" data-reading-owner="${html(row?.id ?? 'unbound')}"
        ${!retained && (!row || !row.stale && !row.failed) ? `data-reading-value="${session.tokens.total}" data-reading-unit="${html(formatTokens.formatToParts(session.tokens.total).find(part => part.type === 'compact')?.value ?? '')}"` : ''}><span data-role="reading-number">${tokenHTML(session.tokens.total)}</span></strong></div>`;
  };
  const listedRows = sessionList.map(renderSession).filter(Boolean);
  const sessions = listedRows.join('');
  const projectReadings = partial ? [...scoped.values()].sort((a, b) => largest(a, b) || b.lastObservedAt - a.lastObservedAt) :
    (scopedRanking ? (selection?.projects ?? []).map(project => ({
      name: projectName(project.kind, project.label, false), tokens: project.tokens, sessions: project.sessions, span: '',
    })) : [...projectRows.values()]).sort(largest);
  const sessionCount = scopedRanking ? selection?.sessionCount ?? 0 : sessionList.length;
  const otherSessions = scopedRanking ? sessionCount > sessionList.length : !!usage?.otherSessions.count;
  let sessionNotice: string = otherSessions ? words.moreSessions : '';
  if (pagedAll && otherSessions) {
    const totals = new Map(subscriptionProjects?.map(scope => [scope.subscriptionRef, scope.sessionCount]));
    const incompleteScopes = !subscriptionProjects || subscriptionProjects.length === projectScopeCap;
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
  const unconfirmedCount = unbound.reduce((sum, binding) => sum + binding.sessions, 0);
  // Imports and background reviews have no listed session: without a session count the label names records.
  const unboundLabel = (n: number, atLeast = false) => {
    if (!n) return words.unboundHistory;
    if (atLeast) return words.unboundAtLeast(n);
    const label = n === 1 ? words.unboundOne : words.unboundCount;
    return label.replace('{n}', String(n));
  };
  const group = selected && unbound.length ? `<div class="te-where-unconfirmed" role="heading" aria-level="3">
    <b>${html(unboundLabel(unconfirmedCount))}</b><br>
    ${html(unconfirmedReason(appearance.locale, unbound))}</div>${unconfirmed.map(renderSession).join('')}` : '';
  if (group && unconfirmedCount > unconfirmed.length) sessionNotice = words.moreSessions;
  if (unbound.length) {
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
  const { notice: waiting, markup: waitingHTML } = historyWaiting(selected ? undefined : data, rows, appearance.locale, selected ? [] : detected);
  // Count-only reads have no session to sit on, so listed sessions carry the same kind of notice, and so does a history
  // or waiting notice that would otherwise hide it on an empty list.
  if (localCounts && (sessions || historyNotice || waiting)) {
    sessionNotice = [sessionNotice, words.localUnattributed].filter(Boolean).join(' · ');
  }
  if (waiting) sessionNotice = [waiting, sessionNotice].filter(Boolean).join(' · ');
  const otherProjects = scopedRanking ? !!selection?.otherProjects : !legacyCapped && !!usage?.otherProjects.count;
  // The waiting tools come first in a notice and keep their own markup.
  const noticeHTML = (text: string) => waiting && text.startsWith(waiting) ? waitingHTML + html(text.slice(waiting.length)) : html(text);
  const listedSubtotal = partial && projectReadings.length > 0;
  // Subtotals from the listed sessions cannot say how many projects are missing; the engine's own counts can.
  const unlistedProjects = !otherProjects || partial ? 0 : scopedRanking ? selection!.otherProjects : usage!.otherProjects.count;
  const projectTotal = projectReadings.length + unlistedProjects;
  // The floating notice has no room for a tool's name: once rows fill the list, the waiting tools take a line under the
  // projects, unless the projects' own empty sentence already names them.
  const waitingLine = !!waiting && listedRows.length >= rowsInView &&
    !(!projectTotal && !otherProjects && !legacyCapped && !historyNotice);
  // Once rows fill the list, the account sentence stands there too.
  const accountLine = listedRows.length >= rowsInView ? accountNotice : undefined;
  // The floating foot holds a few words; the local count note is a whole sentence, so a full list moves it below the projects.
  const localLine = localCounts && listedRows.length >= rowsInView;
  const lines = projectLines - (otherProjects && partial ? 1 : 0) - (accountLine ? 1 : 0) - (waitingLine ? 1 : 0) - (localLine ? 1 : 0);
  const shownProjects = projectReadings.length > lines || unlistedProjects ? projectReadings.slice(0, lines - 1) : projectReadings;
  const rest = projectReadings.slice(shownProjects.length);
  const projects = shownProjects.map(project =>
    `<li>${nameHTML(project.name, 'b')}${project.span ? `<span>${html(project.span)}</span>` : ''}<small>${html(count(project.sessions))}</small>
      <strong>${tokenHTML(project.tokens)}</strong></li>`);
  const restCount = rest.length + unlistedProjects;
  // The remainder's sessions and tokens are written only when every project in it was read.
  if (restCount) projects.push(`<li class="te-where-rest">${nameHTML((restCount === 1 ? words.oneOtherProject : words.otherProjects).replace('{n}', String(restCount)), 'b')}${
    unlistedProjects ? '' : `<small>${html(count(rest.reduce((sum, project) => sum + project.sessions, 0)))}</small>
      <strong>${tokenHTML(rest.reduce((sum, project) => sum + project.tokens, 0))}</strong>`}</li>`);
  // #2501: with sessions missing from the list, a count of the rows says "listed"; only a selected subscription's own tally
  // is the total. A dated line says it too, so that it stays on one line without the longer words at the right edge.
  const showsDate = retained && !!usage;
  const summaryCount = group && !sessionCount ? words.zeroConfirmed : otherSessions && !scopedRanking || showsDate && listedSubtotal ?
    words.listedSessionCount.replace('{count}', count(sessionCount)) : count(sessionCount);
  // A zero is a record too: none is claimed beside a history notice or a waiting tool, or when the day of the records is unknown.
  const uncounted = !!historyNotice && !listedRows.length && !projectReadings.length || !usage && range !== 'today' && !counted ||
    !!waiting && !sessionCount;
  // The first line of the lower area states the page's answer; activity and provenance stand grey at the right edge.
  const conclusion = teRangeNames[appearance.locale][range] + (uncounted ? '' : words.countSeparator + summaryCount +
    (projectTotal ? ' · ' + (projectTotal === 1 ? words.oneProject : words.projectCount).replace('{n}', String(projectTotal)) : ''));
  // A running unconfirmed row is not counted, and no "all idle" is written over it.
  const activity = active ? (selected ? words.activeCount : words.activeFirstCount).replace('{n}', String(active)) :
    sessionList.length && !unconfirmed.some(isRunning) ? words.idle : '';
  const subtotalLabel = listedSubtotal && !showsDate ? `<span aria-hidden="true">${activity ? ' · ' : ''}${html(words.listed)}</span>` : '';
  // The date leads the grey part, so a long line cuts the activity, never the day of the figures; the hover keeps the year.
  const asOf = (options: Intl.DateTimeFormatOptions) => html(teUsageWords[appearance.locale].asOf.replace('{date}',
    new Date(deliveredAt).toLocaleDateString(appearance.locale, options)));
  const retainedLabel = showsDate ? `<span data-role="te-where-retained" title="${asOf({ year: 'numeric', month: 'short', day: 'numeric' })}">${
    asOf({ month: 'short', day: 'numeric' })}</span>${activity ? ' · ' : ''}` : '';
  // Unassigned rows are listed too, so count the rows drawn, not the subscriptions' tallies.
  const listed = listedRows.length + unconfirmed.length;
  // The group's heading takes a row's height.
  const drawnRows = listed + Number(!!group);
  const overflow = drawnRows > rowsInView;
  // A full list has no line left under its rows, so the notice floats at its foot.
  const full = drawnRows >= rowsInView;
  const fixedNotice = full ? (group ? sessionNotice : listClause) : '';
  const listNotice = full ? '' : sessionNotice;
  // At the top of the list the group's heading may hold one of the row places.
  const shownAtTop = Math.min(listed, group && listedRows.length < rowsInView ? rowsInView - 1 : rowsInView);
  const scrollScope = JSON.stringify([range, selected?.id ?? visible.map(row => row.id)]);
  // The floating notice never covers text of any session row (#2044): it keeps to the second line of the last column, the only
  // one empty there. A cut one is read on hover.
  // It is the list's last child, held at its foot, so the wheel over it still scrolls the rows.
  const floating = fixedNotice ? `<div class="te-where-foot"><p class="te-muted te-where-more" data-role="te-where-more" title="${html(fixedNotice)}">${html(fixedNotice)}</p></div>` : '';
  // The lines under the projects stack up from the glass's foot, the waiting tools last.
  const notes = [
    otherProjects && partial ? `<p class="te-muted">${words.moreProjects}</p>` : '',
    accountLine ? `<p class="te-muted" data-role="te-where-account" title="${html(accountLine.full)}">${html(accountLine.line)}</p>` : '',
    localLine ? `<p class="te-muted" data-role="te-where-local">${html(words.localUnattributed)}</p>` : '',
    waitingLine ? `<p class="te-muted" data-role="te-where-waiting">${waitingHTML}</p>` : '',
  ].join('');
  return {
    header: overflow ? (marker: string) => `<span class="te-where-title-markers"><small data-role="te-where-position">1–${shownAtTop} / ${listed}</small>${marker}</span>` : undefined,
    scopeLabel: pagedAll ? words.allCount.replace('{count}', String(rows.length)) : undefined,
    top: `<div class="te-where-sessions" data-role="te-where-sessions" role="rowgroup" data-scope="${html(scrollScope)}"${overflow ? ' tabindex="0"' : ''}>${sessions}${group}
      ${listNotice || (!sessions && !group) ? `<p class="te-muted${sessions ? '' : ' te-where-empty'}">${noticeHTML(
        (sessions || group ? listNotice : [historyNotice, listNotice].filter(Boolean).join(' · ')) || noRecords)}</p>` : ''}${floating}</div>`,
    lower: `<section class="te-where-projects" data-role="te-where-projects">
      <h2${listedSubtotal ? ` aria-description="${words.listed}"` : ''}>${html(conclusion)} <small>${retainedLabel}${html(activity)}${subtotalLabel}</small></h2>
      ${projects.length ? `<ul>${projects.join('')}</ul>` : otherProjects ? '' :
        `<p class="te-muted">${legacyCapped ? words.projectTotalsUnavailable : historyNotice ??
          // Beside unconfirmed records, projects may well be recorded; none is confirmed for this account.
          (waiting ? waitingHTML : group ? words.noConfirmedProjects : currentDay ? words.noProjects : words.noToday)}</p>`}
      ${notes ? `<div class="te-where-notes">${notes}</div>` : ''}</section>`,
    labels: `<div class="te-where-labels" aria-hidden="true"><span></span><small>${words.status}</small><small>${words.model}</small>${lastColumnHTML(words.tokens, overflow ? undefined : selected, appearance.locale)}</div>`,
  };
}
