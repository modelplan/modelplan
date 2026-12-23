// SPDX-License-Identifier: MIT
import { teCommonWords } from '../../../strings/te/common.js';
import { teQuotaWords } from '../../../strings/te/quota.js';
import { teEdgeWords } from '../../../strings/te/quota.js';
import { readAt } from '../page.js';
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
  const label = keychain ? teQuotaWords[c.appearance.locale].keychainAccess : (permission || privacy) ? c.text('permissions') :
    format ? c.text('vendorFormat') : signedOut ? c.text('signedOut') : c.text('network');
  const action = keychain || privacy || (format && !c.appearance.teCanUpdate) ? 'subscriptions' : permission ? 'permission' : format ? 'update' : 'retry';
  const hint = keychain ? teQuotaWords[c.appearance.locale].keychainHint : privacy ? teQuotaWords[c.appearance.locale].subscriptionPermissionsHint :
    permission ? teQuotaWords[c.appearance.locale].permissionHint : format ?
      (c.appearance.teCanUpdate ? teQuotaWords[c.appearance.locale].updateHint : teEdgeWords[c.appearance.locale].formatSettings) :
    signedOut ? teQuotaWords[c.appearance.locale].signInHint : teQuotaWords[c.appearance.locale].networkHint;
  const last = Number.isFinite(selected.observed) ? teQuotaWords[c.appearance.locale].lastSuccessful + readAt(c, selected.observed, now) : '';
  return `<h2><span class="te-badge">?</span> ${label}<small>${html(last)}</small></h2>
      ${last ? '' : `<p class="te-muted">${teQuotaWords[c.appearance.locale].noPrevious}</p>`}
      <p>${hint}</p><button type="button" data-primary data-act="${action}">${action === 'subscriptions' ?
      teCommonWords[c.appearance.locale].subscriptions : (permission ? teQuotaWords[c.appearance.locale].openSystemSettings :
      format ? c.text('checkUpdates') : c.text('retry')) + ' ⏎'}</button>
      ${action === 'subscriptions' ? '' : `<button type="button" class="te-outline" data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`}`;
}
