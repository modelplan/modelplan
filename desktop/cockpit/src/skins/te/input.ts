// SPDX-License-Identifier: MIT
import { COCKPIT_RANGES, nextCockpitRange } from '../../range.js';
import type { CockpitRange } from '../../range.js';
import { teHardwareWords } from '../../strings/te/hardware.js';
import { consentSources, consentTool, pendingTools } from './overlays/consent.js';
import { PAGE_SIZE, type ModelKey } from './quota.js';
import { gapStart } from './pages/quota.js';
import { moveForm, snapshotGlass, wipePage } from './screen.js';
import { after, focusElement } from './state.js';
import type { TE } from './state.js';
import { armTapeReturn, resetTape, scrub, widenTape } from './tape-input.js';
import { tapeSpan, tapeStep } from './tape.js';

const navigationKeys = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', ' ', 'Enter']);

function glanceRows(c: TE) {
  return [...c.top.querySelectorAll<HTMLButtonElement>('button[data-role="glance-row-open"], button[data-act^="consent-review:"]')];
}

export function select(c: TE, index: number) {
  // Every scope change ends a held knob gesture first, whichever key or action asked for it.
  c.endKnobDrag?.();
  if (c.glance) {
    const button = glanceRows(c)[index];
    if (button?.dataset.act) c.act(button.dataset.act, button);
    return;
  }
  const position = c.page * PAGE_SIZE + index;
  if (c.root.dataset.tourStep !== undefined && c.rows[position]?.consent) return;
  if (c.rows.every(row => row.consent)) {
    if (c.managedSubscriptions) return;
    const tool = pendingTools(c)[position];
    if (tool) c.act('consent-review:' + tool.id);
    return;
  }
  const row = c.rows[position];
  if (!row) return;
  if (row.consent) { c.act('consent-review:' + row.row.id); return; }
  c.scope = row.id;
  if (c.root.dataset.tourStep === undefined) c.actions.action('scopeSelect', c.scope);
  c.preview = null; c.more = false; c.alerts = false; c.modelID = ''; resetTape(c);
  c.refresh();
}
export const dialModel = (c: TE) => c.models.find(entry => entry.model.id === c.modelID);

function previewEffort(c: TE, key: ModelKey | undefined, effort: string) {
  if (!key?.ladder?.efforts.includes(effort) || effort === (c.preview ?? key.base)) return;
  // The native knob gives its own haptic.
  if (!c.hardware && !c.appearance.reduceMotion && (c.appearance.teMotionOff || !c.reduced.matches)) c.actions.action('deckDetent');
  c.preview = effort === key.base ? null : effort;
  c.alerts = false; c.more = false;
  c.refresh();
}

