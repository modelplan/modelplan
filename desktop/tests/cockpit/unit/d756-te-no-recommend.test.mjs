// D756: the TE early run-out warning states a fact only and never recommends a subscription.
import assert from 'node:assert/strict';
import test from 'node:test';

const { teEarlyRunOut } = await import('../../../cockpit/.tmp/compiled/src/strings/te/quota.js');

test('D756 zh-CN warning is the fact with the pace basis, no recommendation', () => {
  assert.deepEqual(teEarlyRunOut('zh-CN', '周', '四 22:00'), {
    detail: '周额约 四 22:00 用完', basis: '（按当前速度）',
  });
});
test('D756 en warning is the fact with the pace basis, no recommendation', () => {
  assert.deepEqual(teEarlyRunOut('en', 'weekly', 'Thu 22:00'), {
    detail: 'weekly runs out ~Thu 22:00', basis: ' (at current pace)',
  });
});
test('D756 the function takes no recommendation parameter', () => {
  assert.equal(teEarlyRunOut.length, 3);
  for (const locale of ['zh-CN', 'en']) {
    const { detail, basis } = teEarlyRunOut(locale, '', '13:00', 'B', true);
    assert.doesNotMatch(detail + basis, /先用|之后用| first|then B|PAYG|按量/);
  }
});
