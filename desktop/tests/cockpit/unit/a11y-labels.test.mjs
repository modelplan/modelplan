// SPDX-License-Identifier: MIT
// macrevc-1400-3 and -4: evidence-dependent accessible names, in both locales.
import test from 'node:test';
import assert from 'node:assert/strict';
import {faderLampLabel,tapeLabel} from '../../../cockpit/.tmp/compiled/src/a11y-labels.js';
import {tables} from '../../../cockpit/study/rocket-r1/i18n.js';
globalThis.document??={documentElement:{}};
await import('../../../cockpit/study/rocket-r1/strings/host.js');
const sayIn=l=>k=>tables[l][k]??k;
const LOCALES=['en','zh-CN'];
test('a fresh live observation never announces Stale',()=>{
 const at=Date.parse('2026-12-04T10:00:00Z');
 for(const l of LOCALES){
  const label=faderLampLabel(sayIn(l),l,l==='en'?'Sol 6.2 · 1 session running':'Sol 6.2 · 1 个会话在跑',at);
  assert.ok(label.startsWith(l==='en'?'Sol 6.2 · 1 session running':'Sol 6.2 · 1 个会话在跑'));
  assert.match(label,l==='en'?/Observed/:/观测时间/);
  assert.doesNotMatch(label,/Stale|过期/);assert.ok(label.includes(new Date(at).toLocaleString(l)));
 }
 assert.equal(faderLampLabel(sayIn('en'),'en','x',null),'x · Observed');
});
test('retained quota readings still announce Stale',()=>{
 assert.equal(sayIn('en')('host.readingIsNotCurrent'),'Stale');assert.equal(sayIn('zh-CN')('host.readingIsNotCurrent'),'读数过期');
});
test('the tape says unavailable, recording off and empty differently',()=>{
 for(const l of LOCALES){
  const un=tapeLabel(sayIn(l),'unavailable',0),off=tapeLabel(sayIn(l),'recording-off',0),empty=tapeLabel(sayIn(l),'local-last-seen',0),some=tapeLabel(sayIn(l),'local-last-seen',2);
  assert.equal(new Set([un,off,empty,some]).size,4);
  assert.doesNotMatch(un,l==='en'?/No sessions/:/没有会话|还没有会话/);
  assert.match(un,l==='en'?/unavailable|No session data/i:/无数据/);
  assert.match(off,l==='en'?/recording off/i:/已关闭/);
 }
});
