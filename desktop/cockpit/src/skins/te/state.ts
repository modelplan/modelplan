// SPDX-License-Identifier: MIT
import type { HardwareTapeScroll } from '../../../generated/hardware.js';
import type { Appearance } from '../../bridge.js';
import type { CockpitActions, DeckModel } from '../../deck-model.js';
import type { DetectedTool } from '../../first-run-detection.js';
import { INITIAL_RANGE } from '../../range.js';
import type { CockpitRange } from '../../range.js';
import { teCopy, teCountdown } from '../../strings/te/common.js';
import type { RedBelow } from '../../threshold.js';
import type { TEHardware, TELegend } from './hardware.js';
import type { LockReason } from './input.js';
import { createTEKeyClick } from './key-click.js';
import type { TEPages } from './pages/registry.js';
import type { TapeState } from './tape-push.js';
import type { TapeNote } from './tape.js';
import type { ModelKey, QuotaRow } from './quota.js';
import { mountTETour } from './tour.js';

export interface RowOrigin {
  whereSession?: string;
  whereComparison?: boolean;
  whereReturn?: string;
  previous?: RowOrigin;
  sessionEffort?: string;
  row: string;
  screenPage: number;
  page: number;
  scope: string;
  range: CockpitRange;
  alerts: boolean;
  openedAlertIDs: string[] | null;
  modelID: string;
  pickedModelID: string;
  top: number;
  lower: number;
  listOffset: number;
}

/** Everything one mounted TE skin shares between its modules; one object per mount, so decks never see each other. */
export interface TE extends TapeState {
  readonly root: HTMLElement;
  readonly actions: CockpitActions;
  readonly abort: AbortController;
  readonly keyClick: ReturnType<typeof createTEKeyClick>;
  /** Unread IDs on the opening paint, before any later arrivals. */
  openedAlertIDs: string[] | null;
  /** A closed list's opening batch that waits until the Deck may report it. */
  heldAlertIDs: string[] | null;
  /** Close has read the batch; the list stays on the glass only while the Deck fades out. */
  alertsLeaving: boolean;
  /** The session whose details occupy the lower half of Where. */
  whereSession?: string;
  whereComparison?: boolean;
  /** The details a model key comparison replaced; only that key or Esc brings them back. */
  whereReturn?: string;
  navigation?: {
    row?: string;
    back?: RowOrigin;
  };
  readonly reduced: MediaQueryList;
  readonly numbers: Map<string, { text: string; value: number; unit?: string; remaining: number; reset: number; lit: number }>;
  refill?: { scope: string; timer: Animation };
  readingContext?: string;
  /** What controls.ts printed on each key; the native shell prints the same (te-hardware v1 `legends`). */
  readonly legends: Map<HTMLButtonElement, TELegend>;
  readonly keyPress: WeakMap<HTMLButtonElement, { start: number; timer?: Animation }>;
  selfTestDone: boolean;
  appearance: Appearance;
  showUsed: boolean;
  redBelow: RedBelow;
  yellowBelow: number | undefined;
  model: DeckModel | null;
  detected: readonly DetectedTool[];
  /** The host's `idle`: no tool reads, so no found tool is missing from `detected`. */
  detectedIdle: boolean;
  /** A delivered list was not idle: a tool reads. False until a list is delivered. */
  detectedReading: boolean;
  managedSubscriptions: boolean;
  formMotion: Animation | undefined;
  screenMotion: { cancel(): void } | undefined;
  screenPage: number;
  active: boolean;
  page: number;
  scope: string;
  alerts: boolean;
  lastReminderGlow?: number;
  wokeAt?: number;
  tapeLearned?: boolean;
  /** The page of monthly quotas the lever went to 30 days for, and the range to go back to (none once the user chose one). */
  monthRange?: { scope: string; home?: CockpitRange };
  lastDialKey?: number;
  tapePointer?: { x: number; y: number };
  readingIndicator?: boolean;
  userRead?: boolean;
  alertsOpener?: HTMLButtonElement;
  /** The open disclosure came from the white or number key, not from a row link. */
  consentFromKey?: boolean;
  more: boolean | 'chart';
  hostScope: string;
  hostScopeRevision: number;
  glanceOffset?: number;
  /** The host's shell `busy` flag (native decides it: a slow read, or an engine restarting after a crash). Display only. */
  engineBusy: boolean;
  /** The host's rows say that reading is off; the page may have no display that says so itself. */
  readersOff?: boolean;
  modelID: string;
  /** #2119: the model the user pressed, kept while it is listed and over a close of the Deck; '' while the choice is automatic. */
  pickedModelID: string;
  /** An explicit return to the whole 3D chart suppresses automatic selection until the next choice. */
  allModels3D: boolean;
  /** #2119: until this performance.now() instant, arriving readings still decide an automatic choice: the Deck was just
   *  opened, and the host shows the reply it kept before it reads afresh. The user's first action ends it. */
  entryUntil: number;
  modelComparison?: string;
  clearModelComparison?: () => void;
  modelChartRepainted?: (focusedModel?: string) => void;
  showAllModels: boolean;
  preview: string | null;
  holdingDial: boolean;
  /** A pointer is turning the knob; the Models page stays unfolded under it. */
  draggingDial: boolean;
  /** Set by the knob wiring: ends a held knob gesture. */
  endKnobDrag?: () => void;
  releaseTapeCapture?: () => void;
  nativeTapeScroll?: (input: HardwareTapeScroll) => void;
  dismissKnobHint?: () => void;
  syncKnobHint?: () => void;
  refreshTapeLegend?: () => void;
  tapeHover: number | null;
  tapeHoverFadeUntil?: number;
  tapeHoverHelp?: boolean;
  tapeTimer: Animation | undefined;
  tapeRest: Animation | undefined;
  /** The ruler on its way from `span`; `before` is the range it leaves. */
  tapeZoom: { span: number; before: CockpitRange | undefined; timer: Animation } | undefined;
  /** The line on its way back to now, from x (0..1). */
  tapeGlide: { x: number; timer: Animation } | undefined;
  tapeFrame: Animation | undefined;
  /** The model clock at the last repaint. */
  tapeNow: number;
  tapeReadingAt: number | null;
  tapeReadingTimer?: Animation;
  tapeLastRead: number;
  widgetTapeMinute: number | null;
  gap: { row: string; window: string } | null;
  /** Both transient messages are kept as identifiers and worded at paint time, so they follow the language (CKP-10). */
  lockHint: LockReason | '';
  lockHintTimer: Animation | undefined;
  note: TapeNote | null;
  noteTimer: Animation | undefined;
  rows: QuotaRow[];
  models: ModelKey[];
  chartModels: ModelKey[];
  /** The mounted DOM, set once by the shell. */
  screen: HTMLElement;
  top: HTMLElement;
  lower: HTMLElement;
  tour: ReturnType<typeof mountTETour>;
  subKeys: HTMLButtonElement[];
  modelButtons: HTMLButtonElement[];
  pages: TEPages;
  /** Native mode only: the machine around the two screens is drawn and pressed outside the page (te-hardware v1). */
  hardware?: TEHardware;
  /** Set by the shell, so modules can ask for a repaint or an action without importing each other. */
  refresh: () => void;
  act: (action: string, button?: HTMLElement) => void;
  readonly text: (key: keyof typeof teCopy.en) => string;
  readonly local: (value: { en: string; zh: string }) => string;
  readonly shortTime: (at: number) => string;
  readonly since: (minutes: number) => string;
  readonly button: (role: string, action: string, css?: string) => string;
  readonly get: <T extends HTMLElement>(role: string) => T;
  readonly buttons: (role: string) => HTMLButtonElement[];
}

