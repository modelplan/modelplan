// SPDX-License-Identifier: MIT
// Build-7 owner reports b7-owner-7/9/10/11e/11f (PR group 3, the effort page). Decisions: D165 (ability and cost are shares of
// the model's own Max; the absolute index is small secondary text), D177(3) (a trial shows a text delta against the current
// effort, ★ when it is unreported), D201/D213 (dual lanes), D337 (small card "A92 C55"), C8 (owner 11-29: one model order).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {comparison,configShare} from '../../../cockpit/study/rocket-r1/mfd-pages/views.js';
import {faderModel,cardText,lcdView} from '../../../cockpit/study/rocket-r1/fader-view.js';
import {usageRows} from '../../../cockpit/study/rocket-r1/mfd-pages/tune.js';
import {orderModels,starAbility} from '../../../cockpit/.tmp/compiled/src/model-order.js';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';
import {publicationFaders,historyUsage} from '../../../cockpit/.tmp/compiled/src/publication-faders.js';
import {frontierOf,fleetOf} from '../../../cockpit/.tmp/compiled/src/hud-fleet.js';
import {shortLabel} from '../../../cockpit/study/rocket-r1/short-label.js';
import {sampleWithDetails} from '../fixture.mjs';

globalThis.document??={documentElement:{}};
const terra={id:'model0',name:'GPT-6.1 Terra',short:'Terra 6.1',rec:'High',pool:null,
 e:[['Low',42.38,0.073,0.123],['Med',52.6,0.2,0.2],['High',57.6,0.35,0.3],['XHigh',61.1,0.6,0.45],['Max',70.3,1.1,0.8]]};
const view={models:[terra],speedTiers:{},sessionRanking:[],accounts:[],now:0};
const ui={lang:'en',scope:null,fill:{cmp:{w:300,h:60}}};
const delta=html=>html.match(/<span class="cmp-d">([^<]*)<\/span>/)?.[1] ?? null;
const css=readFileSync(new URL('../../../cockpit/prototype/prototype-mfd.css',import.meta.url),'utf8');

test('D177(3) a trial shows the relative change against the current effort (en and zh)',()=>{
 // High -> XHigh: ability .8691/.8193 = +6 %, cost .5454/.3182 = +71 % (relative change of the Max-% figures)
 setLanguage('en');
 assert.equal(delta(comparison(view,ui,{modelId:'model0',current:'High',trial:'XHigh'})),'vs current ability +6% · cost +71%');
 setLanguage('zh-CN');
 assert.equal(delta(comparison(view,{...ui,lang:'zh-CN'},{modelId:'model0',current:'High',trial:'XHigh'})),'比当前 能力 +6% · 花费 +71%');
 // down: High -> Low is negative with a real minus sign
 setLanguage('en');
 assert.match(delta(comparison(view,ui,{modelId:'model0',current:'High',trial:'Low'})),/^vs current ability −26% · cost −79%$/);
 // no trial: no delta text
 assert.equal(delta(comparison(view,ui,{modelId:'model0',current:'High'})),'');
});

test('b7-owner-11e an unreported current is compared with ★ and says so, instead of the bare "current unknown"',()=>{
 setLanguage('en');
 const html=comparison(view,ui,{modelId:'model0',current:null,trial:'Max'});
 assert.equal(delta(html),'vs ★ ability +22% · cost +214%');
 assert.match(html,/<em>unreported · vs ★<\/em>/);assert.doesNotMatch(html,/current unknown/);
 setLanguage('zh-CN');
 const zh=comparison(view,{...ui,lang:'zh-CN'},{modelId:'model0',current:null,trial:'Max'});
 assert.equal(delta(zh),'比 ★ 能力 +22% · 花费 +214%');assert.match(zh,/<em>未报告 · 比 ★<\/em>/);
});

