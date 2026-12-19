// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {conforms} from '../../../cockpit/.tmp/compiled/src/schema.js';
import {definitions} from '../../../cockpit/.tmp/compiled/generated/wire.js';
import {displayWindow,currentWindow,withoutExpiredCredits} from '../../../cockpit/.tmp/compiled/src/prototype-data-adapter.js';
import {withQuotaDisplay} from '../quota-display-fixture.mjs';
import {quotaRows,quotaDeadline} from '../../../cockpit/.tmp/compiled/src/skins/te/quota.js';

// Q1: the Go producer's golden captures (cli/internal/swiftwire/captures.go windowDeadlinesCapture), as a
// windowDeadlinesV1 client and an older one read them. The web validator accepts both; only the new one
// carries the deadlines Go computed.
const capture=name=>JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/'+name,import.meta.url),'utf8')).result.data.projection;
const current=capture('rows-window-deadlines.json'),legacy=capture('rows-window-deadlines-legacy.json');
const account=projection=>projection.rows.find(row=>row.id==='kimi').accounts[0];

test('Q1: both replies conform to the generated web schema',()=>{
 const ref={$ref:'#/$defs/RowsProjection'};
 assert.equal(conforms(current,ref,definitions),true);
 assert.equal(conforms(legacy,ref,definitions),true);
 // The web validator refuses keys it does not know, which is why the deadlines need negotiating.
 const stray=structuredClone(legacy);account(stray).windows[0].unknownKey=1;
 assert.equal(conforms(stray,ref,definitions),false);
});

test('Q1: each window and the wallet carry their own deadline; the old reply carries none',()=>{
 const now=account(current),old=account(legacy);
 const short=now.windows.find(w=>w.role==='session'),weekly=now.windows.find(w=>w.role==='weekly');
 assert.equal(short.displayEnds,'reset');
 assert.equal(short.displayUntil,short.resetsAt);
 assert.equal(weekly.displayEnds,'retention');
 assert.equal(Date.parse(weekly.displayUntil)-Date.parse(weekly.observedAt),24*3600e3);
 assert.equal(Date.parse(now.credits.displayUntil)-Date.parse(now.credits.observedAt),24*3600e3);
 assert.equal(now.nextChangeAt,now.credits.displayUntil);
 assert.equal(old.nextChangeAt,undefined);
 assert.equal(old.credits.displayUntil,undefined);
 for (const w of old.windows) assert.deepEqual([w.displayUntil,w.displayEnds,w.nextChangeAt],[undefined,undefined,undefined]);
});

// Consumers only drop a value at the engine's deadline and wake for a new snapshot at its next change; they never extend it.
test('Q1: the page drops each kept value at its own display deadline',()=>{
 const a=account(current),weekly=a.windows.find(w=>w.role==='weekly'),short=a.windows.find(w=>w.role==='session');
 assert.equal(a.valueState,'retained');
 const before=Date.parse(weekly.displayUntil)-1,at=Date.parse(weekly.displayUntil);
 assert.equal(displayWindow(a,weekly,before),true);
 assert.equal(displayWindow(a,weekly,at),false);
 assert.equal(displayWindow(a,short,Date.parse(short.displayUntil)),false);
 assert.equal(currentWindow({...a,valueState:'current'},{...weekly,current:true,validUntil:'2099-01-01T00:00:00Z'},at),false);
 // An older engine sends no deadline: the kept value stays as before.
 const old=account(legacy);
 assert.equal(displayWindow(old,old.windows.find(w=>w.role==='weekly'),at),true);
});

test('Q1: the TE quota page withdraws the value and wakes at the engine next change',()=>{
 const data={projection:current,subscriptions:[]};
 const a=account(current),weekly=a.windows.find(w=>w.role==='weekly');
 const row=now=>quotaRows(withQuotaDisplay(data),now).find(r=>r.row.id==='kimi');
 const at=Date.parse(weekly.displayUntil);
 const kept=row(at-1).windows.find(w=>w.wire.role==='weekly');
 assert.equal(kept.remaining,weekly.remainingPercent);
 assert.equal(row(at).windows.find(w=>w.wire.role==='weekly').remaining,null);
 const start=Date.parse('2026-12-14T08:00:00Z');
 assert.equal(quotaDeadline([row(start)],start)<=Date.parse(a.nextChangeAt),true);
});

test('Q1: the legacy TE verdict honors window deadlines without a quota display timeline',()=>{
 const projection=structuredClone(current);
 const a=account(projection),weekly=a.windows.find(w=>w.role==='weekly');
 const at=Date.parse(weekly.displayUntil);
 a.windows=[weekly];
 delete a.quotaDisplay;
 delete a.nextChangeAt;
 delete a.credits;
 const row=now=>quotaRows({projection,subscriptions:[]},now).find(r=>r.row.id==='kimi');
 assert.equal(row(at-1).windows[0].remaining,weekly.remainingPercent);
 assert.equal(row(at).windows[0].remaining,null);
 assert.equal(quotaDeadline([row(at-1)],at-1),at);
 const old=quotaRows({projection:legacy,subscriptions:[]},at).find(r=>r.row.id==='kimi');
 assert.equal(old.windows.find(w=>w.wire.role==='weekly').remaining,weekly.remainingPercent);
});

// Wallet: its own deadline, independent of the windows and of nextChangeAt. Fixed clock throughout.
test('Q1: the wallet leaves every TE consumer at its own deadline, and is scheduled on its own',()=>{
 const a=account(current),wallet=Date.parse(a.credits.displayUntil);
 const make=(changes)=>({projection:{...current,rows:current.rows.map(r=>r.id!=='kimi'?r:{...r,accounts:[changes(r.accounts[0])]})},subscriptions:[]});
 const row=(data,now)=>quotaRows(withQuotaDisplay(data),now).find(r=>r.row.id==='kimi');
 // 1. no new delivery: kept just before, gone at the deadline
 const base=make(x=>x);
 assert.equal(row(base,wallet-1).account.credits.balance,a.credits.balance);
 assert.equal(row(base,wallet).account.credits,undefined);
 // 2. wallet and a window expire at different times
 const weekly=a.windows.find(w=>w.role==='weekly'),shortUntil=Date.parse(a.windows.find(w=>w.role==='session').displayUntil);
 assert.notEqual(shortUntil,wallet);
 assert.notEqual(Date.parse(weekly.displayUntil),wallet);
 const mid=Math.min(shortUntil,wallet)-1;
 assert.notEqual(row(base,mid).account.credits,undefined);
 // 3. nextChangeAt earlier than the wallet deadline: the wallet deadline is still scheduled
 const early=make(x=>({...x,nextChangeAt:new Date(wallet-3600e3).toISOString()}));
 const at=wallet-1800e3;
 assert.equal(quotaDeadline([row(early,at)],at)<=wallet,true);
 const only=make(x=>({...x,nextChangeAt:new Date(wallet-3600e3).toISOString(),windows:[]}));
 const t0=wallet-1800e3;
 assert.equal(quotaDeadline([row(only,t0)],t0),wallet);
 // 4. a new delivery before the deadline carries a later deadline and keeps the wallet
 const renewed=make(x=>({...x,credits:{...x.credits,displayUntil:new Date(wallet+24*3600e3).toISOString()}}));
 assert.notEqual(row(renewed,wallet).account.credits,undefined);
 // 5. an older engine sends no deadline: unchanged
 const old=account(legacy);
 assert.equal(withoutExpiredCredits(old,wallet+1e12),old);
});
