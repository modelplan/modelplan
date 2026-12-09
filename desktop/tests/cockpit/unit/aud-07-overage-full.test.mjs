// SPDX-License-Identifier: MIT
// AUD-07: a Copilot limit that may run over is "full" at 100%, not used up, also for an unbound reading (no subscription
// ref, so no per-subscription forecast). The fact rides on the wire window and both desktop window adapters use it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {windowIsFull,deckWindow} from '../../../cockpit/.tmp/compiled/src/prototype-data-adapter.js';
import {plans} from '../../../cockpit/study/rocket-r1/mfd-pages/plans.js';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';
import {sample} from '../fixture.mjs';

globalThis.document??={documentElement:{}};
const now=Date.now();
function unboundCopilot(full){
 const data=sample(),row=data.projection.rows[0],account=row.accounts[0],window=account.windows[0];
 account.subscriptionRef=null;account.valueState='current';
 Object.assign(window,{remainingPercent:0,current:true,validUntil:new Date(now+3600e3).toISOString(),resetsAt:new Date(now+864e5).toISOString()});
 if(full===undefined)delete window.full;else window.full=full;
 return {data,row,account,window};
}
test('AUD-07 the window fact makes an unbound reading full without any forecast',()=>{
 const a=unboundCopilot(true);
 assert.equal(windowIsFull(a.data,a.row.id,a.account,a.window,now),true);
 const b=unboundCopilot();
 assert.equal(windowIsFull(b.data,b.row.id,b.account,b.window,now),false);
 // a lapsed observation is not current, so it is not full either
 a.window.validUntil=new Date(now-1000).toISOString();
 assert.equal(windowIsFull(a.data,a.row.id,a.account,a.window,now),false);
});
test('AUD-07 the deck window adapter carries full; an exhausted window does not',()=>{
 const a=unboundCopilot(true),b=unboundCopilot();
 assert.equal(deckWindow(a.data,a.row.id,a.account,a.window,now,'en','week').full,true);
 assert.equal(deckWindow(b.data,b.row.id,b.account,b.window,now,'en','week').full,false);
 assert.equal(deckWindow(a.data,a.row.id,a.account,a.window,now,'en','week').remaining,0);
});
const acct=(full)=>({id:'copilot',name:'Copilot',short:'Copilot',plan:'Pro',colour:'#6aa8ff',logo:'',vendor:'unknown',state:'ok',source:'native',ageMin:4,
 windows:[{kind:'month',label:'Monthly',remaining:0,resetIn:2000,trend:null,full}],extras:[],cards:[],credits:null,todayTokens:null,forecast:null,peak:null,resets:[],usageStats:null});
const render=(full)=>{setLanguage('en');const a=acct(full);return plans.render({now,accounts:[a],cost:{daily:[]}},{now,lang:'en',scope:'copilot',range:'7d',redAt:25});};
test('AUD-07 the Subscription page does not call a full window used up',()=>{
 const over=render(true),spent=render(false);
 assert.doesNotMatch(over,/used up/);assert.doesNotMatch(over,/ dead"/);assert.doesNotMatch(over,/lv-low/);
 // D667: a spent window is grey (lv-grey), never red.
 assert.match(spent,/used up/);assert.match(spent,/lv-grey/);assert.doesNotMatch(spent,/lv-low|class="crit"/);
});
