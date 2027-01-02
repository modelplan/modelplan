// SPDX-License-Identifier: MIT
import { readWithKey } from '../provider-facts.js';
import { teFirstRunWords } from '../strings/te/first-run.js';
import { teCommonWords } from '../strings/te/common.js';
import { teSubscriptionWords } from '../strings/te/subscriptions.js';
import { unreadableCause } from '../../shared/runtime/alert-sentence.js';
import { teQuotaWords, teSelectedQuotaHeading } from '../strings/te/quota.js';
import { onlyMcpCount, type QuotaRow } from './quota.js';
import { keptAfterFailure } from './events.js';
import { readTime } from './observation.js';
import type { QuotaContext } from './quota-context.js';

/** Use the account's class and only the recovery that belongs to this cause. Older engines supplied just a code. */
function failureControls(selected: QuotaRow, code: string, kind: QuotaRow['row']['reason']['class'],
  recovery: NonNullable<QuotaRow['row']['nextStep']>['action'] | undefined, canUpdate: boolean, kept: boolean) {
  const update = recovery === 'update_cli' || (!recovery && code === 'update_required');
  const asks = kind === 'user_must_act' || (!kind && selected.failed) ||
    (!kept && (update || (kind === 'not_applicable' && (selected.row.state === 'needs_action' || recovery === 'none'))));
  if (update) return { asks, action: canUpdate ? 'update' : 'subscriptions' };
  // A local tool update still needs a refresh to replace the kept reading.
  if (kept && code === 'option_rejected') return { asks, action: 'retry' };
  if (recovery === 'none' || kind === 'reading') return { asks, action: undefined };
  if (code === 'file_unreadable') return { asks, action: 'permission' };
  if (recovery === 'open_settings_keychain' || (recovery === 'open_settings_consent' && code !== 'http_401') ||
      code === 'saved_key_refused' || code === 'saved_key_waits' || code === 'key_save_unconfirmed' ||
      code === 'key_removal_unfinished' || code === 'privacy_blocked' || code === 'file_linked' ||
      (code.startsWith('keychain_') && code !== 'keychain_temporarily_unavailable')) {
    return { asks, action: 'subscriptions' };
  }
  return { asks, action: kind === 'not_applicable' ? undefined : 'retry' };
}

/** The engine supplies the reason and step for both retained and expired readings (#3313). */
export function projectFailure(c: QuotaContext, selected: QuotaRow, now: number) {
  const words = teQuotaWords[c.appearance.locale], subscriptions = teCommonWords[c.appearance.locale].subscriptions;
  // A row that needs the Keychain waits for the user whatever its account's last read said, like its class in Go.
  const failure = selected.row.state === 'needs_keychain' ? undefined : selected.account?.lastFailure, code = failure?.code ?? selected.row.reason.code;
  const sameCause = selected.row.reason.code === code;
  const reason = failure?.text ?? (sameCause ? selected.row.reason.text : undefined);
  // Busy for now is no lost access (#2157): nothing to grant.
  const keychainBusy = code === 'keychain_temporarily_unavailable';
  const keychain = !keychainBusy && code.startsWith('keychain_');
  const privacy = code === 'privacy_blocked';
  const permission = code === 'file_unreadable';
  const format = ['schema_changed', 'parse_error', 'update_required'].includes(code);
  const savedKey = code === 'saved_key_refused' || code === 'key_save_unconfirmed';
  const linked = code === 'file_linked';
  // #4290: the engine words a 401 by the route it read. Without its sentence, only a tool that takes no key was refused a sign-in.
  const signIn = code === 'login_expired' || (code === 'http_401' &&
    (reason ? reason.en === teSubscriptionWords.en['signed-out'] : !readWithKey(selected.row.id)));
  // Before causeFactsV1 a kept failure has only a code. Use existing labels
  // without borrowing a different reading's explanation or next step.
  const legacyLabel = () => {
    const old = teSubscriptionWords[c.appearance.locale];
    if (keychainBusy) return words.keychainBusy;
    if (permission || privacy) return old.fileUnreadable;
    if (signIn) return old['signed-out'];
    if (linked || code === 'http_401' || code === 'http_403') return c.text('cannotRead');
    if (code === 'not_signed_in') return old.signedOut;
    if (format) return old.changed;
    const cause = keychain || savedKey ? unreadableCause(code, selected.row.id) : null;
    return cause ? c.local(cause) : old.network;
  };
  const label = reason ? c.local(reason) : legacyLabel();
  const kind = failure?.class ?? (sameCause ? selected.row.reason.class : undefined);
  const recovery = failure?.action ?? (sameCause ? selected.row.nextStep?.action : undefined);
  // #2592: only where the page draws kept numbers: a window's, or the wallet balance (#3289).
  const kept = !!selected.display.balance || selected.windows.some(window => window.remaining !== null);
  const { asks, action } = failureControls(selected, code, kind, recovery, !!c.appearance.teCanUpdate, kept);
  const step = failure?.nextStep ?? (sameCause ? selected.row.nextStep?.text : undefined);
  const guidance = step ? c.local(step) : '';
  const prefix = label + ' · ';
  const stepHint = guidance.startsWith(prefix) ? guidance.slice(prefix.length) : guidance;
  const last = Number.isFinite(selected.observed) ? words.lastOk + readTime(c.appearance.locale, selected.observed, now, c.shortTime) : '';
  const quiet = keptAfterFailure(selected) && !asks;
  const note = kept && !quiet ? words.greyedUntilRead : '';
  // A kept MCP count says nothing about the plan. Keep the engine's notice beside the recovery instructions; a quiet
  // kept failure asks nothing and gets no additional line.
  const notice = selected.display.availabilityNotice;
  const showNotice = !quiet && notice && !selected.display.balance && onlyMcpCount(selected);
  // D943 specifies the explanation for expired numbers even when the engine supplies a provider step.
  const expired = !kept && signIn;
  // #4288: keep the instruction when the app cannot offer its own update button.
  const checkUpdates = c.text('checkUpdates');
  const manualUpdate = !c.appearance.teCanUpdate && stepHint === checkUpdates;
  const hint = expired ? words.expiredUntilSignIn : manualUpdate ? teFirstRunWords[c.appearance.locale].update : stepHint;
  const button = action === 'subscriptions' ? subscriptions : action === 'permission' ? words.openSystemSettings :
    action === 'update' ? checkUpdates : quiet ? c.text('retry') : words.retry;
  return { label, asks, last, note, hint, action, button, subscriptions, update: !!(format && reason),
    cause: asks || format || code === 'unsupported_client', enter: !quiet && action !== 'subscriptions',
    details: !quiet && kept && action && action !== 'subscriptions',
    notice: showNotice ? c.local(teSelectedQuotaHeading(notice.heading)) : '' };
}

export type Failure = ReturnType<typeof projectFailure>;
