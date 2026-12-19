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
const gateContext = { __typename: 'StatusContext', context: 'modelplan-gates', state: 'SUCCESS' };
const pr = { number: 1907, state: 'OPEN', isDraft: false, mergeStateStatus: 'CLEAN', baseRefName: 'main', headRefOid: head, headRepository: { nameWithOwner: repo }, author: { login: 'guanbear', databaseId: 11829005 }, labels: { nodes: [{ name: "priority:P1" }] }, commits: { nodes: [{ commit: { oid: head, committedDate: '2026-12-18T00:00:00Z', statusCheckRollup: { contexts: { nodes: [gateContext], pageInfo: { hasNextPage: false } } } } }] } };
const ctx = { repo, required: ['modelplan-gates'], statuses: [gate], mainRed: false, releaseFreeze: false, higherPriority: false, higherWaiting: false, fixFirst: false, failures: [] };
const withLabel = name => ({ ...pr, labels: { nodes: [{ name: "priority:P1" }, { name }] } });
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
  const rows = Array.from({ length: 52 }, (_, i) => shadowRecord(
    { ...pr, number: i + 1, isDraft: i === 50, headRefOid: (i + 1).toString(16).padStart(40, '0') },
    { action: i < 50 ? 'arm' : 'none', why: 'comparison fixture' },
    i === 0 || i === 50 ? 'waiting' : 'admitted',
    new Date(Date.UTC(2026, 11, 18, 0, i)).toISOString(),
  ));
  assert.equal(report([rows[0], rows[0]]).heads, 1);
  assert.equal(report(rows.slice(0, 49)).complete, false);
  const laterDuplicate = { ...rows[0], observed: 'admitted', at: '2026-12-19T00:00:00.000Z' };
  const legacy = { ...rows[1], isDraft: undefined };
  const result = report([laterDuplicate, rows[0], legacy, ...rows.slice(2)]);
  assert.equal(result.heads, 52);
  assert.equal(result.complete, true);
  assert.equal(result.admissions, 50);
  assert.equal(result.drafts, 1);
  assert.equal(result.unknownDraftState, 1);
  assert.equal(result.differences, 2);
  assert.deepEqual(result.mismatchDirections, {
    'shadow-allows/current-blocks': 1,
    'shadow-blocks/current-allows': 1,
  });
  assert.deepEqual(result.mismatches.map(row => [row.pr, row.direction]), [
    [1, 'shadow-allows/current-blocks'],
    [52, 'shadow-blocks/current-allows'],
  ]);
  const legacyDraft = { ...rows[50], isDraft: undefined, reason: 'draft' };
  assert.equal(report([legacyDraft]).drafts, 1);
  assert.equal(report([legacyDraft]).unknownDraftState, 0);
});

async function sweep({ runs = greenRuns, files = [], nodes = [pr], fresh = candidate => candidate, rollupPages = {}, trainJobs = [], releaseFreeze = "" } = {}) {
  const rollupReads = [];
  const statusReads = [];
  const listQueries = [];
  const gh = {
    get: async path => {
      if (path === '/rules/branches/main') return [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'modelplan-gates' }] } }];
      if (path === `/compare/${before}...${mainSha}`) return { status: 'ahead', total_commits: 2, files };
      assert.equal(path, '/branches/main');
      return { commit: { sha: mainSha } };
    },
    pages: async path => {
      if (path.startsWith('/actions/runs')) return { complete: true, items: runs };
      statusReads.push(path);
      return { complete: true, items: [gate] };
    },
    runJobs: async () => trainJobs,
    graphql: async (query, vars) => {
      assert.match(query, /^query\b/, 'no mutation is allowed');
      if (query.includes('object(oid:')) {
        rollupReads.push([vars.head, vars.after]);
        assert.ok(rollupPages[vars.after], 'requested an unexpected rollup cursor');
        return { repository: { object: { oid: vars.head, statusCheckRollup: { contexts: rollupPages[vars.after] } } } };
      }
      if (query.includes('pullRequests(')) {
        listQueries.push(query);
        return { repository: { pullRequests: { nodes, pageInfo: { hasNextPage: false } } } };
      }
      return { repository: { pullRequest: fresh(nodes.find(p => p.number === vars.number)) } };
    },
  };
  const lines = [];
  const readWorkflow = (sha, path) => {
    assert.equal(sha, mainSha);
    return readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  };
  const rows = await runShadow({ GITHUB_REPOSITORY: repo, RELEASE_FREEZE: releaseFreeze }, { gh, readWorkflow, out: l => lines.push(l) });
  return { rows, lines, rollupReads, statusReads, listQueries };
}

