// SPDX-License-Identifier: MIT
// #3081: the first-run consent answers "Reads" with what is read, in both languages.
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';

linkCompiledStudy();
const {teSubscriptionWords}=await import('../../../cockpit/.tmp/compiled/src/strings/te/subscriptions.js');

test('the sign-in answer says what is read and where its permission is',()=>{
  assert.equal(teSubscriptionWords.en.signIn,'The sign-in on this Mac, to ask for the quota. Its permission is under Reading paths and saved permissions in Settings › Subscriptions.');
  assert.equal(teSubscriptionWords['zh-CN'].signIn,'本机的登录信息，用来查额度；权限见设置 › 订阅中的「读取路径与已保存权限」。');
});