export function stepDial(c: TE, step: number) {
  const key = dialModel(c);
  if (!key?.ladder) return;
  const levels = key.ladder.efforts;
  const current = levels.indexOf(c.preview ?? key.base ?? 'high');
  const next = levels[Math.min(levels.length - 1, Math.max(0, current + step))];
  if (next) previewEffort(c, key, next);
}
export function act(c: TE, action: string, button?: HTMLButtonElement) {
  if (!c.active) return;
  const disabledKey = !c.glance && (action === 'next' ? c.get<HTMLButtonElement>('te-next') :
    /^[0-3]$/.test(action) ? c.subKeys[Number(action)] : undefined);
  if (disabledKey && disabledKey.disabled) { showLockedKeyHint(c, disabledKey); return; }
  if (action.startsWith('effort:')) {
    previewEffort(c, dialModel(c), action.slice('effort:'.length));
    return;
  }
  // Every other action may change the range, scope or model the knob gesture started in: end it where the change is made.
  c.endKnobDrag?.();
  const selected = c.rows.find(row => row.id === c.scope);
  const dismissed = action === 'all' ? consentTool(c) : undefined;
  if (/^[0-3]$/.test(action)) {
    const previous = c.scope, before = snapshotGlass(c);
    select(c, Number(action));
    if (c.screenPage !== 0 && c.scope !== previous && !c.scope.startsWith('consent:')) wipePage(c, before);
    return;
  }
  const previousPage = c.screenPage, previousScope = c.scope, previousRange = c.range, previousWireframe = c.pages.models.wireframe;
  if (action === 'close') {
    if (c.root.dataset.tourStep === undefined) moveForm(c, false);
    return;
  }
  if (action === 'expand') { c.actions.action('glanceToDeck'); return; }
  if (action === 'glance-open' && c.glance && button?.dataset.member) {
    c.actions.action('glanceOpenMember', button.dataset.member);
    return;
  }
  else if (action === 'all' || action === 'next') {
    // Q18: paging leaves a time being previewed where it is (TS §9 lists no path that ends a preview by paging).
    if (action === 'next') c.gap = null; else resetTape(c);
    c.scope = 'all';
    if (!c.glance && c.root.dataset.tourStep === undefined) c.actions.action('scopeSelect', 'all');
    c.preview = null; c.more = false; c.alerts = false; c.modelID = '';
    if (action === 'next') {
      const count = c.rows.every(row => row.consent) ? pendingTools(c).length : c.rows.length;
      c.page = (c.page + 1) % Math.max(1, Math.ceil(count / PAGE_SIZE));
    }
  } else if (COCKPIT_RANGES.includes(action as CockpitRange)) {
    const range = action as CockpitRange;
    c.tapeBaseRange = null;
    c.range = range;
    if (c.tapeOffset > tapeSpan(range)) resetTape(c);
    else armTapeReturn(c);
    if (c.root.dataset.tourStep === undefined) c.actions.action('rangeSelect', range);
    c.preview = null;
  } else if (/^page[0-3]$/.test(action)) {
    if (c.screenPage === 3 && action === 'page3') c.pages.models.onReselect();
      else c.pages.models.onLeave();
    c.screenPage = Number(action.slice(-1));
    resetTape(c); c.preview = null; c.more = false; c.alerts = false;
  } else if (action === 'alerts') {
    if (c.alerts && c.openedAlertIDs?.length) c.actions.acknowledgeUnread(c.openedAlertIDs);
    c.alerts = !c.alerts; c.preview = null; c.more = false;
  }
  else if (action === 'dial') c.preview = null;
  else if (action === 'reminder-retry' && c.alerts) c.actions.action('retryReadings');
  else if (action === 'reminder-settings' && c.alerts) c.actions.action('openSettingsSubscriptions');
  else if (action === 'subscriptions') {
    const first = !c.glance && !c.rows.length && c.scope === 'all' ? pendingTools(c)[0] : undefined;
    const tool = consentTool(c)?.id ?? selected?.row.id ?? first?.id;
    if (tool && c.detected.some(item => item.id === tool && item.detected)) c.actions.action('openSettingsRow', tool);
    else c.actions.action('openSettingsSubscriptions');
  }
  else if (action.startsWith('consent-settings:')) {
    const id = action.slice('consent-settings:'.length);
    if (!c.glance && c.scope === 'all' && pendingTools(c).some(tool => tool.id === id)) c.actions.action('openSettingsRow', id);
  }
  else if (action.startsWith('consent-review:')) {
    const id = action.slice('consent-review:'.length);
    if (!pendingTools(c).some(tool => tool.id === id)) return;
    if (c.managedSubscriptions) { c.actions.action('openSettingsRow', id); return; }
    c.scope = 'consent:' + id;
    resetTape(c); c.preview = null; c.more = false; c.alerts = false; c.modelID = '';
  }
  else if (action === 'consent-to-deck' && c.glance) {
    const tool = consentTool(c);
    if (tool && tool.id === button?.dataset.tool) c.actions.action('glanceConsent', tool.id);
  }
  else if (action === 'consent' && !c.glance) {
    const tool = consentTool(c);
    const sources = button?.dataset.sources;
    if (tool && tool.id === button?.dataset.tool && sources && sources === consentSources(c, tool.id).join(',')) {
      c.actions.action('deckConsent', tool.id, sources.split(','));
    }
  }
  else if (action === 'permission') c.actions.action('openReaderPermissions');
  else if (action === 'tape-now') resetTape(c);
  else if (action === 'quota-gap' && button) {
    const row = c.rows.find(item => item.id === button.dataset.gapRow);
    const window = row?.windows.find(item => item.wire.id === button.dataset.gapWindow);
    if (!row || !window || gapStart(window, row, c.model?.now ?? Date.now()) === null || c.screenPage !== 0) return;
    c.gap = c.gap?.row === row.id && c.gap.window === window.wire.id ? null : { row: row.id, window: window.wire.id };
    c.alerts = false; c.preview = null; c.more = false;
  }
  else if (action === 'update' && c.appearance.teCanUpdate) c.actions.action('teCheckUpdates');
  else if (action === 'retry' && selected) c.actions.action('refreshMember', selected.id);
  else if (action === 'model3' && c.models.length > 3) {
    c.more = c.screenPage !== 3 || !c.more;
    if (c.screenPage !== 3) c.pages.models.onLeave();
    c.screenPage = 3; c.preview = null; c.alerts = false; resetTape(c);
  }
  else if (/^model[0-2]$/.test(action) || action.startsWith('extra:')) {
    const entry = c.models[action.startsWith('extra:') ? 3 + Number(action.slice(6)) : Number(action.slice(5))];
    if (entry) { c.modelID = entry.model.id; c.more = false; c.preview = null; }
  }
  const before = snapshotGlass(c, action === 'next');
  c.refresh();
  if ((previousPage === 1 || c.screenPage === 1) && (c.screenPage !== previousPage || c.range !== previousRange)) {
    c.root.dispatchEvent(new Event('cockpit-deadline'));
  }
  if (!c.glance && (action === 'next' || ((previousPage !== 0 || c.screenPage !== 0) &&
    (c.screenPage !== previousPage || c.range !== previousRange || c.scope !== previousScope || c.pages.models.wireframe !== previousWireframe) &&
    c.screen.dataset.consent !== 'true'))) wipePage(c, before, action === 'next');
  if (action === 'alerts' && !c.alerts) {
    focusElement(c, c.get('te-alert'));
  } else if (action.startsWith('consent-review:')) {
    focusElement(c, c.lower.querySelector<HTMLElement>('[data-role=consent-title]'));
  } else if (dismissed) {
    const link = '[data-act="consent-review:' + CSS.escape(dismissed.id) + '"]';
    focusElement(c, c.top.querySelector<HTMLElement>(link) ?? c.get('te-all'));
  }
}

