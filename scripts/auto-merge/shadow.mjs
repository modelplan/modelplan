// SPDX-License-Identifier: MIT
// Read-only admission proposal. The active lander's mutation path is deliberately independent.
import { decide, parseSwitch, priority, releaseFrozen, requiredChecks } from './decide.mjs';
import { ROLLUP_NODES, ROLLUP_PAGE_INFO, errorCode, listQuery } from './arm.mjs';
import { FINAL_JOB, producerSpec } from '../ci-ok/judge.mjs';
import { client } from '../merge-gates/github.mjs';
import { ciState, QUEUE_WORKFLOWS, queuePrOf, SUCCESS, TRUSTED } from '../merge-gates/rules.mjs';
import { HOSTED_MAC_LEGS, legSkip } from '../merge-gates/hosted.mjs';
import { failingStep, SETUP_STEPS } from '../train/red.mjs';
import { SHARED_MAC_LEGS, stem } from '../train/shared-mac.mjs';
import { parseWorkflowYaml } from '../workflow-policy.mjs';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const SHA = /^[0-9a-f]{40}$/;
// The active lander queries main only; comparison also includes other open PRs.
const LIST = listQuery(true).replace('baseRefName: "main", ', '');
const ROLLUP_PAGE = `query($owner: String!, $name: String!, $head: GitObjectID!, $after: String!) {
  repository(owner: $owner, name: $name) { object(oid: $head) { ... on Commit {
    statusCheckRollup { contexts(first: 100, after: $after) { ${ROLLUP_PAGE_INFO} ${ROLLUP_NODES} } }
  } } } }`;
const OBSERVE = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
  pullRequest(number: $number) { headRefOid state isInMergeQueue autoMergeRequest { enabledAt } } } }`;
const SHADOW_WORKFLOW = '.github/workflows/lander-shadow.yml';
const TRAIN_WORKFLOW = '.github/workflows/train.yml';
const PUSH_TITLE = /^lander shadow main push from ([0-9a-f]{40})$/;
const labels = pr => (pr.labels?.nodes ?? []).map(l => l.name);
const fix = pr => labels(pr).includes('queue-unblock');
const safe = v => String(v ?? '').replace(/[^\w .,:/@#=()\[\]-]/g, '?').slice(0, 200);
const gateGreen = statuses => {
  // REST status history is newest first. Never fall back to an older success or to another publisher.
  const gate = statuses?.find(s => s.context === 'modelplan-gates');
  return gate?.state === 'success' && gate.creator?.login === 'modelplan-gates[bot]' && gate.creator?.id === 364911924;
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

export function admission(pr, ctx) {
  // Reuse the legacy readiness and trust decision with the scope enabled for observation only.
  const base = decide({ ...pr, isInMergeQueue: false, autoMergeRequest: null }, { ...ctx, sw: parseSwitch('on'), force: false });
  const trusted = pr.state === 'OPEN' && pr.baseRefName === 'main' && !pr.isCrossRepository && pr.headRepository?.nameWithOwner === ctx.repo
    && pr.author?.login === TRUSTED.login && Number(pr.author?.databaseId) === TRUSTED.id;
  const block = (why, extra = {}) => ({ action: trusted && pr.autoMergeRequest && !pr.isInMergeQueue ? 'disarm' : 'none', why, ...extra });
  // The legacy function also checks identity, head, review, conflict, hold and required rules.
  // Never propose withdrawal for an untrusted PR or an already queued entry.
  const existing = decide(pr, { ...ctx, sw: parseSwitch('on'), force: false });
  const failure = repeatedFailure(ctx.failures, pr.headRefOid);
  if (failure && trusted) return block('repeated queue failure; changed head required', { failure });
  if (base.action !== 'arm') return existing.action === 'disarm' ? existing : block(base.why);
  if (!gateGreen(ctx.statuses)) return block('modelplan-gates missing trusted success');
  if (ctx.releaseFreeze !== false) return block('release freeze or unknown freeze state');
  if (labels(pr).includes('overlap')) return block('overlap label');
  if (ctx.mainRed !== false && !fix(pr)) return block('main red or unknown main state');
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

async function completeRollup(gh, vars, head, first) {
  const nodes = [];
  const seen = new Set();
  for (let page = first; ;) {
    if (!Array.isArray(page?.nodes) || typeof page.pageInfo?.hasNextPage !== 'boolean') throw new Error('incomplete status rollup');
    nodes.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) return { nodes };
    const after = page.pageInfo.endCursor;
    if (typeof after !== 'string' || !after || seen.has(after)) throw new Error('incomplete status rollup');
    seen.add(after);
    await delay(1000);
    const data = await gh.graphql(ROLLUP_PAGE, { ...vars, head, after });
    page = data.repository?.object?.statusCheckRollup?.contexts;
  }
}

async function all(gh, path, key) {
  const page = await gh.pages(path, key, 3000);
  if (!page.complete) throw new Error('incomplete evidence');
  return page.items;
}

// Cover the literal, segment wildcard and recursive suffix patterns used by the queue workflows.
// An unsupported filter cannot prove that an absent run was legitimately skipped.
function pathPattern(pattern) {
  if (typeof pattern !== 'string' || !/^[\w./*-]+$/.test(pattern)) return null;
  const recursive = pattern.endsWith('/**');
  const prefix = recursive ? pattern.slice(0, -3) : pattern;
  if (prefix.includes('**')) return null;
  const source = prefix.split('*').map(part => RegExp.escape(part)).join('[^/]*');
  return new RegExp(`^${source}${recursive ? '/.+' : ''}$`, 's');
}

function skippedByPaths(text, paths) {
  const push = parseWorkflowYaml(text).doc?.on?.push;
  const includes = push?.paths;
  const excludes = push?.['paths-ignore'];
  if (!!includes === !!excludes) return false;
  const filters = includes ?? excludes;
  if (!Array.isArray(filters) || !filters.length) return false;
  const patterns = filters.map(pathPattern);
  if (patterns.some(pattern => !pattern)) return false;
  const matches = path => patterns.some(pattern => pattern.test(path));
  return includes ? !paths.some(matches) : paths.every(matches);
}

function readWorkflowAt(sha, path) {
  return execFileSync('git', ['show', `${sha}:${path}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

