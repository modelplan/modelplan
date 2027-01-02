// SPDX-License-Identifier: MIT
import { leadName, leadRow, nameHTML, escapeHTML as html } from '../label.js';
import { compare } from '../overlays/comparison.js';
import { locationsHTML, renderConsent } from '../overlays/consent.js';
import { renderFailure } from '../overlays/empty.js';
import { pagesFor } from '../../../display/pages.js';
import { bar } from '../page.js';
import { brand } from '../brand.js';
import type { TEPage } from '../page.js';
import type { QuotaPage } from '../../../display/quota-page.js';
import type { Conclusion } from '../../../display/quota-conclusion.js';
import type { projectWindow, QuotaLine, Reading } from '../../../display/quota-rows.js';
import { historyRows } from '../quota-home-usage.js';
import type { TE } from '../state.js';
import { renderTape } from '../tape.js';
import { quotaScale } from '../tape-input.js';

function detailHTML(detail: NonNullable<Reading>['detail']) {
  if (!detail) return '';
  const title = detail.title ? ` title="${html(detail.title)}"` : '';
  switch (detail.kind) {
    case 'kept': return `<small class="te-kept-line"${title}>${html(detail.text)}</small>`;
    case 'overage': return `<small class="te-overage-reset">${html(detail.text)}</small>`;
    case 'expiry': return `<small>${detail.label ? html(detail.label) + ' · ' : ''}<span>${html(detail.text)}</span></small>`;
    case 'unknown': return detail.label ?
      `<small class="te-label-reset"${title}><span class="te-label-name">${html(detail.label)}</span><span class="te-label-time"> · <span>${html(detail.text)}</span></span></small>` :
      `<small${title}><span>${html(detail.text)}</span></small>`;
    case 'reset': {
      const forms = detail.compact ? ` data-spelled="${html(detail.text)}" data-compact="${html(detail.compact)}"` : '';
      return `<small class="te-label-reset"${title}><span class="te-label-name">${html(detail.label)}</span><span class="te-label-time"${forms}> · ${html(detail.text)}</span></small>`;
    }
    case 'line': {
      const forms = detail.forms ? ` data-whole="${html(detail.forms.whole)}" data-bare="${html(detail.forms.bare)}"` : '';
      return `<small${detail.overage ? ' class="te-overage-reset"' : ''}${title}${forms}>${html(detail.text)}</small>`;
    }
  }
}

const missingMark = '<span class="te-missing"></span>';

export function readingHTML(value: Reading) {
  if (!value) return missingMark;
  const { owner, id, unit, number, gap, prefix, basis, compactWindow, remaining, reset, current, secondary, muted, warning, needle, detail } = value;
  const reading = `<b${unit ? '' : ' class="te-used-up"'}><span data-role="reading-number">${html(number)}<sup>${unit}</sup></span></b>`;
  const button = gap ? `<button type="button" class="te-gap-reading" data-act="quota-gap"
    data-gap-row="${html(owner)}" data-gap-window="${html(id)}"
    aria-label="${html(gap.label)}" aria-pressed="${gap.pressed}">${reading}</button>` : reading;
  return `<span class="te-value${secondary ? ' te-secondary' : ''}${muted ? ' te-muted' : ''}" data-role="quota-value" data-reading="${html(owner + ':' + id)}"
      ${current !== undefined ? `data-reading-value="${current}" ${unit ? 'data-reading-unit="%"' : ''}` : ''}
      data-remaining="${remaining}" data-reset="${reset}" data-reading-owner="${html(owner)}">
      <span class="te-reading-clip">${prefix ? `<span class="te-used-percent">${html(prefix)} </span>` : ''}${button}${basis ? `<span class="te-used-percent"> ${html(basis)}</span>` : ''}${compactWindow ? `<small class="te-window-name" title="${html(compactWindow)}">${html(compactWindow)}</small>` : ''}
      ${warning ? '<i class="te-badge te-warning">!</i>' : ''}</span>
      ${bar(remaining, 12, needle)}
      ${detailHTML(detail)}</span>`;
}

function rowName(row: ReturnType<typeof projectWindow>) {
  return row.muted ? `<span class="te-muted">${html(row.name)}</span>` : html(row.name);
}

