// SPDX-License-Identifier: MIT
import resultNames from "../ci-ok/results.json" with { type: "json" };
import { HOSTED_RUNNER_GROUP, HOSTED_WORKFLOWS, MAC_PR_WORKFLOW, onHostedMac, unassignedGroup } from "./hosted.mjs";

export const NOT_ACQUIRED = "The job was not acquired by Runner of type hosted even after multiple attempts";
export const HOSTED_RETRY_WORKFLOWS = [
  ".github/workflows/mac-compile-runner-smoke.yml",
  ".github/workflows/macos-updater-compile.yml",
  ".github/workflows/mac-compile-pr.yml",
  ".github/workflows/quota-lock-macos.yml",
];
export const HOSTED_WAIT = "waiting for a hosted Mac";
export const HOSTED_ATTEMPTS = 6;
export const HOSTED_BUDGET_MS = 4 * 60 * 60 * 1000;
// #2248: leave ten minutes for the gate to report before the 180-minute merge queue timeout.
const QUEUE_RETRY_BUDGET_MS = 170 * 60_000;
const ACQUISITION_WINDOW_MS = 25 * 60_000;
// #2756: train.yml's last job. It only starts train-ok.yml, so it is no evidence: whatever became of it, no verdict, retry
// or fallback reads it. When it failed, the sweep starts the publisher (scripts/train/start-publisher.mjs).
export const PUBLISHER_JOB = "start-train-ok";
export const withoutPublisherJob = (jobs) => (jobs ?? []).filter((job) => job.name !== PUBLISHER_JOB);
const OK = new Set(["success", "skipped", "neutral"]);
export const retryJobs = (jobs) => jobs.filter((job) => job.status !== "completed" || !OK.has(job.conclusion));
// Its failure alone still makes GitHub conclude the train a failure.
export const onlyPublisherJobFailed = (jobs) => {
  const bad = retryJobs(jobs ?? []);
  return bad.length > 0 && bad.every((job) => job.name === PUBLISHER_JOB);
};

const unassigned = (job) => job?.status === "completed"
  && !job.runner_id && !job.runner_name && Array.isArray(job.steps) && job.steps.length === 0 && onHostedMac(job);

export const unstarted = (job) => unassigned(job) && job.conclusion === "cancelled";
export const trainUnstarted = (job) => unassigned(job) && ["cancelled", "failure"].includes(job.conclusion);

// #2751: an owner Mac took the job, and its job-started hook refused it (admission) before the commit was even checked out.
// GitHub records the hook as the step "Set up runner". Steps with always() still run and fail after it, so the conclusions of
// later steps say nothing; a checkout that was skipped does. Such a job measured nothing: the pool was unavailable to it.
// Anything less certain (no step record, a checkout that started, another first failure) stays a failure on the owner Mac.
const CHECKOUT = /^(?:Run actions\/checkout@|Check ?out\b)/i;
export function admissionRefused(job) {
  if (job?.status !== "completed" || job.conclusion !== "failure" || !job.runner_name || !Array.isArray(job.steps)) return false;
  if (!(job.labels ?? []).some((l) => /^self-hosted$/i.test(l)) || unassignedGroup(job.runner_group_name) || job.runner_group_name === HOSTED_RUNNER_GROUP) return false;
  const hook = job.steps.findIndex((s) => s.name === "Set up runner"), checkouts = job.steps.filter((s) => CHECKOUT.test(s.name));
  return hook >= 0 && job.steps[hook].conclusion === "failure" && job.steps.slice(0, hook).every((s) => s.name === "Set up job" && s.conclusion === "success")
    && checkouts.length > 0 && checkouts.every((s) => s.conclusion === "skipped");
}

export async function capacityNotes(gh, jobs, eligible = unstarted) {
  const candidates = new Set(jobs.filter(eligible).map((job) => job.id));
  const confirmed = await Promise.all([...candidates].map(async (id) => {
    const notes = await gh.get("/check-runs/" + id + "/annotations");
    return (notes ?? []).some((a) => a.message === NOT_ACQUIRED) ? id : null;
  }));
  return new Set(confirmed.filter((id) => id !== null));
}

export const isCapacityMiss = (job, notes, eligible = unstarted) => !job?.invalid && eligible(job) && notes.has(job.id);

