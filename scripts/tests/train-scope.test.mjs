// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { planScope, gitDiff } from '../train/scope.mjs';
import { compare } from '../train/scope-report.mjs';

const sha = 'a'.repeat(40), green = 'b'.repeat(40);
const now = '2026-12-18T14:00:00Z';
const base = { sha, green, now, greenTime: '2026-12-18T08:00:00Z', event: 'push' };
const plan = (...paths) => planScope({ ...base, paths });

test('enumerated documentation and one family', () => {
  assert.equal(plan('README.md', 'docs/install-beta.md').scope, 'inert');
  const affected = plan('claude-code/hooks/example.sh');
  assert.equal(affected.scope, 'affected');
  assert.deepEqual(affected.families, ['ci:claude-code-macos', 'desktop:app-smoke', 'native-headless']);
});

test('uncertain and sensitive changes require full', () => {
  for (const path of ['.github/workflows/train.yml', 'claude-code/package-lock.json', 'cli/go.mod',
    'desktop/native/ModelPlanEngineStore/Sources/Store.swift', 'schema/wire.json',
    'desktop/native/ModelPlanCredentialAgent/Sources/Agent.swift', 'docs/unknown.md', 'desktop/cockpit/build.mjs']) {
    assert.equal(plan(path).scope, 'full', path);
  }
  assert.equal(planScope({ ...base, paths: null }).scope, 'full');
  assert.equal(planScope({ ...base, paths: [] }).scope, 'full');
  assert.equal(planScope({ ...base, paths: ['README.md'], event: 'workflow_dispatch' }).scope, 'full');
  assert.equal(planScope({ ...base, paths: ['README.md'], greenTime: '2026-12-17T23:00:00Z' }).scope, 'full');
});

test('git range includes superseded commits and requires an ancestor', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'train-scope-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const commit = (path) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), path);
    git('add', '.'); git('commit', '-qm', path);
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid');
  const first = commit('README.md');
  commit('claude-code/hooks/example.sh');
  const last = commit('docs/install-beta.md');
  assert.deepEqual(gitDiff(first, last, cwd), ['claude-code/hooks/example.sh', 'docs/install-beta.md']);
  assert.equal(gitDiff(last, first, cwd), null);
  assert.equal(plan(...gitDiff(first, last, cwd)).scope, 'affected');
});

test('report counts failures in skipped families, including shared steps', () => {
  const jobs = [{ name: 'train-native / native (macos-latest)', conclusion: 'failure' },
    { name: 'hosted-mac-checks', runner_name: 'fixture', conclusion: 'failure', steps: [
      { name: 'claude-code-macos', status: 'completed', conclusion: 'failure' },
      { name: 'sequences', status: 'completed', conclusion: 'failure' },
    ] }];
  const result = compare(plan('claude-code/hooks/example.sh'), jobs);
  assert.deepEqual(result.misses.sort(), ['native', 'sequences']);
  assert.deepEqual(compare(plan('.github/workflows/train.yml'), jobs).misses, []);
});