export function windowRow(line: ReturnType<typeof projectWindow>) {
  return `<div class="te-window-row" role="row"><span class="te-window-label" role="rowheader">
      <b>${rowName(line)}</b>${line.period ? `<small>${html(line.period)}</small>` : ''}</span>
      <span role="cell">${readingHTML(line.reading)}</span>
      <span class="te-muted" role="cell">${html(line.pace)}</span></div>`;
}

function singleHTML(line: Extract<QuotaLine, { kind: 'single' }>) {
  const { windows, reserve, balance, scrolls, label, history, spend } = line.detail;
  const rows = windows.map(window => {
    const { weeks } = window;
    return `<div class="te-home-window-row te-window-row" role="row"><span class="te-home-window-label" role="rowheader">
      <b class="te-home-line-one">${rowName(window)}</b><small class="te-home-line-two" title="${html(window.period)}">${html(window.period)}</small>
      </span><span role="cell">${readingHTML(window.reading)}</span>
      <span class="te-home-window-note" role="cell"><small class="te-home-line-one${window.basis || window.verdict && !window.verdict.muted ? ' te-home-fact' : ''}">${html(window.note)}</small>${
        weeks ? ` <small data-role="quota-weeks" class="te-home-line-two" title="${html(weeks.title)}">${html(weeks.text)}</small>` :
        window.basis ? ` <small class="te-home-line-two">${html(window.basis)}</small>` : ''}</span></div>`;
  });
  if (reserve) rows.push(`<div class="te-home-window-row" role="row">
    <span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">${reserve.label}</b></span>
    <span class="te-home-reserve" role="cell">${reserve.count === null ? '' : `<b class="te-home-line-one">${reserve.count}<sup>${reserve.unit}</sup></b>`}</span>
    <span class="te-home-window-note" role="cell"><small class="te-home-line-one">${html(reserve.deadline)}</small></span></div>`);
  if (balance) rows.unshift(`<div class="te-home-window-row" data-role="quota-home-balance" role="row">
    <span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">${html(balance.label)}</b></span>
    <span class="te-value te-payg-value" role="cell"><span class="te-reading-clip"><b>${html(balance.amount)}</b></span>${balance.billing ? `<small>${html(balance.billing)}</small>` : ''}</span>
    <span class="te-home-window-note" role="cell"><small class="te-home-line-one">${html(balance.read)}</small></span></div>`);
  rows.push(...historyRows(history));
  for (const item of spend) rows.push(`<div class="te-home-window-row" role="row" data-role="quota-spend" data-range="${item.range}">
    <span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">${html(item.label)}</b></span>
    <span class="te-quota-history" role="cell"><b class="te-home-line-one">${html(item.amount)}</b>
    <small class="te-home-line-two" title="${html(item.title)}">${html(item.note)}</small></span></div>`);
  const readings = scrolls ? rows.map((row, index) => row.replace('role="row"', `role="row" data-reading-row="window:${index}" tabindex="-1"`)) : rows;
  return `<div class="te-home-single te-home-window-scroll${line.stale ? ' stale' : ''}" role="rowgroup"
        data-role="quota-home-window-scroll" data-scope="${html(line.id)}" aria-label="${html(label)}"
        ${scrolls ? ' tabindex="0"' : ''}>${readings.join('')}</div>`;
}

const neverReadMark = '<span class="te-value te-secondary" data-role="never-read"><span class="te-reading-clip"><b><i class="te-badge" aria-hidden="true">?</i></b></span></span>';

