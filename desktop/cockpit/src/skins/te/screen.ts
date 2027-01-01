// SPDX-License-Identifier: MIT
import { backLabel, paintNavigation } from './navigation.js';
import { pagesFor } from '../../display/pages.js';
import { nameHTML } from './label.js';
import { teConsentWords } from '../../strings/te/consent.js';
import { tePageNames } from '../../strings/te/common.js';
import { teTourWords } from '../../strings/te/tour.js';
import { paintDial, paintDot, paintFinish, paintKeys, paintNav, titleSign, synchronizeActivityLamps } from './controls.js';
import { emptyState } from './overlays/empty.js';
import { fitModelsLower, keepChartFocus } from './pages/models.js';
import { readersOffMessage } from './pages/quota.js';
import { fitMomentTitle, fitQuotaConclusion, fitQuotaLines, keepWindowScroll } from './pages/quota-lines.js';
import { keepTape } from './pages/quota-tape.js';
import { placeUsageColumns } from './pages/usage.js';
import { fitWhereLower, fitWhereTop, keepSessions } from './pages/where.js';
import { animateReadings, changeReadingContext } from './readings.js';
import { fitRowPosition, rail } from './row-range.js';
import { fitModelsHeader } from './models-entry.js';
import { compare, moreModelsHTML } from './overlays/comparison.js';
import { firstRunHTML, focusedConsentHTML, pendingTools } from './overlays/consent.js';
import { paintReminderKey, remindersHTML } from './overlays/reminders.js';
import type { PageContext } from './page.js';
import type { ModelKey } from '../../display/models.js';
import { PAGE_SIZE, planWide, quotaPage } from '../../display/quota.js';
import type { TE } from './state.js';
import { fitHistoryNotices } from './usage-data.js';
import { followMonth, followVoice, paintTapeCursor, resetTape } from './tape-input.js';
import { teHardwareWords } from '../../strings/te/hardware.js';
import { follow } from './tape-push.js';
import { escapeHTML as html, tapeHTML } from './tape.js';

// The native knob ends a return to the real tier with knobPreviewExit. The web body
// keeps the comparison through the drag and folds it on release.
export function keepsCurrentPreview(c: TE, key: ModelKey) {
  return c.screenPage === 0 && (c.hardware || c.draggingDial) &&
    !!key.current && key.current === key.base && key.ladder?.current === key.current;
}

