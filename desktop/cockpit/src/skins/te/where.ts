// SPDX-License-Identifier: MIT
import { lastColumnHTML, leadName, leadRow, modelNameHTML, nameHTML } from './label.js';
import { teWhereWords } from '../../strings/te/where.js';
import { effortMark } from './dot.js';
import type { QuotaRow } from './quota.js';
import { escapeHTML as html } from './tape.js';
import { historyNoticeHTML } from './usage-data.js';
import type { WherePageModel } from '../../display/where.js';
import { standaloneWhere } from '../../display/standalone.js';

const formatTokens = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const tokenHTML = (total: number) => formatTokens.formatToParts(total).map(part =>
  part.type === 'compact' ? `<sup>${html(part.value)}</sup>` : html(part.value)).join('');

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

export const whereHTML = standaloneWhere(renderWhere);

export function renderWhere(appearance: WherePageModel, brand: (row: QuotaRow) => string) {
  const { range, selected, listedRows, permission, moreProjects, localLine, waitingLine, emptyProjects,
    overflow, fixedNotice, listText, activity, showsDate, conclusion, listedSubtotal, scrollScope,
    scopeLabel, noticeOnly } = appearance;
  const waiting = permission.notice, waitingHTML = historyNoticeHTML(permission);
  const words = teWhereWords[appearance.locale];
  const renderSession = (session: WherePageModel['listedRows'][number]) => {
    const { observed, row, title, tool, elapsed, running, recommended, member, modelID } = session;
    const mark = effortMark(session.effort);
    const model = (observed.kind === 'published' ? leadName(modelNameHTML(observed.name, session.shortName), !!modelID) :
      observed.kind === 'unlisted' ? nameHTML(observed.name) + `<span>${html(words.unlistedModel)}</span>` :
      nameHTML(words.unknownModel, 'span', 'te-muted')) + (!session.effort ? '' :
      ` <span>${recommended ? '<i class="star">★</i>' : ''}${html(mark)}</span>`);
    const link = leadRow(session.sessionRef, member, modelID);
    const attributes = link || ` data-session="${html(session.sessionRef)}" tabindex="-1"`;
    return `<div class="te-where-session" role="row"${attributes}><span role="rowheader">${selected || !row ? '' : brand(row)}${nameHTML(title, 'b')}
      <small class="te-where-tool">${leadName(nameHTML(tool), !!member)}</small></span>
      <small class="te-where-status${running ? ' te-where-running' : ''}" role="cell">${running ? words.running + '<i aria-hidden="true"></i>' +
        (elapsed ? `<span>${html(elapsed)}</span>` : '') : html(session.last)}</small>
      <small class="te-where-model" role="cell">${model}</small><strong class="te-reading-clip" role="cell"
        data-reading="${html('where:' + range + ':' + session.sessionRef)}" data-reading-owner="${html(row?.id ?? 'unbound')}"
        ${session.current ? `data-reading-value="${session.tokens}" data-reading-unit="${html(formatTokens.formatToParts(session.tokens).find(part => part.type === 'compact')?.value ?? '')}"` : ''}><span data-role="reading-number">${tokenHTML(session.tokens)}</span></strong></div>`;
  };
  const sessions = listedRows.map(renderSession).join('');
  const group = appearance.group ? `<div class="te-where-unconfirmed" role="heading" aria-level="3" data-role="te-where-unknown"
    title="${html(appearance.group.full)}">${html(appearance.group.line)}</div>${appearance.group.sessions.map(renderSession).join('')}` : '';
  // The waiting tools come first in a notice and keep their own markup.
  const noticeHTML = (text: string) => waiting && text.startsWith(waiting) ? waitingHTML + html(text.slice(waiting.length)) : html(text);
  const retainedLabel = appearance.date ? `<span data-role="te-where-retained" title="${html(appearance.date.full)}">${html(appearance.date.short)}</span>${activity ? ' · ' : ''}` : '';
  // The floating notice never covers text of any session row (#2044): it keeps to the second line of the last column, the only
  // one empty there. A cut one is read on hover.
  // It is the list's last child, held at its foot, so the wheel over it still scrolls the rows.
  const floating = fixedNotice ? `<div class="te-where-foot"><p class="te-muted te-where-more" data-role="te-where-more" title="${html(fixedNotice)}">${html(fixedNotice)}</p></div>` : '';
  const lowerHTML = ({ headNote, footNote, footListed, shownProjects, remainder }: NonNullable<WherePageModel['noteAtFoot']>) => {
    const projects = shownProjects.map(project =>
      `<li>${nameHTML(project.name, 'b')}${project.span ? `<span>${html(project.span)}</span>` : ''}<small>${html(project.sessionLabel)}</small>
      <strong>${tokenHTML(project.tokens)}</strong></li>`);
    if (remainder) projects.push(`<li class="te-where-rest">${nameHTML(remainder.label, 'b')}${
      remainder.totals ? `<small>${html(remainder.sessionLabel)}</small>
      <strong>${tokenHTML(remainder.totals.tokens)}</strong>` : ''}</li>`);
    // The lines under the projects stack up from the glass's foot, the waiting tools last.
    const notes = [
      moreProjects ? `<p class="te-muted">${words.moreProjects}</p>` : '',
      footNote ? `<p class="te-muted te-where-unknown" data-role="te-where-account" title="${html(footNote.full)}">${html(footNote.line)}</p>` : '',
      footListed ? `<p class="te-muted te-where-unknown" aria-hidden="true">${html(words.listed)}</p>` : '',
      localLine ? `<p class="te-muted" data-role="te-where-local">${html(words.localUnattributed)}</p>` : '',
      waitingLine ? `<p class="te-muted" data-role="te-where-waiting">${waitingHTML}</p>` : '',
    ].join('');
    const subtotalLabel = listedSubtotal && !showsDate && !footListed ?
      `<span aria-hidden="true">${activity ? ' · ' : ''}${html(words.listed)}</span>` : '';
    // The note takes the headline's right edge from the activity and provenance words; those keep it otherwise.
    const answer = headNote ? `<span title="${html(conclusion)}">${html(conclusion)}</span>` : html(conclusion);
    const remark = headNote ?
      `<small data-role="te-where-account" title="${html(headNote.full)}">${html(headNote.line)}</small>` :
      `<small>${retainedLabel}${html(activity)}${subtotalLabel}</small>`;
    return `<h2${listedSubtotal ? ` aria-description="${words.listed}"` : ''}>${answer} ${remark}</h2>
      ${projects.length ? `<ul>${projects.join('')}</ul>` : emptyProjects ?
        `<p class="te-muted">${typeof emptyProjects === 'string' ? emptyProjects : waitingHTML}</p>` : ''}
      ${notes ? `<div class="te-where-notes">${notes}</div>` : ''}`;
  };
  return {
    scopeLabel,
    top: `<div class="te-where-sessions" data-role="te-where-sessions" role="rowgroup" data-scope="${html(scrollScope)}"${overflow ? ' tabindex="0"' : ''}>${sessions}${group}
      ${listText ? `<p class="te-muted${sessions ? '' : ' te-where-empty'}">${noticeHTML(listText)}</p>` : ''}${floating}</div>`,
    // The foot layout rides along in a template: the page takes it when the headline is cut beside its note.
    lower: `<section class="te-where-projects" data-role="te-where-projects">
      ${lowerHTML(appearance)}${appearance.noteAtFoot ? `<template>${lowerHTML(appearance.noteAtFoot)}</template>` : ''}</section>`,
    labels: noticeOnly ? '' : `<div class="te-where-labels" aria-hidden="true"><span></span><small>${words.status}</small><small>${words.model}</small>${lastColumnHTML(words.tokens, appearance.plan)}</div>`,
  };
}
