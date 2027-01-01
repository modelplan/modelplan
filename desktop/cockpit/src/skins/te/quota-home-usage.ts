// SPDX-License-Identifier: MIT
import type { projectQuotaHistory } from '../../display/quota-history.js';
import { escapeHTML as html } from './label.js';

export function historyRows({ today, days }: ReturnType<typeof projectQuotaHistory>) {
  const rows: string[] = [];
  if (today) rows.push(`<div class="te-home-window-row" role="row" data-role="quota-today" title="${html(today.title)}">
    <span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">${html(today.label)}</b></span>
    <span class="te-quota-history" role="cell"><b class="te-home-line-one${today.muted ? ' te-muted' : ''}">${html(today.text)}</b></span></div>`);
  if (days) rows.push(`<div class="te-home-window-row" role="row" data-role="quota-days" title="${html(days.title)}">
    <span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">${html(days.label)}</b>
    <small class="te-home-line-two">${html(days.caption)}</small></span>
    <span class="te-quota-history" role="cell"><small class="te-home-line-one">${days.items.map(item =>
      `<span title="${html(item.title)}"><span class="te-muted">${html(item.date)}</span> ${html(item.text)}</span>`).join(' · ')}</small>
    <small class="te-home-line-two">${html(days.total)}</small></span></div>`);
  return rows;
}
