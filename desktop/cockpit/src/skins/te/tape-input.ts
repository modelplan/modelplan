// SPDX-License-Identifier: MIT
import { teRangeNames } from '../../strings/te/common.js';
import { teQuotaWords, teTapeSpoken } from '../../strings/te/quota.js';
import { COCKPIT_RANGES, type CockpitRange } from '../../range.js';
import { inputOwner } from './input.js';
import { quotaEvents, tapeNeighbours } from '../../display/events.js';
import { monthlyOnly } from './quota.js';
import { after, focusElement } from './state.js';
import type { TE } from './state.js';
import { HOUR, tapeEventTime, tapePlateTime, tapeSpan, tapeStep, type TapeView } from './tape.js';
import { TAPE_PUSH, backToNow, choose, drag, grab, leverPosition, release, rest, shownSpan, step } from './tape-push.js';

const ZOOM = 220, SPRING = 120, GLIDE = 160, FADE = 150, RETURN = 60_000;
const still = (c: TE) => c.root.dataset.reduceMotion === 'true';
const progress = (timer: Animation) => timer.effect?.getComputedTiming().progress ?? 1;

function tapeAfter(c: TE, duration: number, finish: () => void) {
  const timer = after(c, c.screen, duration, finish);
  // WebKit can leave empty keyframe effects pending at time zero across a redraw.
  timer.startTime = document.timeline.currentTime;
  return timer;
}

/** The scale on screen now: the range's own, the one a push bends, or a step of the change between two ranges. */
export function tapeView(c: TE): TapeView {
  const to = still(c) ? tapeSpan(c.range) : shownSpan(c), zoom = c.tapeZoom;
  if (!zoom || still(c)) return { span: to };
  return { span: Math.exp(Math.log(zoom.span) + (Math.log(to) - Math.log(zoom.span)) * progress(zoom.timer)), before: zoom.before };
}

function animateTape(c: TE) {
  if (c.tapeFrame) return;
  const frame = () => {
    c.tapeFrame = undefined;
    if (c.abort.signal.aborted) return;
    if (c.tapeZoom || c.tapeGlide) c.refresh();
    else if (c.tapeHoverFadeUntil !== undefined) paintTapeCursor(c);
    else return;
    c.tapeFrame = tapeAfter(c, 16, frame);
  };
  c.tapeFrame = tapeAfter(c, 16, frame);
}

/** Moves the ruler from `span` to where it belongs; `before` is the range whose day labels leave. Reduced motion only fades. */
function zoomFrom(c: TE, span: number, before?: CockpitRange) {
  c.tapeZoom?.timer.cancel();
  c.tapeZoom = undefined;
  if (still(c) && !before) return;
  const timer = tapeAfter(c, still(c) ? FADE : before ? ZOOM : SPRING, () => { c.tapeZoom = undefined; c.refresh(); });
  timer.effect!.updateTiming({ easing: still(c) ? 'linear' : before ? 'cubic-bezier(.25,.1,.25,1)' : 'ease-out' });
  c.tapeZoom = { span, before, timer };
  animateTape(c);
}

function updateReadings(c: TE, immediately = true) {
  const now = performance.now(), delay = 50 - (now - c.tapeLastRead);
  if (!immediately && delay > 0) {
    c.tapeReadingTimer ??= tapeAfter(c, delay, () => {
      updateReadings(c);
      c.refresh();
    });
    return;
  }
  c.tapeReadingTimer?.cancel();
  c.tapeReadingTimer = undefined;
  c.tapeLastRead = now;
  c.tapeReadingAt = c.model && c.tapeOffset ? c.model.now + c.tapeOffset : null;
  const minute = c.tapeReadingAt === null ? null : Math.floor(c.tapeReadingAt / 60_000) * 60_000;
  if (minute === c.widgetTapeMinute || c.root.dataset.tourStep !== undefined) return;
  c.widgetTapeMinute = minute;
  c.actions.action('deckTape', minute === null ? 'now' : String(minute));
}

export function readingOffset(c: TE, now: number) {
  return c.tapeReadingAt == null ? 0 : Math.max(0, c.tapeReadingAt - now);
}

function clearHover(c: TE) {
  c.tapeHoverFadeUntil = undefined;
  c.tapeHover = null;
}

