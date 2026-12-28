// SPDX-License-Identifier: MIT
import { teFirstRunWords } from '../../../strings/te/first-run.js';
import { DOCTOR_COMMAND, foundTools } from '../../../first-run-guide.js';
import { keyToolNames, localToolNames } from '../../../provider-facts.js';
import { teCommonWords } from '../../../strings/te/common.js';
import { teSubscriptionWords } from '../../../strings/te/subscriptions.js';
import { unreadableCause } from '../../../../shared/runtime/alert-sentence.js';
import { teQuotaWords } from '../../../strings/te/quota.js';
import { teEdgeWords } from '../../../strings/te/quota.js';
import { keptAfterFailure, readAt } from '../page.js';
import type { QuotaRow } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

/** Why the selected subscription has no new reading: the engine's sentence for its cause (#3313), with this page's own hint
 * and button. "?" stands only where the user must act, which Go decides: a failed verdict. A kept reading after any other
 * failure names its cause and offers the retry. */
export function unread(c: TE, selected: QuotaRow, now: number) {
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
  const savedKey = code === 'saved_key_refused';
  const linked = code === 'file_linked';
  // Before causeFactsV1 a kept failure has only a code. Use existing labels
  // without borrowing a different reading's explanation or next step.
  const legacyLabel = () => {
    const old = teSubscriptionWords[c.appearance.locale];
    if (keychainBusy) return words.keychainBusy;
    if (permission || privacy) return old.fileUnreadable;
    if (linked || code === 'http_403') return c.text('cannotRead');
    if (code === 'login_expired' || code === 'http_401') return old['signed-out'];
    if (code === 'not_signed_in') return old.signedOut;
    if (format) return old.changed;
    const cause = keychain || savedKey ? unreadableCause(code, selected.row.id) : null;
    return cause ? c.local(cause) : old.network;
  };
  const label = html(reason ? c.local(reason) : legacyLabel());
  const heading = format && reason ? '<h2 class="te-update-cause">' : '<h2>';
  const step = failure?.nextStep ?? (sameCause ? selected.row.nextStep?.text : undefined);
  const guidance = step ? html(c.local(step)) : '';
  const prefix = label + ' · ';
  const stepHint = guidance.startsWith(prefix) ? guidance.slice(prefix.length) : guidance;
  const last = Number.isFinite(selected.observed) ? `<small>${html(words.lastOk + readAt(c, selected.observed, now))}</small>` : '';
  if (keptAfterFailure(selected)) {
    const update = code === 'update_required' && c.appearance.teCanUpdate;
    return `${heading}${label}${last}</h2>${stepHint ? `<p>${stepHint}</p>` : ''}<button type="button" data-primary data-act="${update ? 'update' : 'retry'}">${c.text(update ? 'checkUpdates' : 'retry')}</button>`;
  }
  const action = savedKey || keychain || privacy || linked || (format && !c.appearance.teCanUpdate) ? 'subscriptions' : permission ? 'permission' : format ? 'update' : 'retry';
  // #2592: only where the page draws kept numbers: a window's, or the wallet balance (#3289).
  const kept = !!selected.display.balance || selected.windows.some(window => window.remaining !== null);
  const note = kept ? words.greyedUntilRead : '';
  // D943 specifies the explanation for expired numbers even when the engine supplies a provider step.
  const expired = !kept && (code === 'login_expired' || code === 'http_401');
  const hint = expired ? words.expiredUntilSignIn : stepHint;
  return `${heading}<span class="te-badge">?</span> ${label}${last}</h2>
      ${note ? `<p class="te-muted">${note}</p>` : ''}
      ${hint ? `<p>${hint}</p>` : ''}<button type="button" data-primary data-act="${action}">${action === 'subscriptions' ? subscriptions :
      (permission ? words.openSystemSettings : format ? c.text('checkUpdates') : words.retry) + ' ⏎'}</button>
      ${action === 'subscriptions' || !kept ? '' : `<button type="button" class="te-outline" data-act="subscriptions">${subscriptions}</button>`}`;
}

/** #2030: the approved block for a Mac with no supported tool. The quota pages and the first-run page draw the same one. */
export function noToolHTML(locale: keyof typeof teFirstRunWords, keyAttributes: string) {
  const words = teFirstRunWords[locale];
  return `<section class="te-empty-state" data-role="te-no-tool" aria-labelledby="te-empty-title">
    <div class="te-empty-intro"><h2 id="te-empty-title" data-role="te-empty">${words.addTool}</h2>
      <p class="te-muted">${words.emptyNone}</p></div>
    <p><span class="te-muted">${words.emptyLocal}</span> ${html(localToolNames(locale).join(words.toolSeparator))}</p>
    <p><span class="te-muted">${words.emptyKey}</span> ${html(keyToolNames(locale).join(words.toolSeparator))}</p>
    <div class="te-empty-actions te-empty-start"><button type="button" data-primary ${keyAttributes}>${words.emptyStart} ⏎</button></div>
    <hr><p class="te-muted">${words.emptyDoctorNone}</p>
    <code>${DOCTOR_COMMAND}</code></section>`;
}

/** The quota empty state the pages share. */
export function emptyState(c: TE) {
  const locale = c.appearance.locale, words = teFirstRunWords[locale];
  const found = foundTools(c.detected ?? []);
  // #2030: "no supported tool" needs a finished detection that found nothing. The host leaves a tool that already reads out
  // of its list, so only an idle list proves there is none.
  if (!found.length && c.detectedIdle && c.detected.length) return noToolHTML(locale, 'data-act="subscriptions"');
  // A delivered list that is not idle: there are subscriptions, only their figures are not here. No list says neither.
  const reading = c.detectedReading;
  const intro = (lead: string) => `<div class="te-empty-intro"><h2 id="te-empty-title" data-role="te-empty">${
    reading ? words.emptyUnread : teEdgeWords[locale].noSubscriptions}</h2>
      ${lead ? `<p class="te-muted">${html(lead)}</p>` : ''}</div>`;
  if (!found.length) return `<section class="te-empty-state" aria-labelledby="te-empty-title">${intro(reading ? '' : teEdgeWords[locale].empty)}
    <div class="te-empty-actions te-empty-start"><button type="button" data-primary data-act="subscriptions">${teCommonWords[locale].subscriptions} ⏎</button></div></section>`;
  const connect = found.slice(0, 2).map((tool, index) => `<button type="button" ${index === 0 ? 'data-primary' : 'class="te-outline"'} data-act="consent-review:${html(tool.id)}">${
    html(words.emptyConnect.replace('{name}', () => tool.name))}${index === 0 ? ' ⏎' : ''}</button>`).join('');
  return `<section class="te-empty-state" aria-labelledby="te-empty-title">
    ${intro(words.emptyFound.replace('{names}', () => found.map(tool => tool.name).join(words.toolSeparator)))}
    <div class="te-empty-actions">${connect}</div>
    <p class="te-muted">${words.emptyOther}</p>
    <div class="te-empty-actions"><button type="button" class="te-outline" data-act="subscriptions" data-general>${words.emptyManage}</button></div>
    <hr><p class="te-muted">${words.emptyDoctor}</p>
    <code>${DOCTOR_COMMAND}</code></section>`;
}
