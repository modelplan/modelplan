// SPDX-License-Identifier: MIT
// D541 / D637 (2026-12-08): usage surfaces list every used model; a model without a ★ never gets a fake ★; a tentative effort stays off
// the cross-model coordinates. Spec: unscored-models-1208/spec-zh.md.
process.env.TZ='America/Los_Angeles';
import test from 'node:test';
import assert from 'node:assert/strict';
import {publicationFaders} from '../../../cockpit/.tmp/compiled/src/publication-faders.js';
import {fieldModel} from '../../../cockpit/.tmp/compiled/src/field-model.js';
import {sampleWithDetails} from '../fixture.mjs';
import {fleetOf,frontierFleetOf,chartFleetOf} from '../../../cockpit/.tmp/compiled/src/hud-fleet.js';
import {usageRows,tune as page} from '../../../cockpit/study/rocket-r1/mfd-pages/tune.js';
import {faderModel,marksView,stripAria} from '../../../cockpit/study/rocket-r1/fader-view.js';
import {frontierSvg} from '../../../cockpit/study/rocket-r1/mfd-pages/frontier.js';
import {comparison} from '../../../cockpit/study/rocket-r1/mfd-pages/views.js';
import {setLanguage,t} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';
import '../../../cockpit/study/rocket-r1/strings/host.js';
import '../../../cockpit/study/rocket-r1/strings/faders.js';

globalThis.document??={documentElement:{}};
setLanguage('zh-CN');
const eff=(effort,label,ability,cost,extra={})=>({effort,label,star:false,ability,cost,time:10,...extra});
const starred={id:'a',name:'Alpha',developerId:'openai',recommended:'medium',efforts:[eff('low','Low',30,.1),eff('medium','Med',40,.2,{star:true}),eff('high','High',44,.5)]};
const noStar={id:'b',name:'Beta',developerId:'openai',recommended:'',efforts:[eff('low','Low',20,.1),eff('high','High',33,.9),eff('medium','Med',28,.4)]};
const pending={id:'p',name:'Pending One',developerId:'openai',recommended:'',efforts:[]};
const pub={contractVersion:1,models:[starred,noStar,pending]};
const sess=model=>({sessionRef:'s-'+model,model,state:'running',lastObservedAt:new Date(Date.now()-6e4).toISOString()});

test('D541 D637 a model without a ★ is listed on the faders with no recommended effort',()=>{
 const {faders}=publicationFaders(pub,[sess('b'),sess('p')],[],[],{now:Date.now()});
 const b=faders.find(f=>f.id==='b'),p=faders.find(f=>f.id==='p');
 assert.ok(b,'a scored model without ★ is a fader');assert.equal(b.rec,'');assert.equal(b.noRec,true);assert.equal(b.e.length,3);
 assert.ok(p,'a model with no efforts is a fader');assert.equal(p.rec,'');assert.equal(p.noRec,true);assert.equal(p.e.length,0);
 assert.equal(faders.find(f=>f.id==='a').rec,'Med');assert.equal(faders.find(f=>f.id==='a').noRec,undefined);
});
test('D637 a model without a ★ shows no fake ★ and its highest effort (website effortFor parity)',()=>{
 const m=fieldModel(noStar);
 assert.equal(m.rec,'');assert.deepEqual(m.sel,['High',33,.9,10]);
 assert.equal(fieldModel(starred).rec,'Med');
});
test('D637 a tentative effort is not placed on the HUD or chart coordinates but stays in the list',()=>{
 const tent={id:'t',name:'Synthetic t',developerId:'openai',recommended:'high',efforts:[eff('high','High',90,.05,{star:true,provisional:true})]};
 const normal={id:'n',name:'Synthetic n',developerId:'openai',recommended:'high',efforts:[eff('high','High',50,.3,{star:true})]};
 const d=sampleWithDetails();d.details.publishedModels=[normal,tent];
 const short=s=>s,ids=f=>f.map(m=>m.id);
 assert.equal(fieldModel(tent).provisional,true);
 assert.ok(!ids(frontierFleetOf(short,d,'all')).includes('t'));
 assert.ok(!ids(chartFleetOf(short,d,'all')).includes('t'));
 assert.ok(ids(frontierFleetOf(short,d,'all')).includes('n'),'a tentative model does not beat a normal one');
 assert.ok(ids(fleetOf(short,d,'all',Date.now(),10,Infinity)).includes('t'),'the list keeps it');
});
test('D637 the HUD hover has no rank; the strings say ★ effort, ability and cost',()=>{
 assert.equal(t('host.hudFacts',{e:'Med',a:'40.0',c:'$0.20'}),'★Med · 能力 40.0 · $0.20/任务');
 assert.equal(t('host.hudBasis'),'按能力与成本的前沿');
 assert.match(t('host.hudFactsNoStar',{e:'High',a:'33.0',c:'$0.90'}),/High（无推荐档位）/);
});
const view=(over={})=>({now:Date.now(),accounts:[],models:[],listModels:[{id:'a',name:'Alpha',short:'Alpha',rec:'Med',e:[['Low',30,.1,10],['Med',40,.2,10]]},{id:'b',name:'Beta',short:'Beta',rec:'',e:[['Low',20,.1,10],['High',33,.9,10]]}],
 knownIds:['a','b','p'],modelRanking:{recent7d:{top:[{name:'a',tokens:100},{name:'p',tokens:80},{name:'ghost-x',tokens:60},{name:'b',tokens:5}],tokens:245}},sessionRanking:[],...over});