/** Back to now, in the range the user chose. `glide` shows the way back when the tape stays in view. */
export function resetTape(c: TE, glide = false) {
  const { span } = tapeView(c), before = c.range, x = previewPosition(c);
  for (const timer of [c.tapeTimer, c.tapeZoom?.timer, c.tapeGlide?.timer]) timer?.cancel();
  c.tapeRest?.cancel();
  c.tapeTimer = c.tapeRest = c.tapeZoom = c.tapeGlide = undefined;
  backToNow(c);
  c.releaseTapeCapture?.();
  clearHover(c); c.gap = null;
  updateReadings(c);
  speak(c);
  if (!glide) return;
  fadePlate(c);
  if (before !== c.range) zoomFrom(c, span, before);
  if (x) glideFrom(c, x, GLIDE);
}

/** A late failure must leave a newer preview alone. The widget asks for whole minutes. */
export function endFailedPreview(c: TE, at: number) {
  if (c.widgetTapeMinute !== at) return;
  resetTape(c, true);
  c.refresh();
}

function fadePlate(c: TE) {
  if (still(c)) return;
  const screen = c.screen.getBoundingClientRect(), scale = screen.width / c.screen.offsetWidth;
  if (!scale) return;
  for (const plate of c.lower.querySelectorAll<HTMLElement>('.te-tape-preview .te-tape-plate, .te-tape-ruler-plate')) {
    const box = plate.getBoundingClientRect(), copy = plate.cloneNode(true) as HTMLElement;
    copy.setAttribute('aria-hidden', 'true');
    Object.assign(copy.style, { position: 'absolute', pointerEvents: 'none',
      top: `${(box.top - screen.top) / scale}px`, left: `${(box.left - screen.left) / scale}px`, bottom: 'auto' });
    c.screen.append(copy);
    const animation = copy.animate([{ opacity: 1 }, { opacity: 0 }], 90);
    void animation.finished.then(() => copy.remove(), () => copy.remove());
  }
}

function glideFrom(c: TE, x: number, duration: number, easing = 'cubic-bezier(.2,.8,.2,1)') {
  c.tapeGlide?.timer.cancel();
  c.tapeGlide = undefined;
  if (still(c)) return;
  const timer = tapeAfter(c, duration, () => { c.tapeGlide = undefined; paintTapeCursor(c); });
  timer.effect!.updateTiming({ easing });
  c.tapeGlide = { x, timer };
  animateTape(c);
}

/** D759: 60 s without any input on the Deck goes back to now. */
export function keepTape(c: TE) {
  c.tapeTimer?.cancel();
  if (!c.tapeOffset || c.tapeDrag) return;
  c.tapeTimer = tapeAfter(c, RETURN, () => { resetTape(c, true); c.refresh(); });
  // An idle deadline and no motion: a capture's settle step skips it by this id, so its picture keeps the chosen moment.
  c.tapeTimer.id = 'te-tape-return';
}

/** The range becomes the user's own, from the lever, a key or the host. */
export function pickRange(c: TE, range: CockpitRange) {
  const { span } = tapeView(c), before = c.range, previewing = !!c.tapeOffset;
  c.gap = null;
  if (c.monthRange) c.monthRange.home = undefined;
  choose(c, range);
  c.releaseTapeCapture?.();
  updateReadings(c);
  speak(c);
  if (previewing && before !== range) zoomFrom(c, span, before);
  keepTape(c);
}

/** #2607: a quota page with monthly quotas only stands on 30 days. The lever goes along and comes back when the page is left,
 *  unless the user moved it there. The host is not told: its range is still the user's own. */
export function followMonth(c: TE) {
  if (!c.model || c.root.dataset.tourStep !== undefined) return;
  const selected = c.rows.find(row => row.id === c.scope);
  const scope = c.screenPage !== 0 ? undefined : selected ? (monthlyOnly(selected) ? selected.id : undefined) :
    c.scope === 'all' && c.rows.length && c.rows.every(monthlyOnly) ? 'all' : undefined;
  if (scope === c.monthRange?.scope) return;
  const home = c.monthRange?.home;
  c.monthRange = undefined;
  if (home) choose(c, home);
  if (!scope) return;
  const own = c.tapeHome ?? c.range;
  c.monthRange = { scope, home: own === '30d' ? undefined : own };
  choose(c, '30d');
}

