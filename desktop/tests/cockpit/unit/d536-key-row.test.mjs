// SPDX-License-Identifier: MIT
// D536 (b8-owner-47): one bottom key row for every cockpit page. Slot 0 is the page's view, slot 1 the time choice (the app range, or
// a view's own time scale), slot 2 a modifier. The range key is never at slot 0 or 2.
process.env.TZ='America/Los_Angeles';
import test from 'node:test';
import assert from 'node:assert/strict';
import {overview} from '../../../cockpit/study/rocket-r1/mfd-pages/overview.js';
import {plans} from '../../../cockpit/study/rocket-r1/mfd-pages/plans.js';
import {tune} from '../../../cockpit/study/rocket-r1/mfd-pages/tune.js';
import {where} from '../../../cockpit/study/rocket-r1/mfd-pages/where.js';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';
import '../../../cockpit/study/rocket-r1/strings/mfd.js';
import {readFileSync} from 'node:fs';

globalThis.document??={documentElement:{}};
setLanguage('en');
const win=(kind,label)=>({kind,label,used:10,left:90,resetIn:100,resetAt:Date.now()+6e6});
const a={id:'A',short:'A',name:'A',colour:'#6aa8ff',vendor:'unknown',state:'ok',windows:[win('5h','5h'),win('7d','Weekly')],todayTokens:1};
const d={now:Date.now(),accounts:[a],models:[],alerts:[],daily:[],cost:null};
const base={range:'7d',days:7,lang:'en',stack:true,scope:null,now:d.now};
const ids=keys=>keys.map(k=>k?(k.id):null);
const views=[
 ['overview bars',overview,{chart:'bars'},['chart','range','stack']],
 ['overview grid',overview,{chart:'grid'},['chart','range',null]],
 ['subscription now',plans,{subTab:'now',scope:'A'},['tab','range',null]],
 ['subscription history',plans,{subTab:'hist',scope:'A'},['tab','cycle',null]],
 ['models list',tune,{models:'list'},['models','range',null]],
 ['models chart',tune,{models:'chart'},['models','range',null]],
 ['where projects',where,{where:'proj'},['where','range',null]],
 ['where sessions',where,{where:'time'},['where','range',null]],
];
for(const [name,mod,ui,want] of views)
 test('D536 key row: '+name,()=>{
  const keys=mod.optionKeys({...base,...ui},d);
  assert.deepEqual(ids(keys).slice(0,3),want);
 });
test('D536 key row: the calendar page puts its range key in the middle',()=>{
 const src=readFileSync(new URL('../../../cockpit/src/skins/rocket/prototype-deck.ts',import.meta.url),'utf8');
 assert.match(src,/optionKeys:\(ui:unknown\)=>\[null,rangeKey\(ui as \{range\?:unknown\}\),null\]/);
});
test('D536 key row: the effort page keeps three caps (empty, empty, fast)',async()=>{
 const {compareKeys}=await import('../../../cockpit/study/rocket-r1/mfd-pages/views.js');
 const html=compareKeys({models:[],speedTiers:[],sessionRanking:[],accounts:[],now:d.now},{...base},{});
 assert.equal((html.match(/class="ok soft off vk-pad"/g)||[]).length,2);
 assert.match(html,/vk-fast"/);
 const css=readFileSync(new URL('../../../cockpit/prototype/prototype-mfd.css',import.meta.url),'utf8');
 assert.doesNotMatch(css,/\.mfd-ok\.mfd-vk\{grid-template-columns:1fr 1fr\}/);
});
