// SPDX-License-Identifier: MIT
import type { CockpitView, ShellState } from '../../bridge.js';
import { deckModel, type CockpitActions, type DeckModel } from '../../deck-model.js';
import { forgetSeenSubscriptions, setHiddenMembers, setMemberOrder, setSeenSubscriptions } from '../../members.js';
import { drawnNews, newsClock } from '../../news-clock.js';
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
import { keepTape, pickRange, resetTape, restoreTapeReading, wireTape } from './tape-input.js';
import { mountTETour } from './tour.js';
import { pendingTools } from './overlays/consent.js';
import { countedDay, nextUsageDeadline } from './usage.js';
import { keepWhereScroll } from './where.js';

export function mountTE(root: HTMLElement, actions: CockpitActions, form: TEForm, port?: HardwarePort) {
  const c = createTE(root, actions, form);
  c.pages = createPages();
  const wherePage = c.pages.list[2];
  let whereDeadline = Infinity;
  let deadlineReplyPending = false;
  c.refresh = () => {
    c.root.toggleAttribute('data-alerts-open', c.alerts);
    inputOwnerChanged();
    const restoreWhereScroll = keepWhereScroll(c.top);
    refresh(c, countedDay(c.model?.data.calculatedOn));
    restoreWhereScroll();
    const nextWhereDeadline = wherePage.nextDeadline?.(c) ?? Infinity;
    const deadlineChanged = nextWhereDeadline !== whereDeadline;
    whereDeadline = nextWhereDeadline;
    if (!deadlineReplyPending && deadlineChanged) c.root.dispatchEvent(new Event('cockpit-deadline'));
    if (!c.alerts && c.alertsOpener) {
      const opener = c.alertsOpener;
      c.alertsOpener = undefined;
      if (c.active) focusElement(c, opener);
    }
    c.hardware?.changed();
  };
  c.act = (action, button) => act(c, action, button);
  buildControls(c);
  c.screen = c.get('te-screen');
  c.screen.innerHTML = '<div class="te-top" role="table"></div><div class="te-lower"></div><output class="te-tape-legend" data-role="te-tape-legend" hidden></output>';
  c.screen.insertAdjacentHTML('afterend', '<output class="te-tape-voice" data-role="te-tape-voice"></output>');
  c.tour = mountTETour(c.root, c.screen, () => {
    const { page, screenPage, scope, range, modelID, preview, tapeHome, tapeHover,
      alerts, openedAlertIDs, more, gap, widgetTapeMinute } = c;
    const tapeInstant = c.tapeOffset && c.model ? c.model.now + c.tapeOffset : 0;
    const wireframe = c.pages.models.wireframe;
    return () => {
      if (!c.model) return;
      resetDial();
      resetTape(c);
      c.tapeTimer?.cancel();
      const tapeOffset = c.model && tapeInstant ? Math.max(0, tapeInstant - c.model.now) : 0;
      Object.assign(c, { page, screenPage, scope, range, modelID, preview, tapeHome, tapeHover, tapeOffset,
        alerts, openedAlertIDs, more, gap, widgetTapeMinute });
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
  window.addEventListener('blur', () => { resetHeldInput(); c.refresh(); }, { signal });
  if (!c.glance) wireTape(c);
  wireKeyPress(c);
  if (port) c.hardware = mountHardware(c, port);

  const replaceModel = (value: DeckModel) => {
    c.model = value;
  };
  // The bridge reports the deadline after display and tick. Keep the input wrapper around refresh.
  function refreshForHostReply() {
    deadlineReplyPending = true;
    try {
      c.refresh();
    } finally {
      deadlineReplyPending = false;
    }
  }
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
  const configure: CockpitView['configure'] = (value, threshold, used, _models, order = [], hidden = [], caution) => {
    c.appearance = value; c.redBelow = threshold; c.yellowBelow = caution; c.showUsed = used === true; setMemberOrder(order); setHiddenMembers(hidden); c.refresh();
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
        const chosen = nextRange !== (c.tapeHome ?? c.range);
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
        resetHeldInput(); c.refresh();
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
    glance(value: boolean) { if (c.glance && c.offersDeck !== value) { c.offersDeck = value; c.refresh(); } },
    // #1756: Glance's "Allow in the Deck" opens this tool's disclosure here, over whatever page or subscription was shown.
    consentReview(tool: string) {
      const currentOwner = inputOwner(c);
      if (c.glance || currentOwner === 'help' || currentOwner === 'tour' || !pendingTools(c).some(entry => entry.id === tool)) return;
      if (c.managedSubscriptions) { c.actions.action('openSettingsRow', tool); return; }
      if (c.screenPage !== 0) { c.pages.models.onLeave(); c.screenPage = 0; }
      c.scope = 'consent:' + tool;
      resetDial();
      resetTape(c); c.preview = null; c.more = false; c.alerts = false; c.modelID = ''; c.modelComparison = undefined; c.modelComparisonTimer?.cancel(); c.gap = null;
      c.refresh();
    },
    tick(now, reason) {
      if (reason === 'wake') c.wokeAt = performance.now();
      if (c.model) { replaceModel(deckModel(c.model.received, now)); refreshForHostReply(); }
    },
    news(items) { newsClock.host(items); if (c.model) c.refresh(); },
    detected(tools) {
      const selected = c.scope.startsWith('consent:') ? c.scope.slice(8) : '';
      if (selected && c.detected.some(tool => tool.id === selected) && !tools.some(tool => tool.id === selected && tool.detected)) { c.scope = 'all'; resetDial(); }
      c.detected = tools; c.refresh();
    },
    clear() {
      stopReadingIndicator();
      forgetSeenSubscriptions();
      c.root.dispatchEvent(new CustomEvent('te-keyboard-help', { detail: 'reset' }));
      resetHeldInput();
      c.numbers.clear(); c.noteTimer?.cancel(); c.screenMotion?.cancel(); c.note = '';
      c.openedAlertIDs = null;
      c.model = null; c.detected = []; c.page = 0; c.screenPage = 0; c.pages.models.clear(); c.scope = 'all'; c.gap = null; c.preview = null; c.alerts = false; c.more = false; c.modelID = ''; c.modelComparison = undefined; c.modelComparisonTimer?.cancel();
      c.refresh();
    },
    dispose() { stopReadingIndicator(); c.keyClick.dispose(); c.formMotion?.cancel(); c.screenMotion?.cancel(); resetTape(c); c.noteTimer?.cancel(); c.abort.abort(); c.root.replaceChildren(); c.model = null; c.detected = []; },
  };
  return {
    view,
    hardware: c.hardware,
    render(value: DeckModel) {
      replaceModel(value);
      refreshForHostReply();
    },
    dispose() { c.abort.abort(); },
  };
}
