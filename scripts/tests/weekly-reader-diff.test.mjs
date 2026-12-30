// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { compareFixture, exitStatus, issueBody, publishDiffs, runFixture } from '../weekly-reader-diff.mjs';

test('a reviewed difference applies only to the same ordered files and exact result', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reader-diff-'));
  try {
    const paths = [join(dir, 'parent'), join(dir, 'child')];
    writeFileSync(paths[0], 'parent');
    writeFileSync(paths[1], 'child');
    const expected = {sessions:2, models:['m'], tokens:{total:12}};
    const target = {...expected, tokens:{total:10}};
    const c = {
      provider:'codex', app:'CodexBar', expected,
      comparison:{
        sha256:createHash('sha256').update('parent\0child\0').digest('hex'),
        expected:target, reason:'Count component tokens only.',
      },
    };
    const match = compareFixture(c, paths, target);
    assert.equal(match.status, 'MATCH');
    assert.equal(match.reason, c.comparison.reason);
    for (const change of [{sessions:1}, {models:[]}, {tokens:{total:11}}]) {
      const drift = compareFixture(c, paths, {...target, ...change});
      assert.equal(drift.status, 'DIFF');
      const issue = issueBody([{...c, ...drift}]);
      assert.ok(issue.includes(`Reference output: ${JSON.stringify(expected)}`));
      assert.ok(issue.includes(`Comparison target: ${JSON.stringify(target)}`));
      assert.ok(issue.includes(c.comparison.reason));
    }
    assert.equal(compareFixture(c, [...paths].reverse(), target).status, 'DIFF');
    writeFileSync(paths[1], 'changed');
    assert.equal(compareFixture(c, paths, target).status, 'DIFF');
    assert.equal(compareFixture(c, paths, expected).status, 'MATCH');
  } finally {
    rmSync(dir, {recursive:true, force:true});
  }
});

test('altered session fixture produces DIFF and a dry-run issue body', () => {
  const dir=mkdtempSync(join(tmpdir(),'reader-diff-'));
  try {
    const path=join(dir,'session.jsonl');
    const output=join(dir,'output.json');
    const fixture=total=>[
      {timestamp:'2026-01-05T15:00:00Z',type:'session_meta',payload:{id:'synthetic-session'}},
      {timestamp:'2026-01-05T15:00:01Z',type:'turn_context',payload:{model:'gpt-5'}},
      {timestamp:'2026-01-05T15:00:02Z',type:'event_msg',payload:{type:'token_count',info:{last_token_usage:{input_tokens:total,output_tokens:0,total_tokens:total},total_token_usage:{input_tokens:total,output_tokens:0,total_tokens:total}}}},
    ].map(JSON.stringify).join('\n');
    const c={provider:'codex',app:'ccusage',pkg:'speed',expected:{sessions:1,models:['gpt-5'],tokens:{total:10}}};
    writeFileSync(path,fixture(10));
    assert.equal(runFixture(c,[path],output).status,'MATCH');
    writeFileSync(path,fixture(11));
    const result=runFixture(c,[path],output);
    assert.equal(result.status,'DIFF');
    const printed=[];
    publishDiffs([{...c,...result,commit:'a'.repeat(40)}],true,body=>printed.push(body));
    assert.equal(printed.length,1);
    assert.equal(printed[0],`Weekly reader fixture differences\n\nProvider: codex\nReference app: ccusage\nUpstream commit: ${'a'.repeat(40)}\nReference output: {"sessions":1,"models":["gpt-5"],"tokens":{"total":10}}\nModelPlan output: {"sessions":1,"models":["gpt-5"],"tokens":{"total":11}}`);
  } finally {rmSync(dir,{recursive:true,force:true});}
});

test('only an entry that could not be compared fails the run', () => {
  assert.equal(exitStatus([{ status: 'MATCH' }, { status: 'DIFF' }]), 0);
  assert.equal(exitStatus([{ status: 'DIFF' }, { status: 'could not compare' }, { status: 'MATCH' }]), 1);
});

