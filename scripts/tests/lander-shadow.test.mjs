// SPDX-License-Identifier: MIT
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { admission, queueEvidence, repeatedFailure, report, runShadow, shadowRecord } from '../auto-merge/shadow.mjs';
import { QUEUE_WORKFLOWS } from '../merge-gates/rules.mjs';
const head = 'a'.repeat(40);
const mainSha = 'b'.repeat(40);
const before = 'd'.repeat(40);
const repo = 'modelplan/modelplan';
const gate = { context: 'modelplan-gates', state: 'success', creator: { login: 'modelplan-gates[bot]', id: 364911924 } };
const pr = { number: 1907, state: 'OPEN', baseRefName: 'main', headRefOid: head, headRepository: { nameWithOwner: repo }, author: { login: 'guanbear', databaseId: 11829005 }, labels: { nodes: [] }, commits: { nodes: [{ commit: { oid: head, committedDate: '2026-12-18T00:00:00Z', statusCheckRollup: { contexts: { nodes: [{ __typename: 'StatusContext', context: 'modelplan-gates', state: 'SUCCESS' }] } } } }] } };
const ctx = { repo, required: ['modelplan-gates'], statuses: [gate], mainRed: false, releaseFreeze: false, higherPriority: false, fixFirst: false, failures: [] };
const withLabel = name => ({ ...pr, labels: { nodes: [{ name }] } });
const mainPush = {
  head_sha: mainSha, head_branch: 'main', head_repository: { full_name: repo }, event: 'push',
  status: 'completed', conclusion: 'success',
};
const greenRuns = QUEUE_WORKFLOWS.map((path, i) => ({ ...mainPush, path, id: i + 1 }));
test('admission requires the exact gate publisher and preserves legacy checks', () => {
  assert.equal(admission(pr, ctx).action, 'arm');
  for (const statuses of [[], [{ ...gate, creator: { login: 'github-actions[bot]', id: 41898282 } }], [{ ...gate, state: 'pending' }, gate]]) assert.equal(admission(pr, { ...ctx, statuses }).action, 'none');
  assert.equal(admission(withLabel('hold'), ctx).action, 'none');
  assert.equal(admission({ ...pr, autoMergeRequest: {}, commits: { nodes: [] } }, ctx).action, 'disarm');
});
test('freeze, overlap, priority and fix-first stop ordinary admission', () => {
  for (const policy of [{ mainRed: true }, { releaseFreeze: true }, { higherPriority: true }, { fixFirst: true }]) assert.equal(admission(pr, { ...ctx, ...policy }).action, 'none');
  assert.equal(admission(withLabel('overlap'), ctx).action, 'none');
  assert.equal(admission(withLabel('queue-unblock'), { ...ctx, mainRed: true, fixFirst: true }).action, 'arm');
  assert.equal(admission(withLabel('queue-unblock'), { ...ctx, releaseFreeze: true }).action, 'none');
});
test('#1907 repeated Linux native-partition failure requires a new head', () => {
  const failures = [1, 2, 3].map(n => ({ head, group: String(n).repeat(40), workflow: '.github/workflows/desktop.yml', job: 'Linux', step: 'native-partition' }));
  assert.equal(repeatedFailure(failures, head).step, 'native-partition');
  assert.equal(repeatedFailure([failures[0], failures[0]], head), null);
  assert.equal(repeatedFailure(failures, 'b'.repeat(40)), null);
  const d = admission(pr, { ...ctx, failures, force: true });
  assert.equal(d.action, 'none');
  assert.equal(d.failure.step, 'native-partition');
});
test('report deduplicates heads and exposes differences and incomplete samples', () => {
  const rows = Array.from({ length: 50 }, (_, i) => shadowRecord({ ...pr, number: i + 1, headRefOid: (i + 1).toString(16).padStart(40, '0') }, { action: 'arm', why: 'green' }, i === 0 ? 'waiting' : 'admitted'));
  assert.equal(report([rows[0], rows[0]]).heads, 1);
  assert.equal(report(rows).heads, 50);
  assert.equal(report(rows).differences, 1);
});

async function sweep({ runs = greenRuns, files = [], nodes = [pr], fresh = candidate => candidate } = {}) {
  const { LIST, ONE } = await import('../auto-merge/arm.mjs');
  const gh = {
    get: async path => {
      if (path === '/rules/branches/main') return [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'modelplan-gates' }] } }];
      if (path === `/compare/${before}...${mainSha}`) return { status: 'ahead', total_commits: 2, files };
      assert.equal(path, '/branches/main');
      return { commit: { sha: mainSha } };
    },
    pages: async path => ({ complete: true, items: path.startsWith('/actions/runs') ? runs : [gate] }),
    graphql: async (query, vars) => {
      assert.ok([LIST, ONE].includes(query), 'no mutation is allowed');
      return { repository: query === LIST ? { pullRequests: { nodes, pageInfo: { hasNextPage: false } } } : { pullRequest: fresh(nodes.find(p => p.number === vars.number)) } };
    },
  };
  const lines = [];
  const readWorkflow = (sha, path) => {
    assert.equal(sha, mainSha);
    return readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  };
  const rows = await runShadow({ GITHUB_REPOSITORY: repo }, { gh, readWorkflow, out: l => lines.push(l) });
  return { rows, lines };
}

