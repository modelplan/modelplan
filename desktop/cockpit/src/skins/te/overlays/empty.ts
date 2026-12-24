// SPDX-License-Identifier: MIT
import { teCommonWords } from '../../../strings/te/common.js';
import { teQuotaWords } from '../../../strings/te/quota.js';
import { teEdgeWords } from '../../../strings/te/quota.js';
import { keptAfterFailure, readAt } from '../page.js';
import type { QuotaRow } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

export function unread(c: TE, selected: QuotaRow, now: number) {
  const code = selected.account?.lastFailure?.code ?? selected.row.reason.code;
  const keychain = code.startsWith('keychain_');
  const privacy = code === 'privacy_blocked';
  const permission = code === 'file_unreadable';
  const format = ['schema_changed', 'parse_error', 'update_required'].includes(code);
  const signedOut = ['login_expired', 'not_signed_in', 'http_401'].includes(code);
  const savedKey = code === 'saved_key_refused';
  const label = savedKey ? teQuotaWords[c.appearance.locale].savedKeyRefused : keychain ? teQuotaWords[c.appearance.locale].keychainAccess : (permission || privacy) ? c.text('permissions') :
    format ? c.text('vendorFormat') : signedOut ? c.text('signedOut') : c.text('network');
  const action = savedKey || keychain || privacy || (format && !c.appearance.teCanUpdate) ? 'subscriptions' : permission ? 'permission' : format ? 'update' : 'retry';
  const hint = savedKey ? teQuotaWords[c.appearance.locale].savedKeyHint : keychain ? teQuotaWords[c.appearance.locale].keychainHint : privacy ? teQuotaWords[c.appearance.locale].subscriptionPermissionsHint :
    permission ? teQuotaWords[c.appearance.locale].permissionHint : format ?
      (c.appearance.teCanUpdate ? teQuotaWords[c.appearance.locale].updateHint : teEdgeWords[c.appearance.locale].formatSettings) :
    signedOut ? teQuotaWords[c.appearance.locale].signInHint : teQuotaWords[c.appearance.locale].networkHint;
  // #2592: a kept reading stays on top in grey, so the block says what those numbers are instead of that there are none.
  // Only where the page draws one: a wallet has no window, and its balance is not on this page.
  const kept = keptAfterFailure(selected) && selected.windows.some(window => window.remaining !== null);
  const words = teQuotaWords[c.appearance.locale];
  const last = Number.isFinite(selected.observed) ? (kept ? words.lastOk : words.lastSuccessful) + readAt(c, selected.observed, now) : '';
  const note = kept ? words.greyedUntilRead : last ? '' : words.noPrevious;
  return `<h2><span class="te-badge">?</span> ${label}<small>${html(last)}</small></h2>
      ${note ? `<p class="te-muted">${note}</p>` : ''}
      <p>${hint}</p><button type="button" data-primary data-act="${action}">${action === 'subscriptions' ?
      teCommonWords[c.appearance.locale].subscriptions : (permission ? teQuotaWords[c.appearance.locale].openSystemSettings :
      format ? c.text('checkUpdates') : c.text('retry')) + ' ⏎'}</button>
      ${action === 'subscriptions' ? '' : `<button type="button" class="te-outline" data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`}`;
}
