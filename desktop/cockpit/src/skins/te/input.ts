// SPDX-License-Identifier: MIT
import { teParams } from '../../../generated/te-params.js';
import { dialAngle, ladderAngles, scaleAngle } from './controls.js';
import { COCKPIT_RANGES, INITIAL_RANGE, nextCockpitRange } from '../../range.js';
import type { CockpitRange } from '../../range.js';
import { pagesFor } from '../../display/pages.js';
import { teHardwareWords } from '../../strings/te/hardware.js';
import { teModelWords } from '../../strings/te/models.js';
import { consentSources, consentTool, pendingTools } from './overlays/consent.js';
import { PAGE_SIZE, type ModelKey } from './quota.js';
import { gapStart } from '../../display/quota-preview.js';
import { snapshotGlass, wipePage } from './page-wipe.js';
import { keepsCurrentPreview, moveForm } from './screen.js';
import { after, focusElement } from './state.js';
import { scrollWhere } from './where.js';
import { launchShown } from './launch-display.js';
import { chartControl, clearNavigation, followRow, restoreRowPosition, rowKey, visibleRows, wireRows } from './navigation.js';
import type { ShellState } from '../../bridge.js';
import type { TE } from './state.js';
import { keepTape, moveToEvent, pickRange, resetTape, stepTape } from './tape-input.js';
import { tapeStep, type TapeNote } from './tape.js';

const knob = teParams.knobAddendum.values;
type KnobPoint = { x: number; y: number };
const radius = ({ x, y }: KnobPoint) => Math.hypot(x, y);
const bearing = ({ x, y }: KnobPoint) => Math.atan2(x, -y) * 180 / Math.PI;
const rotation = (angle: number) => `rotate(${angle}deg)`;

function crossesKnobCentre(from: KnobPoint, to: KnobPoint) {
  const dx = to.x - from.x, dy = to.y - from.y;
  const lengthSquared = dx * dx + dy * dy;
  const fraction = lengthSquared ? Math.max(0, Math.min(1, -(from.x * dx + from.y * dy) / lengthSquared)) : 0;
  return Math.hypot(from.x + fraction * dx, from.y + fraction * dy) <= knob.centreFreezePt;
}

const navigationKeys = new Set(['Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', ' ', 'Enter']);

// Keep an empty batch while the Deck closes so repaints cannot capture later arrivals.
function acknowledgeAlerts(c: TE) {
  if (!c.alerts) return;
  if (c.openedAlertIDs?.length) c.heldAlertIDs = c.openedAlertIDs;
  c.openedAlertIDs = [];
  if (c.active) reportAlerts(c);
}

/** Sends the held batch once. The bridge and the host refuse it from a Deck that is not key, so it waits for that. */
export function reportAlerts(c: TE) {
  const ids = c.heldAlertIDs;
  c.heldAlertIDs = null;
  if (!ids) return;
  const records = ids.filter(id => id.length === 32);
  if (records.length) c.actions.acknowledgeUnread(records);
  const offer = c.appearance.teUpdateReminder;
  if (offer && !c.appearance.teUpdateRead && ids.includes(offer)) c.actions.action('teAcknowledgeUpdate', offer);
}

/** The user's own press ends the list: its opening batch is read. */
export function closeAlerts(c: TE) {
  acknowledgeAlerts(c);
  c.alerts = c.alertsLeaving = false;
  c.openedAlertIDs = null;
}

/** A clear ends the list: nothing is read, and a batch still waiting is forgotten. */
export function dropAlerts(c: TE) {
  c.alerts = c.alertsLeaving = false;
  c.openedAlertIDs = c.heldAlertIDs = null;
}

export function select(c: TE, index: number) {
  // Every scope change ends a held knob gesture first, whichever key or action asked for it.
  c.endKnobDrag?.();
  const position = c.page * PAGE_SIZE + index;
  if (c.root.dataset.tourStep !== undefined && c.rows[position]?.consent) return;
  if (c.rows.every(row => row.consent)) {
    const tool = pendingTools(c)[position];
    if (tool) c.act('consent-disclosure:' + tool.id);
    return;
  }
  const row = c.rows[position];
  if (!row) return;
  if (row.consent) { c.act('consent-review:' + row.row.id); return; }
  c.scope = row.id;
  if (c.root.dataset.tourStep === undefined) c.actions.action('scopeSelect', c.scope);
  c.keyComparison = false;
  c.preview = null; c.more = false; closeAlerts(c); resetTape(c);
  c.refresh();
}
export const dialModel = (c: TE) => c.models.find(entry => entry.model.id === c.modelID);

function previewEffort(c: TE, key: ModelKey | undefined, effort: string, knob = true) {
  if (!key?.ladder?.efforts.includes(effort) || effort === (c.preview ?? key.base)) return;
  if (c.tapeDrag) return;
  if (knob && c.active && !c.knobLearned && !c.appearance.teKnobLearned && !c.root.hasAttribute('data-tour-step')) {
    c.knobLearned = true;
    c.actions.action('teLearnKnob');
  }
  c.entryUntil = 0;
  c.clearModelComparison?.();
  if (c.tapeOffset) resetTape(c, true);
  // The native knob gives its own haptic.
  if (!c.hardware && !c.appearance.reduceMotion && (c.appearance.teMotionOff || !c.reduced.matches)) c.actions.action('deckDetent');
  c.preview = effort === key.base && !keepsCurrentPreview(c, key) ? null : effort;
  // A wheel turn does not move browser focus. Keep Enter on the knob or its keyboard detent.
  if (c.preview && !c.hardware && !document.activeElement?.closest('[data-role=te-detent-key]')) {
    focusElement(c, c.get('te-dial'));
  }
  closeAlerts(c); c.more = false;
  c.refresh();
}

export function stepDial(c: TE, step: number) {
  const key = dialModel(c);
  if (!key?.ladder || launchShown(c)) return;
  const levels = key.ladder.efforts;
  const current = levels.indexOf(c.preview ?? key.base ?? 'high');
  const next = levels[Math.min(levels.length - 1, Math.max(0, current + step))];
  if (next) previewEffort(c, key, next);
}
export function inputOwner(c: TE) {
  if (c.root.hasAttribute('data-keyboard-help-open')) return 'help';
  if (c.root.hasAttribute('data-tour-step')) return 'tour';
  if (c.alerts) return 'alerts';
}

export function allowsAction(c: TE, action: string | undefined, button?: HTMLElement | SVGElement) {
  const owner = inputOwner(c);
  // The native Close key accepts first mouse even while another app is active.
  if (!c.active) return !!c.hardware && action === 'close' && !owner;
  if (owner === 'tour') {
    // A knob detent and a level on the chart share an action: without a pressed control, the button is the one meant.
    const named = action ? '[data-act="' + CSS.escape(action) + '"]' : '';
    const target = button ?? (action ? c.root.querySelector('button' + named) ?? c.root.querySelector(named) : null);
    return !!target && c.tour.allows(target);
  }
  return !owner || owner === 'alerts' &&
    (action === 'member' || action === 'read-update' ||
      action === 'alerts' || action === 'close' || action === 'reminder-retry' || action === 'reminder-settings' ||
      action !== undefined &&
        (/^(?:[0-3]|all|next|page[0-3]|model[0-3]|quota-gap|chart-more|chart-model:\d+)$/.test(action) ||
          action.startsWith('consent-review:') || action.startsWith('consent-disclosure:')));
}

