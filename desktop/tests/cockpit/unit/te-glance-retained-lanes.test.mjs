// SPDX-License-Identifier: MIT
// #2518: the Glance keeps the lane and the reset markers of a retained reading, marked as the Deck marks them.
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {sampleWithDetails} from '../fixture.mjs';
import {withQuotaDisplay} from '../quota-display-fixture.mjs';

linkCompiledStudy();
const {quotaRows}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const {tapeHTML}=await import('../../../cockpit/.tmp/compiled/src/skins/te/tape.js');
const {quotaEvents}=await import('../../../cockpit/.tmp/compiled/src/skins/te/glance.js');

const now=Date.parse('2026-11-04T12:00:00Z');
const at=minutes=>new Date(now+minutes*60_000).toISOString();
const sessionReset=now+2*3_600_000,weeklyReset=now+3*86_400_000;

// One Codex subscription with a 5-hour and a weekly window, both read at `observed` minutes from now.
function reading(observed,change=()=>{}){
 const data=sampleWithDetails();
 const row=data.projection.rows[0],account=row.accounts[0],seed=account.windows[0];
 data.projection.rows=[row];
 row.state='fresh';row.expiresAt=null;
 Object.assign(account,{observedAt:at(observed),freshUntil:at(60),valueState:'current'});
 account.windows=[['five','session',18_000,'5 hours',50,sessionReset],['week','weekly',604_800,'Week',90,weeklyReset]]
  .map(([id,role,durationSeconds,name,remainingPercent,reset])=>({...seed,id,role,durationSeconds,label:{en:name,zh:name},
   remainingPercent,resetsAt:new Date(reset).toISOString(),current:true,validUntil:at(60),displayUntil:null}));
 data.details.resetEvents=[];
 change(data,row,account);
 return data;
}

// A direct reset announced for 24 hours from now.
const announced=row=>({id:'announced',rowId:row.id,kind:'direct_reset',status:'announced',planIds:null,
 schedule:{precision:'deadline',from:at(24*60),through:at(24*60)},expiresAt:at(48*60),source:{links:[]}});

// The strip as glanceConclusion draws it: the 7-day range with the compact lane mark. One entry per lane.
function lanes(data,selected=false){
 const rows=quotaRows(withQuotaDisplay(data),now);
 const html=tapeHTML(data,rows,selected?rows[0]:undefined,now,'7d','en',name=>name.en,undefined,row=>row.row.id);
 return html.split('data-role="tape-lane"').slice(1).map(lane=>{
  const marks=[...lane.matchAll(/class="te-tape-([a-z-]+)" data-tip="[^"]*" data-tape-left="([\d.]+)%"/g)];
  return {kinds:marks.map(([,kind])=>kind),pins:marks.filter(([,kind])=>kind==='retained-reset').map(([,,left])=>+left)};
 });
}
const left=reset=>+((reset-now)/(7*86_400_000)*100).toFixed(3);

test('TS-15 a stale reading keeps its Glance lane and reset markers, none of them current',()=>{
 const data=reading(-25);
 const [lane,...rest]=lanes(data);
 assert.equal(rest.length,0);
 assert.deepEqual(lane.kinds,['retained','retained-reset','retained-reset']);
 assert.deepEqual(lane.pins,[left(sessionReset),left(weeklyReset)]);
 // The same reading stays out of the Glance's event list.
 assert.deepEqual(quotaEvents({model:{data},glance:true},quotaRows(withQuotaDisplay(data),now),now).ordered,[]);
});

test('All view: the lane of a stale reading keeps its announced reset',()=>{
 const data=reading(-25,(value,row)=>{value.details.resetEvents=[announced(row)];});
 const [lane,...rest]=lanes(data);
 assert.equal(rest.length,0);
 assert.deepEqual(lane.kinds,['retained','retained-reset','retained-reset','glance-announced']);
});

test('each window lane of a selected stale subscription keeps its own reset marker',()=>{
 const drawn=lanes(reading(-25),true);
 assert.deepEqual(drawn.map(lane=>lane.kinds),[['retained','retained-reset'],['retained','retained-reset']]);
 assert.deepEqual(drawn.map(lane=>lane.pins),[[left(sessionReset)],[left(weeklyReset)]]);
});

test('selected-subscription lanes: a kept window beside a current one is retained; the announced reset on its lane stays',()=>{
 const data=reading(-1,(value,row,account)=>{
  account.windows[0].current=false;
  account.windows[0].remainingPercent=95;
  value.details.resetEvents=[announced(row)];
 });
 const [kept,current]=lanes(data,true);
 assert.deepEqual(kept.kinds,['retained','retained-reset','glance-announced']);
 assert.ok(current.kinds.includes('available'),current.kinds.join());
 assert.ok(!current.kinds.some(kind=>kind.startsWith('retained')),current.kinds.join());
});

test('a failed read still draws no retained Glance lane, as on the Deck',()=>{
 const data=reading(-25,(value,row,account)=>{account.valueState='retained';account.lastFailure={code:'network',at:at(-1)};});
 assert.deepEqual(lanes(data).map(lane=>lane.kinds),[[]]);
});

test('D926: with several subscriptions a retained lane gains no 5-hour mark a current lane would not have',()=>{
 const two=observed=>reading(observed,(value,row)=>{
  const other=structuredClone(row);
  other.id='other';
  other.accounts[0].subscriptionRef='other';
  value.projection.rows.push(other);
 });
 // Current lanes mark the weekly reset only; going stale must not add the ordinary 5-hour one.
 assert.deepEqual(lanes(two(-1)).map(lane=>lane.kinds.filter(kind=>kind.endsWith('reset'))),[['reset'],['reset']]);
 const kept=lanes(two(-25));
 assert.deepEqual(kept.map(lane=>lane.kinds),[['retained','retained-reset'],['retained','retained-reset']]);
 assert.deepEqual(kept.map(lane=>lane.pins),[[left(weeklyReset)],[left(weeklyReset)]]);
});
