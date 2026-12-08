// SPDX-License-Identifier: MIT
// b8-owner-21 (CKP-MFD-65): the Models page lists every model with its share bar, ≈cost and share and its current effort, from the
// same usage the lever cards read, also inside a subscription scope. The history is keyed by provider ids, as the producer writes it.
process.env.TZ='America/Los_Angeles';
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,symlinkSync} from 'node:fs';
import {assertChartOrder} from '../chart-order.mjs';
import {usageRows} from '../../../cockpit/study/rocket-r1/mfd-pages/tune.js';
import {tune as page} from '../../../cockpit/study/rocket-r1/mfd-pages/tune.js';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';

globalThis.document??={documentElement:{}};
setLanguage('zh-CN');
const compiled=new URL('../../../cockpit/.tmp/compiled/',import.meta.url);
if(!existsSync(new URL('study',compiled)))symlinkSync('../../study',new URL('study',compiled).pathname);
const {historyView}=await import('../../../cockpit/.tmp/compiled/src/prototype-history.js');
const {cardUsage}=await import('../../../cockpit/.tmp/compiled/src/model-card.js');

const now=Date.parse('2026-11-30T18:00:00Z');
const OWNER=[['gpt-6.2-sol','Sol 6.2',1.2e9,278],['gpt-6.1-sol','Sol 6.1',1.3e9,294],['gpt-6.1-terra','Terra 6.1',71.5e6,4.6],['gpt-6.2-astra','Astra 6.2',9e6,1.1],['gpt-6-astra','Astra 6',4e6,.5],['gpt-6-luna','Luna 6',1e6,.1]];
const row=(m,tokens,usd)=>({model:m,source:'codex',estimatedUsd:usd,approximate:false,pricedTokens:tokens,unpricedTokens:0});
const wire=()=>({coverage:'local-history',subscriptions:[{subscriptionRef:'ref1',sources:[{source:'codex'}]},{subscriptionRef:'ref2',sources:[{source:'zcode'}]}],daily:[],hourly:[],cycles:[],dailyFrom:null,projects:{recent7d:[],recent30d:[]},usage:null,
 models:{recent7d:{top:OWNER.map(o=>({name:o[0],observedOutputTokens:o[2]/10})),totalObservedOutputTokens:1},recent30d:{top:OWNER.map(o=>({name:o[0],observedOutputTokens:o[2]/10})),totalObservedOutputTokens:1}},
 cost:{basis:'api-list-price',currency:'USD',pricesAsOf:'2026-11-30',daily:[],hourly:[],models:{today:[],recent7d:OWNER.map(o=>row(o[0],o[2],o[3])),recent30d:OWNER.map(o=>row(o[0],o[2],o[3]))},total:{today:null,last7d:null,last30d:null}}});
const ids=new Map([['ref1','acc'],['ref2','acc2']]);
const hv=historyView({subscriptions:[{subscriptionRef:'ref1'},{subscriptionRef:'ref2'}],history:wire()},ids,now,'zh-CN');
const e=[['Low',40,.2,60],['Med',45,.4,120],['High',48,.8,240]];
const models=OWNER.map(o=>({id:o[0],name:o[1],short:o[1],rec:'Med',e,pool:'codex'}));
const sess=(id,effort)=>({model:id,effort,fast:false,tool:'codex',sub:'acc',running:false,startedAt:now-36e5,endedAt:now-30e5});
const view=(more={})=>({now,accounts:[{id:'acc',pool:'codex',colour:'#6aa8ff'}],models,listModels:models,sessionRanking:[sess('gpt-6.2-sol','medium'),sess('gpt-6.1-sol','medium'),sess('gpt-6.1-terra','medium'),sess('gpt-6.2-astra','high'),sess('gpt-6-astra','low'),sess('gpt-6-luna','high')],...hv,...more});
const html=(ui)=>page.render(view(),{range:'30d',lang:'zh-CN',now,tab:'list',...ui});
const cells=h=>[...h.matchAll(/<button[^>]*data-model="([^"]+)"[^>]*title="([^"]*)"[^>]*>(.*?)<\/button>/g)].map(m=>{const g=c=>new RegExp('class="'+c+'"[^>]*>([^<]*)<').exec(m[3])?.[1]??'';
 return {id:m[1],tip:m[2],cur:/(?:现在|now) (\w+)/.exec(m[2])?.[1]??'',ability:g('md-an'),cost:/≈\$[\d.k]+/.exec(m[2])?.[0]??'',taskCost:g('md-cn'),share:g('md-s'),
  bars:[...m[3].matchAll(/class="md-(?:ab|cb)"[^>]*><b data-p="(\d+)"/g)].map(b=>+b[1])};});

