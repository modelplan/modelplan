// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { NOW, usageData } from '../page-states-fixture.mjs';

linkCompiledStudy();
const { projectUsage } = await import('../../../cockpit/.tmp/compiled/src/display/usage.js');
const { quotaRows } = await import('../../../cockpit/.tmp/compiled/src/display/quota.js');
const { presentUsage } = await import('../../../cockpit/.tmp/compiled/src/display/usage-presentation.js');
const { renderUsage } = await import('../../../cockpit/.tmp/compiled/src/skins/te/usage.js');

const now = new Date(2026, 10, 4, 12).getTime();
const view = (locale = 'en') => ({
  ...projectUsage(undefined, [], [], undefined, [], now, now, '7d', locale),
  emptyPage: undefined,
});
const draw = page => renderUsage(page, () => '', () => '<i class="bar"></i>');

for (const [locale, caption, tiny] of [['en', '40% of total', '<1% of total'], ['zh-CN', '占 40%', '占 <1%']]) {
  test(`Usage prepares plain share labels for the bar, including very small amounts (${locale})`, () => {
    const data = usageData([['model-a', 400, 1], ['model-b', 1, 1], ['model-c', 599, 1]]);
    const instant = Date.parse(NOW);
    const [selected] = quotaRows(data, instant);
    const page = projectUsage(data, [selected], [selected], selected, [], instant, instant, '7d', locale);
    const captions = presentUsage(page).entries.map(entry => entry.caption);
    assert.equal(captions[1], caption);
    assert.equal(captions[2], tiny);
    const { top } = draw(page);
    assert.equal((top.match(/class="bar"/g) ?? []).length, 3);
    assert.ok(top.includes(tiny.replace('<', '&lt;')));
    assert.doesNotMatch(top, /&amp;lt;|<1%/);
    const incomplete = { ...page, entries: [{ ...page.entries[0], share: null, shareLabel: '' }] };
    assert.equal(presentUsage(incomplete).entries[0].caption, '');
    assert.doesNotMatch(draw(incomplete).top, /class="bar"/);
  });
}

test('A single Usage reason keeps independent model coverage and the settings action', () => {
  const local = { ...view(), lower: 'local', lowerReason: 'No daily <figures>', someModelsMissing: true };
  assert.match(draw(local).lower, /No daily &lt;figures&gt; · Some models not listed/);
  const blocked = { ...local, permission: true, lowerReason: 'Permission', permissionTitle: 'Permission "needed"' };
  assert.doesNotMatch(draw(blocked).lower, /Some models|Observed locally/);
  const { lower } = draw({ ...blocked, lower: 'settings', settingsNotice: 'Permission' });
  assert.match(lower, /title="Permission &quot;needed&quot;"/);
  assert.match(lower, /data-act="subscriptions"/);
  assert.match(lower, />Permission</);
});

test('A missing price replaces the estimate and retained dates move with the visible heading', () => {
  const data = usageData([['model-a', 400, null]], { day: '2026-11-04' });
  const [selected] = quotaRows(data, now);
  const page = projectUsage(data, [selected], [selected], selected, [], now + 86400000, now, '7d', 'en');
  const presentation = presentUsage(page);
  assert.deepEqual(presentation.date, { short: 'As of Nov 4', full: 'As of Nov 4, 2026' });
  assert.equal(presentation.dateAbove, false);
  assert.equal(presentUsage(page, true).dateAbove, true);
  assert.match(draw(page).lower, /No published price/);
  assert.doesNotMatch(draw(page).lower, /\$/);
});
