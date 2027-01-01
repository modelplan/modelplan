// SPDX-License-Identifier: MIT
import { lastColumnHTML, leadName, leadRow, modelNameHTML, nameHTML, unlistedHTML, unlistedNameHTML } from './label.js';
import { estCostText } from '../../prototype-cost.js';
import { teHomeQuotaWords } from '../../strings/te/quota.js';
import { teWhereWords } from '../../strings/te/where.js';
import { teUsageWords } from '../../strings/te/usage.js';
import { effortMark } from './dot.js';
import type { QuotaRow } from './quota.js';
import { escapeHTML as html } from './tape.js';
import { historyNoticeHTML, historySettingsHTML, usageNumber } from './usage-data.js';
import { shareText, type UsageCount, type UsagePageModel } from '../../display/usage.js';
import { standaloneUsage } from '../../display/standalone.js';
export { shareText, subscriptionUsageTotals, usageSlots } from '../../display/usage.js';

const usagePrice = (value: UsageCount) => value.priced > 0 ? estCostText(value.usd) ?? '' : '';

type RowLabel = (row: QuotaRow) => string;
export const usageHTML = standaloneUsage(renderUsage);

export function renderUsage(view: UsagePageModel, brand: RowLabel, shareBar: (value: number) => string,
    lowerCovered = false) {
  const { range, locale, selected, unsubscribed, delivery, scopeLabel, retained, hasTotals, total,
    usageUnit, greyUnit, cost, publicationStale, showUnbound, unboundRows, reason, unbound,
    chartSlots, maximum, greyBars, greyDrawn, trendSize, current,
    modelNames, someModelsMissing, elsewhere, start, recordedSince, allTotal, conclusion } = view;
  const words = teUsageWords[locale];
  const waiting = { ...view.waiting, markup: historyNoticeHTML(view.waiting) };
  const uncounted = { ...view.uncounted, markup: historyNoticeHTML(view.uncounted) };
  const amount = (value: UsageCount) => usageNumber(value.tokens).join('');
  const trendHTML = (trend?: number[]) => {
    if (!trend) return '';
    const max = Math.max(1, ...trend);
    return `<svg data-role="te-usage-trend" viewBox="0 0 ${trendSize * 5} 20" preserveAspectRatio="none" aria-hidden="true">${trend.map((tokens, index) => {
      const height = Math.max(1, Math.round(tokens / max * 20));
      return `<rect x="${index * 5}" y="${20 - height}" width="3.4" height="${height}" data-tokens="${tokens}"
        data-current="${!retained && index === current}" data-last="${index === trendSize - 1}" data-future="${range === 'today' && !retained && index > current}"/>`;
    }).join('')}</svg>`;
  };
  const line = (entry: UsagePageModel['entries'][number]) => {
    const { key, name, member, modelID } = entry;
    const mark = entry.brand ? brand(entry.brand) : '';
    if (entry.kind === 'local') {
      const link = leadRow('local:' + (modelID ?? key), member, modelID);
      const head = mark + leadName(nameHTML(name, 'b'), !!link) + (entry.detail === undefined ? '' : nameHTML(entry.detail, 'small'));
      return localRow(key, head, entry, link);
    }
    const { value, share, missing, effort } = entry;
    const price = value && usagePrice(value);
    const [digits, suffix] = value ? usageNumber(value.tokens) : ['', ''];
    const reading = value ? `<span class="te-value" data-reading="${html('usage:' + range + ':' + key)}"
      ${entry.current ? `data-reading-value="${value.tokens}" data-reading-unit="${entry.unit}:${suffix}"` : ''}>
      <span class="te-reading-clip"><b><span data-role="reading-number">${digits}<sup>${suffix}</sup></span></b></span>
      ${share === null ? '' : `${shareBar(share)}<small class="te-usage-caption">${words.share}${shareText(share)}</small>`}</span>` :
      `<span class="te-muted"${missing?.title ? ` title="${html(missing.title)}"` : ''}>${missing?.text}</span>${
        missing?.sourceTitle ? `<small class="te-usage-caption" title="${html(missing.sourceTitle)}">${teHomeQuotaWords[locale].noUsageSource}</small>` : ''}`;
    const marker = entry.unlisted ? teWhereWords[locale].unlistedModel : '';
    const title = marker ? unlistedNameHTML(name, marker, 'b') :
      entry.published ? modelNameHTML(name, modelNames, 'b') : nameHTML(name, 'b');
    const observedEffort = entry.observedEffort;
    const detail = marker ? unlistedHTML(marker, observedEffort ? effortMark(observedEffort) : '') : selected ? effort && effort.current ?
      `<small data-role="te-usage-effort">${effort.recommended ? '<i class="star">★</i>' : ''}${html(effortMark(effort.current))}</small>` : '' :
      nameHTML(entry.detail ?? '', 'small');
    const link = leadRow(key, member, modelID);
    return `<div class="te-usage-row${entry.stale ? ' stale' : ''}" role="row"${link}>
      <div class="te-usage-name" role="rowheader">${mark}${leadName(title, !!link)}${detail}</div>
      <div role="cell">${trendHTML(entry.trend)}</div>
      <div role="cell">${reading}</div><div class="te-usage-price" role="cell">${price ? `<b>${html(price)}</b>` : ''}</div></div>`;
  };
  const localRow = (key: string, head: string, entry: Extract<UsagePageModel['entries'][number], { kind: 'local' }>, link: string) => {
    const { tokens, partial, caption } = entry;
    const [digits, suffix] = usageNumber(tokens);
    return `<div class="te-usage-row" role="row"${link}><div class="te-usage-name" role="rowheader">${head}</div>
        <div role="cell"></div><div role="cell"><span class="te-value" data-reading="${html('usage:' + range + ':' + key)}" ${entry.current ? `data-reading-value="${tokens}"` : ''}>
        <span class="te-reading-clip"><b><span data-role="reading-number">${digits}<sup>${suffix}</sup></span></b></span>
        <small class="te-usage-caption te-local-caption">${html(caption)} · ${html(partial ? words.incomplete : words.localObserved)}</small></span></div><div role="cell"></div></div>`;
  };
  const entries = view.entries.map(line);

  if (view.emptyPage) {
    return { scopeLabel, labels: '', top: `<p class="te-muted te-usage-empty">${waiting.markup || html(view.emptyPage)}</p>`, lower: '' };
  }

  const price = usagePrice(total);
  // The engine decides whether the publication behind these prices is stale (cost.publicationStale).
  const staleLabel = price && publicationStale ? `<span data-role="te-usage-price-stale">${html(words.priceStale)}</span>` : '';
  // Local counts are in no total: the line says so, and then claims no "All {n}".
  const uncountedLocal = view.showLocalExclusion ? `<span data-role="te-usage-local-excluded">${html(words.localExcluded)}</span>` : '';
  if (showUnbound) {
    const copy = teWhereWords[locale];
    const notice = `${copy.unboundHistory} · ${reason}`;
    const heading = selected ? `<b${greyBars ? ' class="te-usage-grey-key"' : ''}>${copy.unboundHistory} · ${amount(unbound)} ${greyUnit}</b><br>${html(reason)}` : html(notice);
    entries.push(`<p class="te-muted" data-role="te-usage-unbound">${heading}</p>`);
    for (const { source, value, name, current } of unboundRows) {
      entries.push(`<div role="row" class="te-usage-row"><div class="te-usage-name" role="rowheader">${nameHTML(name, 'b')}</div><div></div>
        <div role="cell"><span class="te-value" data-reading="usage:${range}:unbound:${html(source)}"
          ${current ? `data-reading-value="${value.tokens}" data-reading-unit="${usageUnit}"` : ''}>
          <span class="te-reading-clip"><b><span data-role="reading-number">${usageNumber(value.tokens)[0]}<sup>${usageNumber(value.tokens)[1]}</sup></span></b></span>
        </span></div><div class="te-usage-price" role="cell"><b>${html(usagePrice(value))}</b></div></div>`);
    }
  }
  const peakLabel = view.showPeak ? `<span class="te-usage-peak">${words.peak}</span>` : '';
  // A short record leaves too little room in the heading for the local-count note and the price warning, and on a
  // kept All total for the peak legend too.
  const notesBelow = !!start;
  const peakBelow = notesBelow && !selected && retained;
  const notes = notesBelow ? [uncountedLocal, staleLabel, peakBelow ? peakLabel : ''].filter(Boolean) : [];
  const absent = hasTotals ? [elsewhere ? waiting.markup : '', uncounted.markup].filter(Boolean) : [];
  // One line cannot hold both: what the total is missing comes first, on a line of its own.
  // The chart names its second series and says that the total leaves it out, in view without scrolling the list above.
  const key = view.showUnboundKey ? `<span data-role="te-usage-key"${greyBars ? ' class="te-usage-grey-key"' : ''}>${
    html([teWhereWords[locale].unboundHistory, amount(unbound) + ' ' + greyUnit, words.notInTotal].join(' · '))}</span>` : '';
  const footLines = [[key], ...notes.length && absent.length ? [absent, notes] : [[recordedSince, ...notes, ...absent]]]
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
        title="${html(slot.name + ' · ' + teWhereWords[locale].unboundHistory + ' · ' + amount(unconfirmed) + ' ' + greyUnit)}"></div>` : ''}
      ${slot.showBar ? `<div data-role="te-usage-bar" data-current="${slot.current}" data-future="${slot.future}"
        data-height="${height}" title="${html(slot.name + ' · ' + slot.description)}"></div>` : ''}
      <span>${html(slot.label)}</span>${labelled && bar.tokens ? `<small class="te-usage-amount">${amount(bar)}</small>` : ''}</div>`;
  }).join('');
  const estimate = price ? price + ' ' + words.estimate : '';
  // D895 B2, as on Quota: the date leaves out the year and the hover text keeps it. It leads the grey part, so a long
  // line loses the peak legend or the price note, never the day of the figures.
  const asOf = (options: Intl.DateTimeFormatOptions) => html(words.asOf.replace('{date}', delivery.toLocaleDateString(locale, options)));
  const retainedLabel = view.showDate ? `<span data-role="te-usage-retained" title="${
    asOf({ year: 'numeric', month: 'short', day: 'numeric' })}">${asOf({ month: 'short', day: 'numeric' })}</span>` : '';
  // Keep the date with the figures when the lower heading can disappear. A local-only
  // reading has no subscription or estimate to label in the last column.
  const dateAbove = retainedLabel && (unsubscribed || lowerCovered);
  const qualifiers = [dateAbove ? '' : retainedLabel, notesBelow ? '' : uncountedLocal, uncountedLocal ? '' : allTotal,
    estimate, notesBelow ? '' : staleLabel, peakBelow ? '' : peakLabel];
  const message = view.lower === 'local' ?
    [waiting.markup, words.localObserved, someModelsMissing ? words.someModelsMissing : ''].filter(Boolean).join(' · ') :
    view.lower === 'waiting' ? waiting.markup : html(view.emptyChart);
  const content = view.lower === 'chart' ? `<div class="te-usage-bars">${chart}</div>` :
    view.lower === 'settings' ? historySettingsHTML(view.settingsNotice!, locale) : `<p class="te-muted">${message}</p>`;
  return {
    scopeLabel,
    labels: `<div class="te-usage-labels"><span></span><small>${range === 'today' ? words.hourly : words.daily}</small>
      <small>${view.columnUnit}</small>${dateAbove ?
        `<small class="te-usage-date">${retainedLabel}</small>` : lastColumnHTML(cost && (!unsubscribed || price) ? words.estimateLabel : '', selected, locale)}</div>`,
    top: `<div role="rowgroup" data-role="te-usage-rows" class="te-usage-rows">${entries.join('') ||
      (view.emptyRows ? `<p>${view.emptyRows}</p>` : '')}</div>`,
    lower: `<section class="te-usage-chart" data-role="te-usage-chart" data-range="${range}"${foot ? footLines.length > 1 ? ' data-foot="2"' : ' data-foot' : ''}>
      <h2${view.showOwnKey ? ' class="te-usage-own-key"' : ''}>${conclusion} <small>${qualifiers.filter(Boolean).join(' · ')}</small></h2>
      ${content}
      ${foot ? `<p class="te-muted te-usage-waiting" data-role="te-usage-waiting">${foot}</p>` : ''}</section>`,
  };
}