// "mac pr" jobs that only report the Mac job's result: when it never got a Mac, they fail with it.
const MAC_PR_REPORTERS = new Set(["mac / verdict", "mac pr result", "design captures (report only)",
  "design captures (report only) - no Design-captures line"]);
// Decided by the run's path: with a run-name, a job's workflow_name is the run's title, not "mac pr".
const reportsOnly = (job, path) => String(path ?? "").split("@")[0] === MAC_PR_WORKFLOW && job.status === "completed" && MAC_PR_REPORTERS.has(job.name);

// The failed-jobs endpoint retries the entire failed set. Only use the capacity budget
// when every job it would retry is a confirmed acquisition miss.
export async function readCapacityOnly(gh, jobs, path) {
  const failed = retryJobs(jobs).filter((job) => !reportsOnly(job, path));
  if (!failed.length || !failed.every(unstarted)) return false;
  const notes = await capacityNotes(gh, failed);
  return failed.every((job) => isCapacityMiss(job, notes));
}

// #2790: the latest result of every job of a completed run, across all its attempts. A partial rerun may leave a job in an
// earlier attempt only. Attempts are joined by the full job name, because a rerun gives a job a new id. History that cannot be
// joined with certainty throws.
export async function readLatestJobs(gh, run) {
  if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) throw new Error("invalid run attempt: " + run.id);
  const latest = new Map();
  for (let n = 1; n <= run.run_attempt; n++) {
    const attempt = new Map();
    for (const job of await gh.runJobs({ ...run, run_attempt: n }, 1000, { historical: true })) {
      if (!job.name || !Number.isSafeInteger(job.id)) throw new Error("invalid job history: " + run.id);
      attempt.set(job.name, [...attempt.get(job.name) ?? [], job]);
    }
    for (const [name, jobs] of attempt) {
      // Of several jobs with one name, it is unknown which one was not rerun.
      if (jobs.length < (latest.get(name)?.length ?? 0)) throw new Error("ambiguous job history: " + run.id);
      latest.set(name, jobs);
    }
  }
  return [...latest.values()].flat();
}

// ci.yml calls every other queue workflow in one merge-group run (#2312). Its jobs then read "<family> / <job>", and the
// required "<family> result" jobs judge a family from outside the call.
export const SHARED_SCOPE_JOB = "shared-queue-scope";
export const SHARED_SCOPE_WORKFLOW = ".github/workflows/ci.yml";
export const DESKTOP_FAMILY = ".github/workflows/desktop.yml";
export const QUEUE_FAMILIES = Object.freeze([...new Set([...Object.keys(resultNames), ...HOSTED_WORKFLOWS])].filter((path) => path !== SHARED_SCOPE_WORKFLOW));
export const familyName = (path) => path.slice(".github/workflows/".length, -".yml".length);
const byPrefix = new Map(QUEUE_FAMILIES.map((path) => [familyName(path), path]));
const byResult = new Map(Object.entries(resultNames).map(([path, name]) => [name, path]));
// The workflow whose call holds this job; null for a job of ci.yml itself.
export function calledFamily(name) {
  const slash = String(name).indexOf(" / ");
  return slash > 0 ? byPrefix.get(name.slice(0, slash)) ?? null : null;
}
export const isSharedRun = (run, jobs = run?.jobs) => run?.path === SHARED_SCOPE_WORKFLOW && Array.isArray(jobs) && jobs.some((job) => job.name === SHARED_SCOPE_JOB);

const SMOKE_ATTEMPTS = 2;
const SHARED_SMOKE = "desktop / native-smoke";

export async function classifyHostedCapacity(gh, run, jobs) {
  if (run.event === "merge_group" && isSharedRun(run, jobs)) return classifyFamilies(gh, run, jobs);
  run.hostedCapacityOnly = await readCapacityOnly(gh, jobs, run.path);
  if (run.hostedCapacityOnly && run.event === "merge_group" && run.path === DESKTOP_FAMILY) {
    const failed = retryJobs(jobs);
    run.nativeSmokeCapacity = failed.length === 1 && failed[0].name === "native-smoke";
  }
}

