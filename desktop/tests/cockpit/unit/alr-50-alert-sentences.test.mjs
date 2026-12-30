// SPDX-License-Identifier: MIT
// ALR-50 (WP-11, V1-FINAL §11): one sentence per alert, used identically by the ALERT tooltip, the column wash, the
// overview line, the alert list, the menu line and the widget-card footer. The page's table and the native table
// (ModelPlanSettings AlertSentence, AlertSentenceTableTests) are both held to one shared fixture so they cannot drift.
// The caution model's use of it is checked on the built page (ckp-mfd-55-alert-list.spec.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {alertSentence,resetsAvailable,unreadableCause} from '../../../cockpit/shared/runtime/alert-sentence.js';

const fixture=JSON.parse(readFileSync(new URL('../../shared/alert-sentences.json',import.meta.url),'utf8'));

for(const c of fixture.cases)test(`ALR-50 shared sentence: ${c.name}`,()=>{
 const s=alertSentence(c.input);
 assert.equal(s.form,c.form);
 assert.deepEqual({text:s.text.en,short:s.short.en},c.en);
 assert.deepEqual({text:s.text.zh,short:s.short.zh},c.zh);
});

test('D474 §3.2: every form keeps the reset time (D514: the run-out is the relative 预计 … 后用完 form)',()=>{
 for(const c of fixture.cases.filter(c=>c.input.kind==='quota'&&c.input.resetMinutes>0)){
  const t=/(\d+d\d+h|\d+h\d\d|\d+m)$/.exec(c.en.text)[1];
  for(const s of [c.en.text,c.en.short,c.zh.text,c.zh.short])assert.ok(s.includes(t),`${c.name}: ${s}`);
 }
 assert.ok(fixture.cases.filter(c=>c.input.kind==='quota'&&c.input.runOutMinutes!=null&&c.input.remaining>0).every(c=>c.zh.text.includes('预计 ')&&c.zh.text.includes(' 后用完')));
 assert.ok(fixture.cases.some(c=>c.form==='usedUp')&&fixture.cases.some(c=>c.form==='quota'));
});

test('ALR-50 joins an engine reason after the separator without changing names or the original words',()=>{
 const subscription={en:'Cursor',zh:'Cursor'};
 for(const [en,inline] of [['Not signed in','not signed in'],['The tool needs Kiro','the tool needs Kiro'],
  ['Kiro is not open','Kiro is not open'],['ModelPlan needs an update','ModelPlan needs an update'],['GLM key rejected','GLM key rejected']]){
  const reason=Object.freeze({en,zh:'未登录'});
  const {text}=alertSentence({kind:'unreadable',subscription,cause:'not_signed_in',reason});
  assert.equal(text.en,'Cursor no reading · '+inline);
  assert.equal(text.zh,'Cursor 读不到 · 未登录');
  assert.equal(reason.en,en);
 }
});

test('ALR-50 cause phrases come from the shared table',()=>{
 for(const [code,phrase] of Object.entries(fixture.causes))assert.deepEqual(unreadableCause(code),phrase,code);
 for(const code of ['other','parse_error','no_plan',...fixture.notUnreadable])assert.equal(unreadableCause(code),null,code);
});

test('ALR-50 available resets: singular and plural',()=>{
 assert.deepEqual(resetsAvailable(1),{en:'1 banked reset available',zh:'可用额外重置 1 次'});
 assert.deepEqual(resetsAvailable(2),{en:'2 banked resets available',zh:'可用额外重置 2 次'});
});

test('G3-218 Antigravity runtime_missing reads not running; other tools keep not installed',()=>{
 assert.deepEqual(unreadableCause('runtime_missing','antigravity'),{en:'not running',zh:'未运行'});
 assert.deepEqual(unreadableCause('runtime_missing','Antigravity'),{en:'not running',zh:'未运行'});
 assert.deepEqual(unreadableCause('runtime_missing','codex'),{en:'not installed',zh:'未安装'});
 assert.deepEqual(unreadableCause('runtime_missing'),{en:'not installed',zh:'未安装'});
 assert.deepEqual(unreadableCause('not_signed_in','antigravity'),{en:'not signed in',zh:'未登录'});
});
