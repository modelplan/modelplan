// SPDX-License-Identifier: MIT
// #3344: a host's answer to Retry is checked before a page takes its snapshot.
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
const { validSubscriptions } = await import('../../../cockpit/.tmp/compiled/src/skins/te/subscriptions.js');
const tool = { id: 'kiro', tool: 'kiro', name: 'Kiro', plan: '', last: '', location: '', attached: true, status: 'failed',
  routes: ['local'], actions: ['retry'], reason: 'rpc_error', reasonLabel: '' };

test('a malformed answer to Retry is refused', () => {
  assert.equal(validSubscriptions({ subscriptionTools: [{ ...tool, notice: 'Retries at 14:06' }] }), true);
  for (const notice of [7, 'x'.repeat(181)]) assert.equal(validSubscriptions({ subscriptionTools: [{ ...tool, notice }] }), false);
});
