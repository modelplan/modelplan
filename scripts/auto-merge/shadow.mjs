// SPDX-License-Identifier: MIT
// Admission decision: the lander (async.mjs) submits on it, and the read-only shadow report compares it with the queue.
import { decide, OVERLAP_LABEL, ownPr, parseSwitch, priority, releaseFrozen, requiredChecks, trustedPr } from './decide.mjs';
import { trialDecision, trialEligibility } from './trial.mjs';
import { completeRollup, errorCode, LIST as MAIN_LIST } from './arm.mjs';
import resultNames from '../ci-ok/results.json' with { type: 'json' };
import { client } from '../merge-gates/github.mjs';
import { dataSyncProblem, dataSyncRunId, FILE_LIST_LIMIT, QUEUE_WORKFLOWS } from '../merge-gates/rules.mjs';
import { readDataSyncEvidence } from '../merge-gates/codex.mjs';
import { gateCovers, lastRelease } from '../merge-gates/release.mjs';
import { all, bindQueueRemoval, removalHistory } from './queue-removals.mjs';
import { readMacRetry } from './mac-retry.mjs';
import { failingStep, SETUP_STEPS } from '../train/red.mjs';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const SHA = /^[0-9a-f]{40}$/;
// arm.mjs's main-only listing; the comparison also includes other open PRs.
const LIST = MAIN_LIST.replace('baseRefName: "main", ', '');
const OBSERVE = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
  pullRequest(number: $number) { headRefOid state isInMergeQueue autoMergeRequest { enabledAt } } } }`;
const labels = pr => (pr.labels?.nodes ?? []).map(l => l.name);
export const fix = pr => labels(pr).includes('queue-unblock');
const safe = v => String(v ?? '').replace(/[^\w .,:/@#=()\[\]-]/g, '?').slice(0, 200);
// The only trusted publisher of the modelplan-gates status.
export const GATE_CREATOR = Object.freeze({ login: 'modelplan-gates[bot]', id: 364911924 });
const greenGate = statuses => {
  // REST status history is newest first. Never fall back to an older success or to another publisher.
  const gate = statuses?.find(s => s.context === 'modelplan-gates');
  return gate?.state === 'success' && gate.creator?.login === GATE_CREATOR.login && gate.creator?.id === GATE_CREATOR.id ? gate : null;
};

export function repeatedFailure(failures, head) {
  const seen = new Map();
  for (const f of failures ?? []) {
    if (f.head !== head || !SHA.test(f.group) || !f.workflow || !f.job || !f.step) continue;
    const key = JSON.stringify([f.workflow, f.job, f.step]);
    const groups = seen.get(key) ?? new Set();
    groups.add(f.group);
    if (groups.size >= 2) return { workflow: safe(f.workflow), job: safe(f.job), step: safe(f.step), groups: [...groups] };
    seen.set(key, groups);
  }
  return null;
}

// #3183: the head of a data mirror PR when the merge gate's own data-sync admission (dataSyncProblem) holds for it, else null.
// The verdict is not read here: which review a mirror needs is the gate's decision, and admission() requires the gate's
// success at the same head. A failed read throws, like every other evidence read.
export async function admittedMirrorHead(gh, pr) {
  if (ownPr(pr) || pr.isCrossRepository) return null;
  const live = await gh.get(`/pulls/${pr.number}`);
  if (live.head.sha !== pr.headRefOid || !dataSyncRunId(live)) return null;
  const { items: files, complete } = await gh.pages(`/pulls/${pr.number}/files`, undefined, FILE_LIST_LIMIT);
  if (!complete || files.length !== live.changed_files) return null;
  const sync = await readDataSyncEvidence(gh, live);
  return dataSyncProblem({ pr: live, files, sync, requireVerdict: false }) ? null : live.head.sha;
}

export function admission(pr, ctx) {
  const trial = trialDecision(pr, ctx);
  if (trial) return trial;
  // Reuse decide.mjs's readiness and trust decision with the scope enabled; async.mjs applies the switch scope.
  const readiness = { ...ctx, sw: parseSwitch('on') };
  const base = decide({ ...pr, isInMergeQueue: false, autoMergeRequest: null }, readiness);
  const trusted = pr.state === 'OPEN' && pr.baseRefName === 'main' && trustedPr(pr, ctx);
  const block = (why, extra = {}) => ({ action: trusted && pr.autoMergeRequest && !pr.isInMergeQueue ? 'disarm' : 'none', why, ...extra });
  // decide() also checks identity, head, review, conflict, hold and required rules.
  // Never propose withdrawal for an untrusted PR or an already queued entry.
  const existing = decide(pr, readiness);
  const failure = repeatedFailure(ctx.failures, pr.headRefOid);
  if (!ctx.force && failure && trusted) return block('repeated queue failure; changed head required', { failure });
  if (base.action !== 'arm') return existing.action === 'disarm' ? existing : block(base.why, base.awaitsGate ? { awaitsGate: true } : {});
  const gate = greenGate(ctx.statuses);
  if (!gate) return block('modelplan-gates missing trusted success');
  // #2545: not ready until the gate was evaluated after the last release, which publishes a status and so wakes the lander. That
  // is a wait, not a refusal: it withdraws no earlier request, and async.mjs keeps no evidence of it.
  if (!gateCovers(gate, lastRelease(pr.releases))) return { action: 'none', why: 'modelplan-gates was not evaluated after the last release', awaitsGate: true };
  if (labels(pr).includes(OVERLAP_LABEL)) return block('overlap label');
  if (priority(pr) <= 1) {
    if (ctx.fixFirst !== false && !fix(pr)) return block('queue-unblock first');
    if (ctx.higherPriority !== false) return block('higher priority eligible head first');
  }
  return base;
}

export function shadowRecord(pr, decision, observed, at = new Date().toISOString()) {
  return { version: 1, pr: pr.number, head: pr.headRefOid, at, isDraft: pr.isDraft, decision: decision.action, reason: safe(decision.why),
    ...(decision.failure ? { failure: decision.failure } : {}), observed };
}

// A snapshot is a comparison with actual queue/auto-merge state, not a claim about why the current lander waited.
export function report(records) {
  const heads = new Map();
  for (const row of records) {
    if (row.version !== 1 || !Number.isSafeInteger(row.pr) || !SHA.test(row.head) || !['arm', 'none', 'disarm'].includes(row.decision) || !['admitted', 'waiting'].includes(row.observed)) continue;
    const key = `${row.pr}:${row.head}`;
    // Keep the first observation of each head, independent of file order.
    if (!heads.has(key) || row.at < heads.get(key).at) heads.set(key, row);
  }
  const sample = [...heads.values()].sort((a, b) => a.at.localeCompare(b.at) || a.pr - b.pr);
  const mismatchDirections = { 'shadow-allows/current-blocks': 0, 'shadow-blocks/current-allows': 0 };
  const mismatches = [];
  let admissions = 0, drafts = 0, unknownDraftState = 0;
  for (const row of sample) {
    if (row.observed === 'admitted') admissions++;
    // Older records identify drafts only when the readiness decision named the reason.
    if (row.isDraft === true || (row.isDraft == null && ['draft', 'armed but draft'].includes(row.reason))) drafts++;
    else if (typeof row.isDraft !== 'boolean') unknownDraftState++;
    if ((row.decision === 'arm') === (row.observed === 'admitted')) continue;
    const direction = row.decision === 'arm' ? 'shadow-allows/current-blocks' : 'shadow-blocks/current-allows';
    mismatchDirections[direction]++;
    mismatches.push({ ...row, direction });
  }
  return {
    heads: sample.length, target: 50, complete: sample.length >= 50,
    admissions, drafts, unknownDraftState,
    differences: mismatches.length, matches: sample.length - mismatches.length, mismatchDirections, mismatches, sample,
  };
}

export async function queueEvidence(gh, pr, repo, now = Date.now()) {
  const failures = [];
  const nodes = [];
  const groups = new Map();
  for (const removal of await removalHistory(gh, pr, repo)) {
    const { event, runs } = await bindQueueRemoval(gh, pr, removal, repo);
    nodes.push(event);
    const group = removal.beforeCommit?.oid;
    if (removal.reason !== 'failed_checks') continue;
    groups.set(event, { group, runs });
    for (const r of runs) {
      if (r.status !== 'completed' || r.conclusion !== 'failure' || !QUEUE_WORKFLOWS.includes(r.path)) continue;
      const resultName = resultNames[r.path];
      for (const job of await gh.runJobs(r)) {
        // A producer's final job reports upstream status without independent product-failure evidence.
        if (job.conclusion !== 'failure' || (resultName && (job.name === resultName || job.name === 'result'))) continue;
        const step = failingStep(job);
        if (step && !SETUP_STEPS.some(re => re.test(step))) failures.push({ head: pr.headRefOid, group, workflow: r.path, job: job.name, step });
      }
    }
  }
  const judged = { ...pr, timelineItems: { ...pr.timelineItems, nodes } };
  return { pr: await readMacRetry(gh, judged, repo, groups, now), failures };
}

export async function runShadow(env, { gh = client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY }), out = console.log } = {}) {
  const repo = env.GITHUB_REPOSITORY;
  const [owner, name] = repo.split('/');
  const vars = { owner, name };
  const required = requiredChecks(await gh.get('/rules/branches/main'));
  const prs = [];
  for (let after = null; ;) {
    const page = (await gh.graphql(LIST, { ...vars, after })).repository.pullRequests;
    prs.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) break;
    after = page.pageInfo.endCursor;
  }
  const releaseFreeze = releaseFrozen(env.RELEASE_FREEZE);
  const headEvidence = new Map();
  const candidates = [];
  for (const pr of prs) {
    const head = pr.headRefOid;
    if (!SHA.test(head)) continue;
    const commit = pr.commits?.nodes?.[0]?.commit;
    const rollup = !pr.isDraft && commit?.oid === head ? commit.statusCheckRollup?.contexts : null;
    let candidate = pr;
    if (rollup) {
      if (!headEvidence.has(head)) headEvidence.set(head, {
        contexts: await completeRollup(gh, vars, head, rollup, () => delay(1000)),
        statuses: await all(gh, `/commits/${head}/statuses`),
      });
      const statusCheckRollup = { contexts: headEvidence.get(head).contexts };
      candidate = { ...pr, commits: { nodes: [{ commit: { ...commit, statusCheckRollup } }] } };
    }
    const evidence = await queueEvidence(gh, candidate, repo);
    const ctx = { repo, required, mirrorHead: await admittedMirrorHead(gh, pr), trialEligible: await trialEligibility(gh, pr), statuses: headEvidence.get(head)?.statuses, failures: evidence.failures, releaseFreeze, higherPriority: false, higherWaiting: false, fixFirst: false };
    candidates.push({ pr: evidence.pr, ctx, initial: admission(evidence.pr, ctx) });
  }
  const eligible = candidates.filter(c => c.initial.action === 'arm' && !c.pr.isInMergeQueue && !c.pr.autoMergeRequest);
  const fixFirst = eligible.some(c => fix(c.pr));
  const higherWaiting = candidates.some(c => priority(c.pr) <= 1 && c.initial.action === 'arm' && !c.pr.isInMergeQueue);
  const at = new Date().toISOString();
  const records = [];
  for (const { pr, ctx } of candidates) {
    const higherPriority = eligible.some(c => priority(c.pr) < priority(pr));
    const d = admission(pr, { ...ctx, higherPriority, higherWaiting, fixFirst });
    const fresh = (await gh.graphql(OBSERVE, { ...vars, number: pr.number })).repository.pullRequest;
    // A moved head cannot be compared to the preceding decision. A later sweep will evaluate it.
    if (!fresh || fresh.headRefOid !== pr.headRefOid || fresh.state !== 'OPEN') continue;
    const row = shadowRecord(pr, d, fresh.isInMergeQueue || fresh.autoMergeRequest ? 'admitted' : 'waiting', at);
    row.observedAt = new Date().toISOString();
    records.push(row);
    out(`LANDER_SHADOW ${JSON.stringify(row)}`);
  }
  return records;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    if (process.argv[2] === '--report') {
      const rows = process.argv.slice(3).flatMap(file => readFileSync(file, 'utf8').split(/\r?\n/).flatMap(line => {
        const marker = line.indexOf('LANDER_SHADOW ');
        if (marker < 0) return [];
        return [JSON.parse(line.slice(marker + 'LANDER_SHADOW '.length))];
      }));
      const result = report(rows);
      console.log(JSON.stringify(result, null, 2));
      if (!result.complete) process.exitCode = 1;
    } else await runShadow(process.env);
  } catch (e) {
    console.error(`shadow evidence unavailable (${errorCode(e)})`);
    process.exitCode = 1;
  }
}