test('b8-owner-21 the page reads the lever cards\' tokens for every model (same cardUsage)',()=>{
 const cards=cardUsage(wire(),'30d');
 for(const o of OWNER)assert.equal(hv.modelRanking.recent30d.top.find(t=>t.name===o[0])?.tokens,cards.get(o[0]).tokens,o[0]);
});

for(const scope of [null,'acc'])test('b8-owner-21 every row shows ≈cost and share, and its own current effort ('+(scope?'subscription scope':'all')+')',()=>{
 const {rows,hasUsage}=usageRows(view(),{range:'30d',scope});
 assert.ok(hasUsage,'the list is in usage mode');
 assert.ok(rows.every(r=>r.tokens>0),'every row has tokens');
 const c=cells(html({scope}));
 assert.equal(c.length,6);
 for(const r of c){assert.match(r.cost,/^≈\$/,r.id+' cost');assert.match(r.share,/^(\d+|&lt;1)%$/,r.id+' share');assert.ok(r.cur,r.id+' current effort');}
 assert.deepEqual(c.map(r=>r.cur),['Med','Med','Med','High','Low','High']);
 assertChartOrder(c.map((r,i)=>({id:r.id,pos:i})),OWNER.map(o=>o[0]),'models page row order');
});

test('b8-owner-21 D515: a subscription scope reads only that subscription\'s own sources (rows of another source are not counted)',()=>{
 const w=wire();w.cost.models.recent30d.push({...row('gpt-6.2-sol',5e9,999),source:'zcode'});
 const h2=historyView({subscriptions:[{subscriptionRef:'ref1'},{subscriptionRef:'ref2'}],history:w},ids,now,'zh-CN');
 const mine=h2.modelUseBySub.acc.recent30d,other=h2.modelUseBySub.acc2.recent30d;
 assert.equal(mine.top.find(t=>t.name==='gpt-6.2-sol').tokens,1.2e9);assert.equal(mine.cost['gpt-6.2-sol'],278);
 assert.equal(other.top.length,1);assert.equal(other.cost['gpt-6.2-sol'],999);
});

test('D515 every row shows an ability bar and a cost bar from its ★ row even with an empty history; the best listed model fills its bar',()=>{
 const empty=historyView({subscriptions:[],history:null},new Map(),now,'zh-CN');
 const m2=OWNER.map((o,i)=>({id:o[0],name:o[1],short:o[1],rec:'Med',e:[['Low',40,.2,60],['Med',40+i*4,.4+i*.3,120]],pool:'codex'}));
 const c=cells(page.render({...view(),...empty,models:m2,listModels:m2},{range:'30d',lang:'zh-CN',now,scope:null}));
 assert.equal(c.length,6);
 for(const r of c){assert.match(r.ability,/^\d+\.\d$/);assert.match(r.taskCost,/^\$\d/);assert.equal(r.bars.length,2);assert.ok(r.bars.every(b=>b>0));assert.equal(r.cost,'');assert.equal(r.share,'—');}
 assert.deepEqual(c.map(r=>r.ability),['40.0','44.0','48.0','52.0','56.0','60.0']);
 assert.equal(Math.max(...c.map(r=>r.bars[0])),100);assert.equal(Math.max(...c.map(r=>r.bars[1])),100);
 assertChartOrder(c.map((r,i)=>({id:r.id,pos:r.bars[0]})),['gpt-6.2-sol','gpt-6.1-sol','gpt-6.1-terra','gpt-6.2-astra','gpt-6-astra','gpt-6-luna'],'ability bars grow with ability');
});

