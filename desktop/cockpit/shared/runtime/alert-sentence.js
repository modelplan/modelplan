// SPDX-License-Identifier: MIT
// ALR-50 (WP-11, V1-FINAL §0, §8.1, §11): the one sentence an alert has. The ALERT tooltip, the column wash, the
// overview line, the alert list, the menu line and the widget-card footer all show this sentence and no other wording:
// D474 §3.2, three forms, each keeping the reset time when it is known:
//   long (`text`)  "Codex 每周 53% · 预计 2d16h 后用完 · 4d14h 后重置"  alert-list line 1, lamp tooltip (D514: words in run-out-words.js)
//   short          "Codex 每周 53% · 预计 2d16h 后用完 · 4d14h后重置"      总览 alert block, menu line (single line, 85 % zoom)
//   usedUp         "Codex 5小时 已用完 · 3h18 后重置"                   every surface (DOCK-3.3-13); text and short agree
// If a form does not fit, the subscription name fades first (CSS); the time is never cut.
// The words are in strings/common.js (alert.*). The native table (ModelPlanSettings AlertSentence.swift) builds the same
// words; tests/shared/alert-sentences.json holds both to the same cases. Pure: no clock, no current-language state.
import {tables} from './i18n.js';
import './strings/common.js';

const pluralRules = {en: new Intl.PluralRules('en'), 'zh-CN': new Intl.PluralRules('zh-CN')};
const fill = (key, lang, vars = {}) => {
  const raw = tables[lang]['alert.' + key];
  if (raw == null) throw new Error(`alert sentence: missing alert.${key}`);
  const s = typeof raw === 'string' ? raw : raw[pluralRules[lang].select(Number(vars.n))] ?? raw.other;
  return s.replace(/\{(\w+)\}/g, (m, n) => vars[n] ?? m);
};
const both = (key, vars = () => ({})) => ({en: fill(key, 'en', vars('en')), zh: fill(key, 'zh-CN', vars('zh-CN'))});
const name = (x, lang) => lang === 'en' ? x.en : x.zh;
const join = (...parts) => { const p = parts.filter(x => x !== null); return {en: p.map(x => x.en).join(' · '), zh: p.map(x => x.zh).join(' · ')}; };

