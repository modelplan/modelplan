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
const { projectFailure } = await import('../../../cockpit/.tmp/compiled/src/display/quota-failure.js');
const { unread } = await import('../../../cockpit/.tmp/compiled/src/skins/te/overlays/empty.js');
const { validSubscriptions } = await import('../../../cockpit/.tmp/compiled/src/skins/te/subscriptions.js');
const { firstRunPanel } = await import('../../../cockpit/.tmp/compiled/src/skins/te/first-run.js');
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

// #4291: a possible older saved key. The engine's own rows (saved-key-scenes.json) give the words.
const waiting = JSON.parse(readFileSync(new URL('../../shared/saved-key-scenes.json', import.meta.url), 'utf8')).scenes;
for (const [key, locale] of locales) {
  test(`a waiting saved key without a recovery action leads to Subscriptions (${locale})`, () => {
    const c = { appearance: { locale, teCanUpdate: false }, text: name => name, local: text => text[key] };
    for (const { id, reason } of waiting['waits-no-variable'].rows) {
      const selected = { row: { id, reason }, display: {}, windows: [], observed: NaN };
      const failure = projectFailure(c, selected, 0);
      assert.equal(failure.label, reason.text[key]);
      assert.equal(failure.asks, true);
      assert.equal(failure.action, 'subscriptions');
    }
  });

  test(`a waiting saved key: the quota block leads to native Subscriptions (${locale})`, () => {
    const c = { appearance: { locale, teCanUpdate: false }, text: name => name, local: text => text[key] };
    const row = waiting['read-before'].rows.find(entry => entry.id === 'opencodego');
    const block = unread(c, { account: undefined, row, display: {}, windows: [], observed: NaN }, 0);
    assert.ok(block.includes(row.reason.text[key]) && block.includes(row.nextStep.text[key]), block);
    assert.match(block, /data-primary data-act="subscriptions"/);
    assert.doesNotMatch(block, /data-act="retry"/);

    const rows = waiting['waits-no-variable'].rows;
    assert.deepEqual(rows.map(entry => entry.id).sort(), ['deepseek', 'opencodego', 'zai']);
    for (const entry of rows) {
      const tool = { id: entry.id, tool: entry.id, name: entry.name.en, plan: '', last: '', location: '', attached: true, status: 'failed',
        routes: ['key'], actions: ['key', 'key-consent', 'paths'], reason: entry.reason.code, reasonLabel: entry.reason.text[key],
        reasonStep: entry.nextStep.text[key], reasonClass: entry.reason.class };
      assert.equal(validSubscriptions({ subscriptionTools: [tool] }), true);
      assert.equal(tool.reason, 'saved_key_waits');
      assert.ok(tool.reasonLabel && tool.reasonStep);
      assert.equal(validSubscriptions({ subscriptionTools: [tool], subscriptionPending: { id: entry.id, action: 'key-consent' } }), true);
    }
  });
}

for (const [key, locale] of locales) {
  test(`an unusable entry with permission shows the failure on first run (${locale})`, () => {
    const { reason } = waiting['unusable-entry'].rows.find(row => row.id === 'opencodego');
    const tool = { id: 'opencodego', tool: 'opencodego', name: 'OpenCode Go', plan: '', last: '', location: '',
      attached: true, status: 'failed', quotaConsent: 'allowed', routes: ['key'], actions: ['key', 'paths'],
      reason: reason.code, reasonLabel: reason.text[key], keyRefused: true };
    const list = firstRunPanel(() => {}).render({ subscriptionTools: [tool], firstRunEngine: 'ready' }, locale);
    assert.ok(list.includes(reason.text[key]), list);
    assert.doesNotMatch(list, /Waiting for consent|等你同意|data-first-action="ask"/);
  });

  test(`a waiting saved key on the first run: only found sign-ins count in the heading (${locale})`, () => {
    const place = key === 'en' ? 'A key saved earlier in ModelPlan, if there is one' : '以前在 ModelPlan 里保存的密钥（如有）';
    const tool = { id: 'opencodego', tool: 'opencodego', name: 'OpenCode Go', plan: '', last: '', location: '', localLocation: place,
      attached: true, status: 'waiting', quotaConsent: 'ask', routes: ['local', 'key'], actions: ['allow'], reason: 'saved_key_waits' };
    const render = subscriptionTools => firstRunPanel(() => {}).render({ subscriptionTools, firstRunEngine: 'ready' }, locale);
    const heading = page => page.match(/<div class="te-first-foot"><h2>([^<]+)<\/h2>/)[1];
    const waits = key === 'en' ? 'Waiting for consent' : '等你同意';
    const list = render([tool]);
    assert.ok(list.includes(place), list);
    assert.ok(list.includes(`<small>${waits}</small>`), list);
    assert.doesNotMatch(list, /Sign-in found|找到登录/);
    assert.match(list, /data-primary data-first-action="ask" data-first-id="opencodego"/);
    assert.equal(heading(list), waits);

    const keys = waiting['waits-no-variable'].rows.map(row => ({
      ...tool, id: row.id, tool: row.id, name: row.name.en, reason: row.reason.code,
    }));
    assert.equal(heading(render(keys)), waits);
    assert.equal(heading(render([{ ...tool, actions: [] }])), waits);
    const signIns = ['cursor', 'grok'].map(id => ({
      ...tool, id, tool: id, name: id, localLocation: '', routes: ['local'], reason: undefined,
    }));
    const one = key === 'en' ? 'Found 1 sign-in; we ask before reading it' : '找到 1 个订阅的登录，读之前先问你';
    const two = key === 'en' ? 'Found 2 sign-ins; we ask about each one before reading' : '找到 2 个订阅的登录，读之前先逐个问你';
    assert.equal(heading(render([...keys, signIns[0]])), one);
    assert.equal(heading(render([tool, ...signIns])), two);
    assert.equal(heading(render(signIns)), two);
    assert.equal(heading(render([{ ...tool, status: 'signed-out', actions: [] }])),
      key === 'en' ? 'No quota to show' : '没有额度可以显示');

    const { reason, ...found } = tool;
    assert.match(render([found]), /Sign-in found|找到登录/);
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
