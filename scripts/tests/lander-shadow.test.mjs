// SPDX-License-Identifier: MIT
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trialEligibility } from '../auto-merge/trial.mjs';
import { admission, queueEvidence, repeatedFailure, report, runShadow, shadowRecord } from '../auto-merge/shadow.mjs';
const head = 'a'.repeat(40);
const repo = 'modelplan/modelplan';
const gate = { context: 'modelplan-gates', state: 'success', creator: { login: 'modelplan-gates[bot]', id: 364911924 } };
const gateContext = { __typename: 'StatusContext', context: 'modelplan-gates', state: 'SUCCESS' };
const pr = { releases: { nodes: [], pageInfo: { hasPreviousPage: false } }, number: 1907, state: 'OPEN', isDraft: false, mergeStateStatus: 'CLEAN', baseRefName: 'main', headRefOid: head, headRepository: { nameWithOwner: repo }, author: { login: 'guanbear', databaseId: 11829005 }, labels: { nodes: [{ name: "priority:P1" }] }, commits: { nodes: [{ commit: { oid: head, committedDate: '2026-12-18T00:00:00Z', statusCheckRollup: { contexts: { nodes: [gateContext], pageInfo: { hasNextPage: false } } } } }] } };
const ctx = { repo, required: ['modelplan-gates'], statuses: [gate], releaseFreeze: false, higherPriority: false, higherWaiting: false, fixFirst: false, failures: [] };
const withLabel = name => ({ ...pr, labels: { nodes: [{ name: "priority:P1" }, { name }] } });
test('admission requires the exact gate publisher and preserves legacy checks', () => {
  assert.equal(admission(pr, ctx).action, 'arm');
  for (const statuses of [[], [{ ...gate, creator: { login: 'github-actions[bot]', id: 41898282 } }], [{ ...gate, state: 'pending' }, gate]]) assert.equal(admission(pr, { ...ctx, statuses }).action, 'none');
  assert.equal(admission(withLabel('hold'), ctx).action, 'none');
  assert.equal(admission({ ...pr, autoMergeRequest: {}, commits: { nodes: [] } }, ctx).action, 'disarm');
});
test('freeze, overlap, priority and fix-first stop ordinary admission', () => {
  for (const policy of [{ releaseFreeze: true }, { higherPriority: true }, { fixFirst: true }]) assert.equal(admission(pr, { ...ctx, ...policy }).action, 'none');
  assert.equal(admission(withLabel('overlap'), ctx).action, 'none');
  assert.equal(admission(withLabel('queue-unblock'), { ...ctx, fixFirst: true }).action, 'arm');
  assert.equal(admission(withLabel('queue-unblock'), { ...ctx, releaseFreeze: true }).action, 'none');
});
test('#1907 repeated Linux native-partition failure requires a new head', () => {
  const failures = [1, 2, 3].map(n => ({ head, group: String(n).repeat(40), workflow: '.github/workflows/desktop.yml', job: 'Linux', step: 'native-partition' }));
  assert.equal(repeatedFailure(failures, head).step, 'native-partition');
  assert.equal(repeatedFailure([failures[0], failures[0]], head), null);
  assert.equal(repeatedFailure(failures, 'b'.repeat(40)), null);
  const d = admission(pr, { ...ctx, failures });
  assert.equal(d.action, 'none');
  assert.equal(d.failure.step, 'native-partition');
  assert.equal(admission(pr, { ...ctx, failures, force: true }).action, 'arm');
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

async function sweep({ nodes = [pr], fresh = candidate => candidate, rollupPages = {}, releaseFreeze = "", trialFiles = [] } = {}) {
  const rollupReads = [];
  const statusReads = [];
  const listQueries = [];
  const gh = {
    get: async path => {
      const match = /^\/pulls\/(\d+)$/.exec(path);
      if (match) {
        const candidate = nodes.find(p => p.number === Number(match[1]));
        return { number: candidate.number, state: 'open', head: { sha: candidate.headRefOid },
          base: { sha: 'b'.repeat(40) }, changed_files: trialFiles.length };
      }
      assert.equal(path, '/rules/branches/main');
      return [{ type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'modelplan-gates' }] } }];
    },
    pages: async path => {
      if (/^\/pulls\/\d+\/files$/.test(path)) return { complete: true, items: trialFiles };
      assert.match(path, /^\/commits\/[0-9a-f]{40}\/statuses$/);
      statusReads.push(path);
      return { complete: true, items: [gate] };
    },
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
  const rows = await runShadow({ GITHUB_REPOSITORY: repo, RELEASE_FREEZE: releaseFreeze }, { gh, out: l => lines.push(l) });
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
    nodes: [candidate, { ...candidate, number: 1911 }],
    rollupPages: { second: page(100, 'third'), third: { nodes: [gateContext], pageInfo: { hasNextPage: false } } },
  });
  assert.deepEqual(rows.map(row => row.decision), ['arm', 'arm']);
  assert.deepEqual(rollupReads, [[head, 'second'], [head, 'third']]);
  assert.deepEqual(statusReads, [`/commits/${head}/statuses`]);
});

