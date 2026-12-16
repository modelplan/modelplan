// SPDX-License-Identifier: MIT
import { teRangeNames } from '../../strings/te/common.js';
import { teQuotaWords, teTapeSpoken } from '../../strings/te/quota.js';
import { COCKPIT_RANGES, type CockpitRange } from '../../range.js';
import { after } from './state.js';
import type { TE } from './state.js';
import { tapeSpan, tapeStep, type TapeView } from './tape.js';
import { TAPE_PUSH, backToNow, choose, drag, grab, leverPosition, release, rest, shownSpan, step } from './tape-push.js';

const ZOOM = 220, SPRING = 120, GLIDE = 160, FADE = 150, RETURN = 60_000;
const still = (c: TE) => c.root.dataset.reduceMotion === 'true';
const progress = (timer: Animation) => timer.effect?.getComputedTiming().progress ?? 1;

/** The scale on screen now: the range's own, the one a push bends, or a step of the change between two ranges. */
export function tapeView(c: TE): TapeView {
  const to = still(c) ? tapeSpan(c.range) : shownSpan(c), zoom = c.tapeZoom;
  if (!zoom || still(c)) return { span: to };
  return { span: Math.exp(Math.log(zoom.span) + (Math.log(to) - Math.log(zoom.span)) * progress(zoom.timer)), before: zoom.before };
}

function animateTape(c: TE) {
  if (c.tapeFrame) return;
  const frame = () => {
    c.tapeFrame = 0;
    if (c.abort.signal.aborted || !c.tapeZoom && !c.tapeGlide) return;
    c.refresh();
    c.tapeFrame = requestAnimationFrame(frame);
  };
  c.tapeFrame = requestAnimationFrame(frame);
}

/** Moves the ruler from `span` to where it belongs; `before` is the range whose day labels leave. Reduced motion only fades. */
function zoomFrom(c: TE, span: number, before?: CockpitRange) {
  c.tapeZoom?.timer.cancel();
  c.tapeZoom = undefined;
  if (still(c) && !before) return;
  const timer = after(c, c.screen, still(c) ? FADE : before ? ZOOM : SPRING, () => { c.tapeZoom = undefined; c.refresh(); });
  timer.effect!.updateTiming({ easing: still(c) ? 'linear' : before ? 'cubic-bezier(.25,.1,.25,1)' : 'ease-out' });
  c.tapeZoom = { span, before, timer };
  animateTape(c);
}

function tellWidget(c: TE) {
  const minute = c.model && c.tapeOffset ? Math.floor((c.model.now + c.tapeOffset) / 60_000) * 60_000 : null;
  if (minute === c.widgetTapeMinute) return;
  c.widgetTapeMinute = minute;
  c.actions.action('deckTape', minute === null ? 'now' : String(minute));
}

/** Back to now, in the range the user chose. `glide` shows the way back when the tape stays in view. */
export function resetTape(c: TE, glide = false) {
  const { span } = tapeView(c), before = c.range, x = c.tapeOffset / span;
  for (const timer of [c.tapeTimer, c.tapeRest, c.tapeZoom?.timer, c.tapeGlide?.timer]) timer?.cancel();
  c.tapeTimer = c.tapeRest = c.tapeZoom = c.tapeGlide = undefined;
  backToNow(c);
  c.tapeHover = null; c.gap = null;
  tellWidget(c);
  speak(c);
  if (!glide) return;
  if (before !== c.range) zoomFrom(c, span, before);
  if (!x || still(c)) return;
  const timer = after(c, c.screen, GLIDE, () => { c.tapeGlide = undefined; c.refresh(); });
  timer.effect!.updateTiming({ easing: 'cubic-bezier(.2,.8,.2,1)' });
  c.tapeGlide = { x, timer };
  animateTape(c);
}

/** D759: 60 s without any input on the Deck goes back to now. */
export function keepTape(c: TE) {
  c.tapeTimer?.cancel();
  if (c.tapeOffset && !c.tapeDrag) c.tapeTimer = after(c, c.screen, RETURN, () => { resetTape(c, true); c.refresh(); });
}

/** The range becomes the user's own, from the lever, a key or the host. */
export function pickRange(c: TE, range: CockpitRange) {
  const { span } = tapeView(c), before = c.range, previewing = !!c.tapeOffset;
  c.gap = null;
  choose(c, range);
  tellWidget(c);
  if (previewing && before !== range) zoomFrom(c, span, before);
  keepTape(c);
}

function speak(c: TE) {
  const voice = c.get('te-tape-voice');
  if (!c.tapeOffset) { voice.textContent = ''; return; }
  const at = new Date((c.model?.now ?? Date.now()) + c.tapeOffset), { locale } = c.appearance;
  voice.textContent = teTapeSpoken(locale, teRangeNames[locale][c.range], at.toLocaleString(locale,
    { weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false }));
}

