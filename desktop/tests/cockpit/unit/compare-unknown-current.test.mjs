// SPDX-License-Identifier: MIT
// CKP-MFD-19 + build 14c, on the v8 comparison (CKP-MFD-33): a fader trial on GPT-6.1 Terra with no live session
// (current unreported, trial XHigh, ★ High). Nothing stands in for the unreported current (no white tick, number or
// column; the note says "current unknown"), and the share chart is still drawn with ★ and the trial marked.
import test from 'node:test';
import assert from 'node:assert/strict';
import {comparison,configShare} from '../../../cockpit/study/rocket-r1/mfd-pages/views.js';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';

// Published GPT-6.1 Terra efforts (ability, cost, time), rounded; the fader drops "non-reasoning".
const terra={id:'model0',name:'GPT-6.1 Terra',short:'Terra 6.1',rec:'High',pool:null,
 e:[['Low',42.38,0.073,0.123],['Med',52.6,0.2,0.2],['High',57.6,0.35,0.3],['XHigh',61.1,0.6,0.45],['Max',70.3,1.1,0.8]]};
globalThis.document??={documentElement:{}}; // setLanguage sets the page language
const view={models:[terra],speedTiers:{},sessionRanking:[],accounts:[],now:0};
const ui={lang:'en',scope:null,fill:{cmp:{w:300,h:60}}};
const nums=html=>[...html.matchAll(/<b class="ev ev-(cur|try)(?: ref)?" data-role="(\w+)">(\d+)%</g)].map(m=>[m[2],m[3]+'%']);
const dataV=(html,cls)=>[...html.matchAll(new RegExp('class="'+cls+'" data-v="([\\d.]+)"','g'))].map(m=>Number(m[1]));

test('CKP-MFD-19: with current unknown nothing stands in for it; the trial and ★ are still drawn',()=>{
 setLanguage('en');
 const html=comparison(view,ui,{modelId:'model0',current:null,trial:'XHigh',currentFast:false});
 assert.match(html,/<span class="er-now ref">Ref ★High<\/span>/); // b7-owner-11e: compared with ★, and it says so
 // b10-owner-166: the ★ reference is drawn as the baseline, in gold ("ref"), but nothing marks a current effort in the chart
 assert.match(html,/class="eg-cur ref"/);assert.doesNotMatch(html,/pc-band-current|pc-cur-line/);
 // XHigh: 61.1 / 70.3 and 0.6 / 1.1 of the top effort (Max): the trial lane only, cost then ability
 assert.deepEqual(nums(html),[['current','32%'],['trial','55%'],['current','82%'],['trial','87%']]);
 assert.match(html,/<svg class="cmp-chart" data-scale="absolute"/);
 assert.equal((html.match(/<polyline points=/g)??[]).length,2); // ability and cost per task; no time line any more
 assert.match(html,/class="pc-band pc-band-trial"[^>]*data-effort="XHigh"/);
 assert.match(html,/class="pc-star"[^>]*data-role="rec"/);
});
test('a reported current is the white lane, number and dotted column line',()=>{
 setLanguage('en');
 const html=comparison(view,ui,{modelId:'model0',current:'Med',trial:'XHigh',currentFast:false});
 assert.deepEqual(nums(html),[['current','18%'],['trial','55%'],['current','75%'],['trial','87%']]);
 assert.match(html,/class="pc-cur-line" data-effort="Med"/);
 assert.doesNotMatch(html,/current unknown/);
});
test('configShare: shares of the top effort, for a standard or a fast configuration',()=>{
 const s=configShare(terra,null,'High');
 assert.ok(Math.abs(s.abl-57.6/70.3)<1e-9&&Math.abs(s.cost-.35/1.1)<1e-9&&Math.abs(s.time-.3/.8)<1e-9);
 assert.deepEqual(configShare(terra,null,'Max'),{abl:1,cost:1,time:1});
 const fast=configShare(terra,{speed:1.5,cost:2.5},'High',true);
 assert.ok(Math.abs(fast.cost-.35*2.5/1.1)<1e-9&&Math.abs(fast.time-.3/1.5/.8)<1e-9&&fast.abl===s.abl);
 // A tier that does not state its speed leaves the fast time unknown instead of a made-up number.
 assert.equal(configShare(terra,{speed:1,cost:2.5,taskTimeUnknown:true},'High',true).time,null);
 assert.equal(configShare(terra,null,'Nope'),null);
});