export function pressKey(c: TE, button: HTMLButtonElement) {
  if (c.hardware || !button.classList.contains('te-key') || button.disabled) return;
  c.keyClick.play(c.appearance.teKeySounds === true);
  const press = c.keyPress.get(button);
  press?.timer?.cancel();
  c.keyPress.set(button, { start: performance.now() });
  button.dataset.down = 'true';
}

export function releaseKey(c: TE, button: HTMLButtonElement) {
  const press = c.keyPress.get(button);
  if (!press || press.timer) return;
  press.timer = after(c, button, Math.max(0, 80 - (performance.now() - press.start)), () => {
    button.dataset.down = 'false'; c.keyPress.delete(button);
  });
}

function lcdRowKey(c: TE, target: Element): HTMLButtonElement | undefined {
  if (target.closest('button, a, input, select, textarea, [data-act]')) return;
  const slot = target.closest<HTMLElement>('[data-lcd-key]')?.dataset.lcdKey;
  if (slot !== undefined) return c.subKeys[Number(slot)];
}

/** What a key means to the machine, from the page's own keydown or from the native shell. `target` is what has the focus. */
export type TEKey = Pick<KeyboardEvent, 'key' | 'metaKey' | 'altKey' | 'ctrlKey' | 'shiftKey' | 'repeat' | 'target' | 'preventDefault'>;

