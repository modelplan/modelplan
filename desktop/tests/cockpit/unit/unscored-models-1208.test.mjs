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
