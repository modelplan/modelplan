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
  assert.match(te, /failure: menuFailure/);
  const lifecycle = source.slice(source.indexOf('func applyLifecycle('), source.indexOf('func setActivityPaused('));
  assert.match(lifecycle, /else if previous.presentation != current.presentation, current.osGateOpen \{\s*(?:\/\/[^\n]*\n\s*)?renderMenu\(\)/);
});

test('the TE menu shows the existing bilingual reason for each failed attempt (#3842)', () => {
  const words = readFileSync(new URL(
    '../../../native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/EngineRowsText.swift',
    import.meta.url), 'utf8');
  const strings = Object.fromEntries([...words.matchAll(/static let (\w+) = SettingsText\("([^"]+)", "([^"]+)"\)/g)]
    .map(([, name, en, zh]) => [name, [en, zh]]));
  const reasons = Object.fromEntries([...words.matchAll(/case \.(\w+Unavailable): return \.init\("([^"]+)", "([^"]+)"\)/g)]
    .map(([, reason, en, zh]) => [reason, [en, zh]]));
  assert.match(source, /guard let state = lifecycleState, case \.unavailable = state.presentation else \{ return nil \}\s*return EngineRowsText.suspended\(state.reason\)/);
  const choice = source.match(/if recovering \{\s*let message = (.+)/)[1];
  const select = new Function('failure', 'retry', 'EngineRowsText', 'nil', 'return ' + choice);
  assert.deepEqual(select(null, null, strings, null), ['Readings paused', '读数已暂停']);
  assert.deepEqual(select(null, true, strings, null), ['Waiting for current readings. Refresh to retry.', '等待读数更新，可刷新重试。']);
  assert.deepEqual(select(reasons.engineUnavailable, true, strings, null), ['Reading is not running', '后台读取没有运行']);
  assert.deepEqual(select(reasons.consentUnavailable, true, strings, null), ['Could not check reading permissions', '无法确认读取权限']);
  assert.deepEqual(select(reasons.rowsUnavailable, true, strings, null), ['Could not load readings', '无法载入读数']);
  assert.deepEqual(strings.refresh, ['Refresh', '刷新']);
});