// A shared run holds every family, so its conclusion and attempt number say nothing about one of them. Each family is
// classified from its own failed jobs, and each missed job counts its own misses: run.hostedFamilies[path] =
// {capacityOnly, smoke, misses: [{id, name, count, limit}]}, only for families with a failed job.
async function classifyFamilies(gh, run, jobs) {
  const failed = retryJobs(jobs);
  const names = new Set(failed.filter(unstarted).map((job) => job.name));
  const records = [];
  if (names.size) {
    for (let n = 1; n < run.run_attempt; n++) records.push(...await gh.runJobs({ ...run, run_attempt: n }, 1000, { historical: true }));
    records.push(...jobs);
  }
  // A partial rerun copies the jobs it leaves alone into the new attempt: another id and no annotation, but the same times.
  const time = (job) => `${job.started_at} ${job.completed_at}`;
  const notes = await capacityNotes(gh, records.filter((job) => names.has(job.name)));
  const misses = new Map([...names].map((name) => [name, new Set()]));
  for (const job of records) if (names.has(job.name) && isCapacityMiss(job, notes)) misses.get(job.name).add(time(job));
  const missed = (job) => unstarted(job) && misses.get(job.name).has(time(job));

  run.hostedFamilies = {};
  for (const job of failed) {
    const path = calledFamily(job.name) ?? byResult.get(job.name) ?? SHARED_SCOPE_WORKFLOW;
    const own = run.hostedFamilies[path] ??= { capacityOnly: true, smoke: false, misses: [] };
    if (!missed(job)) { own.capacityOnly = false; continue; }
    own.misses.push({ id: job.id, name: job.name, count: misses.get(job.name).size, limit: job.name === SHARED_SMOKE ? SMOKE_ATTEMPTS : HOSTED_ATTEMPTS });
  }
  const smoke = run.hostedFamilies[DESKTOP_FAMILY];
  if (smoke) smoke.smoke = smoke.capacityOnly && smoke.misses.length === 1 && smoke.misses[0].name === SHARED_SMOKE;
  run.hostedCapacityOnly = failed.length > 0 && failed.every(missed);
}

// One family of a shared run, in the shape the retry rules read for a run of its own.
export function familyRetry(run, path) {
  const own = run.hostedFamilies?.[path];
  return { ...run, hostedFamily: path, hostedCapacityOnly: own?.capacityOnly ?? false, nativeSmokeCapacity: own?.smoke ?? false,
    hostedMisses: own?.misses ?? [], hostedRetryStopped: own?.stopped ?? false };
}
export const familyRetries = (run) => Object.keys(run.hostedFamilies ?? {}).filter((path) => run.hostedFamilies[path].capacityOnly).map((path) => familyRetry(run, path));

export const canHaveCapacityMiss = (run) => run.status === "completed" && ["failure", "cancelled"].includes(run.conclusion);

export function hostedRetryDeadline(run) {
  const budget = run.event === "merge_group" ? QUEUE_RETRY_BUDGET_MS : HOSTED_BUDGET_MS;
  return Date.parse(run.created_at) + budget;
}

// How often the hosted Mac was missed: the run's attempts, or in a shared run the family's own misses.
const missCount = (run) => run.hostedMisses ? Math.max(...run.hostedMisses.map((miss) => miss.count)) : run.run_attempt;

export function hostedRetryDelay(run) {
  return 60_000 * 2 ** missCount(run);
}

// A retry admitted just before the cutoff can supersede the completed attempt while the gate reads it.
export function hostedRetryFailure(run, now) {
  if (run.hostedRetryStopped) return { why: "automatic retry stopped (see coordinator issue)" };
  if (run.hostedMisses ? run.hostedMisses.some((miss) => miss.count >= miss.limit)
    : run.run_attempt >= (run.nativeSmokeCapacity ? SMOKE_ATTEMPTS : HOSTED_ATTEMPTS)) return { why: "attempt limit reached" };
  const deadline = hostedRetryDeadline(run);
  const cutoff = run.event === "merge_group" ? { confirmAttempts: true } : {};
  if (now >= deadline) return { why: "time limit reached", ...cutoff };
  if (!Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1 ||
      !Number.isFinite(deadline) || !Number.isFinite(Date.parse(run.updated_at)))
    return { why: "automatic retry unavailable (missing run timing or attempt)" };
  const retryAt = Math.max(now, Date.parse(run.updated_at) + hostedRetryDelay(run));
  const acquisition = run.event === "merge_group" ? ACQUISITION_WINDOW_MS : 0;
  if (retryAt + acquisition >= deadline)
    return { why: "next retry falls outside the time limit", ...cutoff };
  return null;
}

