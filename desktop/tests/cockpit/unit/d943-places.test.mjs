// SPDX-License-Identifier: MIT
// D943 (#2990), the Deck half: every tool of the catalogue against every cause. The engine writes its rows for each cause,
// the same for every tool, to tests/shared/reading-places.json (cli/internal/surfaces/d943_places_test.go), with the place
// its own widget and Glance give them. This file holds the Deck to the same places, whatever the tool is called.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {capture} from '../fixture.mjs';
import {providerCatalogue} from '../../../cockpit/.tmp/compiled/generated/providers.js';
import {setMemberOrder,setSeenSubscriptions} from '../../../cockpit/.tmp/compiled/src/members.js';

linkCompiledStudy();
globalThis.document??={documentElement:{}};
const {quotaRows}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const {cautionItems}=await import('../../../cockpit/.tmp/compiled/src/caution.js');

const fixture=JSON.parse(readFileSync(new URL('../../shared/reading-places.json',import.meta.url),'utf8'));
const now=Date.parse(fixture.now),{ref}=fixture,ids=providerCatalogue.providers.map(provider=>provider.id);
const NEIGHBOURS=['00000000000000b1','00000000000000b2'];
const number=fixture.cases.find(c=>c.place==='number');

/** Two readable neighbours around the tool under test, so that a returning place has a position to keep. */
function data(id,c){
 const wire=capture(),seed=wire.projection.rows[0];
 const row=(rowID,reason,state,dock,accounts)=>({...structuredClone(seed),id:rowID,state,reason:{...seed.reason,code:reason},
  surfaces:dock?['dock','menu','settings']:['menu','settings'],accounts:structuredClone(accounts)});
 const others=ids.filter(other=>other!==id).slice(0,2);
 const near=(other,i)=>row(other,'ok','fresh',true,number.accounts.map(a=>({...a,subscriptionRef:NEIGHBOURS[i],lastFailure:null})));
 wire.projection.rows=[near(others[0],0),near(others[1],1),row(id,c.code,c.state,c.dock,c.accounts??[])];
 wire.subscriptions=wire.projection.rows.flatMap(r=>r.accounts.filter(a=>a.subscriptionRef)
  .map(a=>({subscriptionRef:a.subscriptionRef,accounts:[{tool:r.id,account:structuredClone(a)}]})));
 if(wire.details)Object.assign(wire.details,{resetEvents:[],sessions:[],subscriptions:[]});
 return wire;
}
function withHost(seen,run){
 try{setSeenSubscriptions(seen);setMemberOrder([NEIGHBOURS[0],ref,NEIGHBOURS[1]]);return run();}
 finally{setSeenSubscriptions(null);setMemberOrder([]);}
}
const placeOf=row=>row===undefined?'none':row.failed?(row.windows.some(w=>w.remaining!==null)?'number_asking':'question'):row.display.state==='stale'?'number':row.display.state;

test('the catalogue has its tools',()=>{assert.ok(ids.length>10&&ids.includes('kiro')&&ids.includes('zai'));});

test('the fixture covers every class and every place',()=>{
 assert.deepEqual([...new Set(fixture.cases.map(c=>c.class))].sort(),['not_applicable','nothing_to_do','user_must_act']);
 assert.deepEqual([...new Set(fixture.cases.map(c=>c.place))].sort(),['none','number','number_asking','question']);
});

for(const c of fixture.cases)test(`${c.name}: ${c.place} on the Deck, for every tool`,()=>{
 for(const id of ids)for(const managed of [true,false])for(const seen of [null,[],[ref,...NEIGHBOURS]])withHost(seen,()=>{
  const rows=quotaRows(data(id,c),now,managed),mine=rows.filter(r=>r.row.id===id),where=`${id}, managed ${managed}, seen ${seen}`;
  assert.ok(mine.length<=1,where+': one place at most');
  assert.equal(placeOf(mine[0]),c.place,where);
  // The saved order holds while the place is there, and a place that comes back is where it was.
  assert.deepEqual(rows.map(r=>r.account?.subscriptionRef),c.place==='none'?NEIGHBOURS:[NEIGHBOURS[0],ref,NEIGHBOURS[1]],where);
 });
});

test('a kept reading that runs out while the page is open leaves with its place, for every tool',()=>{
 for(const c of fixture.cases.filter(c=>c.place==='number')){
  const gone=c.accounts[0].quotaDisplay.find(entry=>entry.state==='none');
  assert.ok(gone,c.name+': the engine says when the reading runs out');
  for(const id of ids)for(const managed of [true,false])withHost(null,()=>{
   const rows=quotaRows(data(id,c),Date.parse(gone.from),managed);
   assert.equal(placeOf(rows.find(r=>r.row.id===id)),'none',`${id}: ${c.name}, managed ${managed}`);
  });
 }
});

test('a tool that is not open gives no reminder, a refused key does',()=>{
 const grey=(id,c)=>withHost(null,()=>cautionItems(data(id,c),now,20).filter(i=>i.level==='grey'&&!NEIGHBOURS.includes(i.member)));
 for(const c of fixture.cases.filter(c=>c.code==='runtime_missing'))assert.deepEqual(grey('antigravity',c),[],c.name);
 const refused=fixture.cases.find(c=>c.code==='http_401'&&c.place==='question');
 assert.equal(grey('antigravity',refused).length,1);
});