test('shadow sweep reads the full rollup once for a head shared by two PRs', async () => {
  const page = (offset, endCursor) => ({
    nodes: Array.from({ length: 100 }, (_, i) => ({ ...gateContext, context: `other-check-${offset + i}` })),
    pageInfo: { hasNextPage: true, endCursor },
  });
  const commit = { ...pr.commits.nodes[0].commit, statusCheckRollup: { contexts: page(0, 'second') } };
  const candidate = { ...pr, commits: { nodes: [{ commit }] } };
  const { rows, rollupReads, statusReads } = await sweep({
    nodes: [candidate, { ...candidate, number: 1908 }],
    rollupPages: { second: page(100, 'third'), third: { nodes: [gateContext], pageInfo: { hasNextPage: false } } },
  });
  assert.deepEqual(rows.map(row => row.decision), ['arm', 'arm']);
  assert.deepEqual(rollupReads, [[head, 'second'], [head, 'third']]);
  assert.deepEqual(statusReads, [`/commits/${head}/statuses`]);
});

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

test('shadow compares every open non-draft PR and reports waits-for-higher-priority in both directions', async () => {
  const held = { ...pr, number: 1908, labels: { nodes: [{ name: 'priority:P2' }] }, autoMergeRequest: {} };
  const p3 = { ...held, number: 1909, labels: { nodes: [{ name: 'priority:P3' }] }, autoMergeRequest: null };
  const otherBase = { ...pr, number: 1910, baseRefName: 'release' };
  const { rows, listQueries } = await sweep({ nodes: [pr, held, p3, otherBase] });
  assert.doesNotMatch(listQueries[0], /pullRequests\([^)]*baseRefName:/);
  assert.equal(rows.length, 4);
  assert.equal(rows[1].reason, 'armed but waits-for-higher-priority');
  assert.equal(rows[2].reason, 'waits-for-higher-priority');
  assert.equal(rows[3].reason, 'base is release');
  assert.deepEqual(report(rows).mismatchDirections, {
    'shadow-allows/current-blocks': 1,
    'shadow-blocks/current-allows': 1,
  });
});

test('shadow arms both CLEAN P2 and P3 when no higher PR waits and reports freeze', async () => {
  const p2 = { ...pr, number: 1908, labels: { nodes: [{ name: 'priority:P2' }] } };
  const p3 = { ...pr, number: 1909, labels: { nodes: [{ name: 'priority:P3' }] } };
  const { rows } = await sweep({ nodes: [p2, p3, { ...pr, isInMergeQueue: true }] });
  assert.deepEqual(rows.map(row => row.decision), ['arm', 'arm', 'arm']);
  const { rows: waiting } = await sweep({ nodes: [p2, p3, { ...pr, autoMergeRequest: {} }] });
  assert.deepEqual(waiting.slice(0, 2).map(row => row.reason), ['waits-for-higher-priority', 'waits-for-higher-priority']);
  const { rows: frozen } = await sweep({ nodes: [p2, p3], releaseFreeze: 'on' });
  assert.deepEqual(frozen.map(row => [row.decision, row.reason]), [['none', 'freeze'], ['none', 'freeze']]);
});