const costless=()=>({...wire(),cost:undefined,models:{recent7d:{top:[{name:'gpt-6.2-sol',observedOutputTokens:100}],totalObservedOutputTokens:200},recent30d:{top:[{name:'gpt-6.2-sol',observedOutputTokens:100}],totalObservedOutputTokens:200}}});
test('macrevb-1364-3 a share divides by the range\'s whole tokens: 100 known + 100 unattributed reads 50 %, in the card, all-scope and subscription scope',()=>{
 const w=wire();w.cost.models.recent30d=[row('gpt-6.2-sol',100,1),{...row('mystery-model',100,0),pricedTokens:0,unpricedTokens:100},{...row('gpt-6.1-sol',900,9),source:'zcode'}];
 const h2=historyView({subscriptions:[{subscriptionRef:'ref1'},{subscriptionRef:'ref2'}],history:w},ids,now,'zh-CN');
 assert.equal(h2.modelUseBySub.acc.recent30d.tokens,200,'the second source stays out of the denominator');
 const scoped=usageRows({...view(),...h2,models,listModels:models},{range:'30d',scope:'acc'});
 assert.equal(Math.round(100*scoped.rows.find(r=>r.m.id==='gpt-6.2-sol').tokens/scoped.total),50);
 const all=usageRows({...view(),...h2,models,listModels:models},{range:'30d',scope:null});
 assert.equal(h2.modelRanking.recent30d.tokens,1100);
 assert.ok(all.total>=1100);
 const html=page.render({...view(),...h2,models,listModels:models},{range:'30d',lang:'zh-CN',now,scope:'acc'});
 assert.match(html,/data-model="gpt-6.2-sol"[^>]*>(?:(?!<\/button>).)*<span class="md-s">50%</);
});
test('macrevb-1364-2 without a cost section a subscription scope has no model use at all: dashes, never device-wide use (one bound subscription, or two)',()=>{
 const one=historyView({subscriptions:[{subscriptionRef:'ref1'}],history:{...costless(),subscriptions:[wire().subscriptions[0]]}},ids,now,'zh-CN');
 assert.equal(one.modelUseBySub.acc,undefined);
 const two=historyView({subscriptions:[{subscriptionRef:'ref1'},{subscriptionRef:'ref2'}],history:costless()},ids,now,'zh-CN');
 assert.equal(two.modelUseBySub.acc,undefined);assert.equal(two.modelUseBySub.acc2,undefined);
 const html=page.render({...view(),...one,models,listModels:models},{range:'30d',lang:'zh-CN',now,scope:'acc'});
 assert.deepEqual([...html.matchAll(/<span class="md-s">([^<]*)</g)].map(m=>m[1]),Array(6).fill('—'));
 // the all-scope list keeps its shares
 assert.match(page.render({...view(),...one,models,listModels:models},{range:'30d',lang:'zh-CN',now,scope:null}),/<span class="md-s">\d+%</);
});
test('macrevb-1364-3 the share\'s whole is the subscribed source\'s complete day total when the 64-row model list omits the unattributed row',()=>{
 const w=wire();
 // the capped list names only the model and another source's rows; the unattributed 100 tokens are in the source's day bucket only
 w.cost.models.recent30d=[row('gpt-6.2-sol',100,1),{...row('gpt-6.1-sol',900,9),source:'zcode'}];
 w.cost.daily=[{at:'2026-11-29',source:'codex',estimatedUsd:1,approximate:false,pricedTokens:100,unpricedTokens:100},{at:'2026-11-29',source:'zcode',estimatedUsd:9,approximate:false,pricedTokens:900,unpricedTokens:0}];
 const data={subscriptions:[{subscriptionRef:'ref1'},{subscriptionRef:'ref2'}],history:w};
 const h2=historyView(data,ids,now,'zh-CN');
 assert.equal(h2.modelUseBySub.acc.recent30d.tokens,200,'the other source stays out of the denominator');
 const html=page.render({...view(),...h2,models,listModels:models},{range:'30d',lang:'zh-CN',now,scope:'acc'});
 assert.match(html,/data-model="gpt-6.2-sol"[^>]*>(?:(?!<\/button>).)*<span class="md-s">50%</);
 assert.equal(h2.modelRanking.recent30d.tokens,1100);
});

