// SPDX-License-Identifier: MIT
// G8 (owner b8-owner-50, b8-owner-58): one provider result gives one reason on every surface. This is the cockpit side of
// the shared gate desktop/tests/shared/reader-causes.json: the overview and the alert list (caution.ts) build their grey
// line with alertSentence({kind:'unreadable', cause: <row code>, tool: <row id>}). The native side (widget footer, menu
// line, widget card, Settings row) is G8ReaderCauseFixtureTests.swift and the producer side is g8_reader_causes_test.go.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {alertSentence,isUnreadable,unreadableCause,unreadableCauseKey} from '../../../cockpit/study/rocket-r1/alert-sentence.js';
import {otherModelShort} from '../../../cockpit/study/rocket-r1/engine-model.js';

const fixture=JSON.parse(readFileSync(new URL('../../shared/reader-causes.json',import.meta.url),'utf8'));
const signIn=unreadableCause('not_signed_in');

for(const c of fixture.cases)test(`G8 shared reason: ${c.name}`,()=>{
 assert.equal(isUnreadable(c.rowCode),true,c.rowCode);
 assert.equal(unreadableCauseKey(c.rowCode,c.tool),c.reason);
 assert.deepEqual(unreadableCause(c.rowCode,c.tool),c.cause);
 // The overview / alert-list line is "<name> no reading · <cause>" with the same cause.
 const s=alertSentence({kind:'unreadable',subscription:{en:c.toolName,zh:c.toolName},cause:c.rowCode,tool:c.tool});
 assert.equal(s.text.en,`${c.toolName} no reading · ${c.cause.en}`);
 assert.equal(s.text.zh,`${c.toolName} 读不到 · ${c.cause.zh}`);
 // Only a signed-out code says "not signed in" (owner 50: Gemini and Antigravity collapsed to 未登录).
 if(c.reason!==fixture.signInReason)assert.notDeepEqual(c.cause,signIn,c.name);
 else assert.deepEqual(c.cause,signIn,c.name);
 // The suggested action recovers: the fixture's next state reads, so no grey line remains for it.
 assert.ok(Object.hasOwn(fixture.recoveryTargets,c.recovery.kind),c.recovery.kind);
 assert.ok(fixture.recoveryTargets[c.recovery.kind].includes(c.settings.target),`${c.name}: ${c.settings.target}`);
 assert.equal(isUnreadable(c.recovery.rowCode),false);
 assert.equal(alertSentence({kind:'unreadable',subscription:{en:c.toolName,zh:c.toolName},cause:null,tool:c.recovery.tool}).text.en,`${c.toolName} no reading`);
});

test('TS-19 Gemini alerts describe the unsupported client without recommending another tool',()=>{
 const s=alertSentence({kind:'unreadable',subscription:{en:'Gemini CLI',zh:'Gemini CLI'},cause:'unsupported_client',tool:'gemini'});
 assert.equal(s.text.zh,'Gemini CLI 读不到 · 此客户端已停止支持');
 assert.equal(s.text.en,'Gemini CLI no reading · this client is no longer supported');
 assert.ok(!s.text.zh.includes('未登录'));
});

test('G8: every reason key in the fixture has words in both languages, and the gate covers the owner cases',()=>{
 const keys=new Set(fixture.cases.map(c=>c.reason));
 for(const k of ['causeMigrate','causeRestart','causeIncompatible','causeSignIn','causeUnsupported'])assert.ok(keys.has(k),k);
 assert.deepEqual(unreadableCause('option_rejected'),{en:'incompatible version',zh:'版本不兼容'});
 assert.deepEqual(unreadableCause('unsupported_client'),{en:'no longer supported',zh:'已停止支持'});
 assert.deepEqual(unreadableCause('unsupported_login','cursor'),signIn);
});

test('G8 D516: an unreviewed model quota is Other model / 其他模型, short form within six characters',()=>{
 for(const o of fixture.otherModel){
  assert.equal(otherModelShort(o.en),o.shortEn);
  assert.equal(otherModelShort(o.zh),null);  // a named scope of at most six characters is shown in full
  assert.equal(o.shortZh,o.zh);
  assert.ok([...o.shortEn].length<=6&&[...o.shortZh].length<=6);
 }
 assert.equal(otherModelShort('Opus'),null);
 assert.equal(otherModelShort('Other limit'),null);
});
