// SPDX-License-Identifier: MIT
import { cardFacts } from '../../../calendar-data.js';
import { costView, subscriptionCost } from '../../../prototype-cost.js';
import { teCommonWords } from '../../../strings/te/common.js';
import { teEarlyRunOut, teOverageReset, tePayAsYouGo, teQuotaWords, teReserveText, teResetText, teWindowPeriod } from '../../../strings/te/quota.js';
import { glanceRowHTML } from '../glance.js';
import { compare } from '../overlays/comparison.js';
import { consentPanel } from '../overlays/consent.js';
import { unread } from '../overlays/empty.js';
import { bar, observe, percent, rowBrand } from '../page.js';
import type { TEPage } from '../page.js';
import { limiting, planWide, slots } from '../quota.js';
import type { QuotaRow, QuotaWindow } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html, projectedRemaining, tapeHTML } from '../tape.js';

export function value(c: TE, window: QuotaWindow | undefined, row: QuotaRow, now: number, showLabel: boolean, emphasized: boolean): string {
  if (!window || window.remaining === null) return '<span class="te-missing"></span>';
  const remaining = projectedRemaining(window, now + c.tapeOffset, now)!;
  const amount = c.showUsed ? 100 - remaining : remaining;
  // Design review #1716 r2: the reading and its bar follow the actual remaining amount (100% lights all 12 cells). A
  // window the engine calls full may run over (AUD-07), so it is never written as used up.
  const number = !window.full && !c.showUsed && amount === 0 ? c.text('used') : String(Math.round(amount));
  const until = window.reset - now - c.tapeOffset;
  const reset = until > 0 ? c.since(until / 60_000) : '';
  const seconds = window.wire.durationSeconds;
  const needle = reset && seconds ? Math.round(percent(until / (seconds * 10)) / 100 * 11) : undefined;
  // Design review #1716 r3 (AUD-07): at the limit but able to run over reads 0%, with "超额按量 · …后恢复" below.
  const description = !reset ? '' : window.full && remaining <= 0 ? teOverageReset(c.appearance.locale, reset) :
    teResetText(c.appearance.locale, reset, remaining === 0);
  const label = showLabel ? c.local(window.wire.label) : '';
  const unit = /^\d+$/.test(number) ? '%' : '';
  return `<span class="te-value${emphasized ? '' : ' te-secondary'}" data-role="quota-value" data-reading="${html(row.id + ':' + window.wire.id)}"
      data-remaining="${remaining}" data-reset="${window.reset}">
      <span class="te-reading-clip"><b><span data-role="reading-number">${html(number)}<sup>${unit}</sup></span></b>
      ${window.runOut && !c.tapeOffset ? '<i class="te-badge te-warning">!</i>' : ''}</span>
      ${bar(amount, 12, needle)}
      ${label || description ? `<small>${html([label, description].filter(Boolean).join(' · '))}</small>` : ''}</span>`;
}

export function windowRow(c: TE, window: QuotaWindow, row: QuotaRow, now: number): string {
  const period = teWindowPeriod(c.appearance.locale, window.wire.durationSeconds);
  const remaining = projectedRemaining(window, now + c.tapeOffset, now);
  const until = window.reset - now - c.tapeOffset;
  const duration = (window.wire.durationSeconds ?? 0) * 1000;
  const pace = row.stale || window.full || remaining === null || !(until > 0 && until <= duration) ? '' :
    remaining === 0 ? teQuotaWords[c.appearance.locale].waitForReset : remaining >= 100 * until / duration ? teQuotaWords[c.appearance.locale].slowerPace : teQuotaWords[c.appearance.locale].fasterPace;
  return `<div class="te-window-row" role="row"><span class="te-window-label" role="rowheader">
      <b>${html(c.local(window.wire.label))}</b>${period ? `<small>${html(period)}</small>` : ''}</span>
      <span role="cell">${value(c, window, row, now, false, true)}</span>
      <span class="te-muted" role="cell">${html(pace)}</span></div>`;
}

