// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {quotaTimeline} from '../quota-display-fixture.mjs';

linkCompiledStudy();
const {quotaRows}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const {conclusions}=await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/quota.js');
const {glanceConclusion}=await import('../../../cockpit/.tmp/compiled/src/skins/te/glance.js');

const table=JSON.parse(readFileSync(new URL('../../../../cli/internal/rows/testdata/quota-display.json',import.meta.url),'utf8'));
const now=Date.parse(table.now),base=table.cases.find(c=>c.name==='normal over normal');

// One quota per model and no window of the plan, as Antigravity's language server reports it, with the notice Go adds.
const perModel=()=>{
 const window=(id,name,left)=>({...base.account.windows[1],id,label:{en:name,zh:name},limitKey:'other',poolKey:'main',
  modelScope:{models:[id]},remainingPercent:left});
 const account={...base.account,windows:[window('flash','Flash',80),window('pro','Pro',20)]};
 const display=quotaTimeline(base.row,account,[],now).map(entry=>({...entry,
  availabilityNotice:{priority:2,showWithAvailable:false,heading:{en:'Quota availability is unknown',zh:'额度可用性未知'}}}));
 const data={projection:{rows:[{...base.row,name:{en:'Antigravity',zh:'Antigravity'},surfaces:['dock'],accounts:[{...account,quotaDisplay:display}]}]},subscriptions:[]};
 return quotaRows(data,now)[0];
};
const page=(row,glance)=>({appearance:{locale:'en'},local:text=>text.en,text:key=>key,since:String,shortTime:String,
 tapeOffset:0,glance,gap:false,preview:false,holdingDial:false,page:0,rows:[row],models:[],modelID:'',scope:'',range:'7d',
 model:undefined,note:undefined,engineBusy:false,readersOffText:undefined});

test('#3206: the Deck leads with the headline, not with "unknown" above the per-model quotas',()=>{
 const row=perModel(),html=conclusions(page(row,false),row,[row],now,false);
 assert.match(html,/>Pro 20% left</);
 assert.doesNotMatch(html,/unknown|Nothing available|No known changes/);
});

test('#3206: the Glance leads with the same words',()=>{
 const row=perModel(),html=glanceConclusion(page(row,true),row,[row],now);
 assert.match(html,/Pro 20% left/);
 assert.doesNotMatch(html,/No early run-out|No known changes/);
});

test('#3206: an overage with nothing left is used up, not lasting to its reset',()=>{
 const window={...base.account.windows[1],id:'premium',label:{en:'Premium',zh:'Premium'},role:'monthly',limitKey:'other',full:true,remainingPercent:0};
 const forecasts=[{windowId:'premium',pace:'full',basis:'recent-rate'}];
 const [first]=quotaTimeline(base.row,{...base.account,windows:[window]},forecasts,now);
 assert.deepEqual(first.headline?.text,{en:'Premium used up',zh:'Premium已用完'});
});

test('#3206: when the one reading failed, the Deck says that nothing can be read, not the kept headline',()=>{
 const row=perModel();
 const kept={...row,stale:true,failed:false,account:{...row.account,valueState:'retained',lastFailure:{code:'network'}},
  display:{...row.display,state:'stale',readingUsable:false,available:false}};
 const html=conclusions(page(kept,false),undefined,[kept],now,false);
 assert.match(html,/Nothing can be read now/);
 assert.doesNotMatch(html,/Pro 20% left/);
});
