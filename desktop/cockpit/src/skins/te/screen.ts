// SPDX-License-Identifier: MIT
import { keepWhereScroll } from './where.js';
import { backLabel, paintNavigation } from './navigation.js';
import { teParams } from '../../../generated/te-params.js';
import { pagesFor } from '../../display/pages.js';
import { nameHTML } from './label.js';
import { teConsentWords } from '../../strings/te/consent.js';
import { tePageNames, teRangeNames } from '../../strings/te/common.js';
import { tePayAsYouGo } from '../../strings/te/quota.js';
import { teTourWords } from '../../strings/te/tour.js';
import { paintDial, paintDot, paintFinish, paintKeys, paintNav, titleSign, synchronizeActivityLamps } from './controls.js';
import { emptyState } from './overlays/empty.js';
import { readersOffMessage } from './pages/quota.js';
import { fitEntry, fitModelsHeader } from './models-entry.js';
import { moreModelsHTML } from './overlays/comparison.js';
import { firstRunHTML, focusedConsentHTML, historyConsentOffer, pendingTools } from './overlays/consent.js';
import { paintReminderKey, remindersHTML } from './overlays/reminders.js';
import type { PageContext } from './page.js';
import type { ModelKey } from '../../display/models.js';
import { PAGE_SIZE, quotaPage } from '../../display/quota.js';
import { after } from './state.js';
import type { TE } from './state.js';
import { fitHistoryNotices } from './usage-data.js';
import { followMonth, followVoice, paintTapeCursor, previewStamp, resetTape } from './tape-input.js';
import { teHardwareWords } from '../../strings/te/hardware.js';
import { follow } from './tape-push.js';
import { escapeHTML as html, tapeHTML } from './tape.js';
import { sameLocalDay } from './usage.js';

const rowTurn = 120;

// The native knob ends a return to the real tier with knobPreviewExit. The web body
// keeps the comparison through the drag and folds it on release.
export function keepsCurrentPreview(c: TE, key: ModelKey) {
  return c.screenPage === 0 && (c.hardware || c.draggingDial) &&
    !!key.current && key.current === key.base && key.ladder?.current === key.current;
}

function rail(role: string, total: number, start = 0, end = 0) {
  const segments = Array.from({ length: total }, (_, index) =>
    index >= start && index < end ? '<i data-visible></i>' : '<i></i>');
  return `<span class="te-row-rail" data-role="${role}" aria-hidden="true">${segments.join('')}</span>`;
}

