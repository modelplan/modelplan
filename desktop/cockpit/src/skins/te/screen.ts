// SPDX-License-Identifier: MIT
import { tePageNames, teRangeNames } from '../../strings/te/common.js';
import { teEdgeWords, tePayAsYouGo } from '../../strings/te/quota.js';
import { teTourWords } from '../../strings/te/tour.js';
import { teUsageWords } from '../../strings/te/usage.js';
import { paintDial, paintDot, paintFinish, paintKeys, paintNav, synchronizeActivityLamps } from './controls.js';
import { fitGlanceConclusion, paintExpand } from './glance.js';
import { moreModelsHTML } from './overlays/comparison.js';
import { firstRunHTML, focusedConsentHTML, pendingTools } from './overlays/consent.js';
import { paintReminderKey, remindersHTML } from './overlays/reminders.js';
import type { PageContext } from './page.js';
import { PAGE_SIZE, modelKeys, quotaRows } from './quota.js';
import { after } from './state.js';
import type { TE } from './state.js';
import { paintTapeCursor } from './tape-input.js';
import { escapeHTML as html } from './tape.js';
import { sameLocalDay } from './usage.js';

export function refresh(c: TE, deliveredAt: number) {
  if (!c.appearance) return;
  const now = c.model?.now ?? Date.now();
  c.rows = c.model ? quotaRows(c.model.data, now, c.managedSubscriptions, c.glance) : [];
  const selected = c.rows.find(row => row.id === c.scope);
  if (c.managedSubscriptions && c.model && !selected) {
    // Only a real scope change ends a held knob gesture; All staying All is not one.
    if (c.scope !== 'all') c.endKnobDrag?.();
    c.scope = 'all'; c.gap = null;
  }
  const pending = c.managedSubscriptions ? [] : pendingTools(c);
  const detectionList = !c.managedSubscriptions && pending.length > 0 && c.rows.every(row => row.consent);
  const allQuotaTitle = !detectionList && c.rows.length > PAGE_SIZE ?
    c.text('quotaAllCount').replace('{n}', String(c.rows.length)) : c.text('quotaAll');
  const maxPage = Math.max(0, Math.ceil((detectionList ? pending.length : c.rows.length) / PAGE_SIZE) - 1);
  c.page = Math.min(maxPage, c.page);
  if (selected && !detectionList) c.page = Math.floor(c.rows.indexOf(selected) / PAGE_SIZE);
  const visible = c.rows.slice(c.page * PAGE_SIZE, (c.page + 1) * PAGE_SIZE);
  const visiblePending = pending.slice(c.page * PAGE_SIZE, (c.page + 1) * PAGE_SIZE);
  const all = c.scope === 'all';
  const scopedRows = all ? c.rows : selected ? [selected] : [];
  const currentDay = sameLocalDay(new Date(now), new Date(deliveredAt));
  c.models = c.model ? modelKeys(c.model.data, scopedRows, c.range, now, all, currentDay) : [];
  if (!c.models.some(entry => entry.model.id === c.modelID)) { c.modelID = c.models[0]?.model.id ?? ''; c.preview = null; }
  const key = c.models.find(entry => entry.model.id === c.modelID);
  if (c.preview && (c.preview === key?.current || !key?.ladder?.efforts.includes(c.preview))) c.preview = null;
  const displayedEffort = paintDial(c, key);
  const hintContext = JSON.stringify([key?.model.id, key?.current, key?.model.recommended, key?.ladder?.efforts,
    c.preview, c.appearance.locale]);
  if (c.knobHintContext !== hintContext) {
    c.dismissKnobHint?.();
    c.knobHintContext = hintContext;
  }
  paintFinish(c);
  paintNav(c, selected, maxPage);
  const reminderView = paintReminderKey(c, now);
  if (c.glance) paintExpand(c);
  paintKeys(c, selected, detectionList, visible, visiblePending);
  const showingPreview = paintDot(c, key, displayedEffort);
  const focusedTool = pending.find(tool => c.scope === 'consent:' + tool.id);
  const firstRun = c.scope === 'all' && detectionList;
  const pageContext: PageContext = {
    model: c.model, now, appearance: c.appearance, form: c.form, range: c.range, rows: c.rows, visible, selected, models: c.models,
    modelKey: key, preview: showingPreview ? c.preview : null, tapeOffset: c.tapeOffset, showUsed: c.showUsed, firstRun, focusedTool: !!focusedTool,
  };
  const open = !firstRun && !focusedTool;
  const openPage = c.pages.list[c.screenPage];
  const pageView = c.screenPage !== 0 && open ? openPage.render(c, pageContext) : undefined;
  const pageId = pageView ? openPage.id : undefined;
  const quotaView = c.pages.list[0].render(c, pageContext)!;
  const heading = firstRun && c.appearance.teTour ? teTourWords[c.appearance.locale].firstRun : pageView ? pageView.heading! :
    focusedTool ? tePageNames[c.appearance.locale][c.screenPage] + ' · ' + focusedTool.name :
    selected ? c.text('quotaPrefix') + c.local(selected.row.name) : allQuotaTitle;
  const rowsHTML = focusedTool ? focusedConsentHTML(c) : pageView?.top ?? quotaView.top;
  const detectedHTML = firstRunHTML(c, firstRun, visiblePending);
  const lowerHTML = c.alerts ? remindersHTML(c, reminderView, now, pending) :
    c.more ? moreModelsHTML(c) :
    pageView && (pageView.showsFailed || !selected?.failed) && !(c.preview && key && !c.holdingDial) ? pageView.lower : quotaView.lower;
  c.top.setAttribute('aria-label', heading);
  c.top.dataset.single = String(!!selected || !!focusedTool);
  c.top.dataset.usage = String(pageId === 'usage');
  c.top.dataset.where = String(pageId === 'where');
  c.top.dataset.models = String(pageId === 'models');
  c.screen.dataset.consent = String(!!selected?.consent || firstRun || c.scope.startsWith('consent:'));
  const bank = maxPage && !selected ? `${c.page + 1}/${maxPage + 1}` : '';
  const locale = c.appearance.locale;
  const range = teRangeNames[locale][c.range];
  const pageMarker = c.glance ? (bank ?
    `<button type="button" data-role="page-index" data-act="next" aria-label="${html(c.text('next'))} · ${html(range)} · ${bank}">${html(range)} · ${bank} <span aria-hidden="true">›</span></button>` :
    `<small data-role="glance-range">${html(teUsageWords[locale].glanceRange(range))}</small>`) :
    bank ? `<small data-role="page-index">${bank}</small>` : '';
  const topHTML = `<header class="te-screen-title"><b>${html(heading)}</b>${(pageView ? pageView.header : quotaView.header)?.(pageMarker) ?? pageMarker}</header>
      ${pageView?.labels ?? quotaView.labels}
      ${detectedHTML || rowsHTML || (c.rows.length ? `<p>${c.text('noReadings')}</p>` : '')}`;
  const focusedTop = document.activeElement instanceof HTMLButtonElement && c.top.contains(document.activeElement)
    ? document.activeElement.dataset : undefined;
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
  if (repaintTop) {
    const windowScroll = c.top.querySelector<HTMLElement>('[data-role=quota-home-window-scroll]');
    const scrollScope = windowScroll?.dataset.scope;
    const scrollTop = windowScroll?.scrollTop ?? 0;
    const scrollFocused = document.activeElement === windowScroll;
    c.top.innerHTML = topHTML;
    const nextWindowScroll = c.top.querySelector<HTMLElement>('[data-role=quota-home-window-scroll]');
    if (nextWindowScroll && nextWindowScroll.dataset.scope === scrollScope) {
      nextWindowScroll.scrollTop = scrollTop;
      if (scrollFocused) nextWindowScroll.focus({ preventScroll: true });
    }
    c.top.dataset.html = topHTML;
    if (focusedTop?.role === 'page-index') {
      c.top.querySelector<HTMLButtonElement>('button[data-role=page-index]')?.focus({ preventScroll: true });
    } else if (focusedTop?.member) {
      c.top.querySelector<HTMLButtonElement>(`[data-role=glance-row-open][data-member="${CSS.escape(focusedTop.member)}"]`)?.focus({ preventScroll: true });
    } else if (focusedTop?.gapRow && focusedTop.gapWindow) {
      const selector = `[data-gap-row="${CSS.escape(focusedTop.gapRow)}"][data-gap-window="${CSS.escape(focusedTop.gapWindow)}"]`;
      c.top.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
    }
  }
  if (repaintTop || readingContextChanged) animateReadings(c);
  if (c.lower.dataset.html !== lowerHTML) {
    const focusedRole = (document.activeElement as HTMLElement | null)?.dataset.role;
    c.lower.innerHTML = lowerHTML;
    for (const marker of c.lower.querySelectorAll<HTMLElement>('[data-tape-left]')) {
      marker.style.left = marker.dataset.tapeLeft!;
      if (marker.dataset.tapeRight) marker.style.right = marker.dataset.tapeRight;
    }
    for (const mark of c.lower.querySelectorAll<HTMLElement>('[data-now-left]')) mark.style.left = mark.dataset.nowLeft + 'px';
    for (const column of c.lower.querySelectorAll<HTMLElement>('[data-role=te-usage-bar]')) {
      column.style.setProperty('--te-bar-height', column.dataset.height! + 'px');
    }
    c.lower.dataset.html = lowerHTML;
    fitQuotaConclusion(c);
    if (document.fonts.status === 'loading') void document.fonts.ready.then(() => fitQuotaConclusion(c));
    if (focusedRole === 'quota-tape' || focusedRole === 'consent-title') {
      c.lower.querySelector<HTMLElement>('[data-role="' + focusedRole + '"]')?.focus({ preventScroll: true });
    }
  }
  synchronizeActivityLamps(c);
  paintTapeCursor(c);
  c.tour.show(c.active && !!c.model, c.appearance.teTour === true, c.appearance.locale);
  if (c.root.dataset.tourStep !== undefined) c.dismissKnobHint?.();
}

