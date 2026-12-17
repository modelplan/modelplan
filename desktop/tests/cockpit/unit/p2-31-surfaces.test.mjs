// SPDX-License-Identifier: MIT
// P2-31 / P2-34: the native Glance and widget get finished rows from Go (cli/internal/surfaces). Until P2-33 the web page
// keeps its own Glance, so it is held to the same scenes: same subscription, same number, same window, same mark.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';

linkCompiledStudy();
const {displayedWindow,planWide,quotaRows}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const {teShortWindow}=await import('../../../cockpit/.tmp/compiled/src/strings/te/quota.js');
const golden=JSON.parse(readFileSync(new URL('../../../../schema/app-cli/surfaces/scenes.json',import.meta.url),'utf8'));
const now=Date.parse(golden.now);

test('P2-31: the web Glance reads the same subscriptions, numbers and marks as the native forms',()=>{
 let compared=0;
 for(const scene of golden.scenes){
  // With a null reference a consent row has no subscription, and the page shows no such row either.
  const web=new Map(quotaRows({projection:scene.projection,subscriptions:[]},now).map(row=>[row.account?.subscriptionRef,row]));
  for(const native of [...scene.surfaces.glance.rows,...scene.surfaces.glance.restRows].filter(row=>row.kind==='subscription')){
   const row=web.get(native.memberId),where=scene.name+' '+native.memberId;
   if(!native.value.en.match(/^\d+$|^used up$/i))continue;
   assert.ok(row,where);
   const shown=displayedWindow(row)??row.windows.find(w=>planWide(w)&&w.remaining!==null);
   assert.ok(shown,where);
   for(const [locale,language] of [['en','en'],['zh-CN','zh']]){
    const label=teShortWindow(locale,shown.wire.durationSeconds);
    if(label)assert.equal(native.label[language],label,where);
   }
   if(/^\d+$/.test(native.value.en))assert.equal(Number(native.value.en),Math.round(shown.remaining),where);
   else assert.equal(shown.remaining,0,where);
   assert.equal(native.mark==='warning',shown.runOut!==null,where);
   assert.equal(native.emphasis==='none',row.stale,where+': an old or kept reading is grey');
   compared++;
  }
 }
 assert.ok(compared>=20,'compared '+compared);
});
