// SPDX-License-Identifier: MIT
// AUD-09: inside a selected subscription the fader order follows that subscription's own tokens for the period (the Models page's rows),
// not the device-wide use. Invariant: a model used mostly outside the selected subscription never outranks one used inside it.
process.env.TZ='America/Los_Angeles';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
globalThis.document??={documentElement:{}};
linkCompiledStudy();
const {scopedCardUsage}=await import('../../../cockpit/.tmp/compiled/src/prototype-history.js');
const {cardUsage}=await import('../../../cockpit/.tmp/compiled/src/model-card.js');
const {orderForPeriod}=await import('../../../cockpit/.tmp/compiled/src/model-order.js');

const now=Date.parse('2026-11-30T18:00:00Z');
const row=(model,tokens,source)=>({model,source,estimatedUsd:1,approximate:false,pricedTokens:tokens,unpricedTokens:0});
// Subscription A (codex) uses x 80 and y 20; subscription B (zcode) uses y 500. Device-wide y (520) outranks x (80); inside A, x leads.
const rows=[row('x',80,'codex'),row('y',20,'codex'),row('y',500,'zcode')];
const history={coverage:'local-history',subscriptions:[{subscriptionRef:'a',sources:[{source:'codex'}]},{subscriptionRef:'b',sources:[{source:'zcode'}]}],daily:[],hourly:[],cycles:[],dailyFrom:null,projects:{recent7d:[],recent30d:[]},usage:null,
 models:{recentToday:{top:[],totalObservedOutputTokens:0},recent7d:{top:[],totalObservedOutputTokens:0},recent30d:{top:[],totalObservedOutputTokens:0}},
 cost:{basis:'api-list-price',currency:'USD',pricesAsOf:'2026-11-30',daily:[],hourly:[],models:{today:rows,recent7d:rows,recent30d:rows},total:{today:null,last7d:null,last30d:null}}};
const data={subscriptions:[{subscriptionRef:'a'},{subscriptionRef:'b'}],history};
const order=use=>orderForPeriod(['x','y'].map(id=>({id})),f=>({pin:null,live:false,tokens:use.get(f.id)?.tokens??0,ability:0})).map(f=>f.id);

test('AUD-09 the device-wide order puts y first, the order inside subscription A puts x first',()=>{
 assert.deepEqual(order(cardUsage(history,'7d')),['y','x']);
 assert.deepEqual(order(scopedCardUsage(data,'a','7d',now)),['x','y']);
 assert.deepEqual(order(scopedCardUsage(data,'b','7d',now)),['y','x']);
});
test('AUD-09 a scope without attributable history ranks nothing by device-wide use',()=>{
 assert.equal(scopedCardUsage({...data,history:{...history,cost:null}},'a','7d',now).size,0);
});
test('AUD-09 the deck orders a scoped fader bank from the scoped use',()=>{
 const deck=readFileSync(new URL('../../../cockpit/src/prototype-deck.ts',import.meta.url),'utf8');
 assert.match(deck,/period=scope==='all'\|\|!data\?cardUsage\(data\?\.history,rangeNow\(\)\):scopedCardUsage\(data,scopeMember\?\.account\.subscriptionRef\?\?'',rangeNow\(\),/);
});
