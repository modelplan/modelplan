// SPDX-License-Identifier: MIT
import { teFirstRunWords } from '../../../strings/te/first-run.js';
import { DOCTOR_COMMAND, foundTools } from '../../../first-run-guide.js';
import { keyToolNames, kiroRuntimeRowID, localToolNames } from '../../../provider-facts.js';
import { teCommonWords } from '../../../strings/te/common.js';
import { teQuotaWords } from '../../../strings/te/quota.js';
import { teEdgeWords } from '../../../strings/te/quota.js';
import { keptAfterFailure, readAt } from '../page.js';
import type { QuotaRow } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

/** Why the selected subscription has no new reading, from the owner's word table (#2990). "?" stands only where the user must
 * act, which Go decides: a failed verdict. A kept reading after any other failure names its cause and offers the retry. */
export function unread(c: TE, selected: QuotaRow, now: number) {
  const words = teQuotaWords[c.appearance.locale], subscriptions = teCommonWords[c.appearance.locale].subscriptions;
  const code = selected.account?.lastFailure?.code ?? selected.row.reason.code;
  // Busy for now is no lost access (#2157): nothing to grant, so it says what the engine says.
  const keychainBusy = code === 'keychain_temporarily_unavailable';
  const keychain = !keychainBusy && code.startsWith('keychain_');
  const privacy = code === 'privacy_blocked';
  const permission = code === 'file_unreadable';
  const format = ['schema_changed', 'parse_error', 'update_required'].includes(code);
  const signIn = ['login_expired', 'not_signed_in', 'http_401'].includes(code);
  const savedKey = code === 'saved_key_refused';
  const linked = code === 'file_linked', denied = code === 'http_403';
  const needsUpdate = code === 'schema_changed' && selected.row.id === kiroRuntimeRowID;
  const label = needsUpdate ? c.text('kiroFormatChanged') : savedKey ? words.savedKeyRefused : keychain ? words.keychainAccess : keychainBusy ? words.keychainBusy : permission || privacy ? c.text('permissions') : format ? c.text('vendorFormat') :
    signIn ? c.text(code === 'not_signed_in' ? 'signedOut' : 'signInExpired') : linked || denied ? c.text('cannotRead') : c.text('network');
  const last = Number.isFinite(selected.observed) ? `<small>${html(words.lastOk + readAt(c, selected.observed, now))}</small>` : '';
  if (keptAfterFailure(selected)) {
    if (needsUpdate && !c.appearance.teCanUpdate) {
      return `<h2>${label}${last}</h2><button type="button" data-primary data-act="subscriptions">${subscriptions}</button>`;
    }
    const update = (needsUpdate || code === 'update_required') && c.appearance.teCanUpdate;
    return `<h2>${label}${last}</h2><button type="button" data-primary data-act="${update ? 'update' : 'retry'}">${c.text(update ? 'checkUpdates' : 'retry')}</button>`;
  }
  const action = savedKey || keychain || privacy || linked || (format && !c.appearance.teCanUpdate) ? 'subscriptions' : permission ? 'permission' : format ? 'update' : 'retry';
  const hint = savedKey ? words.savedKeyHint : keychain ? words.keychainHint : privacy ? words.subscriptionPermissionsHint : linked ? words.linkedFile : denied ? words.providerDenied : permission ? words.permissionHint :
    format ? (c.appearance.teCanUpdate ? words.updateHint : teEdgeWords[c.appearance.locale].formatSettings) : signIn || keychainBusy ? '' : words.networkHint;
  // #2592: only where the page draws kept numbers; a wallet has no window, and its balance is not on this page.
  const kept = selected.windows.some(window => window.remaining !== null);
  const note = kept ? words.greyedUntilRead : signIn ? words.expiredUntilSignIn : '';
  return `<h2><span class="te-badge">?</span> ${label}${last}</h2>
      ${note ? `<p class="te-muted">${note}</p>` : ''}
      ${hint ? `<p>${hint}</p>` : ''}<button type="button" data-primary data-act="${action}">${action === 'subscriptions' ? subscriptions :
      (permission ? words.openSystemSettings : format ? c.text('checkUpdates') : words.retry) + ' ⏎'}</button>
      ${action === 'subscriptions' || !kept ? '' : `<button type="button" class="te-outline" data-act="subscriptions">${subscriptions}</button>`}`;
}

/** #2030: the approved block for a Mac with no supported tool. The quota pages and the first-run page draw the same one. */
export function noToolHTML(locale: keyof typeof teFirstRunWords, keyAttributes: string, glance = false) {
  const words = teFirstRunWords[locale];
  return `<section class="te-empty-state" data-role="te-no-tool" aria-labelledby="te-empty-title">
    <div class="te-empty-intro"><h2 id="te-empty-title" data-role="te-empty">${words.addTool}</h2>
      <p class="te-muted">${glance ? words.emptyNoneGlance : words.emptyNone}</p></div>
    <p><span class="te-muted">${words.emptyLocal}</span> ${html(localToolNames(locale).join(words.toolSeparator))}</p>
    <p><span class="te-muted">${words.emptyKey}</span> ${html(keyToolNames(locale).join(words.toolSeparator))}</p>
    <div class="te-empty-actions te-empty-start"><button type="button" data-primary ${keyAttributes}>${words.emptyStart} ⏎</button></div>
    <hr><p class="te-muted">${words.emptyDoctorNone}</p>
    <code>${DOCTOR_COMMAND}</code></section>`;
}

/** The shared quota empty state for Glance and the Deck. */
export function emptyState(c: TE) {
  const locale = c.appearance.locale, words = teFirstRunWords[locale];
  const found = foundTools(c.detected ?? []);
  // #2030: "no supported tool" needs a finished detection that found nothing. The host leaves a tool that already reads out
  // of its list, so only an idle list proves there is none.
  if (!found.length && c.detectedIdle && c.detected.length) return noToolHTML(locale, 'data-act="subscriptions"', c.glance);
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
