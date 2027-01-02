// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {failed} from '../quota-display-fixture.mjs';
import {conforms} from '../../../cockpit/.tmp/compiled/src/schema.js';
import {definitions} from '../../../cockpit/.tmp/compiled/generated/wire.js';

globalThis.document={documentElement:{},timeline:{currentTime:0},createElement:()=>({getContext:()=>null})};
linkCompiledStudy();
const {isAPIAccount,moneyText}=await import('../../../cockpit/.tmp/compiled/src/prototype-data-adapter.js');
const {teCopy}=await import('../../../cockpit/.tmp/compiled/src/strings/te/common.js');
const {quotaRows}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const {quotaRowsHTML}=await import('../quota-page-fixture.mjs');
const {calendarFromCockpit}=await import('../../../cockpit/.tmp/compiled/src/calendar-data.js');

// The Go producer's golden captures (cli/internal/swiftwire/captures.go apiAccountCapture).
const capture=name=>JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/'+name,import.meta.url),'utf8')).result.data.projection;
const negotiated=capture('rows-api-account.json'),legacy=capture('rows-api-account-legacy.json');

function list(projection,locale,now=Date.parse('2026-12-03T05:20:00Z')){
 const data={projection,subscriptions:[],calculatedOn:'2026-12-03',details:{forecasts:[],resetEvents:[],peaks:[],subscriptions:[]}};
 const rows=quotaRows(data,now);
 const page={model:{data,now},appearance:{locale},glance:false,rows,range:'7d',models:[],tapeOffset:0,page:0,
  showUsed:false,local:text=>text[locale==='en'?'en':'zh'],text:key=>teCopy[locale][key],
  shortTime:at=>new Date(at).toISOString().slice(11,16),since:minutes=>minutes+'m'};
 return quotaRowsHTML(page,undefined,rows,now,true);
}

// TE displays the plan and wallet. The Mac card owns the full baseline sentence.
test('D544: an API account keeps its payment label, balance and observed baseline',()=>{
 const account=negotiated.rows[0].accounts[0];
 assert.equal(isAPIAccount(account),true);
 assert.equal(teCopy['zh-CN'].payAsYouGo,'按量付费');
 const credits=account.credits;
 for(const locale of ['zh-CN','en']){
  assert.equal(moneyText(credits,locale),'¥36.00');
  assert.equal(moneyText({...credits,balance:credits.baseline},locale),'¥60.00');
 }
 assert.equal(credits.balance/credits.baseline,0.6);
 assert.equal(credits.baselineSince,'2026-12-01T02:00:00Z');
 // Local date of 2026-12-01T02:00Z (the day depends on the machine's time zone).
 assert.match(new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric'}).format(new Date(credits.baselineSince)),/^(11月30|12月1)日$/);
 const zero=structuredClone(negotiated);
 zero.rows[0].accounts[0].credits.baseline=0;
 for(const locale of ['en','zh-CN']){
  const html=list(zero,locale);
  assert.ok(html.includes(teCopy[locale].payAsYouGo));
  assert.ok(html.includes('¥36.00'));
  assert.doesNotMatch(html,/¥0\.00|NaN|Infinity|%|Baseline|观测基准/);
 }
});

test('#4370: the list follows the current wallet verdict across expiry',()=>{
 const projection=structuredClone(negotiated),account=projection.rows[0].accounts[0];
 const verdict={state:'normal',available:true,payAsYouGo:true,readingUsable:true,order:'',cells:[{},{}],windows:[]};
 account.quotaDisplay=[{...verdict,balance:{amount:{en:'¥12.34',zh:'¥12.35'}}},
  {...verdict,from:'2026-12-03T05:21:00Z',state:'none',available:false,payAsYouGo:false,readingUsable:false}];
 for(const locale of ['en','zh-CN']){
  const html=list(projection,locale);
  assert.ok(html.includes(locale==='en'?'¥12.34':'¥12.35'));
  assert.doesNotMatch(html,/36\.00/);
  const expired=list(projection,locale,Date.parse('2026-12-03T05:21:00Z'));
  assert.doesNotMatch(expired,/36\.00|12\.3/);
  assert.ok(!expired.includes(teCopy[locale].walletBalance));
 }
});

test('#4370: an expired wallet balance is not read back from the raw credits',()=>{
 for(const [state,failure] of [['none',null],['failed',failed('deepseek','login_expired','2026-12-03T05:19:00Z')]]){
  const expired=structuredClone(negotiated),account=expired.rows[0].accounts[0];
  account.lastFailure=failure;
  account.quotaDisplay=[{state,available:false,payAsYouGo:false,readingUsable:false,order:'',cells:[{},{}],windows:[]}];
  for(const locale of ['en','zh-CN']){
   const html=list(expired,locale);
   assert.ok(html.includes(teCopy[locale].payAsYouGo),`${state} ${locale}: the row stays`);
   assert.doesNotMatch(html,/36\.00/,`${state} ${locale}`);
   assert.ok(!html.includes(teCopy[locale].walletBalance),`${state} ${locale}`);
   assert.match(html,/class="te-missing"/,`${state} ${locale}`);
   assert.equal(html.includes('data-role="never-read"'),state==='failed',`${state} ${locale}: "?" only when the user must act`);
  }
 }
});

test('#4370: an engine without a timeline keeps the raw wallet figure after a failed read',()=>{
 const projection=structuredClone(negotiated),account=projection.rows[0].accounts[0];
 account.lastFailure=failed('deepseek','login_expired','2026-12-03T05:19:00Z');
 account.valueState='retained';
 projection.rows[0].state='needs_action';
 for(const locale of ['en','zh-CN']){
  const html=list(projection,locale);
  assert.ok(html.includes('¥36.00'),locale);
  assert.doesNotMatch(html,/data-role="never-read"/,locale);
 }
});

test('D544: an older engine reply (no kind, no baseline) reads as before',()=>{
 const account=legacy.rows[0].accounts[0];
 assert.equal(isAPIAccount(account),false);
 assert.equal(account.credits.baseline,undefined);
 assert.equal(account.credits.baselineSince,undefined);
 for(const locale of ['en','zh-CN']){
  const html=list(legacy,locale);
  assert.ok(!html.includes(teCopy[locale].payAsYouGo));
  assert.doesNotMatch(html,/Baseline|观测基准|本机自|NaN|Infinity/);
 }
});

test('D544: the calendar shows no reset for an API account even if a window slipped through',()=>{
 const projection=structuredClone(negotiated),now=Date.parse('2026-12-03T05:20:00Z');
 const account=projection.rows[0].accounts[0];
 account.windows=[{id:'weekly',role:'weekly',durationSeconds:604800,label:{en:'Weekly',zh:'每周'},limitKey:'main',poolKey:'main',resetMode:'fixed',remainingPercent:60,resetsAt:'2026-12-03T07:20:00Z',observedAt:'2026-12-03T05:19:00Z',current:true,validUntil:'2026-12-03T06:20:00Z'}];
 const data={projection,subscriptions:[]};
 assert.deepEqual(calendarFromCockpit(data,now).resets,[]);
});

test('D544: the cockpit validator accepts both captures',()=>{
 for(const projection of [negotiated,legacy])assert.equal(conforms({projection,subscriptions:[]},definitions.CockpitData,definitions),true);
});
