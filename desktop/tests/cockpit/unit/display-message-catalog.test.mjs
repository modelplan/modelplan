// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { sentence } from '../../../cockpit/.tmp/compiled/generated/catalogue.js';
import { definitions, displayMessages } from '../../../cockpit/.tmp/compiled/generated/wire.js';
import { resolveMessage, summarySentence, summaryText } from '../../../cockpit/.tmp/compiled/src/display/messages.js';
import { conforms } from '../../../cockpit/.tmp/compiled/src/schema.js';

linkCompiledStudy();
const { conclusions } = await import('../quota-page-fixture.mjs');
const { readersOffMessage } = await import('../../../cockpit/.tmp/compiled/src/display/quota-conclusion.js');
const { pagesFor } = await import('../../../cockpit/.tmp/compiled/src/display/pages.js');

const capture = JSON.parse(readFileSync(new URL('../../../../schema/app-cli/captures/WireDisplayMessage.json', import.meta.url)));

test('the catalog covers every Go key with matching named parameters in both languages', () => {
  const keys = definitions.DisplayMessage.properties.key.enum;
  const catalogued = keys.filter(key => sentence('en', key));
  assert.deepEqual([...Object.keys(displayMessages), ...catalogued].sort(), [...keys].sort());
  const params = template => [...template.matchAll(/\{(\w+)\}/g)].map(match => match[1]).sort();
  for (const key of Object.keys(displayMessages)) {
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

const delivered = { en: 'Reader access is off', zh: '读取功能已关闭' };
function projectedMessage(page) {
  const text = readersOffMessage(page, pagesFor(page.model));
  // The catalogue accepts regional and unknown locales. The Deck itself ships two locales.
  if (!['en', 'zh-CN'].includes(page.appearance.locale)) return text;
  const html = conclusions({ ...page, models: [], scope: 'all', detected: [] }, undefined, [], 0, false);
  if (text) assert.ok(html.startsWith('<h2>' + text + '</h2>'), html);
  else assert.equal(html, '');
  return text;
}
const readersOff = (summaryMessage, locale) => projectedMessage({
  rows: [], appearance: { locale }, local: text => text[locale === 'zh-CN' ? 'zh' : 'en'],
  model: { data: { projection: { rows: [], rowsSummary: { state: 'readers_off', text: delivered } }, subscriptions: [],
    ...(summaryMessage && { summaryMessage }) } },
});

test('the Deck takes the words of a catalogue key from the catalogue, in the locale, its base language, else English', () => {
  const message = { key: 'summary.readersOff', args: {} };
  for (const [locale, text] of [['en', 'Reading is off'], ['en-GB', 'Reading is off'], ['zh-CN', '读取已关闭'], ['fr-CA', 'Reading is off']]) {
    assert.equal(readersOff(message, locale), text);
  }
});

test('an engine without the key, or with a key newer than the page, still puts its delivered sentence on the Deck', () => {
  for (const message of [undefined, { key: 'summary.new', args: {} }]) {
    assert.equal(summarySentence({ summaryMessage: message }, 'en'), undefined);
    assert.equal(readersOff(message, 'en'), delivered.en);
    assert.equal(readersOff(message, 'zh-CN'), delivered.zh);
  }
});

test('when only the host knows that reading is off, the Deck says the same sentence', () => {
  const page = { rows: [], appearance: { locale: 'zh-CN' }, model: undefined, readersOff: true };
  assert.equal(projectedMessage(page), '读取已关闭');
  assert.equal(projectedMessage({ ...page, readersOff: false }), undefined);
});
