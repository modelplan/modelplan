// SPDX-License-Identifier: MIT
import type { projectQuotaHistory } from '../../display/quota-history.js';
import { escapeHTML as html } from './label.js';

/** The time the English text ends with keeps its words beside it where that text takes two lines. */
const timeTogether = (text: string) => html(text)
  .replace(/(?:(?:since|as of) )?\d{1,2}:\d{2}(?: to \d{1,2}:\d{2})?$/, '<span class="te-time-words">$&</span>');

export function historyRows({ today, days }: ReturnType<typeof projectQuotaHistory>) {
  const rows: string[] = [];
  if (today) rows.push(`<div class="te-home-window-row" role="row" data-role="quota-today" title="${html(today.title)}">
    <span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">${html(today.label)}</b></span>
    <span class="te-quota-history" role="cell"><b class="te-home-line-one${today.muted ? ' te-muted' : ''}">${timeTogether(today.text)}</b></span></div>`);
  if (days) rows.push(`<div class="te-home-window-row" role="row" data-role="quota-days" title="${html(days.title)}">
    <span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">${html(days.label)}</b>
    <small class="te-home-line-two">${html(days.caption)}</small></span>
    <span class="te-quota-history" role="cell"><small class="te-home-line-one">${days.items.map(item =>
      `<span title="${html(item.title)}"><span class="te-muted">${html(item.date)}</span> ${html(item.text)}</span>`).join('\u00a0· ')}</small>
    <small class="te-home-line-two">${html(days.total)}</small></span></div>`);
  return rows;
}
