// SPDX-License-Identifier: MIT
import { cardFacts } from '../../../calendar-data.js';
import { moneyText } from '../../../prototype-data-adapter.js';
import { teCommonWords, tePageNames, teRangeNames } from '../../../strings/te/common.js';
import { teEarlyRunOut, teEdgeWords, teGlanceConclusion, teTapeWeekdayWidth, teHomeQuotaWords, teOverageReset, tePayAsYouGo, teQuotaWords, teReserveText, teResetText, teTapeWords, teWindowPeriod } from '../../../strings/te/quota.js';
import { glanceConclusion, glanceRowHTML } from '../glance.js';
import { compare } from '../overlays/comparison.js';
import { consentLocationsHTML, consentPanel } from '../overlays/consent.js';
import { unread } from '../overlays/empty.js';
import { bar, observe, percent, rowBrand } from '../page.js';
import type { TEPage } from '../page.js';
import { canUseQuotaReading, limiting, PAGE_SIZE, planWide, quotaHomeSlots } from '../quota.js';
import { renderHomeUsage } from '../quota-home-usage.js';
import type { QuotaRow, QuotaWindow } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html, projectedRemaining, tapeHTML } from '../tape.js';
import { eventNeighbours, plateOffset, readingOffset, tapeView } from '../tape-input.js';
import { canPush } from '../tape-push.js';
import { countedDay, sameLocalDay, subscriptionUsageTotals } from '../usage.js';

/** A labelled window's line (#1849): the time is always written whole and only the label is cut; the title carries the full sentence. */
function labelReset(c: TE, label: string, time: string, reset: string, depleted: boolean) {
  const full = label + ' · ' + teResetText(c.appearance.locale, reset, depleted);
  return `<small class="te-label-reset" title="${html(full)}"><span class="te-label-name">${html(label)}</span><span class="te-label-time"> · ${html(time)}</span></small>`;
}

export function value(c: TE, window: QuotaWindow | undefined, row: QuotaRow, now: number, showLabel: boolean, emphasized: boolean, compactWindow = '', narrow = false): string {
  if (!window || window.remaining === null) return '<span class="te-missing"></span>';
  const remaining = projectedRemaining(window, row.stale ? now : now + readingOffset(c, now), now)!;
  const amount = c.showUsed ? 100 - remaining : remaining;
  // Design review #1716 r2: the reading and its bar follow the actual remaining amount (100% lights all 12 cells). A
  // window the engine calls full may run over (AUD-07), so it is never written as used up.
  const number = !window.full && !c.showUsed && amount === 0 ? c.text('used') : String(Math.round(amount));
  const until = window.reset - now - readingOffset(c, now);
  const reset = until > 0 ? c.since(until / 60_000) : '';
  const seconds = window.wire.durationSeconds;
  const needle = reset && seconds ? Math.round(percent(until / (seconds * 10)) / 100 * 11) : undefined;
  // Design review #1716 r3 (AUD-07): at the limit but able to run over reads 0%, with "超额按量 · …后恢复" below.
  const overage = window.full && remaining <= 0;
  const description = !reset ? '' : overage ? teOverageReset(c.appearance.locale, reset, narrow) :
    teResetText(c.appearance.locale, reset, remaining === 0 && !showLabel);
  const label = showLabel ? c.local(window.wire.label) : '';
  const unit = /^\d+$/.test(number) ? '%' : '';
  const gap = !c.glance && !c.tapeOffset && gapStart(window, row, now) !== null;
  const recoveredOverage = !c.glance && !row.stale && window.full && window.remaining === 0 && remaining === 100;
  const reading = `<b${unit ? '' : ' class="te-used-up"'}><span data-role="reading-number">${html(number)}<sup>${unit}</sup></span></b>`;
  const readingButton = gap ? `<button type="button" class="te-gap-reading" data-act="quota-gap"
    data-gap-row="${html(row.id)}" data-gap-window="${html(window.wire.id)}"
    aria-label="${html(teEdgeWords[c.appearance.locale].inspect + ' · ' + c.local(row.row.name) + ' · ' + c.local(window.wire.label) + ' · ' + number + unit)}"
    aria-pressed="${c.gap?.row === row.id && c.gap.window === window.wire.id}">${reading}</button>` : reading;
  return `<span class="te-value${emphasized || recoveredOverage ? '' : ' te-secondary'}" data-role="quota-value" data-reading="${html(row.id + ':' + window.wire.id)}"
      data-remaining="${remaining}" data-reset="${window.reset}">
      <span class="te-reading-clip">${readingButton}${compactWindow ? `<small class="te-window-name" title="${html(compactWindow)}">${html(compactWindow)}</small>` : ''}
      ${window.runOut && !c.tapeOffset ? '<i class="te-badge te-warning">!</i>' : ''}</span>
      ${bar(amount, 12, needle)}
      ${label && description && !overage ? labelReset(c, label, description, reset, remaining === 0) :
        label || description ? `<small${overage ? ` class="te-overage-reset"${narrow ? ` title="${html(teOverageReset(c.appearance.locale, reset))}"` : ''}` : ''}>${html([label, description].filter(Boolean).join(' · '))}</small>` : ''}</span>`;
}

