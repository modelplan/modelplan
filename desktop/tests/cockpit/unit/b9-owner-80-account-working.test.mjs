// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {accountWorkingUntil,nextSessionActivityDeadline,workingLampFaders} from '../../../cockpit/.tmp/compiled/src/session-activity.js';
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

// The fader session lamp: account working, no bound running session -> the latest model's fader lamp lights.
function lampData(sessions,recent){
 const data=structuredClone(visualFixture().data);
 const row=data.projection.rows.find(r=>r.accounts.some(a=>a.subscriptionRef)),acct=row.accounts.find(a=>a.subscriptionRef);
 acct.valueState='current';
 acct.activity=account([{}]).activity.map(a=>({...a,subscriptionRef:acct.subscriptionRef}));
 data.details={...(data.details??{}),sessions,recentSessions:recent};
 return {data,ref:acct.subscriptionRef};
}
test('lamp: account working, no bound running session',()=>{
 const probe=lampData([],[]);
 const ref=probe.ref,mk=(model,ago)=>({subscriptionRef:ref,model,lastObservedAt:iso(NOW-ago)});
 const {data}=lampData([],[mk('m-old',9e5),mk('m-new',1e4)]);
 const faders=[{id:'m-old',accounts:[ref]},{id:'m-new',accounts:[ref]},{id:'other',accounts:['ffffffffffffffff']}];
 assert.deepEqual([...workingLampFaders(data,NOW,faders)],[['m-new',[ref]]]);
 // No identifiable model: every fader linked to the subscription.
 const none=lampData([],[]).data;
 assert.deepEqual([...workingLampFaders(none,NOW,faders)].map(e=>e[0]),['m-old','m-new']);
 // A bound running session row already lights its own lamp: the verdict adds none.
 const bound=lampData([{state:'running',subscriptionRef:ref,model:'m-old',sessionRef:'s1',source:'codex',lastObservedAt:iso(NOW)}],[]).data;
 assert.equal(workingLampFaders(bound,NOW,faders).size,0);
 // Not working: nothing.
 assert.equal(workingLampFaders(data,NOW+120000,faders).size,0);
});