function coveringLegStarted(leg, trainJobs) {
  // The jobs API can report started_at even for jobs cancelled while waiting for a runner.
  const started = job => job.runner_name && Number.isFinite(Date.parse(job.started_at)) && job.conclusion !== 'skipped';
  const workflow = stem(leg.workflow);
  const shared = SHARED_MAC_LEGS[`${workflow}:${leg.key}`];
  const sharedJob = shared && trainJobs.find(job => job.name === shared.job);
  if (sharedJob) {
    return started(sharedJob) && sharedJob.steps?.some(step => step.name === shared.step &&
      (step.status === 'in_progress' || step.status === 'completed') && step.conclusion !== 'skipped' &&
      Date.parse(step.started_at) >= Date.parse(sharedJob.started_at));
  }
  const caller = `hosted-${workflow} / `;
  return trainJobs.some(job => job.name?.startsWith(caller) && leg.name.test(job.name.slice(caller.length)) && started(job));
}

function trainCoversPush(path, sha, readWorkflow, trainJobs) {
  const legs = HOSTED_MAC_LEGS.filter(leg => leg.workflow === path && !leg.keepsPush);
  if (!legs.length || !legs.every(leg => coveringLegStarted(leg, trainJobs))) return false;
  try {
    const jobs = parseWorkflowYaml(readWorkflow(sha, path)).doc?.jobs ?? {};
    return legs.every(leg => Object.hasOwn(jobs, leg.key)) && Object.entries(jobs).every(([key, job]) => {
      const condition = String(job?.if ?? '').replace(/^\s*\$\{\{\s*|\s*}}\s*$/g, '');
      // Queue-only bookkeeping has no push job to cover.
      if (key === 'queue-scope') return condition === "github.event_name == 'merge_group'";
      if (key === 'mac-tail') return condition === "!cancelled() && !failure() && github.event_name == 'merge_group' && vars.QUEUE_MAC_MODE != 'train'";
      return legs.some(leg => leg.key === key && condition.endsWith(` && ${legSkip(leg)}`));
    });
  } catch {
    return false;
  }
}