// macrevc-885-1: the reference is the model's published top effort (the top of the ladder), whatever its ability; each
// metric is measured against its own reference value and stays unknown when that value is missing.
// Cost and time: shares of the top of the published ladder, each reference metric independent (macrevc-885-1). Ability,
// as ruled for v1 final (CKP-MFD-52, V1-FINAL §8.5, LATER): a share of the model's highest-scoring effort.
test('CKP-MFD-33/52 + D165 (owner 11-29): cost, time AND ability are shares of the top (Max) effort; a missing metric is unknown on its own',()=>{
 const m={id:'synthetic',rec:'High',e:[['Low',40,1,1],['High',60,2,2],['Max',null,4,4]]};
 assert.deepEqual(configShare(m,null,'High'),{abl:null,cost:.5,time:.5}); // Max has no ability: its share is unknown, no other reference stands in
 assert.deepEqual(configShare(m,null,'Max'),{abl:null,cost:1,time:1});
 const odd={id:'odd',rec:'High',e:[['Low',40,1,1],['High',60,2,2],['Max',50,4,4]]}; // Max is less able than High
 assert.deepEqual(configShare(odd,null,'Max'),{abl:1,cost:1,time:1});
 assert.equal(configShare(odd,null,'High').abl,60/50); // above Max: still a share of Max
 assert.equal(configShare(odd,null,'High').cost,.5);
 const noCost={id:'nc',rec:'High',e:[['Low',40,1,1],['High',60,2,2],['Max',70,null,4]]};
 assert.deepEqual(configShare(noCost,null,'High'),{abl:60/70,cost:null,time:.5});
 const noScores={id:'ns',rec:'High',e:[['Low',null,1,1],['High',null,2,2],['Max',null,4,4]]};
 assert.deepEqual(configShare(noScores,null,'High'),{abl:null,cost:.5,time:.5});
});

// WP-05 (owner 11-18): the ability scale will move (AA-aligned 34.185 + 8.150·q); the page uses ratios only, so any positive
// scale gives score ÷ best score, and no threshold, axis top or "50 = average" text depends on it.
test('WP-05 the ability share is scale-free: the same model on another ability scale reads score ÷ best score',()=>{
 const q=[-1.2,0.1,0.6,1,1.9],rescaled={...terra,e:terra.e.map((r,i)=>[r[0],34.185+8.150*q[i],r[2],r[3]])};
 for(const [i,l] of ['Low','Med','High','XHigh','Max'].entries())assert.ok(Math.abs(configShare(rescaled,null,l).abl-(34.185+8.150*q[i])/(34.185+8.150*q[4]))<1e-12,l);
 setLanguage('en');
 const html=comparison({...view,models:[rescaled]},ui,{modelId:'model0',current:'High'});
 assert.ok(Math.abs(dataV(html,'eg-cur')[1]-(34.185+8.150*q[2])/(34.185+8.150*q[4]))<1e-9); // the ability gauge (the second one)
 assert.doesNotMatch(html,/average|平均|50 =/i);
 // the absolute chart's ability axis starts at 0 and its top is a round number at or above the best score, whatever the scale
 const top=Number(html.match(/data-a-top="([\d.]+)"/)[1]);assert.ok(top>=34.185+8.150*q[4]&&top<=2*(34.185+8.150*q[4]),'axis top '+top);
 assert.match(html,/<text class="pc-tick-l" x="22"[^>]*>0<\/text>/);
});

