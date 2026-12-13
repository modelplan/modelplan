// D756: the TE early run-out warning states a fact only and never recommends a subscription.
import assert from 'node:assert/strict';
import test from 'node:test';

const { teEarlyRunOut } = await import('../../../cockpit/.tmp/compiled/src/strings/te/quota.js');

test('D756 zh-CN warning is the fact with the pace basis, no recommendation', () => {
  assert.equal(teEarlyRunOut('zh-CN', 'ZCode', '周', '2天5时'), 'ZCode 周额约 2天5时后用完（按当前速度）');
});
test('D756 en warning is the fact with the pace basis, no recommendation', () => {
  assert.equal(teEarlyRunOut('en', 'ZCode', 'Week', '2d 5h'), 'ZCode Week out in 2d 5h (at current pace)');
});
test('D756 the function takes no recommendation parameter', () => {
  assert.equal(teEarlyRunOut.length, 4);
  for (const locale of ['zh-CN', 'en']) assert.doesNotMatch(teEarlyRunOut(locale, 'A', 'W', '1h', 'B', true), /先用|之后用| first|then B|PAYG|按量/);
});