function quotaPace(c: TE, window: QuotaWindow, row: QuotaRow, now: number) {
  const remaining = projectedRemaining(window, now + readingOffset(c, now), now);
  const until = window.reset - now - readingOffset(c, now);
  const duration = (window.wire.durationSeconds ?? 0) * 1000;
  if (row.stale || window.full || remaining === null || !(until > 0 && until <= duration)) return '';
  const words = teQuotaWords[c.appearance.locale];
  return remaining === 0 ? words.waitForReset : remaining >= 100 * until / duration ? words.slowerPace : words.fasterPace;
}

export function windowRow(c: TE, window: QuotaWindow, row: QuotaRow, now: number): string {
  const period = teWindowPeriod(c.appearance.locale, window.wire.durationSeconds);
  const pace = quotaPace(c, window, row, now);
  return `<div class="te-window-row" role="row"><span class="te-window-label" role="rowheader">
      <b>${html(c.local(window.wire.label))}</b>${period ? `<small>${html(period)}</small>` : ''}</span>
      <span role="cell">${value(c, window, row, now, false, true)}</span>
      <span class="te-muted" role="cell">${html(pace)}</span></div>`;
}

/** Spec §2 按量最后 / design review #1716 r3: credits, or a plan window at its limit that may run over (AUD-07). */
export function payAsYouGo(c: TE, row: QuotaRow, now: number) {
  if (row.account?.kind === 'api' && (row.account.credits?.balance ?? 0) > 0) return true;
  return row.windows.filter(planWide).some(window => window.full && (projectedRemaining(window, now + readingOffset(c, now), now) ?? 0) <= 0);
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
    return canUseQuotaReading(row, now) && (credits(row) || windows.length > 0 &&
      windows.every(window => window.full || (projectedRemaining(window, now + readingOffset(c, now), now) ?? 0) > 0));
  }).sort((a, b) => Number(metered(a)) - Number(metered(b)) || Number(a.account?.kind === 'api') - Number(b.account?.kind === 'api') || horizon(b) - horizon(a) || strength(b) - strength(a));
}

export function gapStart(window: QuotaWindow, row: QuotaRow, now: number) {
  if (row.stale || window.full || window.remaining === null || !(window.reset > now)) return null;
  const start = window.remaining === 0 ? now : window.runOut;
  return start !== null && start < window.reset ? start : null;
}

