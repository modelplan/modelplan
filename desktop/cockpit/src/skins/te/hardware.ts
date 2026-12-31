// SPDX-License-Identifier: MIT
import type { HardwareDisabledPart, HardwareFocus, HardwareFrame, HardwareInput, HardwareInputEvent, HardwareLamp, HardwareLegend, HardwareTier } from '../../../generated/hardware.js';
import { COCKPIT_RANGES } from '../../range.js';
import { keepTape } from './tape-input.js';
import { teHardwareWords } from '../../strings/te/hardware.js';
import { ladderAngles } from './controls.js';
import { effortMark } from './dot.js';
import { allowsAction, dialModel, inputOwner, keyInput, lockedKeyReason, modelsWaiting, showLockedKeyHint } from './input.js';
import { knobFace, launchShown, setLaunchDisplay } from './launch-display.js';
import { glassTab } from './navigation.js';
import type { TE } from './state.js';
import { leverPosition } from './tape-push.js';

export type TELegend = Omit<HardwareLegend, 'partId'>;

/** Where the page's frames go. `input` is the input this frame answers; absent when the page changed by itself. */
export interface HardwarePort {
  frame(frame: HardwareFrame, input?: HardwareInput): void;
}

/**
 * The page's side of te-hardware v1 in native mode. It translates; page, selection, range, preview and tour stay in
 * state.ts and input.ts, and which lamp is lit and which key is disabled stays in controls.ts.
 */
export interface TEHardware {
  /** The view that inputs must name and frames carry. The bridge calls it after load and after every applied `clear`. */
  view(context: string, viewRevision: number): void;
  /** Applies one input at once. True: exactly one frame answered it before this returned. False: not for this view, or a
   *  replayed pointer sequence; nothing changed and there is no frame. */
  receive(input: HardwareInput): boolean;
  /** The page changed (every refresh): ends a drag whose subject is gone, and sends a frame if anything the shell shows is different. */
  changed(): void;
  /** Moves focus to a page element; a hull key becomes a focusRequest for its part. Outside receive() its frame goes out at once. */
  focus(element: HTMLElement): void;
  /** The knob's subject changed under a drag: what is left of that pointer sequence no longer counts. */
  dropDrag(): void;
  /** A visibility change or overlay cancels the drag and restores the preview at its start. */
  cancelDrag(): void;
}

const LCD = 'lcd-main', KNOB = 'knob';
const tiers: readonly (readonly [HardwareTier, string])[] = [['L', 'low'], ['M', 'medium'], ['H', 'high'], ['XH', 'xhigh'], ['MAX', 'max']];
const tierPartId = (index: number) => 'knob-tier-' + tiers[index][0].toLowerCase();

