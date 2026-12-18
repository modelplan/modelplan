// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { planScope, gitDiff, executionScope, readDailyFull, TRAIN_GITHUB_PATHS } from '../train/scope.mjs';
import { compare, comparisonSummary } from '../train/scope-report.mjs';

import { parseWorkflowYaml } from '../workflow-policy.mjs';

const sha = 'a'.repeat(40), green = 'b'.repeat(40);
const now = '2026-12-18T14:00:00Z';
const base = { sha, green, now, fullPassedAt: '2026-12-18T08:00:00Z', event: 'push' };
const plan = (...paths) => planScope({ ...base, paths });

test('enumerated documentation and one family', () => {
  assert.equal(plan('README.md', 'docs/install-beta.md').scope, 'inert');
  assert.equal(plan('cli/README.md').scope, 'inert');
  assert.equal(plan('cli/internal/README.md').scope, 'full');
  assert.equal(plan('cli/README.md', 'cli/cmd/modelplan/cockpit_comparison.go').scope, 'full');
  const affected = plan('claude-code/hooks/example.sh');
  assert.equal(affected.scope, 'affected');
  assert.deepEqual(affected.families, ['ci:claude-code-macos', 'desktop:app-smoke', 'desktop:cockpit-spi-tests', 'native-headless']);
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
  assert.equal(planScope({ ...base, paths: ['README.md'], fullPassedAt: '2026-12-17T23:00:00Z' }).scope, 'full');
});

test('changelogs and unrelated workflows are inert while the explicit train inputs force full', () => {
  assert.equal(plan('CHANGELOG.md', 'changelog.d/dependency-pin.md').scope, 'inert');
  assert.equal(plan('CHANGELOG.md', 'cli/go.mod').scope, 'full');
  for (const name of ['codex-review', 'codex-loop', 'merge-gates', 'patrol', 'train-outcomes']) {
    assert.equal(plan('.github/workflows/' + name + '.yml').scope, 'inert', name);
  }
  assert.equal(plan('.github/actions/non-train/action.yml').scope, 'inert');
  for (const path of TRAIN_GITHUB_PATHS) assert.equal(plan(path).scope, 'full', path);
  for (const name of ['train', 'trusted-mac', 'desktop', 'mac-compile', 'repo-checks']) {
    assert.ok(TRAIN_GITHUB_PATHS.has('.github/workflows/' + name + '.yml'), name);
  }
  assert.ok(TRAIN_GITHUB_PATHS.has('.github/actions/train-mac/reset-checkout/action.yml'));
});

