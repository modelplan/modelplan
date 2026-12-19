// SPDX-License-Identifier: MIT
import { ciState, QUEUE_WORKFLOWS, SUCCESS } from '../merge-gates/rules.mjs';
import { HOSTED_MAC_LEGS, legSkip } from '../merge-gates/hosted.mjs';
import { SHARED_MAC_LEGS, stem } from '../train/shared-mac.mjs';
import { parseWorkflowYaml } from '../workflow-policy.mjs';

const PUSH_WORKFLOW = '.github/workflows/lander-main-push.yml';
const SHADOW_WORKFLOW = '.github/workflows/lander-shadow.yml';
const TRAIN_WORKFLOW = '.github/workflows/train.yml';
const PUSH_TITLE = /^lander main push from ([0-9a-f]{40})$/;
const SHADOW_PUSH_TITLE = /^lander shadow main push from ([0-9a-f]{40})$/;
const UNFINISHED = new Set(['queued', 'in_progress', 'waiting', 'requested', 'pending']);
const FAILED = new Set(['failure', 'timed_out', 'action_required', 'startup_failure']);
const INTERRUPTED = new Set(['cancelled', 'skipped']);
const MAX_PUSHES = 32;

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

async function readWorkflowAt(gh, sha, path) {
  // The sparse checkout may lack this workflow or even the push's commit.
  const blob = await gh.get(`/contents/${path}?ref=${sha}`);
  if (blob?.type !== 'file' || blob.encoding !== 'base64' || typeof blob.content !== 'string')
    throw new Error('workflow content unavailable');
  return Buffer.from(blob.content, 'base64').toString('utf8');
}

function coveringLegPassed(leg, trainJobs) {
  // The jobs API can report started_at even for jobs cancelled while waiting for a runner.
  const passed = job => job.runner_name && Number.isFinite(Date.parse(job.started_at)) &&
    job.status === 'completed' && job.conclusion === 'success';
  const workflow = stem(leg.workflow);
  const shared = SHARED_MAC_LEGS[`${workflow}:${leg.key}`];
  const sharedJob = shared && trainJobs.find(job => job.name === shared.job);
  if (sharedJob) {
    return passed(sharedJob) && sharedJob.steps?.some(step => step.name === shared.step &&
      step.status === 'completed' && step.conclusion === 'success' &&
      Date.parse(step.started_at) >= Date.parse(sharedJob.started_at));
  }
  const caller = `hosted-${workflow} / `;
  return trainJobs.some(job => job.name?.startsWith(caller) && leg.name.test(job.name.slice(caller.length)) && passed(job));
}

async function deferredLegs(path, sha, readWorkflow) {
  const legs = HOSTED_MAC_LEGS.filter(leg => leg.workflow === path && !leg.keepsPush);
  if (!legs.length) return [];
  try {
    const jobs = parseWorkflowYaml(await readWorkflow(sha, path)).doc?.jobs ?? {};
    const deferred = legs.every(leg => Object.hasOwn(jobs, leg.key)) && Object.entries(jobs).every(([key, job]) => {
      const condition = String(job?.if ?? '').replace(/^\s*\$\{\{\s*|\s*}}\s*$/g, '');
      // Queue-only bookkeeping has no push job to cover.
      if (key === 'queue-scope') return condition === "github.event_name == 'merge_group'";
      if (key === 'mac-tail') return condition === "!cancelled() && !failure() && github.event_name == 'merge_group' && vars.QUEUE_MAC_MODE != 'train'";
      return legs.some(leg => leg.key === key && condition.endsWith(` && ${legSkip(leg)}`));
    });
    return deferred ? legs : [];
  } catch {
    return [];
  }
}

function runState(run) {
  if (UNFINISHED.has(run.status) && run.conclusion === null) return 'pending';
  if (run.status !== 'completed') return 'unknown';
  if (run.conclusion === 'success') return 'green';
  if (FAILED.has(run.conclusion)) return 'red';
  return 'unknown';
}

