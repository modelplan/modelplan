// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = name => readFileSync(new URL(
  '../../../native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/' + name + '.swift',
  import.meta.url), 'utf8');

test('a measured wallet replaces the balance-only reason in both languages (#4370)', () => {
  const provider = source('EngineDockContentProvider');
  const menu = source('EngineMenuBarTitle');
  assert.match(provider, /left\.basis == \.observedBaseline, let baseline = credits\.baseline/);
  assert.match(provider, /input\.balanceReadout = Self\.apiMoneyText\(credits, balance, english: english\)/);
  assert.match(provider, /input\.startingBalanceText = Self\.apiMoneyText\(credits, baseline, english: english\)/);
  assert.match(provider, /cause\.code == RowsCode\.usageNotReported\.rawValue, input\.startingBalanceText != nil/);
  assert.match(menu, /let shown = percentage\(remaining: remaining, used: input\.showUsedPercent\)\s+if let balance = input\.balanceReadout, let amount = input\.startingBalanceText/);
  assert.match(menu, /let locale = input\.englishLabels \? "en" : "zh-CN"\s+let detail = input\.showUsedPercent\s+\? WireCatalogue\.sentence\("wallet\.startingBalanceUsed", locale: locale,\s+params: \["balance": balance, "percent": shown, "amount": amount\]\)\s+: WireCatalogue\.sentence\("wallet\.startingBalance", locale: locale,\s+params: \["balance": balance, "percent": shown, "amount": amount\]\)/);
  assert.match(menu, /: WireCatalogue\.sentence\("wallet\.startingBalance",[^\n]+\n[^\n]+\n\s+if let detail \{ return detail \}/);
  const wallet = JSON.parse(readFileSync(new URL(
    '../../shared/surface-figures.generated.json', import.meta.url), 'utf8')).cases.find(entry => entry.id === 'wallet-cny');
  const remaining = wallet.projection.rows[0].accounts[0].credits.balance / 2000 * 100;
  for (const [used, key, en, zh] of [
    [false, 'wallet.startingBalance', '¥1234.50 · 62% of the starting balance ¥2000.00 left', '¥1234.50 · 剩余起始余额 ¥2000.00 的 62%'],
    [true, 'wallet.startingBalanceUsed', '¥1234.50 · 38% of the starting balance ¥2000.00 used', '¥1234.50 · 已用起始余额 ¥2000.00 的 38%'],
  ]) {
    const messages = JSON.parse(readFileSync(new URL(
      '../../../../clients/swift/ModelPlanWire/Sources/ModelPlanWire/messages/wallet/' + key + '.json',
      import.meta.url), 'utf8'));
    const percent = Math.round(used ? 100 - remaining : remaining) + '%';
    for (const [locale, expected] of [['en', en], ['zh-CN', zh]]) {
      assert.equal(messages[locale].replace('{balance}', '¥1234.50').replace('{percent}', percent)
        .replace('{amount}', '¥2000.00'), expected);
    }
  }
});

test('a wallet without a starting balance keeps the amount and engine reason (#4370)', () => {
  const provider = source('EngineDockContentProvider');
  assert.match(provider, /input\.startingBalanceText != nil \{ return "" \}\s+return cause\.reason\.value\(language\)/);
  assert.match(provider, /input\.balanceReadout\.map \{ " · " \+ \$0 \}/);
});

test('status tooltip uses the selected share and its bilingual label (#4375)', () => {
  const provider = source('EngineDockContentProvider');
  const menu = source('EngineMenuBarTitle');
  const composition = source('EngineDockMenuComposition');
  assert.match(composition, /setLanguage\(preferences.language.rawValue, percentageMode: preferences.percentageMode\)/);
  assert.match(composition, /adapter.percentageMode != mode/);
  assert.match(composition, /adapter.percentageMode = mode\s+if refreshCurrentPresentation/);
  assert.match(provider, /input.showUsedPercent = percentageMode == .used/);
  assert.match(provider, /" · " \+ EngineMenuBarTitle\.menuPercentage\(remaining: remaining, input: input\)/);
  for (const host of ['HostVerifiedWindowAdapter', 'HostHeldContent']) {
    assert.match(source(host), /EngineMenuBarTitle\.menuReadout\(reading, input: input\)/);
  }
  assert.match(menu, /guard let remaining = reading\.remainingPercent else \{ return reading\.readout \}/);
  assert.match(menu, /return menuPercentage\(remaining: remaining, input: input\)/);
  assert.match(menu, /menuBasis\(used: input\.showUsedPercent, english: input\.englishLabels\)/);
  assert.match(menu, /percentage\(remaining: remaining, used: input\.showUsedPercent\)/);
  assert.match(menu, /return "\\\(basis\) \\\(shown\)"/);
  assert.match(menu, /return "\\\(Int\(shown\.rounded\(\)\)\)%"/);
  const basis = menu.match(/static func menuBasis[^\n]+\n\s*(used \? .+)/)[1];
  const share = menu.match(/let shown = (used \? .+)/)[1];
  const label = new Function('used', 'english', 'return ' + basis);
  const percent = new Function('used', 'remaining', 'return Math.round(' + share + ')');
  assert.equal(percent(true, 42.5), 58);
  assert.equal(percent(false, 42.5), 43);
  for (const [used, english, expected] of [
    [true, true, 'Used 57%'], [false, true, 'Remaining 43%'],
    [true, false, '已用 57%'], [false, false, '剩余 43%'],
  ]) {
    assert.equal(label(used, english) + ' ' + percent(used, 43) + '%', expected);
  }
});

test('held tooltip reads the current counting mode on each bounded projection (#4375)', () => {
  const composition = source('EngineDockMenuComposition');
  const cache = source('HostPairedProjection');
  const held = source('HostHeldContent');
  assert.match(composition, /admittedCache\.heldShowUsedPercent = \{ \[weak self\] in self\?\.adapter\.percentageMode == \.used \}/);
  assert.match(cache, /HostHeldContent\.make\(value, now: now, showUsedPercent: heldShowUsedPercent\?\(\)\)/);
  assert.match(held, /var next = bounded\(source, now: now\)\s+next\.input\.showUsedPercent = showUsedPercent \?\? source\.showUsedPercent/);
  assert.match(held, /EngineMenuBarTitle\.menuReadout\(reading, input: input\)/);
});
