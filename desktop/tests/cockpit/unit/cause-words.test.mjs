// SPDX-License-Identifier: MIT
// #3313: the Deck's half of the test over all causes. The engine writes class, sentence and next step of every cause per tool
// (tests/shared/cause-words.json, cli/internal/surfaces/cause_words_test.go, which holds the Glance and the widget to them;
// CauseWordsTests.swift holds the hover card). The Deck says the same sentence and asks only for a class the user must act on.
import { loadScenes } from "../../../../scripts/surfaces/load.mjs";
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {USER_MUST_ACT} from '../quota-display-fixture.mjs';
import {scene,sub} from '../quota-states-fixture.mjs';

linkCompiledStudy();
const {quotaRows}=await import('../../../cockpit/.tmp/compiled/src/display/quota.js');
const {unread}=await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/empty.js');
const {causes}=JSON.parse(readFileSync(new URL('../../shared/cause-words.json',import.meta.url),'utf8'));
const quotaStates=JSON.parse(readFileSync(new URL('../../shared/states/quota.json',import.meta.url),'utf8'));
const expired=quotaStates.find(state=>state.id==='failed-no-valid-reading-must-act');
test('an unfinished removal gives both quota views the approved words and action',()=>{
 const approved=quotaStates.find(state=>state.id==='key-removal-unfinished');
 for(const [locale,language] of [['en','en'],['zh-CN','zh']]){
  const [mark,cause,step]=approved[language].split(/; |；/);
  for(const state of ['key_removal_lost','key_removal_kept']){
   const row=loadScenes().scenes.find(item=>item.name===state).projection.rows[0];
   const account=row.accounts[0],kept=state.endsWith('kept');
   const c={appearance:{locale},local:text=>text[language],text:key=>key,shortTime:()=>'09:20',since:()=>''};
   const selected={row,account,failed:true,stale:true,observed:kept?Date.parse(account.observedAt):NaN,
    windows:kept?[{remaining:40}]:[],display:{state:'failed'}};
   const html=unread(c,selected,Date.parse('2026-12-15T02:30:00Z'));
   assert.ok(html.includes('te-badge">'+mark),html);
   assert.ok(html.includes(cause)&&html.includes(step),html);
   assert.match(html,/data-primary data-act="subscriptions"/);
   assert.doesNotMatch(html,/Keychain|钥匙串|data-act="retry"/);
   assert.equal(html.includes('<small>'),kept);
  }
 }
});
function expectedStep(cause,language){
 // #4290: a 401 that the engine words as a rejected key keeps the engine's step: no sign-in repairs a key.
 if(cause.code==='login_expired'||cause.code==='http_401'&&cause.text.en==='Sign-in expired'){
  const separator=language==='en'?'; ':'；';
  return expired[language].slice(expired[language].indexOf(separator)+separator.length);
 }
 const step=cause.nextStep[language],prefix=cause.text[language]+' · ';
 return step.startsWith(prefix)?step.slice(prefix.length):step;
}
const plain=html=>html.replace(/<small>.*?<\/small>|<[^>]+>/g,'').replaceAll('&#39;',"'").replaceAll('&amp;','&').trim();