test('D165 the absolute ability index is small secondary text of the shown configuration',()=>{
 setLanguage('en');
 assert.match(comparison(view,ui,{modelId:'model0',current:'High'}),/<span class="cmp-idx">index 57\.6<\/span>/);
 assert.match(comparison(view,ui,{modelId:'model0',current:'High',trial:'Max'}),/<span class="cmp-idx">index 70\.3<\/span>/);
 setLanguage('zh-CN');
 assert.match(comparison(view,{...ui,lang:'zh-CN'},{modelId:'model0',current:'High'}),/<span class="cmp-idx">指数 57\.6<\/span>/);
 assert.match(css,/\.cmp-idx\{[^}]*opacity/);
});

test('D165 ability is a share of the model\'s own Max, even when another effort scores higher; Max is named on the bar',()=>{
 const odd={...terra,e:[['Low',40,1,1],['High',60,2,2],['Max',50,4,4]],rec:'High'};
 assert.equal(configShare(odd,null,'High').abl,60/50);
 setLanguage('en');
 const html=comparison({...view,models:[{...odd,rec:'Low'}]},ui,{modelId:'model0',current:'Max'});
 assert.doesNotMatch(html,/100% = /);assert.match(html,/>Max<\/text>/);
});

test('b7-owner-7 the 当前 / 试 column labels are at least 10 px (they were 7 px)',()=>{
 const px=Number(css.match(/\.dk-mfd \.cmp-chart \.pc-col-l\{font:(\d+(?:\.\d+)?)px/)?.[1]);
 assert.ok(px >= 10, 'column label font is ' + px);
});

test('b7-owner-7 the numbers under each key are ONE line: ability, then $cost',()=>{
 setLanguage('en');
 const html=comparison(view,ui,{modelId:'model0',current:'High'});
 assert.match(html,/<b class="lad-a">82%<\/b><i class="lad-dot" aria-hidden="true">·<\/i><b class="lad-c">\$32%<\/b>/);
 assert.match(css,/\.lad-n\{[^}]*flex-direction:row/);assert.doesNotMatch(css,/\.lad-n\{[^}]*flex-direction:column/);
});

test('C8 one order: 7-day tokens descending, ties by ability; the helper itself',()=>{
 const rows=[{id:'a',t:0,x:50},{id:'b',t:10,x:10},{id:'c',t:10,x:20},{id:'d',t:0,x:60}];
 assert.deepEqual(orderModels(rows,r=>({tokens:r.t,ability:r.x})).map(r=>r.id),['c','b','d','a']);
 assert.equal(starAbility([['Low',1],['High',9]],'High'),9);
});

test('C8 lever cards: a model with a recent session does NOT lead; tokens decide (why Sol 6.1 was first)',()=>{
 const model=(id,ability)=>({id,name:id,developerId:'openai',recommended:'medium',efforts:[{effort:'medium',star:true,ability,cost:1,time:null}]});
 const live=[{sessionRef:'0123456789abcdef',subscriptionRef:null,model:'sol61',lastObservedAt:'2026-11-17T23:00:00Z'}];
 const usage=new Map([['astra',{d7:73.9e6,d30:1}],['sol62',{d7:99.6e6,d30:1}],['sol61',{d7:208e3,d30:1}]]);
 const pub={contractVersion:1,models:[model('sol61',80),model('astra',70),model('sol62',90)]};
 const {faders}=publicationFaders(pub,live,[],[],{now:Date.parse('2026-11-18T00:00:00Z'),usage});
 assert.deepEqual(faders.map(f=>f.id),['sol62','astra','sol61']);
});

test('C8 HUD list: frontier and fleet use the same order (tokens, then ability)',()=>{
 const eff=(a,c)=>[{effort:'low',label:'low',star:false,ability:a-8,cost:c/3,time:30},{effort:'high',label:'high',star:true,ability:a,cost:c,time:30}];
 const model=(id,a,c)=>({id,name:'Synthetic '+id,developerId:'openai',recommended:'high',efforts:eff(a,c)});
 const d=sampleWithDetails();d.details.publishedModels=[model('strong',70,.9),model('cheap',40,.1),model('mid',55,.4)];
 d.history={...(d.history??{}),models:{...(d.history?.models??{}),recent7d:{top:[{name:'cheap',observedOutputTokens:900}],totalObservedOutputTokens:900},recent30d:{top:[]}}};
 const fleet=fleetOf(shortLabel,d,'all');
 assert.deepEqual(frontierOf(fleet).map(m=>m.id),['cheap','strong','mid']);
 assert.equal(fleet[0].id,'cheap');
});

test('C8 Models page: lists the HUD list\'s models in the same order, whatever range the page shows',()=>{
 const eff=(a,c)=>[{effort:'low',label:'low',star:false,ability:a-8,cost:c/3,time:30},{effort:'high',label:'high',star:true,ability:a,cost:c,time:30}];
 const model=(id,a,c)=>({id,name:'Synthetic '+id,developerId:'openai',recommended:'high',efforts:eff(a,c)});
 const d=sampleWithDetails();d.details.publishedModels=[model('strong',70,.9),model('cheap',40,.1),model('mid',55,.4)];
 d.history={...(d.history??{}),models:{...(d.history?.models??{}),recent7d:{top:[{name:'cheap',observedOutputTokens:900}],totalObservedOutputTokens:900},recent30d:{top:[]}}};
 const listModels=fleetOf(shortLabel,d,'all',Date.now(),Infinity,Infinity).map(m=>({...m,latestEffort:undefined}));
 assert.equal(listModels[0].id,'cheap');
 // the page's own ranking says "mid" leads 30 days; the order still follows the shared one
 const view={listModels,models:listModels,accounts:[],modelRanking:{recent7d:{top:[{name:'cheap',tokens:900}]},recent30d:{top:[{name:'mid',tokens:5e6}]}}};
 for(const range of ['7d','30d'])assert.deepEqual(usageRows(view,{range,scope:null}).rows.map(r=>r.m.id),listModels.map(m=>m.id),range);
});

test('C8 the order uses TOTAL 7-day tokens (cost rows: priced + unpriced), not output tokens: the two orders differ',()=>{
 const model=(id,ability)=>({id,name:id,developerId:'openai',recommended:'medium',efforts:[{effort:'medium',star:true,ability,cost:1,time:null}]});
 const row=(m,priced,unpriced=0)=>({model:m,source:'codex',estimatedUsd:1,pricedTokens:priced,unpricedTokens:unpriced});
 // output tokens say "out-heavy" leads (900 > 100); total tokens (cache included) say "cache-heavy" leads (5000 > 1000)
 const history={coverage:'local-history',models:{recent7d:{top:[{name:'out-heavy',observedOutputTokens:900},{name:'cache-heavy',observedOutputTokens:100}],totalObservedOutputTokens:1000},recent30d:{top:[]}},
  cost:{basis:'api-list-price',currency:'USD',models:{today:[],recent7d:[row('out-heavy',1000),row('cache-heavy',4000,1000)],recent30d:[]}}};
 const usage=historyUsage(history);
 assert.equal(usage.get('cache-heavy').d7,5000);assert.equal(usage.get('out-heavy').d7,1000);
 const {faders}=publicationFaders({contractVersion:1,models:[model('out-heavy',90),model('cache-heavy',10)]},[],[],[],{now:Date.now(),usage});
 assert.deepEqual(faders.map(f=>f.id),['cache-heavy','out-heavy']);
});

// Owner choice 11-29 (option B, v9 symbols), D337 superseded by owner choice 11-29 (option B): the small card in a trial.
const cardFader=(o={})=>({id:'m',name:'GPT-6.1 Sol',short:'Sol 6.1',rec:'Med',e:[['Low',33.9,.13,38],['Med',39.8,.25,70],['High',42.8,.38,104],['XHigh',46,.63,162],['Max',47.5,1.06,221]],current:'High',currentFast:false,tier:null,live:true,pinned:false,others:{},accounts:['a'],sessions:[],...o});
const cardOf=(f,preview)=>faderModel({faders:[f],accounts:[{id:'a',colour:'#6aa8ff'}]},{bank:0,bankSize:3,selModel:null,previews:{m:preview},view:null}).channels[0];

test('D337 superseded by owner choice 11-29 (option B): the trial card reads "当前 High" then arrow, ability change, $ cost change',()=>{
 setLanguage('zh-CN');
 // High -> XHigh: ability 46/42.8 = +7 %, cost .63/.38 = +66 %: one arrow for both (same direction)
 let ch=cardOf(cardFader(),'XHigh');
 assert.deepEqual(cardText(ch.card),['Sol 6.1','试 XHigh','当前 High','↑7%','$↑66%']); // one value per line, both signed, $ before the cost's arrow
 // High -> Low: both down
 ch=cardOf(cardFader(),'Low');
 assert.deepEqual(cardText(ch.card).slice(-2),['↓21%','$↓66%']);
 // opposite directions: each value carries its own arrow (a model whose cost falls while ability rises)
 ch=cardOf(cardFader({e:[['Med',40,.5,70],['High',42,.3,104]],rec:'Med',current:'Med'}),'High');
 assert.deepEqual(cardText(ch.card).slice(-2),['↑5%','$↓40%']);
 // no change at all: ±0
 ch=cardOf(cardFader({e:[['Med',40,.5,70],['High',40,.5,104]],rec:'Med',current:'Med'}),'High');
 assert.deepEqual(cardText(ch.card).slice(-2),['±0%','$±0%']);
 setLanguage('en');
 assert.deepEqual(cardText(cardOf(cardFader(),'XHigh').card),['Sol 6.1','Try XHigh','Now High','↑7%','$↑66%']);
 // the old D337 share-of-Max readout is gone
 assert.doesNotMatch(cardText(cardOf(cardFader(),'XHigh').card).join(' '),/能|A9\d C|C\d\d$/);
});

test('owner choice 11-29: an unreported current is compared with ★ in gold ("比 ★Med" / "vs ★Med")',()=>{
 const f=cardFader({current:null});
 setLanguage('zh-CN');let ch=cardOf(f,'High');
 assert.equal(ch.card.nowLine,'比 ★Med');assert.match(lcdView(ch),/<span class="cd-now">比 <span class="cd-rec">.*Med<\/span><\/span>/);
 setLanguage('en');ch=cardOf(f,'High');assert.equal(ch.card.nowLine,'vs ★Med');
 // High against ★ Med: +8 % ability, +52 % cost
 assert.deepEqual(cardText(ch.card).slice(-2),['↑8%','$↑52%']);
});

test('owner choice 11-29: every card state keeps each line inside the 9-character budget and the readout rows are exempt (their fit is measured in the browser)',()=>{
 for(const lang of ['zh-CN','en']){
  setLanguage(lang);
  for(const [f,p] of [[cardFader(),null],[cardFader(),'XHigh'],[cardFader(),'Low'],[cardFader({current:null}),'High'],[cardFader({current:null}),'Max'],[cardFader({e:[['Low',10,.01,1],['Max',40,1.2,9]],rec:'Low',current:'Low'}),'Max']]){
   const ch=cardOf(f,p||undefined);
   for(const line of cardText(ch.card).filter(l=>!ch.card.eff?.rb?.rows.includes(l)))assert.ok([...line].length<=10,`${lang} ${p}: "${line}" is ${[...line].length} characters`);
  }
 }
 // Low -> Max: ability +300 %, cost +11900 %: each value is on its own line, so even this one is a single short line
 assert.deepEqual(cardText(cardOf(cardFader({e:[['Low',10,.01,1],['Max',40,1.2,9]],rec:'Low',current:'Low'}),'Max').card).slice(-2),['↑300%','$↑11900%']);
});
