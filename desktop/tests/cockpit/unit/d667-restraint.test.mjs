// SPDX-License-Identifier: MIT
// D667 (owner 2026-12-09), cockpit restraint pass step 1 (code only, current art kept): no red/amber column wash; red only
// for a window in use that runs out before its reset; a used-up window grey with "x后恢复"; the run-out words amber; the
// ALERT lamp dark unless alerts are unread (then amber with the count), never red; the close key neutral until hover; a
// window that comes back from used up relights its bar (Reduce Motion aware). Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {cellLevel,engineModel} from '../../../cockpit/study/rocket-r1/engine-model.js';
import {engineView} from '../../../cockpit/study/rocket-r1/engine-view.js';
import {setLanguage} from '../../../cockpit/study/rocket-r1/i18n.js';
import {createCautionMemory} from '../../../cockpit/.tmp/compiled/src/caution-ack.js';

globalThis.document??={documentElement:{}};
const read=p=>readFileSync(new URL('../../../cockpit/'+p,import.meta.url),'utf8');
const NOW=Date.UTC(2026,11,9,12);
const win=(kind,remaining,resetIn,extra={})=>({kind,remaining,resetIn,resetAt:null,resetText:null,elapsed:null,trend:null,runOutMin:null,durationMinutes:null,...extra});
const account=(id,windows,more={})=>({id,name:id,short:id,alias:id,colour:'#888888',logo:'x.svg',state:'ok',support:'observed',todayTokens:null,windows,extras:[],forecast:null,...more});
const view=(accounts,lang,alerts=[])=>{setLanguage(lang);return engineView(engineModel({accounts,alerts,now:NOW},{few:'c3',page:0,scope:null,tint:true,pctMode:'left',redAt:25,ack:null,lang,now:NOW}),{changed:new Set(),lang,now:NOW});};

test('D667 cellLevel: red only for a run-out before the reset (or credits drawn), used up grey, thresholds calm',()=>{
 assert.equal(cellLevel(5),'ok','5 % left with no forecast is calm');
 assert.equal(cellLevel(40,{runOutBefore:true}),'low','in use and out before the reset: red');
 assert.equal(cellLevel(0),'grey','used up: grey, never red');
 assert.equal(cellLevel(0,{runOutBefore:true}),'grey','a used-up window has nothing left to run out');
 assert.equal(cellLevel(0,{drawing:true}),'low','credits being drawn stays red');
 assert.equal(cellLevel(30,{fresh:false}),'none');assert.equal(cellLevel(null),'none');
});

for(const [lang,back] of [['zh-CN','1d2h后恢复'],['en','back in 1d2h']])
 test(`D667 the table: no column wash; used up says when it comes back in the neutral ink; run-out words amber (${lang})`,()=>{
  const html=view([
   account('used',[win('5h',70,180),win('week',0,26*60)]),
   account('out',[win('5h',35,180,{trend:-1,runOutMin:40}),win('week',64,3*1440)],{forecast:{runOutMin:40}}),
   account('low',[win('5h',18,120),win('week',55,2*1440)]),
  ],lang,[{level:'red',sub:'used'},{level:'amber',sub:'out'},{level:'red',sub:'low'}]);
  assert.doesNotMatch(html,/tint-(red|amber)/,'no whole-column wash');
  const col=id=>html.split(`data-col="${id}" data-state`)[1].split('<div class="ec')[0];
  assert.match(col('used'),/qcell lv-grey[^>]*data-row="second"/);assert.match(col('used'),new RegExp(`class="qtxt ql1" data-full="${back}"`));
  assert.doesNotMatch(col('used'),/lv-low|qtxt ql\d (crit|warn)/,'nothing red in a used-up column');
  assert.match(col('out'),/qcell lv-low[^>]*data-row="first"/,'the window that runs out before its reset is the red one');
  assert.match(col('out'),/class="qtxt ql2 warn"/,'its "预计 … 后用完" line is amber');assert.doesNotMatch(col('out'),/ql2 crit/);
  assert.doesNotMatch(col('low'),/lv-low|lv-mid/,'a low reading with no forecast is calm');
 });

