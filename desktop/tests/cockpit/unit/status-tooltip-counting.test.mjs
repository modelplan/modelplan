// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = name => readFileSync(new URL(
  '../../../native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/' + name + '.swift',
  import.meta.url), 'utf8');

test('status tooltip uses the selected share and its bilingual label (#4375)', () => {
  const provider = source('EngineDockContentProvider');
  const menu = source('EngineMenuBarTitle');
  const composition = source('EngineDockMenuComposition');
  assert.match(composition, /setLanguage\(preferences.language.rawValue, percentageMode: preferences.percentageMode\)/);
  assert.match(composition, /adapter.percentageMode != mode/);
  assert.match(composition, /adapter.percentageMode = mode\s+if refreshCurrentPresentation/);
  assert.match(provider, /input.showUsedPercent = percentageMode == .used/);
  for (const file of [provider, source('HostVerifiedWindowAdapter'), source('CommunityUnboundDockRows')]) {
    assert.match(file, /input\.showUsedPercent \? (?:card|\$0)\.usedMenuLine : (?:card|\$0)\.menuLine/);
  }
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
