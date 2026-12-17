// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {conforms} from '../../../cockpit/.tmp/compiled/src/schema.js';
import {definitions} from '../../../cockpit/.tmp/compiled/generated/wire.js';

linkCompiledStudy();
const {isAPIAccount}=await import('../../../cockpit/.tmp/compiled/src/prototype-data-adapter.js');
const {apiBasisText,apiBaselineSinceText,apiPlanText}=await import('../../../cockpit/.tmp/compiled/src/api-account-text.js');
const {calendarFromCockpit}=await import('../../../cockpit/.tmp/compiled/src/calendar-data.js');

// The Go producer's golden captures (cli/internal/swiftwire/captures.go apiAccountCapture).
const capture=name=>JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/'+name,import.meta.url),'utf8')).result.data.projection;
const negotiated=capture('rows-api-account.json'),legacy=capture('rows-api-account-legacy.json');

test('D544: an API account says how it is paid and what its balance is measured against',()=>{
 const account=negotiated.rows[0].accounts[0];
 assert.equal(isAPIAccount(account),true);
 assert.equal(apiPlanText('zh-CN'),'按量付费');
 assert.equal(apiBasisText(account,'zh-CN'),'观测基准 ¥60.00 · 剩余 60%');
 assert.equal(apiBasisText(account,'en'),'Baseline CN¥60.00 · 60% left');
 // Local date of 2026-12-01T02:00Z (the day depends on the machine's time zone).
 assert.match(apiBaselineSinceText(account,'zh-CN'),/^本机自 (11月30|12月1)日 起观测$/);
 // No positive baseline: no basis line (Pulse: a zero peak is no denominator).
 assert.equal(apiBasisText({...account,credits:{...account.credits,baseline:0}},'zh-CN'),null);
});

test('D544: an older engine reply (no kind, no baseline) reads as before',()=>{
 const account=legacy.rows[0].accounts[0];
 assert.equal(isAPIAccount(account),false);
 assert.equal(apiBasisText(account,'zh-CN'),null);
 assert.equal(apiBaselineSinceText(account,'zh-CN'),null);
});

test('D544: the calendar shows no reset for an API account even if a window slipped through',()=>{
 const projection=structuredClone(negotiated),now=Date.parse('2026-12-03T05:20:00Z');
 const account=projection.rows[0].accounts[0];
 account.windows=[{id:'weekly',role:'weekly',durationSeconds:604800,label:{en:'Weekly',zh:'每周'},limitKey:'main',poolKey:'main',resetMode:'fixed',remainingPercent:60,resetsAt:'2026-12-03T07:20:00Z',observedAt:'2026-12-03T05:19:00Z',current:true,validUntil:'2026-12-03T06:20:00Z'}];
 const data={projection,subscriptions:[]};
 assert.deepEqual(calendarFromCockpit(data,now).resets,[]);
});

test('D544: the cockpit validator accepts both captures',()=>{
 for(const projection of [negotiated,legacy])assert.equal(conforms({projection,subscriptions:[]},definitions.CockpitData,definitions),true);
});
