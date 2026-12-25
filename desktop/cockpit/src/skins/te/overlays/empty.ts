// SPDX-License-Identifier: MIT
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
  const keychain = code.startsWith('keychain_');
  const privacy = code === 'privacy_blocked';
  const permission = code === 'file_unreadable';
  const format = ['schema_changed', 'parse_error', 'update_required'].includes(code);
  const signIn = ['login_expired', 'not_signed_in', 'http_401'].includes(code);
  const savedKey = code === 'saved_key_refused';
  const linked = code === 'file_linked', denied = code === 'http_403';
  const label = savedKey ? words.savedKeyRefused : keychain ? words.keychainAccess : permission || privacy ? c.text('permissions') : format ? c.text('vendorFormat') :
    signIn ? c.text(code === 'not_signed_in' ? 'signedOut' : 'signInExpired') : linked || denied ? c.text('cannotRead') : c.text('network');
  const last = Number.isFinite(selected.observed) ? `<small>${html(words.lastOk + readAt(c, selected.observed, now))}</small>` : '';
  if (keptAfterFailure(selected)) {
    const update = code === 'update_required' && c.appearance.teCanUpdate;
    return `<h2>${label}${last}</h2><button type="button" data-primary data-act="${update ? 'update' : 'retry'}">${c.text(update ? 'checkUpdates' : 'retry')}</button>`;
  }
  const action = savedKey || keychain || privacy || linked || (format && !c.appearance.teCanUpdate) ? 'subscriptions' : permission ? 'permission' : format ? 'update' : 'retry';
  const hint = savedKey ? words.savedKeyHint : keychain ? words.keychainHint : privacy ? words.subscriptionPermissionsHint : linked ? words.linkedFile : denied ? words.providerDenied : permission ? words.permissionHint :
    format ? (c.appearance.teCanUpdate ? words.updateHint : teEdgeWords[c.appearance.locale].formatSettings) : signIn ? '' : words.networkHint;
  // #2592: only where the page draws kept numbers; a wallet has no window, and its balance is not on this page.
  const kept = selected.windows.some(window => window.remaining !== null);
  const note = kept ? words.greyedUntilRead : signIn ? words.expiredUntilSignIn : '';
  return `<h2><span class="te-badge">?</span> ${label}${last}</h2>
      ${note ? `<p class="te-muted">${note}</p>` : ''}
      ${hint ? `<p>${hint}</p>` : ''}<button type="button" data-primary data-act="${action}">${action === 'subscriptions' ? subscriptions :
      (permission ? words.openSystemSettings : format ? c.text('checkUpdates') : words.retry) + ' ⏎'}</button>
      ${action === 'subscriptions' || !kept ? '' : `<button type="button" class="te-outline" data-act="subscriptions">${subscriptions}</button>`}`;
}