// effort screen v2: fast mode changes the cost line (and the readings), never the axes; an interior effort without a value is a gap in its line.
test('fast mode: the cost per task of every effort is drawn with the tier applied, the axes do not move, the ★ and ability stay standard',()=>{
 setLanguage('en');
 const tiers={'Codex|model0':{speed:1.5,cost:2.5}},m={...terra,pool:'codex'};
 const std=comparison({...view,models:[m],speedTiers:tiers},ui,{modelId:'model0',current:'High',currentFast:false});
 const fast=comparison({...view,models:[m],speedTiers:tiers},ui,{modelId:'model0',current:'High',currentFast:true});
 const tops=h=>h.match(/data-a-top="([\d.]+)" data-c-top="([\d.]+)"/).slice(1);
 assert.deepEqual(tops(fast),tops(std)); // the range covers the standard and the fast data of the model
 assert.ok(Number(tops(std)[1])>=1.1*2.5,'the cost axis reaches the fast Max cost ($2.75)');
 const reading=h=>h.match(/<span class="er-r base[^"]*"[^>]*>.*?<b class="er-a">([^<]*)<\/b>.*?<b class="er-p">([^<]*)<\/b>/)?.slice(1);
 assert.deepEqual(reading(std),['57.6','$0.350']);assert.deepEqual(reading(fast),['57.6','$0.875']);
 assert.match(fast,/class="er-bolt"/);assert.doesNotMatch(std,/class="er-bolt"/);
 // gauges: shares of the top effort at standard speed, so a fast configuration may pass the end stop (cost .35 x 2.5 / 1.1 = 80 %, an XHigh trial 1.5 / 1.1)
 const both=comparison({...view,models:[m],speedTiers:tiers},ui,{modelId:'model0',current:'High',currentFast:true,trial:'XHigh',fast:true});
 assert.match(both,/class="eg-over try"/);
});
test('a missing value is an em dash and a gap in its line, never a bridged or invented one',()=>{
 setLanguage('en');
 const gap={...terra,e:terra.e.map(r=>r[0]==='High'?[r[0],r[1],null,r[3]]:r)};
 const html=comparison({...view,models:[gap]},ui,{modelId:'model0',current:'Low',trial:'Max'});
 const cost=html.match(/<g class="pc-line pc-cost"[^>]*>(.*?)<\/g>/)[1];
 const runs=[...cost.matchAll(/<polyline points="([^"]+)"/g)].map(m=>m[1].split(' ').map(p=>Number(p.split(',')[0])));
 assert.equal(runs.length,2,'Low-Med and XHigh-Max are two runs; High is a gap');
 for(const xs of runs)assert.ok(Math.max(...xs)<150||Math.min(...xs)>150,'no run spans the High column');
 const h2=comparison({...view,models:[gap]},ui,{modelId:'model0',current:'High'});
 assert.match(h2,/<b class="er-p">—<\/b>/);assert.match(h2,/<b class="ev ev-none">—<\/b>|<b class="ev ev-cur"/);
 // an effort without any ability score: the status line says so, the ability readings are dashes
 const none={...terra,e:terra.e.map(r=>[r[0],null,r[2],r[3]])};
 const h3=comparison({...view,models:[none]},ui,{modelId:'model0',current:'High',trial:'Max'});
 assert.match(h3,/<span class="cmp-status trying">no ability scores<\/span>/);assert.match(h3,/<b class="er-a">—<\/b>/);assert.deepEqual(changes3(h3),['+214%','—']);
});
const changes3=html=>[...html.matchAll(/<b class="er-d"[^>]*>(.*?)<\/b>/g)].map(m=>m[1].replace(/<[^>]*>/g,''));
test('a model with a single effort has nothing to chart; its keys and readings stay',()=>{
 setLanguage('en');
 const one={...terra,e:[['High',57.6,.35,.3]],rec:'High'};
 const html=comparison({...view,models:[one]},ui,{modelId:'model0',current:'High'});
 assert.match(html,/<p class="cmp-single">Only one effort<\/p>/);assert.doesNotMatch(html,/<svg class="cmp-chart"/);
 assert.equal((html.match(/<button type="button" class="lad/g)??[]).length,1);
});
test('an unknown current tier (not on the ladder) is treated as unreported, and the chart still draws',()=>{
 setLanguage('en');
 const html=comparison(view,ui,{modelId:'model0',current:'Ultra',trial:'Max'});
 assert.match(html,/<span class="er-now ref">Ref ★High<\/span>/);assert.match(html,/<svg class="cmp-chart"/);
});
