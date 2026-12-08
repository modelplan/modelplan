// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {accountWorkingUntil,nextSessionActivityDeadline,workingLampFaders,workingLampFadersForDeck,workingSignature} from '../../../cockpit/.tmp/compiled/src/session-activity.js';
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
 Object.assign(row,{consent:'allowed',state:'fresh',expiresAt:iso(NOW+3600000)});acct.freshUntil=iso(NOW+3600000);
 acct.activity=account([{subscriptionRef:acct.subscriptionRef}]).activity.map(a=>({...a,subscriptionRef:acct.subscriptionRef}));
 data.details={...(data.details??{}),sessions:[],sessionCoverage:'recording-off'};
 assert.equal(nextSessionActivityDeadline(data,NOW),NOW+60000);
});

// The fader session lamp: account working, no bound running session -> the latest model's fader lamp lights.
function lampData(sessions,recent){
 const data=structuredClone(visualFixture().data);
 const row=data.projection.rows.find(r=>r.accounts.some(a=>a.subscriptionRef)),acct=row.accounts.find(a=>a.subscriptionRef);
 acct.valueState='current';
 Object.assign(row,{consent:'allowed',state:'fresh',expiresAt:iso(NOW+3600000)});acct.freshUntil=iso(NOW+3600000);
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

// macrev2 round 1 (#1489 @8d795fdd): the verdict follows the widget's freshness rule, expires its lamp, ignores unknown-model sessions.
test('-1 the widget freshness rule: freshUntil, row expiry, row state and consent end the verdict',()=>{
 const row={consent:'allowed',state:'fresh',expiresAt:iso(NOW+30000)};
 assert.equal(accountWorkingUntil(account([{}],{freshUntil:iso(NOW+40000)}),NOW,row),NOW+30000);
 assert.equal(accountWorkingUntil(account([{}],{freshUntil:iso(NOW+10000)}),NOW,row),NOW+10000);
 assert.equal(accountWorkingUntil(account([{}],{freshUntil:iso(NOW-1)}),NOW,row),null);
 assert.equal(accountWorkingUntil(account([{}]),NOW,{...row,expiresAt:iso(NOW-1)}),null);
 assert.equal(accountWorkingUntil(account([{}]),NOW,{...row,state:'stale'}),null);
 assert.equal(accountWorkingUntil(account([{}]),NOW,{...row,consent:'denied'}),null);
});
function wired(sessions,over={}){
 const data=structuredClone(visualFixture().data);
 const row=data.projection.rows.find(r=>r.accounts.some(a=>a.subscriptionRef)),acct=row.accounts.find(a=>a.subscriptionRef);
 Object.assign(row,{consent:'allowed',state:'fresh',expiresAt:iso(NOW+3600000)});
 Object.assign(acct,{valueState:'current',freshUntil:iso(NOW+60000),...over});
 acct.activity=account([{}]).activity.map(a=>({...a,subscriptionRef:acct.subscriptionRef,expiresAt:iso(NOW+600000)}));
 data.details={...(data.details??{}),sessions,recentSessions:[]};
 return {data,ref:acct.subscriptionRef};
}
test('-1 nozzle and cockpit clock end with the account freshUntil',()=>{
 const {data,ref}=wired([]);
 assert.equal(workingSignature(data,NOW),ref);
 assert.equal(nextSessionActivityDeadline(data,NOW),NOW+60000);
 assert.equal(workingSignature(data,NOW+60000),'');
});
test('-2 the fallback lamp is gone at the deadline tick (the signature changes, forcing a re-render)',()=>{
 const {data,ref}=wired([]);
 const faders=[{id:'m1',accounts:[ref]}];
 assert.equal(workingLampFaders(data,NOW,faders).size,1);
 assert.notEqual(workingSignature(data,NOW),workingSignature(data,NOW+61000));
 assert.equal(workingLampFaders(data,NOW+61000,faders).size,0);
});
test('-3 a running session with the unknown model does not suppress the fallback lamp',()=>{
 const {ref,data:probe}=wired([]);void probe;
 const run=model=>wired([{state:'running',subscriptionRef:ref,model,sessionRef:'s9',source:'codex',lastObservedAt:iso(NOW)}]).data;
 const faders=[{id:'m1',accounts:[ref]}];
 assert.equal(workingLampFaders(run('unknown'),NOW,faders).size,1);
 assert.equal(workingLampFaders(run('m1'),NOW,faders).size,0);
});
// AUD-02 (auto-audit 2026-12-06): an unknown-model running session whose unlisted fader is rendered lights that fader only.
test('AUD-02 an unlisted fader showing the running session suppresses the fallback on the published faders',()=>{
 const {ref}=wired([]);
 const data=wired([{state:'running',subscriptionRef:ref,model:'unknown',modelDisplay:'Mystery 9',sessionRef:'s9',source:'codex',lastObservedAt:iso(NOW)}]).data;
 const faders=[{id:'m1',accounts:[ref]},{id:'m2',accounts:[ref]},{id:'unlisted:Mystery 9',accounts:[ref]}];
 assert.equal(workingLampFaders(data,NOW,faders).size,0);
 // Without the unlisted fader the fallback still applies.
 assert.equal(workingLampFaders(data,NOW,faders.slice(0,2)).size,2);
});
// macrevb-1542-1: the unlisted fader suppresses the fallback only when the deck renders it (pin order / display limit).
test('AUD-02 an unlisted fader outside the rendered deck does not suppress the fallback',()=>{
 const {ref}=wired([]);
 const data=wired([{state:'running',subscriptionRef:ref,model:'unknown',modelDisplay:'Mystery 9',sessionRef:'s9',source:'codex',lastObservedAt:iso(NOW)}]).data;
 const faders=[{id:'m1',accounts:[ref]},{id:'m2',accounts:[ref]},{id:'unlisted:Mystery 9',accounts:[ref]}];
 const fallback=workingLampFadersForDeck(data,NOW,faders,()=>['m1','m2']);
 assert.deepEqual([...fallback.keys()].sort(),['m1','m2']);
 // Shown (Show All Models, or inside the limit): the unlisted fader takes over, no duplicate lamps.
 const lamps=[];
 const taken=workingLampFadersForDeck(data,NOW,faders,l=>{lamps.push(l);return ['m1','m2','unlisted:Mystery 9'];});
 assert.equal(taken.size,0);assert.equal(lamps.length,1);assert.equal(lamps[0],taken);
});

// macrev2 round 2 (#1489 @a50038c0): the running-session branch follows the same freshness cap as the account verdict.
test('-1 a bound running session stops at the widget cutoff (freshUntil), nozzle and lamp together',async()=>{
 const {expireSessionActivity}=await import('../../../cockpit/.tmp/compiled/src/session-activity.js');
 const {data,ref}=wired([]);
 const acct=data.projection.rows.flatMap(r=>r.accounts).find(a=>a.subscriptionRef===ref);
 data.details.sessions=[{state:'running',subscriptionRef:ref,model:'m1',sessionRef:'s1',source:'codex',lastObservedAt:iso(NOW)}];
 // The turn outlives account freshness (activity expires at NOW+600000, freshUntil at NOW+60000).
 assert.equal(expireSessionActivity(data,NOW).details.sessions[0].state,'running');
 assert.equal(nextSessionActivityDeadline(data,NOW),NOW+60000);
 assert.equal(expireSessionActivity(data,NOW+60000).details.sessions[0].state,'idle');
 assert.equal(workingSignature(data,NOW+60000),'');
 void acct;
});

// macrev2 round 3 (#1489 @ce74cddb): a running session whose model has no fader in the publication lights nothing.
test('-3 a running session naming a model with no fader does not suppress the fallback lamp',()=>{
 const {ref}=wired([]);
 const data=wired([{state:'running',subscriptionRef:ref,model:'not-published',sessionRef:'s9',source:'codex',lastObservedAt:iso(NOW)}]).data;
 const faders=[{id:'m1',accounts:[ref]}];
 assert.deepEqual([...workingLampFaders(data,NOW,faders)].map(e=>e[0]),['m1']);
});
