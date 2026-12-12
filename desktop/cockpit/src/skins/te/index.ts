// SPDX-License-Identifier: MIT
import type { Appearance, CockpitView, ShellState } from '../../bridge.js';
import { deckModel, type CockpitActions, type CockpitSkin, type DeckModel } from '../../deck-model.js';
import type { DetectedTool } from '../../first-run-detection.js';
import { setHiddenMembers, setMemberOrder } from '../../members.js';
import { COCKPIT_RANGES, INITIAL_RANGE, nextCockpitRange, type CockpitRange } from '../../range.js';
import { nextSessionActivityDeadline } from '../../session-activity.js';
import { cardFacts } from '../../calendar-data.js';
import { createCautionMemory } from '../../caution-ack.js';
import { cautionItems, readWindows } from '../../caution.js';
import type { RedBelow } from '../../threshold.js';
import { dotMatrix, effortMark } from './dot.js';
import { createTEKeyClick } from './key-click.js';
import { escapeHTML as html, projectedRemaining, tapeHTML, tapeSpan, tapeStep } from './tape.js';
import { teGeometry, teGlanceGeometry } from './geometry.js';
import { teCopy, teAvailableSome, teOverageReset, tePayAsYouGo, teShortWindow, teDuration, teEdgeWords, teModelWords, tePageNames, teRangeNames, teReminderWords, teReviewWords, teResetText, teReserveText, teEarlyRunOut, teWindowPeriod } from '../../strings/te.js';
import { canUseQuotaReading, limiting, modelKeys, PAGE_SIZE, planWide, quotaDeadline, quotaRows, slots, type ModelKey, type QuotaRow, type QuotaWindow } from './quota.js';
import { nextUsageDeadline, usageHTML } from './usage.js';
import { whereHTML } from './where.js';
import { modelMap } from './models.js';
import { teTourWords } from '../../strings/te.js';
import { mountTETour } from './tour.js';

const percent = (number: number) => Math.max(0, Math.min(100, number));
import { brand, brandMarks } from './brand.js';

const icons = ['M1 2h12v2H1zm0 4h9v2H1zm0 4h6v2H1z', 'M1 8h3v5H1zm5-3h3v8H6zm5-4h3v12h-3z',
  'M2 7h4l5-5m-5 5l5 5m-2-10h3v3m-3 7h3V9', 'M2 11l3-5 3 3 4-7M2 11h.5m3-5h.5m3 3h.5m4-7h.5',
  'M2 3l5 5 5-5M2 11h10', 'M3 5l4 4 4-4', 'M5.5 2.5h3v9h-3z',
  // 7: 到操控台 (a window with its title bar), 8: 展开 (a window with a small one inside); prototype IC_* (D22).
  'M1.5 2.5h11v9h-11zM1.5 5h11', 'M1.5 2.5h11v9h-11zM3.5 4.5h4v3h-4z'];
const icon = (index: number) => `<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
  <path d="${icons[index]}" ${index < 2 ? 'fill="currentColor"' : 'fill="none" stroke="currentColor"'}/></svg>`;
/** `glance`: spec 1.3, the 352 × 396 Glance (速览): mark, wordmark, 提醒, 展开 / 到操控台, the screen and keys 1–4. */
export type TEForm = 'deck' | 'glance';