function speak(c: TE) {
  const voice = c.get('te-tape-voice');
  if (!c.tapeOffset) { voice.textContent = ''; return; }
  const at = new Date((c.model?.now ?? Date.now()) + quotedOffset(c)), { locale } = c.appearance;
  const said = teTapeSpoken(locale, teRangeNames[locale][c.range], at.toLocaleString(locale,
    { weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false }),
    c.lower.querySelector<HTMLElement>('.te-quota-conclusion')?.dataset.fact);
  if (voice.textContent !== said) voice.textContent = said;
}

/** #4237: the line's fact can change under the same chosen time (another range, a new reading): the spoken text follows it. */
export function followVoice(c: TE) {
  if (!c.tapeDrag && c.get('te-tape-voice').textContent) speak(c);
}

function waitForRest(c: TE) {
  const end = c.tapeDrag?.end;
  if (!end || end.rested || c.tapeRest) return;
  const wait = Math.max(1, TAPE_PUSH.settle - (performance.now() - end.since));
  c.tapeRest = tapeAfter(c, wait, () => {
    c.tapeRest = undefined;
    if (c.abort.signal.aborted) return;
    if (rest(c, performance.now())) c.refresh(); else waitForRest(c);
  });
}

/** Applies one input and starts what it leads to: the wider scale, the spring back, the rest at the end, the way home. */
function change(c: TE, input: () => boolean | void) {
  const { span } = tapeView(c), before = c.range, pushed = shownSpan(c) !== tapeSpan(before);
  c.tapeGlide?.timer.cancel();
  c.tapeGlide = undefined;
  const widened = input() === true;
  clearHover(c);
  if (widened) {
    zoomFrom(c, span, before);
    // One tap, the same as the lever falling into its stop.
    if (!still(c)) c.actions.action('deckDetent');
  } else if (pushed && !c.tapeDrag?.end) zoomFrom(c, span);
  if (!c.tapeDrag && !c.tapeOffset && c.tapeHome) resetTape(c, true);
  waitForRest(c);
  updateReadings(c, !c.tapeDrag || widened || !!c.tapeDrag.end);
  keepTape(c);
  c.refresh();
  // The line is drawn first: the spoken text ends with its fact.
  if (widened || !c.tapeDrag) speak(c);
  // A drag shows no pointer hint.
  if (c.tapeDrag) c.refreshTapeLegend?.();
}

export function restoreTapeReading(c: TE) {
  updateReadings(c);
  speak(c);
}

/** Nothing drawn, nothing to preview: the lanes are all unread or waiting for consent. */
const canPreview = (c: TE) => c.rows.some(row => !row.failed && !row.consent &&
  (row.windows.some(window => window.remaining !== null) || typeof row.account?.credits?.balance === 'number'));

export function stepTape(c: TE, delta: number, mayWiden = false) {
  if (!c.tapeDrag && canPreview(c)) change(c, () => step(c, delta, mayWiden));
}