/** V1-FINAL §0 times: "40m", "3h18", "1d20h". Whole minutes first, so 119.7 minutes is "2h00", never "1h60"; at least 1m. */
export function alertDuration(minutes) {
  const m = Math.max(1, Math.round(minutes));
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}`;
  return `${Math.floor(m / 1440)}d${Math.floor(m % 1440 / 60)}h`;
}

// The short cause after "no reading", by reader failure code. Any other code has none; codes that mean "still reading"
// or "nothing to read" never make an unreadable alert at all (`isUnreadable`).
const CAUSES = {
  // G8 (owner 50): only a signed-out code says "not signed in". A sign-in type the reader cannot use, a tool the provider
  // retired for the account and an option the installed tool rejects each say what they are (desktop/tests/shared/reader-causes.json).
  not_signed_in: 'causeSignIn', login_expired: 'causeSignIn', http_401: 'causeSignIn', unsupported_login: 'causeUnsupported',
  unsupported_client: 'causeRetired', option_rejected: 'causeIncompatible',
  key_missing: 'causeKey', saved_key_refused: 'causeKeyRefused', key_save_unconfirmed: 'causeKeyUnconfirmed',
  keychain_unset: 'causeKeychain', keychain_denied: 'causeKeychain', keychain_canceled: 'causeKeychain', keychain_not_found: 'causeKeychain', keychain_unavailable: 'causeKeychain', keychain_confirmation_needed: 'causeKeychain',
  consent_required: 'causePermission', consent_denied: 'causePermission', consent_outdated: 'causePermission', consent_changed: 'causePermission', no_consent: 'causePermission', saved_key_waits: 'causePermission', browser_session_consent_required: 'causePermission', privacy_blocked: 'causePermission',
  tool_not_found: 'causeInstall', runtime_missing: 'causeInstall', file_missing: 'causeInstall',
  update_required: 'causeUpdate', schema_changed: 'causeUpdate',
  network: 'causeNetwork', timeout: 'causeNetwork', http_5xx: 'causeNetwork', http_429: 'causeNetwork', http_403: 'causeNetwork',
};
const NOT_UNREADABLE = new Set(['ok', 'estimated', 'not_read_yet', 'reader_busy', 'usage_not_reported', 'never_read', 'no_plan', 'no_usage_windows', 'stale_reading', 'catalogue_off', 'readers_off', 'no_dock_rows', 'not_admitted', 'cleanup_pending', 'keychain_temporarily_unavailable']);
// G3-218: Antigravity's reader reads the running app (no install step, no Node.js), so its runtime_missing means the
// app is not running, and its unsupported_login means the running app's local service could not be verified (G8).
// G8 (owner 50): Gemini's retired consumer tier names its replacement; Copilot and Cursor report a signed-out tool as
// unsupported_login, so theirs stays a sign-in. The tool id comes from the producer row; other tools keep the shared phrase.
const TOOL_CAUSES = {
  antigravity: {runtime_missing: 'causeNotRunning', unsupported_login: 'causeRestart'},
  gemini: {unsupported_client: 'causeMigrate'},
  copilot: {unsupported_login: 'causeSignIn'},
  cursor: {unsupported_login: 'causeSignIn'},
};
/** The reason key (`causeSignIn`, ...) a failure code shows; null when it has no short cause. */
export function unreadableCauseKey(code, tool = null) {
  const id = typeof tool === 'string' ? tool.toLowerCase() : '';  // Swift lowercases the tool id the same way
  const own = id && Object.hasOwn(TOOL_CAUSES, id) && Object.hasOwn(TOOL_CAUSES[id], code) ? TOOL_CAUSES[id][code] : null;
  return own ?? (Object.hasOwn(CAUSES, code) ? CAUSES[code] : null);
}
export function unreadableCause(code, tool = null) {
  const key = unreadableCauseKey(code, tool);
  return key ? both(key) : null;
}
/** A failure that means the subscription cannot be read (grey), not one still being read or with nothing to read. */
export const isUnreadable = (code, tool = null) => !!code && !NOT_UNREADABLE.has(code) && !notOpen(code, tool);
/** D943: the tool is only read while its app runs, and the app is not open. No error, no reminder: Settings says to open it. */
export const notOpen = (code, tool = null) => !!code && unreadableCauseKey(code, tool) === 'causeNotRunning';

// The engine supplies a standalone sentence. Lowercase only its prose openings when
// it follows the alert separator, leaving product names and acronyms intact.
function inlineReason(reason) {
  return { ...reason, en: reason.en.replace(/^(?:Add|Can't|Key|No|Not|Reader|Sign-in|Team|The|This)\b/, word => word.toLowerCase()) };
}

export function alertSentence(input) {
  if (input.kind === 'unreadableMany') { const s = both('unreadMany', () => ({n: String(input.count)})); return {form: 'unreadableMany', text: s, short: s}; }
  if (input.kind === 'unreadable') {
    const head = both('unread', lang => ({s: name(input.subscription, lang)}));
    const cause = input.reason ? inlineReason(input.reason) : input.cause === null ? null : unreadableCause(input.cause, input.tool ?? null);
    return {form: 'unreadable', text: join(head, cause), short: head};
  }
  const usedUp = input.remaining <= 0, who = lang => ({s: name(input.subscription, lang), w: name(input.window, lang), r: String(Math.round(input.remaining))});
  const head = both(usedUp ? 'usedUp' : 'quota', who);
  const hasOut = !usedUp && input.runOutMinutes != null && Number.isFinite(input.runOutMinutes);
  const hasReset = input.resetMinutes != null && Number.isFinite(input.resetMinutes) && input.resetMinutes > 0;
  const part = (key, m) => both(key, () => ({t: alertDuration(m)}));
  if (usedUp) { const s = join(head, hasReset ? part('resets', input.resetMinutes) : null); return {form: 'usedUp', text: s, short: s}; }
  return {form: 'quota',
    text: join(head, hasOut ? part('out', input.runOutMinutes) : null, hasReset ? part('resets', input.resetMinutes) : null),
    short: join(head, hasOut ? part('outShort', input.runOutMinutes) : null, hasReset ? part('resetsShort', input.resetMinutes) : null)};
}
/** The alert list's second line. */
export const openSettingsAction = () => both('openSettings');
export const adviceAction = () => both('adviceAction');
/** `null`: the producer listed only some of the cards, so no number is claimed. */
export const resetsAvailable = n => n === null ? both('resetsAvailableSome') : both('resetsAvailable', () => ({n: String(n)}));