/** Design review #1716 (1): "能用：…" stays on one line; names that do not fit become "等 N 家" / "+N". */
export function fitQuotaConclusion(c: TE) {
  if (c.glance) { fitGlanceConclusion(c.lower); return; }
  const heading = c.lower.querySelector<HTMLElement>('.te-quota-conclusion');
  if (!heading) return;
  const runOut = heading.querySelector<HTMLElement>('[data-role=deck-run-out]');
  if (runOut) {
    runOut.textContent = runOut.title;
    const name = heading.querySelector('b');
    if (heading.scrollWidth > heading.clientWidth || (name && name.scrollWidth > name.clientWidth)) {
      runOut.textContent = runOut.dataset.compact!;
    }
    return;
  }
  const preview = c.lower.querySelector<HTMLElement>('.te-tape-preview');
  heading.style.marginInlineEnd = preview ? `${preview.offsetWidth + 5}px` : '';
  if (!heading.dataset.availableNames) return;
  const names = JSON.parse(heading.dataset.availableNames) as string[];
  const paid = heading.hasAttribute('data-metered-tail') ? names.pop() : undefined;
  const words = teEdgeWords[c.appearance.locale], separator = c.text('listSeparator'), prefix = c.text('available');
  const overflows = () => heading.scrollWidth > heading.clientWidth;
  const show = (summary: string) => { heading.textContent = prefix + [summary, paid].filter(Boolean).join(separator); };
  heading.textContent = heading.title;
  for (let shown = names.length - 1; shown > 0 && overflows(); shown--) {
    const suffix = words.availableMore.replace('{total}', String(names.length)).replace('{remaining}', String(names.length - shown));
    show(names.slice(0, shown).join(separator) + suffix);
  }
  if (overflows()) show(words.availableCount.replace('{total}', String(names.length)));
  if (paid && overflows()) {
    const suffix = words.meteredSuffix;
    const vendor = paid.endsWith(suffix) ? paid.slice(0, -suffix.length).trim() : paid;
    const parts = vendor.split(/\s+/).filter(Boolean);
    const count = words.availableCount.replace('{total}', String(names.length));
    for (let shown = parts.length; shown > 0; shown--) {
      heading.textContent = prefix + count + separator + tePayAsYouGo(c.appearance.locale, parts.slice(0, shown).join(' '));
      if (!overflows()) return;
    }
    heading.textContent = prefix + count + separator + suffix.trim();
  }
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
export function snapshotGlass(c: TE): HTMLElement[] {
  return [c.top, c.lower].map(part => part.cloneNode(true) as HTMLElement);
}

export function wipePage(c: TE, before: HTMLElement[] = []) {
  c.screenMotion?.cancel();
  const fade0 = c.root.dataset.reduceMotion === 'true';
  const ghosts = fade0 ? [] : [c.top, c.lower].flatMap((part, index) => {
    const old = before[index];
    if (!old) return [];
    // The old page sits under the new content (z-index -1 above the glass colour) and is removed when the wipe is done.
    old.removeAttribute('data-role');
    old.querySelectorAll('[id],[data-role],[data-act]').forEach(node => ['id', 'data-role', 'data-act'].forEach(name => node.removeAttribute(name)));
    old.querySelectorAll('button, a, [tabindex]').forEach(node => node.setAttribute('tabindex', '-1'));
    // The ghost stands beside the part, on the screen, not inside it: the live part's text, its accessible tree and its measured subtree
    // never contain the old page. It sits in a wrapper, so `.te-screen > .te-top` still names the live part only. The part's own glass is
    // clear while the wipe runs, so the old page shows through where the new one is not drawn yet.
    const wrapper = document.createElement('div');
    wrapper.className = 'te-ghost';
    wrapper.setAttribute('aria-hidden', 'true');
    wrapper.style.left = part.offsetLeft + 'px'; wrapper.style.top = part.offsetTop + 'px';
    wrapper.style.width = part.offsetWidth + 'px'; wrapper.style.height = part.offsetHeight + 'px';
    Object.assign(old.style, { width: '100%', height: '100%', margin: '0', boxSizing: 'border-box' });
    wrapper.append(old);
    part.style.background = 'transparent';
    c.screen.style.isolation = 'isolate';
    // After the live parts, so a lookup of `.te-top` or `.te-lower` finds the live one first.
    c.screen.append(wrapper);
    return [{ part, old: wrapper }];
  });
  const clear = () => {
    ghosts.forEach(({ part, old }) => { old.remove(); part.style.removeProperty('background'); });
    if (ghosts.length) c.screen.style.removeProperty('isolation');
  };
  const fade = c.root.dataset.reduceMotion === 'true';
  const frame = c.screen.getBoundingClientRect();
  const height = frame.height || 1;
  const animations = [...c.top.children, ...c.lower.children].flatMap(element => {
    if (element.classList.contains('te-ghost')) return [];
    const box = element.getBoundingClientRect();
    if (!box.height) return [];
    // Each piece uncovers while the wipe line crosses it, so together they read as one sweep over the screen.
    const from = Math.min(1, Math.max(0, (box.top - frame.top) / height)), to = Math.min(1, Math.max(from, (box.bottom - frame.top) / height));
    return [element.animate(fade ? [{ opacity: 0 }, { opacity: 1 }] : [
      // The box is wider than the piece: the title's white bar stands 7 px outside it and must not be cut (designer, #1863).
      { clipPath: 'inset(0 -30px 100% -30px)', offset: 0 }, { clipPath: 'inset(0 -30px 100% -30px)', offset: from },
      { clipPath: 'inset(0 -30px 0 -30px)', offset: to }, { clipPath: 'inset(0 -30px 0 -30px)', offset: 1 }],
    // The prototype's own time and curve (D26 refresh()).
    fade ? { duration: 150, easing: 'ease-out' } : { duration: 170, easing: 'cubic-bezier(.2,.7,.2,1)' })];
  });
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