/** Count the rendered rows, including usage and reserve, but excluding Where's group heading. */
function bindRowRange(top: HTMLElement, list: HTMLElement, prefix: string) {
  const rows = [...list.querySelectorAll<HTMLElement>(':scope > [role=row]')];
  // A divider can add a pixel to scrollHeight. Count slots, including the unconfirmed heading.
  if (rows.length + Number(!!list.querySelector('.te-where-unconfirmed')) <= PAGE_SIZE) return;
  const title = top.querySelector('.te-screen-title')!;
  const position = document.createElement('small');
  position.dataset.role = prefix + '-position';
  position.className = 'te-row-position';
  title.append(position);
  top.insertAdjacentHTML('beforeend', rail(prefix + '-rail', rows.length));
  const segments = top.lastElementChild!.children;
  let previous = list.scrollTop;
  const update = () => {
    const box = list.getBoundingClientRect();
    const shown = rows.flatMap((row, index) => {
      const { top, bottom } = row.getBoundingClientRect();
      const visible = top >= box.top - 1 && bottom <= box.bottom + 1;
      segments[index].toggleAttribute('data-visible', visible);
      return visible ? [index + 1] : [];
    });
    if (shown.length) position.textContent = `${shown[0]}–${shown.at(-1)} / ${rows.length}`;
    if (previous !== list.scrollTop && !top.closest('[data-reduce-motion=true]')) {
      list.animate([{ opacity: 0.65 }, { opacity: 1 }], { duration: rowTurn, easing: 'ease-out' });
    }
    previous = list.scrollTop;
  };
  // Move in whole slots even for a wheel event smaller than one row. Large deltas still reach the end.
  list.addEventListener('wheel', event => {
    if (!event.deltaY || event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    event.preventDefault();
    const height = rows[0].offsetHeight;
    const distance = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? PAGE_SIZE :
      Math.max(1, Math.round(Math.abs(event.deltaY) / height));
    list.scrollTop += Math.sign(event.deltaY) * distance * height;
  }, { passive: false });
  list.addEventListener('scroll', update);
  update();
}

export function refresh(c: TE, deliveredAt: number) {
  if (!c.appearance) return;
  const focusedRow = c.screen.contains(document.activeElement) && document.activeElement?.matches('[data-lead], .te-where-session, [data-reading-row]');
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
  const managedWaiting = !c.engineBusy && !c.readersOffText && pages.summary?.state !== 'readers_off';
  // Hidden subscriptions are connected, so a page they leave without a column is not a first run.
  const detectionList = (!c.managedSubscriptions || managedWaiting) && pending.length > 0 && c.rows.every(row => row.consent) &&
    !(!c.rows.length && pages.hidden(c.detected));
  const allQuotaTitle = !c.rows.length ? tePageNames[c.appearance.locale][0] : !detectionList && c.rows.length > PAGE_SIZE ?
    c.text('quotaAllCount').replace('{n}', String(c.rows.length)) : c.text('quotaAll');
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
  const currentDay = sameLocalDay(new Date(now), new Date(deliveredAt));
  const previousKey = c.models.find(entry => entry.model.id === c.modelID);
  const lit = c.modelID;
  const entering = !c.tapeOffset && performance.now() < c.entryUntil;
  if (c.screenPage !== 3 || !c.pages.models.wireframe || c.pickedModelID) c.allModels3D = false;
  Object.assign(c, pages.models({
    rows: scopedRows, range: c.tapeHome ?? c.range, now, all, currentDay, entering, onModels: c.screenPage === 3,
    allModels3D: c.allModels3D, showAll: c.showAllModels, previousUnused: !!previousKey?.unused, modelID: lit, pickedModelID: c.pickedModelID,
  }));
  if (c.modelID !== lit) c.preview = null;
  const key = c.models.find(entry => entry.model.id === c.modelID);
  if (c.holdingDial && previousKey?.current !== key?.current) c.preview = null;
  // A change of real tier invalidates a self-comparison on either side of the refresh.
  if (c.preview && previousKey?.current !== key?.current &&
      (c.preview === previousKey?.current || c.preview === key?.current)) c.preview = null;
  if (c.preview && (!key?.ladder?.efforts.includes(c.preview) ||
      (c.preview === key.base && !keepsCurrentPreview(c, key)))) c.preview = null;
  const displayedEffort = paintDial(c, key);
  paintFinish(c);
  paintNav(c, selected, maxPage);
  const reminderView = paintReminderKey(c, now);
  paintKeys(c, selected, detectionList, visible, visiblePending);
  const showingPreview = paintDot(c, key, displayedEffort);
  const firstRun = c.scope === 'all' && detectionList;
  const pageContext: PageContext = {
    model: c.model, now, appearance: c.appearance, range: c.range, rows: c.rows, visible, selected, models: c.models, chartModels: c.chartModels,
    modelKey: key, preview: showingPreview ? c.preview : null, tapeOffset: c.tapeOffset, showUsed: c.showUsed, firstRun, focusedTool: !!focusedTool,
  };
  const open = !firstRun && !focusedTool;
  const openPage = c.pages.list[c.screenPage];
  // Hidden and connected subscriptions have their own lines below ("all hidden", "no quota to show", ADR 0002).
  const hidden = !!pages.hidden(c.detected);
  const ownLine = hidden || pages.connected();
  const readersOff = readersOffMessage(c);
  // P2-44: without subscriptions or local history Usage and Where have no columns to name, so they draw the Quota
  // page's empty state.
  const bare = !c.rows.length && (openPage.id === 'usage' || openPage.id === 'where') &&
    (hidden || !!readersOff || !pages.historyOnly(c.rows));
  const pageView = c.screenPage !== 0 && open && !bare ? openPage.render(c, pageContext) : undefined;
  const pageId = pageView ? openPage.id : undefined;
  const quotaView = c.pages.list[0].render(c, pageContext)!;
  const emptyQuota = !c.rows.length && !ownLine && !readersOff && !c.engineBusy && !c.alerts && !pageView && !firstRun && !focusedTool && !c.scope.startsWith('consent:');
  const pageName = tePageNames[c.appearance.locale][c.screenPage];
  const waitingHeading = c.screenPage !== 0 && (firstRun || focusedTool) ?
    pageName + ' · ' + (focusedTool ? teConsentWords[c.appearance.locale].waitingTitle(focusedTool.name) : c.text('all')) : '';
  // Usage and Where keep their own title over an alert, a busy reader or readers off, as over the empty state.
  const title = emptyQuota || bare && open ? pageName : waitingHeading || (firstRun && c.appearance.teTour ? teTourWords[c.appearance.locale].firstRun :
    pageView ? pageView.heading! : focusedTool ? pageName + ' · ' + focusedTool.name :
    selected ? c.text('quotaPrefix') + c.local(selected.row.name) : allQuotaTitle);
  // #4237: the rows above belong to the chosen moment, and their title says which one.
  const stamp = c.screenPage === 0 && open && !emptyQuota && c.rows.length ? previewStamp(c, now) : '';
  const heading = stamp ? title + ' · ' + stamp : title;
  const rowsHTML = focusedTool ? focusedConsentHTML(c) : pageView?.top ?? quotaView.top;
  const detectedHTML = firstRunHTML(c, firstRun, visiblePending);
  const showingEffortPreview = c.preview && key && !c.holdingDial;
  let lowerHTML = c.alerts ? remindersHTML(c, reminderView, now, c.managedSubscriptions ? [] : pending) :
    c.more ? moreModelsHTML(c) :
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
  c.top.setAttribute('aria-label', heading);
  c.top.dataset.single = String(!!selected || !!focusedTool);
  c.top.dataset.usage = String(pageId === 'usage');
  c.top.dataset.where = String(pageId === 'where');
  c.top.dataset.models = String(pageId === 'models');
  c.screen.dataset.consent = String(!!selected?.consent || firstRun || c.scope.startsWith('consent:'));
  const bank = maxPage && !selected ? `${c.page + 1}/${maxPage + 1}` : '';
  const locale = c.appearance.locale;
  const pageMarker = emptyQuota || !bank ? '' : `<small data-role="page-index">${bank}</small>`;
  // A page that offers history permission leaves its upper half empty: the quota may well have been read.
  const offersHistory = !!pageView && !!historyConsentOffer(c, selected?.row.id);
  const origin = html(backLabel(c));
  const back = origin && `<button type="button" data-back title="${origin}" aria-label="${origin}">‹</button>`;
  const paged = !selected && !firstRun && !focusedTool && !offersHistory && c.scope === 'all' &&
    pageId !== 'models' && c.rows.length > PAGE_SIZE;
  const start = c.page * PAGE_SIZE;
  const end = start + visible.length;
  const position = paged ? `<small class="te-row-position" data-role="te-subscription-position">${start + 1}–${end} / ${c.rows.length}</small>` : '';
  // #4237: a title too long for its room never loses the chosen time. All gives up its count, then "All", then the page's
  // name; one subscription's page gives up "Quota", then the end of the name (fitMomentTitle).
  const named = selected ? c.local(selected.row.name) : '';
  const forms = !stamp ? '' : JSON.stringify([heading, ...(named ? [named + ' · ' + stamp] :
    [...(paged ? [c.text('quotaAll') + ' · ' + stamp] : []), pageName + ' · ' + stamp, stamp])]);
  const titleHTML = nameHTML(heading, 'b').replace('<b ', () =>
    forms ? `<b data-forms="${html(forms)}"${named ? ` data-name="${html(named)}"` : ''} ` : '<b ');
  // #4063: a title that names one of the four pages carries that page's sign. The tour's "First run" names no page, and the
  // empty state's title starts at the screen's own edge, where there is no column for a sign.
  const welcome = firstRun && !!c.appearance.teTour && !waitingHeading;
  const sign = emptyQuota || welcome ? '' : titleSign(c.screenPage);
  const topHTML = `<header class="te-screen-title">${back}${sign}${titleHTML}${position}${(pageView ? pageView.header : quotaView.header)?.(pageMarker) ?? pageMarker}</header>
      ${pageView?.labels ?? quotaView.labels}
      ${emptyQuota ? emptyState(c) : detectedHTML || rowsHTML || (c.rows.length && !offersHistory && !focusedTool ? `<p>${c.text('noReadings')}</p>` : '')}
      ${paged ? rail('te-subscription-rail', c.rows.length, start, end) : ''}`;
  // Which button of the screen holds the focus: what it does and for what, and its place among any that do the same.
  const buttonKey = ({ dataset }: HTMLButtonElement) =>
    JSON.stringify([dataset.role, dataset.act, dataset.member, dataset.window, dataset.gapRow, dataset.gapWindow]);
  const alike = (key: string) => [...c.top.querySelectorAll('button')].filter(button => buttonKey(button) === key);
  const focusedTop = document.activeElement instanceof HTMLButtonElement && c.top.contains(document.activeElement)
    ? { key: buttonKey(document.activeElement), index: alike(buttonKey(document.activeElement)).indexOf(document.activeElement) } : undefined;
  // The same row may stay visible while the scope, range, surface activity or playback changes.
  const readingContext = JSON.stringify([c.screenPage, pageId, c.page, c.scope, c.hostScopeRevision, c.range, c.showUsed,
    c.active, !!c.tapeOffset, locale, pageId === 'usage' || pageId === 'where' ? new Date(now).toDateString() : null]);
  const readingContextChanged = c.readingContext !== readingContext;
  if (readingContextChanged) {
    c.numbers.clear();
    c.readingContext = readingContext;
    for (const number of c.top.querySelectorAll('[data-role=reading-number]')) {
      number.getAnimations().forEach(animation => animation.cancel());
    }
  }
  const repaintTop = c.top.dataset.html !== topHTML;
  const focusedLevel = repaintTop && document.activeElement instanceof SVGElement && c.top.contains(document.activeElement)
    ? document.activeElement.dataset.level : undefined;
  const focusedChartModel = repaintTop && document.activeElement instanceof SVGElement &&
    c.top.contains(document.activeElement) && document.activeElement.dataset.role === 'te-model-point' ?
    document.activeElement.dataset.modelId : undefined;
  if (repaintTop) {
    const windowScroll = c.top.querySelector<HTMLElement>('[data-role=quota-home-window-scroll]');
    const scrollScope = windowScroll?.dataset.scope;
    const scrollTop = windowScroll?.scrollTop ?? 0;
    const scrollFocused = document.activeElement === windowScroll;
    const restoreWhereScroll = keepWhereScroll(c.top);
    c.top.innerHTML = topHTML;
    restoreWhereScroll();
    const sessions = c.top.querySelector<HTMLElement>('.te-where-sessions');
    if (sessions) bindRowRange(c.top, sessions, 'te-where');
    const nextWindowScroll = c.top.querySelector<HTMLElement>('[data-role=quota-home-window-scroll]');
    if (nextWindowScroll && nextWindowScroll.dataset.scope === scrollScope) {
      nextWindowScroll.scrollTop = scrollTop;
      if (scrollFocused) nextWindowScroll.focus({ preventScroll: true });
    }
    if (nextWindowScroll) bindRowRange(c.top, nextWindowScroll, 'quota-home');
    c.top.dataset.html = topHTML;
    if (focusedTop) alike(focusedTop.key)[focusedTop.index]?.focus({ preventScroll: true });
    if (focusedLevel) {
      c.top.querySelector<SVGElement>(`[data-level="${CSS.escape(focusedLevel)}"]`)?.focus({ preventScroll: true });
    }
  }
  if (repaintTop) {
    const fitTop = () => {
      fitQuotaLines(c.top);
      fitMomentTitle(c);
      fitModelsHeader(c.top);
    };
    fitTop();
    if (document.fonts.status === 'loading') void document.fonts.ready.then(fitTop);
  }
  if (!c.tapeOffset && (repaintTop || readingContextChanged)) animateReadings(c);
  const touringTape = c.root.dataset.tourStep === '4' ? c.model?.tape : undefined;
  const shownLower = touringTape ? tapeHTML(touringTape, visible, selected, now, c.range, c.appearance.locale, c.local) : lowerHTML;
  if (c.lower.dataset.html !== shownLower) {
    const active = document.activeElement as HTMLElement | null;
    const focusedRole = active?.dataset.role;
    const tapeAction = active?.closest('.te-tape-event-controls') ? active.dataset.act : undefined;
    const tapeRange = c.lower.querySelector<HTMLElement>('[data-role=quota-tape]')?.dataset.range;
    c.get('te-tape-legend').hidden = true;
    delete c.lower.dataset.tapeLegend;
    c.lower.innerHTML = shownLower;
    const tape = c.lower.querySelector<HTMLElement>('[data-role=quota-tape]');
    if (tape) tape.style.setProperty('--te-tape-lanes', tape.dataset.lanes!);
    // Reserve a wide first character and an ellipsis before clipping the plan tag.
    for (const label of c.lower.querySelectorAll<HTMLElement>('[data-tape-plan]')) {
      label.style.display = 'flex';
      const [provider, plan] = label.children as HTMLCollectionOf<HTMLElement>;
      provider.style.minWidth = '2em';
      plan.style.maxWidth = 'calc(100% - 2em)';
      plan.style.flexShrink = '0';
      plan.style.whiteSpace = 'pre';
    }
    for (const marker of c.lower.querySelectorAll<HTMLElement>('[data-tape-left]')) {
      marker.style.left = marker.dataset.tapeLeft!;
      if (marker.dataset.tapeRight) marker.style.right = marker.dataset.tapeRight;
    }
    for (const mark of c.lower.querySelectorAll<HTMLElement>('[data-now-left]')) mark.style.setProperty('--te-baseline-position', mark.dataset.nowLeft + 'px');
    for (const column of c.lower.querySelectorAll<HTMLElement>('[data-role=te-usage-bar]')) {
      column.parentElement!.style.setProperty('--te-bar-height', column.dataset.height! + 'px');
    }
    for (const column of c.lower.querySelectorAll<HTMLElement>('[data-role=te-usage-unconfirmed]')) {
      column.parentElement!.style.setProperty('--te-grey-height', column.dataset.height! + 'px');
    }
    c.lower.dataset.html = shownLower;
    fitQuotaConclusion(c);
    if (tapeRange && tape && tapeRange !== tape.dataset.range) c.refreshTapeLegend?.();
    if (document.fonts.status === 'loading') void document.fonts.ready.then(() => {
      fitQuotaConclusion(c);
      fitHistoryNotices(c.screen);
      paintTapeCursor(c);
      c.syncKnobHint?.();
    });
    if (tapeAction) {
      const control = c.lower.querySelector<HTMLButtonElement>(`[data-act="${tapeAction}"]:not(:disabled)`);
      (control ?? c.lower.querySelector<HTMLElement>('[data-role=quota-tape]'))?.focus({ preventScroll: true });
    } else if (focusedRole === 'quota-tape' || focusedRole === 'consent-title') {
      c.lower.querySelector<HTMLElement>('[data-role="' + focusedRole + '"]')?.focus({ preventScroll: true });
    }
  }
  paintNavigation(c, !!focusedRow && !c.screen.contains(document.activeElement));
  fitHistoryNotices(c.screen);
  synchronizeActivityLamps(c);
  paintTapeCursor(c);
  followVoice(c);
  c.tour.show(c.active && !!c.model && !c.alerts && !c.root.hasAttribute('data-keyboard-help-open'), c.appearance.teTour === true, c.appearance.locale);
  c.syncKnobHint?.();
  if (repaintTop) c.modelChartRepainted?.(focusedChartModel);
}

/** Whether a line's text is wider than its box. scrollWidth and clientWidth are whole pixels: less than a pixel of overflow
 *  passes them and is still drawn with an ellipsis. Both widths are read in fractions and as drawn, so a scaled Deck compares
 *  like with like. The measured lines have no padding or border: the box is the room for the text. */
function cut(line: Element) {
  const text = document.createRange();
  text.selectNodeContents(line);
  // A thousandth of a pixel is arithmetic noise; a line exactly as wide as its box fits.
  return text.getBoundingClientRect().width - line.getBoundingClientRect().width > 0.001;
}

function fitQuotaLines(top: HTMLElement) {
  // The first column starts at x 150. Keep the range inside the title's 120 points, even after fonts load.
  const position = top.querySelector<HTMLElement>('[data-role=te-subscription-position]');
  if (position) {
    const title = position.parentElement!;
    title.classList.remove('te-stacked-range');
    const label = top.querySelector('.te-column-labels, .te-usage-labels, .te-where-labels');
    if (label && position.getBoundingClientRect().right + 4 > label.children[1].getBoundingClientRect().left) {
      title.classList.add('te-stacked-range');
    }
  }
  // The time has a fixed place. Shorten it only if the name would be cut, including after the fonts load.
  for (const time of top.querySelectorAll<HTMLElement>('.te-label-time[data-spelled]')) {
    const name = time.previousElementSibling!;
    time.textContent = ' · ' + time.dataset.spelled;
    if (cut(name)) time.textContent = ' · ' + time.dataset.compact;
  }
  for (const line of top.querySelectorAll<HTMLElement>('small[data-bare]')) {
    // The next column starts where this one ends: the verb stays only with 4 pt to spare.
    line.style.marginInlineEnd = '4px';
    line.textContent = line.dataset.whole!;
    if (cut(line)) line.textContent = line.dataset.bare!;
  }
  // Keep the date beside a failure. Shorten the reserve wording before giving up the plan name.
  for (const status of top.querySelectorAll<HTMLElement>('.te-reading strong small[data-compact]')) {
    status.textContent = status.title;
    if (cut(status)) status.textContent = status.dataset.compact!;
    if (status.dataset.spare && cut(status)) status.textContent = status.dataset.spare;
  }
}

/** The first form of a chosen moment's title that fits whole, else one subscription's name cut with "…" before the whole
 *  time; the hover title and the spoken label keep the first form. */
export function fitMomentTitle(c: TE) {
  for (const title of c.top.querySelectorAll<HTMLElement>('.te-screen-title > [data-forms]')) {
    const forms = JSON.parse(title.dataset.forms!) as string[], name = title.dataset.name;
    const fits = (text: string) => { title.textContent = text; return title.scrollWidth <= title.clientWidth; };
    // A cut name ends the title at its full width: the time keeps clear of the plan beside it.
    if (name && title.parentElement!.querySelector('.te-home-plan')) title.style.marginInlineEnd = '8px';
    if (forms.some(fits) || !name) continue;
    const time = forms[forms.length - 1].slice(name.length), letters = Array.from(name);
    do letters.pop(); while (!fits(letters.join('').trimEnd() + '…' + time) && letters.length > 1);
  }
}

/** #4311: a cut name's box ends at its drawn "…", so no gap is left before "›". The name stays whole in the element; only
 *  its box shrinks. A browser sets the "…" after as much of the whole name as fits beside it, so that is what is measured:
 *  a shortened copy of the name measures differently (WebKit). */
function hugName(name: HTMLElement) {
  if (!cut(name)) return;
  const width = (node: Element) => parseFloat(getComputedStyle(node).width);
  const probe = name.cloneNode(true) as HTMLElement;
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', maxWidth: 'none', width: 'auto' });
  name.parentElement!.append(probe);
  const text = probe.firstChild!, whole = text.textContent!, letters = Array.from(whole), prefix = document.createRange();
  // A range is read as drawn and a computed width as laid out: a scaled Deck puts a factor between them.
  const scale = probe.getBoundingClientRect().width / width(probe);
  text.textContent = '…';
  const ellipsis = width(probe), room = width(name);
  text.textContent = whole;
  let drawn = room;
  do {
    letters.pop();
    prefix.setStart(text, 0);
    prefix.setEnd(text, letters.join('').length);
    drawn = prefix.getBoundingClientRect().width / scale + ellipsis;
  } while (letters.length > 1 && drawn > room);
  // A quarter of a pixel more, so that rounding does not take another letter from it.
  name.style.maxWidth = `${Math.min(room, drawn + .25)}px`;
  probe.remove();
}

/** #4237: a line at a chosen moment with a fact says who it is about and until when; every other part gives way first, in
 *  this order: the word "Preview", the tight wording, the plate's day, the plate with its separator, the subscription's
 *  name (never below three letters and "…"), then a model's name. A peak's hours go only when all of that is not enough. */
function fitMoment(heading: HTMLElement, state: HTMLElement, name: HTMLElement | null) {
  const preview = heading.querySelector<HTMLElement>('.te-tape-preview')!;
  const word = preview.querySelector<HTMLElement>('[data-role=tape-preview-word]')!;
  const plate = preview.querySelector<HTMLElement>('.te-tape-plate')!;
  const separator = heading.querySelector<HTMLElement>('[data-role=tape-separator]')!;
  const over = () => heading.scrollWidth > heading.clientWidth;
  const cut = (text: string, letters: number) => Array.from(text).slice(0, letters).join('').trimEnd() + '…';
  let floor = 0;
  if (name) {
    const whole = name.textContent!, width = name.offsetWidth;
    name.textContent = cut(whole, 3);
    // One point to spare: a width is a whole number, the text is not.
    floor = Math.min(width, name.offsetWidth + 1);
    name.textContent = whole;
  }
  const fit = (full: string, compact: string, tight: string) => {
    word.hidden = false;
    plate.textContent = plate.dataset.whole!;
    preview.style.display = '';
    separator.hidden = false;
    if (name) name.style.maxWidth = 'none';
    state.textContent = full;
    for (const giveUp of [
      () => { state.textContent = compact; },
      () => { word.hidden = true; },
      () => { if (tight) state.textContent = tight; },
      () => { plate.textContent = plate.dataset.clock!; },
      () => { preview.style.display = 'none'; separator.hidden = true; },
      () => {
        // One point more than measured, for the same reason.
        if (!name) return;
        name.style.maxWidth = `${Math.max(floor, name.offsetWidth - (heading.scrollWidth - heading.clientWidth) - 1)}px`;
        hugName(name);
      },
      () => {
        const model = state.dataset.model;
        if (!model) return;
        const rest = state.textContent!.slice(model.length);
        for (let letters = Array.from(model).length - 1; letters >= 3 && over(); letters--) state.textContent = cut(model, letters) + rest;
      },
    ]) {
      if (!over()) return;
      giveUp();
    }
  };
  fit(state.title, state.dataset.compact!, state.dataset.tight!);
  const hourless = state.dataset.hourless;
  if (hourless && over()) fit(hourless, hourless, '');
}

export function fitQuotaConclusion(c: TE) {
  if (c.screenPage === 3) fitEntry(c.lower);
  const heading = c.lower.querySelector<HTMLElement>('.te-quota-conclusion');
  if (!heading) return;
  const navigation = c.lower.querySelector<HTMLElement>('.te-tape-event-controls');
  heading.style.marginInlineEnd = `${(navigation?.offsetWidth ?? 0) + 8}px`;
  // Spec section 5: an overflowing line drops the window name first, then shortens the subscription name with "…";
  // the verb and the time stay whole.
  const detail = heading.querySelector<HTMLElement>('[data-compact]');
  const name = heading.querySelector<HTMLElement>('.te-tape-event-name');
  const link = name?.parentElement;
  if (link?.classList.contains('te-lead-name')) link.style.maxWidth = 'none';
  if (name) name.style.maxWidth = 'none';
  // Text that only runs on after the fact is cut at the end of the line; it takes no room from the name or the window.
  const more = heading.querySelector<HTMLElement>('.te-conclusion-more');
  if (more) more.style.display = 'none';
  if (detail?.dataset.role === 'tape-state') fitMoment(heading, detail, name);
  else {
    const previewWord = heading.querySelector<HTMLElement>('[data-role=tape-preview-word]');
    if (previewWord) previewWord.hidden = false;
    // #3192: what a forecast assumes opens its line and goes with the window name when the line overflows.
    const pace = heading.querySelector<HTMLElement>('[data-role=pace-lead]');
    if (pace) pace.hidden = false;
    if (detail) {
      const cut = () => heading.scrollWidth > heading.clientWidth || !!name && name.scrollWidth > name.clientWidth;
      detail.textContent = detail.title;
      if (cut()) {
        if (pace) pace.hidden = true;
        detail.textContent = detail.dataset.compact!;
        if (detail.dataset.tight && cut()) detail.textContent = detail.dataset.tight;
        // #2919: beside the plate and the arrows the subscription's name keeps its room: "(page 2)" goes first, then "reset".
        // The plate and "Back to now" already say this is a preview, so the word "Preview" goes last.
        if (previewWord && detail.hasAttribute('data-announced')) {
          for (const shorter of [detail.dataset.unpaged!, detail.dataset.brief!]) if (cut()) detail.textContent = shorter;
          if (cut()) previewWord.hidden = true;
        }
      }
    }
    const excess = heading.scrollWidth - heading.clientWidth;
    // One point more than measured: both widths are whole numbers, the text is not.
    if (name && excess > 0) {
      name.style.maxWidth = `${Math.max(0, name.offsetWidth - excess - 1)}px`;
      hugName(name);
    }
  }
  if (!more) return;
  more.style.display = '';
  if (!more.querySelector('.te-tape-note')) {
    // Design review #2785: a notice's detail is drawn whole or left out with its " · "; the hover title keeps it.
    if (more.scrollWidth > more.clientWidth) more.style.display = 'none';
    return;
  }
  // A block line is cut at its end: without room left after the whole fact, that cut would reach the verb or the time.
  const fact = document.createRange();
  fact.setStart(heading, 0);
  fact.setEndBefore(more);
  const line = heading.getBoundingClientRect();
  if (line.right - fact.getBoundingClientRect().right < line.width * .15) more.style.display = 'none';
}

function animateReadings(c: TE) {
  const previousReadings = new Map(c.numbers);
  c.numbers.clear();
  if (!c.active || c.tapeOffset) return;
  for (const reading of c.top.querySelectorAll<HTMLElement>('[data-reading][data-reading-value]')) {
    const id = JSON.stringify([reading.dataset.reading, reading.dataset.readingOwner]);
    const number = reading.querySelector<HTMLElement>('[data-role=reading-number]')!;
    const next = { text: number.textContent ?? '', value: Number(reading.dataset.readingValue),
      unit: reading.dataset.readingUnit, remaining: Number(reading.dataset.remaining), reset: Number(reading.dataset.reset) };
    const previous = previousReadings.get(id);
    c.numbers.set(id, next);
    if (!previous) continue;
    const reduced = c.root.dataset.reduceMotion === 'true';
    if (next.reset > previous.reset && previous.remaining === 0 && next.remaining === 100 &&
        !reduced && c.scope === reading.dataset.readingOwner && !c.preview && !c.holdingDial &&
        c.root.dataset.tourStep === undefined) {
      [...reading.querySelectorAll('.te-bar .lit')].forEach((segment, index) =>
        segment.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 60, delay: index * 30, fill: 'backwards' }));
      const dot = c.get('te-dot'), original = dot.innerHTML;
      if (dot.textContent !== '100 FULL') {
        dot.textContent = '100 FULL';
        after(c, dot, 1000, () => { if (dot.textContent === '100 FULL') dot.innerHTML = original; });
      }
    }
    if (next.unit === undefined || previous.unit !== next.unit || previous.text === next.text ||
        previous.value === next.value || !Object.is(previous.reset, next.reset)) continue;
    const offset = next.value > previous.value ? 6 : -6;
    number.animate(reduced ? [{ opacity: 0 }, { opacity: 1 }] : [
      { transform: `translateY(${offset}px)`, opacity: 0 },
      { transform: 'translateY(0)', opacity: 1 },
    ], { duration: 150, easing: 'cubic-bezier(.2,.8,.2,1)' });
  }
}

