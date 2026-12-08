// SPDX-License-Identifier: MIT
// Owner D624 (AUD-03): a retained reading whose account could not be confirmed is listed as
// "Last reading · account not confirmed" instead of the generic stale line; other retained readings keep it.
import test from 'node:test';
import assert from 'node:assert/strict';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {capture} from '../fixture.mjs';

linkCompiledStudy();
globalThis.document??={documentElement:{}};
const {cautionItems}=await import('../../../cockpit/.tmp/compiled/src/caution.js');

const NOW=Date.parse('2026-11-16T12:00:00Z');
const stale=(unconfirmed)=>{
 const d=capture();
 const mark=a=>{a.valueState='retained';a.observedAt=new Date(NOW-30*60000).toISOString();if(unconfirmed)a.accountUnconfirmed=true;};
 for(const row of d.projection.rows)row.accounts.forEach(mark);
 for(const group of d.subscriptions)for(const member of group.accounts)mark(member.account);
 return cautionItems(d,NOW,25).filter(x=>x.kind==='stale');
};

test('D624 an unconfirmed retained reading says so in both languages',()=>{
 const items=stale(true);
 assert.ok(items.length>0);
 for(const x of items){assert.match(x.text.en,/Last reading · account not confirmed/);assert.match(x.text.zh,/上次读数 · 账号未确认/);}
});
test('D624 a confirmed retained reading keeps the stale line',()=>{
 const items=stale(false);
 assert.ok(items.length>0);
 for(const x of items){assert.doesNotMatch(x.text.en,/account not confirmed/);assert.match(x.text.en,/Stale/);}
});
