// SPDX-License-Identifier: MIT
import type { UsageLines } from '../../display/quota-usage.js';
import { escapeHTML as html, leadName, unlistedHTML } from './label.js';

type Usage = ReturnType<UsageLines['column']>;
type Detail = ReturnType<UsageLines['detailRows']>[number];

function reading(value: Usage) {
  const title = value.title ? ` title="${html(value.title)}"` : '';
  const first = value.lines ?
    value.lines.map((line, index) => `<small class="te-home-line-${index ? 'two' : 'one'}"${title}>${html(line)}</small>`).join('') :
    `<b class="te-home-line-one${value.muted ? ' te-muted' : ''}"${title}>${html(value.amount)}${value.spaced ? ' ' : ''}${value.unit || value.spaced ? `<sup>${html(value.unit)}</sup>` : ''}</b>`;
  const second = value.second;
  if (!second) return first;
  const tip = 'title' in second && second.title ? ` title="${html(second.title)}"` : '';
  const role = 'dated' in second && second.dated ? ' data-role="quota-home-as-of"' : '';
  return first + `<small class="te-home-line-two"${role}${tip}>${html(second.text)}</small>`;
}

export function usageColumn(value: Usage) {
  return `<div class="te-home-usage-value" data-role="quota-home-usage" role="cell">${reading(value)}</div>`;
}

export function usageDetail({ info, range, committedRange, page, reading: value }: Detail) {
  const model = info?.full ? `<small class="te-home-line-one${info.marker ? ' te-home-unlisted' : ''}" title="${html(info.full)}" aria-label="${html(info.spoken)}">${
    info.marker ? `<span class="te-name">${info.prefix} ${html(info.short)}</span>${unlistedHTML(info.marker, info.effort)}` :
      info.prefix + ' ' + html(info.short) + (info.effort ? ' ' + (info.star ? '<i>★</i>' : '') + html(info.effort) : '')}</small>` : '';
  const detail = info ? `<span class="te-home-usage-detail" role="cell">${model}<small class="te-home-line-two">${info.share ? html(info.share) + ' · ' : ''}<button type="button" data-act="page1">${html(info.link)}</button></small></span>` : '';
  return `<div class="te-home-window-row te-home-single-usage" data-role="quota-home-single-usage" data-range="${committedRange}" data-lead="usage:${committedRange}"${info ? '' : ' data-act="page1"'} tabindex="-1" role="row"><span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">${leadName(html(range), true)}</b><small class="te-home-line-two">${html(page)}</small></span><span class="te-home-usage-value" role="cell">${reading(value)}</span>${detail}</div>`;
}