/** The page turn: the new content wipes down the glass. The glass and its frame stay; only what is drawn on them moves, so the plate behind never shows. */
/** What is drawn now, kept so the old page stays under the wipe (the prototype's refresh()). */
export function snapshotGlass(c: TE, keepTitle = false): HTMLElement[] {
  const snapshot = [c.top, c.lower].map(part => part.cloneNode(true) as HTMLElement);
  if (keepTitle) snapshot[0].querySelector<HTMLElement>('.te-screen-title')?.style.setProperty('visibility', 'hidden');
  // A clone starts at the top of its list; wipePage puts it back where the reader had scrolled (#2044).
  const list = '.te-where-sessions, .te-home-window-scroll';
  const offset = c.top.querySelector?.(list)?.scrollTop;
  if (offset) snapshot[0].querySelector<HTMLElement>(list)!.dataset.listOffset = String(offset);
  return snapshot;
}

export function wipePage(c: TE, before: HTMLElement[] = [], keepTitle = false) {
  c.screenMotion?.cancel();
  const fixedTitle = keepTitle ? c.top.querySelector('.te-screen-title') : null;
  const turningRows = keepTitle && !!c.top.querySelector('[data-role=te-subscription-rail]');
  const fade0 = c.root.dataset.reduceMotion === 'true';
  const ghosts = fade0 ? [] : [c.top, c.lower].flatMap((part, index) => {
    const old = before[index];
    if (!old) return [];
    // The old page sits under the new content (z-index -1 above the glass colour) and is removed when the wipe is done.
    old.querySelector('[data-role=te-knob-hint]')?.remove();
    // A role also selects paint (chart bars, trend, page index), so it stays under a name that no live query reads.
    const liveAttributes = ['id', 'data-role', 'data-act', 'data-lead', 'data-back'];
    for (const node of [old, ...old.querySelectorAll<HTMLElement>('[id], [data-role], [data-act], [data-lead], [data-back]')]) {
      if (node.dataset.role) node.dataset.snapshotRole = node.dataset.role;
      liveAttributes.forEach(name => node.removeAttribute(name));
    }
    // Keep the same paint rules with separate class names for the snapshot glass, title and Usage content.
    const glass = part === c.top ? 'top' : 'lower';
    old.classList.replace('te-' + glass, 'te-snapshot-' + glass);
    for (const name of ['screen-title', 'usage-row', 'usage-rows', 'usage-labels', 'usage-chart', 'usage-slot']) {
      for (const node of old.querySelectorAll('.te-' + name)) {
        node.classList.replace('te-' + name, 'te-snapshot-' + name);
      }
    }
    // The ghost stands beside the live glass. The live glass is clear during the wipe so the old page shows through.
    const wrapper = document.createElement('div');
    wrapper.className = 'te-ghost';
    wrapper.inert = true;
    wrapper.setAttribute('aria-hidden', 'true');
    wrapper.style.left = part.offsetLeft + 'px'; wrapper.style.top = part.offsetTop + 'px';
    wrapper.style.width = part.offsetWidth + 'px'; wrapper.style.height = part.offsetHeight + 'px';
    Object.assign(old.style, { width: '100%', height: '100%', margin: '0', boxSizing: 'border-box' });
    wrapper.append(old);
    // The wrapper carries the glass itself, so the bare glass keeps its colour while the old content is cut away.
    const glassStyle = getComputedStyle(part);
    wrapper.style.background = glassStyle.backgroundColor;
    wrapper.style.borderRadius = glassStyle.borderRadius;
    part.style.background = 'transparent';
    c.screen.style.isolation = 'isolate';
    c.screen.append(wrapper);
    const scrolled = old.querySelector<HTMLElement>('[data-list-offset]');
    if (scrolled) scrolled.scrollTop = Number(scrolled.dataset.listOffset);
    return [{ part, wrapper, old }];
  });
  const clear = () => {
    if (!ghosts.length) return;
    ghosts.splice(0).forEach(({ part, wrapper }) => { wrapper.remove(); part.style.removeProperty('background'); });
    c.screen.style.removeProperty('isolation');
  };
  const fade = c.root.dataset.reduceMotion === 'true';
  const frame = c.screen.getBoundingClientRect();
  const height = frame.height || 1;
  // When the wipe line crosses a box, as shares of the sweep over the screen, and how much of the box lies above the line then.
  const crossing = (box: DOMRect) => {
    const from = Math.min(1, Math.max(0, (box.top - frame.top) / height));
    const to = Math.min(1, Math.max(from, (box.bottom - frame.top) / height));
    const above = (at: number) => Math.min(100, Math.max(0, (frame.top + at * height - box.top) / (box.height || 1) * 100));
    return { from, to, first: above(from), last: above(to) };
  };
  const animations = [...c.top.children, ...c.lower.children].flatMap(element => {
    const box = element.getBoundingClientRect();
    if (!box.height || element === fixedTitle || turningRows && element.matches('.te-row-rail, .te-column-labels, .te-usage-labels, .te-where-labels')) return [];
    if (turningRows) return [element.animate([{ opacity: 0 }, { opacity: 1 }], { duration: rowTurn, easing: 'ease-out' })];
    // Each piece uncovers while the wipe line crosses it, so together they read as one sweep over the screen.
    const { from, to, first, last } = crossing(box);
    return [element.animate(fade ? [{ opacity: 0 }, { opacity: 1 }] : [
      // The box is wider than the piece: the title's white bar stands 7 px outside it and must not be cut (designer, #1863).
      ...[[0, first], [from, first], [to, last], [1, last]].map(([offset, shown]) =>
        ({ clipPath: `inset(0 -30px ${100 - shown!}% -30px)`, offset }))],
    // The prototype's own time and curve (D26 refresh()).
    fade ? { duration: 150, easing: 'ease-out' } : { duration: teParams.tok26.wipe.local, easing: 'cubic-bezier(.2,.7,.2,1)' })];
  });
  // The glass is clear during the wipe, so the old page must leave above the same line: the two pages never show at one place.
  for (const { old } of ghosts) {
    if (turningRows) {
      old.querySelectorAll('.te-row-rail, .te-column-labels, .te-snapshot-usage-labels, .te-where-labels').forEach(node => node.remove());
      animations.push(old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: rowTurn, easing: 'ease-out', fill: 'forwards' }));
      continue;
    }
    const { from, to, first, last } = crossing(old.getBoundingClientRect());
    animations.push(old.animate([[0, first], [from, first], [to, last], [1, last]].map(([offset, gone]) =>
      ({ clipPath: `inset(${gone}% -30px 0 -30px)`, offset })),
    { duration: teParams.tok26.wipe.local, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'forwards' }));
  }
  c.screenMotion = { cancel: () => { animations.forEach(animation => animation.cancel()); clear(); } };
  Promise.all(animations.map(animation => animation.finished.catch(() => undefined))).then(clear);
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