test('shadow counts a P1 as waiting when its admission decision is arm', async () => {
  const p2 = { ...pr, number: 1908, labels: { nodes: [{ name: 'priority:P2' }] } };
  const p3 = { ...pr, number: 1909, labels: { nodes: [{ name: 'priority:P3' }] } };
  const failedHead = 'c'.repeat(40);
  const failedCommit = { ...pr.commits.nodes[0].commit, oid: failedHead, statusCheckRollup: {
    contexts: { nodes: [{ ...gateContext, state: 'FAILURE' }], pageInfo: { hasNextPage: false } },
  } };
  const { rows } = await sweep({ nodes: [p2, p3, { ...pr, mergeStateStatus: 'BEHIND' }] });
  assert.deepEqual(rows.map(row => row.decision), ['none', 'none', 'arm']);
  assert.deepEqual(rows.slice(0, 2).map(row => row.reason), ['waits-for-higher-priority', 'waits-for-higher-priority']);
  const { rows: clean } = await sweep({ nodes: [pr] });
  assert.equal(clean[0].decision, 'arm');
  for (const higher of [
    { ...pr, headRefOid: failedHead, commits: { nodes: [{ commit: failedCommit }] } },
    { ...pr, isDraft: true },
    withLabel('hold'),
  ]) {
    const { rows: blocked } = await sweep({ nodes: [p2, p3, higher] });
    assert.deepEqual(blocked.map(row => row.decision), ['arm', 'arm', 'none']);
  }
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

test('main accepts a skipped standalone macOS push covered by the train', async () => {
  const path = '.github/workflows/macos-distribution.yml';
  const skip = { ...mainPush, path, id: 99, conclusion: 'skipped' };
  const train = { ...mainPush, path: '.github/workflows/train.yml', id: 100 };
  const job = { name: 'hosted-macos-distribution / neutral-build', started_at: '2026-12-19T07:00:00Z', runner_name: 'GitHub Actions 1', status: 'completed', conclusion: 'success' };
  for (const [evidence, expected, trainJobs = [job]] of [
    [[skip, train], 'arm'],
    [[skip, { ...train, conclusion: 'failure' }], 'none', [{ ...job, conclusion: 'failure' }]],
    [[skip, { ...train, conclusion: 'cancelled' }], 'none', [{ ...job, conclusion: 'cancelled' }]],
    [[skip, train], 'none', [{ ...job, name: 'plan' }]],
    [[skip], 'none'],
    [[skip, { ...train, conclusion: 'skipped' }], 'none'],
    [[{ ...skip, path: '.github/workflows/desktop.yml' }, train], 'none'],
    [[{ ...skip, path: '.github/workflows/repo-checks.yml' }, train], 'none'],
    [[{ ...skip, conclusion: 'failure' }, train], 'none'],
  ]) {
    const { rows: [row] } = await sweep({ runs: [...greenRuns, ...evidence], trainJobs });
    assert.equal(row.decision, expected, evidence.map(run => `${run.path} ${run.conclusion}`).join(', '));
  }
});

test('cancelled train before the covering job starts is not coverage', async () => {
  const skip = { ...mainPush, path: '.github/workflows/macos-distribution.yml', id: 99, conclusion: 'skipped' };
  const train = { ...mainPush, path: '.github/workflows/train.yml', id: 100, conclusion: 'cancelled' };
  const job = { name: 'hosted-macos-distribution / neutral-build', started_at: '2026-12-19T07:00:00Z', runner_name: '', status: 'completed', conclusion: 'cancelled' };
  for (const trainJobs of [[], [job]]) {
    const { rows: [row] } = await sweep({ runs: [...greenRuns, skip, train], trainJobs });
    assert.equal(row.decision, 'none');
    assert.equal(row.reason, 'main red or unknown main state');
  }
});

test('a skipped U14 push needs its own passing step in the shared macOS train job', async () => {
  const skip = { ...mainPush, path: '.github/workflows/u14-macos.yml', id: 99, conclusion: 'skipped' };
  const train = { ...mainPush, path: '.github/workflows/train.yml', id: 100 };
  const covering = { name: 'u14-macos-skeleton', started_at: '2026-12-19T07:01:00Z', status: 'completed', conclusion: 'success' };
  const unrelated = { ...covering, name: 'u10-candidate' };
  const shared = { name: 'hosted-mac-evidence', started_at: '2026-12-19T07:00:00Z', runner_name: 'GitHub Actions 1', status: 'completed', conclusion: 'success' };
  for (const [job, expected, scenario] of [
    [{ ...shared, steps: [unrelated, covering] }, 'arm', 'covering step ran'],
    [{ ...shared, name: 'hosted-u14-macos / macos-skeleton' }, 'arm', 'legacy reusable job ran'],
    [{ ...shared, steps: [unrelated] }, 'none', 'only an unrelated step ran'],
    [{ ...shared, steps: [{ ...covering, conclusion: 'skipped' }] }, 'none', 'covering step skipped'],
    [{ ...shared, steps: [{ ...covering, started_at: null, conclusion: 'cancelled' }] }, 'none', 'covering step never started'],
    [{ ...shared, runner_name: '', steps: [covering] }, 'none', 'shared job never got a runner'],
  ]) {
    const { rows: [row] } = await sweep({ runs: [...greenRuns, skip, train], trainJobs: [job] });
    assert.equal(row.decision, expected, scenario);
    if (expected === 'none') assert.equal(row.reason, 'main red or unknown main state', scenario);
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