/** Spec §2 按量最后 / design review #1716 r3: credits, or a plan window at its limit that may run over (AUD-07). */
export function payAsYouGo(c: TE, row: QuotaRow, now: number) {
  if (row.account?.kind === 'api' && (row.account.credits?.balance ?? 0) > 0) return true;
  return row.windows.filter(planWide).some(window => window.full && (projectedRemaining(window, now + c.tapeOffset, now) ?? 0) <= 0);
}
/** A name in the availability line, marked（按量）when it is billed per use. */
export function availableName(c: TE, row: QuotaRow, now: number) {
  const name = c.local(row.row.name);
  return payAsYouGo(c, row, now) ? tePayAsYouGo(c.appearance.locale, name) : name;
}

export function availableRows(c: TE, now: number) {
  const usable = (row: QuotaRow) => row.windows.filter(planWide).filter(window => window.remaining !== null);
  // Admission: API credits, or every plan window has room or may run over (AUD-07). An exhausted hard limit always wins
  // (Codex review #1716): payAsYouGo only labels and orders what is admitted.
  const credits = (row: QuotaRow) => row.account?.kind === 'api' && (row.account.credits?.balance ?? 0) > 0;
  const metered = (row: QuotaRow) => payAsYouGo(c, row, now);
  const horizon = (row: QuotaRow) => Math.min(...usable(row).map(window => window.runOut ?? Infinity));
  const strength = (row: QuotaRow) => Math.min(...usable(row).map(window => window.full ? 100 : window.remaining!));
  return c.rows.filter(row => {
    const windows = usable(row);
    return !row.failed && !row.consent && (credits(row) || windows.length > 0 &&
      windows.every(window => window.full || (projectedRemaining(window, now + c.tapeOffset, now) ?? 0) > 0));
  }).sort((a, b) => Number(metered(a)) - Number(metered(b)) || horizon(b) - horizon(a) || strength(b) - strength(a));
}

export function warning(c: TE, row: QuotaRow, window: QuotaWindow, now: number, available: QuotaRow[]): string {
  const name = c.local(row.row.name), label = c.local(window.wire.label), when = c.since((window.runOut! - now) / 60_000);
  const alternative = available.find(entry => entry !== row), next = alternative && c.local(alternative.row.name);
  const metered = !!alternative && payAsYouGo(c, alternative, now);
  return teEarlyRunOut(c.appearance.locale, name, label, when, next, metered);
}

export function conclusions(c: TE, selected: QuotaRow | undefined, visible: QuotaRow[], now: number, waiting: boolean) {
  const key = c.models.find(entry => entry.model.id === c.modelID);
  if (c.preview && key && !c.holdingDial) return compare(c, key);
  if (selected?.consent || waiting || c.scope.startsWith('consent:')) return consentPanel(c);
  if (selected?.failed) return unread(c, selected);
  const available = availableRows(c, now);
  const name = (row: QuotaRow) => c.local(row.row.name);
  const affected = (selected ? [selected] : c.rows).flatMap(row => row.windows.filter(window => planWide(window) && window.runOut)
    .map(window => ({ row, window }))).sort((a, b) => a.window.runOut! - b.window.runOut!);
  const urgent = affected[0];
  const heading = selected ? name(selected) + (selected.account?.plan.name ? ' · ' + c.local(selected.account.plan.name) : '') :
    c.rows.length && c.rows.every(row => row.failed) ? teQuotaWords[c.appearance.locale].failedAll :
    available.length ? c.text('available') + available.map(row => availableName(c, row, now)).join(c.text('listSeparator')) : c.text('noneAvailable');
  const previewPlate = c.tapeOffset ? `<div class="te-tape-preview"><span class="te-badge">${teCommonWords[c.appearance.locale].previewBadge}${html(new Date(now + c.tapeOffset).toLocaleString(c.appearance.locale,
    { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }))}</span>
      <button type="button" class="te-outline" data-act="tape-now">${teQuotaWords[c.appearance.locale].backToNow}</button></div>` : '';
  const detail = c.note || (c.tapeOffset ? teQuotaWords[c.appearance.locale].tapeEstimate :
    urgent ? warning(c, urgent.row, urgent.window, now, available) : selected ? observe(c, selected, now) : '');
  const badge = urgent && !c.note && !c.tapeOffset ? '<span class="te-badge te-warning" aria-hidden="true">!</span>' : '';
  const names = !selected && !(c.rows.length && c.rows.every(row => row.failed)) && available.length ? available.map(row => availableName(c, row, now)) : null;
  return `<h2${names ? ` data-available="${html(JSON.stringify(names))}"` : ''}>${html(heading)}</h2>${previewPlate}<p class="te-tape-note">${badge}${html(detail)}</p>` +
    (c.model && !c.glance ? tapeHTML(c.model.data, visible, selected, now, c.range, c.appearance.locale, c.local) : '');
}

