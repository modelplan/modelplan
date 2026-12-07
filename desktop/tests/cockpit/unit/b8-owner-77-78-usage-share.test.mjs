// SPDX-License-Identifier: MIT
// b8-owner-77 / b8-owner-78 (D515): the fader card and the 模型 page show the SAME share for the same model and window, in 今天, 7天 and 30天.
// The numbers are the owner's 12-02 screenshots: today Astra 34.8M + Sol 6.2 113M of 162M (22 % / 70 %); 7 days Astra 349M, Sol 6.2 288M, Sol 6.1 15.1M of 768M.
process.env.TZ='America/Los_Angeles';
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,symlinkSync} from 'node:fs';
import {usageRows,tune as page} from '../../../cockpit/study/rocket-r1/mfd-pages/tune.js';
import {card} from '../../../cockpit/study/rocket-r1/fader-view.js';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';
import '../../../cockpit/study/rocket-r1/strings/faders.js';

globalThis.document??={documentElement:{}};
setLanguage('zh-CN');
const compiled=new URL('../../../cockpit/.tmp/compiled/',import.meta.url);
if(!existsSync(new URL('study',compiled)))symlinkSync('../../study',new URL('study',compiled).pathname);
const {historyView}=await import('../../../cockpit/.tmp/compiled/src/prototype-history.js');
const {cardUsageIn}=await import('../../../cockpit/.tmp/compiled/src/model-card.js');
const {costView,windowTokens}=await import('../../../cockpit/.tmp/compiled/src/prototype-cost.js');

const now=Date.parse('2026-12-02T18:00:00Z');
const row=(model,tokens,usd)=>({model,source:'codex',estimatedUsd:usd,approximate:false,pricedTokens:tokens,unpricedTokens:0});
const TODAY=[row('astra',34.8e6,20),row('sol62',113e6,20),row('unknown',13.7e6,0)];
const D7=[row('astra',349e6,185),row('sol62',288e6,47),row('sol61',15.1e6,2.9),row('terra',80e6,1),row('luna',35.9e6,.1)];
// the day buckets: today 162M whole (13.7M of it unattributed + a model the page does not list), the other six days 606.5M, so the 7 days are 768M
const day=(at,tokens)=>({at,source:'codex',estimatedUsd:1,approximate:false,pricedTokens:tokens,unpricedTokens:0});
const DAILY=[day('2026-12-02',161.5e6),day('2026-12-01',606.5e6)];
const wire=()=>({coverage:'local-history',subscriptions:[{subscriptionRef:'r',sources:[{source:'codex'}]}],daily:[],hourly:[],cycles:[],dailyFrom:null,projects:{recent7d:[],recent30d:[]},usage:null,
 models:{recentToday:{top:[],totalObservedOutputTokens:0},recent7d:{top:[],totalObservedOutputTokens:0},recent30d:{top:[],totalObservedOutputTokens:0}},
 cost:{basis:'api-list-price',currency:'USD',pricesAsOf:'2026-12-01',daily:DAILY,hourly:[],models:{today:TODAY,recent7d:D7,recent30d:D7},total:{today:null,last7d:null,last30d:null}}});
const hv=historyView({subscriptions:[{subscriptionRef:'r'}],history:wire()},new Map([['r','acc']]),now,'zh-CN');
const e=[['Low',40,.2,60],['Med',45,.4,120]];
const models=['astra','sol62','sol61','terra','luna'].map(id=>({id,name:id,short:id,rec:'Med',e,pool:'codex'}));
const view={now,accounts:[{id:'acc',pool:'codex',colour:'#6aa8ff'}],models,listModels:models,sessionRanking:[],...hv};
const html=range=>page.render(view,{range,lang:'zh-CN',now,scope:null});
const pageShare=(h,id)=>new RegExp('data-model="'+id+'"[^>]*>(?:(?!</button>).)*<span class="md-s">([^<]*)<').exec(h)?.[1];
const whole=range=>windowTokens(costView({subscriptions:[{subscriptionRef:'r'}],history:wire()},now),range,null);
const cardUse=(range,id)=>cardUsageIn(wire(),range,whole(range)).get(id);
const cardPct=(range,id)=>card({label:id,rec:'Med',cur:'Med'},{use:cardUse(range,id),live:false}).use?.[1];

test('b8-owner-77 today: the 模型 page lists today per model with the card\'s shares (no "no per-model use" title, no dashes)',()=>{
 const h=html('today');
 assert.doesNotMatch(h,/暂无按模型/);
 assert.equal(pageShare(h,'astra'),'22%');assert.equal(pageShare(h,'sol62'),'70%');assert.equal(pageShare(h,'sol61'),'—');
 assert.equal(cardPct('today','astra'),'22%');assert.equal(cardPct('today','sol62'),'70%');
 assert.equal(whole('today'),161.5e6,'the whole is the window\'s tokens, the line the cockpit shows');
});

test('b8-owner-78 7 days: Astra reads 349M of the 768M tokens (45 %), on the card AND the page; the shares add up to 100 %',()=>{
 const h=html('7d');
 assert.equal(whole('7d'),768e6);
 const expect={astra:'45%',sol62:'38%',sol61:'2%',terra:'10%',luna:'5%'};
 for(const [id,p] of Object.entries(expect)){assert.equal(pageShare(h,id),p,'page '+id);assert.equal(cardPct('7d',id),p,'card '+id);}
 assert.equal(Object.values(expect).reduce((n,p)=>n+parseInt(p),0),100);
});

test('b8-owner-78 the Astra card keeps its percent next to a long cost ("$185 45%"), the cost loses only its "≈"',()=>{
 const c=card({label:'Astra',rec:'Med',cur:'Med'},{use:cardUse('7d','astra'),live:false});
 assert.deepEqual(c.use,['$185','45%']);assert.equal(c.useFull[0],'≈$185');
});

for(const range of ['today','7d','30d'])test('b8-owner-77/78 invariant: the card and the page show the same share for the same model, '+range,()=>{
 const h=html(range);
 for(const id of ['astra','sol62'])assert.equal(pageShare(h,id),cardPct(range,id),id);
 const {rows,total}=usageRows(view,{range,scope:null});assert.equal(total,whole(range));assert.ok(rows.length);
});
