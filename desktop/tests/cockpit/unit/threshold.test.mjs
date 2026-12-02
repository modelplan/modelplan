// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { definitions } from '../../../cockpit/.tmp/compiled/generated/wire.js';
import { conforms } from '../../../cockpit/.tmp/compiled/src/schema.js';

test('cockpit query threshold follows the generated committed-setting choices', () => {
  for (const value of [undefined, 10, 15, 20, 25, 30, 40]) {
    const params = value === undefined ? {} : {redBelow: value};
    assert.equal(conforms(params, definitions.CockpitQueryParams, definitions), true);
  }
  for (const value of [null, 0, 16, 17, 26, 41, '15']) {
    assert.equal(conforms({redBelow: value}, definitions.CockpitQueryParams, definitions), false);
  }
});

test('D539 uses both thresholds and the forecast, including the early weekly owner case', async () => {
 const {positional}=await import('../../../cockpit/study/rocket-r1/engine-model.js');
 const resetIn=6*1440+16*60;
 for(const [remaining,runOutMin,state,yellowAt,level] of [
  [26,null,'ok',50,'mid'],[60,120,'ok',50,'mid'],[24,120,'ok',50,'low'],
  [60,resetIn+1,'ok',50,'ok'],[45,null,'ok',40,'ok'],[45,null,'ok',50,'mid'],
  [24,120,'stale',50,'none'],[26,120,'error-lastgood',50,'none'],[null,null,'ok',50,'none'],
 ]) {
  const a={state,forecast:runOutMin!==null,windows:[{kind:'week',remaining,resetIn,trend:runOutMin===null?null:-1,runOutMin}]};
  const left=positional(a,{redAt:25,yellowAt,pctMode:'left'},false).second;
  const used=positional(a,{redAt:25,yellowAt,pctMode:'used'},false).second;
  const label=`${remaining}% / ${runOutMin} / ${state} / ${yellowAt}`;
  assert.equal(left.level,level,label);assert.equal(used.level,level,label);assert.equal(used.value,remaining===null?null:100-remaining);
 }
});