/** #4225: A new named selection or Glance +N opens Quota. A plain open keeps the last page. */
export function applyShellSelection(c: TE, value: ShellState, resetDial: () => void) {
  const nextRange = value.range ?? INITIAL_RANGE;
  const revision = value.scopeRevision ?? 0;
  const newSelection = revision !== c.hostScopeRevision;
  const changed = newSelection || value.scope !== c.hostScope;
  if (changed) c.glanceOffset = value.glanceOffset;
  if (c.root.dataset.tourStep === undefined) {
    const nextScope = !changed && c.scope.startsWith('consent:') ? c.scope : value.scope;
    if (nextScope !== c.scope) c.gap = null;
    // The tape and monthly quotas can temporarily widen the host's range (D875, #2607).
    const chosen = nextRange !== (c.monthRange?.home ?? c.tapeHome ?? c.range);
    const toQuota = newSelection && (value.scope !== 'all' || value.glanceOffset !== undefined) &&
      (c.screenPage !== 0 || c.alerts);
    if (nextScope !== c.scope || chosen || toQuota) {
      c.navigation = undefined;
      c.keyComparison = false;
      resetDial();
      c.preview = null;
    }
    if (toQuota) {
      c.pages.models.onLeave();
      c.screenPage = 0;
      closeAlerts(c);
      c.more = false;
      resetTape(c);
      c.clearModelComparison?.();
    }
    if (chosen) pickRange(c, nextRange);
    c.scope = nextScope;
  }
  c.hostScope = value.scope;
  c.hostScopeRevision = revision;
}

/** A host disclosure opens over the current page, even when a key would open Settings. */
export function openHostDisclosure(c: TE, tool: string, resetDial: () => void) {
  const owner = inputOwner(c);
  if (owner === 'help' || owner === 'tour' || !pendingTools(c).some(entry => entry.id === tool)) return;
  if (c.screenPage !== 0) {
    c.pages.models.onLeave();
    c.screenPage = 0;
  }
  c.scope = 'consent:' + tool;
  c.navigation = undefined;
  resetDial();
  resetTape(c);
  c.preview = null;
  c.more = false;
  closeAlerts(c);
  c.modelID = '';
  c.clearModelComparison?.();
  c.gap = null;
  c.refresh();
}

/** A row has one action for the whole hit area. Its accessible name also gives the page. */
export function rowDestination(c: TE, row: HTMLElement) {
  if (row.dataset.role === 'quota-home-single-usage') return { action: 'page1', page: 1 };
  if (row.dataset.model) return { action: 'page3', page: 3 };
  const quota = row.dataset.lead === 'conclusion' || c.lower.contains(row);
  return { action: 'member', page: quota ? 0 : c.screenPage };
}

export function openRow(c: TE, row: HTMLElement) {
  if (!c.active || !visibleRows(c).includes(row) || c.root.hasAttribute('data-tour-step')) return;
  c.act(rowDestination(c, row).action, row);
  if (c.navigation?.back) focusElement(c, c.screen);
}

/** The back key and Esc share the saved origin. A removed subscription cannot be restored. */
export function returnToRow(c: TE) {
  const saved = c.navigation?.back;
  if (!saved || !c.active) return;
  c.endKnobDrag?.();
  c.screenMotion?.cancel();
  c.pages.models.onLeave();
  resetTape(c);
  const { screenPage, page, scope, range, alerts, modelID, pickedModelID } = saved;
  if (range !== c.range) c.actions.action('rangeSelect', range);
  if (scope !== c.scope && (scope === 'all' || c.rows.some(row => row.id === scope))) {
    c.scope = scope;
    c.actions.action('scopeSelect', scope);
  }
  Object.assign(c, { screenPage, page, range, alerts, openedAlertIDs: saved.openedAlertIDs, modelID, pickedModelID, keyComparison: saved.keyComparison, preview: saved.preview ?? null, more: false });
  c.navigation = { row: saved.row, back: saved.previous };
  keepTape(c);
  c.refresh();
  restoreRowPosition(c, saved);
  c.root.dispatchEvent(new Event('cockpit-deadline'));
}

