// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { judge } from '../swift-texts.mjs';

const app = 'desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration';
const provider = 'EngineDockContentProvider.swift';
const rows = 'CommunityUnboundDockRows.swift';
const host = 'StaticDockPreviewHost.swift';

// Exercise the same commit comparison as CI, with Swift changes confined to a temporary repository.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'surface-ownership-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  mkdirSync(join(root, app), { recursive: true });
  const commit = files => {
    for (const [name, source] of Object.entries(files)) writeFileSync(join(root, app, name), source);
    git('add', '--', app);
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  return { commit, check: (base, head, body = '') => judge(root, base, head, body) };
}

const card = body => 'func teCardContent() -> DockCardContent {\n' + body + '\n}';
const engineText = 'english ? row.reason.en : row.reason.zh';
const localText = 'english ? "Reading expired" : "\u8bfb\u6570\u5df2\u8fc7\u671f"';

test('#3435 each file refuses its own new decision even with a matching surface allowance', t => {
  const { commit, check } = fixture(t);
  const base = commit({
    [provider]: 'reason = ' + engineText,
    [rows]: 'return (' + engineText + ', row.nextStep)',
    [host]: card('conclusion = headline.text'),
  });
  const head = commit({
    [provider]: 'reason = ' + localText,
    [rows]: 'return (both("Reading expired", "\u8bfb\u6570\u5df2\u8fc7\u671f"), row.nextStep)',
    [host]: card('conclusion = ' + localText),
  });
  const errors = check(base, head, 'Swift-texts: +2 hover card, temporary\nSwift-texts: +1 widget, temporary');
  assert.equal(errors.length, 3);
  for (const [file, target] of [[provider, 'build.go'], [rows, 'mapping.go'], [host, 'quota_headline.go']]) {
    const error = errors.find(line => line.includes(file));
    assert.match(error, /1 subscription decisions in Swift, 0 at the base/);
    assert.ok(error.includes('cli/internal/rows/' + target));
  }
  const sent = commit({
    [provider]: 'reason = ' + engineText,
    [rows]: 'return (both(row.reason.en, row.reason.zh), row.nextStep)',
    [host]: card('conclusion = headline.text\nreason = row.reason'),
  });
  assert.deepEqual(check(base, sent), []);
  assert.deepEqual(check(head, sent), []);
  assert.equal(check(sent, head).filter(error => error.includes('subscription decisions')).length, 3);
});

test('#3435 moving a state choice across files cannot spend another file’s removal', t => {
  const { commit, check } = fixture(t);
  const choice = 'input.dataState = current ? .fresh : .unavailable';
  const base = commit({ [provider]: choice, [rows]: 'input.dataState = row.state' });
  const moved = commit({ [provider]: 'input.dataState = row.state', [rows]: choice });
  const errors = check(base, moved);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /CommunityUnboundDockRows\.swift: 1 subscription decisions/);
});

test('#3435 layout, comments, quoted examples and reading a state leave the count alone', t => {
  const { commit, check } = fixture(t);
  const base = commit({
    [provider]: 'cardState = .errorLastGood',
    [rows]: 'return (both("Expired", "\u8fc7\u671f"), row.nextStep)',
    [host]: card('conclusion = WidgetCardText.reading.value(language)'),
  });
  const head = commit({
    [provider]: 'if row.state == .stale {\n  cardState /* moved */ =\n    .errorLastGood\n}',
    [rows]: 'return (both(\n  "Expired",\n  "\u8fc7\u671f"\n), row.nextStep)',
    [host]: [
      'let margin = 12',
      '// conclusion = "Local"',
      'let example = #"reason = "Local" }"#',
      card('if loading {\n  conclusion = WidgetCardText\n    .reading.value(language)\n}'),
    ].join('\n'),
  });
  assert.deepEqual(check(base, head), []);
});

test('#3435 a new English-only conclusion and a new state return are decisions', t => {
  const { commit, check } = fixture(t);
  const base = commit({ [provider]: 'return row.state', [host]: card('conclusion = headline.text') });
  const head = commit({
    [provider]: 'if failed { return .unavailable }\nreturn row.state',
    [host]: card('if usedUp { conclusion = "Used up" } else { conclusion = headline.text }'),
  });
  assert.equal(check(base, head).length, 2);
});

test('#3435 typed states, local fallback text and a new quota verdict count without a new text pair', t => {
  const { commit, check } = fixture(t);
  const base = commit({
    [provider]: 'return row.state',
    [rows]: 'func guidance() -> String { return row.reason }',
    [host]: card('let usedUp = headline.usedUp\nconclusion = headline.text'),
  });
  const head = commit({
    [provider]: 'return DockCardReadingState.error',
    [rows]: 'func guidance() -> String { return row.reason ?? "Unavailable" }',
    [host]: card('let usedUp = remaining == 0 && !overage\nconclusion = headline.text'),
  });
  assert.equal(check(base, head).length, 3);
});

test('#3435 the engine destinations named by the check exist', () => {
  for (const file of ['build.go', 'mapping.go', 'quota_headline.go']) {
    assert.match(readFileSync('cli/internal/rows/' + file, 'utf8'), /^package rows$/m);
  }
});