test('D541 D637 the Models list lists every used model: unscored and unlisted rows, ordered by tokens, without a ★ or an ability',()=>{
 const {rows}=usageRows(view(),{range:'7d',scope:null});
 assert.deepEqual(rows.map(r=>r.m.id),['a','p','ghost-x','b']);
 assert.equal(rows[1].m.unscored,true);assert.ok(!rows[1].m.unlisted);
 assert.equal(rows[2].m.unscored,true);assert.equal(rows[2].m.unlisted,true);
 const html=page.render(view(),{range:'7d',lang:'zh-CN',now:Date.now(),tab:'list'});
 assert.match(html,/未评分/);assert.match(html,/未收录/);
 assert.ok(!/★<\/i>|★(?=[<"])/.test(html.replace(/★[A-Za-z]/g,'')),'no bare ★');
 const beta=/data-model="b"[^>]*title="([^"]*)"/.exec(html)[1];
 assert.match(beta,/无推荐档位/);assert.ok(!/★/.test(beta));
});

// D640 (2026-12-08): a scored model with no ★ shows its highest-ability available effort, labelled with the effort name only.
test('D640 the publication names the highest-ability effort that has a cost for a model without a ★',()=>{
 const {faders}=publicationFaders(pub,[],[],[],{now:Date.now()});
 assert.equal(faders.find(f=>f.id==='b').top,'High');
 assert.equal(faders.find(f=>f.id==='a').top,undefined);
 assert.equal(faders.find(f=>f.id==='p').top,undefined,'no efforts, nothing to show');
 const tie={id:'t',name:'Tie',developerId:'openai',recommended:'',efforts:[eff('low','Low',30,.1),eff('high','High',30,.5),eff('medium','Med',null,.2)]};
 assert.equal(publicationFaders({contractVersion:1,models:[tie]},[],[],[],{now:Date.now()}).faders[0].top,'Low','an ability tie takes the cheaper effort');
 const noCost={id:'n',name:'NoCost',developerId:'openai',recommended:'',efforts:[eff('low','Low',30,.1),eff('high','High',50,null)]};
 assert.equal(publicationFaders({contractVersion:1,models:[noCost]},[],[],[],{now:Date.now()}).faders[0].top,'Low','an effort without a cost cannot be placed');
});
const fd=(over={})=>({id:'b',name:'Beta',short:'Beta',rec:'',noRec:true,top:'High',e:[['Low',20,.1,10],['Med',28,.4,10],['High',33,.9,10]],current:null,currentFast:false,tier:null,live:false,pinned:false,others:{},accounts:[],sessions:[],...over});
const chan=(f,previews={})=>faderModel({faders:[f],accounts:[]},{bank:0,bankSize:3,selModel:null,previews,view:null}).channels[0];
test('D640 a model without a ★ has a slider whose default position is its highest effort, with no gold ★',()=>{
 const c=chan(fd());
 assert.equal(c.noLever,false);assert.equal(c.base,'High');assert.equal(c.rec,'');
 assert.equal(c.card.eff.cur,'High');assert.equal(c.card.eff.rec,'');
 assert.ok(!/fd-rec|g-star/.test(marksView(c)),'no ★ tick');
 const aria=stripAria(c);assert.match(aria,/High/);assert.ok(!/★/.test(aria));assert.ok(!/无推荐档位/.test(c.card.big));
 const tried=chan(fd(),{b:'Low'});assert.equal(tried.trial.effort,'Low');assert.ok(!/★/.test(tried.card.nowLine));
});
test('D640 an observed current effort still wins; a model with no scored effort keeps no lever',()=>{
 assert.equal(chan(fd({current:'Med'})).base,'Med');
 const none=chan(fd({top:undefined,e:[['Low',null,null,null]]}));
 assert.equal(none.noLever,true);assert.equal(none.card.big,t('fad.cardUnscored'));
});

// Round 3 (COORD-RULING 1610): ghglm-1610-2 and -7.
// Invariant (-2): the ability-cost chart draws a gold ★ only at a model's published recommended effort, and plots the same row the list shows (highest ability).
test('ghglm-1610-2 the chart draws no ★ for a model without a recommended effort and plots its highest-ability row',()=>{
 const star={id:'a',name:'Alpha',short:'Alpha',rec:'Med',e:[['Low',30,.1,10],['Med',40,.2,10],['High',44,.5,10]]};
 const bare={id:'b',name:'Beta',short:'Beta',rec:'',e:[['Low',20,.1,10],['High',33,.9,10],['Med',28,.4,10]]};
 const svg=frontierSvg([star,bare],{w:260,h:180});
 assert.equal((svg.match(/class="fc-star/g)||[]).length,1,'only the starred model has a ★');
 const alone=frontierSvg([bare],{w:260,h:180});
 assert.ok(!/fc-star/.test(alone),'no ★ for rec:""');assert.match(alone,/class="fc-pt/);
 const pt=/class="fc-pt[^"]*" cx="([\d.]+)" cy="([\d.]+)"/.exec(alone);
 const top=frontierSvg([{...bare,e:[['High',33,.9,10]]}],{w:260,h:180}),topPt=/class="fc-pt[^"]*" cx="([\d.]+)" cy="([\d.]+)"/.exec(top);
 assert.ok(pt&&topPt,'a plain point is drawn');assert.deepEqual(pt.slice(1),topPt.slice(1),'the point sits on the High row, not the last published row');
});
// Invariant (-7): the effort page never throws for a model with no ★, and never draws a ★ for it; its base is the top effort (D640).
test('ghglm-1610-7 the effort page opens for a model without a ★, based on its highest effort, with no ★ marks',()=>{
 const m={id:'b',name:'Beta',short:'Beta',rec:'',pool:null,e:[['Low',20,.1,10],['Med',28,.4,10],['High',33,.9,10]]};
 const view={models:[m],speedTiers:{},sessionRanking:[],accounts:[],now:0},ui={lang:'en',scope:null,fill:{cmp:{w:300,h:60}}};
 setLanguage('en');
 const none=comparison(view,ui,{modelId:'b',current:null});
 assert.match(none,/High/);assert.ok(!/★/.test(none),'no ★ in the markup');assert.ok(!/eg-rec|class="lad [^"]*\brec\b/.test(none));
 const tried=comparison(view,ui,{modelId:'b',current:'Med',trial:'Low'});
 assert.ok(!/★/.test(tried));assert.match(tried,/data-trying="true"/);
 const fromTop=comparison(view,ui,{modelId:'b',current:null,trial:'Low'});
 assert.match(fromTop,/data-trying="true"/,'the trial is measured against the top effort');
 const bad={...m,e:[['Low',null,null,null]]};
 assert.doesNotThrow(()=>comparison({...view,models:[bad]},ui,{modelId:'b',current:null}));
});

// Round 4 (COORD-RULING 1610): ghglm-1610-9. Invariant: no effort-page text for a model without a ★ carries a ★, including the reference line of a trial with no reported current effort.
test('ghglm-1610-9 an unreported current compared with the top effort of a no-★ model says Ref, not Ref ★',()=>{
 const m={id:'b',name:'Beta',short:'Beta',rec:'',pool:null,e:[['Low',20,.1,10],['Med',28,.4,10],['High',33,.9,10]]};
 const view={models:[m],speedTiers:{},sessionRanking:[],accounts:[],now:0},ui={lang:'en',scope:null,fill:{cmp:{w:300,h:60}}};
 for(const lang of ['en','zh-CN']){setLanguage(lang);
  const html=comparison(view,{...ui,lang},{modelId:'b',current:null,trial:'Low'});
  assert.match(html,/er-now ref/);assert.ok(!/★/.test(html),lang+': no ★ anywhere');assert.match(html,lang==='en'?/Ref High/:/参考 High/);
  const starred=comparison({...view,models:[{...m,rec:'Med'}]},{...ui,lang},{modelId:'b',current:null,trial:'Low'});
  assert.match(starred,/(Ref|参考) ★Med/,'a ★ model keeps its starred reference');}
 setLanguage('en');
});

// CI fix (g3-178, D391): a scored model outside the member set (an unticked subscription's) is in no model view, even when the unattributed history ranks it.
test('D391 a scored model outside the listed set gets no usage-only row; an unscored or unlisted one still does',()=>{
 const v=view({knownIds:['a','b','p','glm-live'],scoredIds:['a','b','glm-live'],modelRanking:{recent7d:{top:[{name:'a',tokens:100},{name:'glm-live',tokens:90},{name:'p',tokens:80},{name:'ghost-x',tokens:60}],tokens:330}}});
 const {rows}=usageRows(v,{range:'7d',scope:null});
 assert.deepEqual(rows.map(r=>r.m.id),['a','p','ghost-x','b']);
});
