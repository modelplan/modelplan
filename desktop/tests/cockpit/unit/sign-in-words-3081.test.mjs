// SPDX-License-Identifier: MIT
// #3081: the first-run consent answers "Reads" with what is read, in both languages.
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';

linkCompiledStudy();
const {teSubscriptionWords}=await import('../../../cockpit/.tmp/compiled/src/strings/te/subscriptions.js');

test('the sign-in answer says what is read and where the places are listed',()=>{
  assert.equal(teSubscriptionWords.en.signIn,'The sign-in on this Mac, to ask for the quota. Places: Reading paths and Forget…');
  assert.equal(teSubscriptionWords['zh-CN'].signIn,'本机的登录信息，用来查额度；位置见「读取路径与忘记权限…」');
});
