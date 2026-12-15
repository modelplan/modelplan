// SPDX-License-Identifier: MIT
// 12-03 reset/calendar design (LIFECYCLE.md; D466, D537, D530): one stage and one account note per reset event, computed
// from the published event, the clock and this Mac's own reading only, so a second Mac that missed earlier states lands
// on the current one.
import test from 'node:test';
import assert from 'node:assert/strict';
import {resetState,createReserveLedger,remindsAttention,NO_EVIDENCE,pendingUntil,undated} from '../../../cockpit/.tmp/compiled/src/reset-lifecycle.js';

const H=3_600_000,T=Date.parse('2026-12-04T08:00:00Z'),iso=t=>new Date(t).toISOString();
const ev=(id,status,extra={})=>({version:1,id,rowId:'codex',provider:'openai',kind:'direct_reset',status,publishedAt:iso(T),expiresAt:iso(T+30*24*H),source:{kind:'publication',publicationId:'p'},...extra});
const exact=at=>({from:iso(at),through:iso(at),precision:'exact'});
const fresh=(extra={})=>({readable:true,fresh:true,weeklyPeriodStart:null,reserveCount:null,reserveBaseline:null,...extra});

test('D537 an announcement walks announced, due (last 24 h), awaiting (past its time) and expires 24 h after its time',()=>{
 const a=ev('a','announced',{schedule:exact(T+48*H)});
 assert.equal(resetState(a,T+H).stage,'announced');
 assert.equal(resetState(a,T+24*H-1).stage,'announced');
 assert.equal(resetState(a,T+24*H).stage,'due','the last 24 hours (D537)');
 assert.equal(resetState(a,T+48*H).stage,'awaiting','past its time, not confirmed: awaiting confirmation');
 assert.equal(resetState(a,T+72*H-1).stage,'awaiting');
 assert.equal(resetState(a,T+72*H).stage,'expired','the pending record is kept 24 h past its time');
});

test('a date-only schedule makes no midnight countdown; an undated announcement is kept 48 h',()=>{
 const d=ev('d','announced',{schedule:{from:iso(T+48*H),through:iso(T+48*H),precision:'date'}});
 assert.equal(resetState(d,T+47*H).stage,'announced');
 assert.equal(resetState(d,T+48*H+1).stage,'announced','a date is not a moment');
 const u=ev('u','announced');
 assert.equal(undated(u),true);assert.equal(pendingUntil(u),T+48*H);
 assert.equal(resetState(u,T+48*H-1).stage,'announced');assert.equal(resetState(u,T+48*H).stage,'expired');
 const short=ev('s','announced',{expiresAt:iso(T+2*H)});
 assert.equal(pendingUntil(short),T+2*H,'never past the event own expiry');
});

test('confirmed, this Mac still shows the old week: the note says so (and never claims a reset)',()=>{
 const c=ev('c','confirmed',{confirmedAt:iso(T+H)});
 const s=resetState(c,T+2*H,fresh({weeklyPeriodStart:T-5*24*H}));
 assert.deepEqual(s,{stage:'confirmed',note:'weeklyNotSeen'});
 assert.deepEqual(resetState(c,T+2*H,{...fresh(),fresh:false}),{stage:'confirmed',note:'readingStale'});
 assert.deepEqual(resetState(c,T+2*H,NO_EVIDENCE),{stage:'confirmed',note:'readingUnreadable'});
});

test('a fresh matching weekly period settles it; a period that began before the message does not',()=>{
 const c=ev('c','confirmed',{confirmedAt:iso(T+H),schedule:exact(T+H)});
 assert.deepEqual(resetState(c,T+2*H,fresh({weeklyPeriodStart:T+H+30_000})),{stage:'observed',note:'weeklyObserved'});
 assert.deepEqual(resetState(c,T+2*H,fresh({weeklyPeriodStart:T+H-30_000})),{stage:'observed',note:'weeklyObserved'},'60 s of clock skew');
 assert.equal(resetState(c,T+2*H,fresh({weeklyPeriodStart:T+H-5*60_000})).stage,'confirmed');
 assert.equal(resetState(c,T+2*H,{...fresh({weeklyPeriodStart:T+H+1}),fresh:false}).stage,'confirmed','a stale reading proves nothing');
});

