// SPDX-License-Identifier: MIT
// #2986: a key the user saved and the provider refused has one reason and one step in the Deck: the quota block reads the
// shared case desktop/tests/shared/reader-causes.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { causeWords } from '../quota-display-fixture.mjs';

linkCompiledStudy();
globalThis.document ??= { createElement: () => ({ getContext: () => null }), documentElement: {} };
const { unread } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/empty.js');
const { validSubscriptions } = await import('../../../cockpit/.tmp/compiled/src/skins/te/subscriptions.js');
const fixture = JSON.parse(readFileSync(new URL('../../shared/reader-causes.json', import.meta.url), 'utf8'));
const cases = fixture.cases.filter(entry => entry.provider.credential === 'pasted_key');
const locales = [['en', 'en'], ['zh', 'zh-CN']];

test('the host\u2019s word on where pasted keys are kept is checked', () => {
  const tool = { id: 'a', name: 'A', plan: '', last: '', location: '', attached: false, detected: true,
    status: 'waiting', routes: ['key'], actions: ['key'] };
  for (const savesInKeychain of [true, false, undefined]) {
    assert.equal(validSubscriptions({ subscriptionTools: [{ ...tool, savedInKeychain: savesInKeychain }], savesInKeychain }), true);
  }
  assert.equal(validSubscriptions({ savesInKeychain: 'false' }), false);
  assert.equal(validSubscriptions({ subscriptionTools: [{ ...tool, savedInKeychain: 'false' }] }), false);
});

test('the shared fixture covers both refusals of a saved key', () => {
  assert.deepEqual(cases.map(entry => entry.provider.errorCode), ['http_401', 'http_403']);
  assert.equal(new Set(cases.map(entry => entry.rowCode + JSON.stringify([entry.settings, entry.card]))).size, 1);
});

for (const entry of cases) for (const [key, locale] of locales) {
  test(`${entry.provider.errorCode} on a saved key: quota block (${locale})`, () => {
    const c = { appearance: { locale, teCanUpdate: false }, text: name => name, local: text => text[key] };
    const selected = { account: undefined, row: { reason: { code: entry.rowCode, ...causeWords('zai', entry.rowCode) } }, display: {}, windows: [], observed: NaN };
    const block = unread(c, selected, 0);
    // The engine's words are a part of a sentence; the block's heading begins with a capital.
    const heading = entry.cause[key].replace(/^[a-z]/, letter => letter.toUpperCase());
    assert.ok(block.includes(heading), block);
    assert.match(block, /data-primary data-act="subscriptions"/);
    assert.doesNotMatch(block, /data-act="retry"/);

    const tool = { id: 'zai', tool: 'zai', name: 'ZCode', plan: '', last: '', location: '', attached: true, status: 'failed',
      routes: ['local', 'key'], actions: ['key', 'paths'], reason: entry.rowCode, reasonLabel: entry.settings.reason[key], keyRefused: true };
    assert.equal(validSubscriptions({ subscriptionTools: [tool] }), true);
    assert.equal(validSubscriptions({ subscriptionTools: [{ ...tool, keyRefused: 'yes' }] }), false);
  });
}

for (const [key, locale] of locales) {
  test(`a key save that was not confirmed: quota block (${locale})`, () => {
    const code = 'key_save_unconfirmed', words = causeWords('zai', code), said = words.text[key];
    const c = { appearance: { locale, teCanUpdate: false }, text: name => name, local: text => text[key] };
    const block = unread(c, { account: undefined, row: { reason: { code, ...words } }, display: {}, windows: [], observed: NaN }, 0);
    assert.ok(block.includes(said), block);
    assert.match(block, /te-badge">\?/);
    assert.match(block, /data-primary data-act="subscriptions"/);
    assert.doesNotMatch(block, /data-act="retry"|Keychain|钥匙串/);

    const tool = { id: 'zai', tool: 'zai', name: 'ZCode', plan: '', last: '', location: '', attached: true, status: 'failed',
      routes: ['local', 'key'], actions: ['key', 'paths'], reason: code, reasonLabel: said, reasonClass: 'user_must_act',
      keyRefused: true, keyUnconfirmed: true };
    assert.equal(validSubscriptions({ subscriptionTools: [tool] }), true);
    assert.equal(validSubscriptions({ subscriptionTools: [{ ...tool, keyUnconfirmed: 'yes' }] }), false);
  });
}