export function keyInput(c: TE, event: TEKey, target: Element) {
  if (event.metaKey) {
    if (c.glance && event.key === 'Enter') { event.preventDefault(); c.act('expand'); return; }
    if (c.glance) {
      if (event.key.toLowerCase() === 'w') { event.preventDefault(); c.actions.action('glanceDismiss'); }
      return;
    }
    if (event.key.toLowerCase() === 'w') { event.preventDefault(); c.act('close'); }
    else if (/^[1-4]$/.test(event.key)) {
      const button = c.buttons('te-page-key')[Number(event.key) - 1];
      event.preventDefault();
      if (button.disabled) return;
      pressKey(c, button); releaseKey(c, button); c.act(button.dataset.act!, button);
    }
    return;
  }
  const key = event.key.toLowerCase();
  if (target.closest('[data-role=quota-home-window-scroll]') &&
    ['arrowup', 'arrowdown', 'pageup', 'pagedown', 'home', 'end'].includes(key)) return;
  if ((key === 'enter' || key === 'l' || c.glance && /^[1-4]$/.test(key)) && event.repeat) { event.preventDefault(); return; }
  const actionsByKey: Record<string, string> = c.glance ? { '0': 'all', '1': '0', '2': '1', '3': '2', '4': '3', l: 'alerts' } :
    { '0': 'all', '1': '0', '2': '1', '3': '2', '4': '3', t: nextCockpitRange(c.range), l: 'alerts', q: 'model0', w: 'model1', e: 'model2' };
  if (key === 'escape') {
    if (c.preview) c.preview = null;
    else if (c.gap) c.gap = null;
    else if (c.alerts) c.alerts = false;
    else if (c.tapeOffset || c.tapeHover !== null) resetTape(c);
    else if (c.scope.startsWith('consent:')) { c.act('all'); event.preventDefault(); return; }
    else if (c.more) c.more = false;
    else { if (c.glance) { c.actions.action('glanceEscape'); event.preventDefault(); } return; }
    c.refresh();
  } else if (key === 'enter' && !(target instanceof HTMLButtonElement)) {
    if (c.preview) c.act('dial');
    else {
      const primary = c.lower.querySelector<HTMLButtonElement>(c.alerts ? '.te-reminder-action' : '[data-primary]');
      if (!primary?.dataset.act) return;
      if (!c.alerts && c.screen.dataset.consent === 'true' &&
        primary.dataset.act !== 'subscriptions' && !primary.dataset.act.startsWith('consent-settings:')) return;
      c.act(primary.dataset.act);
    }
  } else if (target.closest('[data-role=te-dial],[data-role=te-detent-key]') &&
      ['arrowleft', 'arrowright', 'arrowup', 'arrowdown', 'home', 'end'].includes(key)) {
    const now = performance.now();
    if (!c.holdingDial && (!event.repeat || now - (c.lastDialKey ?? -Infinity) >= 125)) {
      c.lastDialKey = now;
      if (key === 'home' || key === 'end') {
        const model = dialModel(c);
        const effort = model?.ladder?.efforts.at(key === 'home' ? 0 : -1);
        if (effort) previewEffort(c, model, effort);
      } else stepDial(c, key === 'arrowright' || key === 'arrowup' ? 1 : -1);
    }
  } else if ((key === 'arrowleft' || key === 'arrowright') && target.closest('[data-role=te-range-key]')) {
    const index = COCKPIT_RANGES.indexOf(c.range) + (key === 'arrowright' ? 1 : -1);
    const range = COCKPIT_RANGES[index];
    if (range) { c.act(range); focusElement(c, c.buttons('te-range-key')[index]); }
  } else if (key === 'arrowleft' || key === 'arrowright') {
    if (c.glance) return;
    const direction = key === 'arrowright' ? 1 : -1;
    if (target.closest('[data-role=quota-tape]')) {
      if (direction > 0 && event.shiftKey && c.tapeOffset === tapeSpan(c.range)) {
        if (!event.repeat && widenTape(c)) scrub(c, c.tapeOffset);
      } else scrub(c, c.tapeOffset + direction * tapeStep(c.range) * (event.shiftKey ? 4 : 1));
    } else if (target === document.body || target === c.root) stepDial(c, direction);
    else return;
  }
  else if (event.altKey && key === 'arrowdown') c.act('next');
  else if (key === 'arrowdown' || key === 'arrowup') {
    if (c.glance) {
      if (!c.alerts && !c.scope.startsWith('consent:')) {
        const rows = glanceRows(c);
        const index = rows.indexOf(document.activeElement as HTMLButtonElement);
        const next = index < 0 ? (key === 'arrowdown' ? 0 : rows.length - 1) :
          Math.max(0, Math.min(rows.length - 1, index + (key === 'arrowdown' ? 1 : -1)));
        rows[next]?.focus({ preventScroll: true });
      }
      event.preventDefault();
      return;
    }
    if (c.screenPage === 0 && c.scope === 'all' && !c.alerts && c.top.querySelector('[data-lcd-key]')) {
      const keys = c.subKeys.filter(button => !button.disabled);
      const index = keys.indexOf(target as HTMLButtonElement);
      const next = index < 0 ? 0 : Math.max(0, Math.min(keys.length - 1, index + (key === 'arrowdown' ? 1 : -1)));
      focusElement(c, keys[next]);
      event.preventDefault();
      return;
    }
    const position = c.rows.every(row => row.consent) ? pendingTools(c).findIndex(tool => 'consent:' + tool.id === c.scope) :
      c.rows.findIndex(row => row.id === c.scope);
    const index = position < 0 ? -1 : position - c.page * PAGE_SIZE;
    select(c, Math.max(0, Math.min(PAGE_SIZE - 1, index + (key === 'arrowdown' ? 1 : -1))));
  } else if (actionsByKey[key]) {
    const action = actionsByKey[key];
    const button = c.root.querySelector<HTMLButtonElement>(`.te-key[data-act="${action}"]`);
    if (button) { pressKey(c, button); releaseKey(c, button); }
    c.act(action);
  }
  else return;
  event.preventDefault();
}

export function lockedKeyReason(c: TE, button: HTMLButtonElement): string {
  if (!button.disabled) return '';
  const words = teHardwareWords[c.appearance.locale];
  return button.dataset.role === 'te-next' ? words.onePage : button.dataset.role === 'te-subscription' ? words.emptySlot : '';
}

