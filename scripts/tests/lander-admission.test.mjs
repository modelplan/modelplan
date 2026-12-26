// SPDX-License-Identifier: MIT
// The lander's admission of one head and the evidence it reads (scripts/auto-merge/admission.mjs, trial.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { trialEligibility } from '../auto-merge/trial.mjs';
import { admission, queueEvidence, repeatedFailure } from '../auto-merge/admission.mjs';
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
