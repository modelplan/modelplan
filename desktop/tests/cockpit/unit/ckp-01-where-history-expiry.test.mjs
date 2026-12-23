// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {historyRunningUntil,nextSessionActivityDeadline} from '../../../cockpit/.tmp/compiled/src/session-activity.js';

// CKP-01: Where may call a history-only session running only before its ten-minute activity deadline.
const NOW=Date.parse('2026-12-04T10:00:00Z'),TEN=10*60_000,iso=ms=>new Date(ms).toISOString();
const session=(over={})=>({sessionRef:'s1',subscriptionRef:'sub1',running:true,lastObservedAt:iso(NOW),...over});
const data=(sessions,detail=[],range='today')=>({projection:{rows:[]},details:{sessions:detail},
 history:{usage:{today:{sessions:[]},recent7d:{sessions:[]},recent30d:{sessions:[]},[range]:{sessions}}}});

test('the exact expiry instant is not running',()=>{
 assert.equal(historyRunningUntil(session(),NOW+TEN-1),NOW+TEN);
 assert.equal(historyRunningUntil(session(),NOW+TEN),null);
});
test('an unflagged or future session is not running',()=>{
 assert.equal(historyRunningUntil(session({running:false}),NOW),null);
 assert.equal(historyRunningUntil(session(),NOW-1),null);
});
test('the clock wakes for history-only activity in every range, and only until it expires',()=>{
 for(const range of ['today','recent7d','recent30d'])assert.equal(nextSessionActivityDeadline(data([session()],[],range),NOW),NOW+TEN,range);
 assert.equal(nextSessionActivityDeadline(data([session()]),NOW+TEN),Infinity);
 const earlier=session({sessionRef:'s2',lastObservedAt:iso(NOW-60_000)});
 assert.equal(nextSessionActivityDeadline(data([session(),earlier]),NOW),NOW+TEN-60_000);
});
test('a detail row for the same session and subscription replaces the history flag',()=>{
 const detail=subscriptionRef=>[{sessionRef:'s1',subscriptionRef,state:'idle'}];
 assert.equal(nextSessionActivityDeadline(data([session()],detail('sub1')),NOW),Infinity);
 assert.equal(nextSessionActivityDeadline(data([session()],detail('sub2')),NOW),NOW+TEN);
});