export function paintTapeCursor(c: TE) {
  const ghost = c.root.querySelector<HTMLElement>('.te-range-ghost')!;
  ghost.dataset.on = String(!!c.tapeOffset);
  if (c.tapeOffset) {
    const place = leverPosition(c.tapeOffset), index = COCKPIT_RANGES.indexOf(c.range);
    ghost.dataset.lever = String(place >= index && place <= index + 1);
    ghost.style.setProperty('--te-ghost', String(place));
  }
  const tape = c.lower.querySelector<HTMLElement>('[data-role=quota-tape]');
  if (!tape) return;
  tape.toggleAttribute('data-empty', !canPreview(c));
  const zoom = c.tapeZoom, time = Number(zoom?.timer.currentTime ?? 0);
  tape.style.opacity = zoom && still(c) ? String(progress(zoom.timer)) : '';
  for (const label of tape.querySelectorAll<HTMLElement>('[data-tick]')) {
    label.style.opacity = String(label.dataset.tick === 'old' ? Math.max(0, 1 - time / 60) : Math.min(1, Math.max(0, (time - 100) / 120)));
  }
  const handle = tape.querySelector<HTMLElement>('[data-role=tape-handle]')!;
  const preview = !!c.tapeOffset || !!c.tapeGlide;
  const position = preview ? previewPosition(c) : c.tapeHover;
  const fadeUntil = c.tapeHoverFadeUntil;
  const opacity = fadeUntil !== undefined && !preview ? String(Math.max(0, (fadeUntil - performance.now()) / FADE)) : '';
  handle.dataset.hover = String(!preview);
  handle.hidden = position === null;
  handle.style.opacity = opacity;
  if (position !== null) handle.style.left = position * 100 + '%';
  const plate = tape.querySelector<HTMLElement>('.te-tape-ruler-plate');
  const ticks = tape.querySelectorAll<HTMLElement>('[data-role=tape-day]');
  if (plate && position !== null) {
    const width = plate.offsetWidth;
    // Keep the stamp inside the ruler at an endpoint, where centering it would clip the arrow.
    plate.style.left = `clamp(0px, calc(${position * 100}% - ${width / 2}px), calc(100% - ${width}px))`;
  }
  const tip = tape.querySelector<HTMLOutputElement>('.te-tape-tip')!;
  tip.style.opacity = opacity;
  if (c.tapeHover !== null && !preview) {
    tip.hidden = false;
    const now = c.model?.now ?? Date.now(), at = now + c.tapeHover * tapeView(c).span;
    // #2926: the label can stand where a day name did, so a time that is not today names its day, as the plate does.
    tip.textContent = tapePlateTime(c.appearance.locale, at, now, c.shortTime(at));
    const width = tip.offsetWidth;
    tip.style.left = `clamp(0px, calc(${c.tapeHover * 100}% - ${width / 2}px), calc(100% - ${width}px))`;
  } else {
    tip.hidden = true;
  }
  // #2926: the ruler's words give way to the stamp over them, the preview's plate or the pointer's label. Either keeps a
  // space, so a word goes whole before the stamp touches it (#4237): "12:00 13:59" must not read as one.
  const stamp = position === null ? null : tip.hidden ? plate : tip;
  const cover = stamp?.getBoundingClientRect(), space = 4;
  for (const tick of ticks) {
    const box = tick.getBoundingClientRect();
    tick.style.visibility = cover && box.right > cover.left - space && box.left < cover.right + space ? 'hidden' : '';
  }
  const help = tape.querySelector<HTMLOutputElement>('.te-tape-help')!;
  help.hidden = !c.tapeHoverHelp || preview;
  const helpText = teQuotaWords[c.appearance.locale].dragHelp;
  if (!help.hidden && help.textContent !== helpText) help.textContent = helpText;
  // #2926: both stand on the ruler's line. The label wins where it would come within 8 pt of the help.
  if (!help.hidden && !tip.hidden && tip.getBoundingClientRect().right + 8 > help.getBoundingClientRect().left) help.hidden = true;
  const helpLeft = help.hidden ? Infinity : help.getBoundingClientRect().left - 8;
  for (const tick of ticks) {
    tick.style.transition = 'opacity 120ms';
    if (tick.getBoundingClientRect().right > helpLeft) tick.style.opacity = '0';
    else if (!zoom) tick.style.opacity = '';
  }
}

function previewPosition(c: TE) {
  const to = Math.min(1, c.tapeOffset / tapeView(c).span);
  const glide = c.tapeGlide;
  return glide ? glide.x + (to - glide.x) * progress(glide.timer) : to;
}

export function tapeEventList(c: TE) {
  const selected = c.rows.find(row => row.id === c.scope);
  return quotaEvents(c, selected ? [selected] : c.rows, c.model?.now ?? Date.now()).ordered;
}

export function eventNeighbours(c: TE, events = tapeEventList(c)) {
  return tapeNeighbours(events, c.model?.now ?? Date.now(), c.tapeOffset);
}

export function moveToEvent(c: TE, forward: boolean, requestedAt?: number) {
  if (c.tapeDrag) return;
  const event = requestedAt === undefined ? eventNeighbours(c)[forward ? 'next' : 'previous'] :
    tapeEventList(c).find(candidate => candidate.at === requestedAt);
  if (!event) {
    if (!forward && c.tapeOffset) { resetTape(c, true); c.refresh(); }
    return;
  }
  c.preview = null;
  const x = previewPosition(c), moment = event.at - (c.model?.now ?? Date.now());
  change(c, () => {
    const widen = tapeSpan(c.range) < moment;
    if (widen) {
      c.tapeHome ??= c.range;
      c.range = COCKPIT_RANGES.find(range => tapeSpan(range) >= moment)!;
    }
    c.tapeOffset = moment;
    return widen;
  });
  glideFrom(c, x, GLIDE);
  paintTapeCursor(c);
}