test('D667 the lamp memory: unread until the second press; a blink does not read; a new caution relights',()=>{
 const ref='0000000000000001',w='weekly:604800:main:main',stable=lvl=>JSON.stringify([ref,w,lvl]);
 const items=lvl=>[{id:stable(lvl)+'x',stable:stable(lvl),level:lvl,topic:'quota',member:ref,text:{en:'',zh:''}}];
 const read=new Map([[JSON.stringify([ref,w]),{resetAt:NOW+86400000,span:604800000}]]);
 const host={ids:[]},m=createCautionMemory(ids=>{host.ids=ids;});
 assert.equal(m.unread(),0,'dark with nothing lit');
 assert.equal(m.update(items('amber'),read,true),true);assert.equal(m.unread(),1);assert.deepEqual(host.ids,[]);
 assert.equal(m.peek(),stable('amber'));assert.equal(m.unread(),1,'peek (the first press) does not read');
 m.acknowledge();assert.equal(m.unread(),0,'the second press reads: the lamp goes dark');assert.equal(host.ids.length,1);
 m.update(items('amber'),read,true);assert.equal(m.unread(),0,'stays dark while nothing new arrives');
 m.update(items('red'),read,true);assert.equal(m.unread(),1,'a new (escalated) caution relights the lamp');
});

test('D667 the host paints the lamp from the unread count: amber with the count, never red; press opens, press again reads',()=>{
 const v=read('src/skins/rocket/view.ts'),pe=read('src/skins/rocket/prototype-engine.ts');
 assert.match(v,/function paintLamp\(\)\{const n=cautions\.unread\(\);caution\.classList\.toggle\('lit',n>0\);caution\.classList\.toggle\('amber',n>0\);caution\.classList\.remove\('red'\)/);
 assert.match(v,/if\(deck\.alertsOpen\(\)\)\{cautions\.acknowledge\(\);deck\.showAlerts\(\);paintLamp\(\);\}else deck\.showAlerts\(cautions\.peek\(\)\);/);
 assert.doesNotMatch(pe,/caution\.classList\.toggle\('red'/,'the engine no longer lights the lamp from the alert level');
});

test('D667 the overview drops the always-on red and amber quota lines at the top of the big screen',async()=>{
 const {alertSlot}=await import('../../../cockpit/study/rocket-r1/mfd-pages/overview.js');
 setLanguage('zh-CN');
 const html=alertSlot({alerts:[{level:'red',topic:'quota',text:'Codex 每周 已用完'},{level:'amber',topic:'quota',text:'Claude 5小时 35%'}]});
 assert.doesNotMatch(html,/Codex|Claude|al-red|al-amber/);assert.doesNotMatch(html,/没有提醒|No notices/,'never "no alerts" beside a lit lamp');
});

test('D667 CSS: no wash rules, the close key neutral until hover, the relight animation and its Reduce Motion stop',()=>{
 const eng=read('prototype/prototype-engine.css'),ck=read('web/cockpit.css');
 assert.doesNotMatch(eng+ck,/\.ec\.tint-(red|amber)\{/);
 assert.match(ck,/#cockpit \.ck-head \[data-close\]::before\{filter:grayscale\(1\)[^}]*\}\n#cockpit \.ck-head \[data-close\]:is\(:hover,:active\)::before\{filter:none\}/);
 assert.match(eng,/\.ck-eng \.qcell\.relight \.qbar i\.on\{animation:q-relight 120ms ease-out both\}/);
 assert.match(eng,/\.ck-eng \.qcell\.relight \.qbar i:nth-child\(10\)\{animation-delay:450ms\}/,'about 0.5 s, segment by segment');
 assert.match(eng,/body\.reduced \.ck-eng \.qcell\.relight \.qbar i\{animation:none\}/);
 assert.match(eng,/@media \(prefers-reduced-motion:reduce\)\{\.ck-eng \.qcell\.relight \.qbar i\{animation:none\}\}/);
 assert.match(ck,/#cockpit \.mfd-alerts li:is\(\.al-red,\.al-amber\)\{color:var\(--lcd-ink\)\}/,'the alert list is read in the neutral ink');
});
