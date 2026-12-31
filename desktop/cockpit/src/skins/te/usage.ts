// SPDX-License-Identifier: MIT
import { lastColumnHTML, leadName, leadRow, modelNameHTML, nameHTML, unlistedHTML, unlistedNameHTML } from './label.js';
import { estCostText } from '../../prototype-cost.js';
import { teHomeQuotaWords } from '../../strings/te/quota.js';
import { teWhereWords } from '../../strings/te/where.js';
import { teUsageWords } from '../../strings/te/usage.js';
import { effortMark } from './dot.js';
import type { QuotaRow } from './quota.js';
import { escapeHTML as html } from './tape.js';
import { historyNoticeHTML, historySettingsOffer, localCountUnit, usageNumber } from './usage-data.js';
import { shareText, type UsageCount, type UsagePageModel } from '../../display/usage.js';
import { standaloneUsage } from '../../display/standalone.js';
export * from '../../display/usage.js';

const usagePrice = (value: UsageCount) => value.priced > 0 ? estCostText(value.usd) ?? '' : '';

type RowLabel = (row: QuotaRow) => string;
export const usageHTML = standaloneUsage(renderUsage);

export function renderUsage(view: UsagePageModel, brand: RowLabel, observe: RowLabel, shareBar: (value: number) => string,
    lowerCovered = false) {
  const { range, locale, visible, selected, unsubscribed, delivery, scopeLabel, retained, currentDay, measuredRange, hasTotals, total, totals,
    usageUnit, unit, greyUnit, cost, publicationStale, bindingRows, bindingOutput, unboundBySource, reason, unbound,
    slots, bars, grey, split, maximum, greyBars, greyDrawn, scoped, trends, trendSize, current, hasPeak, overlapsPeak,
    single, names, modelNames, unlisted, efforts, someModelsMissing, localEntries, listsLocal, countRefs, sourceNames,
    statuses, missingReadings, displayedCount, elsewhere, notice, nothing, start, recordedSince, allTotal, conclusion } = view;
  const words = teUsageWords[locale];
  const waiting = { ...view.waiting, markup: historyNoticeHTML(view.waiting) };
  const uncounted = { ...view.uncounted, markup: historyNoticeHTML(view.uncounted) };
  const amount = (value: UsageCount) => usageNumber(value.tokens).join('');
  const trendHTML = (key: string, of?: number) => {
    const trend = trends.get(key);
    if (!trend || of !== undefined && trend.reduce((sum, tokens) => sum + tokens, 0) !== of) return '';
    const max = Math.max(1, ...trend);
    return `<svg data-role="te-usage-trend" viewBox="0 0 ${trendSize * 5} 20" preserveAspectRatio="none" aria-hidden="true">${trend.map((tokens, index) => {
      const height = Math.max(1, Math.round(tokens / max * 20));
      return `<rect x="${index * 5}" y="${20 - height}" width="3.4" height="${height}" data-tokens="${tokens}"
        data-current="${!retained && index === current}" data-last="${index === trendSize - 1}" data-future="${range === 'today' && !retained && index > current}"/>`;
    }).join('')}</svg>`;
  };
  const line = (key: string, name: string, row: QuotaRow, counted: UsageCount | undefined, share: number | null, modelID?: string) => {
    const unallowed = waiting.tools.has(row.row.id);
    const value = displayedCount(row, counted);
    const missing = value ? undefined : statuses.get(row.id)?.missing;
    const price = value && usagePrice(value);
    const [digits, suffix] = value ? usageNumber(value.tokens) : ['', ''];
    const reading = value ? `<span class="te-value" data-reading="${html('usage:' + range + ':' + key)}"
      ${!row.stale && !row.failed && !retained ? `data-reading-value="${value.tokens}" data-reading-unit="${bindingRows && modelID ? 'total' : usageUnit}:${suffix}"` : ''}>
      <span class="te-reading-clip"><b><span data-role="reading-number">${digits}<sup>${suffix}</sup></span></b></span>
      ${share === null ? '' : `${shareBar(share)}<small class="te-usage-caption">${words.share}${shareText(share)}</small>`}</span>` :
      `<span class="te-muted"${missing && !row.consent && !unallowed ? ` title="${html(missing.title)}"` : ''}>${row.consent || unallowed ? words.waiting : missing?.short ?? words.noRecord}</span>${
        !row.consent && !unallowed && !modelID && statuses.get(row.id)?.noSource ? `<small class="te-usage-caption" title="${html(teHomeQuotaWords[locale].noUsageSourceTitle.replace('{tool}', row.row.name[locale === 'en' ? 'en' : 'zh']))}">${teHomeQuotaWords[locale].noUsageSource}</small>` : ''}`;
    const effort = modelID && efforts.get(modelID);
    const marker = modelID && unlisted.has(modelID) ? teWhereWords[locale].unlistedModel : '';
    const title = marker ? unlistedNameHTML(name, marker, 'b') :
      modelID && names.has(modelID) ? modelNameHTML(name, modelNames, 'b') : nameHTML(name, 'b');
    const observedEffort = modelID && unlisted.get(modelID)?.effort;
    const detail = marker ? unlistedHTML(marker, observedEffort ? effortMark(observedEffort) : '') : selected ? effort && effort.current ?
      `<small data-role="te-usage-effort">${effort.recommended ? '<i class="star">★</i>' : ''}${html(effortMark(effort.current))}</small>` : '' :
      nameHTML(observe(row) || (locale === 'en' ? row.account?.plan.name?.en : row.account?.plan.name?.zh) || '', 'small');
    const link = row.consent ? '' : leadRow(key, selected ? undefined : row.id, modelID && names.has(modelID) && efforts.has(modelID) ? modelID : undefined);
    return `<div class="te-usage-row${row.stale ? ' stale' : ''}" role="row"${link}>
      <div class="te-usage-name" role="rowheader">${selected ? '' : brand(row)}${leadName(title, !!link)}${detail}</div>
      <div role="cell">${modelID ? trendHTML(modelID) : trendHTML(key, value?.tokens ?? 0)}</div>
      <div role="cell">${reading}</div><div class="te-usage-price" role="cell">${price ? `<b>${html(price)}</b>` : ''}</div></div>`;
  };
  const rowName = (row: QuotaRow) => locale === 'en' ? row.row.name.en : row.row.name.zh;
  const planName = (row: QuotaRow) => observe(row) || (locale === 'en' ? row.account?.plan.name?.en : row.account?.plan.name?.zh) || '';
  // Keep unlike count measures and ledger cost totals separate.
  const localRow = (key: string, head: string, window: typeof localEntries[number]['window'], partial: boolean, tokens: number, link = '') => {
    const [digits, suffix] = usageNumber(tokens);
    return `<div class="te-usage-row" role="row"${link}><div class="te-usage-name" role="rowheader">${head}</div>
        <div role="cell"></div><div role="cell"><span class="te-value" data-reading="${html('usage:' + range + ':' + key)}" ${retained ? '' : `data-reading-value="${tokens}"`}>
        <span class="te-reading-clip"><b><span data-role="reading-number">${digits}<sup>${suffix}</sup></span></b></span>
        <small class="te-usage-caption te-local-caption">${html(window.measure === 'input-output' ? words.captionInputOutput : localCountUnit(window.measure, locale))} · ${html(partial ? words.incomplete : words.localObserved)}</small></span></div><div role="cell"></div></div>`;
  };
  const entries: string[] = [];
  if (selected) {
    for (const [id, value] of single)
      entries.push(line(selected.id + ':' + id, names.get(id) ?? unlisted.get(id)?.name ?? id, selected, value,
        !listsLocal && !bindingOutput && total.tokens > 0 ? Math.min(100, 100 * value.tokens / total.tokens) : null, id));
    for (const { source, window } of localEntries) {
      if (source.subscriptionRef === null) {
        entries.push(localRow(source.source, nameHTML(rowName(selected), 'b') + nameHTML(words.toolWide, 'small'),
          window, source.availability === 'partial', window.tokens ?? 0));
        continue;
      }
      // Unreadable names have no row (#2113); without a readable one the tool's own row keeps the count.
      const named = window.models;
      for (const entry of named.length ? named : [{ model: '', tokens: window.tokens ?? 0 }]) {
        const link = names.has(entry.model) && efforts.has(entry.model) ? leadRow('local:' + entry.model, undefined, entry.model) : '';
        entries.push(localRow(selected.id + (entry.model ? ':' + entry.model : ''),
          leadName(nameHTML(entry.model ? names.get(entry.model) ?? entry.model : rowName(selected), 'b'), !!link),
          window, source.availability === 'partial', entry.tokens, link));
      }
    }
  } else {
    // A subscription's local count stands in its own place, under the same name cell as any other subscription row.
    for (const row of visible) {
      if (totals.has(row.id) || !countRefs.has(row.id)) entries.push(line(row.id, rowName(row), row, totals.get(row.id),
        !missingReadings.length && !listsLocal && total.tokens > 0 && totals.has(row.id) ? 100 * totals.get(row.id)!.tokens / total.tokens : null));
      for (const { source, window } of localEntries.filter(entry => entry.source.subscriptionRef === row.id))
        entries.push(localRow(row.id, `${brand(row)}${leadName(nameHTML(rowName(row), 'b'), !row.consent)}${nameHTML(planName(row), 'small')}`,
          window, source.availability === 'partial', window.tokens ?? 0, row.consent ? '' : leadRow('local:' + row.id, row.id)));
    }
    // A count without a subscription is one row of its tool, holding the window's total.
    for (const { source, window } of localEntries.filter(entry => !entry.source.subscriptionRef)) {
      entries.push(localRow(source.source, nameHTML(sourceNames.get(source.source) ?? source.source, 'b'),
        window, source.availability === 'partial', window.tokens ?? 0));
    }
  }

  // A history binding can explain attribution without supplying a figure for this page.
  if (unsubscribed && !entries.length && !unboundBySource.size) {
    const message = range === 'today' ? words.noToday : words.noFigures;
    return { scopeLabel, labels: '', top: `<p class="te-muted te-usage-empty">${waiting.markup || html(message)}</p>`, lower: '' };
  }

  const price = usagePrice(total);
  // The engine decides whether the publication behind these prices is stale (cost.publicationStale).
  const staleLabel = price && publicationStale ? `<span data-role="te-usage-price-stale">${html(words.priceStale)}</span>` : '';
  // Local counts are in no total: the line says so, and then claims no "All {n}".
  const uncountedLocal = hasTotals && localEntries.length ? `<span data-role="te-usage-local-excluded">${html(words.localExcluded)}</span>` : '';
  if (bindingRows && unboundBySource.size) {
    const copy = teWhereWords[locale];
    const notice = `${copy.unboundHistory} · ${reason}`;
    const heading = selected ? `<b${greyBars ? ' class="te-usage-grey-key"' : ''}>${copy.unboundHistory} · ${amount(unbound)} ${greyUnit}</b><br>${html(reason)}` : html(notice);
    entries.push(`<p class="te-muted" data-role="te-usage-unbound">${heading}</p>`);
    if (!selected) for (const [source, value] of unboundBySource) {
      const name = unsubscribed ? sourceNames.get(source) ?? source : source;
      entries.push(`<div role="row" class="te-usage-row"><div class="te-usage-name" role="rowheader">${nameHTML(name, 'b')}</div><div></div>
        <div role="cell"><span class="te-value" data-reading="usage:${range}:unbound:${html(source)}"
          ${retained ? '' : `data-reading-value="${value.tokens}" data-reading-unit="${usageUnit}"`}>
          <span class="te-reading-clip"><b><span data-role="reading-number">${usageNumber(value.tokens)[0]}<sup>${usageNumber(value.tokens)[1]}</sup></span></b></span>
        </span></div><div class="te-usage-price" role="cell"><b>${html(usagePrice(value))}</b></div></div>`);
    }
  }
  const peakLabel = hasPeak && hasTotals && scoped ? `<span class="te-usage-peak">${words.peak}</span>` : '';
  // A short record leaves too little room in the heading for the local-count note and the price warning, and on a
  // kept All total for the peak legend too.
  const notesBelow = !!start;
  const peakBelow = notesBelow && !selected && retained;
  const notes = notesBelow ? [uncountedLocal, staleLabel, peakBelow ? peakLabel : ''].filter(Boolean) : [];
  const absent = hasTotals ? [elsewhere ? waiting.markup : '', uncounted.markup].filter(Boolean) : [];
  // One line cannot hold both: what the total is missing comes first, on a line of its own.
  // The chart names its second series and says that the total leaves it out, in view without scrolling the list above.
  const key = split && unbound.tokens ? `<span data-role="te-usage-key"${greyBars ? ' class="te-usage-grey-key"' : ''}>${
    html([teWhereWords[locale].unboundHistory, amount(unbound) + ' ' + greyUnit, words.notInTotal].join(' · '))}</span>` : '';
  const footLines = [[key], ...notes.length && absent.length ? [absent, notes] : [[recordedSince, ...notes, ...absent]]]
    .map(line => line.filter(Boolean)).filter(line => line.length);
  const foot = footLines.map(line => line.join(' · ')).join('<br>');
  // The chart stands on y 328 with its labels on y 344. Seven days and five weeks leave room for each column's amount above it.
  const labelled = range !== 'today';
  const chart = slots.map((slot, index) => {
    const bar = bars[index], unconfirmed = grey[index];
    const reach = (labelled ? 45 : 58) - (foot ? 14 * footLines.length : 0);
    const height = Math.round(bar.tokens * reach / maximum);
    const greyHeight = Math.round(unconfirmed.tokens * reach / maximum);
    const peak = overlapsPeak(slot);
    return `<div class="te-usage-slot" data-peak="${peak}"${greyDrawn ? ' data-split' : ''}>
      ${unconfirmed.tokens ? `<div data-role="te-usage-unconfirmed" data-height="${greyHeight}"
        title="${html(slot.name + ' · ' + teWhereWords[locale].unboundHistory + ' · ' + amount(unconfirmed) + ' ' + greyUnit)}"></div>` : ''}
      ${split && !bar.tokens ? '' : `<div data-role="te-usage-bar" data-current="${slot.current}" data-future="${slot.future}"
        data-height="${height}" title="${html(slot.name + ' · ' + (bar.tokens || (measuredRange && !slot.future) ? amount(bar) + ' ' + unit : waiting.notice || uncounted.notice || nothing || words.empty))}"></div>`}
      <span>${html(slot.label)}</span>${labelled && bar.tokens ? `<small class="te-usage-amount">${amount(bar)}</small>` : ''}</div>`;
  }).join('');
  const estimate = price ? price + ' ' + words.estimate : '';
  // D895 B2, as on Quota: the date leaves out the year and the hover text keeps it. It leads the grey part, so a long
  // line loses the peak legend or the price note, never the day of the figures.
  const asOf = (options: Intl.DateTimeFormatOptions) => html(words.asOf.replace('{date}', delivery.toLocaleDateString(locale, options)));
  const retainedLabel = retained && (totals.size || hasTotals || split || single.length || localEntries.length) ? `<span data-role="te-usage-retained" title="${
    asOf({ year: 'numeric', month: 'short', day: 'numeric' })}">${asOf({ month: 'short', day: 'numeric' })}</span>` : '';
  // Keep the date with the figures when the lower heading can disappear. A local-only
  // reading has no subscription or estimate to label in the last column.
  const dateAbove = retainedLabel && (unsubscribed || lowerCovered);
  const qualifiers = [dateAbove ? '' : retainedLabel, notesBelow ? '' : uncountedLocal, uncountedLocal ? '' : allTotal,
    estimate, notesBelow ? '' : staleLabel, peakBelow ? '' : peakLabel];
  return {
    scopeLabel,
    labels: `<div class="te-usage-labels"><span></span><small>${range === 'today' ? words.hourly : words.daily}</small>
      <small>${hasTotals && !(bindingRows && selected) ? unit : words.tokens}</small>${dateAbove ?
        `<small class="te-usage-date">${retainedLabel}</small>` : lastColumnHTML(cost && (!unsubscribed || price) ? words.estimateLabel : '', selected, locale)}</div>`,
    top: `<div role="rowgroup" data-role="te-usage-rows" class="te-usage-rows">${entries.join('') ||
      (totals.size && selected ? `<p>${words.noModels}</p>` : '')}</div>`,
    lower: `<section class="te-usage-chart" data-role="te-usage-chart" data-range="${range}"${foot ? footLines.length > 1 ? ' data-foot="2"' : ' data-foot' : ''}>
      <h2${greyBars && bars.some(bar => bar.tokens) ? ' class="te-usage-own-key"' : ''}>${conclusion} <small>${qualifiers.filter(Boolean).join(' · ')}</small></h2>
      ${hasTotals || split ? (scoped ? `<div class="te-usage-bars">${chart}</div>` : `<p class="te-muted">${words.noTimeBreakdown}</p>`) : historySettingsOffer(notice, locale) || `<p class="te-muted">${localEntries.length ? [waiting.markup, words.localObserved, someModelsMissing ? words.someModelsMissing : ''].filter(Boolean).join(' · ') : !notice && waiting.markup || html(notice ??
        // Models listed above are recorded use; only their time breakdown is missing.
        (single.length ? words.noTimeBreakdown : uncounted.notice ? words.historyNotCounted : nothing ?? (range === 'today' && !currentDay ? words.noToday : words.empty)))}</p>`}
      ${foot ? `<p class="te-muted te-usage-waiting" data-role="te-usage-waiting">${foot}</p>` : ''}</section>`,
  };
}
