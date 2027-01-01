// SPDX-License-Identifier: MIT
// LBL-2.2-51: the shared ≈cost and token formats (mfd-pages/fmt.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import {approxCost,tokShort} from '../../../cockpit/shared/runtime/mfd-pages/fmt.js';

test('LBL-2.2-51 ≈cost and token formats on the card',()=>{
 assert.deepEqual([64,9.1,0.42,310,99.4,1234,12345].map(approxCost),['≈$64','≈$9.1','≈$0.42','≈$310','≈$99','≈$1.2k','≈$12k']);
 assert.deepEqual([212e6,4.2e6,830e3,1.23e9,12.4e9,512].map(tokShort),['212M','4.2M','830k','1.2B','12B','512']);
});