test('shadow sweep uses reads only and skips a head changed during collection', async () => {
  const { rows, lines } = await sweep({
    nodes: [pr, { ...pr, number: 1908 }],
    fresh: candidate => candidate.number === pr.number ? { ...candidate, isInMergeQueue: true } : { ...candidate, headRefOid: 'c'.repeat(40) },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].decision, 'arm');
  assert.equal(rows[0].observed, 'admitted');
  assert.equal(JSON.parse(lines[0].slice('LANDER_SHADOW '.length)).head, head);
});

test('main needs successful exact push runs for every applicable queue workflow', async () => {
  const path = '.github/workflows/repo-checks.yml';
  const runs = greenRuns.filter(run => run.path !== path);
  const [ci] = runs;
  for (const evidence of [
    [ci],
    [...runs, { ...mainPush, path, head_branch: 'another-branch' }],
    [...runs, { ...mainPush, path, event: 'workflow_dispatch' }],
    [...greenRuns, { ...mainPush, path, id: 99, status: 'in_progress', conclusion: null }],
    [...greenRuns, { ...mainPush, path, id: 99, conclusion: 'skipped' }],
  ]) {
    const { rows: [row] } = await sweep({ runs: evidence });
    assert.equal(row.decision, 'none');
    assert.equal(row.reason, 'main red or unknown main state');
  }
});

test('only an observed complete push diff can excuse a path-filtered missing run', async () => {
  const path = '.github/workflows/u11a-aggregate.yml';
  const runs = greenRuns.filter(run => run.path !== path);
  const marker = { ...mainPush, path: '.github/workflows/lander-shadow.yml', id: 99, display_title: `lander shadow main push from ${before}` };
  const outside = { filename: 'docs/unrelated.md' };
  const inside = { filename: 'scripts/testdata/u11a/nested/data.json' };
  const evidence = [...runs, marker];
  for (const [observed, files, expected] of [
    [evidence, [outside], 'arm'],
    [evidence, [outside, inside], 'none'],
    [evidence, [{ ...outside, previous_filename: inside.filename }], 'none'],
    [evidence, Array.from({ length: 300 }, (_, i) => ({ filename: `docs/${i}.md` })), 'none'],
    [runs, [outside], 'none'],
  ]) {
    const { rows: [row] } = await sweep({ runs: observed, files });
    assert.equal(row.decision, expected);
  }
  const { rows: [row] } = await sweep({
    runs: evidence.filter(run => run.path !== '.github/workflows/repo-checks.yml'),
    files: [outside],
  });
  assert.equal(row.decision, 'none');
});

test('queue removals name combined commits, which must bind to the exact PR head', async () => {
  const groups = ['b', 'c', 'd'].map(x => x.repeat(40));
  const old = 'e'.repeat(40);
  const candidate = { ...pr, timelineItems: { nodes: [...groups, old].map(oid => ({ reason: 'failed_checks', beforeCommit: { oid } })) } };
  const gh = {
    get: async path => ({ parents: [{ sha: 'f'.repeat(40) }, { sha: path.endsWith(old) ? '1'.repeat(40) : head }] }),
    pages: async path => ({ complete: true, items: [{ id: 1, event: 'merge_group', head_repository: { full_name: repo }, head_branch: `gh-readonly-queue/main/pr-1907-${'f'.repeat(40)}`, head_sha: path.split('=')[1], status: 'completed', conclusion: 'failure', path: '.github/workflows/desktop.yml' }] }),
    runJobs: async () => [{ conclusion: 'failure', name: 'Linux', steps: [{ conclusion: 'failure', name: 'native-partition' }] }],
  };
  const evidence = await queueEvidence(gh, candidate, repo);
  assert.equal(evidence.failures.length, 3);
  assert.equal(evidence.pr.timelineItems.nodes.filter(r => r.beforeCommit.oid === head).length, 3);
  assert.equal(admission(evidence.pr, { ...ctx, failures: evidence.failures }).failure.step, 'native-partition');
});

test('aggregate result jobs cannot supply repeated product-failure evidence', async () => {
  const groups = ['b', 'c'].map(value => value.repeat(40));
  const candidate = { ...pr, timelineItems: { nodes: groups.map(oid => ({ reason: 'failed_checks', beforeCommit: { oid } })) } };
  const workflow = '.github/workflows/u11a-aggregate.yml';
  const gh = {
    get: async () => ({ parents: [{ sha: 'f'.repeat(40) }, { sha: head }] }),
    pages: async path => ({ complete: true, items: [{
      event: 'merge_group', head_repository: { full_name: repo }, head_branch: `gh-readonly-queue/main/pr-${pr.number}-${'f'.repeat(40)}`,
      head_sha: path.split('=')[1], status: 'completed', conclusion: 'failure', path: workflow,
    }] }),
  };
  const job = (name, step) => ({ name, conclusion: 'failure', steps: [{ name: step, conclusion: 'failure' }] });
  const result = job('result', 'Every expected job ended as expected');
  const capture = step => queueEvidence({ ...gh, runJobs: async () => [result, job('synthetic-samples', step)] }, candidate, repo);

  const setup = await capture('Set up job');
  assert.deepEqual(setup.failures, []);
  const product = await capture('Run synthetic samples');
  assert.deepEqual(product.failures, groups.map(group => ({ head, group, workflow, job: 'synthetic-samples', step: 'Run synthetic samples' })));
  assert.equal(repeatedFailure(product.failures, head)?.job, 'synthetic-samples');
});