export function act(c: TE, action: string, button?: HTMLElement | SVGElement) {
  if (!allowsAction(c, action, button)) return;
  const levels = action.startsWith('chart-model:') && !c.alerts && !c.pages.models.wireframe &&
    button?.closest('svg, [data-role=te-answer]');
  if (levels && button) {
    if (!c.navigation?.back?.row.startsWith('chart-model:')) followRow(c, button);
  } else if (button?.dataset.lead) {
    followRow(c, button);
    if (button.dataset.model) c.modelID = c.pickedModelID = button.dataset.model;
  } else if (!action.startsWith('effort:') && (!button || button.classList.contains('te-key'))) clearNavigation(c);
  c.entryUntil = 0;
  const disabledKey = (action === 'next' ? c.get<HTMLButtonElement>('te-next') :
    /^[0-3]$/.test(action) ? c.subKeys[Number(action)] :
    /^model[0-3]$/.test(action) ? c.modelButtons[Number(action.slice(5))] : undefined);
  if (disabledKey && disabledKey.disabled) { showLockedKeyHint(c, disabledKey); return; }
  c.clearModelComparison?.();
  if (action.startsWith('effort:')) {
    previewEffort(c, dialModel(c), action.slice('effort:'.length), !button?.closest('svg'));
    return;
  }
  // Every other action may change the range, scope or model the knob gesture started in: end it where the change is made.
  c.endKnobDrag?.();
  const selected = c.rows.find(row => row.id === c.scope);
  const dismissed = action === 'all' && !c.alertsOpener ? consentTool(c) : undefined;
  if (/^[0-3]$/.test(action)) {
    const previous = c.scope, before = snapshotGlass(c);
    select(c, Number(action));
    if (c.screenPage !== 0 && c.scope !== previous && !c.scope.startsWith('consent:')) wipePage(c, before);
    return;
  }
  const disclosure = action.startsWith('consent-disclosure:');
  const previousPage = c.screenPage, previousScope = c.scope, previousRange = c.range, previousWireframe = c.pages.models.wireframe;
  if (action === 'close') {
    if (c.root.dataset.tourStep === undefined) {
      acknowledgeAlerts(c);
      c.alertsLeaving = c.alerts;
      moveForm(c, false);
    }
    return;
  }
  if (action === 'all' || action === 'next' || action === 'previous' || action === 'quota-gap' ||
      action.startsWith('page') || COCKPIT_RANGES.includes(action as CockpitRange)) c.keyComparison = false;
  const turnPage = action === 'next' || action === 'previous';
  if (action === 'all' || turnPage) {
    c.glanceOffset = undefined;
    // Q18: paging leaves a time being previewed where it is (TS §9 lists no path that ends a preview by paging).
    if (turnPage) c.gap = null; else resetTape(c);
    c.scope = 'all';
    if (c.root.dataset.tourStep === undefined) c.actions.action('scopeSelect', 'all');
    c.preview = null; c.more = false; closeAlerts(c);
    if (turnPage) {
      const count = c.rows.every(row => row.consent) ? pendingTools(c).length : c.rows.length;
      const pages = Math.max(1, Math.ceil(count / PAGE_SIZE));
      c.page = (c.page + (action === 'next' ? 1 : pages - 1)) % pages;
    }
  } else if (COCKPIT_RANGES.includes(action as CockpitRange)) {
    const range = action as CockpitRange;
    pickRange(c, range);
    if (c.root.dataset.tourStep === undefined) c.actions.action('rangeSelect', range);
    c.preview = null;
  } else if (/^page[0-3]$/.test(action)) {
    if (c.screenPage === 3 && action === 'page3') c.pages.models.onReselect();
    else c.pages.models.onLeave();
    c.screenPage = Number(action.slice(-1));
    resetTape(c);
    if (button?.dataset.lead !== 'model-comparison') c.preview = null;
    c.more = false; closeAlerts(c);
    if (action === 'page1' && button?.dataset.role === 'quota-home-single-usage') {
      const range = button.dataset.range;
      if (range === 'today' || range === '7d') {
        pickRange(c, range);
        c.actions.action('rangeSelect', range);
      }
    }
  } else if (action === 'alerts') {
    if (c.alerts) closeAlerts(c);
    else {
      c.alerts = true;
      c.alertsOpener = button?.tagName === 'BUTTON' ? button as HTMLButtonElement : c.get<HTMLButtonElement>('te-alert');
    }
    // Native Quota keeps the compared tier behind Alerts. The knob ends a timed
    // return to the current tier when the overlay locks its controls.
    if (!c.hardware || c.screenPage !== 0) c.preview = null;
    c.more = false;
  }
  else if (action === 'read-update' && c.alerts && c.appearance.teUpdateReminder && !c.appearance.teUpdateRead) {
    c.actions.action('teAcknowledgeUpdate', c.appearance.teUpdateReminder);
    c.openedAlertIDs = c.openedAlertIDs?.filter(id => id !== c.appearance.teUpdateReminder) ?? null;
    return;
  }
  else if (action === 'dial') c.preview = null;
  else if (c.alerts && (action === 'reminder-retry' || action === 'reminder-settings')) {
    const intent = action === 'reminder-retry' ? 'retryReadings' : 'openSettingsSubscriptions';
    closeAlerts(c);
    c.refresh();
    c.actions.action(intent);
    return;
  }
  else if (action === 'subscriptions') {
    // "Another tool, or an API key" (data-general) is always the general screen, never one found tool's row.
    const general = button?.dataset.general !== undefined;
    // With something hidden the list is the answer, so no detected tool's own row is opened instead.
    const first = !c.rows.length && c.scope === 'all' &&
      !pagesFor(c.model).hidden(c.detected) ? pendingTools(c)[0] : undefined;
    const tool = general ? undefined : consentTool(c)?.id ?? selected?.row.id ?? first?.id;
    if (tool && c.detected.some(item => item.id === tool && item.detected)) c.actions.action('openSettingsRow', tool);
    else c.actions.action('openSettingsSubscriptions');
  }
  else if (disclosure || action.startsWith('consent-review:')) {
    const id = action.slice(action.indexOf(':') + 1);
    // A tool that waits only for history consent has no quota disclosure: its Subscriptions row is where consent is given.
    if (c.detected.some(tool => tool.id === id && tool.detected && tool.historyConsentPending) && !c.rows.some(row => row.row.id === id)) {
      c.actions.action('openSettingsRow', id);
      return;
    }
    if (!pendingTools(c).some(tool => tool.id === id)) return;
    if (c.managedSubscriptions && !disclosure) { c.actions.action('openSettingsRow', id); return; }
    c.scope = 'consent:' + id;
    c.consentFromKey = disclosure;
    // Entering a disclosure puts focus on its heading below.
    c.alertsOpener = undefined;
    resetTape(c); c.preview = null; c.more = false; closeAlerts(c); c.modelID = '';
  }
  else if (action === 'history-consent') {
    const tool = selected?.row.id;
    if (tool && c.detected.some(entry => entry.id === tool && entry.historyConsentPending)) c.actions.action('historyConsent', tool);
  }
  else if (action === 'consent' && !c.managedSubscriptions) {
    const tool = consentTool(c);
    const sources = button?.dataset.sources;
    if (tool && tool.id === button?.dataset.tool && sources && sources === consentSources(c, tool.id).join(',')) {
      c.actions.action('deckConsent', tool.id, sources.split(','));
    }
  }
  else if (action === 'permission') c.actions.action('openReaderPermissions');
  else if (action === 'tape-now') resetTape(c, true);
  else if (action === 'member') {
    const index = c.rows.findIndex(row => row.id === button?.dataset.member);
    if (index < 0) return;
    // A reminder speaks of a quota, so its name leads to Quota from every page.
    if (c.alerts && c.lower.contains(button!) && c.screenPage !== 0) {
      c.pages.models.onLeave();
      c.screenPage = 0;
    }
    c.page = Math.floor(index / PAGE_SIZE);
    select(c, index % PAGE_SIZE);
    return;
  }
  else if (action === 'tape-previous' || action === 'tape-next') { moveToEvent(c, action === 'tape-next'); return; }
  else if (action === 'quota-gap' && button) {
    const row = c.rows.find(item => item.id === button.dataset.gapRow);
    const window = row?.windows.find(item => item.wire.id === button.dataset.gapWindow);
    if (!row || !window || gapStart(window, row, c.model?.now ?? Date.now()) === null || c.screenPage !== 0) return;
    c.gap = c.gap?.row === row.id && c.gap.window === window.wire.id ? null : { row: row.id, window: window.wire.id };
    closeAlerts(c); c.preview = null; c.more = false;
  }
  else if (action === 'update' && c.appearance.teCanUpdate) c.actions.action('teCheckUpdates');
  else if (action === 'retry' && selected) c.actions.action('refreshMember', selected.id);
  else if (action === 'chart-more' && c.screenPage === 3) {
    c.more = c.more === 'chart' ? false : 'chart';
    c.preview = null; closeAlerts(c);
  }
  else if (action === 'model3' && c.models.length > 3) {
    c.more = c.screenPage !== 3 || !c.more;
    if (c.screenPage !== 3) c.pages.models.onLeave();
    c.screenPage = 3; c.preview = null; closeAlerts(c); resetTape(c);
  }
  else if (action.startsWith('chart-model:') || action === 'chart-all') {
    const entry = action === 'chart-all' ? undefined : c.chartModels[Number(action.slice('chart-model:'.length))];
    const leave = c.screenPage === 3 && c.pages.models.wireframe &&
      (!entry || entry.model.id === c.modelID && !button?.closest('[data-role=te-undrawn]'));
    if (entry || leave) {
      c.allModels3D = leave;
      c.modelID = c.pickedModelID = leave ? '' : entry!.model.id;
      closeAlerts(c); c.more = false; c.preview = null;
    }
  }
  else if (/^model[0-2]$/.test(action) || action.startsWith('extra:')) {
    const entry = c.models[action.startsWith('extra:') ? (c.more === 'chart' ? 0 : 3) + Number(action.slice(6)) : Number(action.slice(5))];
    if (entry) {
      const same = !c.alerts && c.modelID === entry.model.id && (c.keyComparison || !!c.preview);
      c.keyComparison = c.screenPage !== 3 && !same;
      if (c.keyComparison) { resetTape(c); c.gap = null; }
      closeAlerts(c);
      c.modelID = c.pickedModelID = entry.model.id;
      c.more = false;
      c.preview = null;
    }
  }
  // #2119: opening Models makes an automatic choice again.
  if (c.screenPage === 3 && previousPage !== 3 && !c.pickedModelID) c.modelID = '';
  keepTape(c);
  const before = snapshotGlass(c, turnPage);
  c.refresh();
  if (action === 'page3' && c.pages.models.wireframe && !c.threeDLearned && !c.appearance.te3DLearned &&
      c.top.querySelector('svg[data-view=wireframe]') && !c.root.hasAttribute('data-tour-step')) {
    c.threeDLearned = true;
    c.actions.action('teLearn3D');
  }
  if ((previousPage === 1 || c.screenPage === 1) && (c.screenPage !== previousPage || c.range !== previousRange)) {
    c.root.dispatchEvent(new Event('cockpit-deadline'));
  }
  if ((turnPage || ((previousPage !== 0 || c.screenPage !== 0) &&
    (c.screenPage !== previousPage || c.range !== previousRange || c.scope !== previousScope || c.pages.models.wireframe !== previousWireframe) &&
    c.screen.dataset.consent !== 'true'))) wipePage(c, before, turnPage);
  if (action === 'alerts' && !c.alerts) {
    focusElement(c, c.get('te-alert'));
  } else if (disclosure || action.startsWith('consent-review:')) {
    focusElement(c, c.lower.querySelector<HTMLElement>('[data-role=consent-title]'));
  } else if (dismissed) {
    const id = CSS.escape(dismissed.id);
    const link = `[data-act="consent-review:${id}"], [data-act="consent-disclosure:${id}"]`;
    // Back to the control that opened it: a row link opens Settings for managed subscriptions, so it must not inherit a key's focus.
    const key = c.consentFromKey ? c.lower.querySelector<HTMLElement>('[data-act^="consent-disclosure:"]') : null;
    focusElement(c, key ?? c.top.querySelector<HTMLElement>(link) ?? c.get('te-all'));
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
  if (target.closest('button, a, input, select, textarea, [data-act], [data-lead]')) return;
  const slot = target.closest<HTMLElement>('[data-lcd-key]')?.dataset.lcdKey;
  if (slot !== undefined) return c.subKeys[Number(slot)];
}

/** What a key means to the machine, from the page's own keydown or from the native shell. `target` is what has the focus. */
export type TEKey = Pick<KeyboardEvent, 'key' | 'metaKey' | 'altKey' | 'ctrlKey' | 'shiftKey' | 'repeat' | 'target' | 'preventDefault'>;

/** A saved row takes precedence over Alerts. Only an unmodified Esc outside the tour can use it. */
function escapeDeck(c: TE, event: TEKey, owner: ReturnType<typeof inputOwner>) {
  if (event.key === 'Escape' && !event.altKey && !event.ctrlKey && owner !== 'tour' && c.navigation?.back) {
    if (!event.repeat) returnToRow(c);
    return;
  }
  if (owner === 'alerts') { c.act('alerts'); return; }
  if (c.keyComparison || c.preview) { c.keyComparison = false; c.preview = null; }
  else if (c.gap) c.gap = null;
  else if (c.tapeOffset || c.tapeHover !== null) resetTape(c, true);
  else if (c.scope.startsWith('consent:')) { c.act('all'); return; }
  else if (c.more) c.more = false;
  else {
    // #2624: holding Esc after leaving a level must not close the Deck.
    if (!event.repeat) c.act('close');
    return;
  }
  c.refresh();
}

export function keyInput(c: TE, event: TEKey, target: Element) {
  const owner = inputOwner(c);
  if (owner === 'help' || owner === 'tour' && !c.tour.allows(target)) return;
  if (!event.metaKey && event.key.toLowerCase() === 'escape') {
    escapeDeck(c, event, owner);
    event.preventDefault();
    return;
  }
  if (!event.metaKey && !event.altKey && !event.ctrlKey && owner !== 'tour' && rowKey(c, event, target)) {
    event.preventDefault();
    return;
  }
  const leavesAlerts = !event.altKey && (event.metaKey ? /^[1-4]$/ : /^[0-4qwe]$/i).test(event.key);
  if (owner === 'alerts' && !leavesAlerts) {
    const key = event.key.toLowerCase();
    if (event.metaKey && key === 'w') c.act('close');
    else if (key === 'tab' && !event.metaKey && !event.altKey) {
      const stops = [...c.lower.querySelectorAll<HTMLButtonElement>('.te-reminder-action:not(:disabled)')];
      if (!c.hardware) stops.push(c.get<HTMLButtonElement>('te-alert'));
      const index = stops.indexOf(target as HTMLButtonElement);
      const next = index < 0 ? (event.shiftKey ? stops.length - 1 : 0) :
        (index + (event.shiftKey ? -1 : 1) + stops.length) % stops.length;
      stops[next]?.focus({ preventScroll: true });
    }
    else if (!event.metaKey && !event.altKey && !event.repeat && key === 'l') c.act('alerts');
    else if (event.metaKey || key !== 'enter' && key !== ' ') return;
    else if (!(target instanceof HTMLButtonElement) && !event.repeat && key === 'enter') {
      const primary = c.lower.querySelector<HTMLButtonElement>('.te-reminder-action');
      if (primary?.dataset.act) c.act(primary.dataset.act);
    } else return; // The focused reminder button handles its own activation.
    event.preventDefault();
    return;
  }
  if (event.metaKey) {
    if (event.key.toLowerCase() === 'w') { event.preventDefault(); c.act('close'); }
    else if (/^[1-4]$/.test(event.key)) {
      const button = c.buttons('te-page-key')[Number(event.key) - 1];
      event.preventDefault();
      if (button.disabled) return;
      const fromGlass = !c.hardware && c.screen.contains(target);
      pressKey(c, button); releaseKey(c, button); c.act(button.dataset.act!, button);
      if (fromGlass) focusElement(c, button);
    }
    return;
  }
  const key = event.key.toLowerCase();
  if (target.closest('[data-role=quota-home-window-scroll]') &&
    ['arrowup', 'arrowdown', 'pageup', 'pagedown', 'home', 'end'].includes(key)) return;
  if (!event.altKey && !event.ctrlKey && !target.closest('[data-role=te-dial],[data-role=te-detent-key]') &&
    scrollWhere(c.top, key, target)) { event.preventDefault(); return; }
  if ((key === 'enter' || key === 'l') && event.repeat) { event.preventDefault(); return; }
  const actionsByKey: Record<string, string> = { '0': 'all', '1': '0', '2': '1', '3': '2', '4': '3', t: nextCockpitRange(c.range), l: 'alerts', q: 'model0', w: 'model1', e: 'model2' };
  if (key === 'enter' && !(target instanceof HTMLButtonElement)) {
    if (c.preview) c.act('dial');
    else {
      // The first-run empty state sits in the upper glass and shows the same Enter hint on its primary key.
      const primary = c.lower.querySelector<HTMLButtonElement>('[data-primary]') ?? c.top.querySelector<HTMLButtonElement>('.te-empty-state [data-primary]');
      if (!primary?.dataset.act) return;
      if (!c.alerts && c.screen.dataset.consent === 'true' &&
        primary.dataset.act !== 'subscriptions' && !primary.dataset.act.startsWith('consent-disclosure:')) return;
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
    const direction = key === 'arrowright' ? 1 : -1;
    if (target.closest('[data-role=quota-tape], .te-tape-event-controls')) {
      if (event.shiftKey) stepTape(c, direction * tapeStep(c.range), !event.repeat);
      else moveToEvent(c, direction > 0);
    } else if (target === document.body || target === c.root) stepDial(c, direction);
    else return;
  }
  else if (event.altKey && key === 'arrowdown') c.act('next');
  else if (actionsByKey[key]) {
    const action = actionsByKey[key];
    const button = c.root.querySelector<HTMLButtonElement>(`.te-key[data-act="${action}"]`);
    if (button) { pressKey(c, button); releaseKey(c, button); }
    c.act(action);
  }
  else return;
  event.preventDefault();
}

export type LockReason = 'onePage' | 'emptySlot' | 'noTier' | 'emptyModelSlot' | 'noMoreModels' | 'locked';

/** No model has been read because reading is not yet allowed. */
export const modelsWaiting = (c: TE) => !c.models.length && c.rows.some(row => row.consent);

/** The one reason of a disabled key: its hint, its title and the native help all come from here. */
function lockedKeyCause(c: TE, button: HTMLButtonElement): LockReason | '' {
  if (!button.disabled) return '';
  return button.dataset.role === 'te-next' ? 'onePage' : button.dataset.role === 'te-subscription' ? 'emptySlot' :
    button.dataset.role === 'te-detent-key' ? 'noTier' :
    button.dataset.role === 'te-model-key' ? (modelsWaiting(c) ? 'locked' : button.dataset.act === 'model3' ? 'noMoreModels' : 'emptyModelSlot') : '';
}

export function lockedKeyReason(c: TE, button: HTMLButtonElement): string {
  const cause = lockedKeyCause(c, button);
  return cause && teHardwareWords[c.appearance.locale][cause];
}

export function showLockedKeyHint(c: TE, button: HTMLButtonElement) {
  const reason = lockedKeyCause(c, button);
  if (!reason || !c.active || c.root.dataset.tourStep !== undefined) return;
  c.lockHintTimer?.cancel();
  c.lockHint = reason;
  c.lockHintTimer = after(c, c.root, 3000 + 90, () => { c.lockHint = ''; c.refresh(); });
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
  let hoverTimer: Animation | undefined;
  const stopHover = () => { hoverTimer?.cancel(); pointedKey = undefined; };
  // Disabled buttons may swallow pointer events in WebKit. The Deck receives them through the chassis.
  const keyAt = (event: PointerEvent) => {
    if (c.root.dataset.hardware === 'native' || !(event.target instanceof Node) || !c.root.contains(event.target)) return;
    return [c.get<HTMLButtonElement>('te-next'), ...c.subKeys, ...c.modelButtons, ...c.buttons('te-detent-key')].find(key => {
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
    hoverTimer = after(c, c.root, 350, () => showLockedKeyHint(c, key));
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
    c.lockHintTimer?.cancel();
  }, { once: true });
  for (const type of ['contextmenu', 'dragstart']) {
    c.root.addEventListener(type, event => event.preventDefault(), { signal });
  }
  const chartPoint = (target: EventTarget | null) => target instanceof Element ?
    target.closest<SVGElement>('svg [data-act^="chart-model:"]') : null;
  let hovered: SVGElement | null = null;
  let focused: SVGElement | null = null;
  let settledHover: SVGElement | null = null;
  let dwell: Animation | undefined;
  let restore: Animation | undefined;
  let fade: Animation | undefined;
  c.clearModelComparison = () => {
    dwell?.cancel();
    restore?.cancel();
    dwell = undefined;
    restore = undefined;
    fade?.cancel();
    hovered = focused = settledHover = null;
    c.modelComparison = undefined;
  };
  signal.addEventListener('abort', c.clearModelComparison, { once: true });
  const updateComparison = () => {
    const point = focused?.isConnected ? focused : settledHover?.isConnected ? settledHover : null;
    // Under Alerts a click selects the point; hover and focus start no comparison behind the list.
    const key = point && !c.pages.models.wireframe && !c.alerts && allowsAction(c, point.dataset.act) ?
      c.chartModels[Number(point.dataset.act?.slice('chart-model:'.length))] : undefined;
    if (key && key.model.id !== c.modelID) {
      restore?.cancel();
      restore = undefined;
      fade?.cancel();
      if (c.modelComparison === key.model.id) return;
      c.modelComparison = key.model.id;
      c.refresh();
    } else if (c.modelComparison && !hovered?.isConnected && restore === undefined) {
      restore = after(c, c.top, 3000, () => {
        restore = undefined;
        c.modelComparison = undefined;
        c.refresh();
        if (!c.appearance.reduceMotion && !c.reduced.matches) {
          fade = c.lower.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 90 });
        }
      });
    }
  };
  c.modelChartRepainted = focusedModel => {
    if (hovered && !hovered.isConnected) {
      dwell?.cancel();
      dwell = undefined;
      hovered = settledHover = null;
    }
    if (focused && !focused.isConnected) focused = null;
    if (focusedModel !== undefined) {
      // In 3D the focused model can leave the chart with the press that lets it go. The arrows then go on from the chart's own Tab stop.
      const point = c.top.querySelector<SVGElement>(`svg [data-act^="chart-model:"][data-model-id="${CSS.escape(focusedModel)}"]`) ??
        c.top.querySelector<SVGElement>('svg[data-view=wireframe] [data-role=te-model-point][tabindex="0"]');
      point?.focus({ preventScroll: true });
    }
    updateComparison();
  };
  // #2887: a level of the lit model is pressed like a detent of the knob. Its press area reaches past the drawing, and
  // between neighbours the nearest point or text wins. A press on a drawn mark is that mark's own.
  const levelNear = (event: MouseEvent) => {
    const svg = c.top.querySelector<SVGSVGElement>('svg.te-effort-map');
    if (!svg || !(event.target instanceof Element) || !svg.contains(event.target)) return;
    const direct = event.target.closest('[data-act]');
    if (direct && direct !== svg) return;
    // Rockets paint behind the series. Their noses belong to their own model even beyond the pole's hit area.
    const rocket = event.target.closest<SVGElement>('[data-chart-model]');
    if (rocket) return 'chart-model:' + rocket.dataset.chartModel;
    const solid = svg.dataset.view === 'wireframe';
    const radius = 12 * svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
    let nearest: SVGElement | undefined, best = solid ? Math.max(12, radius) : radius;
    for (const mark of svg.querySelectorAll<SVGElement>('[data-level], [data-role=te-model-point]')) {
      for (const part of mark.querySelectorAll('circle, text, .te-pole')) {
        const { left, right, top, bottom } = part.getBoundingClientRect();
        // A 3D pole is vertical. Its tip is the model's point, even when the rocket takes the place of a dot.
        if (part.classList.contains('te-pole')) {
          const away = Math.hypot(event.clientX - (left + right) / 2, event.clientY - top);
          if (away <= best) { nearest = mark; best = away; }
          continue;
        }
        // A point is measured from its centre, so that the larger lit point has no larger claim; a text from its box.
        const away = part.tagName === 'circle' ? Math.hypot(event.clientX - (left + right) / 2, event.clientY - (top + bottom) / 2) :
          Math.hypot(Math.max(left - event.clientX, 0, event.clientX - right), Math.max(top - event.clientY, 0, event.clientY - bottom));
        if (away <= best) { nearest = mark; best = away; }
      }
    }
    const action = solid ? nearest?.dataset.act : nearest?.dataset.level ? nearest.dataset.act : undefined;
    return action && allowsAction(c, action) ? action : undefined;
  };
  // A scrolling session list handles its own wheel first. Each subscription step moves one bank.
  c.top.addEventListener('wheel', event => {
    if (event.defaultPrevented || inputOwner(c) || event.ctrlKey || !event.deltaY ||
      Math.abs(event.deltaX) > Math.abs(event.deltaY) || !c.top.querySelector('[data-role=te-subscription-rail]')) return;
    event.preventDefault();
    if (event.deltaY < 0 ? c.page > 0 : (c.page + 1) * PAGE_SIZE < c.rows.length) {
      c.act(event.deltaY < 0 ? 'previous' : 'next');
    }
  }, { signal, passive: false });
  let chartPress: { pointer: number; x: number; y: number; moved: boolean } | undefined;
  c.top.addEventListener('pointerdown', event => {
    // Every new press starts a new record (#4159): a drag let go below the top of the glass gets no click that ends it.
    chartPress = event.target instanceof Element && event.target.closest('svg[data-view=wireframe]') ?
      { pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false } : undefined;
  }, { signal });
  c.root.addEventListener('pointercancel', event => {
    if (chartPress?.pointer === event.pointerId) chartPress = undefined;
  }, { signal });
  c.root.addEventListener('pointermove', event => {
    if (chartPress?.pointer === event.pointerId && Math.hypot(event.clientX - chartPress.x, event.clientY - chartPress.y) >= knob.dragStartPt) {
      chartPress.moved = true;
    }
  }, { signal });
  c.top.addEventListener('click', event => {
    if (event.detail && chartPress?.moved) {
      event.stopPropagation();
      chartPress = undefined;
      return;
    }
    chartPress = undefined;
    const action = event.isTrusted ? levelNear(event) : undefined;
    if (action) {
      event.stopPropagation();
      c.act(action, c.top.querySelector<SVGElement>(`svg [data-act="${CSS.escape(action)}"]`) ?? undefined);
    }
  }, { signal });
  c.top.addEventListener('pointermove', event => {
    const svg = c.top.querySelector<SVGSVGElement>('svg.te-effort-map');
    svg?.toggleAttribute('data-near-level', svg.dataset.view !== 'wireframe' && !!levelNear(event));
  }, { signal });
  c.top.addEventListener('pointerover', event => {
    const point = chartPoint(event.target);
    if (!point || point === chartPoint(event.relatedTarget) || event.pointerType === 'touch') return;
    hovered = point;
    restore?.cancel();
    restore = undefined;
    dwell?.cancel();
    dwell = after(c, c.top, 350, () => {
      dwell = undefined;
      settledHover = point;
      updateComparison();
    });
  }, { signal });
  c.top.addEventListener('pointerout', event => {
    const point = chartPoint(event.target);
    if (!point || point !== hovered || point === chartPoint(event.relatedTarget)) return;
    dwell?.cancel();
    dwell = undefined;
    hovered = settledHover = null;
    updateComparison();
  }, { signal });
  const chartStop = (target: EventTarget | null) => target instanceof Element ? target.closest<SVGElement>(chartControl) : null;
  c.top.addEventListener('focusin', event => {
    const control = chartStop(event.target);
    if (!control) return;
    c.top.querySelector(`${chartControl}[tabindex="0"]`)?.setAttribute('tabindex', '-1');
    control.setAttribute('tabindex', '0');
    const point = chartPoint(control);
    if (!point) return;
    focused = point;
    updateComparison();
  }, { signal });
  c.top.addEventListener('focusout', event => {
    if (chartPoint(event.target) !== focused || !focused) return;
    focused = chartPoint(event.relatedTarget);
    if (!focused) updateComparison();
  }, { signal });
  c.top.addEventListener('keydown', event => {
    const control = chartStop(event.target);
    if (!control) return;
    // Focusing another dot temporarily replaces the answers. Restore their Tab stops before leaving the plot.
    if (event.key === 'Tab' && !event.shiftKey && c.modelComparison) {
      c.clearModelComparison?.();
      c.refresh();
      const answer = c.lower.querySelector<HTMLButtonElement>('[data-role=te-answer] button[data-glass-stop]');
      if (answer) { event.preventDefault(); answer.focus(); }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      c.act(control.dataset.act!, control);
    } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      c.root.dataset.kbdNav = '';
      const controls = [...c.top.querySelectorAll<SVGElement>(chartControl)]
        .sort((a, b) => Number(a.dataset.cost) - Number(b.dataset.cost));
      const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1;
      controls[(controls.indexOf(control) + step + controls.length) % controls.length]?.focus();
    }
  }, { signal });
  c.root.addEventListener('click', event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>('[data-act]:not([data-lead])') ?? lcdRowKey(c, event.target);
    if (button?.disabled || !button?.dataset.act || !allowsAction(c, button.dataset.act, button)) return;
    // D24 handles pointer selection on down. Keep the button's keyboard and AT click path.
    if (activatesOnPress(button) && event.detail !== 0) return;
    if (!c.keyPress.has(button)) { pressKey(c, button); releaseKey(c, button); }
    if (button.dataset.act === 'tape-note') {
      moveToEvent(c, true, Number(button.dataset.tapeEvent));
      c.noteTimer?.cancel(); c.note = JSON.parse(button.dataset.note!) as TapeNote;
      c.noteTimer = after(c, c.screen, 6000, () => { c.note = null; c.refresh(); });
      c.refresh();
    } else c.act(button.dataset.act, button);
  }, { signal: c.abort.signal });
  const dial = c.get<HTMLButtonElement>('te-dial');
  const needle = c.root.querySelector<HTMLElement>('.te-dial-index')!;
  const canTurn = () => !dial.disabled && allowsAction(c, 'dial', dial);
  wireKnobHint(c, dial, canTurn);
  let spaceHold: Animation | undefined;
  let spaceSubject: string | undefined;
  const endSpaceHold = () => {
    spaceHold?.cancel();
    spaceSubject = undefined;
    if (c.holdingDial) { c.holdingDial = false; c.refresh(); }
  };
  document.addEventListener('keydown', event => {
    const target = event.target;
    if (!c.active || !event.isTrusted || event.defaultPrevented || event.ctrlKey ||
      !(target instanceof Element) || (target !== document.body && !c.root.contains(target))) return;
    if (!event.metaKey && !event.altKey && navigationKeys.has(event.key)) c.root.dataset.kbdNav = '';
    if (event.key === 'Tab' && inputOwner(c) !== 'alerts') {
      if (!event.shiftKey && target.matches('[data-role=consent-title]')) {
        // A managed consent has no primary key: its way to Settings takes Tab, never an unfocused Enter.
        const primary = c.lower.querySelector<HTMLButtonElement>('[data-primary]:not(:disabled), [data-role=consent-title] ~ [data-act=subscriptions]:not(:disabled)');
        if (primary) {
          event.preventDefault();
          focusElement(c, primary);
        }
      }
      return;
    }
    if (event.key === 'Escape' && drag) {
      cancelDrag(true);
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape' && !event.metaKey && !event.altKey && settle?.playState === 'running') {
      const from = needleAngle();
      c.act('dial');
      settleNeedle(from, restingAngle());
      event.preventDefault();
      return;
    }
    if (drag && (event.key.startsWith('Arrow') || target === dial && event.key === 'Enter')) {
      event.preventDefault();
      return;
    }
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
        spaceHold = after(c, dial, knob.abHoldMs, () => {
          if (spaceSubject === subject() && canTurn() && c.preview) {
            c.holdingDial = true;
            c.refresh();
          }
        });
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
  signal.addEventListener('abort', () => spaceHold?.cancel(), { once: true });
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
  let drag: {
    pointer: number; centerX: number; centerY: number; scale: number; subject: string;
    origin: KnobPoint; last: KnobPoint; rim: boolean; moved: boolean; frozen: boolean;
    angle: number; selected: number; angles: number[]; before: string | null; hold?: Animation;
    push: number; latched: boolean;
  } | null = null;
  let settle: Animation | undefined;
  let bounce: Animation | undefined;
  const subject = () => {
    const key = dialModel(c);
    return JSON.stringify([canTurn(), c.scope, c.modelID, key?.current, key?.base, key?.ladder?.efforts]);
  };
  let lastSubject = subject();
  const refreshed = c.refresh;
  c.refresh = () => {
    refreshed();
    const nextSubject = subject();
    if (nextSubject !== lastSubject) {
      lastSubject = nextSubject;
      cancelDrag(false);
      if (spaceSubject !== undefined) endSpaceHold();
    } else if (c.root.dataset.reduceMotion === 'true') {
      stopMotion();
    }
  };

  const restingAngle = (preview?: string | null) => {
    const key = dialModel(c);
    return dialAngle(preview ?? key?.base, key?.ladder);
  };
  const needleAngle = () => {
    const transform = getComputedStyle(needle).transform;
    if (transform === 'none') return 0;
    const matrix = new DOMMatrix(transform);
    return Math.atan2(matrix.b, matrix.a) * 180 / Math.PI;
  };
  const stopMotion = () => {
    settle?.cancel();
    settle = undefined;
    bounce?.cancel();
    bounce = undefined;
  };
  const settleNeedle = (from: number, to: number) => {
    stopMotion();
    needle.style.transition = 'none';
    needle.style.removeProperty('transform');
    void getComputedStyle(needle).transform; // Commit the detent before restoring CSS transitions.
    needle.style.removeProperty('transition');
    if (c.root.dataset.reduceMotion !== 'true' && Math.abs(from - to) > knob.snapDirectDeg) {
      settle = needle.animate([{ transform: rotation(from) }, { transform: rotation(to) }],
        { duration: knob.snapMs, easing: knob.snapEase });
    }
  };
  const release = () => {
    const held = drag;
    drag = null;
    held?.hold?.cancel();
    c.draggingDial = false;
    dial.style.removeProperty('cursor');
    if (held && dial.hasPointerCapture(held.pointer)) dial.releasePointerCapture(held.pointer);
    return held;
  };
  const cancelDrag = (restore: boolean) => {
    stopMotion();
    const held = release();
    if (!held) return;
    c.holdingDial = false;
    if (restore && held.subject === subject()) c.preview = held.before;
    c.refresh();
    settleNeedle(scaleAngle(held.angle), restore ? restingAngle(c.preview) : scaleAngle(held.angle));
  };
  c.endKnobDrag = () => {
    cancelDrag(false);
    if (spaceSubject !== undefined) endSpaceHold();
  };
  signal.addEventListener('abort', () => {
    stopMotion();
    release();
  }, { once: true });
  const position = (event: PointerEvent, bounds: { centerX: number; centerY: number; scale: number }) => ({
    x: (event.clientX - bounds.centerX) / bounds.scale, y: (event.clientY - bounds.centerY) / bounds.scale,
  });
  const geometry = () => {
    const rect = dial.getBoundingClientRect();
    return { centerX: rect.x + rect.width / 2, centerY: rect.y + rect.height / 2, scale: rect.width / dial.offsetWidth || 1 };
  };
  dial.addEventListener('pointerdown', event => {
    const key = dialModel(c);
    if (!canTurn() || !event.isTrusted || !event.isPrimary || event.button !== 0 ||
        !key?.ladder?.efforts.length || drag || spaceSubject !== undefined) return;
    const bounds = geometry();
    const origin = position(event, bounds);
    if (radius(origin) > knob.grabOuterPt) return;
    const selected = Math.max(0, key.ladder.efforts.indexOf(c.preview ?? key.base ?? ''));
    event.stopPropagation();
    event.preventDefault();
    dial.focus({ preventScroll: true });
    const angles = ladderAngles(key.ladder.efforts);
    const angle = needleAngle();
    // Take over from the line's current presentation, including during a snap.
    needle.style.transition = 'none';
    needle.style.transform = rotation(angle);
    stopMotion();
    drag = { ...bounds, pointer: event.pointerId, subject: subject(), origin, last: origin,
      rim: radius(origin) >= knob.grabInnerPt, moved: false, frozen: false, selected,
      angle: angle + angles[selected] - scaleAngle(angles[selected]), angles, before: c.preview, push: 0, latched: false };
    dial.setPointerCapture(event.pointerId);
    if (c.preview) drag.hold = after(c, dial, knob.abHoldMs, () => {
      if (!drag || drag.moved || drag.subject !== subject()) return;
      needle.style.removeProperty('transform');
      c.holdingDial = true;
      c.refresh();
    });
  }, { signal });
  dial.addEventListener('pointermove', event => {
    if (!event.isTrusted) return;
    const d = drag;
    if (!d) {
      dial.style.cursor = canTurn() && radius(position(event, geometry())) >= knob.grabInnerPt ? 'grab' : '';
      return;
    }
    if (event.pointerId !== d.pointer || c.holdingDial || d.subject !== subject()) return;
    const pos = position(event, d), last = d.last;
    if (!d.moved && Math.hypot(pos.x - d.origin.x, pos.y - d.origin.y) < knob.dragStartPt) return;
    d.moved = c.draggingDial = true;
    d.hold?.cancel();
    dial.style.cursor = d.rim ? 'grabbing' : 'ns-resize';
    d.last = pos;
    if (d.rim && (d.frozen || crossesKnobCentre(last, pos))) {
      d.frozen = radius(pos) <= knob.centreResumePt;
      return;
    }
    const delta = d.rim ? (bearing(pos) - bearing(last) + 540) % 360 - 180 :
      (last.y - pos.y) * knob.detentDeg / knob.centreDragPtPerDetent;
    if (!delta) return;
    const requested = d.angle + delta;
    d.angle = Math.max(d.angles[0], Math.min(d.angles[d.angles.length - 1], requested));
    if (Math.sign(d.push) !== Math.sign(delta)) {
      d.push = 0;
      bounce?.cancel();
    }
    d.push += requested - d.angle;
    needle.style.transform = rotation(scaleAngle(d.angle));

    let next = d.selected;
    const direction = Math.sign(d.angle - d.angles[next]);
    while (direction && d.angles[next + direction] !== undefined &&
        (d.angle - d.angles[next]) * direction + 1e-9 >= knob.changeAtDetents * Math.abs(d.angles[next + direction] - d.angles[next])) {
      next += direction;
    }
    if (next !== d.selected) {
      d.selected = next;
      d.latched = false;
      const key = dialModel(c);
      const effort = key?.ladder?.efforts[next];
      if (effort) previewEffort(c, key, effort);
    }
    if (!d.latched && Math.abs(d.push) >= knob.stopOutDeg - 1e-9) {
      d.latched = true;
      if (c.root.dataset.reduceMotion !== 'true') {
        const stop = scaleAngle(d.angle);
        bounce = needle.animate([stop, stop + Math.sign(d.push) * knob.stopBackoffDeg, stop]
          .map(angle => ({ transform: rotation(angle) })), { duration: knob.stopMs, easing: teParams.tok26.curve.stop });
      }
    }
  }, { signal });
  dial.addEventListener('pointerup', event => {
    if (!drag || !event.isTrusted || event.pointerId !== drag.pointer) return;
    const d = release()!;
    const held = c.holdingDial;
    c.holdingDial = false;
    // Repaint after releasing the web drag so a return to the current level folds now.
    if (held || d.moved) c.refresh();
    if (d.subject !== subject()) return;
    if (!held && !d.moved && radius(position(event, d)) <= knob.grabOuterPt) c.act('dial');
    settleNeedle(held ? restingAngle() : scaleAngle(d.angle), restingAngle(c.preview));
  }, { signal });
  for (const event of ['lostpointercapture', 'pointercancel'] as const) {
    dial.addEventListener(event, event => {
      if (event.pointerId === drag?.pointer) cancelDrag(true);
    }, { signal });
  }
  dial.addEventListener('pointerleave', () => { if (!drag) dial.style.removeProperty('cursor'); }, { signal });
  dial.addEventListener('blur', () => { if (drag) cancelDrag(true); }, { signal });
  window.addEventListener('blur', () => { if (drag) cancelDrag(true); }, { signal });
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
    cancelDrag(false);
    endSpaceHold();
  };
}