export function createTE(root: HTMLElement, actions: CockpitActions): TE {
  const c: TE = {
    root, actions,
    abort: new AbortController(),
    keyClick: createTEKeyClick(),
    reduced: matchMedia('(prefers-reduced-motion: reduce)'),
    numbers: new Map(),
    legends: new Map(),
    keyPress: new WeakMap(),
    selfTestDone: false, appearance: undefined as unknown as Appearance, showUsed: false, showAllModels: false, redBelow: 15, yellowBelow: undefined,
    range: INITIAL_RANGE, model: null, detected: [], detectedIdle: false, detectedReading: false, managedSubscriptions: false, formMotion: undefined, screenMotion: undefined, screenPage: 0,
    active: false, page: 0, scope: 'all', alerts: false, openedAlertIDs: null, heldAlertIDs: null, alertsLeaving: false, more: false, hostScope: 'all', hostScopeRevision: 0, engineBusy: false, gap: null,
    modelID: '', pickedModelID: '', allModels3D: false, entryUntil: 0, preview: null, holdingDial: false, draggingDial: false, tapeOffset: 0, tapeHome: null, tapeDrag: null, tapeHover: null, tapeTimer: undefined,
    tapeRest: undefined, tapeZoom: undefined, tapeGlide: undefined, tapeFrame: undefined, tapeNow: 0, tapeReadingAt: null, tapeLastRead: -Infinity, widgetTapeMinute: null, lockHint: '', lockHintTimer: undefined, note: null, noteTimer: undefined,
    rows: [], models: [], chartModels: [],
    screen: undefined as unknown as HTMLElement, top: undefined as unknown as HTMLElement, lower: undefined as unknown as HTMLElement,
    tour: undefined as unknown as ReturnType<typeof mountTETour>, subKeys: [], modelButtons: [], pages: undefined as unknown as TEPages,
    refresh: () => {}, act: () => {},
    text: key => teCopy[c.appearance.locale][key],
    local: value => value[c.appearance.locale === 'zh-CN' ? 'zh' : 'en'],
    shortTime: at => new Date(at).toLocaleTimeString(c.appearance.locale, { hour: '2-digit', minute: '2-digit', hour12: false }),
    since: minutes => teCountdown(c.appearance.locale, minutes),
    button: (role, action, css = '') =>
      `<button type="button" data-grid data-role="${role}" data-act="${action}" class="te-key ${css}"></button>`,
    get: <T extends HTMLElement>(role: string) => root.querySelector<T>(`[data-role=${role}]`)!,
    buttons: role => [...root.querySelectorAll<HTMLButtonElement>(`[data-role=${role}]`)],
  };
  return c;
}

/** Moves focus; in native mode a hull key is the shell's to focus. */
export function focusElement(c: TE, element: HTMLElement | null | undefined) {
  if (!element) return;
  if (c.hardware) c.hardware.focus(element); else element.focus({ preventScroll: true });
}

export function after(c: TE, owner: Element, duration: number, callback: () => void) {
  const animation = owner.animate([], { duration });
  animation.addEventListener('finish', () => {
    // Cancellation can happen after the finish event was queued.
    if (animation.playState === 'finished') callback();
  }, { once: true, signal: c.abort.signal });
  return animation;
}
