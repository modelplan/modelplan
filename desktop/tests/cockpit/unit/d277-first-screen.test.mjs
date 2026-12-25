// SPDX-License-Identifier: MIT
// Owner decision D277 (2026-11-16): a forecast run-out also counts without a reset time (CKP-ENG-26), and refresh crosses
// the bridge only as a typed member key (CKP-ENG-27). Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {runOutMinutes} from '../../../cockpit/.tmp/compiled/src/prototype-data-adapter.js';
import {CockpitBridge} from '../../../cockpit/.tmp/compiled/src/bridge.js';
import {appearance,capture,commands,pageId,source,shell,withoutDeadlines} from '../fixture.mjs';

globalThis.document??={documentElement:{}};
const NOW=Date.UTC(2026,10,16,12);

test('CKP-ENG-26 a forecast run-out counts when the window has no reset time; a known later reset still bounds it',()=>{
 // The clocks are moved by hand, so this models a client without windowDeadlinesV1 (no engine display deadline).
 const data=withoutDeadlines(capture()),row=data.projection.rows[0],acct=row.accounts[0],w=acct.windows[0],iso=m=>new Date(NOW+m*60000).toISOString();
 acct.valueState='current';Object.assign(w,{current:true,remainingPercent:60,validUntil:iso(30),resetsAt:null});
 data.details={...(data.details??{}),forecasts:[{source:row.id,subscriptionRef:acct.subscriptionRef,windowId:w.id,runsOutAt:iso(40),pace:'tight',basis:'recent-rate',observedAt:iso(-1)}]};
 // WP-03 merge: the table passes unknownReset=true (the alert model does too); the default stays strict for other callers.
 assert.equal(runOutMinutes(data,row.id,acct,w,NOW,true),40);
 w.resetsAt=iso(30);assert.equal(runOutMinutes(data,row.id,acct,w,NOW,true),null);
 w.resetsAt=iso(300);assert.equal(runOutMinutes(data,row.id,acct,w,NOW,true),40);
});

test('CKP-ENG-27 refresh crosses the bridge only as a displayed member key or all',()=>{
 const events=[];let id=500;
 const sink={clear(){},render(){},nextDeadline(){return null;},tick(){},configure(){},updateAppearance(){},updateShell(){},active(){},dispose(){},scope(){},order(){},acked(){},pins(){}};
 const bridge=new CockpitBridge(pageId,source.origin,v=>events.push(JSON.parse(v)),new Proxy(sink,{get:(t,k)=>k==='hardware'?undefined:t[k]??(()=>{})}),()=>`00000000-0000-4000-8000-${String(++id).padStart(12,'0')}`);
 const send=commands();bridge.documentHidden(false);bridge.ready();
 assert.equal(bridge.receive(send('load',{appearance,shell}),source),true);
 assert.equal(bridge.receive(send('visibility',{visible:true,occluded:false,key:true}),source),true);
 assert.equal(bridge.action('refreshMember','all'),false,'nothing is displayed yet');
 const data=capture(),ref=data.projection.rows[0].accounts[0].subscriptionRef;
 assert.equal(bridge.receive(send('display',{data}),source),true);
 assert.equal(bridge.action('refreshMember',ref),true);assert.deepEqual([events.at(-1).action,events.at(-1).key],['refreshMember',ref]);
 assert.equal('tool' in events.at(-1),false);
 assert.equal(bridge.action('refreshMember','all'),true);assert.equal(events.at(-1).key,'all');
 for(const bad of [undefined,'','/secret','0000000000000999'])assert.equal(bridge.action('refreshMember',bad),false,String(bad));
});