test('git range includes superseded commits and requires an ancestor', async (t) => {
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
  const second = commit('claude-code/hooks/example.sh');
  const last = commit('docs/install-beta.md');
  assert.deepEqual(gitDiff(first, last, cwd), ['claude-code/hooks/example.sh', 'docs/install-beta.md']);
  assert.equal(gitDiff(last, first, cwd), null);
  assert.equal(plan(...gitDiff(first, last, cwd)).scope, 'affected');

  const completed_at = '2026-12-18T00:02:00Z';
  const check = { head_sha: first, name: 'train-ok', app: { id: 15368 }, status: 'completed',
    conclusion: 'success', external_id: 'train-ok:9:1:8:1', completed_at };
  const gh = {
    async pages(path) {
      if (path.includes('workflows/train.yml')) {
        return { complete: true, items: [{ head_sha: first, head_branch: 'main', event: 'push', updated_at: completed_at }] };
      }
      return { complete: true, items: path.includes(first) ? [check] : [] };
    },
    async get() { return { path: '.github/workflows/train-ok.yml', head_branch: 'main', event: 'workflow_run' }; },
  };
  const daily = { gh, green: second, sha: last, now, cwd };
  assert.equal(await readDailyFull(daily), completed_at, 'an older candidate passed today');
  check.conclusion = 'neutral';
  assert.equal(await readDailyFull(daily), null, 'a scoped verdict is not a full proof');
  check.conclusion = 'success';
  gh.get = async () => ({ path: '.github/workflows/train-outcomes.yml', head_branch: 'main', event: 'workflow_dispatch' });
  assert.equal(await readDailyFull(daily), null, 'only the train proof publisher can satisfy the daily guard');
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


test('a shared Mac failure outside named checks stays visible in scoped replay', () => {
  const jobs = [{ id: 1, name: 'hosted-mac-checks', conclusion: 'failure', runner_name: 'fixture', steps: [] }];
  assert.deepEqual(compare(plan('README.md'), jobs), { misses: [], unknown: ['hosted-mac-checks'] });
});

test('activation is exact, forced-full families and a new UTC day stay full', () => {
  const inert = plan('README.md');
  for (const value of [undefined, '', 'off', 'ON', 'true']) assert.equal(executionScope(inert, value), 'full');
  assert.equal(executionScope(inert, 'on'), 'inert');
  assert.equal(executionScope(plan('claude-code/hooks/example.sh'), 'on'), 'affected');
  assert.equal(executionScope(plan('.github/workflows/train.yml'), 'on'), 'full');
  assert.equal(planScope({ ...base, paths: ['README.md'], forcedFull: ['native'] }).scope, 'full');
  assert.equal(planScope({ ...base, paths: ['README.md'], forcedFull: ['unknown-family'] }).scope, 'full');
  assert.equal(executionScope(planScope({ ...base, paths: ['README.md'], fullPassedAt: '2026-12-17T23:59:00Z' }), 'on'), 'full');
  assert.equal(planScope({ ...base, paths: ['README.md'], fullPassedAt: '2026-12-18T00:00:00Z' }).scope, 'inert');
  assert.equal(planScope({ ...base, paths: ['README.md'], fullPassedAt: '2026-12-18T14:00:01Z' }).scope, 'full');
  assert.equal(planScope({ ...base, paths: ['README.md'], event: 'workflow_dispatch' }).scope, 'full');
});

test('a new plan on an exact-SHA rerun selects full coverage', () => {
  for (const path of ['README.md', 'claude-code/hooks/example.sh']) {
    assert.notEqual(plan(path).scope, 'full');
    const rerun = planScope({ ...base, paths: [path], attempt: 2 });
    assert.equal(executionScope(rerun, 'on'), 'full');
  }
});


test('workflow gates retain the full job inventory off and choose the expected job sets on', () => {
  const workflow = parseWorkflowYaml(readFileSync(new URL('../../.github/workflows/train.yml', import.meta.url), 'utf8')).doc;
  const jobs = workflow.jobs;
  for (const uses of Object.values(jobs).flatMap((job) => [job.uses, ...(job.steps ?? []).map((step) => step.uses)])) {
    const local = /^\.\/(\.github\/.*)$/.exec(uses ?? '')?.[1];
    if (local) assert.ok(TRAIN_GITHUB_PATHS.has(local.endsWith('.yml') ? local : local + '/action.yml'), local);
  }
  const ordinary = Object.keys(jobs).filter((key) => !['select-fallback', 'fallback'].includes(key));
  const allows = (condition, scope) => [...(condition ?? '').matchAll(/needs\.plan\.outputs\.scope != '([^']+)'/g)].every((match) => scope !== match[1]);
  const selected = (scope) => ordinary.filter((key) => allows(jobs[key].if, scope));
  assert.deepEqual(selected(executionScope(plan('README.md'), 'off')), ordinary);
  assert.deepEqual(selected(executionScope(plan('README.md'), 'on')), ['plan', 'hosted-repo-checks']);
  assert.deepEqual(selected(executionScope(plan('claude-code/hooks/example.sh'), 'on')), ['plan', 'native-headless', 'hosted-ci', 'hosted-desktop', 'hosted-repo-checks', 'hosted-mac-checks']);
  assert.deepEqual(selected(executionScope(plan('.github/workflows/train.yml'), 'on')), ordinary);
  const shared = jobs['hosted-mac-checks'].steps.slice(1);
  assert.deepEqual(shared.filter((step) => allows(step.if, 'affected')).map((step) => step.name), ['claude-code-macos']);
  assert.equal(shared.filter((step) => allows(step.if, 'full')).length, shared.length);
  assert.equal(allows(jobs['select-fallback'].if, 'inert'), false);
});

test('replay machine-readable output supplies the committed miss list', () => {
  const result = comparisonSummary([{ misses: ['native'], unknown: [] }, { misses: ['native', 'perf'], unknown: ['unknown-job'] }]);
  assert.deepEqual(result.forcedFullFamilies, ['native', 'perf']);
  assert.equal(result.missedFamilies, 3);
  assert.equal(result.unclassifiedFailures, 1);
});