export function mountHardware(c: TE, port: HardwarePort): TEHardware {
  const { signal } = c.abort;
  c.root.dataset.hardware = 'native';

  // Part ids are those of desktop/shared/te/layout/deck.layout.json. The hull's elements are not displayed in this mode;
  // controls.ts still paints their state, so a lamp here cannot differ from the web body's lamp.
  const parts = new Map<string, HTMLButtonElement>();
  const add = (role: string, ids: readonly string[]) => c.buttons(role).forEach((button, index) => parts.set(ids[index], button));
  add('te-close', ['key-close']);
  add('te-all', ['key-all']);
  add('te-subscription', ['key-sub-1', 'key-sub-2', 'key-sub-3', 'key-sub-4']);
  add('te-next', ['key-next']);
  add('te-alert', ['key-alert']);
  add('te-page-key', ['key-page-quota', 'key-page-usage', 'key-page-where', 'key-page-models']);
  add('te-model-key', ['key-model-1', 'key-model-2', 'key-model-3', 'key-model-more']);
  add('te-range-key', ['key-range-today', 'key-range-7d', 'key-range-30d']);
  add('te-dial', [KNOB]);
  const dial = parts.get(KNOB)!;
  const tierKeys = c.buttons('te-detent-key');
  const partOf = (element: Element | null) => [...parts].find(([, button]) => button === element)?.[0];

  let current: { context: string; viewRevision: number } | undefined;
  let lastGen = -1;
  /** `preview` is what a cancel goes back to. The drag ends in changed(), at the first repaint that shows another subject (D839). */
  let drag: { gen: number; preview: string | null; subject: string } | undefined;
  let applying = false;
  let sent = '';
  let focus: HardwareFocus | undefined;
  let focusPart: string | undefined;
  /** Requested, but no focusChanged since. The shell drops frames of an old view, so the next view repeats it. */
  let unconfirmed: string | undefined;
  let owner: ReturnType<typeof inputOwner>, beforeOverlay: string | undefined;
  const available = (button: HTMLButtonElement) => !button.disabled && allowsAction(c, button.dataset.act, button);

  function lamps(): HardwareLamp[] {
    const list: HardwareLamp[] = [];
    for (const [id, button] of parts) {
      if (id === KNOB || id === 'key-close' || id.startsWith('key-range-')) continue;
      // An empty place (no subscription, no model, no further models) has no lamp at all.
      if (button.disabled && (id.startsWith('key-sub-') || id.startsWith('key-model-'))) continue;
      const partId = id + '-lamp';
      if (id === 'key-page-models' && c.screenPage === 3 && c.pages.models.wireframe) {
        list.push({ partId, state: 'orange', breathing: false });
      } else if (button.getAttribute('aria-pressed') === 'true') list.push({ partId, state: 'orange' });
      else if (button.dataset.running === 'true') list.push({ partId, state: 'white', breathing: c.root.dataset.reduceMotion !== 'true' && c.root.dataset.steadyLamp !== 'true' });
      else list.push({ partId, state: Number(button.dataset.unread) > 0 ? 'white' : 'off' });
    }
    return list;
  }

  function disabled(): HardwareDisabledPart[] {
    const words = teHardwareWords[c.appearance.locale];
    const waiting = modelsWaiting(c);
    const list: HardwareDisabledPart[] = [];
    for (const [partId, button] of parts) {
      if (!button.disabled) continue;
      list.push({ partId, reason: lockedKeyReason(c, button) ||
        (waiting ? words.locked : partId === KNOB ? words.noTiers : words.noMoreModels) });
    }
    if (!dial.disabled) tierKeys.forEach((button, index) => {
      if (button.disabled) list.push({ partId: tierPartId(index), reason: words.noTier });
    });
    return list;
  }

  const legends = (): HardwareLegend[] => [...parts].flatMap(([partId, button]) => {
    const legend = c.legends.get(button);
    return legend ? [{ partId, ...legend }] : [];
  });

  const tierOf = (effort: string | null | undefined) => tiers.find(([, name]) => name === effort)?.[0];

  function emit(input?: HardwareInput) {
    if (!current || !c.appearance || signal.aborted) return;
    const next = inputOwner(c);
    if (next !== owner) {
      if (!owner && next) { beforeOverlay = focusPart; requestFocus(LCD); }
      else if (owner && !next && !focus && beforeOverlay) requestFocus(beforeOverlay);
      owner = next;
    }
    const model = dialModel(c);
    const efforts = model?.ladder?.efforts;
    const preview = c.holdingDial ? undefined : c.preview;
    const ladder = !dial.disabled && efforts?.some(effort => !tierOf(effort)) ? efforts : undefined;
    const angles = ladder ? ladderAngles(ladder) : [];
    const currentIndex = ladder?.indexOf(model?.current ?? '') ?? -1;
    const previewIndex = ladder?.indexOf(preview ?? '') ?? -1;
    const knobLadder = ladder && {
      stops: ladder.map((effort, index) => {
        const tier = tierOf(effort);
        return { angle: angles[index], ...(tier ? { tier } : { label: effortMark(effort) }) };
      }),
      ...(currentIndex >= 0 ? { currentIndex } : {}),
      ...(previewIndex >= 0 ? { previewIndex } : {}),
    };
    const currentTier = dial.disabled ? undefined : tierOf(model?.current);
    const previewTier = dial.disabled ? undefined : tierOf(preview);
    const recommendedTier = tierOf(model?.model.recommended);
    const fallbackTier = !dial.disabled && currentIndex < 0 && !currentTier && !recommendedTier && model?.ladder?.baseline?.basis === 'fallback' ?
      tierOf(model.base) : undefined;
    const tour = c.tour.frame();
    const words = teHardwareWords[c.appearance.locale];
    const tourParts = tour ? [...parts].filter(([, button]) => c.tour.allows(button)).map(([id]) => id) : [];
    if (tour && c.tour.allows(c.buttons('te-range-key')[0])) tourParts.push('range-lever');
    const lockedParts = tour ? [...parts.keys(), 'range-lever'].filter(id => !tourParts.includes(id)) : [];
    const inputLock = owner ? { reason: words[owner],
      ...(owner === 'alerts' ? { allowedParts: [...parts].filter(([, button]) => allowsAction(c, button.dataset.act)).map(([id]) => id) } :
        owner === 'tour' ? { allowedParts: tourParts } : {}) } : undefined;
    const frame: HardwareFrame = {
      ...current, lamps: lamps(), disabled: disabled(), legends: legends(),
      ...(knobLadder ? { knobLadder } : {}),
      ...(inputLock ? { inputLock } : {}),
      ...(tour ? { tour: { ...tour, lockedParts, lockReason: words.tour } } : {}),
      ...(currentTier ? { currentTier } : {}), ...(previewTier ? { previewTier } : {}), ...(recommendedTier ? { recommendedTier } : {}),
      ...(fallbackTier ? { fallbackTier } : {}),
      ...(knobFace(c) === 'button' ? { knobFace: 'button' as const } : {}),
      sliderPosition: COCKPIT_RANGES.indexOf(c.range),
      ...(c.tapeOffset ? { sliderPreview: Math.round(1000 * leverPosition(c.tapeOffset)) } : {}),
      a11ySummary: [c.top, c.get('te-dot')].map(element => element.getAttribute('aria-label')).filter(Boolean).join(' · '),
    };
    const key = JSON.stringify(frame);
    if (!input && !focus && key === sent) return;
    sent = key;
    const directive = focus;
    focus = undefined;
    if (directive) unconfirmed = directive.kind === 'focusRequest' ? directive.partId : undefined;
    port.frame(directive ? { ...frame, focus: directive } : frame, input);
  }

  /** Queues the request for the next emit(); a caller outside emit() and receive() must emit. */
  function requestFocus(partId: string) {
    focus = { kind: 'focusRequest', partId };
    // The next key may arrive before the shell confirms the move.
    focusPart = partId;
  }

  function turn(tier: HardwareTier | undefined, ladderIndex?: number) {
    // While A/B is held the pair is fixed; a level reported meanwhile is not a new choice.
    if (!tier || c.holdingDial || !available(dial)) return;
    const effort = tier === 'UNMARKED' ? dialModel(c)?.ladder?.efforts[ladderIndex ?? -1] : tiers.find(([name]) => name === tier)?.[1];
    if (!effort || (tier === 'UNMARKED' && tierOf(effort))) return;
    const before = c.preview;
    c.act('effort:' + effort);
    if (c.preview && c.preview !== before && focusPart !== KNOB) requestFocus(KNOB);
  }

  /** What the knob is turning. A preview the drag did not leave there means that the page moved on. */
  const subject = () => {
    const key = dialModel(c);
    return JSON.stringify([c.scope, c.modelID, key?.current, key?.base, key?.ladder?.efforts, c.preview]);
  };

  const dragging = (gen: number) => drag?.gen === gen ? drag : undefined;

  function cancelDrag(from: { preview: string | null }) {
    drag = undefined;
    c.preview = from.preview;
    c.refresh();
  }

  function hold(held: boolean) {
    if (c.holdingDial === held || held && (!c.preview || !available(dial))) return;
    c.holdingDial = held;
    c.refresh();
  }

  function press(event: Extract<HardwareInputEvent, { kind: 'key' }>) {
    const has = (modifier: (typeof event.modifiers)[number]) => event.modifiers.includes(modifier);
    if (has('control')) return;
    const { key } = event;
    const focused = focusPart === undefined ? null : parts.get(focusPart) ?? document.activeElement;
    const target = focused ?? document.body;
    const input = { key, metaKey: has('meta'), altKey: has('alt'), shiftKey: has('shift'), ctrlKey: false, repeat: event.isRepeat, target, preventDefault() {} };
    // The help dialog belongs to the page (te-keyboard-help.ts); a hardware key reaches it as an event on the root.
    if (!inputOwner(c) && key === '?' && !input.metaKey && !input.altKey) { if (!event.isRepeat) c.root.dispatchEvent(new CustomEvent('te-keyboard-help', { detail: 'open' })); return; }
    if (key === 'Escape' && !c.root.dispatchEvent(new CustomEvent('te-keyboard-help', { detail: 'escape', cancelable: true }))) return;
    if (c.tour.key(input) || key === 'Tab' && inputOwner(c) !== 'alerts') return;
    // A web click follows Enter on the focused dial; the shell's knob leaves Enter to the page.
    if (key === 'Enter' && target === dial && !input.metaKey && available(dial)) { if (!event.isRepeat) c.act('dial'); }
    else {
      const pageKey = !inputOwner(c) && focusPart === LCD && input.metaKey && /^[1-4]$/.test(key)
        ? c.buttons('te-page-key')[Number(key) - 1] : undefined;
      keyInput(c, input, target);
      if (pageKey && !pageKey.disabled) requestFocus(partOf(pageKey)!);
    }
  }

  /** False: a pointer sequence that already ended here. */
  function apply(event: HardwareInputEvent): boolean {
    switch (event.kind) {
      case 'commit': {
        const button = parts.get(event.partId);
        if (!button || event.pointerGen <= lastGen) return false;
        lastGen = event.pointerGen;
        if (available(button)) c.act(button.dataset.act!, button);
        return true;
      }
      case 'cancel':
        if (event.pointerGen < lastGen) return false;
        lastGen = event.pointerGen;
        { const held = dragging(event.pointerGen); if (held) cancelDrag(held); }
        if (event.partId === KNOB) hold(false);
        return true;
      case 'knobDrag':
        if (event.phase === 'began') {
          if (event.pointerGen <= lastGen) return false;
          lastGen = event.pointerGen;
          drag = available(dial) ? { gen: event.pointerGen, preview: c.preview, subject: subject() } : undefined;
          return true;
        }
        { const held = dragging(event.pointerGen);
          if (!held) return false;
          if (event.phase === 'cancelled') { cancelDrag(held); return true; }
          // Its own turn repaints too, and must not end it.
          drag = undefined;
          turn(event.tier, event.ladderIndex);
          if (event.phase === 'changed') drag = { ...held, subject: subject() }; }
        return true;
      case 'knobStep': case 'knobScroll': turn(event.tier, event.ladderIndex); return true;
      case 'knobHold': hold(event.phase === 'started'); return true;
      case 'knobPreviewExit':
        hold(false);
        // The shell's clock has ended it for good, so it also ends in a page that is not key, is covered or shows an overlay.
        if (c.preview && available(dial)) c.act('dial');
        else if (c.preview) { c.preview = null; c.refresh(); }
        return true;
      case 'tapeScroll': c.nativeTapeScroll?.(event); return true;
      case 'slider': {
        const range = COCKPIT_RANGES[event.position];
        if (event.phase === 'committed' && range && (range !== c.range || c.tapeHome !== null) && available(c.buttons('te-range-key')[event.position])) c.act(range);
        return true;
      }
      case 'key':
        if (c.active || event.key === 'w' && event.modifiers.includes('meta')) press(event);
        return true;
      case 'lockedKeyHint': {
        // A printed tier is no part of its own: its line comes from the web dial's detent key.
        const button = parts.get(event.partId) ?? tierKeys.find((_, index) => tierPartId(index) === event.partId);
        if (button) showLockedKeyHint(c, button);
        return true;
      }
      case 'focusChanged': focusPart = event.partId; unconfirmed = undefined; return true;
      case 'knobEndStop': return true;
      case 'launchDisplay':
        if (setLaunchDisplay(c, event.display)) {
          // The knob that ends a preview is gone, and the small display no longer shows it.
          if (launchShown(c)) c.preview = null;
          c.refresh();
        }
        return true;
    }
  }

  // Inside the glass Tab walks the page's own controls; past either end the shell takes over (the LCD is one stop in its chain).
  document.addEventListener('keydown', event => {
    if (event.key !== 'Tab' || !event.isTrusted || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || !c.active || inputOwner(c)) return;
    const { activeElement } = document;
    if (activeElement !== document.body && !c.screen.contains(activeElement)) return;
    event.preventDefault();
    if (glassTab(c, activeElement, event.shiftKey)) return;
    if (activeElement === document.body) { c.screen.focus({ preventScroll: true }); return; }
    if (activeElement instanceof HTMLElement) activeElement.blur();
    focusPart = undefined;
    focus = { kind: 'focusExit', partId: LCD, direction: event.shiftKey ? 'prev' : 'next' };
    emit();
  }, { signal });

  return {
    view(context, viewRevision) {
      current = { context, viewRevision };
      drag = undefined;
      sent = '';
      if (setLaunchDisplay(c, 'normal')) c.refresh();
      if (unconfirmed) requestFocus(unconfirmed);
      emit();
    },
    receive(input) {
      if (!current || signal.aborted || applying || input.context !== current.context || input.viewRevision !== current.viewRevision) return false;
      applying = true;
      let applied = false;
      try { applied = apply(input.event); } finally { applying = false; }
      if (applied) {
        if (input.event.kind !== 'focusChanged' && input.event.kind !== 'launchDisplay') keepTape(c);
        emit(input);
      }
      return applied;
    },
    changed() {
      if (drag && drag.subject !== subject()) drag = undefined;
      if (!applying) emit();
    },
    focus(element) {
      const partId = partOf(element);
      if (!partId) element.focus({ preventScroll: true });
      requestFocus(partId ?? LCD);
      // The page's own key or click has no answering frame to carry the request.
      if (!applying) emit();
    },
    dropDrag() { drag = undefined; },
    cancelDrag() {
      if (!drag) return;
      c.preview = drag.preview;
      drag = undefined;
    },
  };
}
