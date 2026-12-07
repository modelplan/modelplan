// SPDX-License-Identifier: MIT
// AUD-09: inside a selected subscription the fader cards show that subscription's own share and rank by its own tokens, the Models page's
// modelUseBySub, never the device-wide use of the other subscriptions in the same period.
process.env.TZ='America/Los_Angeles';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
linkCompiledStudy();
const {historyView,scopedCardUse}=await import('../../../cockpit/.tmp/compiled/src/prototype-history.js');

const now=Date.parse('2026-12-02T18:00:00Z');
const row=(source,model,tokens)=>({model,source,estimatedUsd:1,approximate:false,pricedTokens:tokens,unpricedTokens:0});
// Subscription A (codex): model x 80 of its 100 tokens; subscription B (claude): model x 20 and model y 80. Device-wide x is 100 of 200.
const rows=[row('codex','x',80),row('codex','y',20),row('claude','x',20),row('claude','y',80)];
const data={subscriptions:[{subscriptionRef:'a'},{subscriptionRef:'b'}],history:{coverage:'local-history',
 subscriptions:[{subscriptionRef:'a',sources:[{source:'codex'}]},{subscriptionRef:'b',sources:[{source:'claude'}]}],daily:[],hourly:[],cycles:[],dailyFrom:null,projects:{recent7d:[],recent30d:[]},usage:null,
 models:{recentToday:{top:[],totalObservedOutputTokens:0},recent7d:{top:[],totalObservedOutputTokens:0},recent30d:{top:[],totalObservedOutputTokens:0}},
 cost:{basis:'api-list-price',currency:'USD',pricesAsOf:'2026-12-01',daily:[],hourly:[],models:{today:rows,recent7d:rows,recent30d:rows},total:{today:null,last7d:null,last30d:null}}}};

test('AUD-09 a scoped card reads its subscription\'s own tokens and share (80 of 100, not 80 of 200)',()=>{
 const a=scopedCardUse(data,'a','7d',now);
 assert.equal(a.use.get('x').tokens,80);assert.equal(a.use.get('x').share,.8);assert.equal(a.whole,100);
 const b=scopedCardUse(data,'b','7d',now);
 assert.equal(b.use.get('y').tokens,80);assert.ok([...b.use].sort((p,q)=>q[1].tokens-p[1].tokens)[0][0]==='y','B ranks y first, A ranks x first');
});

test('AUD-09 the scoped card use equals the Models page rows (modelUseBySub) for every range',()=>{
 const hv=historyView(data,new Map([['a','acc-a'],['b','acc-b']]),now,'en');
 for(const [ref,id] of [['a','acc-a'],['b','acc-b']])for(const [range,key] of [['today','recentToday'],['7d','recent7d'],['30d','recent30d']]){
  const page=hv.modelUseBySub[id][key],card=scopedCardUse(data,ref,range,now);
  for(const t of page.top)assert.equal(card.use.get(t.name).tokens,t.tokens);
  for(const t of page.top)assert.equal(card.use.get(t.name).share,Math.min(1,t.tokens/page.tokens));
 }
});

test('AUD-09 a subscription without attributable usage has none (no priced cost rows, or unknown ref)',()=>{
 assert.equal(scopedCardUse(data,'missing','7d',now),null);
 const unpriced={...data,history:{...data.history,cost:null}};
 assert.equal(scopedCardUse(unpriced,'a','7d',now),null);
});

test('AUD-09 the deck ranks and shares scoped faders from the scoped use',()=>{
 const deck=readFileSync(new URL('../../../cockpit/src/prototype-deck.ts',import.meta.url),'utf8');
 assert.match(deck,/period=scopedUse\(rangeNow\(\)\)\?\?cardUsage\(/);
 assert.match(deck,/u=\(scopedUse\(range\)\?\?cardUsageIn\(/);
});
