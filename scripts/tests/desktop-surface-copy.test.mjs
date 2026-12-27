import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Only terms that are wrong on every surface belong here. The state tables
// and the individual copy tests own wording that depends on context or space.
const forbidden = [
  /额度仪表|操控台|悬窗|额度挂件|发射场|注意灯|告警激活|主告警/,
  /今日|预估|会话速率|重置卡|重置于|重置未知|(?<!官方)预告/,
  /\b(?:Quota Widget|Window shutter|Master caution|Alert active|reset card)\b/i,
];

const roots = [
  'desktop/cockpit/src', 'desktop/cockpit/web', 'desktop/cockpit/shared/runtime/strings',
  'desktop/cockpit/study/rocket-r1/strings', 'desktop/native',
  'cli/internal/surfaces', 'cli/internal/rows', 'desktop/tests/shared/states',
];

function copyFiles() {
  const sources = execFileSync('git', ['ls-files', '-z', '--', ...roots], { encoding: 'utf8' });
  return sources.split('\0').filter(file => {
    if (file.startsWith('desktop/tests/shared/states/')) return file.endsWith('.json');
    if (file.startsWith('cli/')) return file.endsWith('.go') && !file.endsWith('_test.go');
    if (/\/(Tests|LogicChecks|InstrumentProof|ContractChecks|verification|tools)\//.test(file)) return false;
    return /\.(swift|ts|js|html|strings)$/.test(file);
  });
}

function* copy(file, source) {
  if (file.endsWith('.json')) {
    for (const row of JSON.parse(source)) {
      for (const [key, text] of Object.entries(row)) {
        if (/(^|_)(zh|en)$/.test(key)) yield [row.id + '.' + key, text];
      }
    }
    return;
  }
  // Keep quoted text intact, including URLs, while skipping comments. Preserve
  // line numbers for diagnostics on multiline comments and template literals.
  const tokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g;
  const code = source.replace(tokens, token => {
    if (token.startsWith('/') || token.startsWith('<!--')) return token.replace(/[^\n]/g, '');
    return token;
  });
  for (const [index, line] of code.split('\n').entries()) yield [index + 1, line];
}

function checkCopy(file, source) {
  const findings = [];
  for (const [location, text] of copy(file, source)) {
    for (const pattern of forbidden) {
      const match = text.match(pattern);
      if (match) findings.push(`${file}:${location}: ${match[0]}`);
    }
  }
  assert.deepEqual(findings, [], findings.join('\n'));
}

test('#3497 the same rule rejects retired wording on every surface and accepts the correction', () => {
  const cases = [
    ['desktop/cockpit/shared/runtime/strings/host.js', 'const label = "今日"; // 今日'],
    ['desktop/cockpit/study/rocket-r1/strings/engine.js', 'const label = "今日";'],
    ['desktop/cockpit/src/strings/te/usage.ts', 'const label = "今日";'],
    ['desktop/cockpit/web/index.html', '<span>今日</span><!-- 今日 -->'],
    ['desktop/native/Labels.swift', 'let label = "今日" // 今日'],
    ['cli/internal/surfaces/words.go', 'const label = "今日" // 今日'],
    ['cli/internal/rows/catalogue.go', 'const label = "今日"'],
    ['desktop/tests/shared/states/glance.json', '[{"id":"row","zh":"今日","en":"Today","code_differs":"今日"}]'],
    ['desktop/tests/shared/states/quota.json', '[{"id":"row","zh":"额度","en":"Quota Widget"}]'],
    ['desktop/tests/shared/states/widget.json', '[{"id":"row","zh":"今天","en":"Today","tooltip_zh":"今日"}]'],
  ];
  for (const [file, source] of cases) {
    assert.throws(() => checkCopy(file, source), error =>
      error.name === 'AssertionError' && error.message.includes(file), file);
    checkCopy(file, source.replace('今日', '今天').replace('Quota Widget', 'Quota Gauges'));
  }
  // The Glance table approves 官方预告 for a dated reset. The word alone stays refused.
  checkCopy('cli/internal/surfaces/words.go', 'const label = "官方预告 周三 06:30 前重置"');
  assert.throws(() => checkCopy('cli/internal/surfaces/words.go', 'const label = "重置预告"'), /预告/);
});

test('D796 desktop runtime copy uses the current surface names', () => {
  const files = copyFiles();
  for (const root of roots) assert.ok(files.some(file => file.startsWith(root + '/')), root);
  for (const file of files) checkCopy(file, readFileSync(file, 'utf8'));
});

const native = 'desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';

test('#3714 only pending and unverified subscriptions label the reading switch in both languages', () => {
  const settings = name => readFileSync('desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/' + name + '.swift', 'utf8');
  const grid = settings('SubscriptionRowsView');
  assert.match(settings('SubscriptionCapabilities'), /static let allowReading = SettingsText\("Allow reading", "允许读取"\)/);
  assert.match(grid, /func readingLabel\(for row: SubscriptionRow, reads: Bool\) -> NSTextField \{\s*let words = text\(reads \? SubscriptionCapabilities\.allowReading : SettingsText\("Reading off", "读取已关"\)\)/);
  assert.match(grid, /func describeReadingSwitch[^\n]+\{\s*visibility\.setAccessibilityLabel\(language == \.english \? "Read \\\(row\.name\.english\)" : "读取 \\\(row\.name\.chinese\)"\)/);
  assert.match(grid, /func text\(_ value: SettingsText\) -> String \{ value\.value\(language\) \}/);
  assert.match(settings('Catalogue'), /func value\(_ language: SettingsLanguage\) -> String \{ language == \.english \? english : chinese \}/);

  assert.match(settings('SubscriptionRowModel'), /var isPending: Bool \{ section == \.added && position == nil \}/);
  assert.match(settings('SettingsScopeConsentView'), /lockedReason: \{ id in context\.subscriptions\.first \{ \$0\.id == id \}\?\.persistenceDisabledReason \}/);
  for (const layout of [grid, settings('SubscriptionRowsView+Hosted')]) {
    assert.match(layout, /let pending = row\.isPending\s+let locked = configuration\.lockedReason\(row\.id\)/);
    assert.match(layout, /let readingSwitch = pending \|\| locked != nil\s/);
    assert.match(layout, /let reads = readingSwitch && configuration\.mayRead\(row\.tool\)/);
    assert.match(layout, /if readingSwitch \{ describeReadingSwitch\(visibility, row: row, reads: reads\) \}/);
    assert.equal(layout.match(/readingLabel\(for: row, reads: reads\)/g)?.length, 1);
  }
  assert.match(grid, /if readingSwitch \{\s*(?:\/\/[^\n]*\s*)?let label = readingLabel\(for: row, reads: reads\)/);
  assert.match(grid, /let pair = NSStackView\(views: \[label, visibility\]\)/);
  const hosted = settings('SubscriptionRowsView+Hosted');
  assert.match(hosted, /if readingSwitch \{\s*(?:\/\/[^\n]*\s*)?let caption = NSView\(\)\s*let label = readingLabel\(for: row, reads: reads\)/);
  assert.match(hosted, /caption\.addSubview\(label\)\s*line\.insertArrangedSubview\(caption, at: 1\)/);
  assert.match(hosted, /label\.trailingAnchor\.constraint\(equalTo: visibility\.trailingAnchor\)/);
});

test('D796 native dialogs use the accepted titles and actions', () => {
  const copy = {
    'TEManagedSubscriptions.swift': ['允许读取', '以后再说', '改成隐藏'],
    'EngineDockMenuApplication.swift': ['清除应用缓存？', '下次读取时重建'],
    'DiagnosticsExport.swift': ['最近 14 天的崩溃报告'],
    // #2997: the result dialog is gone; its title and action are the saved line and button in Settings.
    '../../../ModelPlanSettings/Sources/ModelPlanSettings/Catalogue.swift': ['诊断包已存好'],
    '../../../ModelPlanSettings/Sources/ModelPlanSettings/SettingsNativeRow.swift': ['在访达中显示'],
    'UncleanQuitMarker.swift': ['ModelPlan 上次意外退出', '发送反馈…', '导出诊断包…'],
    'LegacyAppNotice.swift': ['请退出并删除旧版应用', '设置和记录都已保留'],
    'CommunityCockpitApplicationFactory.swift': ['完整面板暂时打不开'],
    'CockpitConsoleRecovery.swift': ['速览和额度条照常工作'],
  };
  for (const [file, expected] of Object.entries(copy)) {
    const source = readFileSync(native + file, 'utf8');
    for (const phrase of expected) assert.ok(source.includes(phrase), file + ' is missing ' + phrase);
  }
});

test('#3621 Remove stops reading, deletes quota records and keeps local usage history', () => {
  const source = readFileSync(native + 'TEManagedSubscriptions.swift', 'utf8');
  assert.ok(source.includes('controller.requestRemoval(forTool: tool)'));
  assert.ok(source.includes('This stops all reading, deletes its quota records on this Mac and keeps its local usage history.'));
  assert.ok(source.includes('停止所有读取，删除它在这台 Mac 上的额度记录，保留本地用量历史。'));
  // A tool with no local usage history is told only what is deleted.
  assert.ok(source.includes('t("This stops all reading and deletes its quota records on this Mac.", "停止所有读取，删除它在这台 Mac 上的额度记录。")'));
  assert.ok(source.includes('let effect = hasLocalHistory'));
  assert.ok(source.includes('hasLocalHistory: hasHistory'), 'the sheet is told whether there is history to keep');
});

test('D831 Hide Instead uses the shared subscription visibility preference', () => {
  const source = readFileSync(native + 'TEManagedSubscriptions.swift', 'utf8');
  assert.ok(/reply == \.alertSecondButtonReturn\s*\{\s*self\.setVisibility\(false, row: row, window: window\)/.test(source),
    'the Remove sheet must use the shared visibility action');
  assert.ok(source.includes('SettingsB21Edit.visible(row.id, visible)'));
  assert.ok(source.includes('preferences.subscriptions.hiddenIDs'));
  assert.ok(source.includes('defaultButtonCell = nil'));
  assert.ok(source.includes('keyEquivalent = "\\u{1b}"'));
});

test('D796 shared-bundle alerts direct the user to reinstall', () => {
  const source = readFileSync(native + 'CockpitConsoleRecovery.swift', 'utf8');
  assert.ok(source.includes('if bundleProblem {\n            return english'));
  assert.ok(source.includes('Reinstall ModelPlan'));
  assert.ok(readFileSync(native + 'CommunityCockpitApplicationFactory.swift', 'utf8').includes('alert.informativeText = notice.fullPanelMessage(english: english)'));
});