export function hostedRetryStop(run, now) {
  return hostedRetryFailure(run, now)?.why ?? null;
}

export const hostedIncidentTitle = (run) => `Hosted Mac retry exhausted for run ${run.id}${run.hostedFamily ? ` (${familyName(run.hostedFamily)})` : ""}`;

export async function hostedIncident(gh, run) {
  const since = Number.isFinite(Date.parse(run.created_at)) ? `&since=${encodeURIComponent(run.created_at)}` : "";
  const issues = await gh.all(`/issues?state=all&creator=github-actions%5Bbot%5D${since}`);
  return issues.some((issue) => issue.user?.id === 41898282 && !issue.pull_request && issue.title === hostedIncidentTitle(run));
}

// Attach the same retry evidence for PR and merge-group judgments.
export async function readHostedRetry(gh, run, now = Date.now(), issuesGh = gh) {
  await classifyHostedCapacity(gh, run, run.jobs);
  if (run.hostedFamilies) {
    for (const own of familyRetries(run)) {
      run.hostedFamilies[own.hostedFamily].stopped = !hostedRetryStop(own, now) && await hostedIncident(issuesGh, own);
    }
    return;
  }
  if (run.hostedCapacityOnly) {
    run.hostedRetryStopped = false;
    if (!hostedRetryStop(run, now)) run.hostedRetryStopped = await hostedIncident(issuesGh, run);
  }
}

// The publisher runs this before judging a train. Restrict retries to the latest
// main train and never occupy its concurrency slot ahead of a newer push.
const trainRuns = async (gh, matchesRequestedSha) => (await gh.all("/actions/workflows/train.yml/runs?branch=main", "workflow_runs", 100))
  .filter((r) => matchesRequestedSha(r) && r.path?.split("@")[0] === ".github/workflows/train.yml" && r.head_branch === "main"
    && ["push", "workflow_dispatch"].includes(r.event)).sort((a, b) => b.id - a.id);

