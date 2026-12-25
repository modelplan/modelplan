// SPDX-License-Identifier: MIT
// D474 §5.1 / C7: the page's 48 h reserve rule against the shared fixture the native helper also reads (#1289).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {RESERVE_SOON_H,reserveSoon} from '../../../cockpit/shared/runtime/reserve-expiry.js';

const fixture=JSON.parse(readFileSync(new URL('../../shared/reserve-expiry.json',import.meta.url),'utf8'));
const now=Date.parse(fixture.now);

test('the threshold is the fixture\'s 48 h',()=>assert.equal(RESERVE_SOON_H,fixture.hours));
for(const c of fixture.cases)test(`reserve expiry: ${c.name}`,()=>{
 assert.equal(reserveSoon(c.expiresAt,now),c.soon);
 if(c.expiresAt!==null&&Number.isFinite(Date.parse(c.expiresAt)))assert.equal(reserveSoon(Date.parse(c.expiresAt),now),c.soon);
});