const activatesOnPress = (button: HTMLButtonElement) =>
  ['te-range-key', 'te-page-key', 'te-next', 'te-alert'].includes(button.dataset.role ?? '');

export function wireKeyPress(c: TE) {
  wireRows(c);
  c.root.addEventListener('pointerdown', event => {
    if (!event.isTrusted || event.button !== 0 || !(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>('button.te-key') ?? lcdRowKey(c, event.target);
    if (!button || button.disabled || !allowsAction(c, button.dataset.act, button)) return;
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
  let timer: Animation | undefined;
  let fade: Animation | undefined;
  let learned = false;
  let showing = false;
  let context = '';
  const dismiss = () => {
    timer?.cancel();
    fade?.cancel();
    showing = false;
    hint.remove();
  };
  c.dismissKnobHint = dismiss;

  const line = () => canTurn() && c.root.dataset.tourStep === undefined && !c.hardware && !c.preview && !c.holdingDial && !c.tapeOffset &&
    !c.alerts && !c.more && !c.note && c.lower.querySelector<HTMLElement>(
      '.te-quota-conclusion, .te-usage-chart > h2, .te-where-projects > h2, .te-compare-head');
  const text = (target: HTMLButtonElement) => {
    const words = teModelWords[c.appearance.locale].knobHint;
    if (target === dial) {
      if (c.preview) return words.comparing;
      return learned ? words.learned : words.initial;
    }
    const key = dialModel(c);
    const current = target.dataset.act === 'effort:' + key?.current;
    const recommended = target.dataset.act === 'effort:' + key?.model.recommended;
    return [target.getAttribute('aria-label'), words.tiers[tiers.indexOf(target)],
      recommended ? words.recommended : '', current ? words.current : words.preview].filter(Boolean).join(' · ');
  };
  const place = (heading: HTMLElement) => {
    // Keep right-aligned totals and notes in place, even if the hint must truncate.
    if (hint.parentElement !== heading) heading.append(hint);
    const right = heading.classList.contains('te-run-out-conclusion') ? null : heading.querySelector('small:not([hidden], [data-role=pace-lead])');
    hint.style.right = right ? (heading.offsetWidth - (right as HTMLElement).offsetLeft + 5) + 'px' : '0';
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
      timer = after(c, c.root, 350, () => {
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
        timer = after(c, c.root, 3000, dismiss);
      });
    }, { signal });
    target.addEventListener('pointerleave', dismiss, { signal });
  }
  for (const event of ['pointerdown', 'keydown', 'wheel']) c.root.addEventListener(event, dismiss, { capture: true, signal });
  window.addEventListener('blur', dismiss, { signal });
  signal.addEventListener('abort', dismiss, { once: true });
}
