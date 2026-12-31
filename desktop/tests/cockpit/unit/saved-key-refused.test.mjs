// SPDX-License-Identifier: MIT
// #2986: a key the user saved and the provider refused has one reason and one step in the Deck: the quota block and the
// subscription list read the shared case desktop/tests/shared/reader-causes.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { causeWords } from '../quota-display-fixture.mjs';

linkCompiledStudy();
globalThis.document ??= { createElement: () => ({ getContext: () => null }), documentElement: {} };
const { unread } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/empty.js');
const { subscriptionPanel, validSubscriptions } = await import('../../../cockpit/.tmp/compiled/src/skins/te/subscriptions.js');
const fixture = JSON.parse(readFileSync(new URL('../../shared/reader-causes.json', import.meta.url), 'utf8'));
const cases = fixture.cases.filter(entry => entry.provider.credential === 'pasted_key');
const locales = [['en', 'en'], ['zh', 'zh-CN']];

test('Add key and subscription details name the storage used for pasted keys in both languages', () => {
  const tool = { id: 'a', name: 'A', plan: '', last: '', location: '', attached: false, detected: true,
    status: 'waiting', routes: ['key'], actions: ['key'] };
  for (const [locale, keychain, file] of [
    ['en', 'kept in the macOS Keychain and used only for quota', 'kept in a restricted local file and used only for quota'],
    ['zh-CN', '存在 macOS 钥匙串，只用来问额度', '存于本机受限文件，只用来问额度'],
  ]) {
    for (const savesInKeychain of [true, false, undefined]) {
      const state = { subscriptionTools: [tool], savesInKeychain };
      assert.equal(validSubscriptions(state), true);
      const panel = subscriptionPanel(() => {});
      const details = panel.render({ ...state, subscriptionFocus: tool.id }, locale).body;
      panel.setAdding(true);
      panel.activate({ dataset: { subAction: 'pick', subId: tool.id } });
      const add = panel.render(state, locale).body;
      for (const body of [details, add]) {
        assert.ok(body.includes(savesInKeychain ? keychain : file), body);
        assert.ok(!body.includes(savesInKeychain ? file : keychain), body);
      }
    }
    const panel = subscriptionPanel(() => {});
    const saved = { ...tool, attached: true, status: 'stopped', savedInKeychain: false };
    const state = { subscriptionTools: [saved], subscriptionFocus: saved.id, savesInKeychain: true };
    assert.equal(validSubscriptions(state), true);
    const details = panel.render(state, locale).body;
    assert.ok(details.includes(file), details);
    assert.ok(!details.includes(keychain), details);
    panel.setAdding(true);
    panel.activate({ dataset: { subAction: 'pick', subId: saved.id } });
    const add = panel.render(state, locale).body;
    assert.ok(add.includes(keychain), add);
    assert.ok(!add.includes(file), add);
  }
  assert.equal(validSubscriptions({ savesInKeychain: 'false' }), false);
  assert.equal(validSubscriptions({ subscriptionTools: [{ ...tool, savedInKeychain: 'false' }] }), false);
});

test('the shared fixture covers both refusals of a saved key', () => {
  assert.deepEqual(cases.map(entry => entry.provider.errorCode), ['http_401', 'http_403']);
  assert.equal(new Set(cases.map(entry => entry.rowCode + JSON.stringify([entry.settings, entry.card]))).size, 1);
});

for (const entry of cases) for (const [key, locale] of locales) {
  test(`${entry.provider.errorCode} on a saved key: quota block and list (${locale})`, () => {
    const c = { appearance: { locale, teCanUpdate: false }, text: name => name, local: text => text[key] };
    const selected = { account: undefined, row: { reason: { code: entry.rowCode, ...causeWords('zai', entry.rowCode) } }, display: {}, windows: [], observed: NaN };
    const block = unread(c, selected, 0);
    // The engine's words are a part of a sentence; the block's heading begins with a capital.
    const heading = entry.cause[key].replace(/^[a-z]/, letter => letter.toUpperCase());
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

for (const [key, locale] of locales) {
  test(`a key save that was not confirmed: quota block and list (${locale})`, () => {
    const code = 'key_save_unconfirmed', words = causeWords('zai', code), said = words.text[key];
    const c = { appearance: { locale, teCanUpdate: false }, text: name => name, local: text => text[key] };
    const block = unread(c, { account: undefined, row: { reason: { code, ...words } }, display: {}, windows: [], observed: NaN }, 0);
    assert.ok(block.includes(said), block);
    assert.match(block, /te-badge">\?/);
    assert.match(block, /data-primary data-act="subscriptions"/);
    assert.doesNotMatch(block, /data-act="retry"|Keychain|钥匙串/);

    const sent = [], panel = subscriptionPanel(message => sent.push(JSON.parse(message)));
    // The earlier key had been refused too: two keys to remove come first, and nothing offers to replace one.
    const tool = { id: 'zai', tool: 'zai', name: 'ZCode', plan: '', last: '', location: '', attached: true, status: 'failed',
      routes: ['local', 'key'], actions: ['key', 'paths'], reason: code, reasonLabel: said, reasonClass: 'user_must_act',
      keyRefused: true, keyUnconfirmed: true };
    assert.equal(validSubscriptions({ subscriptionTools: [tool] }), true);
    assert.equal(validSubscriptions({ subscriptionTools: [{ ...tool, keyUnconfirmed: 'yes' }] }), false);
    const { body } = panel.render({ subscriptionTools: [tool], subscriptionFocus: 'zai' }, locale);
    const [remove, replace] = key === 'en' ? ['Remove saved keys…', 'Replace or remove key…'] : ['移除已存密钥…', '更换或移除密钥…'];
    assert.ok(body.includes(said) && body.includes(remove), body);
    assert.ok(!body.includes(replace), body);
    panel.activate({ dataset: { subAction: 'key', subId: 'zai' } });
    assert.deepEqual(sent, [{ action: 'manage', key: 'zai', value: 'key' }], 'the step opens the native key sheet at once');
  });
}