function gapDetails(c: TE, now: number, visible: QuotaRow[], selected: QuotaRow | undefined) {
  const row = c.rows.find(item => item.id === c.gap?.row);
  const window = row?.windows.find(item => item.wire.id === c.gap?.window);
  if (!row || !window) return '';
  const start = gapStart(window, row, now);
  if (start === null) return '';
  const words = teEdgeWords[c.appearance.locale], duration = window.reset - now;
  const position = 100 * (start - now) / duration;
  const alternatives = availableRows(c, now).filter(other => other !== row && other.account?.kind !== 'api' &&
    other.windows.filter(planWide).every(candidate => candidate.remaining !== null && (candidate.full || candidate.runOut !== null && candidate.runOut >= window.reset)));
  const detail = alternatives.map(other => c.local(other.row.name)).join(c.text('listSeparator'));
  if (window.remaining === 0 && c.model) {
    const parts = { name: c.local(row.row.name), window: c.local(window.wire.label), reset: c.shortTime(window.reset) };
    const caption = words.exhausted.replace(/\{(name|window|reset)\}/g, (_, key: keyof typeof parts) => parts[key]);
    return `<section data-role="te-quota-gap"><h2 class="te-gap-caption"><span title="${html(caption)}">${html(caption)}</span>
      <small>${words.gap} ${c.since((window.reset - now) / 60_000)}</small></h2>
      <p class="te-tape-note te-muted">${html(detail ? words.covered + ' · ' + detail : words.noCover)}</p>
      ${tapeHTML(c.model.data, visible, selected, now, c.range, c.appearance.locale, c.local, { row, window })}</section>`;
  }
  return `<section data-role="te-quota-gap"><h2>${html(c.local(row.row.name) + ' · ' + c.local(window.wire.label))}<small>${words.gap} ${c.since((window.reset - start) / 60_000)}</small></h2>
    <p>${html(detail ? words.covered + ' · ' + detail : words.noCover)} · ${words.estimate}</p>
    <div class="te-gap-track"><i class="te-gap-run" data-tape-right="${100 - position}%"></i>
      <i class="te-gap-dot" data-tape-left="${position}%" title="${words.expected} · ${html(c.shortTime(start))}"></i>
      <i class="te-gap-band" data-tape-left="${position}%" title="${words.gap}"></i>
      <i class="te-gap-reset" data-role="te-gap-reset" title="${teTapeWords[c.appearance.locale].tapeRecovery} · ${html(c.shortTime(window.reset))}"></i></div>
    <p class="te-muted">${words.expected} ${c.shortTime(start)} · ${teTapeWords[c.appearance.locale].tapeRecovery} ${c.shortTime(window.reset)}</p></section>`;
}

export function warning(c: TE, row: QuotaRow, window: QuotaWindow, now: number): string {
  const name = c.local(row.row.name), label = c.local(window.wire.label), when = c.since((window.runOut! - now) / 60_000);
  return teEarlyRunOut(c.appearance.locale, name, label, when);
}

