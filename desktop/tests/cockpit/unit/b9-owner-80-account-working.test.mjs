// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {accountWorkingUntil,nextSessionActivityDeadline} from '../../../cockpit/.tmp/compiled/src/session-activity.js';
import {visualFixture} from '../visual-fixture.mjs';

// b9-owner-80: the nozzle burns from the same verified account activity that spins the Quota Widget ring, with
// no bound session needed (#1377 made the cockpit wait for a bound, consent-fenced session row).
const NOW=Date.parse('2026-12-04T10:00:00Z'),iso=ms=>new Date(ms).toISOString();
function account(activity,over={}){
 const ref='0123456789abcdef';
 return {subscriptionRef:ref,valueState:'current',activity:activity.map(a=>({sessionRef:'s1',subscriptionRef:ref,bindingVerified:true,phase:'model',recordAt:iso(NOW-1000),expiresAt:iso(NOW+60000),...a})),...over};
}
test('a verified live turn works the account with no session row',()=>{
 assert.equal(accountWorkingUntil(account([{}]),NOW),NOW+60000);
});
test('the Dock admission rules apply',()=>{
 assert.equal(accountWorkingUntil(account([{bindingVerified:false}]),NOW),null);
 assert.equal(accountWorkingUntil(account([{subscriptionRef:'ffffffffffffffff'}]),NOW),null);
 assert.equal(accountWorkingUntil(account([{}],{valueState:'retained'}),NOW),null);
 assert.equal(accountWorkingUntil(account([{expiresAt:iso(NOW-1)}]),NOW),null);
 assert.equal(accountWorkingUntil(account([{recordAt:iso(NOW+5000)}]),NOW),null);
 assert.equal(accountWorkingUntil(account([{phase:'finished',recordAt:iso(NOW-1000),expiresAt:iso(NOW+60000)}]),NOW),NOW+1000);
 assert.equal(accountWorkingUntil(account([{phase:'finished',recordAt:iso(NOW-3000)}]),NOW),null);
});
test('the cockpit clock wakes at the end of an account-only turn',()=>{
 const data=structuredClone(visualFixture().data);
 const row=data.projection.rows.find(r=>r.accounts.some(a=>a.subscriptionRef));
 const acct=row.accounts.find(a=>a.subscriptionRef);
 acct.valueState='current';
 acct.activity=account([{subscriptionRef:acct.subscriptionRef}]).activity.map(a=>({...a,subscriptionRef:acct.subscriptionRef}));
 data.details={...(data.details??{}),sessions:[],sessionCoverage:'recording-off'};
 assert.equal(nextSessionActivityDeadline(data,NOW),NOW+60000);
});