test('shadow sweep uses reads only and skips a head changed during collection', async () => {
  const { rows, lines } = await sweep({
    nodes: [pr, { ...pr, number: 1911 }],
    fresh: candidate => candidate.number === pr.number ? { ...candidate, isInMergeQueue: true } : { ...candidate, headRefOid: 'c'.repeat(40) },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].decision, 'arm');
  assert.equal(rows[0].observed, 'admitted');
  assert.equal(JSON.parse(lines[0].slice('LANDER_SHADOW '.length)).head, head);
});

test('shadow compares every open non-draft PR and reports waits-for-higher-priority in both directions', async () => {
  const held = { ...pr, number: 1911, labels: { nodes: [{ name: 'priority:P2' }] }, autoMergeRequest: {} };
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
  const p2 = { ...pr, number: 1911, labels: { nodes: [{ name: 'priority:P2' }] } };
  const p3 = { ...pr, number: 1909, labels: { nodes: [{ name: 'priority:P3' }] } };
  const { rows } = await sweep({ nodes: [p2, p3, { ...pr, isInMergeQueue: true }] });
  assert.deepEqual(rows.map(row => row.decision), ['arm', 'arm', 'arm']);
  const { rows: waiting } = await sweep({ nodes: [p2, p3, { ...pr, autoMergeRequest: {} }] });
  assert.deepEqual(waiting.slice(0, 2).map(row => row.reason), ['waits-for-higher-priority', 'waits-for-higher-priority']);
  const { rows: frozen } = await sweep({ nodes: [p2, p3], releaseFreeze: 'on' });
  assert.deepEqual(frozen.map(row => [row.decision, row.reason]), [['none', 'freeze'], ['none', 'freeze']]);
});

test('shadow counts a P1 as waiting when its admission decision is arm', async () => {
  const p2 = { ...pr, number: 1911, labels: { nodes: [{ name: 'priority:P2' }] } };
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

test('manual removal evidence requires the matching queue branch when the group contains the current head', async () => {
  const group = 'b'.repeat(40);
  const base = 'f'.repeat(40);
  const candidate = { ...pr, timelineItems: { nodes: [{ reason: 'manual', beforeCommit: { oid: group } }] } };
  const gh = {
    get: async () => ({ parents: [{ sha: base }, { sha: head }] }),
    pages: async () => ({ complete: true, items: [{
      event: 'merge_group', head_repository: { full_name: repo }, head_sha: group,
      head_branch: `gh-readonly-queue/main/pr-${pr.number + 1}-${base}`,
    }] }),
  };
  await assert.rejects(queueEvidence(gh, candidate, repo), /no matching merge-group evidence/);
  const changed = await queueEvidence(gh, { ...candidate, headRefOid: 'e'.repeat(40) }, repo);
  assert.equal(changed.pr.timelineItems.nodes[0].beforeCommit.oid, group);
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

test('#2565 trial eligibility requires a complete file list at the exact live head and base', async () => {
  const candidate = { ...pr, number: 2224, autoMergeRequest: {} };
  const meta = { number: 2224, state: 'open', head: { sha: head }, base: { sha: 'b'.repeat(40) }, changed_files: 1 };
  const ordinary = { filename: 'scripts/route-selectors.mjs', status: 'modified', additions: 1, deletions: 0, patch: '+change' };
  async function classify({ before = meta, after = meta, files = [ordinary], complete = true } = {}) {
    let reads = 0;
    const gh = {
      async get() { return reads++ === 0 ? before : after; },
      async pages() { return { items: files, complete }; },
    };
    return trialEligibility(gh, candidate);
  }
  assert.equal(await classify(), true);
  for (const options of [
    { after: { ...meta, head: { sha: 'c'.repeat(40) } } },
    { after: { ...meta, base: { sha: 'c'.repeat(40) } } },
    { before: { ...meta, changed_files: 2 }, after: { ...meta, changed_files: 2 } },
    { before: { ...meta, changed_files: 3000 }, after: { ...meta, changed_files: 3000 } },
    { files: [ordinary, ordinary], before: { ...meta, changed_files: 2 }, after: { ...meta, changed_files: 2 } },
    { complete: false },
    { files: [{ ...ordinary, additions: 2 }] },
    { files: [{ filename: 'scripts/other.mjs', previous_filename: 'cli/internal/consent/consent.go', status: 'renamed', additions: 0, deletions: 0 }] },
  ]) assert.equal(await classify(options), false, JSON.stringify(options));
  assert.equal(admission(candidate, { ...ctx, trialEligible: await classify() }).action, 'none');
  assert.equal(admission(candidate, { ...ctx, trialEligible: await classify({ complete: false }) }).action, 'disarm');
});

test('#2565 shadow sweep classifies trial requests at the live head', async () => {
  const candidate = { ...pr, number: 2224, autoMergeRequest: {} };
  const ordinary = await sweep({ nodes: [candidate], trialFiles: [{ filename: 'scripts/route-selectors.mjs', status: 'modified', additions: 1, deletions: 0, patch: '+change' }] });
  assert.equal(ordinary.rows[0].decision, 'none');
  const sensitive = await sweep({ nodes: [candidate], trialFiles: [{ filename: 'cli/internal/consent/consent.go', status: 'modified', additions: 1, deletions: 0, patch: '+change' }] });
  assert.equal(sensitive.rows[0].decision, 'disarm');
});