function paint(root: HTMLElement, actions: CockpitActions, form: TEForm = 'deck') {
  const glance = form === 'glance';
  let offersDeck = false;
  const abort = new AbortController();
  const keyClick = createTEKeyClick();
  let selfTestDone = false;
  let appearance: Appearance;
  let showUsed = false;
  let redBelow: RedBelow = 15, yellowBelow: number | undefined;
  const reminderMemory = createCautionMemory(actions.acknowledge);
  let range: CockpitRange = INITIAL_RANGE;
  let model: DeckModel | null = null;
  let usageDeliveryAt = 0;
  let detected: readonly DetectedTool[] = [];
  let formMotion: Animation | undefined;
  let screenMotion: Animation | undefined;
  let screenPage = 0;
  let wireframe = false;
  let active = false, page = 0, scope = 'all', alerts = false, more = false;
  let hostScope = 'all', hostScopeRevision = 0;
  let modelID = '', preview: string | null = null, holdingDial = false;
  let tapeOffset = 0, tapeHover: number | null = null, tapeTimer: Animation | undefined;
  let gap: { row: string; window: string } | null = null;
  let note = '', noteTimer: Animation | undefined;
  const numbers = new Map<string, { text: string; remaining: number; reset: number }>();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const review = (key: keyof typeof teReviewWords.en) => teReviewWords[appearance.locale][key];
  const text = (key: keyof typeof teCopy.en) => teCopy[appearance.locale][key];
  const local = (value: { en: string; zh: string }) => value[appearance.locale === 'zh-CN' ? 'zh' : 'en'];
  const shortTime = (at: number) => new Date(at).toLocaleTimeString(appearance.locale, { hour: '2-digit', minute: '2-digit', hour12: false });
  const since = (minutes: number) => teDuration(appearance.locale, Math.max(0, Math.ceil(minutes)));
  const button = (role: string, action: string, css = '') =>
    `<button type="button" data-grid data-role="${role}" data-act="${action}" class="te-key ${css}"></button>`;

  const detents = [['L', -100], ['M', -50], ['H', 0], ['XH', 50], ['MAX', 100]] as const;
  const dialLabels = detents.map(([label, degrees]) => {
    const angle = degrees * Math.PI / 180;
    const x = 56 + 51 * Math.sin(angle), y = 56 - 51 * Math.cos(angle);
    const starOffset = degrees < 0 ? -10 : 6;
    return `<text data-role="te-detent" x="${x}" y="${y}">${label}</text><circle cx="${56 + 42 * Math.sin(angle)}" cy="${56 - 42 * Math.cos(angle)}" r="1.5"></circle>
      <text class="te-recommended-star" x="${x + starOffset}" y="${y}">★</text>`;
  }).join('');
  root.className = 'te-deck private-content';
  root.dataset.role = 'te-deck';
  root.dataset.form = form;
  root.style.transformOrigin = '50% 0';
  root.innerHTML = `<i class="te-brand" data-grid aria-hidden="true"></i>
    <svg class="te-wordmark" width="120" height="24" aria-label="ModelPlan"><text data-role="wordmark" x="0" y="20">ModelPlan</text></svg>
    <div class="te-range" data-grid role="group">${COCKPIT_RANGES.map(key => button('te-range-key', key)).join('')}</div>
    ${button('te-close', 'close')}${button('te-all', 'all')}
    ${Array.from({length: PAGE_SIZE}, (_, index) => button('te-subscription', String(index), 'te-sub')).join('')}
    ${button('te-next', 'next')}${button('te-alert', 'alerts')}
    <div class="te-screen" data-grid data-role="te-screen"></div>
    <div class="te-pages">${tePageNames.en.map((_, index) => button('te-page-key', 'page' + index)).join('')}</div>
    <div class="te-models">${Array.from({length: 4}, (_, index) => button('te-model-key', 'model' + index)).join('')}</div>
    <output class="te-dot" data-grid data-role="te-dot"></output>
    <svg class="te-dial-scale" width="112" height="112" aria-hidden="true">${dialLabels}</svg>
    <button class="te-dial" data-grid data-role="te-dial" data-act="dial" type="button"><i></i></button>
    ${glance ? button('te-expand', 'expand') : ''}`;
  const get = <T extends HTMLElement>(role: string) => root.querySelector<T>(`[data-role=${role}]`)!;
  const buttons = (role: string) => [...root.querySelectorAll<HTMLButtonElement>(`[data-role=${role}]`)];
  const screen = get('te-screen');
  screen.innerHTML = '<div class="te-top" role="table"></div><div class="te-lower"></div>';
  const tour = mountTETour(root, screen, () => actions.action('teTourDone'), abort.signal);
  const top = screen.firstElementChild as HTMLElement, lower = screen.lastElementChild as HTMLElement;
  const subKeys = buttons('te-subscription'), modelButtons = buttons('te-model-key');
  const rowBrand = (row: QuotaRow) => brand(row.row.vendorKey && Object.hasOwn(brandMarks, row.row.vendorKey) ?
    row.row.vendorKey : row.row.id, local(row.row.name));
  let rows: QuotaRow[] = [], models: ModelKey[] = [];

  const bar = (value: number, count = 12, needle?: number) =>
    `<span class="te-bar" aria-hidden="true">${Array.from({length: count}, (_, index) =>
      `<i class="${index < Math.round(percent(value) * count / 100) ? 'lit' : ''}${needle === index ? ' needle' : ''}"></i>`).join('')}</span>`;

  function observe(row: QuotaRow, now: number): string {
    if (!Number.isFinite(row.observed)) return row.failed ? text('cannotRead') : '';
    if (row.failed) return text('failed') + (now - row.observed >= 86_400_000 ? text('yesterday') : shortTime(row.observed));
    if (!row.stale) return '';
    const minutes = (now - row.observed) / 60_000;
    return minutes < 60 ? since(minutes) + text('ago') : text('last') + shortTime(row.observed);
  }

  function gapStart(window: QuotaWindow, row: QuotaRow, now: number) {
    if (row.stale || window.full || window.remaining === null || !(window.reset > now)) return null;
    const start = window.remaining === 0 ? now : window.runOut;
    return start !== null && start < window.reset ? start : null;
  }

  function value(window: QuotaWindow | undefined, row: QuotaRow, now: number, showLabel: boolean, emphasized: boolean): string {
    if (!window || window.remaining === null) return '<span class="te-missing"></span>';
    const remaining = projectedRemaining(window, row.stale ? now : now + tapeOffset, now)!;
    const amount = showUsed ? 100 - remaining : remaining;
    // Design review #1716 r2: the reading and its bar follow the actual remaining amount (100% lights all 12 cells). A
    // window the engine calls full may run over (AUD-07), so it is never written as used up.
    const number = !window.full && !showUsed && amount === 0 ? text('used') : String(Math.round(amount));
    const until = window.reset - now - tapeOffset;
    const reset = until > 0 ? since(until / 60_000) : '';
    const seconds = window.wire.durationSeconds;
    const needle = reset && seconds ? Math.round(percent(until / (seconds * 10)) / 100 * 11) : undefined;
    // Design review #1716 r3 (AUD-07): at the limit but able to run over reads 0%, with "超额按量 · …后恢复" below.
    const description = !reset ? '' : window.full && remaining <= 0 ? teOverageReset(appearance.locale, reset) :
      teResetText(appearance.locale, reset, remaining === 0);
    const label = showLabel ? local(window.wire.label) : '';
    const unit = /^\d+$/.test(number) ? '%' : '';
    const inspect = !tapeOffset && gapStart(window, row, now) !== null;
    const reading = `<b><span data-role="reading-number">${html(number)}<sup>${unit}</sup></span></b>`;
    const readingButton = inspect ? `<button type="button" class="te-gap-reading" data-act="quota-gap"
      data-gap-row="${html(row.id)}" data-gap-window="${html(window.wire.id)}"
      aria-label="${html(teEdgeWords[appearance.locale].inspect + ' · ' + local(row.row.name) + ' · ' + local(window.wire.label) + ' · ' + number + unit)}"
      aria-pressed="${gap?.row === row.id && gap.window === window.wire.id}">${reading}</button>` : reading;
    return `<span class="te-value${emphasized ? '' : ' te-secondary'}" data-role="quota-value" data-reading="${html(row.id + ':' + window.wire.id)}"
      data-remaining="${remaining}" data-reset="${window.reset}">
      <span class="te-reading-clip">${readingButton}
      ${window.runOut && !tapeOffset ? '<i class="te-badge te-warning">!</i>' : ''}</span>
      ${bar(amount, 12, needle)}
      ${label || description ? `<small>${html([label, description].filter(Boolean).join(' · '))}</small>` : ''}</span>`;
  }

  /** Glance's window column (prototype compactSVG): 5h / 7d / 30d, 5时 / 周 / 30天; never truncated. */
  function shortWindow(window: QuotaWindow): string {
    return teShortWindow(appearance.locale, window.wire.durationSeconds) ?? local(window.wire.label);
  }

  function windowRow(window: QuotaWindow, row: QuotaRow, now: number): string {
    const period = teWindowPeriod(appearance.locale, window.wire.durationSeconds);
    const remaining = projectedRemaining(window, now + tapeOffset, now);
    const until = window.reset - now - tapeOffset;
    const duration = (window.wire.durationSeconds ?? 0) * 1000;
    const pace = row.stale || window.full || remaining === null || !(until > 0 && until <= duration) ? '' :
      remaining === 0 ? review("waitForReset") : remaining >= 100 * until / duration ? review("slowerPace") : review("fasterPace");
    return `<div class="te-window-row" role="row"><span class="te-window-label" role="rowheader">
      <b>${html(local(window.wire.label))}</b>${period ? `<small>${html(period)}</small>` : ''}</span>
      <span role="cell">${value(window, row, now, false, true)}</span>
      <span class="te-muted" role="cell">${html(pace)}</span></div>`;
  }

  function compare(key: ModelKey, markCurrent = false) {
    const showing = preview && !holdingDial;
    const level = key.model.efforts.find(effort => effort.effort === (showing ? preview : key.current));
    const current = key.model.efforts.find(effort => effort.effort === key.current);
    if (!level || !current) return '';
    const speed = (time: number | null) => time !== null && time > 0 ? 1 / time : null;
    const measures = [
      [text('ability'), level.ability, current.ability, true],
      [text('cost'), level.cost, current.cost, false],
      [text('speed'), speed(level.time), speed(current.time), false],
    ] as const;
    const result = (a: number | null, b: number | null, ability: boolean) => {
      if (a === null || b === null || !(b > 0)) return '—';
      const ratio = a / b;
      if (!ability) return ratio.toFixed(2) + '×';
      const change = Math.round((ratio - 1) * 100);
      const sign = change === 0 ? '±' : change < 0 ? '−' : '+';
      return `${sign}${Math.abs(change)}%`;
    };
    const star = markCurrent && !showing && level.effort === key.model.recommended ? '<i class="star">★</i>' : '';
    return `<h2><span class="te-badge">${showing ? review("previewBadge") : teModelWords[appearance.locale].current}${star}${effortMark(level.effort)}</span> ${html(key.model.name)}</h2>
      <div class="te-comparison">${measures.map(([label, a, b, ability]) => {
        const scale = Math.max(a ?? 0, b ?? 0) * 1.1;
        const shown = a === null || scale <= 0 ? 0 : a / scale;
        return `<div><span>${label}</span><strong data-role="comparison-value">${result(a, b, ability)}</strong>
          ${bar(shown * 100, 12, b === null || scale <= 0 ? undefined : Math.max(0, Math.round(b / scale * 12) - 1))}</div>`;
      }).join('')}</div>
      <p>${text('compare')}${effortMark(current.effort)}${review("comparisonBasis")}</p>`;
  }

  /** Spec §2 按量最后 / design review #1716 r3: credits, or a plan window at its limit that may run over (AUD-07). */
  function payAsYouGo(row: QuotaRow, now: number) {
    if (row.account?.kind === 'api' && (row.account.credits?.balance ?? 0) > 0) return true;
    return row.windows.filter(planWide).some(window => window.full && (projectedRemaining(window, now + tapeOffset, now) ?? 0) <= 0);
  }
  /** A name in the availability line, marked（按量）when it is billed per use. */
  function availableName(row: QuotaRow, now: number) {
    const name = local(row.row.name);
    return payAsYouGo(row, now) ? tePayAsYouGo(appearance.locale, name) : name;
  }

  function availableRows(now: number) {
    const usable = (row: QuotaRow) => row.windows.filter(planWide).filter(window => window.remaining !== null);
    // Admission: API credits, or every plan window has room or may run over (AUD-07). An exhausted hard limit always wins
    // (Codex review #1716): payAsYouGo only labels and orders what is admitted.
    const credits = (row: QuotaRow) => row.account?.kind === 'api' && (row.account.credits?.balance ?? 0) > 0;
    const metered = (row: QuotaRow) => payAsYouGo(row, now);
    const horizon = (row: QuotaRow) => Math.min(...usable(row).map(window => window.runOut ?? Infinity));
    const strength = (row: QuotaRow) => Math.min(...usable(row).map(window => window.full ? 100 : window.remaining!));
    return rows.filter(row => {
      const windows = usable(row);
      return canUseQuotaReading(row, now) && (credits(row) || windows.length > 0 &&
        windows.every(window => window.full || (projectedRemaining(window, now + tapeOffset, now) ?? 0) > 0));
    }).sort((a, b) => Number(metered(a)) - Number(metered(b)) ||
      Number(a.account?.kind === 'api') - Number(b.account?.kind === 'api') || horizon(b) - horizon(a) || strength(b) - strength(a));
  }

  function warning(row: QuotaRow, window: QuotaWindow, now: number, available: QuotaRow[]): string {
    const name = local(row.row.name), label = local(window.wire.label), when = since((window.runOut! - now) / 60_000);
    const alternative = available.find(entry => entry !== row), next = alternative && local(alternative.row.name);
    const metered = !!alternative && payAsYouGo(alternative, now);
    return teEarlyRunOut(appearance.locale, name, label, when, next, metered);
  }

  function gapDetails(now: number, visible: QuotaRow[], selected: QuotaRow | undefined) {
    const row = rows.find(row => row.id === gap?.row);
    const window = row?.windows.find(window => window.wire.id === gap?.window);
    if (!row || !window) return '';
    const start = gapStart(window, row, now);
    if (start === null) return '';
    const words = teEdgeWords[appearance.locale], duration = window.reset - now;
    const percent = 100 * (start - now) / duration;
    const alternatives = availableRows(now).filter(other => other !== row &&
      other.account?.kind !== 'api' && other.windows.filter(planWide)
        .every(candidate => candidate.remaining !== null &&
          (candidate.full || candidate.runOut !== null && candidate.runOut >= window.reset)));
    const detail = alternatives.map(other => local(other.row.name)).join(text('listSeparator'));
    if (window.remaining === 0 && model) {
      const captionParts = { name: local(row.row.name), window: local(window.wire.label), reset: shortTime(window.reset) };
      const caption = words.exhausted.replace(/\{(name|window|reset)\}/g,
        (_, part: keyof typeof captionParts) => captionParts[part]);
      const cover = detail ? words.covered + ' · ' + detail : words.noCover;
      return `<section data-role="te-quota-gap">
        <h2 class="te-gap-caption"><span title="${html(caption)}">${html(caption)}</span>
          <small>${words.gap} ${since((window.reset - now) / 60_000)}</small></h2>
        <p class="te-tape-note te-muted">${html(cover)}</p>
        ${tapeHTML(model.data, visible, selected, now, range, appearance.locale, local, { row, window })}
      </section>`;
    }
    return `<section data-role="te-quota-gap">
      <h2>${html(local(row.row.name) + ' · ' + local(window.wire.label))}<small>${words.gap} ${since((window.reset - start) / 60_000)}</small></h2>
      <p>${html(detail ? words.covered + ' · ' + detail : words.noCover)} · ${words.estimate}</p>
      <div class="te-gap-track">
        <i class="te-gap-run" data-tape-right="${100 - percent}%"></i>
        <i class="te-gap-dot" data-tape-left="${percent}%" title="${words.expected} · ${html(shortTime(start))}"></i>
        <i class="te-gap-band" data-tape-left="${percent}%" title="${words.gap}"></i>
        <i class="te-gap-reset" data-role="te-gap-reset" title="${review('tapeRecovery')} · ${html(shortTime(window.reset))}"></i>
      </div>
      <p class="te-muted">${words.expected} ${shortTime(start)} · ${review('tapeRecovery')} ${shortTime(window.reset)}</p>
    </section>`;
  }

  function unread(selected: QuotaRow) {
    const code = selected.account?.lastFailure?.code ?? selected.row.reason.code;
    const keychain = code.startsWith('keychain_');
    const privacy = code === 'privacy_blocked';
    const permission = code === 'file_unreadable';
    const format = ['schema_changed', 'parse_error', 'update_required'].includes(code);
    const signedOut = ['login_expired', 'not_signed_in', 'http_401'].includes(code);
    const label = keychain ? review("keychainAccess") : (permission || privacy) ? text('permissions') :
      format ? text('vendorFormat') : signedOut ? text('signedOut') : text('network');
    const action = keychain || privacy || format && !appearance.teCanUpdate ? 'subscriptions' :
      permission ? 'permission' : format ? 'update' : 'retry';
    const hint = keychain ? review("keychainHint") : privacy ? review("subscriptionPermissionsHint") :
      permission ? review("permissionHint") : format ?
        (appearance.teCanUpdate ? review("updateHint") : teEdgeWords[appearance.locale].formatSettings) :
      signedOut ? review("signInHint") : review("networkHint");
    const last = Number.isFinite(selected.observed) ? review("lastSuccessful") + shortTime(selected.observed) : '';
    return `<h2><span class="te-badge">?</span> ${label}<small>${html(last)}</small></h2>
      <p class="te-muted">${last ? review("retainedNote") :
        review("noPrevious")}</p>
      <p>${hint}</p><button type="button" data-primary data-act="${action}">${action === 'subscriptions' ?
        review("subscriptions") : (permission ? review("openSystemSettings") :
        format ? text('checkUpdates') : text('retry')) + ' ⏎'}</button>
      ${action === 'subscriptions' ? '' : `<button type="button" class="te-outline" data-act="subscriptions">${review("subscriptions")}</button>`}`;
  }

  function pendingTools() {
    const list = rows.filter(row => row.consent).map(row => ({
      id: row.row.id, name: local(row.row.name), detected: true,
    }));
    return [...list, ...detected.filter(tool => tool.detected && !rows.some(row => row.row.id === tool.id))];
  }

  function consentTool() {
    return pendingTools().find(tool => scope === 'consent:' + tool.id);
  }

  function consentSources(tool: string) {
    return detected.find(entry => entry.id === tool && entry.detected)?.quotaSources ?? [];
  }

  function sourceDescription(tool: string) {
    const sources = consentSources(tool);
    return sources.length ? sources.map(source => source === 'runtime' ? review("runtimeSource") :
      review("statusSource")).join(' · ') : review("readerPath");
  }

  function consentPanel() {
    const tool = consentTool();
    if (!tool) return `<h2>${text('consentTitle')}</h2><p>${review("chooseOne")}</p>`;
    const sources = consentSources(tool.id);
    const manage = `<button type="button" class="te-outline" data-act="subscriptions">${review("subscriptions")}</button>`;
    const confirm = sources.length ?
      `<button type="button" data-primary data-act="consent" data-tool="${html(tool.id)}" data-sources="${sources.join(',')}">${review("allowRead")}</button>` :
      '';
    const later = `<button type="button" class="te-outline" data-act="all">${text('notNow')} Esc</button>`;
    return `<h2 data-role="consent-title" tabindex="-1">${html(tool.name)} · ${text('consentTitle')}</h2><dl class="te-consent">
      <dt>${review("reads")}</dt><dd>${[review("quotaWindows"), review("remainingAmounts"), review("resetTimes")].map(item =>
        `<div>${item}</div>`).join('')}</dd>
      <dt>${review("from")}</dt><dd>${sourceDescription(tool.id)}</dd>
      <dt>${review("keeps")}</dt><dd>${review("keepsHint")}</dd>
      <dt>${review("never")}</dt><dd>${review("neverHint")}</dd>
      </dl>${confirm}${later}${manage}`;
  }

  function conclusions(selected: QuotaRow | undefined, visible: QuotaRow[], now: number, waiting: boolean) {
    const key = models.find(entry => entry.model.id === modelID);
    if (preview && key && !holdingDial) return compare(key);
    if (selected?.consent || waiting || scope.startsWith('consent:')) return consentPanel();
    if (selected?.failed) return unread(selected);
    if (!rows.length) return `<h2>${teEdgeWords[appearance.locale].noSubscriptions}</h2><p class="te-muted">${teEdgeWords[appearance.locale].empty}</p>
      <button type="button" data-primary data-act="subscriptions">${review('subscriptions')}</button>`;
    const gapView = gap && !tapeOffset ? gapDetails(now, visible, selected) : '';
    if (gapView) return gapView;
    const available = availableRows(now);
    const name = (row: QuotaRow) => local(row.row.name);
    const words = teEdgeWords[appearance.locale];
    const affected = (selected ? [selected] : rows).flatMap(row => row.windows.filter(window => planWide(window) && window.runOut)
      .map(window => ({ row, window }))).sort((a, b) => a.window.runOut! - b.window.runOut!);
    const urgent = affected[0];
    const heading = selected ? name(selected) + (selected.account?.plan.name ? ' · ' + local(selected.account.plan.name) : '') :
      rows.length && rows.every(row => row.failed) ? review("failedAll") :
      available.length ? text('available') + available.map(row => availableName(row, now)).join(text('listSeparator')) :
      rows.some(row => row.stale && !row.failed && canUseQuotaReading(row, now)) ? words.freshness : text('noneAvailable');
    const previewPlate = tapeOffset ? `<div class="te-tape-preview"><span class="te-badge">${review("previewBadge")}${html(new Date(now + tapeOffset).toLocaleString(appearance.locale,
      { weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }))}</span>
      <button type="button" class="te-outline" data-act="tape-now">${review("backToNow")}</button></div>` : '';
    const detail = note || (tapeOffset ? review("tapeEstimate") :
      urgent ? warning(urgent.row, urgent.window, now, available) : selected ? observe(selected, now) : '');
    const badge = urgent && !note && !tapeOffset ? '<span class="te-badge te-warning" aria-hidden="true">!</span>' : '';
    const meteredTail = available.at(-1) && payAsYouGo(available.at(-1)!, now) ? ' data-metered-tail' : '';
    const names = !selected && available.length ? ` data-available-names="${html(JSON.stringify(available.map(row => availableName(row, now))))}"${meteredTail}` : '';
    return `<h2 class="te-quota-conclusion" title="${html(heading)}"${names}>${html(heading)}</h2>${previewPlate}<p class="te-tape-note">${badge}${html(detail)}</p>` +
      (model && !glance ? tapeHTML(model.data, visible, selected, now, range, appearance.locale, local) : '');
  }

  function fitQuotaConclusion() {
    const heading = lower.querySelector<HTMLElement>('.te-quota-conclusion');
    if (!heading) return;
    const preview = lower.querySelector<HTMLElement>('.te-tape-preview');
    heading.style.marginInlineEnd = preview ? `${preview.offsetWidth + 5}px` : '';
    if (!heading.dataset.availableNames) return;
    const names: string[] = JSON.parse(heading.dataset.availableNames);
    const words = teEdgeWords[appearance.locale];
    const paid = heading.hasAttribute('data-metered-tail') ? names.pop() : undefined;
    const separator = text('listSeparator');
    const prefix = text('available');
    const overflows = () => heading.scrollWidth > heading.clientWidth;
    const show = (summary: string) => {
      heading.textContent = prefix + [summary, paid].filter(Boolean).join(separator);
    };
    heading.textContent = heading.title;
    for (let shown = names.length - 1; shown > 0 && overflows(); shown--) {
      const suffix = words.availableMore.replace('{total}', String(names.length)).replace('{remaining}', String(names.length - shown));
      show(names.slice(0, shown).join(separator) + suffix);
    }
    if (overflows()) show(names.length ? words.availableCount.replace('{total}', String(names.length)) : '');
    if (paid && overflows()) {
      const suffix = words.meteredSuffix;
      const vendor = paid.endsWith(suffix) ? paid.slice(0, -suffix.length).trim() : paid;
      const parts = vendor.split(/\s+/).filter(Boolean);
      const count = words.availableCount.replace('{total}', String(names.length));
      for (let shown = parts.length; shown > 0; shown--) {
        heading.textContent = prefix + count + separator + tePayAsYouGo(appearance.locale, parts.slice(0, shown).join(' '));
        if (!overflows()) return;
      }
      heading.textContent = prefix + count + separator + suffix.trim();
    }
  }

  function refresh() {
    if (!appearance) return;
    const now = model?.now ?? Date.now();
    rows = model ? quotaRows(model.data, now) : [];
    const selected = rows.find(row => row.id === scope);
    const pending = pendingTools();
    const detectionList = pending.length > 0 && rows.every(row => row.consent);
    const allQuotaTitle = !detectionList && rows.length > PAGE_SIZE ?
      text('quotaAllCount').replace('{n}', String(rows.length)) : text('quotaAll');
    const maxPage = Math.max(0, Math.ceil((detectionList ? pending.length : rows.length) / PAGE_SIZE) - 1);
    page = Math.min(maxPage, page);
    if (selected && !detectionList) page = Math.floor(rows.indexOf(selected) / PAGE_SIZE);
    const visible = rows.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const visiblePending = pending.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    models = model ? modelKeys(model.data, selected ? [selected] : rows, range, now) : [];
    if (!models.some(entry => entry.model.id === modelID)) { modelID = models[0]?.model.id ?? ''; preview = null; }
    const key = models.find(entry => entry.model.id === modelID);
    const dial = get<HTMLButtonElement>('te-dial');
    dial.disabled = !key?.current || !key.model.efforts.some(effort => effort.effort === key.current);
    dial.setAttribute('aria-label', text('preview'));
    const displayedEffort = (!holdingDial ? preview : null) ?? key?.current ?? null;
    const detent = detents.findIndex(([label]) => label === effortMark(displayedEffort));
    dial.style.setProperty('--te-detent', (detents[detent]?.[1] ?? -100) + 'deg');
    root.querySelectorAll<SVGTextElement>('[data-role=te-detent]').forEach((label, index) => {
      label.classList.toggle('current', index === detent);
      label.classList.toggle('recommended', detents[index][0] === effortMark(key?.model.recommended));
    });
    root.dataset.finish = appearance.theme === 'day' ? 'silver' : 'black';
    root.dataset.contrast = String(!!appearance.teContrast || matchMedia('(prefers-contrast: more)').matches);
    document.documentElement.lang = appearance.locale;
    root.dataset.reduceMotion = String(appearance.reduceMotion || (!appearance.teMotionOff && reduced.matches));
    get('te-close').innerHTML = icon(4) + text('close');
    get('te-all').textContent = text('all');
    get('te-all').setAttribute('aria-pressed', String(!selected));
    const pageKey = get<HTMLButtonElement>('te-next');
    pageKey.disabled = maxPage === 0;
    pageKey.innerHTML = icon(5) + text('next');
    const reminders = model ? cautionItems(model.data, now, redBelow, yellowBelow).filter(item => item.topic !== 'advice') : [];
    reminderMemory.update(reminders, model ? readWindows(model.data, now) : new Map(), false);
    const unreadCount = reminderMemory.unread(), reminderKey = get('te-alert');
    const reminderWords = teReminderWords[appearance.locale];
    const unreadLabel = unreadCount ? reminderWords.unread.replace('{n}', String(unreadCount)) : reminderWords.none;
    reminderKey.innerHTML = icon(6) + text('alerts') + '<i class="te-reminder-lamp" aria-hidden="true"></i>';
    reminderKey.dataset.unread = String(unreadCount);
    reminderKey.setAttribute('aria-pressed', String(alerts));
    reminderKey.title = alerts ? reminderWords.close : unreadLabel;
    if (glance) {
      const expand = get('te-expand');
      expand.innerHTML = icon(offersDeck ? 7 : 8) + text(offersDeck ? 'toDeck' : 'expand');
      expand.setAttribute('aria-label', offersDeck ? text('toDeck') + ' (⌘↩)' : text('expandLabel'));
    }
    buttons('te-range-key').forEach((button, index) => {
      const value = COCKPIT_RANGES[index];
      button.textContent = teRangeNames[appearance.locale][value];
      button.setAttribute('aria-pressed', String(value === range));
    });
    subKeys.forEach((button, index) => {
      const row = detectionList ? undefined : visible[index];
      const detectedOnly = detectionList ? visiblePending[index] : undefined;
      const name = row ? local(row.row.name) : detectedOnly?.name ?? '';
      button.disabled = !row && !detectedOnly;
      button.dataset.running = String(!!row?.workingUntil);
      button.dataset.exhausted = String(!!row && limiting(row.windows)?.remaining === 0);
      button.setAttribute('aria-pressed', String((!!row && row === selected) || scope === "consent:" + detectedOnly?.id));
      button.setAttribute('aria-label', name ? `${index + 1} · ${name}` : String(index + 1));
      const content = `<b>${index + 1}</b>${row ? rowBrand(row) : detectedOnly ? brand(detectedOnly.id, name) : ''}<i class="te-running-lamp" aria-hidden="true"></i>`;
      if (button.innerHTML !== content) button.innerHTML = content;
    });
    buttons('te-page-key').forEach((button, index) => {
      button.innerHTML = icon(index) + tePageNames[appearance.locale][index];
      button.setAttribute('aria-pressed', String(index === screenPage));
    });
    modelButtons.forEach((button, index) => {
      const entry = models[index];
      button.disabled = index === 3 ? models.length <= 3 : !entry;
      button.setAttribute('aria-pressed', String(index === 3 ? more : !!entry && entry.model.id === modelID));
      const parts = entry?.model.name.match(/^(.*?)(?:[- ]([A-Za-z][A-Za-z-]*))$/);
      button.innerHTML = index === 3 ? `<span class="te-model-window">${text('more')}${models.length > 3 ? ' +' + (models.length - 3) : ''}</span>` :
        entry ? `<span class="te-model-window"><span>${html(parts?.[1] ?? entry.model.name)}</span>
        <span class="te-model-bottom"><span>${html(parts?.[2] ?? '')}</span><b>${entry.current === entry.model.recommended ?
          '<i class="star">★</i>' : ''}${effortMark(entry.current)}</b></span></span>` : '';
      button.title = index === 3 ? text('moreModels') : entry?.model.name ?? '';
    });
    const dot = get('te-dot');
    const showingPreview = !!preview && !holdingDial;
    const caption = showingPreview ? review("previewDisplay") : key?.model.name ?? review("emptyModelDisplay");
    const currentCaption = showingPreview && key?.current ? `${review("currentDisplay")} ${effortMark(key.current)}` : '';
    const label = key ? `${showingPreview ? review("previewBadge") : ''}${key.model.name} ${effortMark(displayedEffort)}` :
      review("emptyModelDisplay");
    const accessibleLabel = currentCaption ? `${label} · ${currentCaption}` : label;
    if (dot.getAttribute('aria-label') !== accessibleLabel) {
      dot.setAttribute('aria-label', accessibleLabel);
      dot.innerHTML = dotMatrix(key, displayedEffort, showingPreview, caption, currentCaption);
    }
    const focusedTool = pending.find(tool => scope === 'consent:' + tool.id);
    const firstRun = scope === 'all' && detectionList;
    const usage = screenPage === 1 && !firstRun && !focusedTool ? usageHTML(model?.data, selected ? [selected] : rows, visible,
      selected, models, now, usageDeliveryAt, range, appearance.locale, rowBrand, row => observe(row, now), bar) : undefined;
    const where = screenPage === 2 && !firstRun && !focusedTool ?
      whereHTML(model?.data, rows, selected, range, appearance, now, rowBrand) : undefined;
    const modelsPage = screenPage === 3 && !firstRun && !focusedTool;
    const map = modelsPage ? modelMap(models, key, showingPreview ? preview : null, wireframe, appearance.locale) : undefined;
    const modelView = map ? { top: map.html, lower: key ? compare(key, true) : '', labels: '' } : undefined;
    const pageView = usage ?? where ?? modelView;
    const heading = firstRun && appearance.teTour ? teTourWords[appearance.locale].firstRun : pageView ? tePageNames[appearance.locale][screenPage] + ' · ' + (map?.wireframe ?
      teModelWords[appearance.locale].view3D : selected ? local(selected.row.name) : text('all')) :
      focusedTool ? tePageNames[appearance.locale][screenPage] + ' · ' + focusedTool.name :
      selected ? text('quotaPrefix') + local(selected.row.name) : allQuotaTitle;
    const rowsHTML = pageView?.top ?? (selected ? [selected] : visible).map(row => {
      const name = local(row.row.name);
      const plan = row.account?.plan.name ? local(row.account.plan.name) : '';
      const reserve = model && row.account ? cardFacts(model.data, { key: row.id, row: row.row, account: row.account, unstable: false }, now)?.count : null;
      const status = observe(row, now) || [plan, reserve ? teReserveText(appearance.locale, reserve) : ''].filter(Boolean).join(' · ');
      const summary = `<strong>${rowBrand(row)}<span>
        <span class="te-reading-name" title="${html(name)}">${html(name)}</span>
        <small title="${html(status)}">${html(status)}</small></span></strong>`;
      const readingClass = 'te-reading' + (row.stale ? ' stale' : '');
      if (selected && !row.consent) {
        return `<div class="${readingClass} te-window-list" role="rowgroup">
          <div role="row">${summary}</div>${row.windows.map(window => windowRow(window, row, now)).join('')}</div>`;
      }
      const fields = slots(row.windows);
      const tightest = limiting(fields.filter((window): window is QuotaWindow => !!window));
      // Glance (Codex review #1716): its one reading comes from all plan-wide windows, not the Deck's lossy column slots,
      // so a model-scoped window never stands in for the plan. A full window is never the limiting one; then the first
      // plan-wide window with a reading is shown.
      const planWindows = row.windows.filter(planWide);
      const shown = limiting(planWindows) ?? planWindows.find(window => window.remaining !== null) ?? planWindows[0];
      if (glance && !row.consent) {
        // Spec 1.3 / prototype compactSVG: one line per subscription, its tightest window only.
        return `<div role="row" class="${readingClass} te-glance-row">${summary}
          <small class="te-window-name">${shown ? html(shortWindow(shown)) : ''}</small>
          ${value(shown, row, now, false, true)}</div>`;
      }
      return `<div role="row" class="${readingClass}">${summary}
        ${row.consent ? `<button type="button" class="te-consent-link"
          data-act="consent-review:${html(row.row.id)}">${text('consentHint')}</button>` :
          fields.map((window, index) => value(window, row, now, index === 2, window === tightest)).join('')}</div>`;
    }).join('');
    const tourFirst = firstRun && appearance.teTour;
    const detectedHTML = firstRun ? visiblePending.map(tool => `<div class="te-first-row" role="row">${brand(tool.id, tool.name)}
      <button type="button" data-act="consent-review:${html(tool.id)}">${html(tool.name)}</button>
      <span>${review("signInFound")}${tourFirst ? '' : ' · ' + review("planUnread")}<small>${sourceDescription(tool.id)}</small></span></div>`).join('') +
      (tourFirst && visiblePending.length < 4 ? `<p class="te-tour-add">${teTourWords[appearance.locale].addHint}</p>` : '') : '';
    const newest = reminderMemory.peek();
    const lowerHTML = alerts ? `<section data-role="te-reminder-list"><h2>${text('alerts')}
      <small>${html(unreadLabel)}</small></h2>${reminders.length ?
      `<ul class="te-reminders">${reminders.map(item =>
        `<li data-level="${item.level}" data-newest="${item.stable === newest}">
          <i aria-hidden="true">${item.level === 'blue' ? '◇' : item.level === 'grey' ? '?' : '!'}</i>
          <span>${html(local(item.text).replace(/。$/, ''))}</span></li>`).join('')}</ul>` :
      `<p class="te-muted">${review("noReminders")}</p>`}</section>` :
      more ? `<h2>${text('moreModels')}</h2>${models.slice(3).map((entry, index) =>
      `<button type="button" data-act="extra:${index}">${html(entry.model.name)}</button>`).join('')}` :
      pageView && (pageView !== where || !selected?.failed) && !(preview && key && !holdingDial) ? pageView.lower : conclusions(selected, visible, now, firstRun);
    top.setAttribute('aria-label', heading);
    top.dataset.single = String(!!selected || !!focusedTool);
    top.dataset.usage = String(!!usage);
    top.dataset.where = String(!!where);
    top.dataset.models = String(modelsPage);
    screen.dataset.consent = String(!!selected?.consent || firstRun || scope.startsWith('consent:'));
    const bank = maxPage && !selected ? `${page + 1}/${maxPage + 1}` : '';
    const pageMarker = bank ? `<small data-role="page-index">${bank}</small>` : '';
    const topHTML = `<header class="te-screen-title"><b>${html(heading)}</b>${map ?
      `<span class="te-map-header"><small>${map.legend}</small><small>${map.hint}</small></span>${pageMarker}` : usage ?
      `<span class="te-usage-header-meta"><small data-role="te-usage-header-range">${usage.rangeLabel}</small>${pageMarker}</span>` :
      pageMarker}</header>
      ${pageView?.labels ?? (!selected && !firstRun && !focusedTool && !glance ? `<div class="te-column-labels"><span></span><small>${text('fiveHours')}</small><small>${text('week')}</small><small>${text('other')}</small></div>` : '')}
      ${detectedHTML || rowsHTML || (rows.length ? `<p>${text('noReadings')}</p>` : '')}`;
    if (top.dataset.html !== topHTML) {
      const focusedGap = document.activeElement instanceof HTMLButtonElement && top.contains(document.activeElement)
        ? document.activeElement.dataset : undefined;
      top.innerHTML = topHTML;
      if (focusedGap?.gapRow && focusedGap.gapWindow) {
        const selector = `[data-gap-row="${CSS.escape(focusedGap.gapRow)}"][data-gap-window="${CSS.escape(focusedGap.gapWindow)}"]`;
        top.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
      }
      top.dataset.html = topHTML;
      animateReadings();
    }
    if (lower.dataset.html !== lowerHTML) {
      const focusedRole = (document.activeElement as HTMLElement | null)?.dataset.role;
      lower.innerHTML = lowerHTML;
      fitQuotaConclusion();
      if (document.fonts.status === 'loading') void document.fonts.ready.then(fitQuotaConclusion);
      for (const marker of lower.querySelectorAll<HTMLElement>('[data-tape-left]')) {
        marker.style.left = marker.dataset.tapeLeft!;
        if (marker.dataset.tapeRight) marker.style.right = marker.dataset.tapeRight;
      }
      for (const column of lower.querySelectorAll<HTMLElement>('[data-role=te-usage-bar]')) {
        column.style.setProperty('--te-bar-height', column.dataset.height! + 'px');
      }
      lower.dataset.html = lowerHTML;
      fitAvailability();
      if (focusedRole === 'quota-tape' || focusedRole === 'consent-title') {
        lower.querySelector<HTMLElement>('[data-role="' + focusedRole + '"]')?.focus({ preventScroll: true });
      }
    }
    paintTapeCursor();
    tour.show(active && !!model, appearance.teTour === true, appearance.locale);
  }

  /** Design review #1716 (1): "能用：…" stays on one line; names that do not fit become "等 N 家" / "+N". */
  function fitAvailability() {
    const heading = lower.querySelector<HTMLElement>('h2[data-available]');
    if (!heading) return;
    const names = JSON.parse(heading.dataset.available!) as string[];
    for (let shown = names.length - 1; shown >= 1 && heading.scrollWidth > heading.clientWidth; shown--) {
      heading.textContent = teAvailableSome(appearance.locale, names.slice(0, shown), names.length);
    }
  }

  function after(owner: Element, duration: number, callback: () => void) {
    const animation = owner.animate([], { duration });
    animation.addEventListener('finish', callback, { once: true, signal: abort.signal });
    return animation;
  }

  function animateReadings() {
    const seen = new Set<string>();
    for (const value of top.querySelectorAll<HTMLElement>('[data-reading]')) {
      const id = value.dataset.reading!, number = value.querySelector<HTMLElement>('[data-role=reading-number]')!;
      const next = { text: number.textContent ?? '', remaining: Number(value.dataset.remaining), reset: Number(value.dataset.reset) };
      const previous = numbers.get(id);
      if (active && previous && previous.text !== next.text && !tapeOffset) {
        number.animate(root.dataset.reduceMotion === 'true' ? [{opacity: 0}, {opacity: 1}] :
          [{transform: 'translateY(100%)'}, {transform: 'translateY(0)'}], {duration: 150, easing: 'cubic-bezier(.2,.8,.2,1)'});
        if (previous.remaining === 0 && next.remaining > 0 && next.reset > previous.reset && root.dataset.reduceMotion !== 'true') {
          [...value.querySelectorAll('.te-bar .lit')].forEach((segment, index) =>
            segment.animate([{opacity: 0}, {opacity: 1}], {duration: 60, delay: index * 30, fill: 'backwards'}));
          const digits = number.firstChild;
          if (digits && /^\d+%$/.test(next.text)) {
            for (let step = 1; step <= 12; step++) {
              after(number, step * 32, () => {
                digits.textContent = String(Math.round((showUsed ? 100 - next.remaining : next.remaining) * step / 12));
              });
            }
          }
          const dot = get('te-dot'), original = dot.innerHTML;
          dot.textContent = '100 FULL';
          after(dot, 1000, () => { if (dot.textContent === '100 FULL') dot.innerHTML = original; });
        }
      }
      if (!tapeOffset) numbers.set(id, next);
      seen.add(id);
    }
    for (const id of numbers.keys()) if (!seen.has(id)) numbers.delete(id);
  }

  function select(index: number) {
    const position = page * PAGE_SIZE + index;
    if (rows.every(row => row.consent)) {
      const tool = pendingTools()[position];
      if (tool) act('consent-review:' + tool.id);
      return;
    }
    const row = rows[position];
    if (!row) return;
    if (row.consent) { act('consent-review:' + row.row.id); return; }
    scope = row.id;
    actions.action('scopeSelect', scope);
    preview = null; more = false; alerts = false; modelID = ''; resetTape();
    refresh();
  }
  function stepDial(step: number) {
    const key = models.find(entry => entry.model.id === modelID);
    if (!key?.current) return;
    const levels = key.model.efforts;
    const current = levels.findIndex(effort => effort.effort === (preview ?? key.current));
    if (current < 0) return;
    const next = levels[Math.min(levels.length - 1, Math.max(0, current + step))]?.effort;
    if (next && next !== (preview ?? key.current) && !appearance.reduceMotion && (appearance.teMotionOff || !reduced.matches)) actions.action('deckDetent');
    preview = next && next !== key.current ? next : null;
    alerts = false; more = false;
    refresh();
  }
  function act(action: string, button?: HTMLButtonElement) {
    if (!active) return;
    const selected = rows.find(row => row.id === scope);
    const dismissed = action === 'all' ? consentTool() : undefined;
    if (/^[0-3]$/.test(action)) {
      const previous = scope;
      select(Number(action));
      if (screenPage !== 0 && scope !== previous && !scope.startsWith('consent:')) wipePage();
      return;
    }
    const previousPage = screenPage, previousScope = scope, previousRange = range, previousWireframe = wireframe;
    if (action === 'close') {
      moveForm(false);
      return;
    }
    if (action === 'expand') { actions.action('glanceToDeck'); return; }
    else if (action === 'all' || action === 'next') {
      resetTape();
      scope = 'all'; actions.action('scopeSelect', 'all'); preview = null; more = false; alerts = false; modelID = '';
      if (action === 'next') {
        const count = rows.every(row => row.consent) ? pendingTools().length : rows.length;
        page = (page + 1) % Math.max(1, Math.ceil(count / PAGE_SIZE));
      }
    } else if (COCKPIT_RANGES.includes(action as CockpitRange)) {
      resetTape(); range = action as CockpitRange; actions.action('rangeSelect', range); preview = null;
    } else if (/^page[0-3]$/.test(action)) {
      wireframe = screenPage === 3 && action === 'page3' ? !wireframe : false;
      screenPage = Number(action.slice(-1));
      resetTape(); preview = null; more = false; alerts = false;
    } else if (action === 'alerts') {
      if (alerts) reminderMemory.acknowledge();
      alerts = !alerts; preview = null; more = false;
    }
    else if (action === 'dial') preview = null;
    else if (action === 'quota-gap' && button) {
      const row = rows.find(row => row.id === button.dataset.gapRow);
      const window = row?.windows.find(window => window.wire.id === button.dataset.gapWindow);
      if (!row || !window || gapStart(window, row, model?.now ?? Date.now()) === null || screenPage !== 0) return;
      const same = gap?.row === row.id && gap.window === window.wire.id;
      gap = same ? null : { row: row.id, window: window.wire.id };
      alerts = false; preview = null; more = false;
    }
    else if (action === 'subscriptions') {
      const tool = consentTool()?.id ?? selected?.row.id;
      if (tool && detected.some(item => item.id === tool && item.detected)) actions.action('openSettingsRow', tool);
      else actions.action('openSettingsSubscriptions');
    }
    else if (action.startsWith('consent-review:')) {
      const id = action.slice('consent-review:'.length);
      if (!pendingTools().some(tool => tool.id === id)) return;
      scope = 'consent:' + id;
      resetTape(); preview = null; more = false; alerts = false; modelID = '';
    }
    else if (action === 'consent') {
      const tool = consentTool();
      const sources = button?.dataset.sources;
      if (tool && tool.id === button?.dataset.tool && sources && sources === consentSources(tool.id).join(',')) {
        actions.action('deckConsent', tool.id, sources.split(','));
      }
    }
    else if (action === 'permission') actions.action('openReaderPermissions');
    else if (action === 'tape-now') resetTape();
    else if (action === 'update' && appearance.teCanUpdate) actions.action('teCheckUpdates');
    else if (action === 'retry' && selected) actions.action('refreshMember', selected.id);
    else if (action === 'model3' && models.length > 3) {
      more = screenPage !== 3 || !more;
      if (screenPage !== 3) wireframe = false;
      screenPage = 3; preview = null; alerts = false; resetTape();
    }
    else if (/^model[0-2]$/.test(action) || action.startsWith('extra:')) {
      const entry = models[action.startsWith('extra:') ? 3 + Number(action.slice(6)) : Number(action.slice(5))];
      if (entry) { modelID = entry.model.id; more = false; preview = null; }
    }
    refresh();
    if ((previousPage === 1 || screenPage === 1) && (screenPage !== previousPage || range !== previousRange)) {
      root.dispatchEvent(new Event('cockpit-deadline'));
    }
    if ((previousPage !== 0 || screenPage !== 0) &&
      (screenPage !== previousPage || range !== previousRange || scope !== previousScope || wireframe !== previousWireframe) &&
      screen.dataset.consent !== 'true') wipePage();
    if (action.startsWith('consent-review:')) {
      lower.querySelector<HTMLElement>('[data-role=consent-title]')?.focus({ preventScroll: true });
    } else if (dismissed) {
      const link = '[data-act="consent-review:' + CSS.escape(dismissed.id) + '"]';
      (top.querySelector<HTMLElement>(link) ?? get('te-all')).focus({ preventScroll: true });
    }
  }

  function wipePage() {
    screenMotion?.cancel();
    const fade = root.dataset.reduceMotion === 'true';
    screenMotion = screen.animate(fade ? [{ opacity: 0 }, { opacity: 1 }] :
      [{ clipPath: 'inset(0 0 100% 0 round 7px)' }, { clipPath: 'inset(0 round 7px)' }],
    { duration: fade ? 150 : 160, easing: 'ease-out' });
  }

  root.addEventListener('click', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('[data-act]');
    if (!event.isTrusted || button?.disabled || !button?.dataset.act) return;
    if (!keyPress.has(button)) { pressKey(button); releaseKey(button); }
    if (button.dataset.act === 'tape-note') {
      noteTimer?.cancel(); note = button.dataset.tip ?? '';
      noteTimer = after(screen, 6000, () => { note = ''; refresh(); });
      refresh();
    } else act(button.dataset.act, button);
  }, { signal: abort.signal });
  document.addEventListener('keydown', event => {
    const target = event.target;
    if (!active || !event.isTrusted || event.ctrlKey || event.key === 'Tab' ||
      !(target instanceof Element) || (target !== document.body && !root.contains(target))) return;
    if (event.metaKey) {
      if (glance && event.key === 'Enter') { event.preventDefault(); act('expand'); return; }
      if (glance && event.key.toLowerCase() === 'w') { event.preventDefault(); actions.action('glanceDismiss'); return; }
      if (event.key.toLowerCase() === 'w') { event.preventDefault(); act('close'); }
      else if (/^[1-4]$/.test(event.key)) {
        const button = buttons('te-page-key')[Number(event.key) - 1];
        event.preventDefault();
        if (button.disabled) return;
        pressKey(button); releaseKey(button); act(button.dataset.act!, button);
      }
      return;
    }
    const key = event.key.toLowerCase();
    if (key === 'enter' && event.repeat) { event.preventDefault(); return; }
    const actionsByKey: Record<string, string> = glance ? { '0': 'all', '1': '0', '2': '1', '3': '2', '4': '3', l: 'alerts' } :
      { '0': 'all', '1': '0', '2': '1', '3': '2', '4': '3', t: nextCockpitRange(range), l: 'alerts', q: 'model0', w: 'model1', e: 'model2' };
    if (key === 'escape') {
      if (preview) preview = null;
      else if (gap) gap = null;
      else if (alerts) alerts = false;
      else if (tapeOffset || tapeHover !== null) resetTape();
      else if (scope.startsWith('consent:')) { act('all'); event.preventDefault(); return; }
      else if (more) more = false;
      else { if (glance) { actions.action('glanceEscape'); event.preventDefault(); } return; }
      refresh();
    } else if (key === 'enter' && !(event.target instanceof HTMLButtonElement)) {
      if (preview) act('dial');
      else if (screen.dataset.consent !== 'true') {
        const primary = lower.querySelector<HTMLButtonElement>('[data-primary]');
        if (!primary?.dataset.act) return;
        act(primary.dataset.act);
      }
    } else if (key === 'arrowleft' || key === 'arrowright') {
      const direction = key === 'arrowright' ? 1 : -1;
      if ((event.target as Element).closest('[data-role=quota-tape]')) scrub(tapeOffset + direction * tapeStep(range) * (event.shiftKey ? 4 : 1));
      else stepDial(direction);
    }
    else if (event.altKey && key === 'arrowdown') act('next');
    else if (key === 'arrowdown' || key === 'arrowup') {
      const position = rows.every(row => row.consent) ? pendingTools().findIndex(tool => 'consent:' + tool.id === scope) :
        rows.findIndex(row => row.id === scope);
      const index = position < 0 ? -1 : position - page * PAGE_SIZE;
      select(Math.max(0, Math.min(PAGE_SIZE - 1, index + (key === 'arrowdown' ? 1 : -1))));
    } else if (actionsByKey[key]) {
      const action = actionsByKey[key];
      const button = root.querySelector<HTMLButtonElement>(`.te-key[data-act="${action}"]`);
      if (button) { pressKey(button); releaseKey(button); }
      act(action);
    }
    else return;
    event.preventDefault();
  }, { signal: abort.signal });
  const dial = get<HTMLButtonElement>('te-dial');
  dial.addEventListener('wheel', event => {
    if (!active || !event.isTrusted || !event.deltaY) return;
    stepDial(event.deltaY < 0 ? 1 : -1);
    event.preventDefault();
  }, { passive: false, signal: abort.signal });
  let pointerAt: number | null = null;
  let dialMoved = false;
  dial.addEventListener('pointerdown', event => {
    if (!active || !event.isTrusted || event.button !== 0) return;
    pointerAt = event.clientY; dialMoved = false;
    dial.setPointerCapture(event.pointerId);
    if (preview) { holdingDial = true; refresh(); }
  }, { signal: abort.signal });
  dial.addEventListener('pointermove', event => {
    if (pointerAt === null || Math.abs(pointerAt - event.clientY) < 14 || !event.isTrusted) return;
    dialMoved = true; holdingDial = false;
    stepDial(pointerAt > event.clientY ? 1 : -1); pointerAt = event.clientY;
  }, { signal: abort.signal });
  const release = () => { pointerAt = null; if (holdingDial) { holdingDial = false; refresh(); } };
  dial.addEventListener('lostpointercapture', release, { signal: abort.signal });
  dial.addEventListener('click', event => {
    if (!dialMoved) return;
    dialMoved = false; event.stopPropagation();
  }, { signal: abort.signal });

  function moveForm(open: boolean) {
    formMotion?.cancel();
    const reduce = root.dataset.reduceMotion === 'true';
    const small = { opacity: 0, transform: reduce ? 'none' : 'scale(.9)' };
    const full = { opacity: 1, transform: 'none' };
    const animation = root.animate(open ? [small, full] : [full, small], {
      duration: reduce ? 150 : open ? 180 : 160,
      easing: open ? 'cubic-bezier(.2,.8,.2,1)' : 'cubic-bezier(.4,0,1,1)',
      fill: open ? 'none' : 'forwards',
    });
    formMotion = animation;
    if (!open) animation.addEventListener('finish', () => {
      if (active && formMotion === animation) actions.action('close');
    }, { once: true, signal: abort.signal });
  }

  function resetTape() {
    tapeTimer?.cancel();
    tapeOffset = 0; tapeHover = null; gap = null;
  }

  function scrub(value: number) {
    gap = null;
    tapeOffset = Math.min(tapeSpan(range), Math.max(0, value));
    tapeHover = tapeOffset / tapeSpan(range);
    tapeTimer?.cancel();
    tapeTimer = after(screen, 4000, () => { resetTape(); refresh(); });
    refresh();
  }

  function paintTapeCursor() {
    const handle = lower.querySelector<HTMLElement>('[data-role=tape-handle]');
    if (!handle) return;
    const position = tapeOffset ? tapeOffset / tapeSpan(range) : tapeHover;
    handle.hidden = position === null;
    if (position !== null) handle.style.left = position * 100 + '%';
  }

  function insideTape(event: Event) {
    return (event.target as Element).closest<HTMLElement>('[data-role=quota-tape]');
  }
  function tapePosition(event: PointerEvent) {
    const view = lower.querySelector('.te-tape-overlay')?.getBoundingClientRect();
    return view ? Math.max(0, Math.min(1, (event.clientX - view.left) / view.width)) : 0;
  }
  let tapeDrag: number | null = null;
  let tapeLearned = false;
  screen.addEventListener('pointerdown', event => {
    if (!active || !event.isTrusted || event.button !== 0 || !insideTape(event) || (event.target as Element).closest('button')) return;
    tapeDrag = event.pointerId;
    tapeLearned = true;
    screen.setPointerCapture(event.pointerId);
    scrub(tapePosition(event) * tapeSpan(range));
  }, { signal: abort.signal });
  screen.addEventListener('pointermove', event => {
    if (tapeDrag === event.pointerId) { scrub(tapePosition(event) * tapeSpan(range)); return; }
    const tape = insideTape(event);
    tapeHover = tape ? tapePosition(event) : null;
    paintTapeCursor();
    const tip = lower.querySelector<HTMLOutputElement>('.te-tape-tip');
    if (!tip) return;
    const label = tape ? (event.target as Element).closest<HTMLElement>('[data-tip]')?.dataset.tip ||
      (tapeLearned ? '' : review("dragHelp")) : '';
    tip.hidden = !label;
    tip.textContent = label;
  }, { signal: abort.signal });
  screen.addEventListener('pointerleave', () => {
    tapeHover = null; paintTapeCursor();
    const tip = lower.querySelector<HTMLOutputElement>('.te-tape-tip');
    if (tip) tip.hidden = true;
  }, { signal: abort.signal });
  screen.addEventListener('lostpointercapture', () => { tapeDrag = null; }, { signal: abort.signal });
  screen.addEventListener('wheel', event => {
    if (!active || !event.isTrusted || !insideTape(event)) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!delta) return;
    scrub(tapeOffset + Math.sign(delta) * tapeStep(range));
    event.preventDefault();
  }, { passive: false, signal: abort.signal });

  const keyPress = new WeakMap<HTMLButtonElement, { start: number; timer?: Animation }>();
  function pressKey(button: HTMLButtonElement) {
    if (!button.classList.contains('te-key') || button.disabled) return;
    keyClick.play(appearance.teKeySounds === true);
    const press = keyPress.get(button);
    press?.timer?.cancel();
    keyPress.set(button, { start: performance.now() });
    button.dataset.down = 'true';
  }

  function releaseKey(button: HTMLButtonElement) {
    const press = keyPress.get(button);
    if (!press || press.timer) return;
    press.timer = after(button, Math.max(0, 80 - (performance.now() - press.start)), () => {
      button.dataset.down = 'false'; keyPress.delete(button);
    });
  }
  root.addEventListener('pointerdown', event => {
    const button = (event.target as Element).closest<HTMLButtonElement>('button.te-key');
    if (event.isTrusted && event.button === 0 && button) pressKey(button);
  }, { signal: abort.signal });
  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, () => root.querySelectorAll<HTMLButtonElement>('button[data-down=true]').forEach(releaseKey), { signal: abort.signal });
  }

  const configure: CockpitView['configure'] = (value, threshold, used, _models, order = [], hidden = [], caution) => {
    appearance = value; redBelow = threshold; yellowBelow = caution; showUsed = used === true; setMemberOrder(order); setHiddenMembers(hidden); refresh();
  };
  const view: Omit<CockpitView, 'render'> = {
    configure,
    restoreAcked(ids) { reminderMemory.restore(ids); },
    forgetAcked() { reminderMemory.forget(); },
    updateAppearance(value, now, threshold, used, all, order, hidden, caution) {
      if (model) model = deckModel(model.received, now);
      configure(value, threshold, used, all, order, hidden, caution);
    },
    shell(value: ShellState) {
      range = value.range ?? INITIAL_RANGE;
      const revision = value.scopeRevision ?? 0;
      if (!scope.startsWith('consent:') || value.scope !== hostScope || revision !== hostScopeRevision) scope = value.scope;
      hostScope = value.scope; hostScopeRevision = revision;
      refresh();
    },
    active(value) {
      const changed = active !== value;
      active = value; root.inert = !value; root.dataset.active = String(value);
      if (!changed) return;
      if (value) {
        refresh();
        // The Glance window grows and shrinks natively (#1704); only the Deck page plays its own open.
        if (!glance) moveForm(true);
        if (appearance?.teSelfTest && !selfTestDone && root.dataset.reduceMotion !== 'true') {
          selfTestDone = true;
          root.dataset.selfTest = 'true';
          after(root, 300, () => { delete root.dataset.selfTest; });
        }
      }
      else { formMotion?.cancel(); screenMotion?.cancel(); resetTape(); refresh(); }
    },
    nextDeadline() {
      if (!model) return null;
      const usage = model.data.history?.coverage === 'local-history' ?
        nextUsageDeadline(model.now, screenPage === 1 ? range : '30d') : Infinity;
      const next = Math.min(quotaDeadline(rows, model.now) ?? Infinity, nextSessionActivityDeadline(model.received, model.now), usage);
      return Number.isFinite(next) ? next : null;
    },
    glance(value: boolean) { if (glance && offersDeck !== value) { offersDeck = value; refresh(); } },
    tick(now) { if (model) { model = deckModel(model.received, now); refresh(); } },
    detected(tools) {
      const selected = scope.startsWith('consent:') ? scope.slice(8) : '';
      if (selected && detected.some(tool => tool.id === selected) && !tools.some(tool => tool.id === selected && tool.detected)) scope = 'all';
      detected = tools; refresh();
    },
    clear() {
      resetTape(); numbers.clear(); noteTimer?.cancel(); screenMotion?.cancel(); note = '';
      model = null; detected = []; page = 0; screenPage = 0; wireframe = false; scope = 'all'; preview = null; alerts = false; more = false; modelID = '';
      refresh();
    },
    dispose() { keyClick.dispose(); formMotion?.cancel(); screenMotion?.cancel(); resetTape(); noteTimer?.cancel(); abort.abort(); root.replaceChildren(); model = null; detected = []; },
  };
  return { view, render(value: DeckModel) { model = value; usageDeliveryAt = value.now; refresh(); }, dispose() { abort.abort(); } };
}

export function createTESkin(form: TEForm = 'deck'): CockpitSkin {
  let mounted: ReturnType<typeof paint> | undefined;
  return {
    mount(root, actions) { mounted = paint(root, actions, form); return mounted; },
    render(model) { mounted?.render(model); },
    geometry: () => form === 'glance' ? teGlanceGeometry : teGeometry,
    tourTargets: {},
    visualScenes: ['te-deck-silver', 'te-deck-black'],
  };
}
