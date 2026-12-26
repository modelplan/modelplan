// SPDX-License-Identifier: MIT
import type { CockpitView, ShellState } from '../../bridge.js';
import { deckModel, type CockpitActions, type DeckModel } from '../../deck-model.js';
import { forgetSeenSubscriptions, setHiddenMembers, setMemberOrder, setSeenSubscriptions } from '../../members.js';
import { drawnNews, newsClock, newsMark, renderedMarks } from '../../news-clock.js';
import { INITIAL_RANGE } from '../../range.js';
import { nextSessionActivityDeadline } from '../../session-activity.js';
import { buildControls } from './controls.js';
import { glanceResetDeadline } from './glance.js';
import { mountHardware, type HardwarePort } from './hardware.js';
import type { TEForm } from './index.js';
import { act, inputOwner, releaseKey, wireInput, wireKeyPress } from './input.js';
import { createPages } from './pages/registry.js';
import { quotaDeadline } from './quota.js';
import { moveForm, refresh } from './screen.js';
import { after, createTE, focusElement } from './state.js';
import { endFailedPreview, keepTape, pickRange, resetTape, restoreTapeReading, wireTape } from './tape-input.js';
import { mountTETour } from './tour.js';
import { pendingTools } from './overlays/consent.js';
import { countedDay, nextUsageDeadline } from './usage.js';

/** #2119: how long after an open the readings still decide an automatic model choice. */
const ENTRY_MS = 3000;

