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

// The historical title retains D22 coverage. The forecast-only cases here are above both fixed thresholds.
test('D22 used display keeps severity based on remaining quota; D667 the engine cell is red only for a run-out before the reset', async () => {
 const {positional}=await import('../../../cockpit/study/rocket-r1/engine-model.js');
 for (const [remaining,runOutMin,level] of [[40,null,'ok'],[60,null,'ok'],[60,30,'low'],[60,130,'ok'],[0,null,'grey']]) {
  const a={state:'ok',forecast:runOutMin!==null,windows:[{kind:'5h',remaining,resetIn:120,trend:runOutMin===null?null:-1,runOutMin}]};
  const left=positional(a,{redAt:40,pctMode:'left'},false).first;
  const used=positional(a,{redAt:40,pctMode:'used'},false).first;
  assert.equal(left.level,level);assert.equal(used.level,level);assert.equal(used.value,100-remaining);
 }
});

test('D667 (supersedes D539 for the engine cell): the thresholds no longer colour a cell; a run-out before the reset is red, used up grey', async () => {
 const {positional}=await import('../../../cockpit/study/rocket-r1/engine-model.js');
 const resetIn=6*1440+16*60;
 for(const [remaining,runOutMin,state,yellowAt,level] of [
  [26,null,'ok',50,'ok'],[60,120,'ok',50,'low'],[24,120,'ok',50,'low'],
  [60,resetIn+1,'ok',50,'ok'],[45,null,'ok',40,'ok'],[45,null,'ok',50,'ok'],[0,null,'ok',50,'grey'],
  [24,120,'stale',50,'none'],[26,120,'error-lastgood',50,'none'],[null,null,'ok',50,'none'],
 ]) {
  const a={state,forecast:runOutMin!==null,windows:[{kind:'week',remaining,resetIn,trend:runOutMin===null?null:-1,runOutMin}]};
  const left=positional(a,{redAt:25,yellowAt,pctMode:'left'},false).second;
  const used=positional(a,{redAt:25,yellowAt,pctMode:'used'},false).second;
  const label=`${remaining}% / ${runOutMin} / ${state} / ${yellowAt}`;
  assert.equal(left.level,level,label);assert.equal(used.level,level,label);assert.equal(used.value,remaining===null?null:100-remaining);
 }
});