/** Step 1: the scope, the subscriptions and the model that this repaint shows. */
function choose(c: TE) {
  const now = c.model?.now ?? Date.now();
  if (c.tapeOffset && now !== c.tapeNow) { follow(c, now - c.tapeNow); if (!c.tapeOffset) resetTape(c); }
  c.tapeNow = now;
  const quota = c.model?.quota(c.managedSubscriptions, c.scope);
  c.rows = quota?.rows ?? [];
  const selected = quota?.selected;
  if (c.scope !== 'all') c.glanceOffset = undefined;
  const pending = pendingTools(c);
  const focusedTool = pending.find(tool => c.scope === 'consent:' + tool.id);
  if (c.managedSubscriptions && c.model && !selected && !focusedTool) {
    // Only a real scope change ends a held knob gesture; All staying All is not one.
    if (c.scope !== 'all') c.endKnobDrag?.();
    c.scope = 'all'; c.gap = null;
  }
  followMonth(c);
  const pages = pagesFor(c.model);
  const managedWaiting = !c.engineBusy && !c.readersOff && pages.summary?.state !== 'readers_off';
  // Hidden subscriptions are connected, so a page they leave without a column is not a first run.
  const detectionList = (!c.managedSubscriptions || managedWaiting) && pending.length > 0 && c.rows.every(row => row.consent) &&
    !(!c.rows.length && pages.hidden(c.detected));
  // Cached rows can arrive before the requested subscription page exists. Apply the selection once it does.
  if (!detectionList && c.glanceOffset !== undefined && c.glanceOffset < Math.max(PAGE_SIZE, Math.ceil(c.rows.length / PAGE_SIZE) * PAGE_SIZE)) {
    c.page = Math.floor(c.glanceOffset / PAGE_SIZE);
    c.glanceOffset = undefined;
  }
  const { page, visible, maxPage } = quotaPage(c.rows, selected, c.page, detectionList ? pending.length : undefined);
  c.page = page;
  const visiblePending = pending.slice(c.page * PAGE_SIZE, (c.page + 1) * PAGE_SIZE);
  const all = c.scope === 'all';
  const scopedRows = all ? c.rows : selected ? [selected] : [];
  const previousKey = c.models.find(entry => entry.model.id === c.modelID);
  const lit = c.modelID;
  const entering = !c.tapeOffset && performance.now() < c.entryUntil;
  if (c.screenPage !== 3 || !c.pages.models.wireframe || c.pickedModelID) c.allModels3D = false;
  Object.assign(c, pages.models({
    rows: scopedRows, range: c.tapeHome ?? c.range, now, all, entering, onModels: c.screenPage === 3,
    allModels3D: c.allModels3D, showAll: c.showAllModels, previousUnused: !!previousKey?.unused, modelID: lit, pickedModelID: c.pickedModelID,
  }));
  if (c.modelID !== lit) c.preview = null;
  const key = c.models.find(entry => entry.model.id === c.modelID);
  if (c.holdingDial && previousKey?.current !== key?.current) c.preview = null;
  // A change of real tier invalidates a self-comparison on either side of the refresh.
  if (c.preview && previousKey?.current !== key?.current &&
      (c.preview === previousKey?.current || c.preview === key?.current)) c.preview = null;
  // A session link can name a published level even for history with no interactive ladder.
  const linked = c.screenPage === 3 && c.navigation?.back?.sessionEffort === c.preview &&
    key?.model.efforts.some(level => level.effort === c.preview);
  if (c.preview && (!key || !linked && !key.ladder?.efforts.includes(c.preview) ||
      (c.preview === key.base && !keepsCurrentPreview(c, key)))) c.preview = null;
  return { now, selected, pending, focusedTool, detectionList, visible, visiblePending, maxPage, key };
}

type Choice = ReturnType<typeof choose>;

/** What the open page draws. Without a view of its own (first run, consent, nothing to show) the Quota page's stands in. */
function openView(c: TE, choice: Choice, showingPreview: boolean) {
  const { now, selected, focusedTool, detectionList, visible, key } = choice;
  const pages = pagesFor(c.model);
  const firstRun = c.scope === 'all' && detectionList;
  const pageContext: PageContext = {
    model: c.model, now, appearance: c.appearance, range: c.range, rows: c.rows, visible, selected, models: c.models, chartModels: c.chartModels,
    modelKey: key, preview: showingPreview ? c.preview : null, tapeOffset: c.tapeOffset, showUsed: c.showUsed, firstRun,
    focusedTool: !!focusedTool, detectionList,
  };
  const open = !firstRun && !focusedTool;
  const openPage = c.pages.list[c.screenPage];
  // Hidden and connected subscriptions have their own lines below ("all hidden", "no quota to show", ADR 0002).
  const hidden = !!pages.hidden(c.detected);
  const ownLine = hidden || pages.connected();
  const readersOff = readersOffMessage(c);
  // P2-44: without subscriptions or local history Usage and Where have no columns to name, so they draw the Quota
  // page's empty state.
  const bare = !c.rows.length && !!openPage.drawsHistory && (hidden || !!readersOff || !pages.historyOnly(c.rows));
  if (openPage.id !== 'where' || !open || bare) {
    c.whereSession = undefined;
    c.whereComparison = false;
  }
  const pageView = c.screenPage !== 0 && open && !bare ? openPage.render(c, pageContext) : undefined;
  const quotaView = c.pages.list[0].render(c, pageContext)!;
  const emptyQuota = !c.rows.length && !ownLine && !readersOff && !c.engineBusy && !c.alerts && !pageView && !firstRun && !focusedTool && !c.scope.startsWith('consent:');
  // A page that offers history permission leaves its upper half empty: the quota may well have been read.
  const offersHistory = !!pageView?.offersHistory;
  const paged = !selected && !firstRun && !focusedTool && !offersHistory && c.scope === 'all' &&
    !(pageView && openPage.unpaged) && c.rows.length > PAGE_SIZE;
  return { firstRun, openPage: pageView && openPage, pageView, quotaView, emptyQuota, bareTitle: emptyQuota || bare && open,
    offersHistory, paged };
}