function nearestEvent(c: TE, rawOffset: number, width: number, radius: number) {
  const now = c.model?.now ?? Date.now(), span = tapeSpan(c.range);
  const limit = radius * span / width;
  let gap = limit, nearest: number | undefined;
  for (const event of tapeEventList(c)) {
    const offset = event.at - now, distance = Math.abs(offset - rawOffset);
    if (offset <= span && distance <= gap) { nearest = offset; gap = distance; }
  }
  return nearest;
}

function snapDrag(c: TE) {
  const held = c.tapeDrag!;
  if (held.end || held.rawOffset === 0) { held.snapped = undefined; return; }
  const leave = 6 * tapeSpan(c.range) / held.width;
  if (held.snapped === undefined || Math.abs(held.rawOffset - held.snapped) > leave) {
    held.snapped = nearestEvent(c, held.rawOffset, held.width, 4);
  }
  c.tapeOffset = held.snapped ?? held.rawOffset;
}

const roundOffset = (offset: number, range: CockpitRange) => {
  const unit = range === 'today' ? HOUR / 4 : range === '7d' ? HOUR : 6 * HOUR;
  return Math.round(offset / unit) * unit;
};

/** A row countdown starts at the time the preview shows for a forecast, so that the two add up; the readings stay on its instant. */
export function countdownOffset(c: TE, now: number) {
  const quoted = c.tapeOffset ? quotedOffset(c) : 0;
  return quoted === c.tapeOffset ? readingOffset(c, now) : quoted;
}

export function plateOffset(c: TE) {
  const held = c.tapeDrag;
  return held && held.snapped === undefined && !held.end && !c.tapeZoom ? roundOffset(c.tapeOffset, c.range) : quotedOffset(c);
}

/** The chosen time as the plate, on the strip and in the line, and the page title write it; empty while none is chosen. */
export function previewStamp(c: TE, now: number) {
  if (!c.tapeOffset) return '';
  const { locale } = c.appearance, { current } = eventNeighbours(c), at = now + plateOffset(c);
  // #2702: previewing a date-only announcement itself, the plate says its day without a clock.
  return current?.dateOnly ? tapeEventTime(locale, current.at, now, false, true).text : tapePlateTime(locale, at, now, c.shortTime(at));
}

/** D759: the preview stays on the forecast's own instant, but reads it rounded down to the quarter hour while that is still ahead. */
function quotedOffset(c: TE) {
  if (eventNeighbours(c).current?.kind !== 'forecast') return c.tapeOffset;
  const now = c.model?.now ?? Date.now(), quarter = HOUR / 4;
  const rounded = Math.floor((now + c.tapeOffset) / quarter) * quarter - now;
  return rounded > 0 ? rounded : c.tapeOffset;
}

export function insideTape(c: TE, event: Event) {
  return (event.target as Element).closest<HTMLElement>('[data-role=quota-tape]');
}
function tapeBand(c: TE) {
  const view = c.lower.querySelector<HTMLElement>('.te-tape-overlay'), box = view?.getBoundingClientRect();
  return view && box?.width ? { left: box.left, width: view.offsetWidth, scale: box.width / view.offsetWidth } : null;
}
export function tapePosition(c: TE, event: PointerEvent) {
  const band = tapeBand(c);
  return band ? Math.max(0, Math.min(1, (event.clientX - band.left) / band.scale / band.width)) : 0;
}