test('every cause, every tool, both languages: the Deck says the sentence of the engine, and "?" only for the user to act on',()=>{
 assert.ok(causes.length>40);
 for(const locale of ['en','zh-CN'])for(const cause of causes)for(const tool of cause.tools){
  const language=locale==='en'?'en':'zh',where=[tool,cause.code,locale].join(', '),must=cause.class==='user_must_act';
  assert.equal(USER_MUST_ACT.has(cause.code),must,where);
  const failure={code:cause.code,class:cause.class,text:cause.text,nextStep:cause.nextStep,at:'2026-12-15T02:30:00Z'};
  const c={appearance:{locale},local:text=>text[language],text:key=>key,shortTime:()=>'09:20',since:()=>''};
  const account={lastFailure:failure,valueState:must?'none':'retained'};
  // The engine's verdict: failed when the user must act, else a kept reading that is only old.
  const selected={row:{id:tool,reason:{code:'stale_reading',text:{en:'the row',zh:'这一行'}},accounts:[account]},account,
   failed:must,stale:!must,observed:NaN,windows:[],display:{state:must?'failed':'stale'}};
  const body=unread(c,selected,Date.parse('2026-12-15T02:30:00Z'));
  const heading=body.match(/<h2[^>]*>([\s\S]*?)<\/h2>/)[1];
  assert.ok(plain(body).includes(expectedStep(cause,language)),where);
  const said=plain(heading.replace('<span class="te-badge">?</span>',''));
  assert.equal(said,cause.text[language],where);
  assert.equal(heading.includes('te-badge'),must,where);
  // A row without an account of its own says its reason, which the engine words the same.
  const bare={...selected,account:undefined,row:{...selected.row,reason:{code:cause.code,text:cause.text}}};
  assert.ok(plain(unread(c,bare,0)).includes(cause.text[language]),where+', no account');
 }
});

for(const [kind,recovery,mark,action] of [
 ['user_must_act','open_tool',true,'retry'],
 ['nothing_to_do','refresh',false,'retry'],
 ['nothing_to_do','update_cli',true,'update'],
 ['not_applicable','none',true,undefined],
 ['reading','none',false,undefined]
]){
 test(`both quota views use ${kind} and ${recovery} for the mark and primary control`,()=>{
  const c={appearance:{locale:'en',teCanUpdate:true},local:text=>text.en,text:key=>key};
  const text={en:'Reason',zh:'原因'},step={en:'Next step',zh:'下一步'};
  const reason={code:'other',class:kind,text};
  const row={id:'codex',state:kind==='not_applicable'?'needs_action':'failed',reason,nextStep:{action:recovery,text:step}};
  for(const kept of [false,true]){
   const account={lastFailure:{...reason,action:recovery,nextStep:step},valueState:kept?'retained':'none'};
   const selected={row,account,failed:!kept,stale:kept,observed:NaN,windows:kept?[{remaining:34}]:[],
    display:{state:kept?'stale':'failed'}};
   const html=unread(c,selected,0);
   assert.equal(html.includes('te-badge'),mark&&(!kept||kind==='user_must_act'),html);
   assert.equal(html.match(/data-primary data-act="([^"]+)"/)?.[1],action,html);
   assert.ok(html.includes('Next step'),html);
   if(recovery==='update_cli'){
    c.appearance.teCanUpdate=false;
    assert.match(unread(c,selected,0),/data-primary data-act="subscriptions"/);
    c.appearance.teCanUpdate=true;
   }
  }
 });
}

test('a failed account and a row without one use the same approved explanation or engine step',()=>{
 const seen=new Set();
 for(const locale of ['en','zh-CN'])for(const cause of causes)for(const tool of cause.tools){
  const language=locale==='en'?'en':'zh',where=[tool,cause.code,locale].join(', ');
  const failure={code:cause.code,class:cause.class,text:cause.text,nextStep:cause.nextStep,at:'2026-12-15T02:30:00Z'};
  const c={appearance:{locale},local:text=>text[language],text:key=>key,shortTime:()=>'09:20',since:()=>''};
  const row={id:tool,reason:{code:'stale_reading',text:{en:'the row',zh:'这一行'}},nextStep:null,accounts:[]},common={failed:true,stale:false,observed:NaN,windows:[],display:{state:'failed'}};
  const rest=expectedStep(cause,language);
  for(const [from,selected] of [['account',{row,account:{lastFailure:failure,valueState:'none'},...common}],
   ['row',{row:{...row,reason:{code:cause.code,text:cause.text},nextStep:{action:'none',text:cause.nextStep}},account:undefined,...common}]]){
   const page=unread(c,selected,0),hints=[...page.matchAll(/<p>([\s\S]*?)<\/p>/g)].map(match=>plain(match[1]));
   assert.deepEqual(hints,[rest],where+', '+from);
   seen.add(cause.code);
  }
 }
 for(const code of ['unsupported_client','rpc_error','runtime_missing','http_429','http_5xx','key_missing','http_401'])assert.ok(seen.has(code),code);
});

