// SPDX-License-Identifier: MIT
import type { CockpitView, ShellState } from '../../bridge.js';
import type { CockpitActions, DeckModel } from '../../deck-model.js';
import { forgetSeenSubscriptions, setHiddenMembers, setMemberOrder, setSeenSubscriptions } from '../../members.js';
import { newsClock, newsMark, renderedMarks } from '../../news-clock.js';
import { INITIAL_RANGE } from '../../range.js';
import { buildControls } from './controls.js';
import { mountHardware, type HardwarePort } from './hardware.js';
import { act, closeAlerts, dialModel, dropAlerts, inputOwner, releaseKey, reportAlerts, wireInput, wireKeyPress } from './input.js';
import { createPages } from './pages/registry.js';
import { moveForm, refresh } from './screen.js';
import { after, createTE, focusElement } from './state.js';
import { endFailedPreview, keepTape, pickRange, resetTape, restoreTapeReading, wireTape } from './tape-input.js';
import { mountTETour } from './tour.js';
import { pendingTools } from './overlays/consent.js';

/** #2119: how long after an open the readings still decide an automatic model choice. */
const ENTRY_MS = 3000;

export function mountTE(root: HTMLElement, actions: CockpitActions, port?: HardwarePort) {
  const c = createTE(root, actions);
  c.pages = createPages();
  c.refresh = () => {
    c.root.toggleAttribute('data-alerts-open', c.alerts);
    inputOwnerChanged();
    refresh(c, c.model?.deliveredAt ?? NaN);
    if (!c.alerts && c.alertsOpener) {
      const opener = c.alertsOpener;
      c.alertsOpener = undefined;
      if (c.active) focusElement(c, opener);
    }
    c.hardware?.changed();
  };
  // D466: the Deck counts presence for eligible news, but only the open Alerts list draws its lines.
  let visible = false;
  function lookAtAlerts() {
    if (!visible || !c.model || !c.alerts) return false;
    const marks = renderedMarks(c.lower);
    const now = Math.max(c.model.now, Date.now());
    const events = c.model.news(now).filter(event => marks.has(newsMark(event)));
    return newsClock.look(events, now);
  }
  c.act = (action, button) => {
    const before = lookAtAlerts();
    act(c, action, button);
    if (lookAtAlerts() || before) c.root.dispatchEvent(new Event('cockpit-deadline'));
  };
  buildControls(c);
  c.screen = c.get('te-screen');
  c.screen.tabIndex = 0;
  c.screen.innerHTML = '<div class="te-top" role="table"></div><div class="te-lower"></div><output class="te-tape-legend" data-role="te-tape-legend" hidden></output>';
  c.screen.insertAdjacentHTML('afterend', '<output class="te-tape-voice" data-role="te-tape-voice"></output>');
  c.tour = mountTETour(c.root, c.screen, () => {
    const { page, screenPage, scope, range, modelID, pickedModelID, allModels3D, preview, tapeHome, tapeHover,
      alerts, openedAlertIDs, navigation, more, gap, widgetTapeMinute, monthRange } = c;
    const tapeInstant = c.tapeOffset && c.model ? c.model.now + c.tapeOffset : 0;
    const wireframe = c.pages.models.wireframe;
    return () => {
      if (!c.model) return;
      resetDial();
      resetTape(c);
      c.tapeTimer?.cancel();
      const tapeOffset = c.model && tapeInstant ? Math.max(0, tapeInstant - c.model.now) : 0;
      Object.assign(c, { page, screenPage, scope, range, modelID, pickedModelID, allModels3D, preview, tapeHome, tapeHover, tapeOffset,
        alerts, openedAlertIDs, navigation, more, gap, widgetTapeMinute, monthRange });
      if (c.pages.models.wireframe !== wireframe) c.pages.models.onReselect();
      restoreTapeReading(c);
      keepTape(c);
      c.refresh();
    };
  }, () => c.refresh(), () => { c.actions.action('teTourDone'); c.hardware?.changed(); }, c.abort.signal);
  c.top = c.screen.firstElementChild as HTMLElement;
  c.lower = c.screen.querySelector<HTMLElement>('.te-lower')!;
  c.subKeys = c.buttons('te-subscription');
  c.modelButtons = c.buttons('te-model-key');
  const releaseDial = wireInput(c);
  const resetDial = () => { c.dismissKnobHint?.(); releaseDial(); c.hardware?.dropDrag(); };
  let owner: ReturnType<typeof inputOwner>;
  function resetHeldInput() {
    c.hardware?.cancelDrag();
    c.dismissKnobHint?.();
    releaseDial();
    resetTape(c);
    c.root.querySelectorAll<HTMLButtonElement>('button[data-down=true]').forEach(button => releaseKey(c, button));
  }
  function inputOwnerChanged() {
    const next = inputOwner(c);
    if (next === owner) return;
    owner = next;
    if (next) resetHeldInput();
  }
  const { signal } = c.abort;
  c.root.addEventListener('te-input-owner-changed', () => c.refresh(), { signal });
  window.addEventListener('blur', () => {
    // The gap is a view the user opened, not held input. Closing Alerts from the glass gives the focus back to a hull key,
    // and on a Mac that takes it from the page (#2911).
    const { gap } = c;
    resetHeldInput();
    c.gap = gap;
    c.refresh();
  }, { signal });
  wireTape(c);
  wireKeyPress(c);
  if (port) c.hardware = mountHardware(c, port);

  const replaceModel = (value: DeckModel) => {
    c.model = value;
    newsClock.observe(value.news(value.now), value.now, visible, false);
  };
  let readDelay: number | undefined;
  let readTimer: Animation | undefined;
  function stopReadingIndicator() {
    readTimer?.cancel();
    readDelay = undefined;
    c.readingIndicator = false;
  }
  function updateReadingIndicator() {
    const delay = !c.active ? undefined : c.userRead ? 400 : c.engineBusy ? 2000 : undefined;
    if (delay === readDelay) return;
    stopReadingIndicator();
    readDelay = delay;
    if (delay !== undefined) readTimer = after(c, c.root, delay, () => {
      c.readingIndicator = true;
      c.refresh();
    });
  }
  const configure: CockpitView['configure'] = (value, threshold, used, allModels, order = [], hidden = [], caution) => {
    c.appearance = value; c.redBelow = threshold; c.yellowBelow = caution; c.showUsed = used === true; c.showAllModels = allModels === true; setMemberOrder(order); setHiddenMembers(hidden); c.refresh();
  };
  const view: Omit<CockpitView, 'render'> = {
    pluginScreens: [],
    configure,
    seen(ids) {
      c.managedSubscriptions = true;
      setSeenSubscriptions(ids);
      c.refresh();
    },
    updateAppearance(value, now, threshold, used, all, order, hidden, caution) {
      if (c.model) replaceModel(c.model.at(now));
      configure(value, threshold, used, all, order, hidden, caution);
    },
    shell(value: ShellState) {
      const nextRange = value.range ?? INITIAL_RANGE;
      const revision = value.scopeRevision ?? 0;
      if (revision !== c.hostScopeRevision || value.scope !== c.hostScope) c.glanceOffset = value.glanceOffset;
      const reviewsConsent = c.scope.startsWith('consent:');
      const nextScope = (!reviewsConsent || value.scope !== c.hostScope || revision !== c.hostScopeRevision) ? value.scope : c.scope;
      if (c.root.dataset.tourStep === undefined) {
        if (nextScope !== c.scope) c.gap = null;
        // A range the tape widened for its preview is not the host's: only a new choice there replaces it (D875).
        // Nor is the 30 days a page of monthly quotas stands on (#2607).
        const chosen = nextRange !== (c.monthRange?.home ?? c.tapeHome ?? c.range);
        // #4225: a press on a quota opens Quota, whatever page was open last. The press is a new selection that names a
        // subscription, or Glance's "+N" with the first one it left out; the other opens keep the page.
        const toQuota = revision !== c.hostScopeRevision && (value.scope !== 'all' || value.glanceOffset !== undefined) &&
          (c.screenPage !== 0 || c.alerts);
        if (nextScope !== c.scope || chosen || toQuota) {
          c.navigation = undefined;
          resetDial();
          c.preview = null;
        }
        if (toQuota) {
          c.pages.models.onLeave(); c.screenPage = 0; closeAlerts(c); c.more = false;
          resetTape(c); c.clearModelComparison?.();
        }
        if (chosen) pickRange(c, nextRange);
        c.scope = nextScope;
      }
      c.hostScope = value.scope; c.hostScopeRevision = revision;
      c.engineBusy = value.busy === true;
      c.userRead = value.refreshing === true;
      updateReadingIndicator();
      c.readersOffText = value.readersOffText;
      c.refresh();
    },
    reopened() {
      c.entryUntil = performance.now() + ENTRY_MS;
      if (c.alertsLeaving) closeAlerts(c);
      c.refresh();
    },
    // A consent or store barrier: the pressed model came from readings it withdraws. A plain clear, as on a close, keeps it.
    forgetAcked() { c.pickedModelID = ''; },
    active(value) {
      const changed = c.active !== value;
      c.active = value; c.root.inert = !value; c.root.dataset.active = String(value);
      if (!changed) return;
      updateReadingIndicator();
      if (value) {
        reportAlerts(c);
        // The Deck is back from a close that did not finish.
        if (c.alertsLeaving) closeAlerts(c);
        c.refresh();
        moveForm(c, true);
        if (c.appearance?.teSelfTest && !c.selfTestDone && c.root.dataset.reduceMotion !== 'true') {
          c.selfTestDone = true;
          c.root.dataset.selfTest = 'true';
          after(c, c.root, 300, () => { delete c.root.dataset.selfTest; });
        }
      }
      else {
        c.formMotion?.cancel(); c.screenMotion?.cancel(); c.lockHintTimer?.cancel(); c.lockHint = '';
        c.clearModelComparison?.();
        resetHeldInput(); c.refresh();
      }
    },
    visible(value) {
      if (value === visible) return;
      visible = value;
      const now = Math.max(c.model?.now ?? 0, Date.now());
      newsClock.present(value, now);
      // #4295: a preview resting on the current tier ends by the shell's clock, which stops when the Deck is covered.
      if (!value && c.preview && c.preview === dialModel(c)?.current) { c.preview = null; c.refresh(); }
      if (value && c.model) {
        replaceModel(c.model.at(now));
        c.refresh();
        lookAtAlerts();
        // The host's previous deadline included the time the Deck was covered.
        c.root.dispatchEvent(new Event('cockpit-deadline'));
      }
    },
    nextDeadline() {
      if (!c.model) return null;
      const next = Math.min(c.model.nextDeadline(c.rows),
        newsClock.nextChange(c.model.news(c.model.now), c.model.now) ?? Infinity,
        ...c.pages.list.map(page => page.nextDeadline?.(c) ?? Infinity));
      return Number.isFinite(next) ? next : null;
    },
    endFailedPreview(at) { endFailedPreview(c, at); },
    // #1756: a consent disclosure the host hands to the Deck opens this tool's disclosure here, over whatever page or subscription was shown.
    consentReview(tool: string) {
      const currentOwner = inputOwner(c);
      if (currentOwner === 'help' || currentOwner === 'tour' || !pendingTools(c).some(entry => entry.id === tool)) return;
      if (c.screenPage !== 0) { c.pages.models.onLeave(); c.screenPage = 0; }
      c.scope = 'consent:' + tool;
      c.navigation = undefined;
      resetDial();
      resetTape(c); c.preview = null; c.more = false; closeAlerts(c); c.modelID = ''; c.clearModelComparison?.(); c.gap = null;
      c.refresh();
    },
    tick(now, reason) {
      if (reason === 'wake') c.wokeAt = performance.now();
      if (c.model) { replaceModel(c.model.at(now)); c.refresh(); }
    },
    news(items) { newsClock.host(items); if (c.model) c.refresh(); },
    detected(tools, idle, reading) {
      const selected = c.scope.startsWith('consent:') ? c.scope.slice(8) : '';
      if (selected && c.detected.some(tool => tool.id === selected) && !tools.some(tool => tool.id === selected && tool.detected)) { c.scope = 'all'; resetDial(); }
      c.detected = tools; c.detectedIdle = idle === true; c.detectedReading = reading === true; c.refresh();
    },
    clear(dismissed = false) {
      if (dismissed) { closeAlerts(c); reportAlerts(c); }
      stopReadingIndicator();
      forgetSeenSubscriptions();
      c.root.dispatchEvent(new CustomEvent('te-keyboard-help', { detail: 'reset' }));
      resetHeldInput();
      c.numbers.clear(); c.noteTimer?.cancel(); c.screenMotion?.cancel(); c.note = null;
      c.navigation = undefined;
      c.glanceOffset = undefined;
      c.model = null; c.detected = []; c.detectedIdle = false; c.detectedReading = false; c.page = 0; c.screenPage = 0; c.pages.models.clear(); c.scope = 'all'; c.gap = null; c.preview = null; dropAlerts(c); c.more = false; c.modelID = ''; c.clearModelComparison?.();
      c.refresh();
    },
    dispose() { stopReadingIndicator(); c.keyClick.dispose(); c.formMotion?.cancel(); c.screenMotion?.cancel(); resetTape(c); c.noteTimer?.cancel(); c.abort.abort(); c.root.replaceChildren(); c.model = null; c.detected = []; },
  };
  return {
    view,
    hardware: c.hardware,
    render(value: DeckModel) {
      // The first readings of a new or cleared page open the view too.
      if (!c.model) c.entryUntil = performance.now() + ENTRY_MS;
      replaceModel(value);
      c.refresh();
    },
    dispose() { c.abort.abort(); },
  };
}
