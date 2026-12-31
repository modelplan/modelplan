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
  // The engine words each line; every path to the tooltip counts the share again in the host.
  assert.match(provider, /EngineMenuBarTitle\.menuLine\(text\(card\.menuLine\), input: input, window: card\.mainWindowId\)/);
  for (const host of ['HostVerifiedWindowAdapter', 'HostHeldContent']) {
    assert.match(source(host), /EngineMenuBarTitle\.menuLine\(line, input: input, window: /);
  }
  assert.match(menu, /parts\[index\] = menuPercentage\(remaining: exact \?\? Double\(left\), input: input\)/);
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
  assert.match(held, /next\.heldMenuLine = row\.heldMenuLine\s+next\.heldMenuWindowID = row\.heldMenuWindowID/);
  assert.match(held, /EngineMenuBarTitle\.menuLine\(line, input: input, window: main\)/);
});
