// SPDX-License-Identifier: MIT
// #2107: the web cockpit's former provider-id branches ask the provider descriptor. Every tool it names goes through
// each surface, so a lookup that returns another tool (or none) changes what one of these tests sees.
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {capture,withoutDeadlines} from '../fixture.mjs';
import {providerCatalogue} from '../../../cockpit/.tmp/compiled/generated/providers.js';
import {cockpitMembers,setSeenSubscriptions,unavailableMember} from '../../../cockpit/.tmp/compiled/src/members.js';
import {calendarFromCockpit} from '../../../cockpit/.tmp/compiled/src/calendar-data.js';
import {calendarModel} from '../../../cockpit/.tmp/compiled/src/calendar-model.js';
import {teConsentWords} from '../../../cockpit/.tmp/compiled/src/strings/te/consent.js';
import {teSubscriptionWords} from '../../../cockpit/.tmp/compiled/src/strings/te/subscriptions.js';

linkCompiledStudy();
const {consentLocationsHTML}=await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/consent.js');
const {subscriptionPanel}=await import('../../../cockpit/.tmp/compiled/src/skins/te/subscriptions.js');

const ids=[...providerCatalogue.providers.map(provider=>provider.id),'zcode','glm','unknown'];
const NOW=Date.parse('2026-11-11T19:20:00Z');
const escaped=text=>text.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
/** One subscription of the given tool, with a peak feed and no published peak. */
function single(id){
 const data=withoutDeadlines(capture()),row=data.projection.rows[0];
 row.id=id;row.surfaces=['dock'];row.accounts=row.accounts.slice(0,1);data.projection.rows=[row];
 data.details={version:1,sources:[],subscriptions:[],sessions:[],sessionCoverage:'unavailable',alerts:[],resetEvents:[],peaks:[]};
 return data;
}

test('D942: every tool keeps the place the engine gives it, and none keeps a place without the engine',()=>{
 const placeholder={route:'unknown',valueState:'none',windows:[]};
 try{
  setSeenSubscriptions([]);
  for(const id of ids){
   const data=(account,surfaces)=>({projection:{rows:[{id,state:'needs_action',surfaces,accounts:[account]}]},subscriptions:[]});
   assert.ok(unavailableMember(placeholder),id);
   assert.equal(cockpitMembers(data(placeholder,['dock','menu','settings'])).length,1,`${id}: read before, "?"`);
   assert.equal(cockpitMembers(data(placeholder,['menu','settings'])).length,0,`${id}: signed out, in Settings only`);
   assert.equal(cockpitMembers(data({...placeholder,route:'saved_login_api'},['dock','menu','settings'])).length,0,`${id}: never read`);
  }
 }finally{setSeenSubscriptions(null);}
});

test('the calendar data knows peak rules for the ZCode row alone',()=>{
 for(const id of ids)assert.equal(calendarFromCockpit(single(id),NOW).peakRules,id==='zai'?'yes':'no',id);
});

test('the calendar model gives peak rules to the ZCode subscription alone',()=>{
 for(const id of ids)assert.deepEqual(calendarModel(single(id),NOW).subs.map(sub=>sub.rules),[id==='zai'],id);
});

test('the consent row names the same saved sign-in for every tool',()=>{
 const words=teConsentWords.en;
 const expected={claude:words.claudeLogin,codex:'~/.codex/auth.json',zai:words.zcodeLogin,
  cursor:'~/…/Cursor/User/globalStorage/state.vscdb',gemini:'~/.gemini/oauth_creds.json',grok:'~/.grok/auth.json',
  kimi:'~/.kimi-code/credentials/kimi-code.json'};
 for(const id of ids){
  const html=consentLocationsHTML({appearance:{locale:'en'},detected:[{id,detected:true,quotaSources:['file']}]},id);
  if(!expected[id])assert.equal(html,`<small title="${escaped(words.unknownSource)}">${words.unknownSourceShort}</small>`,id);
  else{
   const full=id==='cursor'?'~/Library/Application Support/Cursor/User/globalStorage/state.vscdb':expected[id];
   assert.equal(html,`<small title="${escaped(full)}">${escaped(expected[id])}</small>`,id);
  }
 }
});

test('the history disclosure names the ZCode database for the ZCode tool alone',()=>{
 const details=teSubscriptionWords.en.historyDetails;
 for(const id of ids){
  const tool={id,name:'Tool',plan:'',last:'',location:'',attached:true,status:'reading',routes:['local'],actions:['history']};
  const {body}=subscriptionPanel(()=>{}).render({subscriptionTools:[tool],subscriptionFocus:id,
   subscriptionPending:{id,action:'history'}},'en');
  const value=id==='zai'?`${details} (~/.zcode/cli/db/db.sqlite)`:details;
  assert.ok(body.includes(`<dd>${escaped(value)}</dd>`),id);
 }
});
