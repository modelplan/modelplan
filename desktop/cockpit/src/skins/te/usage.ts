// SPDX-License-Identifier: MIT
import { lastColumnHTML, leadName, leadRow, modelNameHTML, nameHTML, unlistedHTML, unlistedNameHTML } from './label.js';
import { presentUsage, type UsagePresentation } from '../../display/usage-presentation.js';
import type { QuotaRow } from './quota.js';
import { escapeHTML as html } from './tape.js';
import { historyNoticeHTML, historySettingsHTML } from './usage-data.js';
import { shareText as shareLabel, type UsagePageModel } from '../../display/usage.js';
import { standaloneUsage } from '../../display/standalone.js';
export { subscriptionUsageTotals, usageSlots } from '../../display/usage.js';

// Standalone callers historically consume an HTML-safe share.
export const shareText = (value: number) => html(shareLabel(value));

type RowLabel = (row: QuotaRow) => string;
export const usageHTML = standaloneUsage(renderUsage);

export function renderUsage(view: UsagePageModel, brand: RowLabel, shareBar: (value: number) => string,
    lowerCovered = false) {
  const { range, locale, selected, scopeLabel, retained, usageUnit, maximum,
    greyBars, greyDrawn, trendSize, modelNames, start, recordedSince, conclusion } = view;
  const presentation = presentUsage(view, lowerCovered);
  const { date, dateAbove, unboundHeading, unboundRows, chartSlots, estimate, allTotal } = presentation;
  const waiting = historyNoticeHTML(view.waiting);
  const trendHTML = (trend?: number[]) => {
    if (!trend) return '';
    const max = Math.max(1, ...trend);
    return `<svg data-role="te-usage-trend" viewBox="0 0 ${trendSize * 5} 20" preserveAspectRatio="none" aria-hidden="true">${trend.map((tokens, index) => {
      const height = Math.max(1, Math.round(tokens / max * 20));
      return `<rect x="${index * 5}" y="${20 - height}" width="3.4" height="${height}" data-tokens="${tokens}"
        data-current="${index === presentation.trendCurrent}" data-last="${index === trendSize - 1}" data-future="${index >= presentation.trendFuture}"/>`;
    }).join('')}</svg>`;
  };
  const line = (entry: UsagePresentation['entries'][number]) => {
    const { key, name, member, modelID } = entry;
    const mark = entry.brand ? brand(entry.brand) : '';
    if (entry.kind === 'local') {
      const link = leadRow('local:' + (modelID ?? key), member, modelID);
      const head = mark + leadName(nameHTML(name, 'b'), !!link) + (entry.detail === undefined ? '' : nameHTML(entry.detail, 'small'));
      return localRow(key, head, entry, link);
    }
    const { value, share, missing, price, marker, tier, recommended } = entry;
    const [digits, suffix] = entry.number ?? ['', ''];
    const reading = value ? `<span class="te-value" data-reading="${html('usage:' + range + ':' + key)}"
      ${entry.current ? `data-reading-value="${value.tokens}" data-reading-unit="${entry.unit}:${suffix}"` : ''}>
      <span class="te-reading-clip"><b><span data-role="reading-number">${digits}<sup>${suffix}</sup></span></b></span>
      ${share === null ? '' : `${shareBar(share)}<small class="te-usage-caption">${html(entry.caption)}</small>`}</span>` :
      `<span class="te-muted"${missing?.title ? ` title="${html(missing.title)}"` : ''}>${html(missing?.text)}</span>${
        missing?.sourceTitle ? `<small class="te-usage-caption" title="${html(missing.sourceTitle)}">${html(entry.missingSource)}</small>` : ''}`;
    const title = marker ? unlistedNameHTML(name, marker, 'b') :
      entry.published ? modelNameHTML(name, modelNames, 'b') : nameHTML(name, 'b');
    const detail = marker ? unlistedHTML(marker, tier) : tier ?
      `<small data-role="te-usage-effort">${recommended ? '<i class="star">★</i>' : ''}${html(tier)}</small>` :
      entry.detail === undefined ? '' : nameHTML(entry.detail, 'small');
    const link = leadRow(key, member, modelID);
    return `<div class="te-usage-row${entry.stale ? ' stale' : ''}" role="row"${link}>
      <div class="te-usage-name" role="rowheader">${mark}${leadName(title, !!link)}${detail}</div>
      <div role="cell">${trendHTML(entry.trend)}</div>
      <div role="cell">${reading}</div><div class="te-usage-price" role="cell">${price ? `<b>${html(price)}</b>` : ''}</div></div>`;
  };
  const localRow = (key: string, head: string, entry: Extract<UsagePresentation['entries'][number], { kind: 'local' }>, link: string) => {
    const { tokens, caption, number: [digits, suffix] } = entry;
    return `<div class="te-usage-row" role="row"${link}><div class="te-usage-name" role="rowheader">${head}</div>
        <div role="cell"></div><div role="cell"><span class="te-value" data-reading="${html('usage:' + range + ':' + key)}" ${entry.current ? `data-reading-value="${tokens}"` : ''}>
        <span class="te-reading-clip"><b><span data-role="reading-number">${digits}<sup>${suffix}</sup></span></b></span>
        <small class="te-usage-caption te-local-caption">${html(caption)}</small></span></div><div role="cell"></div></div>`;
  };
  const entries = presentation.entries.map(line);

  if (view.emptyPage) {
    return { scopeLabel, labels: '', top: `<p class="te-muted te-usage-empty">${waiting || html(view.emptyPage)}</p>`, lower: '' };
  }

  const staleLabel = presentation.staleLabel ? `<span data-role="te-usage-price-stale">${html(presentation.staleLabel)}</span>` : '';
  const uncountedLocal = presentation.localExclusion ? `<span data-role="te-usage-local-excluded">${html(presentation.localExclusion)}</span>` : '';
  if (unboundHeading) {
    const heading = unboundHeading.title ? `<b${greyBars ? ' class="te-usage-grey-key"' : ''}>${html(unboundHeading.title)}</b><br>` : '';
    entries.push(`<p class="te-muted" data-role="te-usage-unbound">${heading}${html(unboundHeading.text)}</p>`);
    for (const { source, value, name, current, number: [digits, suffix], price } of unboundRows) {
      entries.push(`<div role="row" class="te-usage-row"><div class="te-usage-name" role="rowheader">${nameHTML(name, 'b')}</div><div></div>
        <div role="cell"><span class="te-value" data-reading="usage:${range}:unbound:${html(source)}"
          ${current ? `data-reading-value="${value.tokens}" data-reading-unit="${usageUnit}"` : ''}>
          <span class="te-reading-clip"><b><span data-role="reading-number">${digits}<sup>${suffix}</sup></span></b></span>
        </span></div><div class="te-usage-price" role="cell"><b>${html(price)}</b></div></div>`);
    }
  }
  const peakLabel = presentation.peak ? `<span class="te-usage-peak">${html(presentation.peak)}</span>` : '';
  // A short record leaves too little room in the heading for the local-count note and the price warning, and on a
  // kept All total for the peak legend too.
  const notesBelow = !!start;
  const peakBelow = notesBelow && !selected && retained;
  const notes = notesBelow ? [uncountedLocal, staleLabel, peakBelow ? peakLabel : ''].filter(Boolean) : [];
  const absent = presentation.absent.map(historyNoticeHTML).filter(Boolean);
  // One line cannot hold both: what the total is missing comes first, on a line of its own.
  // The chart names its second series and says that the total leaves it out, in view without scrolling the list above.
  const key = presentation.unboundKey ? `<span data-role="te-usage-key"${greyBars ? ' class="te-usage-grey-key"' : ''}>${
    html(presentation.unboundKey)}</span>` : '';
  const footLines = [[key], ...notes.length && absent.length ? [absent, notes] : [[html(recordedSince), ...notes, ...absent]]]
    .map(line => line.filter(Boolean)).filter(line => line.length);
  const foot = footLines.map(line => line.join(' · ')).join('<br>');
  // The chart stands on y 328 with its labels on y 344. Seven days and five weeks leave room for each column's amount above it.
  const labelled = range !== 'today';
  const chart = chartSlots.map(slot => {
    const { bar, unconfirmed, peak } = slot;
    const reach = (labelled ? 45 : 58) - (foot ? 14 * footLines.length : 0);
    const height = Math.round(bar.tokens * reach / maximum);
    const greyHeight = Math.round(unconfirmed.tokens * reach / maximum);
    return `<div class="te-usage-slot" data-peak="${peak}"${greyDrawn ? ' data-split' : ''}>
      ${unconfirmed.tokens ? `<div data-role="te-usage-unconfirmed" data-height="${greyHeight}"
        title="${html(slot.unconfirmedTitle)}"></div>` : ''}
      ${slot.showBar ? `<div data-role="te-usage-bar" data-current="${slot.current}" data-future="${slot.future}"
        data-height="${height}" title="${html(slot.title)}"></div>` : ''}
      <span>${html(slot.label)}</span>${slot.amount ? `<small class="te-usage-amount">${html(slot.amount)}</small>` : ''}</div>`;
  }).join('');
  const retainedLabel = date ? `<span data-role="te-usage-retained" title="${html(date.full)}">${html(date.short)}</span>` : '';
  const qualifiers = [dateAbove ? '' : retainedLabel, notesBelow ? '' : uncountedLocal, html(allTotal),
    html(estimate), notesBelow ? '' : staleLabel, peakBelow ? '' : peakLabel];
  const message = [presentation.waitingMessage ? waiting : '', html(presentation.message)].filter(Boolean).join(' · ');
  const title = view.permissionTitle ? ` title="${html(view.permissionTitle)}"` : '';
  const content = view.lower === 'chart' ? `<div class="te-usage-bars">${chart}</div>` :
    view.lower === 'settings' ? historySettingsHTML(html(view.settingsNotice), locale, title) : `<p class="te-muted"${title}>${message}</p>`;
  return {
    scopeLabel,
    labels: `<div class="te-usage-labels"><span></span><small>${html(presentation.interval)}</small>
      <small>${html(view.columnUnit)}</small>${dateAbove ?
        `<small class="te-usage-date">${retainedLabel}</small>` : lastColumnHTML(presentation.priceLabel, selected, locale)}</div>`,
    top: `<div role="rowgroup" data-role="te-usage-rows" class="te-usage-rows">${entries.join('') ||
      (view.emptyRows ? `<p>${html(view.emptyRows)}</p>` : '')}</div>`,
    lower: `<section class="te-usage-chart" data-role="te-usage-chart" data-range="${range}"${foot ? footLines.length > 1 ? ' data-foot="2"' : ' data-foot' : ''}>
      <h2${view.showOwnKey ? ' class="te-usage-own-key"' : ''}>${html(conclusion)} <small>${qualifiers.filter(Boolean).join(' · ')}</small></h2>
      ${content}
      ${foot ? `<p class="te-muted te-usage-waiting" data-role="te-usage-waiting">${foot}</p>` : ''}</section>`,
  };
}
