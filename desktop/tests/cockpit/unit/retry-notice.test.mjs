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
  const pressed = { ...tool, notice: 'Retries at 14:05:07 <b>' };
  assert.equal(validSubscriptions({ subscriptionTools: [pressed] }), true);
  assert.match(body(pressed), /<small role="status">Retries at 14:05:07 &lt;b&gt;<\/small>/);
  assert.match(body(pressed), /data-sub-action="retry" data-sub-id="kiro"/);
  assert.doesNotMatch(body(tool), /role="status"/);
  assert.match(body({ ...pressed, status: 'signed-out' }), /role="status"/);
});

test('a hidden row and a malformed answer show nothing', () => {
  assert.doesNotMatch(body({ ...tool, dismissed: true, notice: 'Retries' }), /role="status"/);
  for (const notice of [7, 'x'.repeat(181)]) assert.equal(validSubscriptions({ subscriptionTools: [{ ...tool, notice }] }), false);
});