test('a row that needs the Keychain says so, whatever its account\'s older read failed with',()=>{
 const timeout=causes.find(cause=>cause.code==='timeout');
 const account={lastFailure:{code:timeout.code,class:timeout.class,text:timeout.text,nextStep:timeout.nextStep},valueState:'retained'};
 for(const [locale,language] of [['en','en'],['zh-CN','zh']]){
  const reason={code:'keychain_unset',text:{en:'Keychain access needed',zh:'需要钥匙串访问权限'}};
  const c={appearance:{locale},local:text=>text[language],text:key=>key,shortTime:()=>'09:20',since:()=>''};
  const said=unread(c,{row:{id:'claude',state:'needs_keychain',reason,accounts:[account]},account,failed:true,stale:false,observed:NaN,windows:[],display:{state:'failed'}},0);
  assert.ok(plain(said).includes(reason.text[language]),said);
  assert.ok(!said.includes(timeout.text[language]),said);
  assert.match(said,/data-act="subscriptions"/);
 }
});

test('the rows of the quota states fixture say their cause in the words of the engine',()=>{
 for(const cause of causes)for(const id of ['codex','claude','zai'].filter(tool=>cause.tools.includes(tool))){
  const row=scene([sub(id,{failure:cause.code})]).data.projection.rows[0];
  assert.deepEqual(row.reason,{code:cause.code,text:cause.text},id+' '+cause.code);
 }
});

test('a failed sign-in with only the MCP count keeps its notice, cause and action together',()=>{
 const golden=loadScenes();
 const now=Date.parse(golden.now);
 const {projection}=golden.scenes.find(scene=>scene.name==='count-only-failed');
 const [selected]=quotaRows({projection,subscriptions:[]},now);
 for(const locale of ['en','zh-CN']){
  const language=locale==='en'?'en':'zh';
  const c={appearance:{locale},local:text=>text[language],text:key=>key,shortTime:()=>'09:20',since:()=>''};
  const body=unread(c,selected,now);
  assert.ok(body.includes(language==='zh'?'暂不清楚额度是否可用':selected.display.availabilityNotice.heading.en));
  assert.ok(!body.includes('暂不清楚哪些订阅可用'));
  assert.ok(body.includes(selected.account.lastFailure.text[language]));
  assert.ok(body.includes(selected.account.lastFailure.nextStep[language]));
  assert.match(body,/data-primary data-act="retry"/);
 }
});

test('a kept failure that asks nothing adds no availability line beside the MCP count',()=>{
 const golden=loadScenes();
 const now=Date.parse(golden.now);
 const {projection}=structuredClone(golden.scenes.find(scene=>scene.name==='count-only-failed'));
 const account=projection.rows.find(row=>row.id==='zai').accounts[0];
 const {code,class:kind,text,nextStep}=causes.find(cause=>cause.code==='network');
 account.lastFailure={code,class:kind,text,nextStep,action:'refresh',at:account.lastFailure.at};
 // The engine's verdict for it: the kept reading is only old.
 for(const verdict of account.quotaDisplay){
  verdict.state='stale';
  for(const window of verdict.windows)window.state='stale';
 }
 const [selected]=quotaRows({projection,subscriptions:[]},now);
 assert.ok(selected.display.availabilityNotice);
 for(const [locale,language] of [['en','en'],['zh-CN','zh']]){
  const c={appearance:{locale},local:value=>value[language],text:key=>key,shortTime:()=>'09:20',since:()=>''};
  const body=plain(unread(c,selected,now));
  assert.ok(body.includes(text[language]),body);
  assert.ok(!body.includes(language==='zh'?'暂不清楚':selected.display.availabilityNotice.heading.en),body);
 }
});
