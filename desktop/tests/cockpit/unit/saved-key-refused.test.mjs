// SPDX-License-Identifier: MIT
// #2986: a key the user saved and the provider refused has one reason and one step in the Deck: the quota block and the
// subscription list read the shared case desktop/tests/shared/reader-causes.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';

linkCompiledStudy();
globalThis.document ??= { createElement: () => ({ getContext: () => null }), documentElement: {} };
const { unread } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/empty.js');
const { subscriptionPanel, validSubscriptions } = await import('../../../cockpit/.tmp/compiled/src/skins/te/subscriptions.js');
const fixture = JSON.parse(readFileSync(new URL('../../shared/reader-causes.json', import.meta.url), 'utf8'));
const cases = fixture.cases.filter(entry => entry.provider.credential === 'pasted_key');
const locales = [['en', 'en'], ['zh', 'zh-CN']];

test('the shared fixture covers both refusals of a saved key', () => {
  assert.deepEqual(cases.map(entry => entry.provider.errorCode), ['http_401', 'http_403']);
  assert.equal(new Set(cases.map(entry => entry.rowCode + JSON.stringify([entry.settings, entry.card]))).size, 1);
});

for (const entry of cases) for (const [key, locale] of locales) {
  test(`${entry.provider.errorCode} on a saved key: quota block and list (${locale})`, () => {
    const c = { appearance: { locale, teCanUpdate: false }, text: name => name };
    const selected = { account: undefined, row: { reason: { code: entry.rowCode } }, display: {}, windows: [], observed: NaN };
    const block = unread(c, selected, 0);
    // The engine's words are a part of a sentence; the block's heading begins with a capital.
    const heading = entry.settings.reason[key].replace(/^[a-z]/, letter => letter.toUpperCase());
    assert.ok(block.includes(heading), block);
    assert.match(block, /data-primary data-act="subscriptions"/);
    assert.doesNotMatch(block, /data-act="retry"/);

    const sent = [], panel = subscriptionPanel(message => sent.push(JSON.parse(message)));
    const tool = { id: 'zai', tool: 'zai', name: 'ZCode', plan: '', last: '', location: '', attached: true, status: 'failed',
      routes: ['local', 'key'], actions: ['key', 'paths'], reason: entry.rowCode, reasonLabel: entry.settings.reason[key], keyRefused: true };
    assert.equal(validSubscriptions({ subscriptionTools: [tool] }), true);
    assert.equal(validSubscriptions({ subscriptionTools: [{ ...tool, keyRefused: 'yes' }] }), false);
    const { body } = panel.render({ subscriptionTools: [tool] }, locale);
    assert.ok(body.includes(entry.settings.reason[key]), body);
    assert.match(body, /data-sub-action="key" data-sub-id="zai"/);
    panel.activate({ dataset: { subAction: 'key', subId: 'zai' } });
    assert.deepEqual(sent, [{ action: 'manage', key: 'zai', value: 'key' }], 'the step opens the native key sheet at once');

    // Another allowed source reads the quota: the row reads, and its details still name the refused key and the step.
    const reading = { ...tool, status: 'reading', reason: '', reasonLabel: '' };
    assert.ok(!panel.render({ subscriptionTools: [reading] }, locale).body.includes(entry.settings.reason[key]));
    const open = panel.render({ subscriptionTools: [reading], subscriptionFocus: 'zai' }, locale).body;
    assert.ok(open.includes(entry.settings.reason[key]), open);
    assert.match(open, /data-sub-action="key" data-sub-id="zai"/);
  });
}