type View = ReturnType<typeof openView>;

/** Step 2: the title, and the header line with it, the way back and the position in the rows. */
function titleOf(c: TE, { selected, focusedTool, visible, maxPage }: Choice, view: View) {
  const { firstRun, pageView, quotaView, emptyQuota, paged } = view;
  const pageName = tePageNames[c.appearance.locale][c.screenPage];
  const waitingHeading = c.screenPage !== 0 && (firstRun || focusedTool) ?
    pageName + ' · ' + (focusedTool ? teConsentWords[c.appearance.locale].waitingTitle(focusedTool.name) : c.text('all')) : '';
  // Usage and Where keep their own title over an alert, a busy reader or readers off, as over the empty state.
  const heading = view.bareTitle ? pageName : waitingHeading || (firstRun && c.appearance.teTour ? teTourWords[c.appearance.locale].firstRun :
    pageView ? pageView.heading! : focusedTool ? pageName + ' · ' + focusedTool.name : quotaView.heading!);
  const bank = maxPage && !selected ? `${c.page + 1}/${maxPage + 1}` : '';
  const pageMarker = emptyQuota || !bank ? '' : `<small data-role="page-index">${bank}</small>`;
  const origin = html(backLabel(c));
  const back = origin && `<button type="button" data-back title="${origin}" aria-label="${origin}">‹</button>`;
  const start = c.page * PAGE_SIZE;
  const end = start + visible.length;
  const position = paged ? `<small class="te-row-position" data-role="te-subscription-position">${start + 1}–${end} / ${c.rows.length}</small>` : '';
  const forms = pageView ? '' : quotaView.titleForms!(heading, paged);
  const titleHTML = nameHTML(heading, 'b').replace('<b ', () => forms ? `<b ${forms} ` : '<b ');
  // #4063: a title that names one of the four pages carries that page's sign. The tour's "First run" names no page, and the
  // empty state's title starts at the screen's own edge, where there is no column for a sign.
  const welcome = firstRun && !!c.appearance.teTour && !waitingHeading;
  const sign = emptyQuota || welcome ? '' : titleSign(c.screenPage);
  const header = `<header class="te-screen-title">${back}${sign}${titleHTML}${position}${(pageView ? pageView.header : quotaView.header)?.(pageMarker) ?? pageMarker}</header>`;
  return { heading, header, rowRail: paged ? rail('te-subscription-rail', c.rows.length, start, end) : '' };
}

/** Step 3: the upper half under the title. */
function upperHalf(c: TE, { focusedTool, visiblePending }: Choice, { firstRun, pageView, quotaView, emptyQuota, offersHistory }: View) {
  const rowsHTML = focusedTool ? focusedConsentHTML(c) : pageView?.top ?? quotaView.top;
  const detectedHTML = firstRunHTML(c, firstRun, visiblePending);
  return `${pageView?.labels ?? quotaView.labels}
      ${emptyQuota ? emptyState(c) : detectedHTML || rowsHTML || (c.rows.length && !offersHistory && !focusedTool ? `<p>${c.text('noReadings')}</p>` : '')}`;
}

/** Step 4: the lower half: the reminders, more models, the open page's own or the Quota page's; the tour shows the tape. */
function lowerHalf(c: TE, { now, selected, pending, visible, key }: Choice, { pageView, quotaView }: View, reminderView: ReturnType<typeof paintReminderKey>) {
  const showingEffortPreview = c.preview && key && !c.holdingDial;
  let lowerHTML = c.alerts ? remindersHTML(c, reminderView, now, c.managedSubscriptions ? [] : pending) :
    c.more ? moreModelsHTML(c) :
    c.whereComparison && key ? compare(c, key, true) :
    pageView && (pageView.showsFailed || !selected?.failed) && (!showingEffortPreview || pageView.overridesEffortPreview) ? pageView.lower : quotaView.lower;
  if (c.lockHint) {
    const hint = `class="te-lock-hint" role="status">${html(teHardwareWords[c.appearance.locale][c.lockHint])}`;
    const heading = /<h2\b[^>]*>[\s\S]*?<\/h2>/;
    if (lowerHTML.startsWith('<h2 class="te-compare-head">')) {
      lowerHTML = lowerHTML.replace(heading, title => title.replace(/(?:<small[^>]*>[^<]*<\/small>)?<\/h2>$/, () => `<small ${hint}</small></h2>`));
    } else {
      const line = `<h2 ${hint}</h2>`;
      lowerHTML = heading.test(lowerHTML) ? lowerHTML.replace(heading, () => line) : line + lowerHTML;
    }
  }
  const touringTape = c.root.dataset.tourStep === '4' ? c.model?.tape : undefined;
  return touringTape ? tapeHTML(touringTape, visible, selected, now, c.range, c.appearance.locale, c.local) : lowerHTML;
}