export function conclusions(c: TE, selected: QuotaRow | undefined, visible: QuotaRow[], now: number, waiting: boolean) {
  const key = c.models.find(entry => entry.model.id === c.modelID);
  if (c.preview && key && !c.holdingDial) return compare(c, key);
  if (selected?.consent || waiting || c.scope.startsWith('consent:')) return consentPanel(c);
  if (selected?.failed) return unread(c, selected);
  // macrevb-1785-1: nothing to show while the host says the engine is busy (a restart after a crash, a slow first read):
  // a quiet waiting line, not the empty "no subscriptions" state. The host decides busy; this only displays it.
  if (!c.rows.length && c.engineBusy) return `<h2 data-role="te-engine-busy">${teEdgeWords[c.appearance.locale].busy}</h2><p class="te-muted">${teEdgeWords[c.appearance.locale].busyNote}</p>`;
  if (!c.rows.length) return `<h2>${teEdgeWords[c.appearance.locale].noSubscriptions}</h2><p class="te-muted">${teEdgeWords[c.appearance.locale].empty}</p><button type="button" data-primary data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`;
  if (c.glance) return glanceConclusion(c, selected, visible, now);
  const gap = c.gap && !c.tapeOffset ? gapDetails(c, now, visible, selected) : '';
  if (gap) return gap;
  const available = availableRows(c, now);
  const name = (row: QuotaRow) => c.local(row.row.name);
  const affected = (selected ? [selected] : c.rows).flatMap(row => row.windows.filter(window => planWide(window) && window.runOut)
    .map(window => ({ row, window }))).sort((a, b) => a.window.runOut! - b.window.runOut!);
  const urgent = affected[0];
  const fallback = selected ? name(selected) + (selected.account?.plan.name ? ' · ' + c.local(selected.account.plan.name) : '') :
    c.rows.length && c.rows.every(row => row.failed) ? teQuotaWords[c.appearance.locale].failedAll :
    available.length ? c.text('available') + available.map(row => availableName(c, row, now)).join(c.text('listSeparator')) :
    c.rows.some(row => row.stale && !row.failed && canUseQuotaReading(row, now)) ? teEdgeWords[c.appearance.locale].freshness : c.text('noneAvailable');
  const { current, next } = eventNeighbours(c);
  const event = c.tapeOffset ? current : next;
  const locale = c.appearance.locale, words = teQuotaWords[locale], events = teGlanceConclusion[locale];
  const eventText = event && (() => {
    const time = new Date(event.at).toDateString() === new Date(now).toDateString() ? c.shortTime(event.at) :
      new Date(event.at).toLocaleString(locale, { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
    const window = event.window ? c.local(event.window.wire.label) : '';
    const detail = event.kind === 'forecast' || event.kind === 'reset' ? events[event.kind](window, time) : events[event.kind](time);
    const bank = Math.floor(c.rows.indexOf(event.row) / PAGE_SIZE);
    return name(event.row) + ' ' + detail + (!selected && bank !== c.page ? events.page(bank + 1) : '');
  })();
  const previewAt = c.tapeOffset ? new Date(now + plateOffset(c)) : null;
  const stamp = previewAt ? previewAt.toLocaleDateString(locale, { weekday: teTapeWeekdayWidth[locale] }) + ' ' +
    c.shortTime(previewAt.getTime()) : '';
  const preview = teCommonWords[locale].previewBadge.trimEnd();
  const heading = previewAt ? [preview + ' ' + stamp, eventText].filter(Boolean).join(' · ') : eventText || fallback;
  const headingHTML = previewAt ? `<span class="te-tape-preview">${preview} <span class="te-tape-plate">${html(stamp)}</span></span>${eventText ? ' · ' + html(eventText) : ''}` :
    html(heading);
  const navigation = `<span class="te-tape-event-controls">
      ${previewAt ? `<button type="button" class="te-tape-back" data-act="tape-now">${words.backToNow}</button>` : ''}
      <button type="button" data-act="tape-previous" aria-label="${words.previousEvent}"${previewAt ? '' : ' disabled'}><i aria-hidden="true"></i></button>
      <button type="button" data-act="tape-next" aria-label="${words.nextEvent}"${next ? '' : ' disabled'}><i aria-hidden="true"></i></button></span>`;
  const detail = c.note || (!previewAt ? urgent ? warning(c, urgent.row, urgent.window, now) : selected ? observe(c, selected, now) : '' : '');
  const badge = urgent && !c.note && !c.tapeOffset ? '<span class="te-badge te-warning" aria-hidden="true">!</span>' : '';
  const names = !eventText && !c.tapeOffset && !selected && available.length ? available.map(row => availableName(c, row, now)) : null;
  const metered = available.at(-1) && payAsYouGo(c, available.at(-1)!, now);
  return `<h2 class="te-quota-conclusion" title="${html(heading)}"${names ? ` data-available-names="${html(JSON.stringify(names))}"${metered ? ' data-metered-tail' : ''}` : ''}>${headingHTML}</h2>${navigation}${detail ? `<p class="te-tape-note">${badge}${html(detail)}</p>` : ''}` +
    (c.model ? tapeHTML(c.model.data, visible, selected, now, c.range, c.appearance.locale, c.local, undefined, undefined, { ...tapeView(c), strip: true, plate: stamp, more: canPush(c) }) : '');
}

type Reserve = ReturnType<typeof cardFacts>;

function singleWindows(c: TE, row: QuotaRow, now: number, reserve: Reserve) {
  const words = teHomeQuotaWords[c.appearance.locale];
  const expiry = reserve?.expiries[0];
  const deadline = expiry ? words.reserveExpires.replace('{when}', c.since((expiry - now) / 60_000)) : '';
  const count = reserve?.count ? teReserveText(c.appearance.locale, reserve.count) : reserve ? words.reserve : '';
  const reserveText = [count, deadline].filter(Boolean).join(' · ');
  const weekly = row.windows.filter(window => planWide(window) && window.wire.role === 'weekly');
  const reserveWindow = reserveText && row.windows.length >= 3 && weekly.length === 1 ? weekly[0] : undefined;
  const tightest = limiting(row.windows);
  const rows = row.windows.map(window => {
    const period = teWindowPeriod(c.appearance.locale, window.wire.durationSeconds);
    const reserveNote = window === reserveWindow ? reserveText : '';
    const label = c.local(window.wire.label);
    const caption = [period, reserveNote].filter(Boolean).join(' · ');
    return `<div class="te-home-window-row te-window-row" role="row"><span class="te-home-window-label" role="rowheader">
      <b class="te-home-line-one">${html(label)}</b><small class="te-home-line-two" title="${html(caption)}">${html(caption)}</small>
      </span><span role="cell">${value(c, window, row, now, false, window === tightest)}</span>
      <small class="te-home-window-note" role="cell">${html(window.runOut ? warning(c, row, window, now) : quotaPace(c, window, row, now))}</small></div>`;
  });
  if (reserveText && !reserveWindow) rows.push(`<div class="te-home-window-row" role="row">
    <span class="te-home-window-label" role="rowheader"><b class="te-home-line-one">${html(count || deadline)}</b></span>
    <small class="te-home-window-note" role="cell">${html(count ? deadline : '')}</small></div>`);
  return `<div class="te-home-window-scroll" role="rowgroup" data-role="quota-home-window-scroll" data-scope="${html(row.id)}" aria-label="${html(words.windows)}"${rows.length > 3 ? ' tabindex="0"' : ''}>${rows.join('')}</div>`;
}

export function quotaRowsHTML(c: TE, selected: QuotaRow | undefined, visible: readonly QuotaRow[], now: number, currentDay: boolean) {
  const glanceUsage = c.glance ? subscriptionUsageTotals(c.model?.data, c.rows, c.range, now, c.appearance.locale, currentDay) : undefined;
  const usage = !c.glance ? renderHomeUsage(c, currentDay) : undefined;
  // F05: the engine emits no spend history for pay-as-you-go sources (cockpit_history.go admits only Codex, Claude Code,
  // OpenCode and ZCode), so a PAYG row shows its verified wallet and never a Today / 7 days spend it cannot attribute.
  const paygValue = (amount: string | null, label: string) => {
    if (amount === null) return '<span class="te-missing"></span>';
    return `<span class="te-value te-payg-value"><span class="te-reading-clip"><b>${html(amount)}</b></span><small>${html(label)}</small></span>`;
  };
  return (selected ? [selected] : visible).map((row, index) => {
    const name = c.local(row.row.name);
    const plan = row.account?.plan.name ? c.local(row.account.plan.name) : '';
    const reserve = !c.glance && c.model && row.account ? cardFacts(c.model.data, { key: row.id, row: row.row, account: row.account, unstable: false }, now) : null;
    const status = observe(c, row, now) || [plan, reserve?.count ? teReserveText(c.appearance.locale, reserve.count) : ''].filter(Boolean).join(' · ');
    const summary = `<strong>${rowBrand(c, row)}<span>
        <span class="te-reading-name" title="${html(name)}">${html(name)}</span>
        <small title="${html(status)}">${html(status)}</small></span></strong>`;
    const readingClass = 'te-reading' + (row.stale ? ' stale' : '');
    if (c.glance && !row.consent) return glanceRowHTML(c, row, summary, now, glanceUsage?.get(row.id));
    if (selected && !row.consent) {
      if (!usage) return `<div class="${readingClass} te-window-list" role="rowgroup">
        <div role="row">${summary}</div>${row.windows.map(window => windowRow(c, window, row, now)).join('')}</div>`;
      return `<div class="te-home-single${row.stale ? ' stale' : ''}">${singleWindows(c, row, now, reserve)}${usage.detailRow(row)}</div>`;
    }
    const api = row.account?.kind === 'api' && !!row.account.credits;
    const payg = api ? [paygValue(moneyText(row.account?.credits ?? null, c.appearance.locale), c.text('walletBalance')),
      '<span class="te-missing"></span>',
      `<span class="te-value te-payg-value te-payg-copy"><span class="te-reading-clip"><b>${c.text('payAsYouGo')}</b></span><small>${c.text('noReset')}</small></span>`] : null;
    const { fields, tightest } = quotaHomeSlots(row.windows);
    const key = selected || c.glance ? '' : ` data-lcd-key="${index}"`;
    // The signed mock lets a name or plan line use the empty 5-hour cell beside it; with a reading there it ellipsizes.
    const spill = usage && !row.consent && !payg && !fields[0] ? ' te-home-first-empty' : '';
    return `<div role="row" class="${readingClass}${usage ? ' te-quota-home-row' : ''}${spill}"${key}>${key ? '<i class="te-home-tick" data-role="quota-home-tick" aria-hidden="true"></i>' : ''}${summary}
        ${row.consent ? `<button type="button" class="te-consent-link"
          data-act="consent-review:${html(row.row.id)}">${c.text('consentHint')}
          ${consentLocationsHTML(c, row.row.id)}</button>` :
        payg ? (usage ? payg.map((cell, index) => `<div class="${index === 2 ? 'te-home-usage-value' : 'te-home-quota-cell'}" role="cell"${index === 2 ? ' data-role="quota-home-usage"' : ''}>${cell}</div>`).join('') : payg.join('')) :
        fields.map((window, index) => `<div class="te-home-quota-cell" role="cell">${value(c, window, row, now, !!window &&
          (!planWide(window) || window.wire.role !== (index === 0 ? 'session' : 'weekly')), window === tightest, '', index === 1 || (!!fields[1] && fields[1].remaining !== null))}</div>`).join('') +
          (usage?.column(row) ?? '')}</div>`;
  }).join('');
}

export function createQuotaPage(): TEPage {
  return {
    id: 'quota',
    render(c, v) {
      const selected = !c.glance ? v.selected : undefined;
      const plan = selected ? observe(c, selected, v.now) || (selected.account?.plan.name ? c.local(selected.account.plan.name) : '') : '';
      return {
        labels: !c.glance && !v.selected && !v.firstRun && !v.focusedTool ?
          `<div class="te-column-labels te-quota-home-labels"><span></span><small>${c.text('fiveHours')}</small><small>${c.text('week')}</small>
            <small data-role="quota-home-usage-header">${tePageNames[v.appearance.locale][1]} · ${teRangeNames[v.appearance.locale][c.tapeHome ?? v.range]}</small></div>` : '',
        header: plan ? () => `<small class="te-home-plan" title="${html(plan)}">${html(plan)}</small>` : undefined,
        get top() { return quotaRowsHTML(c, v.selected, v.visible, v.now, sameLocalDay(new Date(v.now), new Date(countedDay(v.model?.data.calculatedOn)))); },
        get lower() { return conclusions(c, v.selected, [...v.visible], v.now, v.firstRun); },
      };
    },
  };
}
