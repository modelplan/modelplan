// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { capture as delivery } from '../fixture.mjs';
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

const src = '../../../cockpit/.tmp/compiled/src/';
const { deckModel } = await import(src + 'deck-model.js');
const { pageTitle, waitingTitle, backTitle, subscriptionKey } = await import(src + 'display/messages.js');
const { projectReminders, pendingReminder } = await import(src + 'display/reminders.js');
const { projectTape, tapeNoteText } = await import(src + 'display/tape.js');
const { dotText, modelKeyLabel, pointText, chartNames, chartLabel, comparisonReference, comparisonAnswer, chartTitle, comparisonCaptions, entryReference } = await import(src + 'display/model-text.js');
const now = new Date(2026, 10, 11, 11, 20).getTime();
const name = { en: 'Tool', zh: '工具' };

for (const locale of ['en', 'zh-CN']) {
  const en = locale === 'en';
  const local = text => en ? text.en : text.zh;
  const data = delivery();
  data.projection.rows[0].name = name;
  const deck = deckModel(data, now);
  const row = deck.quota(false, 'all').rows[0];

  test(locale + ' member labels, consent and navigation keep names literal and handle an empty scope', () => {
    assert.equal(pageTitle(locale, 1, row), en ? 'Usage · Tool' : '用量 · 工具');
    assert.equal(pageTitle(locale, 2), en ? 'Where · All' : '去向 · 全部');
    assert.equal(pageTitle(locale, 1, row, 'Custom'), en ? 'Usage · Custom' : '用量 · Custom');
    assert.equal(waitingTitle(locale, 3, local(name)), en ? 'Models · Tool waiting for consent' : '模型 · 工具 等你同意');
    assert.equal(backTitle(locale, 0, false, row), en ? 'Back to Quota · Tool' : '返回 额度 · 工具');
    assert.equal(backTitle(locale, 0, true), en ? 'Back to Alerts' : '返回 提醒');
    assert.deepEqual(subscriptionKey(locale, 0, row), { name: local(name), number: 1, label: '1 · ' + local(name) });
    assert.deepEqual(subscriptionKey(locale, 1), { name: '', number: 2, label: '2' });
    assert.equal(subscriptionKey(locale, 4, row).label, '1 · ' + local(name));
  });

  test(locale + ' reminders keep the stale cause, last successful read, tooltip and link boundary', () => {
    const item = { member: row.id, who: name, at: now, text: name };
    const stale = { ...item, kind: 'stale', settings: true, tip: name,
      failure: { name, code: 'keychain_temporarily_unavailable', lastSuccessfulAt: now } };
    const alerts = projectReminders([
      { ...item, kind: 'stale' }, stale,
      { ...item, quota: { window: { en: 'Week', zh: '每周' }, remaining: 0, resetMinutes: null, runOutMinutes: null } },
      { ...item, reserve: { name, count: 1, expiresAt: now + 3600000 } },
      { ...item, peak: { endsAt: null } },
      { ...item, at: undefined, text: { en: 'Unknown', zh: '未知。' } },
    ], [row], now, locale);
    assert.deepEqual(alerts.map(alert => alert.sentence), en ? [
      'Tool: The Keychain is temporarily unavailable; it will retry on its own', 'Tool weekly used up',
      'Tool: 1 spare reset · expires in 1h', 'Tool is now in peak', 'Unknown',
    ] : ['工具：钥匙串暂时不可用，稍后自动重试', '工具 周额已用完', '工具 可重置 1 次 · 1时后到期', '工具 正处于高峰', '未知']);
    const resetName = { en: 'Tool 2', zh: '工具 2' };
    const [reset] = projectReminders([{ ...item, text: resetName, resetName }], [row], now, locale);
    assert.equal(reset.explicitLink, true);
    assert.equal(reset.sentence.slice(reset.linkStart, reset.linkEnd), local(resetName));
    assert.equal(pendingReminder(locale, local(name)), en ? 'Tool · Waiting for consent' : '工具 · 等你同意');
    assert.equal(alerts[0].last, en ? 'Last successful read 11:20' : '上次成功 11:20');
    assert.equal(alerts[0].date.label, '11:20');
    assert.equal(alerts[0].tip, local(name));
    assert.equal(alerts[0].linkEnd, local(name).length);
    assert.equal(alerts[0].action, 'reminder-retry');
    assert.equal(alerts.at(-1).date, undefined);
    assert.equal(alerts.at(-1).linkEnd, 0);
    assert.deepEqual(deck.alerts([], now, 15, undefined, true, locale), []);
  });

  test(locale + ' tape labels distinguish retained and unread lanes and preserve the held reset note', () => {
    const stale = { ...row, stale: true, failed: true };
    const twin = { ...stale, id: 'other' };
    const show = (member, members = [member]) =>
      projectTape(deck.tape, [member], undefined, now, '7d', locale, local, undefined, { span: 604800000, members }).tracks[0];
    assert.equal(show(stale, [stale, twin]).label, local(name) + ' 1');
    assert.equal(show(stale).spoken, local(name));
    assert.equal(show({ ...stale, windows: [], account: undefined }).failure.tip, en ? "Tool · Can't read" : '工具 · 读不到');
    assert.equal(tapeNoteText(locale, { label: name, source: 'tapePublication' }, local),
      en ? 'Tool · Reset · publication' : '工具 · 重置 · 公告汇总');
    assert.deepEqual(projectTape(deck.tape, [], undefined, now, '7d', locale, local).tracks, []);
  });

  test(locale + ' model captions and chart accessibility text keep the preview and missing speed distinct', () => {
    const key = { model: { name: 'Model A', recommended: 'high', efforts: [{ effort: 'high' }] }, current: 'high', base: 'high' };
    assert.equal(modelKeyLabel(locale, key, 'high', 'H', true, 2), en ? 'Model A · High · Recommended' : 'Model A · 高 · 推荐档');
    assert.equal(dotText(locale, key, [key], true, 'low').accessibleLabel, en ? 'Preview Model A L · now H' : '预演 Model A L · 当前 H');
    assert.equal(dotText(locale, undefined, [], false, null).caption, en ? 'Model' : '模型');
    assert.equal(chartNames([key])(key.model.name), 'Model A');
    assert.equal(chartLabel(key, '★H'), 'Model A ★H');
    assert.equal(comparisonReference(locale, 'Model A', '★H', true),
      en ? 'vs Model A ★H (provisional) · compare only' : '比 Model A ★H（暂定） · 只是比较');
    assert.deepEqual(comparisonAnswer(locale, 'Model A', '★H', [0], ['+2%'], true, false), {
      full: 'Model A ★H', spoken: en ? 'Cheapest stronger · Model A ★H · Ability +2% · Used' : '更强里最便宜 · Model A ★H · 能力 +2% · 用过',
    });
    assert.equal(chartTitle(locale, 'ladder', key, 'low', { used: 1, unused: 2 }), en ?
      'Effort ladder · Model A · showing low · recommended high · 1 used · 2 unused shown' :
      '档位对比图 · Model A · 显示 low · 推荐 high · 用过 1 个 · 图上另有 2 个没用过的');
    assert.equal(entryReference(locale, 'Model A', '★H').spoken, en ? 'vs Model A ★H' : '比 Model A ★H');
    assert.deepEqual(comparisonCaptions(locale, 'high', true, false), en ?
      ['vs ★H · coding score', 'vs ★H · API $/task', 'vs ★H · by time/task'] :
      ['比 ★H · 编程任务得分', '比 ★H · 每任务 API 价', '比 ★H · 每个任务耗时']);
    const point = pointText(locale, key, { ability: 80, cost: 2, label: 'High', speed: null }, 1);
    assert.equal(point.detail, 'Model A · High · 80 · ×2.0');
    assert.equal(point.open, en ? 'Model A · High · 80 · ×2.0 · no speed' : 'Model A · High · 80 · ×2.0 · 无速度');
    assert.equal(point.description, en ? 'Model A · Ability ↑ 80 · Cost → ×2.0 · Speed ↗ no speed' : 'Model A · 能力 ↑ 80 · 成本 → ×2.0 · 速度 ↗ 无速度');
    assert.equal(point.flat('', false, true), en ? 'Model A · Ability ↑ 80 · Cost → ×2.0 · Speed ↗ —' : 'Model A · 能力 ↑ 80 · 成本 → ×2.0 · 速度 ↗ —');
  });
}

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
