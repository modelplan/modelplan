// SPDX-License-Identifier: MIT
import { teFirstRunWords } from '../../../strings/te/first-run.js';
import { foundTools } from '../../../first-run-guide.js';
import { teConsentWords } from '../../../strings/te/consent.js';
import { teCommonWords } from '../../../strings/te/common.js';
import { teQuotaWords } from '../../../strings/te/quota.js';
import { teEdgeWords } from '../../../strings/te/quota.js';
import { PAGE_SIZE, type QuotaRow } from '../quota.js';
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

/** The shared quota empty state for Glance and the Deck. */
export function emptyState(c: TE) {
  const locale = c.appearance.locale, words = teFirstRunWords[locale];
  const found = foundTools(c.detected ?? []);
  const start = c.glance ? 0 : c.page * PAGE_SIZE;
  const shown = found.slice(start, start + 2);
  const connect = shown.map((tool, index) => {
    const primary = index === 0;
    const review = primary && !c.glance;
    const label = review ? teConsentWords[locale].reviewFirst(tool.name) :
      words.emptyConnect.replace('{name}', () => tool.name) + (primary ? ' ⏎' : '');
    return `<button type="button" ${primary ? 'data-primary' : 'class="te-outline"'}
      data-act="${review ? 'consent-disclosure' : 'consent-review'}:${html(tool.id)}">${html(label)}</button>`;
  }).join('');
  const lead = found.length ? words.emptyFound.replace('{names}', () => found.map(tool => tool.name).join(words.toolSeparator)) : words.emptyNone;
  const routes = found.length ?
    `<div class="te-empty-actions">${connect}</div>
      <p class="te-muted">${words.emptyOther}</p>
      <div class="te-empty-actions"><button type="button" class="te-outline" data-act="subscriptions">${words.emptyManage}</button></div>` :
    `<p><span class="te-muted">${words.emptyLocal}</span> ${['Codex', 'Claude Code', 'ZCode', 'Antigravity', 'Gemini CLI'].join(words.toolSeparator)}</p>
      <p><span class="te-muted">${words.emptyKey}</span> ${['Kimi', 'DeepSeek'].join(words.toolSeparator)}</p>
      <div class="te-empty-actions te-empty-start"><button type="button" data-primary data-act="subscriptions">${words.emptyStart} ⏎</button></div>`;
  return `<section class="te-empty-state" aria-labelledby="te-empty-title">
    <div class="te-empty-intro"><h2 id="te-empty-title" data-role="te-empty">${teEdgeWords[locale].noSubscriptions}</h2>
      <p class="te-muted">${html(lead)}</p></div>
    ${routes}
    <hr><p class="te-muted">${found.length ? words.emptyDoctor : words.emptyDoctorNone}</p>
    <code>modelplan doctor</code></section>`;
}