function cellsHTML(line: Exclude<QuotaLine, { kind: 'single' | 'lost' }>) {
  if (line.kind === 'consent') return `<button type="button" class="te-consent-link"
          data-act="consent-review:${html(line.tool)}">${line.hint}
          ${locationsHTML(line.locations)}</button>`;
  if (line.kind === 'wallet') {
    const balance = line.lost ? neverReadMark : line.amount === null ? missingMark :
      `<span class="te-value te-payg-value"><span class="te-reading-clip"><b>${html(line.amount)}</b></span><small>${html(line.label)}</small></span>`;
    return `<div class="te-home-quota-cell" role="cell">${balance}</div><div class="te-home-quota-cell" role="cell"><span class="te-missing"></span></div><div class="te-home-usage-value" role="cell" data-role="quota-home-usage"><span class="te-value te-payg-value te-payg-copy"><span class="te-reading-clip"><b>${line.billing}</b></span><small>${line.reset}</small></span></div>`;
  }
  const { credits } = line;
  const style = credits?.muted ? ['te-monthly-credits', 'te-muted'] : ['te-monthly-credits'];
  const monthly = credits ? `<span class="${style.join(' ')}">${html(credits.amount)}</span>` : '';
  const verdict = line.verdict;
  const answer = credits?.noLimit ? `<small class="te-home-line-one">${html(credits.noLimit)}</small>` :
    verdict ? `<span title="${html(verdict.title)}"><small class="te-home-line-one${verdict.muted ? '' : ' te-home-fact'}"${verdict.compact ?
    ` data-short="${html(verdict.compact)}" data-full="${html(verdict.text)}"` : ''}>${html(verdict.text)}</small>
    <small class="te-home-line-two">${html(verdict.detail)}</small></span>` : readingHTML(line.extra);
  const cells = line.cells.map((cell, index) => `<div class="te-home-quota-cell" role="cell">${index === 0 && line.lost ? neverReadMark : readingHTML(cell)}${index === 1 ? monthly : ''}</div>`).join('');
  return cells + `<div class="te-home-usage-value" role="cell" data-role="quota-verdict">${answer}</div>`;
}

export function rowsHTML(lines: QuotaLine[]) {
  return lines.map(line => {
    if (line.kind === 'single') return singleHTML(line);
    const { id, index, status, compact, spare, name, linked, stale } = line;
    const fallback = spare ? ` data-spare="${html(spare)}"` : '';
    const statusHTML = compact ?
      `<small class="te-name" title="${html(status)}" data-compact="${html(compact)}"${fallback}>${html(status)}</small>` : nameHTML(status, 'small');
    const summary = `<strong>${brand(line.brand, name)}<span>
        ${leadName(nameHTML(name, 'span', 'te-reading-name'), linked)}
        ${statusHTML}</span></strong>`;
    if (line.kind === 'lost') return `<div class="te-reading" role="row">${summary}</div>`;
    const key = index === undefined ? '' : ` data-lcd-key="${index}"${linked ? leadRow(id, id) : ''}`;
    return `<div role="row" class="te-reading${stale ? ' stale' : ''} te-quota-home-row"${key}>${key ? '<i class="te-home-tick" data-role="quota-home-tick" aria-hidden="true"></i>' : ''}${summary}
        ${cellsHTML(line)}</div>`;
  }).join('');
}

function tapeLine(line: Extract<Conclusion, { kind: 'tape' }>) {
  const { event, state, stamp, preview, factName, heading, count, clock, more, note, shape, title, spoken, member } = line;
  const label = factName ? nameHTML(factName, 'span', 'te-tape-event-name') : '';
  const name = !label ? '' : event?.forecast ? `<span class="te-lead-name">${label} <span aria-hidden="true">›</span></span> ` :
    leadName(label, !!member) + ' ';
  const announced = event?.announced ? ' data-announced' + (event.shorter ?
    ` data-unpaged="${html(event.shorter.unpaged)}" data-brief="${html(event.shorter.brief)}"` : '') : '';
  const eventHTML = event ? `<i class="te-tape-event-mark" data-mark="${event.mark}" aria-hidden="true"></i>${
    name}<span${
    event.compact ? `${event.forecast ? ' data-role="deck-run-out"' : ''} data-compact="${html(event.compact)}" title="${html(event.text + event.basis)}"` : ''}${announced}${event.paid ? ' data-paid' : ''} data-estimate="${event.estimate}">${html(event.text)}</span>${event.basis ? `<small data-role="pace-basis">${html(event.basis)}</small>` : ''}` : '';
  const stateHTML = state ? `${name}<span data-role="tape-state" data-compact="${html(state.compact)}" data-tight="${html(state.tight)}"${state.model ? ` data-model="${html(state.model)}"` : ''}${
    state.hourless ? ` data-hourless="${html(state.hourless)}"` : ''} title="${html(state.full)}" data-estimate="${state.estimate}">${html(state.full)}</span>` : '';
  const plate = clock ? ` data-whole="${html(stamp)}" data-clock="${html(clock)}"` : '';
  const stampHTML = `<span class="te-tape-preview"><span data-role="tape-preview-word">${preview}</span> <span class="te-tape-plate"${plate}>${html(stamp)}</span></span>`;
  const headingHTML = count ? `<span data-compact="${html(count)}" title="${html(heading)}">${html(heading)}</span>` : html(heading);
  const separator = state ? '<span data-role="tape-separator"> · </span>' : factName ? ' ' : ' · ';
  const fact = eventHTML || stateHTML || html(line.available);
  const factHTML = stamp ? stampHTML + (fact ? separator + fact : '') : eventHTML || headingHTML;
  const detail = more ? `<small class="te-conclusion-more"> · <span${note ? ' class="te-tape-note"' : ''}>${html(more)}</span></small>` : '';
  const navigation = `<span class="te-tape-event-controls">
      ${line.back ? `<button type="button" class="te-tape-back" data-act="tape-now">${line.back}</button>` : ''}
      <button type="button" data-act="tape-previous" aria-label="${line.previous}"${stamp ? '' : ' disabled'}><i aria-hidden="true"></i></button>
      <button type="button" data-act="tape-next" aria-label="${line.following}"${line.hasNext ? '' : ' disabled'}><i aria-hidden="true"></i></button></span>`;
  const link = member ? leadRow('conclusion', member) + ' data-act="tape-member"' : '';
  return `<h2 class="te-quota-conclusion${shape}" title="${html(title)}"${link}${spoken ? ` data-fact="${html(spoken)}"` : ''}>${factHTML}${detail}</h2>${navigation}` +
    (line.strip ? renderTape(line.strip) : '');
}

