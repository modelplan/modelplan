// SPDX-License-Identifier: MIT
import type { WireCockpitData, WireCockpitUsageProject, WireCockpitUsageSession } from '../../../generated/wire.js';
import type { Appearance } from '../../bridge.js';
import type { CockpitRange } from '../../range.js';
import { teRangeNames, teWhereWords } from '../../strings/te.js';
import { STALE_MS, type QuotaRow } from './quota.js';
import { escapeHTML as html } from './tape.js';

const formatTokens = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const largest = (a: { tokens: number }, b: { tokens: number }) => b.tokens - a.tokens;
const windowKey = { today: 'today', '7d': 'recent7d', '30d': 'recent30d' } as const;

export function whereHTML(data: WireCockpitData | undefined, rows: QuotaRow[], selected: QuotaRow | undefined, range: CockpitRange,
  appearance: Appearance, now: number, deliveredAt: number) {
  const words = teWhereWords[appearance.locale];
  const history = data?.history;
  const delivery = new Date(deliveredAt);
  const startOfDeliveryDay = +new Date(delivery.getFullYear(), delivery.getMonth(), delivery.getDate());
  const endOfDeliveryDay = +new Date(delivery.getFullYear(), delivery.getMonth(), delivery.getDate() + 1);
  const currentDay = range !== 'today' || (startOfDeliveryDay <= now && now < endOfDeliveryDay);
  const usage = currentDay && history?.coverage === 'local-history' && history.usage?.measure === 'total-tokens' ?
    history.usage[windowKey[range]] : null;
  let nextDeadline = usage && range === 'today' ? endOfDeliveryDay : Infinity;
  const admitted = new Set(data?.subscriptions.map(subscription => subscription.subscriptionRef));
  const names = new Map(rows.filter(row => !row.consent && row.account?.subscriptionRef === row.id && admitted.has(row.id))
    .map(row => [row.id, appearance.locale === 'en' ? row.row.name.en : row.row.name.zh]));
  const labels = new Map((data?.details?.publication?.models ?? data?.details?.publishedModels ?? []).map(model => [model.id, model.name]));
  const belongs = (ref: string | null) => ref !== null && names.has(ref) && (!selected || selected.id === ref);
  const projectName = (kind: WireCockpitUsageProject['kind'], label: string | null, hidden: boolean) => {
    if (kind === 'independent') return words.independent;
    if (kind === 'home') return words.home;
    if (kind === 'none') return words.noProject;
    return appearance.showProjectNames && label ? label : hidden || !appearance.showProjectNames ? words.hidden : words.unnamed;
  };
  const groupingKey = (session: WireCockpitUsageSession) => session.projectRef ?? 'kind:' + session.projectKind;
  const sessionList = (usage?.sessions ?? []).filter(session => belongs(session.subscriptionRef) && session.tokens.total > 0)
    .sort((a, b) => b.tokens.total - a.tokens.total || Date.parse(b.lastObservedAt) - Date.parse(a.lastObservedAt));
  const scopedRanking = selected ? usage?.subscriptionProjects : undefined;
  const selection = selected && names.has(selected.id) ? scopedRanking?.find(scope => scope.subscriptionRef === selected.id) : undefined;
  const legacyCapped = !!selected && !scopedRanking && !!usage?.otherSessions.count;
  const covered = (project: WireCockpitUsageProject) => project.subscriptionRefs.length > 0 &&
    project.subscriptionRefs.every(belongs) && !selected;
  const projectRows = new Map((usage?.projects ?? []).filter(project => covered(project) && project.tokens.total > 0)
    .map(project => [project.ref, { name: projectName(project.kind, project.label, false), tokens: project.tokens.total, sessions: project.sessions }]));
  const partial = !scopedRanking && !legacyCapped && (!!selected || sessionList.some(session => !projectRows.has(groupingKey(session))));
  if (partial) projectRows.clear();
  const scoped = new Map<string, { name: string; tokens: number; sessions: number }>();
  for (const session of partial ? sessionList : []) {
    const key = groupingKey(session);
    const entry = scoped.get(key) ?? {
      name: projectName(session.projectKind, session.projectLabel, session.projectState === 'hidden'), tokens: 0, sessions: 0,
    };
    entry.tokens += session.tokens.total;
    entry.sessions++;
    scoped.set(key, entry);
  }
  const recent = new Map((data?.details?.sessions ?? []).map(session => [session.sessionRef, session]));
  let active = 0;
  const count = (n: number) => (n === 1 ? words.oneSession : words.count).replace('{n}', String(n));
  const sessions = sessionList.map(session => {
    const tool = names.get(session.subscriptionRef!)!;
    const local = recent.get(session.sessionRef);
    const observedAt = Date.parse(session.lastObservedAt);
    const historyExpiresAt = observedAt + STALE_MS;
    const runningFromHistory = local?.subscriptionRef !== session.subscriptionRef &&
      session.running && observedAt <= now && now < historyExpiresAt;
    if (runningFromHistory) nextDeadline = Math.min(nextDeadline, historyExpiresAt);
    const running = local?.subscriptionRef === session.subscriptionRef ? local.state === 'running' : runningFromHistory;
    if (running) active++;
    const title = appearance.showProjectNames && session.title ? session.title :
      projectName(session.projectKind, session.projectLabel, session.projectState === 'hidden');
    const status = running ? words.running : words.last.replace('{at}', new Date(session.lastObservedAt)
      .toLocaleTimeString(appearance.locale, { hour: '2-digit', minute: '2-digit', hour12: false }));
    const name = session.model ? labels.get(session.model) ?? session.model : '';
    const model = [name, session.effort].filter(Boolean).join(' ');
    return `<div class="te-where-session" role="row"><span role="rowheader"><b title="${html(title)}">${html(title)}</b><small>${html(tool)}</small></span>
      <small class="te-where-status" role="cell">${running ? '<i aria-hidden="true"></i>' : ''}${html(status)}</small>
      <small role="cell">${html(model)}</small><strong class="te-reading-clip" role="cell"
        data-reading="${html('where:' + range + ':' + session.sessionRef)}"><span data-role="reading-number">${formatTokens.format(session.tokens.total)}</span></strong></div>`;
  });
  const projectReadings = scopedRanking ? (selection?.projects ?? []).map(project => ({
    name: projectName(project.kind, project.label, false), tokens: project.tokens, sessions: project.sessions,
  })) : [...projectRows.values(), ...scoped.values()];
  const projects = projectReadings.sort(largest).map(project =>
    `<li><b title="${html(project.name)}">${html(project.name)}</b><small>${html(count(project.sessions))}</small>
      <strong>${formatTokens.format(project.tokens)}</strong></li>`);
  const sessionCount = scopedRanking ? selection?.sessionCount ?? 0 : sessionList.length;
  const otherSessions = scopedRanking ? sessionCount > sessionList.length : !!usage?.otherSessions.count;
  const otherProjects = scopedRanking ? !!selection?.otherProjects : !legacyCapped && !!usage?.otherProjects.count;
  const summary = teRangeNames[appearance.locale][range] + words.countSeparator + count(sessionCount) +
    (active ? ' · ' + words.activeCount.replace('{n}', String(active)) : '');
  return {
    nextDeadline,
    top: `<div class="te-where-sessions" data-role="te-where-sessions" role="rowgroup">
      ${sessions.join('') || (otherSessions ? '' : `<p class="te-muted">${words.noSessions}</p>`)}
      ${otherSessions ? `<p class="te-muted">${words.moreSessions}</p>` : ''}</div>`,
    lower: `<section class="te-where-projects" data-role="te-where-projects">
      <h2${partial ? ` aria-description="${words.listed}"` : ''}>${words.projects}<small>${html(summary)}</small></h2>
      ${projects.length ? `<ul>${projects.join('')}</ul>` : otherProjects ? '' :
        `<p class="te-muted">${legacyCapped ? words.projectTotalsUnavailable : words.noProjects}</p>`}
      ${otherProjects ? `<p class="te-muted">${words.moreProjects}</p>` : ''}</section>`,
    labels: `<div class="te-where-labels" aria-hidden="true"><span></span><small>${words.sessions}</small><small>${words.model}</small><small>${words.tokens}</small></div>`,
  };
}
