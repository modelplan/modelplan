// SPDX-License-Identifier: MIT
// D516/D519 STANDARD 2.4: one percent basis per screen, following the user's Settings choice (剩余 / 已用), never flipping
// inside a screen. Quota % is remaining by default; resource % is used and its title says so. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {engineView} from '../../../cockpit/study/rocket-r1/engine-view.js';
import {engineModel} from '../../../cockpit/study/rocket-r1/engine-model.js';
import {plans} from '../../../cockpit/study/rocket-r1/mfd-pages/plans.js';
import {setLanguage,tables} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';
import '../../../cockpit/study/rocket-r1/strings/engine.js';
import '../../../cockpit/study/rocket-r1/strings/plugins.js';

globalThis.document??={documentElement:{}};
const NOW=Date.UTC(2026,11,1,12);
const win=(kind,remaining,resetIn)=>({kind,label:kind,remaining,resetIn,resetAt:null,resetText:null,elapsed:null,trend:null,runOutMin:null,durationMinutes:null});
const account=(id,r5,rw)=>({id,name:id,short:id,alias:id,plan:'Pro',source:'native',ageMin:3,colour:'#888888',logo:'x.svg',vendor:'openai',state:'ok',support:'quota-only',todayTokens:null,windows:[win('5h',r5,120),win('week',rw,4000)],extras:[],cards:[],credits:null,forecast:null});
const data={now:NOW,alerts:[],accounts:[account('a',80,40),account('b',30,10),account('c',5,95)],models:[]};
const ui=mode=>({lang:'en',now:NOW,redAt:25,pctMode:mode,range:'7d',scope:null,fill:{}});
const shown=html=>[...html.matchAll(/class="v lv-[a-z]+">(\d+)(?:<small>)?%</g)].map(m=>+m[1]);
const lit=html=>[...html.matchAll(/<span class="mb10[^"]*">(.*?)<\/span>/g)].map(m=>(m[1].match(/class="on"/g)||[]).length);

test('subscription list: left mode shows what is left, used mode shows what is used, bars and caption agree',()=>{
 setLanguage('en');
 const left=plans.render(data,ui('left')),used=plans.render(data,ui('used'));
 assert.match(left,/% left/);assert.doesNotMatch(left,/% used/);
 assert.match(used,/% used/);assert.doesNotMatch(used,/% left/);
 // each row shows its tightest window: 40, 10 and 5 left
 assert.deepEqual(shown(left),[40,10,5]);assert.deepEqual(shown(used),[60,90,95]);
 assert.deepEqual(lit(left),[4,1,1]);assert.deepEqual(lit(used),[6,9,10]);
});

test('subscription page: every window follows the one basis, colour stays keyed to what is left',()=>{
 setLanguage('en');
 const one={...data,accounts:[data.accounts[1]]};
 const left=plans.render(one,ui('left')),used=plans.render(one,ui('used'));
 assert.deepEqual(shown(left),[10,30]);assert.deepEqual(shown(used),[90,70]);
 // D667: colour stays keyed to what is left and to the forecast; 10 % left with no run-out forecast is calm in both modes.
 assert.match(used,/lv-ok">90(?:<small>)?%/,'10% left, no forecast: calm in used mode too');assert.match(left,/lv-ok">10(?:<small>)?%/);
});

test('engine table: values follow pctMode and the header shows the basis (zh and en)',()=>{
 const left=data.accounts.flatMap(a=>a.windows.map(w=>w.remaining));
 for(const lang of ['en','zh-CN'])for(const [mode,head] of [['left','head'],['used','headUsed']]){
  setLanguage(lang);
  const m=engineModel({accounts:data.accounts,alerts:[],now:NOW},{few:'c3',page:0,scope:null,tint:true,pctMode:mode,redAt:25,ack:null,lang,now:NOW});
  // the renderer emits cells as a positional object {first, second, other}, not an array
  const values=m.cols.flatMap(c=>Object.values(c.cells??{})).filter(Boolean).map(c=>c.value).filter(v=>v!=null);
  assert.ok(values.length>=6,'cells read by position');
  for(const v of values)assert.ok(mode==='left'?left.includes(v):left.includes(100-v),mode+' '+v);
  const html=engineView(m,{changed:new Set(),lang,now:NOW});
  assert.match(html,new RegExp('data-basis="'+mode+'">'+tables[lang]['eng.'+head].replace('%','%')+'<'),lang+' '+mode);
  assert.equal((html.match(/lb-basis/g)||[]).length,1);
 }
 assert.equal(tables['zh-CN']['eng.head'],'剩余%');assert.equal(tables['zh-CN']['eng.headUsed'],'已用%');
});

test('resource plugin: the title says used, never under a left header',()=>{
 assert.equal(tables['zh-CN']['plugin.resourcesTitle']??tables['zh-CN']['plugins.resourcesTitle'],'资源占用');
 const en=tables.en['plugin.resourcesTitle']??tables.en['plugins.resourcesTitle'];
 assert.doesNotMatch(en,/left|remain/i);assert.doesNotMatch(tables['zh-CN']['plugin.resourcesTitle']??tables['zh-CN']['plugins.resourcesTitle'],/剩/);
});
