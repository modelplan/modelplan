// SPDX-License-Identifier: MIT
// The shared number formats (mfd-pages/fmt.js): ≈cost (CKP-ENG-53) and §0 times that never print "1h60".
import test from 'node:test';
import assert from 'node:assert/strict';
import {dhm,approxCost} from '../../../cockpit/shared/runtime/mfd-pages/fmt.js';

test('CKP-ENG-53 ≈cost format (§0): two significant figures under $100, whole dollars to $1k, then k',()=>{
 assert.equal(approxCost(64.2),'≈$64');assert.equal(approxCost(6.43),'≈$6.4');assert.equal(approxCost(0.042),'≈$0.042');
 assert.equal(approxCost(123.6),'≈$124');assert.equal(approxCost(1234),'≈$1.2k');assert.equal(approxCost(99.7),'≈$100');
 assert.equal(approxCost(null),null);assert.equal(approxCost(Number.NaN),null);assert.equal(approxCost(0),null);
});

test('§0 times never read "1h60"',()=>{
 assert.equal(dhm(119.7),'2h00');assert.equal(dhm(179.6),'3h00');assert.equal(dhm(1439.8),'1d0h');assert.equal(dhm(40),'40m');assert.equal(dhm(198),'3h18');
});
