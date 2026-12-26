// SPDX-License-Identifier: MIT
// Admission of one head, for the lander (async.mjs): admission() decides it, and admittedMirrorHead() and queueEvidence()
// read the live evidence that the decision needs.
import { decide, OVERLAP_LABEL, ownPr, parseSwitch, priority, trustedPr } from './decide.mjs';
import { trialDecision } from './trial.mjs';
import resultNames from '../ci-ok/results.json' with { type: 'json' };
import { dataSyncProblem, dataSyncRunId, FILE_LIST_LIMIT, QUEUE_WORKFLOWS } from '../merge-gates/rules.mjs';
import { readDataSyncEvidence } from '../merge-gates/codex.mjs';
import { gateCovers, lastRelease } from '../merge-gates/release.mjs';
import { bindQueueRemoval, removalHistory } from './queue-removals.mjs';
import { readMacRetry } from './mac-retry.mjs';
import { failingStep, SETUP_STEPS } from '../train/red.mjs';

const SHA = /^[0-9a-f]{40}$/;
const labels = pr => (pr.labels?.nodes ?? []).map(l => l.name);
const fix = pr => labels(pr).includes('queue-unblock');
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
