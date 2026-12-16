// SPDX-License-Identifier: MIT
import { teCommonWords } from '../../../strings/te/common.js';
import { teQuotaWords } from '../../../strings/te/quota.js';
import { teEdgeWords } from '../../../strings/te/quota.js';
import { teFirstRunWords } from '../../../strings/te/first-run.js';
import { foundTools } from '../../../first-run-guide.js';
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
      <p class="te-muted">${last ? teQuotaWords[c.appearance.locale].retainedNote :
      teQuotaWords[c.appearance.locale].noPrevious}</p>
      <p>${hint}</p><button type="button" data-primary data-act="${action}">${action === 'subscriptions' ?
      teCommonWords[c.appearance.locale].subscriptions : (permission ? teQuotaWords[c.appearance.locale].openSystemSettings :
      format ? c.text('checkUpdates') : c.text('retry')) + ' ⏎'}</button>
      ${action === 'subscriptions' ? '' : `<button type="button" class="te-outline" data-act="subscriptions">${teCommonWords[c.appearance.locale].subscriptions}</button>`}`;
}

/** P2-44: the empty state Glance and the Deck share. It names what this Mac has (one key to that tool's consent), then Subscriptions and the doctor command. */
export function emptyState(c: TE) {
  const locale = c.appearance.locale, words = teFirstRunWords[locale];
  const found = foundTools(c.detected ?? []);
  const shown = found.slice(0, 3);
  const connect = shown.map((tool, index) => `<button type="button" ${index === 0 ? 'data-primary' : 'class="te-outline"'} data-act="consent-review:${html(tool.id)}">${
    html(words.emptyConnect.replace('{name}', () => tool.name))}</button>`).join('');
  const lead = found.length > 1 ? `<p class="te-muted">${html(words.emptyFound.replace('{n}', String(found.length)))}</p>` :
    found.length ? '' : `<p class="te-muted">${teEdgeWords[locale].empty}</p>`;
  return `<h2 data-role="te-empty">${teEdgeWords[locale].noSubscriptions}</h2>${lead}${connect}<button type="button" class="te-outline" data-act="subscriptions">${
    words.emptyManage}</button><p class="te-muted te-doctor">${html(words.emptyDoctor)}</p>`;
}