async function mainPushRed(gh, repo, sha, readWorkflow) {
  const runs = (await all(gh, `/actions/runs?head_sha=${sha}&branch=main&event=push`, 'workflow_runs'))
    .filter(run => run.head_sha === sha && run.head_branch === 'main' && run.event === 'push' && run.head_repository?.full_name === repo)
    .sort((a, b) => a.id - b.id);
  const latest = new Map(runs.map(run => [run.path, run]));
  const train = latest.get(TRAIN_WORKFLOW);
  let trainJobs;
  const missing = [];
  for (const path of QUEUE_WORKFLOWS) {
    const run = latest.get(path);
    if (!run) missing.push(path);
    else if (run.status !== 'completed' || run.conclusion !== 'success') {
      if (!train || train.conclusion === 'skipped' || run.conclusion !== 'skipped') return true;
      trainJobs ??= await gh.runJobs(train);
      if (!(trainCoversPush(path, sha, readWorkflow, trainJobs) && ciState([run], [], { required: [path] }).state === SUCCESS)) return true;
    }
  }
  if (!missing.length) return false;

  // The push payload supplies the actual base, which can precede several first-parent commits.
  const before = PUSH_TITLE.exec(latest.get(SHADOW_WORKFLOW)?.display_title)?.[1];
  if (!before || /^0+$/.test(before)) return true;
  const diff = await gh.get(`/compare/${before}...${sha}`);
  // GitHub caps compare filenames at 300. A truncated diff cannot prove a workflow was out of scope.
  if (diff.status !== 'ahead' || !Number.isSafeInteger(diff.total_commits) || diff.total_commits > 1000 ||
      !Array.isArray(diff.files) || diff.files.length >= 300 || diff.files.some(file => typeof file?.filename !== 'string')) return true;
  const paths = diff.files.flatMap(file => [file.filename, file.previous_filename].filter(Boolean));
  return missing.some(path => {
    try {
      return !skippedByPaths(readWorkflow(sha, path), paths);
    } catch {
      return true;
    }
  });
}

// GitHub's removal event beforeCommit can name the combined queue commit. Bind its second parent to the PR head
// and require a matching queue branch run. This distinguishes a retry of the same head from a new head.
export async function queueEvidence(gh, pr, repo) {
  const failures = [];
  const nodes = [];
  for (const removal of pr.timelineItems?.nodes ?? []) {
    const group = removal.beforeCommit?.oid;
    if (removal.reason === 'merged' || !SHA.test(group) || group === pr.headRefOid) {
      nodes.push(removal);
      continue;
    }
    const commit = await gh.get(`/commits/${group}`);
    if (commit.parents?.length !== 2 || commit.parents[1].sha !== pr.headRefOid) {
      nodes.push(removal);
      continue;
    }
    const runs = (await all(gh, `/actions/runs?head_sha=${group}`, 'workflow_runs')).filter(r =>
      r.head_sha === group && r.event === 'merge_group' && r.head_repository?.full_name === repo && queuePrOf(r.head_branch) === pr.number);
    if (!runs.length) {
      // Without GitHub evidence of a queue group, preserve the conservative date fallback for a removal.
      nodes.push({ ...removal, beforeCommit: null });
      continue;
    }
    nodes.push({ ...removal, beforeCommit: { oid: pr.headRefOid } });
    if (removal.reason !== 'failed_checks') continue;
    for (const r of runs) {
      if (r.status !== 'completed' || r.conclusion !== 'failure' || !QUEUE_WORKFLOWS.includes(r.path)) continue;
      const producer = producerSpec(r.path);
      for (const job of await gh.runJobs(r)) {
        // A producer's final job reports upstream status without independent product-failure evidence.
        if (job.conclusion !== 'failure' || (producer && job.name === FINAL_JOB)) continue;
        const step = failingStep(job);
        if (step && !SETUP_STEPS.some(re => re.test(step))) failures.push({ head: pr.headRefOid, group, workflow: r.path, job: job.name, step });
      }
    }
  }
  return { pr: { ...pr, timelineItems: { ...pr.timelineItems, nodes } }, failures };
}

export async function runShadow(env, { gh = client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY }), out = console.log, readWorkflow = readWorkflowAt } = {}) {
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
  const main = await gh.get('/branches/main');
  const mainSha = main.commit.sha;
  // Main push failures are a stop; train-red and post-merge-red issues are advisory under their own contracts.
  const mainRed = !SHA.test(mainSha) || await mainPushRed(gh, repo, mainSha, readWorkflow);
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
        contexts: await completeRollup(gh, vars, head, rollup),
        statuses: await all(gh, `/commits/${head}/statuses`),
      });
      const statusCheckRollup = { contexts: headEvidence.get(head).contexts };
      candidate = { ...pr, commits: { nodes: [{ commit: { ...commit, statusCheckRollup } }] } };
    }
    const evidence = await queueEvidence(gh, candidate, repo);
    const ctx = { repo, required, statuses: headEvidence.get(head)?.statuses, failures: evidence.failures, mainRed, releaseFreeze, higherPriority: false, higherWaiting: false, fixFirst: false };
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