/** What the glass says about itself, and whether its numbers now mean something else. */
function describe(c: TE, { now, selected, focusedTool }: Choice, { firstRun, openPage }: View, heading: string) {
  const pageId = openPage?.id;
  c.top.setAttribute('aria-label', heading);
  c.top.dataset.single = String(!!selected || !!focusedTool);
  c.top.dataset.usage = String(pageId === 'usage');
  c.top.dataset.where = String(pageId === 'where');
  c.top.dataset.models = String(pageId === 'models');
  c.screen.dataset.consent = String(!!selected?.consent || firstRun || c.scope.startsWith('consent:'));
  return changeReadingContext(c, JSON.stringify([c.screenPage, pageId, c.page, c.scope, c.hostScopeRevision, c.range, c.showUsed,
    c.active, !!c.tapeOffset, c.appearance.locale, openPage?.drawsHistory ? new Date(now).toDateString() : null]));
}

/** Paint the upper half when it changed: keep focus and scroll over the repaint, then fit the lines, again once late fonts are in. */
function paintUpper(c: TE, topHTML: string) {
  // Which button of the screen holds the focus: what it does and for what, and its place among any that do the same.
  const buttonKey = (button: HTMLButtonElement) => {
    const { dataset } = button;
    return JSON.stringify([dataset.role, dataset.act, dataset.member, dataset.window, dataset.gapRow, dataset.gapWindow,
      dataset.lead, dataset.model, dataset.sessionTitle, button.closest<HTMLElement>('[data-session]')?.dataset.session]);
  };
  const alike = (key: string) => [...c.top.querySelectorAll('button')].filter(button => buttonKey(button) === key);
  const focusedTop = document.activeElement instanceof HTMLButtonElement && c.top.contains(document.activeElement)
    ? { key: buttonKey(document.activeElement), index: alike(buttonKey(document.activeElement)).indexOf(document.activeElement) } : undefined;
  const chart = keepChartFocus(c);
  const restoreWindowScroll = keepWindowScroll(c.top);
  const restoreSessions = keepSessions(c.top);
  c.top.innerHTML = topHTML;
  restoreSessions();
  restoreWindowScroll();
  c.top.dataset.html = topHTML;
  if (focusedTop) alike(focusedTop.key)[focusedTop.index]?.focus({ preventScroll: true });
  chart.restoreLevel();
  const fitTop = () => {
    fitRowPosition(c.top);
    fitWhereTop(c.top);
    fitQuotaLines(c.top);
    fitMomentTitle(c);
    fitModelsHeader(c.top);
  };
  fitTop();
  if (document.fonts.status === 'loading') void document.fonts.ready.then(fitTop);
  return chart.repainted;
}