export function showLockedKeyHint(c: TE, button: HTMLButtonElement) {
  const reason = lockedKeyReason(c, button);
  if (!reason || !c.active || c.glance || c.root.dataset.tourStep !== undefined) return;
  window.clearTimeout(c.lockHintTimer);
  c.lockHint = reason;
  c.lockHintTimer = window.setTimeout(() => { c.lockHint = ''; c.refresh(); }, 3000);
  c.refresh();
}

export function wireInput(c: TE) {
  // The shared focus-ring CSS uses keyboard modality so pointer and host-driven focus stay quiet.
  const clearKeyboardNavigation = () => { delete c.root.dataset.kbdNav; };
  const { signal } = c.abort;
  c.root.addEventListener('pointerdown', clearKeyboardNavigation, { capture: true, signal });
  c.root.addEventListener('focusout', event => {
    if (!(event.relatedTarget instanceof Node) || !c.root.contains(event.relatedTarget)) clearKeyboardNavigation();
  }, { signal });
  window.addEventListener('focus', clearKeyboardNavigation, { signal });
  window.addEventListener('blur', clearKeyboardNavigation, { signal });
  document.addEventListener('visibilitychange', clearKeyboardNavigation, { signal });
  signal.addEventListener('abort', clearKeyboardNavigation, { once: true });
  let pointedKey: HTMLButtonElement | undefined;
  let hoverTimer: number | undefined;
  const stopHover = () => { window.clearTimeout(hoverTimer); pointedKey = undefined; };
  // Disabled buttons may swallow pointer events in WebKit. The Deck receives them through the chassis.
  const keyAt = (event: PointerEvent) => {
    if (c.glance || c.root.dataset.hardware === 'native' || !(event.target instanceof Node) || !c.root.contains(event.target)) return;
    return [c.get<HTMLButtonElement>('te-next'), ...c.subKeys].find(key => {
      if (!key.disabled) return false;
      const { left, right, top, bottom } = key.getBoundingClientRect();
      return event.clientX >= left && event.clientX < right && event.clientY >= top && event.clientY < bottom;
    });
  };
  document.addEventListener('pointermove', event => {
    const key = keyAt(event);
    if (key === pointedKey) return;
    stopHover();
    if (event.pointerType === 'touch' || !key || !c.root.contains(key) || !lockedKeyReason(c, key)) return;
    pointedKey = key;
    hoverTimer = window.setTimeout(() => showLockedKeyHint(c, key), 350);
  }, { capture: true, signal });
  document.addEventListener('pointerdown', event => {
    const key = keyAt(event);
    if (event.button !== 0 || !key) return;
    event.stopPropagation();
    stopHover();
    showLockedKeyHint(c, key);
  }, { capture: true, signal });
  c.root.addEventListener('pointerleave', stopHover, { signal });
  window.addEventListener('blur', stopHover, { signal });
  signal.addEventListener('abort', () => {
    stopHover();
    window.clearTimeout(c.lockHintTimer);
  }, { once: true });
  for (const type of ['contextmenu', 'dragstart']) {
    c.root.addEventListener(type, event => event.preventDefault(), { signal });
  }
  c.root.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>('[data-act]') ?? lcdRowKey(c, event.target);
    if (button?.disabled || !button?.dataset.act) return;
    // D24 handles pointer selection on down. Keep the button's keyboard and AT click path.
    if (activatesOnPress(button) && event.detail !== 0) return;
    if (!c.keyPress.has(button)) { pressKey(c, button); releaseKey(c, button); }
    if (button.dataset.act === 'tape-note') {
      c.noteTimer?.cancel(); c.note = button.dataset.tip ?? '';
      c.noteTimer = after(c, c.screen, 6000, () => { c.note = ''; c.refresh(); });
      c.refresh();
    } else c.act(button.dataset.act, button);
  }, { signal: c.abort.signal });
  const dial = c.get<HTMLButtonElement>('te-dial');
  const canTurn = () => c.active && !dial.disabled && c.tour.allows(dial);
  if (!c.glance) wireKnobHint(c, dial, canTurn);
  let spaceHold: number | undefined;
  let spaceSubject: string | undefined;
  const endSpaceHold = () => {
    window.clearTimeout(spaceHold);
    spaceSubject = undefined;
    if (c.holdingDial) { c.holdingDial = false; c.refresh(); }
  };
  document.addEventListener('keydown', event => {
    const target = event.target;
    if (!c.active || !event.isTrusted || event.ctrlKey ||
      !(target instanceof Element) || (target !== document.body && !c.root.contains(target))) return;
    if (!event.metaKey && !event.altKey && navigationKeys.has(event.key)) c.root.dataset.kbdNav = '';
    if (event.key === 'Tab') return;
    if (event.key === 'Escape' && spaceSubject !== undefined) {
      endSpaceHold();
      event.preventDefault();
      return;
    }
    if (target === dial && !event.metaKey && !event.altKey && canTurn()) {
      const key = dialModel(c);
      if (event.key === ' ') {
        event.preventDefault();
        if (event.repeat || drag) return;
        spaceSubject = subject();
        spaceHold = window.setTimeout(() => {
          if (spaceSubject === subject() && canTurn() && c.preview) {
            c.holdingDial = true;
            c.refresh();
          }
        }, 260);
        return;
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        if (spaceSubject !== undefined || drag) return;
        const levels = key?.ladder?.efforts ?? [];
        const effort = event.key === 'Home' ? levels[0] : levels[levels.length - 1];
        if (effort) previewEffort(c, key, effort);
        return;
      }
      if (spaceSubject !== undefined && navigationKeys.has(event.key) && event.key.startsWith('Arrow')) {
        event.preventDefault();
        return;
      }
    }
    keyInput(c, event, target);
  }, { signal });
  dial.addEventListener('keyup', event => {
    if (event.key !== ' ' || spaceSubject === undefined) return;
    event.preventDefault();
    const shortPress = !c.holdingDial && spaceSubject === subject() && canTurn();
    endSpaceHold();
    if (shortPress) c.act('dial');
  }, { signal });
  dial.addEventListener('blur', () => { if (spaceSubject !== undefined) endSpaceHold(); }, { signal });
  signal.addEventListener('abort', () => window.clearTimeout(spaceHold), { once: true });
  // D24 bindKnob dampens the trackpad inertia tail before it advances the next detent.
  let accumulated = 0, lastWheel = -Infinity, lastStep = -Infinity, gestureSteps = 0;
  dial.addEventListener('wheel', event => {
    if (!canTurn() || !event.isTrusted || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    event.preventDefault();
    if (spaceSubject !== undefined || drag) return;
    const now = performance.now();
    let delta = event.deltaY;
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16;
    if (now - lastWheel > 150) { accumulated = 0; gestureSteps = 0; }
    lastWheel = now;
    if (Math.abs(delta) < 2) return;
    accumulated += delta;
    if (Math.abs(accumulated) >= (gestureSteps ? 140 : 40) && now - lastStep > 220) {
      stepDial(c, accumulated < 0 ? 1 : -1);
      accumulated = 0; lastStep = now; gestureSteps += 1;
    }
  }, { passive: false, signal: c.abort.signal });
  let drag: { pointer: number; x: number; y: number; centerX: number; centerY: number; scale: number;
    initial: number; model: string; subject: string; moved: boolean; hold?: number;
    rim: boolean; lastX: number; lastY: number; frozen: boolean; detent: number; travel: number } | null = null;
  /** What the knob turns: the page has moved on when this differs from where the drag began. */
  const subject = () => {
    const key = dialModel(c);
    return JSON.stringify([c.scope, c.modelID, key?.current, key?.base, key?.ladder?.efforts]);
  };
  const refreshed = c.refresh;
  c.refresh = () => {
    refreshed();
    if (drag && drag.subject !== subject()) release();
    if (spaceSubject !== undefined && spaceSubject !== subject()) endSpaceHold();
  };
  const release = () => {
    window.clearTimeout(drag?.hold);
    drag = null;
    if (c.holdingDial) { c.holdingDial = false; c.refresh(); }
  };
  const cancelDrag = () => {
    const pointer = drag?.pointer;
    release();
    if (pointer !== undefined && dial.hasPointerCapture(pointer)) dial.releasePointerCapture(pointer);
  };
  c.endKnobDrag = () => {
    cancelDrag();
    if (spaceSubject !== undefined) endSpaceHold();
  };
  signal.addEventListener('abort', cancelDrag, { once: true });
  dial.addEventListener('pointerdown', event => {
    const key = dialModel(c);
    if (!canTurn() || !event.isTrusted || event.button !== 0 || !key?.ladder || drag || spaceSubject !== undefined) return;
    const rect = dial.getBoundingClientRect();
    const initial = Math.max(0, key.ladder.efforts.indexOf(c.preview ?? key.base ?? 'high'));
    event.stopPropagation();
    event.preventDefault();
    const centerX = rect.x + rect.width / 2, centerY = rect.y + rect.height / 2;
    const scale = rect.width / dial.offsetWidth || 1;
    const x = event.clientX - centerX, y = event.clientY - centerY;
    drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, centerX, centerY, scale,
      initial, model: c.modelID, subject: subject(), moved: false, rim: Math.hypot(x, y) >= 12 * scale,
      lastX: x, lastY: y, frozen: false, detent: initial, travel: initial };
    dial.setPointerCapture(event.pointerId);
    // This is input timing. An empty animation can stall while WebKit has nothing to redraw.
    if (c.preview) drag.hold = window.setTimeout(() => {
      if (signal.aborted || !drag || drag.moved || !canTurn() || drag.subject !== subject()) return;
      c.holdingDial = true;
      c.refresh();
    }, 260);
  }, { signal: c.abort.signal });
  dial.addEventListener('pointermove', event => {
    if (!drag || !event.isTrusted || event.pointerId !== drag.pointer || c.holdingDial ||
        !canTurn() || drag.model !== c.modelID || drag.subject !== subject()) return;
    const dx = (event.clientX - drag.x) / drag.scale, dy = (event.clientY - drag.y) / drag.scale;
    if (!drag.moved && Math.hypot(dx, dy) <= 4) return;
    drag.moved = true;
    window.clearTimeout(drag.hold);
    const key = dialModel(c);
    const levels = key?.ladder?.efforts ?? [];
    if (drag.rim) {
      const x = event.clientX - drag.centerX, y = event.clientY - drag.centerY;
      const { lastX, lastY } = drag;
      drag.lastX = x; drag.lastY = y;
      const moveX = x - lastX, moveY = y - lastY;
      const lengthSquared = moveX * moveX + moveY * moveY;
      if (!lengthSquared) return;
      // As in the prototype, a chord through the centre re-bases the grip instead of adding half a turn.
      const closest = Math.max(0, Math.min(1, -(lastX * moveX + lastY * moveY) / lengthSquared));
      if (drag.frozen || Math.hypot(lastX + closest * moveX, lastY + closest * moveY) <= 6 * drag.scale) {
        drag.frozen = Math.hypot(x, y) < 10 * drag.scale;
        return;
      }
      const delta = (Math.atan2(x, -y) - Math.atan2(lastX, -lastY) + 3 * Math.PI) % (2 * Math.PI) - Math.PI;
      drag.travel = Math.min(levels.length - 1, Math.max(0, drag.travel + delta / (Math.PI / 3)));
      while (drag.travel - drag.detent >= 0.56) drag.detent++;
      while (drag.detent - drag.travel >= 0.56) drag.detent--;
    } else {
      drag.detent = Math.min(levels.length - 1, Math.max(0, drag.initial + Math.round((dx - dy) / 26)));
    }
    const next = levels[drag.detent];
    if (next) previewEffort(c, key, next);
  }, { signal: c.abort.signal });
  window.addEventListener('pointerup', event => {
    if (!drag || !event.isTrusted || event.pointerId !== drag.pointer) return;
    const { centerX, centerY, scale, model, moved } = drag, stale = drag.subject !== subject();
    const held = c.holdingDial;
    release();
    if (held || moved || !canTurn() || model !== c.modelID || stale) return;
    const x = (event.clientX - centerX) / scale, y = (event.clientY - centerY) / scale;
    if (Math.hypot(x, y) < 11) c.act('dial');
    else stepDial(c, x - y > 0 ? 1 : -1);
  }, { capture: true, signal: c.abort.signal });
  dial.addEventListener('lostpointercapture', release, { signal: c.abort.signal });
  dial.addEventListener('pointercancel', release, { signal: c.abort.signal });
  dial.addEventListener('click', event => {
    // Pointer release handles the cap geometry. Keyboard activation still returns to the effort it turns from.
    if (event.detail > 0) event.stopPropagation();
  }, { signal: c.abort.signal });
  // A trusted button click commits only when the press and release share the target.
  for (const tier of c.buttons('te-detent-key')) {
    tier.addEventListener('click', event => {
      if (!canTurn() || drag || spaceSubject !== undefined) event.stopPropagation();
    }, { signal });
  }
  return () => {
    const pointer = drag?.pointer;
    c.holdingDial = false;
    window.clearTimeout(spaceHold);
    spaceSubject = undefined;
    release();
    if (pointer !== undefined && dial.hasPointerCapture(pointer)) dial.releasePointerCapture(pointer);
  };
}

