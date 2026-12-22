// SPDX-License-Identifier: MIT
import { teCommonWords } from '../../../strings/te/common.js';
import { teQuotaWords } from '../../../strings/te/quota.js';
import { teEdgeWords } from '../../../strings/te/quota.js';
import { teSubscriptionWords } from '../../../strings/te/subscriptions.js';
import { DOCTOR_COMMAND, foundTools } from '../../../first-run-guide.js';
import type { QuotaRow } from '../quota.js';
import type { TE } from '../state.js';
import { escapeHTML as html } from '../tape.js';

export function unread(c: TE, selected: QuotaRow) {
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
  const last = Number.isFinite(selected.observed) ? teQuotaWords[c.appearance.locale].lastSuccessful + c.shortTime(selected.observed) : '';
  return `<h2><span class="te-badge">?</span> ${label}<small>${html(last)}</small></h2>
      ${last ? '' : `<p class="te-muted">${teQuotaWords[c.appearance.locale].noPrevious}</p>`}
      <p>${hint}</p><button type="button" data-primary data-act="${action}">${action === 'subscriptions' ?
      teCommonWords[c.appearance.locale].subscriptions : (permission ? teQuotaWords[c.appearance.locale].openSystemSettings :
      format ? c.text('checkUpdates') : c.text('retry')) + ' ⏎'}</button>
      ${action === 'subscriptions' ? '' : `<button type="button" class="te-outline" data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`}`;
}

/** #2030: true only when the host's detection is in and found no supported tool. It leaves a tool that already reads out of
 *  its list, so only an idle list proves there is none. The Deck's Quota page alone has room for the block. */
export function noToolFound(c: TE) {
  return !c.glance && c.screenPage === 0 && c.detectedIdle && c.detected.length > 0 && !foundTools(c.detected).length;
}

/** #2030: the Deck's first-run block when there is no subscription and no supported tool. */
export function noTool(c: TE) {
  const words = teEdgeWords[c.appearance.locale], routes = teSubscriptionWords[c.appearance.locale];
  return `<section class="te-no-tool" data-role="te-no-tool"><h2>${words.noSubscriptions}</h2>
      <p class="te-muted">${words.noTool}</p>
      <p><span class="te-muted">${routes.localName}</span> ${words.localTools}</p>
      <p><span class="te-muted">${routes.keyName}</span> ${words.keyTools}</p>
      <button type="button" data-primary data-act="subscriptions">${words.connect} ⏎</button>
      <hr>
      <p class="te-muted">${words.runDoctor}</p>
      <code>${DOCTOR_COMMAND}</code></section>`;
}