// GitHub sets run_started_at even on a queued run cancelled before producing any jobs. Read the exact cancelled attempt's
// job count: such a train is no request to retain, no start evidence and no newer result. Cadence and the retry share this.
export async function cancelledWithoutJobs(gh, run) {
  if (run.status !== "completed" || run.conclusion !== "cancelled") return false;
  const page = await gh.get(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=1`);
  if (!Number.isSafeInteger(page?.total_count) || page.total_count < 0 || !Array.isArray(page.jobs)
    || (page.total_count > 0 && !page.jobs.length)) throw new Error("cannot establish whether cancelled train started: " + run.id);
  return !page.total_count;
}

export async function retryTrainAcquisition({ gh, dryRun = false, switchOn = true, say = () => {} }) {
  const done = { pending: false };
  // Train code is absent from the evaluator and GUI deferral sparse checkouts.
  const { matchesRequestedSha, POLICY, interruptedHeadless } = await import("../train/train.mjs");
  const runs = await trainRuns(gh, matchesRequestedSha);
  // Select the newest completed train that produced a job before inspecting its
  // conclusion. Native queue: max lets first attempts wait alongside one outstanding rerun.
  const latestFinished = async (list) => {
    for (const r of list) if (r.status === "completed" && !(await cancelledWithoutJobs(gh, r))) return r;
  };
  const rerunOutstanding = (list) => list.some((r) => r.status !== "completed" && r.run_attempt !== 1);
  const run = await latestFinished(runs);
  if (!run || !canHaveCapacityMiss(run) || rerunOutstanding(runs)
      || !Number.isSafeInteger(run.run_attempt) || run.run_attempt < 1) return done;

  const attempts = [];
  for (let n = 1; n <= run.run_attempt; n++) {
    attempts.push(withoutPublisherJob(await gh.runJobs({ ...run, run_attempt: n }, 1000, { historical: true })));
  }
  // Partial reruns leave the untouched jobs in earlier attempts. Group by the
  // full job name (including reusable workflow and matrix names), across IDs.
  const byName = new Map();
  for (const job of attempts.flat()) {
    if (job.run_id !== run.id || job.head_sha !== run.head_sha || !job.name || !Number.isSafeInteger(job.id)) throw new Error("invalid train job history");
    const history = byName.get(job.name) ?? new Map();
    history.set(job.id, job);
    byName.set(job.name, history);
  }
  // #2751: a leg that an owner Mac refused at admission gets one retry: the headless leg goes hosted then, a GUI leg of an
  // owner_gui train goes to the owner Mac again (#3250). Any later record of the leg, whatever its name or result, has used
  // that retry. With MAC_POOL_INVENTORY off nothing is retried.
  const policyLeg = (job) => switchOn && admissionRefused(job) && POLICY.legs.find((l) => l.job === job.name && l.runner !== "any");
  const retriedLater = (job, leg) => attempts.flat().some((x) => x.run_attempt > job.run_attempt
    && [leg.job, leg.job.split(" / ")[0], leg.hostedFallback?.job].includes(x.name));
  // The refused record of a leg that ran again under its hosted name is history, not a job to retry. A refused owner fallback
  // is none either: the hosted miss that it was to replace is retried in its place.
  const latest = [...byName.values()].map((history) => [...history.values()].at(-1))
    .filter((job) => { const leg = policyLeg(job);
      return !(leg && retriedLater(job, leg)) && !(switchOn && admissionRefused(job) && job.name.startsWith("train-fallback (")); });
  const notes = await capacityNotes(gh, attempts.flat(), trainUnstarted);
  const misses = latest.filter((j) => isCapacityMiss(j, notes, trainUnstarted));
  // The evaluator and GUI deferral use sparse checkouts without train code.
  const { MAX_ATTEMPTS, SHARED_MAC_GROUP_NAMES } = await import("../train/shared-mac.mjs");
  const { replacementFor } = await import("../train/fallback.mjs");
  const eligible = misses.filter((j) => {
    // A replacement already ran this leg, in any attempt of this run: its result stands and the leg never runs again.
    // With MAC_POOL_INVENTORY off only the miss budget counts.
    if (switchOn && replacementFor(attempts.flat(), j)) return false;
    const limit = SHARED_MAC_GROUP_NAMES.includes(j.name) ? MAX_ATTEMPTS : 2;
    const confirmed = [...byName.get(j.name).values()].filter((job) => isCapacityMiss(job, notes, trainUnstarted));
    return confirmed.length < limit;
  });
  const refused = latest.filter((job) => policyLeg(job) && [...byName.get(job.name).values()].filter(admissionRefused).length === 1);
  eligible.push(...refused);
  const lost = runs[0]?.id === run.id && await interruptedHeadless(gh, run, latest);
  if (lost) eligible.push(lost);
  if (!eligible.length) return done;
  // With newer trains waiting, only a single capacity-only failed-jobs retry
  // is allowed. On idle main, an eligible miss can still be retried alone.
  const bad = retryJobs(latest);
  const batch = bad.length === eligible.length;
  const newerWaiting = (list) => list.some((r) => r.id > run.id && r.status !== "completed");
  if (!batch && newerWaiting(runs)) return done;
  const jobs = batch ? bad : eligible.slice(0, 1);

  const head = (await gh.get("/git/ref/heads/main"))?.object?.sha;
  if (!head) return done;
  if (head !== run.head_sha) {
    const comparison = await gh.get(`/compare/${run.head_sha}...${head}`);
    if (comparison?.status !== "ahead" && comparison?.status !== "identical") return done;
  }
  const fresh = await trainRuns(gh, matchesRequestedSha);
  const current = await latestFinished(fresh);
  if (current?.id !== run.id || current.head_sha !== run.head_sha || current.run_attempt !== run.run_attempt
      || !canHaveCapacityMiss(current) || rerunOutstanding(fresh) || (!batch && newerWaiting(fresh))
      || (lost && fresh[0]?.id !== run.id)) return done;
  const path = batch ? `/actions/runs/${run.id}/rerun-failed-jobs` : `/actions/jobs/${jobs[0].id}/rerun`;
  if (dryRun) {
    say({ wouldAutoRetry: run.id, attempt: run.run_attempt, jobs: jobs.map((j) => j.id) });
    return done;
  }
  await gh.post(path, {}, { retry: false });
  say({ autoRetry: lost ? "owner Mac lost" : jobs.some((j) => refused.includes(j)) ? "owner Mac refused the job" : "train acquisition miss", run: run.id, attempt: run.run_attempt, jobs: jobs.map((j) => j.id) });
  return { ...done, pending: true };
}