async function mainPushState(gh, repo, sha, readWorkflow) {
  const page = await gh.pages(`/actions/runs?head_sha=${sha}&branch=main&event=push`, 'workflow_runs', 3000);
  if (!page.complete) return { state: 'unknown' };
  const runs = page.items
    .filter(run => run.head_sha === sha && run.head_branch === 'main' && run.event === 'push' && run.head_repository?.full_name === repo)
    .sort((a, b) => a.id - b.id);
  const latest = new Map(runs.map(run => [run.path, run]));
  const train = latest.get(TRAIN_WORKFLOW);
  // A cancelled or skipped train has no authoritative result. Any required job that
  // already failed is still evidence of red, even before the train finishes.
  const trainState = train && (train.status === 'completed' && INTERRUPTED.has(train.conclusion) ? 'pending' : runState(train));
  const trainJobs = trainState === 'pending' && train.conclusion !== 'skipped' ? await gh.runJobs(train) : [];
  const missing = [];
  let red = trainState === 'red' || trainJobs.some(job => job.name !== 'shadow-scope' && runState(job) === 'red');
  let pending = trainState === 'pending';
  let unknown = trainState === 'unknown';
  let green = trainState === 'green';
  let completedTrainJobs;
  for (const path of QUEUE_WORKFLOWS) {
    const run = latest.get(path);
    if (!run) {
      missing.push(path);
      continue;
    }
    let state = runState(run);
    if (run.status === 'completed' && run.conclusion === 'skipped' &&
        train && ciState([run], [], { required: [path] }).state === SUCCESS) {
      const legs = await deferredLegs(path, sha, readWorkflow);
      if (legs.length) {
        if (trainState === 'green') {
          completedTrainJobs ??= await gh.runJobs(train);
          if (legs.every(leg => coveringLegPassed(leg, completedTrainJobs))) state = 'green';
        } else {
          state = trainState;
        }
      }
    }
    red ||= state === 'red';
    pending ||= state === 'pending';
    unknown ||= state === 'unknown';
    green ||= state === 'green';
  }
  if (unknown || (!red && !pending && !green)) return { state: 'unknown' };
  const state = red ? 'red' : pending ? 'pending' : 'green';
  if (!missing.length && state !== 'pending') return { state };

  // The push payload supplies the previous main head, even for a push with several commits.
  const marker = latest.get(PUSH_WORKFLOW);
  const before = marker ? PUSH_TITLE.exec(marker.display_title)?.[1] : SHADOW_PUSH_TITLE.exec(latest.get(SHADOW_WORKFLOW)?.display_title)?.[1];
  if (!before || before === sha || /^0+$/.test(before)) return { state: 'unknown' };
  const diff = await gh.get(`/compare/${before}...${sha}`);
  if (diff?.status !== 'ahead' || !Number.isSafeInteger(diff.total_commits) || diff.total_commits < 1)
    return { state: 'unknown' };
  if (!missing.length) return { state, before };

  // GitHub caps compare filenames at 300. A truncated diff cannot prove a workflow was out of scope.
  if (diff.total_commits > 1000 || !Array.isArray(diff.files) || diff.files.length >= 300 ||
      diff.files.some(file => typeof file?.filename !== 'string')) return { state: 'unknown' };
  const paths = diff.files.flatMap(file => [file.filename, file.previous_filename].filter(Boolean));
  for (const path of missing) {
    try {
      if (!skippedByPaths(await readWorkflow(sha, path), paths)) return { state: 'unknown' };
    } catch {
      return { state: 'unknown' };
    }
  }
  return { state, before };
}

// Keep the admission contract: false is green, true is confirmed red, null holds on unknown.
export async function mainPushRed(gh, repo, sha, readWorkflow = (head, path) => readWorkflowAt(gh, head, path)) {
  for (let i = 0; i < MAX_PUSHES; i++) {
    const { state, before } = await mainPushState(gh, repo, sha, readWorkflow);
    if (state === 'green') return false;
    if (state === 'red') return true;
    if (state === 'unknown') return null;
    sha = before;
  }
  return null;
}