const activatesOnPress = (button: HTMLButtonElement) =>
  ['te-range-key', 'te-page-key', 'te-next', 'te-alert'].includes(button.dataset.role ?? '');

export function wireKeyPress(c: TE) {
  c.root.addEventListener('pointerdown', event => {
    if (!event.isTrusted || event.button !== 0 || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>('button.te-key') ?? lcdRowKey(c, event.target);
    if (!button || button.disabled) return;
    pressKey(c, button);
    if (activatesOnPress(button)) c.act(button.dataset.act!, button);
  }, { signal: c.abort.signal });
  for (const type of ['pointerup', 'pointercancel']) {
    window.addEventListener(type, () => c.root.querySelectorAll<HTMLButtonElement>('button[data-down=true]').forEach(button => releaseKey(c, button)), { signal: c.abort.signal });
  }
}

function wireKnobHint(c: TE, dial: HTMLButtonElement, canTurn: () => boolean) {
  const hint = document.createElement('span');
  hint.dataset.role = 'te-knob-hint';
  hint.setAttribute('aria-hidden', 'true');
  const { signal } = c.abort;
  const tiers = c.buttons('te-detent-key');
  const targets = [dial, ...tiers];
  const names = { en: ['Low', 'Medium', 'High', 'XHigh', 'Max'], 'zh-CN': ['低', '中', '高', '超高', '最高'] };
  let timer: number | undefined;
  let fade: Animation | undefined;
  let learned = false;
  let showing = false;
  let context = '';
  const dismiss = () => {
    window.clearTimeout(timer);
    fade?.cancel();
    showing = false;
    hint.remove();
  };
  c.dismissKnobHint = dismiss;

  const line = () => canTurn() && c.root.dataset.tourStep === undefined && !c.hardware && !c.preview && !c.holdingDial && !c.tapeOffset &&
    !c.alerts && !c.more && !c.note && c.lower.querySelector<HTMLElement>(
      '.te-quota-conclusion, .te-usage-chart > h2, .te-where-projects > h2, .te-compare-head');
  const text = (target: HTMLButtonElement) => {
    const locale = c.appearance.locale;
    const english = locale === 'en';
    if (target === dial) {
      if (c.preview) return english ? 'Hold to see current, release to compare · Click to return' : '按住看当前，松开继续比较 · 点一下回当前';
      if (learned) return english ? 'Turn the edge or scroll to try a tier' : '沿边转或滚动试档';
      return english ? 'Turn the edge or drag the center vertically. Click a tier to jump.' : '沿边转，中心上下拖 · 点档位可直跳';
    }
    const key = dialModel(c);
    const current = target.dataset.act === 'effort:' + key?.current;
    const recommended = target.dataset.act === 'effort:' + key?.model.recommended;
    return [target.getAttribute('aria-label'), names[locale][tiers.indexOf(target)],
      recommended ? (english ? '★ recommended' : '★ 推荐') : '',
      current ? (english ? 'current (click to return)' : '当前（点一下回到当前）')
        : (english ? 'click to preview' : '点一下预演')].filter(Boolean).join(' · ');
  };
  const place = (heading: HTMLElement) => {
    // Keep right-aligned totals and notes in place, even if the hint must truncate.
    if (hint.parentElement !== heading) heading.append(hint);
    const right = heading.classList.contains('te-run-out-conclusion') ? null : heading.querySelector('small');
    hint.style.right = right ? (heading.offsetWidth - right.offsetLeft + 5) + 'px' : '0';
    hint.style.top = (7 - heading.offsetTop) + 'px';
  };
  c.syncKnobHint = () => {
    if (c.hardware) return;
    learned ||= c.preview !== null;
    for (const target of targets) {
      if (target.disabled) target.removeAttribute('aria-description');
      else target.setAttribute('aria-description', text(target));
    }
    const key = dialModel(c);
    const next = JSON.stringify([c.scope, c.screenPage, c.range, c.appearance.locale, key?.model.id,
      key?.current, key?.model.recommended, key?.ladder?.efforts]);
    const heading = line();
    if (!heading || next !== context) dismiss();
    else if (showing) place(heading);
    context = next;
  };

  for (const target of targets) {
    target.addEventListener('pointerenter', event => {
      if (event.pointerType !== 'mouse' || event.buttons || target.disabled || !line()) return;
      dismiss();
      timer = window.setTimeout(() => {
        const heading = line();
        if (!heading || target.disabled || !target.matches(':hover')) return;
        showing = true;
        hint.textContent = text(target);
        place(heading);
        if (c.root.dataset.reduceMotion !== 'true') {
          fade = hint.animate([
            { opacity: 0 }, { opacity: 1, offset: 0.03 },
            { opacity: 1, offset: 0.97 }, { opacity: 0 },
          ], { duration: 3000, fill: 'forwards' });
        }
        timer = window.setTimeout(dismiss, 3000);
      }, 350);
    }, { signal });
    target.addEventListener('pointerleave', dismiss, { signal });
  }
  for (const event of ['pointerdown', 'keydown', 'wheel']) c.root.addEventListener(event, dismiss, { capture: true, signal });
  window.addEventListener('blur', dismiss, { signal });
  signal.addEventListener('abort', dismiss, { once: true });
}