function waitForRest(c: TE) {
  const end = c.tapeDrag?.end;
  if (!end || end.rested || c.tapeRest) return;
  c.tapeRest = after(c, c.screen, Math.max(1, TAPE_PUSH.settle - (performance.now() - end.since)), () => {
    c.tapeRest = undefined;
    if (rest(c, performance.now())) c.refresh(); else waitForRest(c);
  });
}

/** Applies one input and starts what it leads to: the wider scale, the spring back, the rest at the end, the way home. */
function change(c: TE, input: () => boolean | void) {
  const { span } = tapeView(c), before = c.range, pushed = shownSpan(c) !== tapeSpan(before);
  const widened = input() === true;
  c.tapeHover = null;
  if (widened) {
    zoomFrom(c, span, before);
    // One tap, the same as the lever falling into its stop.
    if (!still(c)) c.actions.action('deckDetent');
  } else if (pushed && !c.tapeDrag?.end) zoomFrom(c, span);
  if (!c.tapeDrag && !c.tapeOffset && c.tapeHome) resetTape(c, true);
  waitForRest(c);
  tellWidget(c);
  keepTape(c);
  if (widened || !c.tapeDrag) speak(c);
  c.refresh();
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
  if (!tape || c.glance) return;
  tape.toggleAttribute('data-empty', !canPreview(c));
  const zoom = c.tapeZoom, time = Number(zoom?.timer.currentTime ?? 0);
  tape.style.opacity = zoom && still(c) ? String(progress(zoom.timer)) : '';
  for (const label of tape.querySelectorAll<HTMLElement>('[data-tick]')) {
    label.style.opacity = String(label.dataset.tick === 'old' ? Math.max(0, 1 - time / 60) : Math.min(1, Math.max(0, (time - 100) / 120)));
  }
  const handle = tape.querySelector<HTMLElement>('[data-role=tape-handle]')!;
  const position = c.tapeGlide ? c.tapeGlide.x * (1 - progress(c.tapeGlide.timer)) :
    c.tapeOffset ? Math.min(1, c.tapeOffset / tapeView(c).span) : c.tapeHover;
  handle.hidden = position === null;
  if (position !== null) handle.style.left = position * 100 + '%';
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
  let tapeLearned = false;
  let hand = { pointer: -1, x: 0, scale: 1 };
  c.screen.addEventListener('pointerdown', event => {
    if (!c.active || !event.isTrusted || event.button !== 0 || c.tapeDrag || !insideTape(c, event) || (event.target as Element).closest('button')) return;
    const band = tapeBand(c);
    if (!band || !canPreview(c)) return;
    if (c.tapeOffset && (event.target as Element).closest('.te-tape-now')) { resetTape(c, true); c.refresh(); return; }
    tapeLearned = true;
    hand = { pointer: event.pointerId, x: event.clientX, scale: band.scale };
    c.screen.setPointerCapture(event.pointerId);
    change(c, () => grab(c, tapePosition(c, event), band.width, performance.now()));
  }, { signal: c.abort.signal });
  c.screen.addEventListener('pointermove', event => {
    if (c.tapeDrag) {
      if (event.pointerId !== hand.pointer) return;
      // At the edge of the display the pointer stands still and only the movement goes on.
      const dx = event.clientX - hand.x || event.movementX;
      hand.x = event.clientX;
      if (dx) change(c, () => drag(c, dx / hand.scale, performance.now()));
      return;
    }
    const tape = canPreview(c) ? insideTape(c, event) : null;
    c.tapeHover = tape ? tapePosition(c, event) : null;
    paintTapeCursor(c);
    const tip = c.lower.querySelector<HTMLOutputElement>('.te-tape-tip');
    if (!tip) return;
    const label = insideTape(c, event) ? (event.target as Element).closest<HTMLElement>('[data-tip]')?.dataset.tip ||
      (tapeLearned || !tape ? '' : teQuotaWords[c.appearance.locale].dragHelp) : '';
    tip.hidden = !label;
    tip.textContent = label;
  }, { signal: c.abort.signal });
  c.screen.addEventListener('pointerleave', () => {
    c.tapeHover = null; paintTapeCursor(c);
    const tip = c.lower.querySelector<HTMLOutputElement>('.te-tape-tip');
    if (tip) tip.hidden = true;
  }, { signal: c.abort.signal });
  c.screen.addEventListener('lostpointercapture', event => {
    if (c.tapeDrag && event.pointerId === hand.pointer) change(c, () => release(c));
  }, { signal: c.abort.signal });
  c.screen.addEventListener('wheel', event => {
    if (!c.active || !event.isTrusted || !insideTape(c, event)) return;
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    if (!delta) return;
    // WebKit does not say whether fingers are still on the trackpad, so scrolling never widens the range.
    stepTape(c, Math.sign(delta) * tapeStep(c.range));
    event.preventDefault();
  }, { passive: false, signal: c.abort.signal });
}
