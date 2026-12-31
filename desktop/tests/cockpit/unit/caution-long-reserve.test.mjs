// SPDX-License-Identifier: MIT
// #2704 (supersedes D474's 48-hour limit for the alert list): a banked reset that expires later than 48 hours is listed
// as a line of its own, with its count and time to expiry. It is ordinary grey, not counted and never lit. Within 48
// hours nothing changes, and an expired card is not listed.
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {capture} from '../fixture.mjs';

linkCompiledStudy();
globalThis.document??={documentElement:{}};
const {cautionItems,cautionLevel,counted,lights,longDated}=await import('../../../cockpit/.tmp/compiled/src/caution.js');
const {createCautionMemory}=await import('../../../cockpit/.tmp/compiled/src/caution-ack.js');

const NOW=Date.parse('2026-11-16T12:00:00Z'),H=3600000,LONG=16*24+23;
const iso=hours=>new Date(NOW+hours*H).toISOString();
// The first tool of the capture, with a verified reference and these banked resets (hours to expiry; null: no time).
function items(hours,{state='complete',count=hours.length,edit}={}){
 const data=capture(),row=data.projection.rows[0],account=row.accounts[0],ref=account.subscriptionRef??'0000000000000001';
 account.subscriptionRef=ref;
 data.subscriptions=[{subscriptionRef:ref,accounts:[{tool:row.id,account:structuredClone(account)}]}];
 data.details.subscriptions=[{subscriptionRef:ref,resetCounts:[],credits:null,today:[],resetCards:{state,count,truncated:false,sources:[],
  items:hours.map((h,i)=>({id:String(i+1).padStart(64,'0'),expiresAt:h===null?null:iso(h)}))}}];
 data.details.resetEvents=[];data.details.peaks=[];
 edit?.(data);
 return cautionItems(data,NOW,25);
}
const reserve=all=>all.filter(x=>x.topic==='reserve');
const name=capture().projection.rows[0].name;

test('#2704 a reset expiring later than 48 hours is its own grey line with its count and time, in both languages',()=>{
 const all=items([LONG]),[row,...rest]=reserve(all);
 assert.equal(rest.length,0);
 assert.equal(row.level,'grey');assert.equal(longDated(row),true);assert.equal(row.settings,undefined);assert.equal(row.unreadID,undefined);
 assert.deepEqual(row.text,{en:`${name.en} · 1 reset expires in 16d23h`,zh:`${name.zh} · 额外重置有 1 次将在 16d23h 后到期`});
 assert.deepEqual(row.reserve,{name:{en:name.en,zh:name.zh},count:1,expiresAt:NOW+LONG*H});
});
test('#2704 several are counted on one line, dated by the soonest',()=>{
 const [row,...rest]=reserve(items([20*24,LONG]));
 assert.equal(rest.length,0);
 assert.deepEqual(row.text,{en:`${name.en} · 2 resets, first expires in 16d23h`,zh:`${name.zh} · 额外重置有 2 次，最早 16d23h 后到期`});
 assert.equal(row.reserve.count,2);assert.equal(row.reserve.expiresAt,NOW+LONG*H);
});
test('#2704 it is not counted, never lights the lamp and never blinks',()=>{
 const none=items([]),all=items([LONG]);
 assert.equal(reserve(all).length,1);
 assert.equal(all.filter(counted).length,none.filter(counted).length);
 assert.equal(all.filter(lights).length,none.filter(lights).length);
 assert.equal(cautionLevel(reserve(all)),null);
 const memory=createCautionMemory();
 assert.equal(memory.update(reserve(all),new Map()),false);assert.equal(memory.unread(),0);
});
test('#2704 it closes the list, after the reading that failed',()=>{
 const all=items([LONG,30],{edit:data=>{
  const row=structuredClone(data.projection.rows[0]);
  Object.assign(row,{id:'claude',state:'failed',surfaces:['dock','menu','settings']});
  Object.assign(row.accounts[0],{subscriptionRef:'00000000000000ff',valueState:'none',observedAt:null,windows:[],lastFailure:{code:'login_expired',at:iso(-1)}});
  data.projection.rows.push(row);
 }});
 assert.ok(all.some(x=>x.topic==='read'),'the fixture has a failed reading');
 assert.equal(longDated(all.at(-1)),true);
 assert.equal(all.filter(longDated).length,1);
});
test('#2704 up to 48 hours a reset is the amber line it was; from then on it is the grey one',()=>{
 for(const hours of [1,47,48]){
  const [row,...rest]=reserve(items([hours]));
  assert.equal(rest.length,0,`${hours} h`);assert.equal(row.level,'amber');assert.equal(longDated(row),false);
  assert.deepEqual(row.text,{en:`${name.en} · 1 reset expires within 48 hours`,zh:`${name.zh} · 额外重置有 1 次将在 48 小时内到期`});
  assert.equal(row.stable,JSON.stringify(['cards',row.member]));
 }
 const [row]=reserve(items([48.01]));
 assert.equal(row.level,'grey');
});
test('#2704 both kinds at once are two lines that count their own cards',()=>{
 const [soon,later,...rest]=reserve(items([LONG,23,40,20*24]));
 assert.equal(rest.length,0);
 assert.deepEqual([soon.level,soon.reserve.count,soon.reserve.expiresAt],['amber',2,NOW+23*H]);
 assert.deepEqual([later.level,later.reserve.count,later.reserve.expiresAt],['grey',2,NOW+LONG*H]);
 assert.notEqual(soon.stable,later.stable);assert.notEqual(soon.id,later.id);
});
test('#2704 an expired reset and one with no expiry time are not listed',()=>{
 for(const hours of [[-1],[0],[null]])assert.equal(reserve(items(hours)).length,0,String(hours));
 const [row]=reserve(items([-1,null,LONG]));
 assert.equal(row.reserve.count,1);assert.equal(row.reserve.expiresAt,NOW+LONG*H);
});
test('#2704 an incomplete list claims neither a count nor a first expiry',()=>{
 const [row,...rest]=reserve(items([LONG],{state:'partial',count:3}));
 assert.equal(rest.length,0);assert.equal(row.level,'grey');assert.equal(row.reserve,undefined);
 assert.deepEqual(row.text,{en:`${name.en} · some resets expire after 48 hours`,zh:`${name.zh} · 部分额外重置将在 48 小时后到期`});
});
test('#2704 unknown cards and an unverified reference list nothing',()=>{
 assert.equal(reserve(items([LONG],{state:'unknown'})).length,0);
 assert.equal(reserve(items([LONG],{edit:data=>{data.subscriptions=[];}})).length,0);
});
