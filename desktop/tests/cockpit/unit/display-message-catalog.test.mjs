// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { definitions, displayMessages } from '../../../cockpit/.tmp/compiled/generated/wire.js';
import { resolveMessage, summaryText } from '../../../cockpit/.tmp/compiled/src/display/messages.js';
import { conforms } from '../../../cockpit/.tmp/compiled/src/schema.js';

const capture = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/WireDisplayMessage.json', import.meta.url)));

test('the catalog covers every Go key with matching named parameters in both languages', () => {
  const keys = definitions.DisplayMessage.properties.key.enum;
  assert.deepEqual(Object.keys(displayMessages).sort(), [...keys].sort());
  const params = template => [...template.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const key of keys) {
    const { en, zh } = displayMessages[key];
    assert.deepEqual(params(en), params(zh), key);
    const args = Object.fromEntries(params(en).map(slot => [slot, capture.args[slot]]));
    assert.ok(conforms({ key, args }, definitions.DisplayMessage, definitions), key);
    assert.ok(resolveMessage({ key, args }), key);
    for (const slot of params(en)) {
      assert.equal(resolveMessage({ key, args: { ...args, [slot]: undefined } }), undefined, key);
    }
  }
});

test('Go label arguments stay literal and a missing or mismatched domain message keeps the delivered text', () => {
  assert.deepEqual(resolveMessage(capture), { en: 'Tool A, Tool B: Sign in', zh: '工具 A、工具 B：登录' });
  const tools = { en: '{action} $&', zh: '工具' };
  assert.deepEqual(resolveMessage({ ...capture, args: { ...capture.args, tools } }), { en: '{action} $&: Sign in', zh: '工具：登录' });
  const text = { en: 'Reading is off', zh: '读取已关闭' };
  const data = { projection: { rowsSummary: { text } } };
  assert.equal(summaryText(data), text);
  assert.equal(summaryText({ ...data, summaryMessage: capture }), text);
  assert.deepEqual(summaryText({ ...data, summaryMessage: { key: 'summary.readersOff', args: {} } }), text);
});
