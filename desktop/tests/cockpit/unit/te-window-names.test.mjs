// SPDX-License-Identifier: MIT
// #2988: a sentence never doubles 额, a further limit over the same period keeps its own name, two strips never share a
// name, and a window with no value gets no strip beside ones that have one (its row says why the number is empty).
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {sampleWithDetails} from '../fixture.mjs';
import {withQuotaDisplay} from '../quota-display-fixture.mjs';

linkCompiledStudy();
const {quotaRows}=await import('../../../cockpit/.tmp/compiled/src/skins/te/quota.js');
const {tapeHTML}=await import('../../../cockpit/.tmp/compiled/src/skins/te/tape.js');
const {windowRow}=await import('../../../cockpit/.tmp/compiled/src/skins/te/pages/quota.js');
const {glanceSingleHTML}=await import('../../../cockpit/.tmp/compiled/src/skins/te/glance.js');
const words=await import('../../../cockpit/.tmp/compiled/src/strings/te/quota.js');

const now=Date.parse('2026-11-04T12:00:00Z');
const at=minutes=>new Date(now+minutes*60_000).toISOString();

// One subscription with the windows given as [id, role, durationSeconds, en, zh, remaining, limitKey].
function reading(windows){
 const data=sampleWithDetails();
 const row=data.projection.rows[0],account=row.accounts[0],seed=account.windows[0];
 data.projection.rows=[row];
 row.state='fresh';row.expiresAt=null;
 Object.assign(account,{observedAt:at(-1),freshUntil:at(60),valueState:'current'});
 account.windows=windows.map(([id,role,durationSeconds,en,zh,remainingPercent,limitKey='main'])=>({...seed,id,role,durationSeconds,
  label:{en,zh},limitKey,remainingPercent,resetsAt:at(3*24*60),current:remainingPercent!==null,validUntil:at(60),displayUntil:null}));
 data.details.resetEvents=[];
 return data;
}
const rows=data=>quotaRows(withQuotaDisplay(data),now);
test('no Chinese sentence doubles 额, whether or not the name already ends in it',()=>{
 const zh=words.teGlanceConclusion['zh-CN'];
 for(const name of ['周','积分','其他额度','其他额度 2','本周额度']){
  const sentences=[zh.reset(name,'周日 08:00'),zh.forecast(name,'周日 08:00'),words.teEarlyRunOut('zh-CN',name,'周日 08:00').detail,
   words.teQuotaNoun('zh-CN',name),words.teQuotaNoun('zh-CN',name,true)];
  for(const sentence of sentences){
   assert.doesNotMatch(sentence,/额额|额度额|额(度)?( \d+)?额/,sentence);
   assert.ok(sentence.startsWith(name),sentence);
  }
 }
 assert.equal(zh.reset('其他额度','周日 08:00'),'其他额度 周日 08:00 重置');
 assert.equal(zh.reset('周','周日 08:00'),'周额度 周日 08:00 重置');
 assert.equal(words.teQuotaNoun('en','Other limit'),'Other limit');
});

test('a numbered period name stands as it is in a Chinese sentence: 每周 2, never 每周 2额',()=>{
 const zh=words.teGlanceConclusion['zh-CN'];
 assert.equal(zh.reset('每周 2','周日 08:00'),'每周 2 周日 08:00 重置');
 assert.equal(zh.forecast('每周 2','周日 08:00'),'每周 2 约 周日 08:00 用完（按当前速度）');
 assert.equal(words.teQuotaNoun('zh-CN','每周 2'),'每周 2');
 assert.equal(words.teEarlyRunOut('zh-CN','每周 2','周日 08:00').detail,'每周 2 约 周日 08:00 用完');
 assert.equal(words.teQuotaNoun('zh-CN','5 小时 2',true),'5 小时 2');
});

test('the English sentence says "weekly" for the plan week only, not for a further limit over it',()=>{
 const window=(en,zh)=>({role:'weekly',durationSeconds:604_800,label:{en,zh}});
 assert.equal(words.teWindowWord('en',window('Weekly','每周')),'weekly');
 for(const [en,zh] of [['Other limit','其他额度'],['Weekly 2','每周 2']])assert.equal(words.teWindowWord('en',window(en,zh)),en);
});

test('a window with no value draws no strip beside one that has one, and its row says why',()=>{
 const data=reading([['week','weekly',604_800,'Weekly','每周',100],['five','session',18_000,'5 hours','5 小时',null]]);
 const [row]=rows(data);
 const strips=tapeHTML(data,[row],row,now,'7d','en',name=>name.en);
 assert.equal(strips.split('class="te-tape-track">').length-1,1);
 assert.doesNotMatch(strips,/5 hours/);
 for(const [locale,note] of [['en','No current reading'],['zh-CN','没有当前读数']]){
  const c={appearance:{locale},local:text=>locale==='en'?text.en:text.zh,text:key=>key,rows:[row],tapeOffset:0,glance:false};
  assert.ok(windowRow(c,row.windows[1],row,now).includes(note),locale);
 }
});

test('one pool over two periods: its two strips say the period',()=>{
 const data=reading([['five','session',18_000,'C/GPT','C/GPT',40,'claude_gpt'],['week','weekly',604_800,'C/GPT','C/GPT',80,'claude_gpt']]);
 const [row]=rows(data);
 const strips=tapeHTML(data,[row],row,now,'7d','en',name=>name.en);
 for(const name of ['C/GPT 5h','C/GPT 7d'])assert.ok(strips.includes(name),name);
 // One strip of a name keeps it bare.
 const one=reading([['week','weekly',604_800,'C/GPT','C/GPT',80,'claude_gpt']]);
 assert.doesNotMatch(tapeHTML(one,rows(one),rows(one)[0],now,'7d','en',name=>name.en),/C\/GPT 7d/);
});

test('the Glance calls only the plan week "Week": a further week keeps its own name',()=>{
 const data=reading([['week','weekly',604_800,'Weekly','每周',60],['other','weekly',604_800,'Other limit','其他额度',40,'other']]);
 const [row]=rows(data);
 const c={appearance:{locale:'en'},local:text=>text.en,text:key=>key,since:()=>'3d',shortTime:()=>'12:00',rows:[row],tapeOffset:0,glance:true,showUsed:false,model:{data,now}};
 const names=[...glanceSingleHTML(c,row,now).matchAll(/<span class="te-name te-reading-name"[^>]*>([^<]*)<\/span>/g)].map(m=>m[1]);
 assert.deepEqual(names.sort(),['Other limit','Week']);
});
