// SPDX-License-Identifier: MIT
// b9-59 / b8-owner-77/78 (macrevc-1585-1): selecting a subscription gives the lever card (fader) and the Models page the same use and the same
// denominator, in every range. Invariant: a model's tokens, share and ≈cost on the card equal the page's row for the same scope.
process.env.TZ='America/Los_Angeles';
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
globalThis.document??={documentElement:{}};
linkCompiledStudy();
const {historyView,scopedCardUsage}=await import('../../../cockpit/.tmp/compiled/src/skins/rocket/prototype-history.js');

const now=Date.parse('2026-11-30T18:00:00Z');
const row=(m,tokens,usd,source='codex')=>({model:m,source,estimatedUsd:usd,approximate:false,pricedTokens:tokens,unpricedTokens:0});
const day=(source,priced,unpriced=0)=>({at:'2026-11-30',source,estimatedUsd:1,approximate:false,pricedTokens:priced,unpricedTokens:unpriced});
const wire=()=>({coverage:'local-history',subscriptions:[{subscriptionRef:'ref1',sources:[{source:'codex'}]},{subscriptionRef:'ref2',sources:[{source:'zcode'}]}],daily:[],hourly:[],cycles:[],dailyFrom:null,projects:{recent7d:[],recent30d:[]},usage:null,
 models:{recent7d:{top:[],totalObservedOutputTokens:0},recent30d:{top:[],totalObservedOutputTokens:0}},
 cost:{basis:'api-list-price',currency:'USD',pricesAsOf:'2026-11-30',daily:[day('codex',100,100),day('zcode',100)],hourly:[],
  models:{today:[row('m1',100,1),row('m1',100,1,'zcode')],recent7d:[row('m1',100,1),row('m1',100,1,'zcode')],recent30d:[row('m1',100,1),row('m1',100,1,'zcode')]},total:{today:null,last7d:null,last30d:null}}});
const ids=new Map([['ref1','acc'],['ref2','acc2']]);
const data={subscriptions:[{subscriptionRef:'ref1'},{subscriptionRef:'ref2'}],history:wire()};

for(const [range,key] of [['today','recentToday'],['7d','recent7d'],['30d','recent30d']])test('macrevc-1585-1 card and page read one use in a subscription scope ('+range+')',()=>{
 const hv=historyView(data,ids,now,'en'),page=hv.modelUseBySub.acc[key],card=scopedCardUsage(data,'ref1',range,now).get('m1');
 assert.ok(card,'the card has the scoped use');
 assert.equal(card.tokens,page.top.find(t=>t.name==='m1').tokens);
 assert.equal(card.tokens,100,'the other subscription\'s tokens stay out');
 assert.equal(card.share,card.tokens/page.tokens,'one denominator: the subscription\'s whole, unattributed use included');
 assert.equal(Math.round(card.share*100),50);
 assert.equal(card.cost,page.cost.m1);
});
test('macrevc-1585-1 no attributable history in a scope: no use on the card either',()=>{
 const w=wire();delete w.cost;
 assert.equal(scopedCardUsage({...data,history:w},'ref1','30d',now).size,0);
 assert.equal(scopedCardUsage(data,'nope','30d',now).size,0);
});

test('Rocket subscription cards and Models use the same session-scoped tokens without borrowing source-wide prices',()=>{
 const h=wire();
 const tokens=total=>({total,input:0,output:total,cacheRead:0,cacheWrite:0,complete:true});
 const other={tokens:tokens(0),count:0,share:0,costUsd:null};
 const window={tokens:tokens(9300),projectCount:0,sessionCount:2,projects:[],sessions:[],otherProjects:other,otherSessions:other,
  bindings:[
   {source:'codex',subscriptionRef:'ref1',state:'bound',tokens:tokens(100),pricedTokens:100,costUsd:1,approximate:false},
   {source:'codex',subscriptionRef:null,state:'unbound',tokens:tokens(9200),pricedTokens:9200,costUsd:92,approximate:false},
  ],
  subscriptionProjects:[{subscriptionRef:'ref1',models:[{model:'m1',tokens:100,lastObservedAt:'2026-11-30T17:00:00Z'}]}]};
 h.usage={measure:'total-tokens',today:window,recent7d:window,recent30d:window};
 for(const k of ['today','recent7d','recent30d'])h.cost.models[k]=[row('m1',100,1),row('unbound',9200,92)];
 const mixed={...data,calculatedOn:'2026-11-30',history:h};
 for(const [range,key] of [['today','recentToday'],['7d','recent7d'],['30d','recent30d']]){
  const use=historyView(mixed,ids,now,'en').modelUseBySub.acc[key];
  const card=scopedCardUsage(mixed,'ref1',range,now);
  assert.deepEqual(use.top,[{name:'m1',tokens:100}]);
  assert.equal(use.tokens,100);
  assert.deepEqual(use.cost,{});
  assert.deepEqual([...card],[['m1',{tokens:100,share:1}]]);
 }
});