export function renderConclusion(c: TE, line: Conclusion) {
  switch (line.kind) {
    case 'comparison': return compare(c, line.key);
    case 'consent': return renderConsent(line.panel);
    case 'failure': return renderFailure(line.failure);
    case 'empty': return '';
    case 'message': return `<h2${line.role ? ` data-role="${line.role}"` : ''}>${html(line.title)}</h2>${line.note ? `<p class="te-muted">${html(line.note)}</p>` : ''}${line.button ? `<button type="button" data-primary data-act="subscriptions">${line.button}</button>` : ''}`;
    case 'tape': return tapeLine(line);
    case 'exhausted':
    case 'projected': {
      const caption = `<span title="${html(line.caption)}">${html(line.caption)}</span>`;
      const cover = `<p class="te-tape-note te-muted">${html(line.cover)}</p>`;
      if (line.kind === 'exhausted') return `<section data-role="te-quota-gap"><h2 class="te-gap-caption">${caption}
      <small>${html(line.gap)}</small></h2>
      ${cover}
      ${renderTape(line.tape)}</section>`;
      return `<section data-role="te-quota-gap"><h2 class="te-gap-caption">${caption}</h2>
    ${cover}
    <div class="te-gap-track"><i class="te-gap-run" data-tape-right="${100 - line.position}%"></i>
      <i class="te-gap-dot" data-tape-left="${line.position}%" title="${html(line.expected)}"></i>
      <i class="te-gap-band" data-tape-left="${line.position}%" title="${line.gap}"></i>
      <i class="te-gap-reset" data-role="te-gap-reset" title="${html(line.recovery)}"></i></div></section>`;
    }
  }
}

export function renderQuota(c: TE, page: QuotaPage) {
  const { labels, busy, plan, named } = page;
  return {
    heading: page.heading,
    titleForms: (heading: string, paged: boolean) => {
      const forms = page.forms(heading, paged);
      return forms.length ? `data-forms="${html(JSON.stringify(forms))}"${named ? ` data-name="${html(named)}"` : ''}` : '';
    },
    labels: labels ? `<div class="te-column-labels te-quota-home-labels"><span></span><small>${labels.short}</small><small>${labels.long}</small>
            <small data-role="quota-home-usage-header" title="${html(labels.title)}">${html(labels.verdict)}</small></div>` : '',
    header: busy || plan ? () => busy ? `<small class="te-home-plan" role="status">${busy}</small>` : nameHTML(plan, 'small', 'te-home-plan') : undefined,
    get top() { return rowsHTML(page.rows); },
    get lower() { return renderConclusion(c, page.conclusion); },
  };
}

export function createQuotaPage(): TEPage {
  return {
    id: 'quota',
    render(c, v) {
      return renderQuota(c, pagesFor(c.model).quotaPage(c, v, () => quotaScale(c)));
    },
  };
}
