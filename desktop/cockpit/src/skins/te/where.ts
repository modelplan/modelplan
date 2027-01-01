// SPDX-License-Identifier: MIT
import { lastColumnHTML, leadName, modelNameHTML, nameHTML } from './label.js';
import type { QuotaRow } from './quota.js';
import { escapeHTML as html } from './tape.js';
import { historyNoticeHTML, usageNumber } from './usage-data.js';
import type { WherePageModel } from '../../display/where.js';
import { standaloneWhere } from '../../display/standalone.js';
import { brand as toolBrand } from './brand.js';

function tokenHTML(total: number) {
  const [amount, unit] = usageNumber(total);
  return html(amount) + (unit ? `<sup>${html(unit)}</sup>` : '');
}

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

type Session = WherePageModel['listedRows'][number];
type Words = WherePageModel['words'];
const dot = '<i aria-hidden="true"></i>';

/** Only the printed name is a link. Its trailing plan or effort belongs to the cell. */
function destination(session: Session, kind: 'tool' | 'model', content: string) {
  const { sessionRef, member, modelID, effort, openModel, openTool } = session;
  const model = kind === 'model';
  if (!(model ? modelID : member)) return `<span data-where-inert>${content}</span>`;
  const target = model ? `data-model="${html(modelID)}"${effort ? ` data-effort="${html(effort)}"` : ''}` :
    `data-member="${html(member)}"`;
  return `<button role="link" data-lead="${html(sessionRef)}" ${target} aria-label="${html(model ? openModel : openTool)}">${leadName(content, true)}</button>`;
}

function detailsHTML(session: Session, words: Words, locale: string, retainedLabel: string) {
  const { details, title, running, speed, share, recommended, unknownAccount } = session;
  const cell = (label: string, content: string) => `<dt>${html(label)}</dt><dd>${content}</dd>`;
  const tool = unknownAccount ?
    `<span data-where-inert data-short="${html(words.unknownAccount)}" title="${html(details.toolSpoken)}" aria-label="${html(details.toolSpoken)}">${html(details.tool)}</span>` :
    destination(session, 'tool', nameHTML(details.tool));
  const model = destination(session, 'model', nameHTML(details.model));
  const effort = details.effort ? `<span>${recommended ? '<i class="star">★</i>' : ''}${html(details.effort)}</span>` : '';
  const usage = details.usage.map((line, index) => {
    const hint = index === 0 ? share?.spoken : details.costHint;
    const figure = !index && share ? html(share.figure + '%') : '';
    const text = figure ? html(line).replace(figure, `<strong>${figure}</strong>`) : html(line);
    return cell(index ? '' : words.usage, hint ? `<span title="${html(hint)}" aria-label="${html(hint)}">${text}</span>` : text);
  }).join('');
  return `<section class="te-where-details" data-role="te-where-details" lang="${locale}">
    <h2><span title="${html(title)}">${html(title)}</span>${retainedLabel}<button data-where-projects>${html(words.projects)}</button></h2>
    <dl>${cell(words.project, nameHTML(details.project))}
      ${cell(words.tool, tool + (details.plan ? `<span class="te-muted">${html(details.plan)}</span>` : ''))}
      ${cell(words.model, model + effort)}
      ${cell(words.status, running ? `<span class="te-where-running">${html(details.status)}${dot}</span>` : html(details.status))}</dl>
    <dl>${usage}${speed ? cell(words.speed, `<span title="${html(speed.spoken)}" aria-label="${html(speed.spoken)}">${html(speed.full)}</span>`) : ''}
      ${cell(words.records, html(details.records))}</dl></section>`;
}

