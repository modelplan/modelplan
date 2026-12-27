// SPDX-License-Identifier: MIT
import { lastColumnHTML, modelNameHTML, nameHTML } from './label.js';
import { teUsageWords } from '../../strings/te/usage.js';
import { teWhereWords } from '../../strings/te/where.js';
import { effortMark } from './dot.js';
import type { QuotaRow } from './quota.js';
import { escapeHTML as html } from './tape.js';
import { historyNoticeHTML } from './usage-data.js';
import { projectWhere, type WherePageModel } from '../../display/where.js';

const formatTokens = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const tokenHTML = (total: number) => formatTokens.formatToParts(total).map(part =>
  part.type === 'compact' ? `<sup>${html(part.value)}</sup>` : html(part.value)).join('');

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

type Inputs = Parameters<typeof projectWhere>;

export function whereHTML(data: Inputs[0], rows: Inputs[1], visible: Inputs[2], selected: Inputs[3],
  range: Inputs[4], appearance: Inputs[5], now: number, deliveredAt: number, brand: (row: QuotaRow) => string,
  detected: Inputs[8] = []) {
  return renderWhere(projectWhere(data, rows, visible, selected, range, appearance, now, deliveredAt, detected), brand);
}

export function renderWhere(appearance: WherePageModel, brand: (row: QuotaRow) => string) {
  const { range, deliveredAt, selected, modelNames, listedRows, sessionNotice, listClause, permission,
    projectReadings, otherProjects, partial, unlistedProjects, projectTotal, accountNotice, legacyCapped,
    localCounts, noRecords, historyNotice, activity, showsDate, conclusion, listedSubtotal, currentDay, scrollScope,
    scopeLabel } = appearance;
  const waiting = permission.notice, waitingHTML = historyNoticeHTML(permission);
  const words = teWhereWords[appearance.locale];
  const count = (n: number) => (n === 1 ? words.oneSession : words.count).replace('{n}', String(n));
  const renderSession = (session: WherePageModel['listedRows'][number]) => {
    const { observed, row, title, tool, elapsed, running, recommended } = session;
    const mark = effortMark(session.effort);
    const model = (observed.kind === 'published' ? modelNameHTML(observed.name, modelNames) :
      observed.kind === 'unlisted' ? nameHTML(observed.name) + `<span>${html(words.unlistedModel)}</span>` :
      nameHTML(words.unknownModel, 'span', 'te-muted')) + (!session.effort ? '' :
      ` <span>${recommended ? '<i class="star">★</i>' : ''}${html(mark)}</span>`);
    return `<div class="te-where-session" role="row"><span role="rowheader">${selected || !row ? '' : brand(row)}${nameHTML(title, 'b')}
      <small class="te-where-tool">${nameHTML(tool)}</small></span>
      <small class="te-where-status${running ? ' te-where-running' : ''}" role="cell">${running ? words.running + '<i aria-hidden="true"></i>' +
        (elapsed ? `<span>${html(elapsed)}</span>` : '') : elapsed ? html(words.last.replace('{at}', elapsed)) : ''}</small>
      <small class="te-where-model" role="cell">${model}</small><strong class="te-reading-clip" role="cell"
        data-reading="${html('where:' + range + ':' + session.sessionRef)}" data-reading-owner="${html(row?.id ?? 'unbound')}"
        ${session.current ? `data-reading-value="${session.tokens}" data-reading-unit="${html(formatTokens.formatToParts(session.tokens).find(part => part.type === 'compact')?.value ?? '')}"` : ''}><span data-role="reading-number">${tokenHTML(session.tokens)}</span></strong></div>`;
  };
  const sessions = listedRows.map(renderSession).join('');
  const group = appearance.group ? `<div class="te-where-unconfirmed" role="heading" aria-level="3">
    <b>${html(appearance.group.label)}</b><br>
    ${html(appearance.group.reason)}</div>${appearance.group.sessions.map(renderSession).join('')}` : '';
  // The waiting tools come first in a notice and keep their own markup.
  const noticeHTML = (text: string) => waiting && text.startsWith(waiting) ? waitingHTML + html(text.slice(waiting.length)) : html(text);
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
  const subtotalLabel = listedSubtotal && !showsDate ? `<span aria-hidden="true">${activity ? ' · ' : ''}${html(words.listed)}</span>` : '';
  // The date leads the grey part, so a long line cuts the activity, never the day of the figures; the hover keeps the year.
  const asOf = (options: Intl.DateTimeFormatOptions) => html(teUsageWords[appearance.locale].asOf.replace('{date}',
    new Date(deliveredAt).toLocaleDateString(appearance.locale, options)));
  const retainedLabel = showsDate ? `<span data-role="te-where-retained" title="${asOf({ year: 'numeric', month: 'short', day: 'numeric' })}">${
    asOf({ month: 'short', day: 'numeric' })}</span>${activity ? ' · ' : ''}` : '';
  // Unassigned rows are listed too, so count the rows drawn, not the subscriptions' tallies.
  const listed = listedRows.length + (appearance.group?.sessions.length ?? 0);
  // The group's heading takes a row's height.
  const drawnRows = listed + Number(!!group);
  const overflow = drawnRows > rowsInView;
  // A full list has no line left under its rows, so the notice floats at its foot.
  const full = drawnRows >= rowsInView;
  const fixedNotice = full ? (group ? sessionNotice : listClause) : '';
  const listNotice = full ? '' : sessionNotice;
  // At the top of the list the group's heading may hold one of the row places.
  const shownAtTop = Math.min(listed, group && listedRows.length < rowsInView ? rowsInView - 1 : rowsInView);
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
    scopeLabel,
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
