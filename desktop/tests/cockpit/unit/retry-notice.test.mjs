// SPDX-License-Identifier: MIT
// #3344: a press of Retry that starts no read is answered on the row of the subscription list.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { subscriptionPanel, validSubscriptions } = await import('../../../cockpit/.tmp/compiled/src/skins/te/subscriptions.js');
const tool = { id: 'kiro', tool: 'kiro', name: 'Kiro', plan: '', last: '', location: '', attached: true, status: 'failed',
  routes: ['local'], actions: ['retry'], reason: 'rpc_error', reasonLabel: '' };
const body = row => subscriptionPanel(() => {}).render({ subscriptionTools: [row] }, 'en').body;

test('the answer to Retry stands on the row, escaped, beside the button', () => {
  const pressed = { ...tool, notice: 'Retries at 14:06 <b>' };
  assert.equal(validSubscriptions({ subscriptionTools: [pressed] }), true);
  assert.match(body(pressed), /<small role="status">Retries at 14:06 &lt;b&gt;<\/small>/);
  assert.match(body(pressed), /data-sub-action="retry" data-sub-id="kiro"/);
  assert.doesNotMatch(body(tool), /role="status"/);
});

test('a signed-out row keeps the sign-in line and shows the answer under it', () => {
  const signedOut = { ...tool, status: 'signed-out', reason: 'not_signed_in', reasonLabel: 'Not signed in',
    reasonStep: 'Not signed in to Kiro. ModelPlan reads it after you sign in.', notice: 'Retries at 14:06' };
  assert.match(body(signedOut), /<small>Not signed in<\/small><small role="status">Retries at 14:06<\/small>/);
  assert.doesNotMatch(body(signedOut), /Sign in from Terminal first/);
  assert.match(body({ ...tool, status: 'signed-out', reason: 'not_signed_in', notice: 'Retries at 14:06' }),
    /<small>Sign in from Terminal first<\/small><small role="status">Retries at 14:06<\/small>/);
  assert.doesNotMatch(body({ ...tool, notice: 'Retries at 14:06' }), /Sign in from Terminal first/);
});

test('an admitted retry keeps the last read time beside the cause and the retry key', () => {
  for (const [locale, notice, last] of [['en', 'Reading…', 'Last read'], ['zh-CN', '正在读取…', '上次读到']]) {
    const row = { ...tool, notice, last: '09:20' };
    const html = subscriptionPanel(() => {}).render({ subscriptionTools: [row] }, locale).body;
    const status = html.split('class="te-sub-status"')[1].split('class="te-sub-row-action"')[0];
    assert.ok(status.includes(last + ' 09:20'));
    assert.ok(status.includes('<small role="status">' + notice + '</small>'));
    assert.match(html, /data-sub-action="retry" data-sub-id="kiro"/);
    const hidden = subscriptionPanel(() => {}).render({ subscriptionTools: [{ ...row, dismissed: true }] }, locale).body;
    assert.doesNotMatch(hidden, /09:20|role="status"/);
  }
});

test('a hidden row and a malformed answer show nothing', () => {
  assert.doesNotMatch(body({ ...tool, dismissed: true, notice: 'Retries' }), /role="status"/);
  for (const notice of [7, 'x'.repeat(181)]) assert.equal(validSubscriptions({ subscriptionTools: [{ ...tool, notice }] }), false);
});
