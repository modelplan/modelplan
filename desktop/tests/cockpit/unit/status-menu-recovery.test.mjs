// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync(new URL(
  '../../../native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/EngineDockMenuApplication.swift',
  import.meta.url), 'utf8');

test('the installed TE menu receives the recovery state independently of widget visibility (#3842)', () => {
  const render = source.slice(source.indexOf('func renderMenu()'), source.indexOf('func rangeTotalLine('));
  const te = render.slice(render.indexOf('return Self.teStatusMenu('), render.indexOf('let range = cockpitRange.value'));
  assert.match(te, /recovering: lifecyclePaused,/);
  assert.match(te, /retry: canRetry \? [^\n]*refreshRows\(\)[^\n]*: nil/);
  assert.match(render, /let canRetry = lifecyclePaused && dockPresentationGateOpen/);
  assert.match(render, /quotaBarShown: widgetShown/);
  assert.match(render, /let menuItems = statusMenuItems\([\s\S]*?canRetry: canRetry\)/);
  assert.match(render, /component.replace\(with: menuItems\)/);
  const builder = source.slice(source.indexOf('func teStatusMenu('), source.indexOf('func teUpdateMenuItem('));
  assert.match(builder, /if recovering \{[\s\S]*?EngineRowsText.waitingForFresh[\s\S]*?EngineRowsText.refresh.value\(language\), action: retry/);
});