test('a banked reset is seen only when a count read after the confirmation exceeds the count read before it',()=>{
 const c=ev('k','confirmed',{kind:'reset_credit',confirmedAt:iso(T+H)});
 assert.deepEqual(resetState(c,T+2*H,fresh({reserveCount:1,reserveBaseline:1})),{stage:'confirmed',note:'creditNotSeen'});
 assert.deepEqual(resetState(c,T+2*H,fresh({reserveCount:2,reserveBaseline:1})),{stage:'observed',note:'creditObserved'});
 assert.equal(resetState(c,T+2*H,fresh({reserveCount:2,reserveBaseline:null})).stage,'confirmed','no baseline: stays to be checked');
 assert.equal(resetState(c,T+2*H,fresh({reserveCount:5,reserveBaseline:null,weeklyPeriodStart:T+2*H})).stage,'confirmed','a weekly change is not a banked reset');
});

test('the reserve ledger compares the count before the confirmation with the one after it',()=>{
 const l=createReserveLedger();
 assert.deepEqual(l.around('x',T),{baseline:null,count:null});
 l.record('x',1,T-3*H);l.record('x',1,T-H);l.record('x',null,T-1);
 assert.deepEqual(l.around('x',T),{baseline:1,count:null});
 l.record('x',2,T+H);
 assert.deepEqual(l.around('x',T),{baseline:1,count:2});
 assert.deepEqual(l.around('y',T),{baseline:null,count:null},'another subscription is another ledger');
 l.record('x',2,T+H);// a repeated reading at the same time changes nothing
 assert.deepEqual(l.around('x',T),{baseline:1,count:2});
});

test('a Mac that missed the announcement shows the current stage directly, with the same answer on every Mac',()=>{
 const c=ev('c','confirmed',{confirmedAt:iso(T+H),confirms:'a'});
 const first=resetState(c,T+10*H,fresh({weeklyPeriodStart:T-24*H})),second=resetState(c,T+10*H,fresh({weeklyPeriodStart:T-24*H}));
 assert.deepEqual(first,second);assert.equal(first.stage,'confirmed');
 assert.equal(resetState(c,T+31*24*H).stage,'expired');
});

test('only announced, due and confirmed ask for attention',()=>{
 assert.deepEqual(['announced','due','awaiting','confirmed','observed','expired'].filter(remindsAttention),['announced','due','confirmed']);
});

test('ghglm-1589-3 an unscheduled direct reset is about its confirmation, never a period that began before it or in the future',()=>{
 const c=ev('d','confirmed',{publishedAt:iso(T),confirmedAt:iso(T+10*H)});
 assert.equal(resetState(c,T+12*H,fresh({weeklyPeriodStart:T+5*H})).stage,'confirmed','a routine restart between publication and confirmation is not the confirmed reset');
 assert.equal(resetState(c,T+12*H,fresh({weeklyPeriodStart:T+11*H})).stage,'observed');
 assert.equal(resetState(c,T+12*H,fresh({weeklyPeriodStart:T+13*H})).stage,'confirmed','a period cannot begin in the future');
});

test('the reserve ledger clear forgets every subscription',()=>{
 const l=createReserveLedger();l.record('x',1,T-H);l.record('y',2,T-H);
 l.clear();
 assert.deepEqual(l.around('x',T),{baseline:null,count:null});assert.deepEqual(l.around('y',T),{baseline:null,count:null});
});

// A10: one date-aware deadline. A date-only window ends with that whole day, so the record is kept 24 h past the END of the
// day: the calendar's pendingRetired and the lifecycle's pendingUntil agree at every instant, with the fixture crossing the
// boundary a date marker plus 24 h used to retire at.
test('A10 a date-only announcement retires with the lifecycle deadline, in the calendar too',async()=>{
 const {pendingRetired}=await import('../../../cockpit/.tmp/compiled/src/news-clock.js');
 const marker=T+48*H,d=ev('d','announced',{schedule:{from:iso(marker),through:iso(marker),precision:'date'},expiresAt:iso(marker+10*24*H)});
 assert.equal(pendingUntil(d),marker+48*H);
 for(const at of [marker+H,marker+30*H,marker+48*H-1,marker+48*H,marker+49*H]){
  assert.equal(pendingRetired(d,at),at>=pendingUntil(d),`at marker+${(at-marker)/H} h`);
 }
 const exactEv=ev('e','announced',{schedule:exact(marker),expiresAt:iso(marker+10*24*H)});
 for(const at of [marker+23*H,marker+24*H,marker+25*H])assert.equal(pendingRetired(exactEv,at),at>=pendingUntil(exactEv));
 const u=ev('u','announced',{expiresAt:iso(T+10*24*H)});
 for(const at of [T+47*H,T+48*H])assert.equal(pendingRetired(u,at),at>=pendingUntil(u));
});