export function mountTE(root: HTMLElement, actions: CockpitActions, form: TEForm, port?: HardwarePort) {
  const c = createTE(root, actions, form);
  c.pages = createPages();
  c.refresh = () => {
    c.root.toggleAttribute('data-alerts-open', c.alerts);
    inputOwnerChanged();
    refresh(c, countedDay(c.model?.data.calculatedOn));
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
    if (c.glance || !visible || !c.model || !c.alerts) return false;
    const marks = renderedMarks(c.lower);
    const now = Math.max(c.model.now, Date.now());
    const events = drawnNews(c.model.data, now).filter(event => marks.has(newsMark(event)));
    return newsClock.look(events, now);
  }
  c.act = (action, button) => {
    const before = lookAtAlerts();
    act(c, action, button);
    if (lookAtAlerts() || before) c.root.dispatchEvent(new Event('cockpit-deadline'));
  };
  buildControls(c);
  c.screen = c.get('te-screen');
  c.screen.innerHTML = '<div class="te-top" role="table"></div><div class="te-lower"></div><output class="te-tape-legend" data-role="te-tape-legend" hidden></output>';
  c.screen.insertAdjacentHTML('afterend', '<output class="te-tape-voice" data-role="te-tape-voice"></output>');
  c.tour = mountTETour(c.root, c.screen, () => {
    const { page, screenPage, scope, range, modelID, pickedModelID, preview, tapeHome, tapeHover,
      alerts, openedAlertIDs, more, gap, widgetTapeMinute, monthRange } = c;
    const tapeInstant = c.tapeOffset && c.model ? c.model.now + c.tapeOffset : 0;
    const wireframe = c.pages.models.wireframe;
    return () => {
      if (!c.model) return;
      resetDial();
      resetTape(c);
      c.tapeTimer?.cancel();
      const tapeOffset = c.model && tapeInstant ? Math.max(0, tapeInstant - c.model.now) : 0;
      Object.assign(c, { page, screenPage, scope, range, modelID, pickedModelID, preview, tapeHome, tapeHover, tapeOffset,
        alerts, openedAlertIDs, more, gap, widgetTapeMinute, monthRange });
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
  if (!c.glance) wireTape(c);
  wireKeyPress(c);
  if (port) c.hardware = mountHardware(c, port);

  const replaceModel = (value: DeckModel) => {
    c.model = value;
    if (!c.glance) newsClock.observe(drawnNews(value.data, value.now), value.now, visible, false);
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
    configure,
    seen(ids) {
      c.managedSubscriptions = true;
      setSeenSubscriptions(ids);
      c.refresh();
    },
    updateAppearance(value, now, threshold, used, all, order, hidden, caution) {
      if (c.model) replaceModel(deckModel(c.model.received, now));
      configure(value, threshold, used, all, order, hidden, caution);
    },
    shell(value: ShellState) {
      const nextRange = value.range ?? INITIAL_RANGE;
      const revision = value.scopeRevision ?? 0;
      const reviewsConsent = c.scope.startsWith('consent:');
      const nextScope = c.glance ? (reviewsConsent ? c.scope : 'all') :
        (!reviewsConsent || value.scope !== c.hostScope || revision !== c.hostScopeRevision) ? value.scope : c.scope;
      if (c.root.dataset.tourStep === undefined) {
        if (nextScope !== c.scope) c.gap = null;
        // A range the tape widened for its preview is not the host's: only a new choice there replaces it (D875).
        // Nor is the 30 days a page of monthly quotas stands on (#2607).
        const chosen = nextRange !== (c.monthRange?.home ?? c.tapeHome ?? c.range);
        if (nextScope !== c.scope || chosen) {
          resetDial();
          c.preview = null;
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
        c.refresh();
        // The Glance window grows and shrinks natively (#1704); only the Deck page plays its own open.
        if (!c.glance) moveForm(c, true);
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
      if (c.glance || value === visible) return;
      visible = value;
      const now = Math.max(c.model?.now ?? 0, Date.now());
      newsClock.present(value, now);
      if (value && c.model) {
        replaceModel(deckModel(c.model.received, now));
        c.refresh();
        lookAtAlerts();
        // The host's previous deadline included the time the Deck was covered.
        c.root.dispatchEvent(new Event('cockpit-deadline'));
      }
    },
    nextDeadline() {
      if (!c.model) return null;
      const next = Math.min(quotaDeadline(c.rows, c.model.now) ?? Infinity, nextSessionActivityDeadline(c.model.received, c.model.now),
        newsClock.nextChange(drawnNews(c.model.data, c.model.now), c.model.now) ?? Infinity,
        c.glance ? glanceResetDeadline(c) : Infinity,
        c.model.data.details?.effortComparisons ? nextUsageDeadline(c.model.now, '30d') : Infinity,
        ...c.pages.list.map(page => page.nextDeadline?.(c) ?? Infinity));
      return Number.isFinite(next) ? next : null;
    },
    endFailedPreview(at) { endFailedPreview(c, at); },
    glance(value: boolean) { if (c.glance && c.offersDeck !== value) { c.offersDeck = value; c.refresh(); } },
    // #1756: Glance's "Allow in the Deck" opens this tool's disclosure here, over whatever page or subscription was shown.
    consentReview(tool: string) {
      const currentOwner = inputOwner(c);
      if (c.glance || currentOwner === 'help' || currentOwner === 'tour' || !pendingTools(c).some(entry => entry.id === tool)) return;
      if (c.screenPage !== 0) { c.pages.models.onLeave(); c.screenPage = 0; }
      c.scope = 'consent:' + tool;
      resetDial();
      resetTape(c); c.preview = null; c.more = false; c.alerts = false; c.modelID = ''; c.clearModelComparison?.(); c.gap = null;
      c.refresh();
    },
    tick(now, reason) {
      if (reason === 'wake') c.wokeAt = performance.now();
      if (c.model) { replaceModel(deckModel(c.model.received, now)); c.refresh(); }
    },
    news(items) { newsClock.host(items); if (c.model) c.refresh(); },
    detected(tools, idle, reading) {
      const selected = c.scope.startsWith('consent:') ? c.scope.slice(8) : '';
      if (selected && c.detected.some(tool => tool.id === selected) && !tools.some(tool => tool.id === selected && tool.detected)) { c.scope = 'all'; resetDial(); }
      c.detected = tools; c.detectedIdle = idle === true; c.detectedReading = reading === true; c.refresh();
    },
    clear() {
      stopReadingIndicator();
      forgetSeenSubscriptions();
      c.root.dispatchEvent(new CustomEvent('te-keyboard-help', { detail: 'reset' }));
      resetHeldInput();
      c.numbers.clear(); c.noteTimer?.cancel(); c.screenMotion?.cancel(); c.note = null;
      c.openedAlertIDs = null;
      c.model = null; c.detected = []; c.detectedIdle = false; c.detectedReading = false; c.page = 0; c.screenPage = 0; c.pages.models.clear(); c.scope = 'all'; c.gap = null; c.preview = null; c.alerts = false; c.more = false; c.modelID = ''; c.clearModelComparison?.();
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