export function wireTape(c: TE) {
  let wheelSettle: Animation | undefined;
  let trackpad: TE['tapeDrag'] = null;
  let hand = { pointer: -1, x: 0, scale: 1 };
  c.releaseTapeCapture = () => {
    if (c.screen.hasPointerCapture(hand.pointer)) c.screen.releasePointerCapture(hand.pointer);
    trackpad = null;
  };
  const options = { signal: c.abort.signal };
  const interactive = (tape: HTMLElement) => {
    const owner = inputOwner(c);
    return c.active && owner !== 'help' && owner !== 'alerts' && c.tour.allows(tape);
  };
  for (const type of ['pointerdown', 'keydown', 'wheel']) {
    c.root.addEventListener(type, event => { if (event.isTrusted && c.active) keepTape(c); }, { ...options, capture: true });
  }
  let shownHelp = false;
  let legendTimer: Animation | undefined;
  let legendMarker: HTMLElement | null = null;
  let legendPoint: { x: number; y: number } | undefined;
  const clearLegend = () => {
    legendTimer?.cancel();
    legendMarker = null;
    c.get('te-tape-legend').hidden = true;
    delete c.lower.dataset.tapeLegend;
  };
  const hoverLegend = (target: Element | null) => {
    const marker = target?.closest<HTMLElement>('[data-tip]') ?? null;
    if (marker === legendMarker) return;
    clearLegend();
    const text = marker?.dataset.tip;
    if (!text) return;
    legendMarker = marker;
    legendTimer = tapeAfter(c, 300, () => {
      const heading = c.lower.querySelector<HTMLElement>('.te-quota-conclusion');
      if (!heading || !marker?.isConnected || c.tapeDrag) return;
      const legend = c.get('te-tape-legend');
      legend.textContent = text;
      legend.style.width = heading.clientWidth + 'px';
      legend.hidden = false;
      c.lower.dataset.tapeLegend = '';
    });
  };
  c.refreshTapeLegend = () => {
    if (c.tapeDrag) clearLegend();
    if (!legendPoint || c.tapeHover === null || c.tapeDrag) return;
    const target = document.elementFromPoint(legendPoint.x, legendPoint.y);
    const tape = target?.closest<HTMLElement>('[data-role=quota-tape]');
    hoverLegend(tape && c.lower.contains(tape) && interactive(tape) ? target : null);
  };
  const leave = () => {
    legendPoint = undefined;
    clearLegend();
    if (c.tapeHover === null || c.tapeHoverFadeUntil !== undefined) return;
    if (still(c)) { clearHover(c); paintTapeCursor(c); return; }
    const fadeUntil = performance.now() + FADE;
    c.tapeHoverFadeUntil = fadeUntil;
    animateTape(c);
    tapeAfter(c, FADE, () => {
      if (c.abort.signal.aborted || c.tapeHoverFadeUntil !== fadeUntil) return;
      clearHover(c);
      paintTapeCursor(c);
    });
  };
  c.screen.addEventListener('pointerdown', event => {
    const tape = insideTape(c, event);
    if (!tape || !interactive(tape) || !event.isTrusted || event.button !== 0 || c.tapeDrag || (event.target as Element).closest('button')) return;
    const band = tapeBand(c);
    if (!band || !canPreview(c) || (tape.hasAttribute('data-strip') &&
      (event.clientX < band.left || event.clientY < tape.getBoundingClientRect().top + 4 * band.scale))) return;
    wheelSettle?.cancel();
    if (c.tapeOffset && (event.target as Element).closest('.te-tape-now')) { resetTape(c, true); c.refresh(); return; }
    // Redrawing the ruler can replace the pointer target before WebKit handles default focus.
    event.preventDefault();
    clearLegend();
    focusElement(c, tape);
    c.preview = null;
    hand = { pointer: event.pointerId, x: event.clientX, scale: band.scale };
    c.screen.setPointerCapture(event.pointerId);
    change(c, () => { grab(c, tapePosition(c, event), band.width, performance.now()); snapDrag(c); });
  }, options);
  c.screen.addEventListener('pointermove', event => {
    if (c.tapeDrag) {
      if (event.pointerId !== hand.pointer) return;
      // At the edge of the display the pointer stands still and only the movement goes on.
      const dx = event.clientX - hand.x || event.movementX;
      hand.x = event.clientX;
      if (dx) change(c, () => {
        const widened = drag(c, dx / hand.scale, performance.now());
        if (widened) c.tapeDrag!.snapped = undefined;
        else snapDrag(c);
        return widened;
      });
      return;
    }
    const tape = insideTape(c, event), band = tapeBand(c);
    if (!tape || !interactive(tape) || c.tapeGlide || !canPreview(c) || !band || event.clientX < band.left ||
      event.clientX > band.left + band.scale * band.width) { leave(); return; }
    clearHover(c);
    legendPoint = { x: event.clientX, y: event.clientY };
    hoverLegend(event.target as Element);
    c.tapeHover = tapePosition(c, event);
    // The first-hover help says how to choose a moment: it waits while one is chosen.
    if (!shownHelp && !c.tapeOffset) {
      shownHelp = true;
      let seen = false;
      try {
        seen = localStorage.getItem('te-tape-hover-help') !== null;
        if (!seen) localStorage.setItem('te-tape-hover-help', '1');
      } catch { /* A session still gets the hint if storage is unavailable. */ }
      if (!seen) {
        c.tapeHoverHelp = true;
        tapeAfter(c, 4000, () => {
          c.tapeHoverHelp = false;
          if (!c.abort.signal.aborted) paintTapeCursor(c);
        });
      }
    }
    paintTapeCursor(c);
  }, options);
  c.screen.addEventListener('pointerleave', leave, options);
  document.addEventListener('pointermove', event => {
    if (event.target instanceof Node && !c.screen.contains(event.target)) leave();
  }, options);
  const finishDrag = (held: NonNullable<TE['tapeDrag']>) => {
    const x = previewPosition(c), raw = held.rawOffset;
    const snapped = !held.end && raw > 0 ? nearestEvent(c, raw, held.width, 12) : undefined;
    const target = held.end ? c.tapeOffset : snapped ?? roundOffset(raw, c.range);
    const glide = snapped !== undefined && target !== c.tapeOffset;
    change(c, () => { release(c); c.tapeOffset = target; });
    if (glide) glideFrom(c, x, SPRING, 'ease-out');
  };
  c.screen.addEventListener('lostpointercapture', event => {
    if (c.tapeDrag && event.pointerId === hand.pointer) finishDrag(c.tapeDrag);
  }, options);
  const settleWheel = (width: number) => {
    wheelSettle?.cancel();
    const time = c.tapeOffset, range = c.range;
    wheelSettle = tapeAfter(c, FADE, () => {
      if (!time || time === tapeSpan(range) || c.tapeDrag || time !== c.tapeOffset || range !== c.range) return;
      const target = nearestEvent(c, time, width, 12);
      if (target === undefined || target === time) return;
      const x = previewPosition(c);
      change(c, () => { c.tapeOffset = target; });
      glideFrom(c, x, SPRING, 'ease-out');
    });
  };
  c.nativeTapeScroll = ({ phase, x, y, delta }) => {
    const band = tapeBand(c);
    if (phase === 'ended') {
      if (trackpad && trackpad === c.tapeDrag) finishDrag(trackpad);
      trackpad = null;
      if (band) settleWheel(band.width);
      return;
    }
    const tape = c.lower.querySelector<HTMLElement>('[data-role=quota-tape]');
    if (!tape || !interactive(tape) || !band || !canPreview(c)) return;
    if (phase === 'began') {
      const target = document.elementFromPoint(x, y);
      if (!target?.closest('[data-role=quota-tape]') || c.tapeDrag) return;
      wheelSettle?.cancel();
      c.preview = null;
      focusElement(c, tape);
      change(c, () => {
        grab(c, c.tapeOffset / tapeSpan(c.range), band.width, performance.now());
        trackpad = c.tapeDrag;
      });
    }
    if (phase === 'began' || phase === 'changed') {
      if (delta && trackpad && trackpad === c.tapeDrag) change(c, () => {
        const widened = drag(c, delta / 1000, performance.now());
        if (widened) c.tapeDrag!.snapped = undefined;
        else snapDrag(c);
        return widened;
      });
    } else if (!c.tapeDrag && document.elementFromPoint(x, y)?.closest('[data-role=quota-tape]')) {
      const stepSize = phase === 'wheel' ? Math.sign(delta) * tapeStep(c.range) : delta * tapeSpan(c.range) / (1000 * band.width);
      stepTape(c, stepSize);
      settleWheel(band.width);
    }
  };
  c.screen.addEventListener('wheel', event => {
    const tape = insideTape(c, event), band = tapeBand(c);
    if (!tape || !interactive(tape) || !event.isTrusted || !band || !canPreview(c)) return;
    if (c.tapeDrag) { event.preventDefault(); return; }
    const horizontal = Math.abs(event.deltaX) > Math.abs(event.deltaY);
    // AppKit supplies contact and momentum phases for scrolling in the native shell.
    if (c.hardware) { event.preventDefault(); return; }
    const delta = horizontal ? event.deltaX : event.deltaY;
    if (!delta) return;
    c.preview = null;
    stepTape(c, Math.sign(delta) * tapeStep(c.range));
    settleWheel(band.width);
    event.preventDefault();
  }, { ...options, passive: false });
}