// b8-owner-77/78 (owner 2026-12-03): Today showed shares on the lever cards but "no per-model use yet" and dashes on the Models page.
// Every range, Today included, reads one definition: the card's tokens and the page's tokens come from the same cardUsage, the share's whole is the range's whole.
test('b8-owner-77 Today: the Models page lists the lever cards\' tokens and shares, in all scope and in a subscription scope',()=>{
 const w=wire();
 w.cost.models.today=[row('gpt-6.2-astra',348,3),row('gpt-6.2-sol',1130,9),{...row('gpt-6.1-sol',500,5),source:'zcode'}];
 w.cost.daily=[{at:'2026-11-30',source:'codex',estimatedUsd:12,approximate:false,pricedTokens:1478,unpricedTokens:0},{at:'2026-11-30',source:'zcode',estimatedUsd:5,approximate:false,pricedTokens:500,unpricedTokens:0}];
 const data={subscriptions:[{subscriptionRef:'ref1'},{subscriptionRef:'ref2'}],history:w};
 const h2=historyView(data,ids,now,'zh-CN');
 const cards=cardUsage(w,'today');
 for(const name of ['gpt-6.2-astra','gpt-6.2-sol'])assert.equal(h2.modelRanking.today.top.find(t=>t.name===name)?.tokens,cards.get(name).tokens,name);
 for(const scope of [null,'acc']){
  const page2=page.render({...view(),...h2,models,listModels:models},{range:'today',lang:'zh-CN',now,tab:'list',scope});
  assert.doesNotMatch(page2,/暂无按模型的用量/,'Today is a usage list, not the empty note');
  const c=cells(page2),by=Object.fromEntries(c.map(r=>[r.id,r]));
  assert.match(by['gpt-6.2-sol'].share,/^\d+%$/,'Sol share (scope '+scope+')');
  assert.match(by['gpt-6.2-astra'].share,/^\d+%$/,'Astra share (scope '+scope+')');
 }
 // One definition: inside the subscription scope the share is the card-style share of that subscription's own tokens.
 const scoped=usageRows({...view(),...h2,models,listModels:models},{range:'today',scope:'acc'});
 assert.equal(Math.round(100*scoped.rows.find(r=>r.m.id==='gpt-6.2-sol').tokens/scoped.total),Math.round(100*1130/1478));
 assert.match(page.render({...view(),...h2,models,listModels:models},{range:'today',lang:'zh-CN',now,tab:'list',scope:null}),/≈\$/,'Today shows ≈cost too');
});

// Coordinator 12-07 (b8-owner-78 leftover): the card and the Models page divide by one whole. A day whose capped model list omits
// unattributed use reads the same percent on the lever card (cardUsage + rangeWhole) and on the page, in every range.
test('b8-owner-78 a day with unattributed usage reads the same percent on the card and on the Models page',async()=>{
 const {rangeWhole}=await import('../../../cockpit/.tmp/compiled/src/prototype-cost.js');
 const w=wire();
 w.cost.models.recent7d=[row('gpt-6.2-sol',100,1)];w.cost.models.recent30d=[row('gpt-6.2-sol',100,1)];w.cost.models.today=[row('gpt-6.2-sol',100,1)];
 const day={at:'2026-11-30',source:'codex',estimatedUsd:1,approximate:false,pricedTokens:100,unpricedTokens:300};
 w.cost.daily=[day];
 const data={subscriptions:[{subscriptionRef:'ref1'},{subscriptionRef:'ref2'}],history:w};
 const h2=historyView(data,ids,now,'zh-CN');
 for(const [range,ui] of [['today','today'],['7d','7d'],['30d','30d']]){
  const card=cardUsage(w,range,rangeWhole(data,range,now)).get('gpt-6.2-sol');
  assert.equal(Math.round(card.share*100),25,range+' card');
  const html=page.render({...view(),...h2,models,listModels:models},{range:ui,lang:'zh-CN',now,tab:'list',scope:null});
  assert.equal(cells(html).find(r=>r.id==='gpt-6.2-sol').share,Math.round(card.share*100)+'%',range+' page');
 }
});