test('a renamed fixture test leaves earlier and later results publishable and ends the run red', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reader-diff-'));
  try {
    for (const name of ['CodexBar', 'Pulse', 'token-monitor', 'ccusage', 'tokei', 'ZCode', 'openusage']) {
      const path = join(dir, name);
      execFileSync('git', ['init', '--quiet', path]);
      execFileSync('git', ['-C', path, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
        'commit', '--quiet', '--allow-empty', '-m', 'Fixture']);
    }
    const writeFixture = (relative, contents) => {
      const path = join(dir, relative);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, contents);
    };
    writeFixture('tokei/tests/test_opencode_sqlite.py', [
      'def v2_assistant(self, created, input_tokens, model="claude-sonnet-4.6"):',
      '    "tokens": {"input": input_tokens, "output": 10, "reasoning": 3, "cache": {"read": 4, "write": 5}},',
      'CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, "',
      '"seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT)',
      'self.v2_assistant(created, 101)',
    ].join('\n'));
    const pulsePath = 'Pulse/Tests/PulseTests/SessionLogReadersParsingTests.swift';
    const otherPulseTests = [
      '@Test("droid")',
      'func droidThinkingWithoutCacheIsPartial() {',
      '  try Self.write(#"{"tokenUsage":{"inputTokens":200,"outputTokens":40}}"#)',
      '}',
      '@Test("gemini")',
      'func geminiSessionShape() {',
      '  try Self.write("""',
      '  {"messages":[{"id":"gemini-fixture","type":"gemini","model":"gemini-2.5-pro","tokens":{"output":50,"cached":60}}]}',
      '  """)',
      '}',
      '@Test("amp")',
      'func ampReconciliation() {',
      '  try Self.write("""',
      '  {"messages":[{"role":"assistant","messageId":1,"usage":{"model":"gpt-5","inputTokens":150,"outputTokens":15}}]}',
      '  """)',
      '}',
    ].join('\n');
    writeFixture(pulsePath, 'func renamedQwenMetadata() {}\n' + otherPulseTests);
    writeFixture('ccusage/rust/crates/ccusage/tests/fixtures/codex/issue_1970.jsonl', [
      {timestamp:'2026-01-05T15:00:00Z',type:'session_meta',payload:{id:'synthetic-session'}},
      {timestamp:'2026-01-05T15:00:01Z',type:'turn_context',payload:{model:'gpt-5'}},
      {timestamp:'2026-01-05T15:00:02Z',type:'event_msg',payload:{type:'token_count',info:{last_token_usage:{input_tokens:1011,output_tokens:0,total_tokens:1011}}}},
    ].map(JSON.stringify).join('\n'));

    const script = fileURLToPath(new URL('../weekly-reader-diff.mjs', import.meta.url));
    const runWeekly = () => {
      const run = spawnSync(process.execPath, [script, '--dry-run', `--references=${dir}`], {
        encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '', RUNNER_TEMP: dir },
      });
      // Every run here has entries that could not be compared, so it must not end green.
      assert.equal(run.status, 1, run.stderr);
      return run.stdout;
    };
    const [summary, issue] = runWeekly().split('Weekly reader fixture differences\n');
    assert.match(summary, /- qwen: could not compare/);
    assert.match(summary, /- opencodego: DIFF/);
    assert.match(summary, /- codex: DIFF/);
    assert.match(issue, /Provider: opencodego[\s\S]*ModelPlan output: [^\n]*"total":123/);
    const qwen = issue.split('Provider: qwen\n')[1].split('\n\n')[0];
    assert.match(qwen, /could not compare.*fixture extraction failed/);
    assert.doesNotMatch(qwen, /ModelPlan output|Reference output|MATCH/);
    assert.match(issue, /Provider: codex[\s\S]*ModelPlan output: [^\n]*"total":1011/);

    const qwenFixture = record => [
      'func qwenMetadata() {',
      '  try Self.write("""',
      `  ${record}`,
      '  """)',
      '}',
      otherPulseTests,
    ].join('\n');
    // A record with neither a uuid nor a time counts for nothing in production.
    // That is a difference to report, not a comparison to skip.
    writeFixture(pulsePath, qwenFixture('{"type":"assistant","sessionId":"q-1","model":"qwen3-coder","usageMetadata":{"promptTokenCount":100,"candidatesTokenCount":20}}'));
    const [unkeyedSummary, unkeyedIssue] = runWeekly().split('Weekly reader fixture differences\n');
    assert.match(unkeyedSummary, /- qwen: DIFF/);
    const unkeyed = unkeyedIssue.split('Provider: qwen\n')[1].split('\n\n')[0];
    assert.match(unkeyed, /ModelPlan output: \{"sessions":0,"models":\[\],"tokens":\{"output":null,"cacheRead":null\}\}/);
    assert.doesNotMatch(unkeyed, /could not compare/);

    writeFixture(pulsePath, qwenFixture('{"type":"assistant",'));
    const [brokenSummary, brokenIssue] = runWeekly().split('Weekly reader fixture differences\n');
    assert.match(brokenSummary, /- qwen: could not compare/);
    const broken = brokenIssue.split('Provider: qwen\n')[1].split('\n\n')[0];
    assert.match(broken, /could not compare.*fixture reader did not produce a comparable result/);
    assert.doesNotMatch(broken, /ModelPlan output|Reference output|MATCH/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