export function quotaRowsHTML(c: TE, selected: QuotaRow | undefined, visible: readonly QuotaRow[], now: number) {
  const costs = costView(c.model?.data, now);
  const paygValue = (usd: number | null, label: string, minimumFractionDigits = 0) => {
    if (usd === null) return '<span class="te-missing"></span>';
    const amount = '$' + new Intl.NumberFormat(c.appearance.locale, { minimumFractionDigits, maximumFractionDigits: 2 }).format(usd);
    return `<span class="te-value te-payg-value"><span class="te-reading-clip"><b>${html(amount)}</b></span><small>${html(label)}</small></span>`;
  };
  return (selected ? [selected] : visible).map(row => {
    const name = c.local(row.row.name);
    const plan = row.account?.plan.name ? c.local(row.account.plan.name) : '';
    const reserve = c.model && row.account ? cardFacts(c.model.data, { key: row.id, row: row.row, account: row.account, unstable: false }, now)?.count : null;
    const status = observe(c, row, now) || [plan, reserve ? teReserveText(c.appearance.locale, reserve) : ''].filter(Boolean).join(' · ');
    const summary = `<strong>${rowBrand(c, row)}<span>
        <span class="te-reading-name" title="${html(name)}">${html(name)}</span>
        <small title="${html(status)}">${html(status)}</small></span></strong>`;
    const readingClass = 'te-reading' + (row.stale ? ' stale' : '');
    if (selected && !row.consent) {
      return `<div class="${readingClass} te-window-list" role="rowgroup">
          <div role="row">${summary}</div>${row.windows.map(window => windowRow(c, window, row, now)).join('')}</div>`;
    }
    const fields = slots(row.windows);
    const tightest = limiting(fields.filter((window): window is QuotaWindow => !!window));
    const api = row.account?.kind === 'api' && !!row.account.credits;
    const spend = api ? subscriptionCost(costs, row.account?.subscriptionRef) : null;
    const payg = api ? [paygValue(spend?.today?.usd ?? null, c.text('today'), 2),
      paygValue(spend?.last7d?.usd ?? null, c.text('sevenDays')),
      `<span class="te-value te-payg-value te-payg-copy"><span class="te-reading-clip"><b>${c.text('payAsYouGo')}</b></span><small>${c.text('noReset')}</small></span>`] : null;
      if (c.glance && !row.consent) return glanceRowHTML(c, row, summary, readingClass, now);
    return `<div role="row" class="${readingClass}">${summary}
        ${row.consent ? `<button type="button" class="te-consent-link"
          data-act="consent-review:${html(row.row.id)}">${c.text('consentHint')}</button>` :
        fields.map((window, index) => payg?.[index] ?? value(c, window, row, now, index === 2, window === tightest)).join('')}</div>`;
  }).join('');
}

export function createQuotaPage(): TEPage {
  return {
    id: 'quota',
    render(c, v) {
      return {
        labels: '',
        get top() { return quotaRowsHTML(c, v.selected, v.visible, v.now); },
        get lower() { return conclusions(c, v.selected, [...v.visible], v.now, v.firstRun); },
      };
    },
  };
}
