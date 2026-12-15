import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('D796 desktop runtime copy uses the current surface names', () => {
  const sources = execFileSync('git', ['ls-files', '-z', '--',
    'desktop/cockpit/src', 'desktop/cockpit/web', 'desktop/native'], { encoding: 'utf8' });
  const oldNames = /驾\u9a76舱|额度仪表|操控台/;
  const findings = [];
  for (const file of sources.split('\0')) {
    if (!/\.(swift|ts|html|strings)$/.test(file) || /\/(Tests|verification|tools)\//.test(file)) continue;
    const lines = readFileSync(file, 'utf8').split('\n');
    for (const [index, line] of lines.entries()) {
      if (line.trimStart().startsWith('//') || !oldNames.test(line)) continue;
      findings.push(`${file}:${index + 1}: ${line.trim()}`);
    }
  }
  assert.equal(findings.length, 0, findings.join('\n'));
});

const native = 'desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';

test('D796 native dialogs use the accepted titles and actions', () => {
  const copy = {
    'TEManagedSubscriptions.swift': ['允许读取', '以后再说', '改成隐藏'],
    'EngineDockMenuApplication.swift': ['清除应用缓存？', '下次读取时重建'],
    'DiagnosticsExport.swift': ['最近 14 天的崩溃报告', '诊断包已存好', '在访达中显示'],
    'UncleanQuitMarker.swift': ['ModelPlan 上次意外退出', '发送反馈…', '导出诊断包…'],
    'LegacyAppNotice.swift': ['请退出并删除旧版应用', '设置和记录都已保留'],
    'CommunityCockpitApplicationFactory.swift': ['完整面板暂时打不开', '速览和额度条照常工作'],
  };
  for (const [file, expected] of Object.entries(copy)) {
    const source = readFileSync(native + file, 'utf8');
    for (const phrase of expected) assert.ok(source.includes(phrase), file + ' is missing ' + phrase);
  }
});
