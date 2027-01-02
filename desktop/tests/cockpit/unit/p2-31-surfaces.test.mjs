// SPDX-License-Identifier: MIT
// P2-31 / P2-34: the native Glance and widget get finished rows from Go (cli/internal/surfaces). The Deck's quota page
// is held to the same scenes: same subscription, same number, same window, same mark.
import { loadScenes } from "../../../../scripts/surfaces/load.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';

linkCompiledStudy();
const {displayedWindow,longColumn,monthlyOnly,monthlyQuota,planWide,quotaCells,quotaRows}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const {teLongColumn,teShortWindow}=await import('../../../cockpit/.tmp/compiled/src/strings/te/quota.js');
const golden=loadScenes();
const now=Date.parse(golden.now);

test('P2-31: the Deck quota page reads the same subscriptions, numbers and marks as the native forms',()=>{
 let compared=0;
 for(const scene of golden.scenes){
  // With a null reference a consent row has no subscription, and the page shows no such row either.
  const web=new Map(quotaRows({projection:scene.projection,subscriptions:[]},now).map(row=>[row.account?.subscriptionRef,row]));
  for(const native of [...scene.surfaces.glance.rows,...scene.surfaces.glance.restRows].filter(row=>row.kind==='subscription')){
   const row=web.get(native.memberId),where=scene.name+' '+native.memberId;
   if(!native.value.en.match(/^\d+$|^used$/i))continue;
   assert.ok(row,where);
   const shown=displayedWindow(row)??row.windows.find(w=>planWide(w)&&w.remaining!==null);
   assert.ok(shown,where);
   for(const [locale,language] of [['en','en'],['zh-CN','zh']]){
    // #2607: a monthly quota is always called month; the scenes hold one of them per subscription.
    const label=monthlyQuota(shown.wire)?teLongColumn[locale].prefix:teShortWindow(locale,shown.wire.durationSeconds);
    if(label)assert.equal(native.label[language],label,where);
   }
   // A scene counted as used reads the other share; the web page reads what is left.
   if(/^\d+$/.test(native.value.en))assert.equal(Number(native.value.en),Math.round(scene.basis==='used'?100-shown.remaining:shown.remaining),where);
   else assert.equal(shown.remaining,0,where);
   assert.equal(native.mark==='warning',shown.runOut!==null,where);
   assert.equal(native.emphasis==='none',row.stale,where+': an old or kept reading is grey');
   compared++;
  }
 }
 assert.ok(compared>=20,'compared '+compared);
});

test('#2967: the two quota columns of the native Glance hold the windows and titles of the Deck quota page',()=>{
 let compared=0;
 for(const scene of golden.scenes){
  const {glance}=scene.surfaces,web=quotaRows({projection:scene.projection,subscriptions:[]},now);
  const drawn=glance.rows.filter(row=>row.short||row.long);
  if(!drawn.length)continue;
  const rows=drawn.map(native=>web.find(row=>row.account?.subscriptionRef===native.memberId));
  // The Deck's long column also draws a month's amount without a limit (quota.json all-monthly-amount-no-limit).
  // Glance draws no amount, so its title names only the windows it does draw.
  const bounded=rows.map(row=>({...row,windows:row.windows.filter(window=>window.wire.usedCredits==null)}));
  for(const [locale,language] of [['en','en'],['zh-CN','zh']]){
   const long=drawn.some(row=>row.long)?teLongColumn[locale][longColumn(bounded)]:'';
   assert.equal(glance.columns.long[language],long,scene.name);
   assert.equal(glance.columns.short[language],drawn.some(row=>row.short)?teShortWindow(locale,18_000):'',scene.name);
  }
  assert.equal(glance.rangeDays,web.every(monthlyOnly)?30:7,scene.name);
  drawn.forEach((native,index)=>{
   const fields=quotaCells(rows[index]).fields,where=scene.name+' '+native.memberId;
   [native.short,native.long].forEach((cell,column)=>{
    const window=fields[column];
    assert.equal(!!cell,!!window&&window.remaining!==null,where);
    if(!cell)return;
    if(window.remaining===0 && !window.full){
     assert.deepEqual(cell.value,{en:'Used',zh:'用完'},where);
     assert.deepEqual(cell.unit,{en:'',zh:''},where);
    }else{
     assert.equal(cell.unit.en,'%',where);
     assert.equal(Number(cell.value.en),Math.round(scene.basis==='used'?100-window.remaining:window.remaining),where);
    }
    assert.equal(cell.mark==='warning',window.runOut!==null,where);
    compared++;
   });
  });
 }
 assert.ok(compared>=25,'compared '+compared);
});