/** Paint the lower half when it changed, in the same order. */
function paintLower(c: TE, lowerHTML: string) {
  if (c.lower.dataset.html === lowerHTML) return;
  const focused = document.activeElement instanceof HTMLButtonElement && c.lower.contains(document.activeElement)
    ? document.activeElement : undefined;
  const consentFocused = (document.activeElement as HTMLElement | null)?.dataset.role === 'consent-title';
  const tape = keepTape(c);
  c.lower.innerHTML = lowerHTML;
  tape.place();
  for (const mark of c.lower.querySelectorAll<HTMLElement>('[data-now-left]')) mark.style.setProperty('--te-baseline-position', mark.dataset.nowLeft + 'px');
  placeUsageColumns(c.lower);
  c.lower.dataset.html = lowerHTML;
  const fitLower = () => {
    fitWhereLower(c.lower);
    fitModelsLower(c);
    fitQuotaConclusion(c);
  };
  fitLower();
  tape.refreshLegend();
  if (document.fonts.status === 'loading') void document.fonts.ready.then(() => {
    fitLower();
    fitHistoryNotices(c.screen);
    paintTapeCursor(c);
    c.syncKnobHint?.();
  });
  tape.focus();
  if (focused?.matches('[data-where-projects], [data-lead]')) {
    const same = [...c.lower.querySelectorAll<HTMLButtonElement>('button')].find(button =>
      button.dataset.lead === focused.dataset.lead && button.dataset.model === focused.dataset.model &&
      button.dataset.whereProjects === focused.dataset.whereProjects);
    same?.focus({ preventScroll: true });
  }
  if (consentFocused) c.lower.querySelector<HTMLElement>('[data-role="consent-title"]')?.focus({ preventScroll: true });
}

/** One repaint: only the order of its steps. What a single page draws, keeps or fits stands in that page's module. */
export function refresh(c: TE) {
  if (!c.appearance) return;
  const focusedRow = c.screen.contains(document.activeElement) && document.activeElement?.matches('[data-lead], .te-where-session, [data-reading-row], [data-where-projects], [data-session-title]');
  const choice = choose(c);
  const { now, selected, detectionList, visible, visiblePending, maxPage, key } = choice;
  const displayedEffort = paintDial(c, key);
  paintFinish(c);
  paintNav(c, selected, maxPage);
  const reminderView = paintReminderKey(c, now);
  paintKeys(c, selected, detectionList, visible, visiblePending);
  const exhausted = selected?.windows.some(window => planWide(window) && window.remaining === 0);
  if (exhausted && c.refill) {
    c.refill.timer.cancel();
    c.refill = undefined;
  }
  const showingPreview = paintDot(c, key, displayedEffort);
  const view = openView(c, choice, showingPreview);
  const { heading, header, rowRail } = titleOf(c, choice, view);
  const topHTML = `${header}
      ${upperHalf(c, choice, view)}
      ${rowRail}`;
  const lowerHTML = lowerHalf(c, choice, view, reminderView);
  const contextChanged = describe(c, choice, view, heading);
  // A refresh without a change repaints nothing.
  const chartRepainted = c.top.dataset.html !== topHTML ? paintUpper(c, topHTML) : undefined;
  if (!c.tapeOffset && (chartRepainted || contextChanged)) animateReadings(c, selected, !exhausted);
  paintLower(c, lowerHTML);
  paintNavigation(c, !!focusedRow && !c.screen.contains(document.activeElement));
  fitHistoryNotices(c.screen);
  synchronizeActivityLamps(c);
  paintTapeCursor(c);
  followVoice(c);
  c.tour.show(c.active && !!c.model && !c.alerts && !c.root.hasAttribute('data-keyboard-help-open'), c.appearance.teTour === true, c.appearance.locale);
  c.syncKnobHint?.();
  chartRepainted?.();
}

export function moveForm(c: TE, open: boolean) {
  // The native shell opens and closes the machine; the glass must not fade apart from it.
  if (c.hardware) { if (!open) c.actions.action('close'); return; }
  c.formMotion?.cancel();
  const reduce = c.root.dataset.reduceMotion === 'true';
  const small = { opacity: 0, transform: reduce ? 'none' : 'scale(.9)' };
  const full = { opacity: 1, transform: 'none' };
  const animation = c.root.animate(open ? [small, full] : [full, small], {
    duration: reduce ? 150 : open ? 180 : 160,
    easing: open ? 'cubic-bezier(.2,.8,.2,1)' : 'cubic-bezier(.4,0,1,1)',
    fill: open ? 'none' : 'forwards',
  });
  c.formMotion = animation;
  if (!open) animation.addEventListener('finish', () => {
    if (c.active && c.formMotion === animation) c.actions.action('close');
  }, { once: true, signal: c.abort.signal });
}
