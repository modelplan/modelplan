// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';

linkCompiledStudy();
const {usageHTML}=await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');

// b15-audit1212-f08: the engine marks an estimate priced from a stale publication (cost.publicationStale, decided in Go by
// snapshot.PublicationStaleAt). The TE Usage page must carry that status next to its price figures and nothing else; it
// never decides staleness itself (D787).
const instant=Date.parse('2026-11-04T12:30:00Z');
const ref='0000000000000011';
const row={id:ref,row:{id:'codex',name:{en:'Codex',zh:'Codex'},vendorKey:'codex'},account:{subscriptionRef:ref,plan:{name:{en:'Pro',zh:'Pro'}}},
 windows:[],observed:instant,stale:false,failed:false,consent:false};
const bucket=(at,pricedTokens)=>({at,source:'codex',pricedTokens,unpricedTokens:0,estimatedUsd:pricedTokens/1e6});
const data=publicationStale=>({subscriptions:[{subscriptionRef:ref}],details:undefined,history:{coverage:'local-history',subscriptions:[
 {subscriptionRef:ref,sources:[{source:'codex'}]}],daily:[],hourly:[],
 cost:{basis:'api-list-price',currency:'USD',pricesAsOf:'2026-10-01',models:{today:[],recent7d:[],recent30d:[]},
  hourly:[bucket('2026-11-04T12:00:00Z',2_000_000)],daily:[bucket('2026-11-04',2_000_000)],
  ...(publicationStale===undefined?{}:{publicationStale})}}});
const render=(d,locale='en',range='today')=>usageHTML(d,[row],[row],undefined,[],instant,instant,range,locale,()=>'',()=>'',()=>'');

for(const range of ['today','7d','30d'])
test('F08 D787 D702: a stale publication marks the estimated price on the TE Usage page ('+range+')',()=>{
 const html=render(data(true),'en',range);
 assert.match(html.lower,/data-role="te-usage-price-stale"[^>]*>Prices may be out of date</);
 assert.match(html.lower,/≈\$2/,'the estimate itself is still shown');
 assert.match(render(data(true),'zh-CN',range).lower,/data-role="te-usage-price-stale"[^>]*>价格可能已过期</);
});

test('F08: a fresh or unreported publication adds no stale mark',()=>{
 assert.doesNotMatch(render(data(false)).lower,/te-usage-price-stale/);
 assert.doesNotMatch(render(data(undefined)).lower,/te-usage-price-stale/);
});

test('F08: no priced tokens means no price and no stale mark',()=>{
 const d=data(true);
 const unpriced=at=>({...bucket(at,0),unpricedTokens:2_000_000,estimatedUsd:null});
 d.history.cost.hourly=[unpriced('2026-11-04T12:00:00Z')];
 d.history.cost.daily=[unpriced('2026-11-04')];
 assert.doesNotMatch(render(d).lower,/te-usage-price-stale/);
});
