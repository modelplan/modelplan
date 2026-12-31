// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {linkCompiledStudy} from '../compiled-study-link.mjs';
import {conforms} from '../../../cockpit/.tmp/compiled/src/schema.js';
import {definitions} from '../../../cockpit/.tmp/compiled/generated/wire.js';

linkCompiledStudy();
const {isAPIAccount}=await import('../../../cockpit/.tmp/compiled/src/prototype-data-adapter.js');
const {calendarFromCockpit}=await import('../../../cockpit/.tmp/compiled/src/calendar-data.js');

// The Go producer's golden captures (cli/internal/swiftwire/captures.go apiAccountCapture).
const capture=name=>JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/'+name,import.meta.url),'utf8')).result.data.projection;
const negotiated=capture('rows-api-account.json'),legacy=capture('rows-api-account-legacy.json');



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