export function renderWhere(appearance: WherePageModel, brand: (row: QuotaRow) => string, chosen?: string) {
  const { range, date, selected, listedRows, permission,
    shownProjects, remainder, moreProjects, accountLine, localLine, waitingLine, emptyProjects,
    overflow, fixedNotice, listText, showsDate, conclusion, listedSubtotal, scrollScope,
    scopeLabel, noticeOnly, accountHeading, words } = appearance;
  const waiting = permission.notice, waitingHTML = historyNoticeHTML(permission);
  const retainedLabel = date ? `<span data-role="te-where-retained" title="${html(date.full)}">${html(date.short)}</span>` : '';
  let details = '';
  const renderSession = (session: Session) => {
    const { observed, row, title, titleParts, tool, running, recommended, speed, share, sessionRef } = session;
    const pressed = chosen === sessionRef;
    if (pressed) details = detailsHTML(session, words, appearance.locale, retainedLabel);
    const model = observed.kind === 'published' ? modelNameHTML(observed.name, session.shortName) :
      observed.kind === 'unlisted' ? nameHTML(observed.name) : nameHTML(words.unknownModel, 'span', 'te-muted');
    const mark = observed.kind === 'unlisted' ? html(words.unlistedModel) : !session.details.effort ? '' :
      (recommended ? '<i class="star">★</i>' : '') + html(session.details.effort);
    const toolName = session.unknownAccount ?
      `<span class="te-name" title="${html(session.details.toolSpoken)}" aria-label="${html(session.details.toolSpoken)}">${html(tool)}</span>` : nameHTML(tool);
    const caption = titleParts ? `<span class="te-name">${html(titleParts.name)}</span><span>${html(titleParts.suffix)}</span>` :
      `<span class="te-name">${html(title)}</span>`;
    const rate = speed ? `<span data-short="${html(speed.short)}" title="${html(speed.spoken)}" aria-label="${html(speed.spoken)}">${html(speed.full)}</span>` : '';
    const total = `<span class="te-reading-clip" data-reading="${html('where:' + range + ':' + sessionRef)}" data-reading-owner="${html(row?.id ?? 'unbound')}"
      ${session.current ? `data-reading-value="${session.tokens}" data-reading-unit="${html(usageNumber(session.tokens)[1])}"` : ''}><span data-role="reading-number">${share ? html(session.tokensLabel) : tokenHTML(session.tokens)}</span></span>`;
    const reading = share ? `<span title="${html(share.spoken)}" aria-label="${html(share.spoken)}">${html(share.prefix)}<strong>${html(share.figure)}</strong>${html(share.suffix)}</span><small>${total}</small>` :
      `<strong>${total}</strong><small>${html(words.tokenUnit)}</small>`;
    return `<div class="te-where-session" role="row" data-session="${html(sessionRef)}" tabindex="-1" aria-label="${html(session.spokenTitle)}" aria-selected="${pressed}">
      <span role="rowheader">${selected ? '' : row ? brand(row) : toolBrand(session.source, tool)}<b><button data-session-title tabindex="-1" aria-pressed="${pressed}" title="${html(title)}" aria-label="${html(session.openSession)}">${caption}</button></b>
      <small class="te-where-tool"${session.unknownAccount ? ' data-where-inert' : ''}>${destination(session, 'tool', toolName)}</small></span>
      <small class="te-where-status${running ? ' te-where-running' : ''}" role="cell">${running ? words.running + dot + rate : html(session.last)}</small>
      <small class="te-where-model" role="cell"${observed.kind === 'unlisted' ? ' data-where-inert' : ''}>${destination(session, 'model', model)}${mark ? `<span>${mark}</span>` : ''}</small>
      <span class="te-where-reading" role="cell">${reading}</span></div>`;
  };
  const sessions = listedRows.map(renderSession).join('');
  const group = appearance.group ? `<div class="te-where-unconfirmed" role="heading" aria-level="3">
    <b>${html(appearance.group.label)}</b><br>
    ${html(appearance.group.reason)}</div>${appearance.group.sessions.map(renderSession).join('')}` : '';
  // The waiting tools come first in a notice and keep their own markup.
  const noticeHTML = (text: string) => waiting && text.startsWith(waiting) ? waitingHTML + html(text.slice(waiting.length)) : html(text);
  const projectTokens = (total: number) => `<div><strong>${tokenHTML(total)}</strong> ${html(words.tokenUnit)}</div>`;
  const projects = shownProjects.map(project =>
    `<li>${nameHTML(project.name, 'b')}${project.span ? `<span>${html(project.span)}</span>` : ''}<small>${html(project.sessionLabel)}</small>
      ${projectTokens(project.tokens)}</li>`);
  if (remainder) projects.push(`<li class="te-where-rest">${nameHTML(remainder.label, 'b')}${
    remainder.totals ? `<small>${html(remainder.sessionLabel)}</small>
      ${projectTokens(remainder.totals.tokens)}` : ''}</li>`);
  const subtotalLabel = listedSubtotal && !showsDate ? `<span aria-hidden="true">${html(words.listed)}</span>` : '';
  const account = accountHeading ? `<small data-role="te-where-account" title="${html(accountHeading.full)}" aria-label="${html(accountHeading.full)}">${html(accountHeading.line)}</small>` : '';
  // Both lines of every row now carry data. The list notice stays below the column heading.
  const floating = fixedNotice ? `<p class="te-muted te-where-more" data-role="te-where-more" title="${html(fixedNotice)}">${html(fixedNotice)}</p>` : '';
  // The lines under the projects stack up from the glass's foot, the waiting tools last.
  const notes = [
    moreProjects ? `<p class="te-muted">${words.moreProjects}</p>` : '',
    accountLine ? `<p class="te-muted" data-role="te-where-account" title="${html(accountLine.full)}">${html(accountLine.line)}</p>` : '',
    localLine ? `<p class="te-muted" data-role="te-where-local">${html(words.localUnattributed)}</p>` : '',
    waitingLine ? `<p class="te-muted" data-role="te-where-waiting">${waitingHTML}</p>` : '',
  ].join('');
  return {
    scopeLabel,
    top: `<div class="te-where-sessions" lang="${appearance.locale}" data-role="te-where-sessions" role="rowgroup" data-separator="${html(appearance.counterSeparator)}" data-scope="${html(scrollScope)}"${overflow ? ' tabindex="0"' : ''}>${sessions}${group}
      ${listText ? `<p class="te-muted${sessions ? '' : ' te-where-empty'}">${noticeHTML(listText)}</p>` : ''}</div>${floating}`,
    hasDetails: !!details,
    comparisonDate: retainedLabel,
    lower: details || `<section class="te-where-projects" data-role="te-where-projects">
      <h2${listedSubtotal ? ` aria-description="${html(words.listed)}"` : ''}>${html(conclusion)} ${retainedLabel || subtotalLabel || !account ? `<small>${retainedLabel}${subtotalLabel}</small>` : ''}${account}</h2>
      ${projects.length ? `<ul>${projects.join('')}</ul>` : emptyProjects ?
        `<p class="te-muted">${typeof emptyProjects === 'string' ? emptyProjects : waitingHTML}</p>` : ''}
      ${notes ? `<div class="te-where-notes">${notes}</div>` : ''}</section>`,
    labels: noticeOnly ? '' : `<div class="te-where-labels" aria-hidden="true"><span></span><small>${words.status}</small><small>${words.model}</small>${lastColumnHTML(appearance.columnLabel, appearance.plan)}</div>`,
  };
}
