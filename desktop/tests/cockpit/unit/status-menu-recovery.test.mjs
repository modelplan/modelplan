// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const source = readFileSync(new URL(
  '../../../native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/EngineDockMenuApplication.swift',
  import.meta.url), 'utf8');

test('the installed TE menu receives the recovery state independently of widget visibility (#3842)', () => {
  const render = source.slice(source.indexOf('func renderMenu()'), source.indexOf('func applyMenuNotice('));
  const te = render.slice(render.indexOf('func statusMenuItems('));
  assert.match(te, /SurfaceMenu\.status\(hasUpdate: update != nil, quotaBarOn: widgetShown,\s*recovery: lifecyclePaused \? recovery : nil, problem: problem\)/);
  assert.match(te, /if canRetry \{ actions\[\.refresh\] = [^\n]*refreshRows\(\)/);
  assert.match(render, /let canRetry = lifecyclePaused && dockPresentationGateOpen/);
  assert.match(render, /checked: \[\.showQuotaBar: widgetShown\]/);
  assert.match(render, /let menuItems = statusMenuItems\([\s\S]*?canRetry: canRetry\)/);
  assert.match(render, /let normalDetail = feedback \?\?/);
  assert.match(render, /statusMenuItems\(language: language, recovery: recovery, canRetry: canRetry\)/);
  assert.doesNotMatch(te, /feedback: String\?|let feedback\b|title: feedback\b/);
  assert.match(render, /component.replace\(with: menuItems\)/);
  const builder = readFileSync(new URL(
    '../../../native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/SurfaceMenu.swift',
    import.meta.url), 'utf8');
  assert.match(builder, /if hasUpdate \{ rows \+= \[\.update, \.separator\] \}\s*if recovery != nil \{ rows \+= \[\.recovery, \.refresh, \.separator\] \}/);
  assert.match(te, /diagnosticMenuItem\(language: language, admitted: admitted, history: providerReadHistory,\s*onlyWithAnswer: usesTEMenuBar, unavailable: unavailableMemberRefreshes,\s*openDiagnostics: openDiagnostics\)/);
  assert.match(builder, /recovery == nil && problem != nil \? \[\.problem\] : \[\]/);
  assert.match(builder, /if key == \.problem, case \.status\(_, _, _, let problem\?\) = self \{ return problem \}/);
  assert.match(builder, /case \.refresh: return EngineRowsText.refresh/);
  assert.match(builder, /if key == \.recovery,[^\n]*\s*return \.init\(title: recovery\?\.value\(language\)\)/);
  assert.match(builder, /action: actions\[key\]/);
  assert.match(render, /let recovery = menuFailure \?\? \(canRetry \? EngineRowsText.waitingForFresh : EngineRowsText.paused\)/);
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
  const choice = source.match(/let recovery = (menuFailure .+)/)[1];
  const select = new Function('menuFailure', 'canRetry', 'EngineRowsText', 'nil', 'return ' + choice);
  assert.deepEqual(select(null, null, strings, null), ['Readings paused', '读数已暂停']);
  assert.deepEqual(select(null, true, strings, null), ['Waiting for current readings. Refresh to retry.', '等待读数更新，可刷新重试。']);
  assert.deepEqual(select(reasons.engineUnavailable, true, strings, null), ['Reading is not running', '后台读取没有运行']);
  assert.deepEqual(select(reasons.consentUnavailable, true, strings, null), ['Could not check reading permissions', '无法确认读取权限']);
  assert.deepEqual(select(reasons.rowsUnavailable, true, strings, null), ['Could not load readings', '无法载入读数']);
  assert.deepEqual(strings.refresh, ['Refresh', '刷新']);
});
