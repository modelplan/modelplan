// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const cards = JSON.parse(readFileSync(new URL(
  '../../../../schema/app-cli/surfaces/scenes/hoverCards.json', import.meta.url), 'utf8'));

const source = name => readFileSync(new URL(
  '../../../native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/' + name + '.swift',
  import.meta.url), 'utf8');

test('a measured wallet replaces the balance-only reason in both languages (#4370)', () => {
  const provider = source('EngineDockContentProvider');
  const host = source('HostVerifiedWindowAdapter');
  assert.match(provider, /left\.basis == \.observedBaseline, let baseline = credits\.baseline/);
  assert.match(provider, /input\.balanceReadout = Self\.apiMoneyText\(credits, balance, english: english\)/);
  assert.match(provider, /input\.startingBalanceText = Self\.apiMoneyText\(credits, baseline, english: english\)/);
  assert.match(host, /input\.startingBalanceText == wallet\.startingBalance/);
  assert.match(host, /DockInstrumentProjection\.admittedRemaining\(ring, in: input, now: now\) == Double\(wallet\.percent\)/);
  assert.match(host, /input\.showUsedPercent \? wallet\.used : wallet\.remaining/);
  const measured = cards['wallet-cny-2000'].walletMenu;
  assert.equal(measured.startingBalance, '¥2000.00');
  assert.equal(measured.percent, 62);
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
      const line = used ? measured.used : measured.remaining;
      assert.equal(line[locale === 'en' ? 'en' : 'zh'], 'DeepSeek API · ' + expected);
      assert.equal(messages[locale].replace('{balance}', '¥1234.50').replace('{percent}', percent)
        .replace('{amount}', '¥2000.00'), expected);
    }
  }
});

test('a wallet without a starting balance keeps the amount and engine reason (#4370)', () => {
  const wallet = JSON.parse(readFileSync(new URL(
    '../../shared/surface-figures.generated.json', import.meta.url), 'utf8')).cases.find(entry => entry.id === 'wallet-cny');
  const card = wallet.surfaces.remaining.widget.rows[0].card;
  assert.equal(card.walletMenu, undefined);
  assert.deepEqual(card.usedMenuLine, card.menuLine);
  for (const lang of ['en', 'zh']) {
    assert.equal(card.menuLine[lang], 'DeepSeek API · ¥1234.50 · ' + wallet.projection.rows[0].reason.text[lang]);
    assert.equal(cards['wallet-cny-2000'].menuLine[lang], card.menuLine[lang]);
  }
});

test('status tooltip uses the selected share and its bilingual label (#4375)', () => {
  const provider = source('EngineDockContentProvider');
  const menu = source('EngineMenuBarTitle');
  const composition = source('EngineDockMenuComposition');
  assert.match(composition, /setLanguage\(preferences.language.rawValue, percentageMode: preferences.percentageMode\)/);
  assert.match(composition, /adapter.percentageMode != mode/);
  assert.match(composition, /adapter.percentageMode = mode\s+if refreshCurrentPresentation/);
  assert.match(provider, /input.showUsedPercent = percentageMode == .used/);
  const host = source('HostVerifiedWindowAdapter');
  for (const file of [provider, host]) {
    assert.match(file, /card\.menuText\(for: input, now: (?:context\.)?now\)/);
  }
  assert.match(host, /input\.showUsedPercent \? usedMenuLine : menuLine/);
  assert.match(source('CommunityUnboundDockRows'), /input\.showUsedPercent \? \$0\.usedMenuLine : \$0\.menuLine/);
  assert.doesNotMatch(menu, /func menuLine\(|func menuPercentage\(/);
});

test('held tooltip reads the current counting mode on each bounded projection (#4375)', () => {
  const composition = source('EngineDockMenuComposition');
  const cache = source('HostPairedProjection');
  const held = source('HostHeldContent');
  assert.match(composition, /admittedCache\.heldShowUsedPercent = \{ \[weak self\] in self\?\.adapter\.percentageMode == \.used \}/);
  assert.match(cache, /HostHeldContent\.make\(value, now: now, showUsedPercent: heldShowUsedPercent\?\(\)\)/);
  assert.match(held, /var next = bounded\(source, now: now\)\s+next\.input\.showUsedPercent = showUsedPercent \?\? source\.showUsedPercent/);
  assert.match(held, /next\.heldMenuLine = row\.heldMenuLine/);
  assert.match(held, /next\.heldUsedMenuLine = row\.heldUsedMenuLine/);
  assert.match(held, /input\.showUsedPercent \? row\.heldUsedMenuLine : row\.heldMenuLine/);
});
