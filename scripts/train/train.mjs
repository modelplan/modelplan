// SPDX-License-Identifier: MIT
// D587 WP2 (merge-pipeline-v3.md "Main train and build proof"). train.yml runs every Mac leg of policy.json on one main
// commit at a time (pending dispatches are retained up to GitHub's maximum queue size):
// owner legs use the pinned trusted-mac.yml. Hosted legs run in called workflows or as named steps on shared Macs.
// train-ok.yml runs this file from main after every train, and:
//   - judges each recent train run from GitHub's own job records (never from a status anyone could post);
//   - publishes the check run "train-ok" on the train commit (success / failure / in progress / neutral) with the
//     workflow token of train-ok.yml on main (app github-actions). external_id names the publishing train-ok run and the
//     judged train run and attempt. The newest train-ok check run on a commit wins: a later failed attempt or a newer run
//     on a commit that passed gets a new check that supersedes the earlier success;
//   - moves "green" forward, fast-forward only, with the modelplan-gates App token, to the newest passing commit, only
//     while green's creation, update, deletion and non_fast_forward rules are readable and active (the coordinator
//     verifies with admin credentials that the App is their only bypass actor).
// Every success (check, green move, build authorization) is decided by a last read: the train runs at that exact commit
// are listed again and the newest one must still be the judged run, completed, at the judged attempt.
// A cancelled train with no leg jobs (including historical coalesced runs) has no evidence and gets nothing.
//
//   node scripts/train/train.mjs publish [--dry-run]     GITHUB_TOKEN; GREEN_TOKEN (gates App) for green
//   node scripts/train/train.mjs verify --sha <sha>                    exit 0 only for a passing train at exactly <sha>
//   node scripts/train/train.mjs build-check --sha <sha> --walkthrough-run <id>
//        a test build of <sha> is allowed only with a passing train at exactly <sha>, <sha> at or behind green, and a
//        green "Test build walkthrough <sha>" run (D553) whose synthetic walk and geometry job ran. Prints the evidence; exit 1 otherwise.
// Needs GITHUB_REPOSITORY and main's git history in the working directory.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { client } from "../merge-gates/github.mjs";
import { NONGUI_NOTICE } from "../ci-pool/select.mjs";
import { HOSTED_MAC_LEGS, HOSTED_RUNNER_GROUP, onHostedMac, unassignedGroup } from "../merge-gates/hosted.mjs";
import { FALLBACK_LEGS, fallbackName, hostedMatch, isCapacityMiss, readCapacity, stem } from "./fallback.mjs";
import { SHARED_MAC_LEGS, SHARED_MAC_CHECKS, SHARED_MAC_DOCK, SHARED_MAC_EVIDENCE, sharedMacMembers, sharedMacJobs } from "./shared-mac.mjs";
import { admissionRefused, onlyPublisherJobFailed, PUBLISHER_JOB, retryJobs, trainUnstarted, withoutPublisherJob } from "../merge-gates/hosted-retry.mjs";
export { stem };
export const DEFERRED_CONTEXT = "train-deferred";

const POLICY_TEXT = readFileSync(new URL("./policy.json", import.meta.url), "utf8");
export const POLICY = JSON.parse(POLICY_TEXT);
export const POLICY_HASH = createHash("sha256").update(POLICY_TEXT).digest("hex").slice(0, 16);
const SHA_RE = /^[0-9a-f]{40}$/;
const FENCE = "\x60\x60\x60";
const file = (p) => String(p ?? "").split("@")[0];

// The train's run-name records the requested SHA, or its own head when
// no SHA was requested. A raced dispatch is not a train of its actual head.
// Older records without this title remain eligible for ordinary proof checks.
export function matchesRequestedSha(run) {
  return !run.display_title?.startsWith("main train ") || run.display_title === "main train " + run.head_sha;
}

// --- where a job ran -------------------------------------------------------------------------------------------------
// owner-gui / owner-nongui: GitHub's job record must show an owner Mac: a self-hosted label, the matching pool label, an
// assigned runner and a runner group that is not GitHub's hosted one. Native-headless also accepts its hosted fallback.
// hosted-gui: the #2507 replacement of an owner-gui leg, on GitHub-hosted macos-15.
// any: wherever the called workflow routed it.
export function runnerOk(job, kind) {
  if (kind === "any") return true;
  const labels = (job?.labels ?? []).map(String);
  if (kind === "pooled-headless") {
    return runnerOk(job, "owner-nongui") || (!!job?.runner_name && job.runner_group_name === HOSTED_RUNNER_GROUP &&
      labels.includes("macos-latest") && onHostedMac(job));
  }
  if (kind === "hosted-gui") return !!job?.runner_name && job.runner_group_name === HOSTED_RUNNER_GROUP && labels.includes("macos-15") && onHostedMac(job);
  if (!labels.some((l) => /^self-hosted$/i.test(l))) return false;
  if (unassignedGroup(job.runner_group_name) || job.runner_group_name === HOSTED_RUNNER_GROUP || !job.runner_name) return false;
  if (kind === "owner-gui") return labels.includes("modelplan-mac-gui");
  if (kind === "owner-nongui") return labels.includes("modelplan-mac-nongui") && !labels.includes("modelplan-mac-gui");
  return false;
}
export const isHostedFallback = (leg, job) => !!leg?.hostedFallback && job?.name === leg.hostedFallback.job;

// #4149: a failed step is evidence even if shutdown cancelled the rest of the job.
export function headlessLoss(job) {
  return job.name === POLICY.legs.find((l) => l.key === "native-headless").job &&
    job.status === "completed" && runnerOk(job, "owner-nongui") &&
    ["failure", "cancelled"].includes(job.conclusion) && Array.isArray(job.steps) &&
    !job.steps.some((step) => step.conclusion === "failure");
}

// #4211: report the physical job, including an earlier owner attempt when a hosted retry passed.
// GitHub timestamps on skipped and unassigned jobs do not measure runner time.
async function headlessEvidence(gh, run, jobs) {
  const job = jobs.find((j) => j.name === POLICY.legs.find((leg) => leg.key === "native-headless").job);
  if (!job) return null;
  const pick = jobs.find((j) => j.name === "nongui-pool / pick");
  const assigned = !!job.runner_name && job.conclusion !== "skipped";
  const pool = !assigned ? "unassigned" : runnerOk(job, "owner-nongui") ? "owner" :
    runnerOk(job, "pooled-headless") ? "hosted" : "unknown";
  let reason = "selection unavailable";
  if (run.run_attempt > 1 && pool === "hosted") reason = "train retry uses hosted macOS";
  else if (pick?.id) {
    try {
      const notes = await gh.get("/check-runs/" + pick.id + "/annotations");
      const message = notes?.find((note) => note.message?.startsWith(NONGUI_NOTICE))?.message;
      if (message) reason = message.slice(NONGUI_NOTICE.length).replace(/[\r\n|<>]/g, " ").slice(0, 300);
    } catch { /* Reporting must never change the train verdict. */ }
  }
  const seconds = (from, to) => {
    const elapsed = Date.parse(to) - Date.parse(from);
    return assigned && elapsed >= 0 ? elapsed / 1000 + "s" : "unknown";
  };
  const lost = !assigned || job.status !== "completed" ? "unknown" : headlessLoss(job) ? "yes" : "no";
  return `train ${run.id}/${run.run_attempt} native-headless pool=${pool} reason=${reason} wait=${seconds(job.created_at, job.started_at)} runtime=${seconds(job.started_at, job.completed_at)} lost=${lost}`;
}

// #4149: no owner Mac took the leg, and the sweep (start-publisher.mjs) or a person released it: it measured nothing.
export function headlessReleased(job) {
  return job.name === POLICY.legs.find((l) => l.key === "native-headless").job && job.conclusion === "cancelled" &&
    !job.runner_id && !job.runner_name && !job.steps?.length && !!job.labels?.includes("modelplan-mac-nongui");
}

// A cancelled workflow can also be a deliberate stop. Only retry its sole gap
// when GitHub recorded the runner disconnecting or shutting down.
export async function interruptedHeadless(gh, run, jobs) {
  if (run.run_attempt !== 1) return null;
  const gaps = retryJobs(withoutPublisherJob(jobs));
  if (gaps.length !== 1 || !headlessLoss(gaps[0])) return null;
  const job = gaps[0];
  if (run.conclusion !== "cancelled") return job;
  const notes = await gh.get("/check-runs/" + job.id + "/annotations");
  if (!Array.isArray(notes) || notes.some((a) => /cancelled by|canceled by|manually cancel|concurrency/i.test(a.message))) return null;
  return notes.some((a) => /runner.*(?:lost communication|lost contact|shut(?:ting)? down|shutdown)/i.test(a.message)) ? job : null;
}

// What the Mac that a leg needs said about it in this run: whether it passed there, and a failure that no later such pass
// cleared. For a test leg that is the owner Mac; a report leg counts the same on either pool, each under its own job name.
// A job whose runner disappeared records no failed step, and a refusal at admission is no result.
export function legRecord(leg, { jobs, sha, runAttempt, refused = () => false }) {
  const at = (x) => x.run_attempt ?? runAttempt;
  const results = (jobs ?? []).filter((x) => (x.name === leg.job || (leg.report && isHostedFallback(leg, x))) && x.head_sha === sha && x.runner_name).sort((a, b) => at(b) - at(a));
  const newest = results.find((x) => {
    if (!["failure", "timed_out", "cancelled"].includes(x.conclusion) || refused(x)) return false;
    if (!Array.isArray(x.steps)) return x.conclusion === "failure";
    return x.steps.some((s) => s.conclusion === "failure");
  });
  const passes = results.filter((x) => x.conclusion === "success" && runnerOk(x, legRunner(leg, x)));
  const cleared = !!newest && passes.some((x) => at(x) > at(newest));
  return { passed: passes.length > 0, failure: cleared ? null : newest ?? null };
}
// #3053: whether a hosted job really ran its whole share. The fallback names one step that succeeds only after the job checked
// that every class it owes the train ran and passed. No step, more than one, or any other conclusion proves nothing.
export function hostedProven(leg, job) {
  const steps = Array.isArray(job?.steps) ? job.steps.filter((s) => s?.name === leg.hostedFallback.proof) : [];
  return job?.conclusion === "success" && steps.length === 1 && steps[0].conclusion === "success";
}
export const legRunner = (leg, job) => (isHostedFallback(leg, job) ? "hosted-gui" : leg.runner);
const where = (j) => (j?.runner_name ? j.runner_name + (j.runner_group_name ? " [" + j.runner_group_name + "]" : "") : "no runner");

// The hosted macOS legs (hosted.mjs) as train legs: train.yml calls each workflow in job "hosted-<stem>", so the leg's job
// is "hosted-<stem> / <its own name>". Every one is required in every train (macrevb-1543-2): absent, cancelled or
// skipped holds the train.
// Hosted legs the train does not run (none since the legacy e2e-journey was retired, D864). Add a stem here and drop its
// caller in train.yml together to make a leg not applicable rather than missing.
export const TRAIN_NOT_APPLICABLE = Object.freeze([]);
export function hostedLegs() {
  return HOSTED_MAC_LEGS.filter((l) => !TRAIN_NOT_APPLICABLE.includes(stem(l.workflow))).map((l) => ({ key: stem(l.workflow) + ":" + l.key, caller: "hosted-" + stem(l.workflow), name: l.name, runner: "any" }));
}
export function allLegs(policy = POLICY, shared = false) {
  const owner = policy.legs.map((l) => ({ ...l, match: (j) => j.name === l.job || isHostedFallback(l, j) }));
  const hosted = hostedLegs().filter((l) => policy.hostedMain || (shared && policy.sharedMain && SHARED_MAC_LEGS[l.key])).map((l) => ({ ...l, job: l.caller + " / " + l.name.source,
    fallback: FALLBACK_LEGS[l.key], match: (j) => hostedMatch(j, l.caller, l.name) }));
  return [...owner, ...hosted];
}

// Jobs that only choose a runner. When one fails, its leg runs hosted (#2430) and is judged on its own record.
const SELECTOR_JOB = /^(?:nongui-pool|gui-inventory|gui-pool|fallback-inventory)(?: \/ .+)?$/;
const OK = new Set(["success", "skipped", "neutral"]);

// --- one train run ---------------------------------------------------------------------------------------------------
// state: pass | fail | reduced (historical coverage) | deferred | pending | unverified (capacity misses or a lost runner) | void (no main train).
// Each failed leg has a class: product (it ran where the policy wants and failed), infrastructure (not admitted,
// cancelled, timed out, wrong runner or commit) or missing (the leg has no job, or a skipped one, in this attempt).
// deferred (#2507): the keys of the owner legs that a hosted Mac replaced. The evidence their policy entry lists is owed
// before a public release (verify), once per candidate, never per train (#3053).
// unproven (#3053): those of them whose hosted job did not prove that its whole share ran. Only these make a train that
// passed deferred. A fallback marked report (the frame-cost measurement) neither passes nor fails a train, so it never is.
// carried: the jobs of the EARLIER attempts of this run. A partial rerun keeps
// earlier passes and the failures of untouched legs that actually ran.
// switchOn: MAC_POOL_INVENTORY. Off, no owner fallback of an earlier attempt counts, as before #2507.
export function trainVerdict({ run, jobs, sha, policy = POLICY, capacity = { notes: new Set(), tasks: new Set() }, carried = [], switchOn = false }) {
  const v = { state: "void", sha, run: run?.id ?? null, attempt: run?.run_attempt ?? null, reasons: [], legs: [], failed: [], deferred: [], unproven: [], reports: [] };
  if (!run || !matchesRequestedSha(run) || file(run.path) !== policy.workflow || run.head_sha !== sha || run.head_branch !== "main" || !["push", "workflow_dispatch"].includes(run.event)) {
    v.reasons.push("not a main train run for " + sha);
    return v;
  }
  if (run.status !== "completed") { v.state = "pending"; v.reasons.push("train run " + run.id + " is " + run.status); return v; }
  // #2756: the job that starts train-ok.yml is no part of the proof.
  const onlyStartFailed = onlyPublisherJobFailed(jobs);
  const allJobs = jobs;
  const rawJobs = withoutPublisherJob(jobs);
  jobs = sharedMacJobs(rawJobs);
  carried = sharedMacJobs(withoutPublisherJob(carried));
  const physicalGroups = new Set([...jobs, ...carried].map((j) => j.shared).filter(Boolean));
  let legs = allLegs(policy, physicalGroups.size > 0);
  // The red-train policy follows the shared checks that existed in that train.
  // Full train proof always requires every logical leg, including standalone jobs.
  const split = physicalGroups.has(SHARED_MAC_CHECKS) || physicalGroups.has(SHARED_MAC_DOCK);
  if (split) {
    // A standalone job or an older group cannot fill a missing half, even across attempts.
    legs = legs.map((leg) => {
      const group = SHARED_MAC_LEGS[leg.key]?.job;
      if (group !== SHARED_MAC_CHECKS && group !== SHARED_MAC_DOCK) return leg;
      return { ...leg, job: group + " / " + SHARED_MAC_LEGS[leg.key].step, match: (j) => j.shared === group && leg.match(j) };
    });
  } else if (policy.sharedMain && !policy.hostedMain && physicalGroups.size && !physicalGroups.has(SHARED_MAC_EVIDENCE)) {
    const evidenceGroup = physicalGroups.has("hosted-mac-evidence-v2") || physicalGroups.has("hosted-mac-checks-v2")
      ? "hosted-mac-evidence-v2" : "hosted-mac-evidence";
    const checksGroup = evidenceGroup === "hosted-mac-evidence-v2" ? "hosted-mac-checks-v2" : "hosted-mac-checks";
    const legacyKeys = new Set([checksGroup, evidenceGroup].flatMap((group) => sharedMacMembers(group).map(([key]) => key)));
    legs = legs.filter((leg) => !SHARED_MAC_LEGS[leg.key] || legacyKeys.has(leg.key) || policy.legs.some((owner) => owner.key === leg.key));
  }
  const attempt = (j) => j.run_attempt === undefined || j.run_attempt === run.run_attempt;
  const current = jobs.filter(attempt);
  // #2795: a rerun of the publisher job alone touches no leg, so cancelling it voids nothing: the legs are judged on the
  // earlier attempts, as when that rerun ends. An attempt that lists any other job, or none at all, is not such a rerun.
  const rerunJobs = (allJobs ?? []).filter(attempt);
  const onlyPublisherRerun = run.run_attempt > 1 && rerunJobs.length > 0 && rerunJobs.every((j) => j.name === PUBLISHER_JOB);
  const legJobs = current.filter((j) => legs.some((l) => l.match(j)));
  // A leg started only if GitHub assigned it a runner: skipped and never-assigned jobs carry timestamps too.
  const started = legJobs.some((j) => !!j.runner_name || isCapacityMiss(j, capacity.notes));
  // The plan job is the switch (MAIN_TRAIN): without a green plan no leg could start, so the run is no train at all.
  const carry = (match, retainFailure = false) => {
    const candidates = carried.filter((j) => match(j) && Number.isSafeInteger(j.run_attempt) && j.run_attempt < run.run_attempt).sort((a, b) => b.run_attempt - a.run_attempt);
    const earlier = candidates[0];
    if (earlier && candidates[1]?.run_attempt === earlier.run_attempt) return null;
    if (!earlier || earlier.head_sha !== sha || earlier.status !== "completed" || earlier.outsideChecks) return null;
    if (earlier.conclusion === "success") return earlier;
    return retainFailure && earlier.run_id === run.id && earlier.runner_name
      && ["failure", "cancelled", "timed_out"].includes(earlier.conclusion) ? earlier : null;
  };
  // #2751: an owner Mac that refused the job at admission measured nothing. With the switch on it counts as an unavailable pool.
  const refused = (j) => switchOn && admissionRefused(j);
  const owned = { jobs: [...jobs, ...carried], sha, runAttempt: run.run_attempt, refused };
  // The owner fallback of an earlier attempt, only while it is the newest result of its leg that ran: a later hosted run
  // of the leg, above all a failed one, is never hidden behind it.
  const earlierOwner = (leg) => {
    if (!switchOn || !leg.fallback || current.some((x) => x.name === fallbackName(leg.fallback) && x.conclusion !== "skipped")) return null;
    const ran = carried.filter((x) => (leg.match(x) || x.name === fallbackName(leg.fallback)) && x.head_sha === sha && x.run_attempt < run.run_attempt
      && x.conclusion !== "skipped" && x.runner_name && !refused(x)).sort((a, b) => b.run_attempt - a.run_attempt);
    return ran[0]?.name === fallbackName(leg.fallback) && ran[1]?.run_attempt !== ran[0].run_attempt ? ran[0] : null;
  };
  const plan = current.find((j) => j.name === policy.planJob) ?? carry((j) => j.name === policy.planJob);
  // Historical reduced plans, including a plan carried into an acquisition retry,
  // can never authorize full proof even when all listed jobs succeeded.
  if (plan?.steps?.some((step) => step.conclusion === "success" &&
      ["Scope selection: inert", "Scope selection: affected"].includes(step.name))) {
    v.state = "reduced";
    v.reasons.push("historical reduced train requires a full run");
    return v;
  }
  if (run.conclusion === "cancelled" && !started && !onlyPublisherRerun) {
    v.reasons.push("cancelled before any leg started");
    return v;
  }
  if (!plan || plan.conclusion !== "success") {
    if (!started) { v.reasons.push("plan job " + (plan ? plan.conclusion : "missing") + ": switch off, no train"); return v; }
    v.reasons.push("plan job " + (plan ? plan.conclusion : "missing"));
  }
  v.state = "fail";
  // #3757: only a successful ordinary plan can omit the report. Older trains lack this step.
  const ordinary = run.event === "workflow_dispatch" && plan?.head_sha === sha && plan.run_id === run.id &&
    plan.status === "completed" && plan.conclusion === "success" && Array.isArray(plan.steps);
  const failedJobs = new Set(current.filter((j) => j.outsideChecks).map((j) => j.shared));
  for (const job of failedJobs) {
    v.failed.push({ key: job, cls: "infrastructure", why: "shared job failed outside its named checks" });
  }
  for (const leg of legs) {
    // One of the two jobs of a leg with a hosted fallback is always skipped.
    const match = leg.hostedFallback ? (j) => leg.match(j) && j.conclusion !== "skipped" : leg.match;
    const found = jobs.filter(match);
    let mine = found.filter(attempt);
    const row = { key: leg.key, job: leg.job, runner: null, conclusion: null, attempt: run.run_attempt, id: null };
    v.legs.push(row);
    if (!mine.length) { const kept = carry(match, true); if (kept) { mine = [kept]; row.attempt = kept.run_attempt; } }
    // A retry of another leg leaves a missed leg and its owner fallback in the attempt that ran them.
    const owner = earlierOwner(leg);
    if (!mine.length && owner) {
      const missed = carried.filter((x) => leg.match(x) && x.head_sha === sha && x.run_attempt < run.run_attempt).sort((a, b) => b.run_attempt - a.run_attempt)[0];
      if (missed && trainUnstarted(missed)) { mine = [owner]; row.attempt = owner.run_attempt; row.hostedMiss = missed.id; row.job = owner.name; }
    }
    if (mine.length !== 1) {
      const markers = ordinary && leg.ordinaryPlanStep ? plan.steps.filter((s) => s.name === leg.ordinaryPlanStep) : [];
      if (!found.length && leg.report && !carried.some(match) &&
          markers.length === 1 && markers[0].conclusion === "success" &&
          v.legs.some((l) => l.key === "native" && l.deferred)) {
        Object.assign(row, { report: true, deferred: true });
        v.deferred.push(leg.key);
        continue;
      }
      v.failed.push({ key: leg.key, cls: "missing", why: mine.length ? "more than one job for " + leg.job : (found.length ? "only in a superseded attempt" : "no job " + leg.job) });
      continue;
    }
    let j = mine[0];
    let runner = row.hostedMiss ? "owner-nongui" : legRunner(leg, j);
    // #3250: the result of a report leg is judged the same on every pool: it neither passes nor fails a train. Only a passing
    // measurement at this commit pays what its entry lists, and a failed one is told (reports).
    const report = () => {
      const record = legRecord(leg, owned);
      Object.assign(row, { report: true, runner: where(j), conclusion: j.conclusion, id: j.id, url: j.html_url ?? null });
      if (!record.passed || record.failure) { row.deferred = true; v.deferred.push(leg.key); }
      if (record.failure) row.failedAttempt = record.failure.run_attempt ?? run.run_attempt;
      const bad = record.failure ?? (["failure", "timed_out"].includes(j.conclusion) && !refused(j) ? j : null);
      if (bad) v.reports.push({ key: leg.key, attempt: bad.run_attempt ?? run.run_attempt, runner: where(bad), conclusion: bad.conclusion, url: bad.html_url ?? null });
    };
    if (isHostedFallback(leg, j) && !leg.report) {
      row.deferred = true;
      v.deferred.push(leg.key);
      // A test that failed on owner hardware stays failed: a hosted rerun does not run every check that leg ran. A job
      // whose runner disappeared records no failed step, so it can be replaced. Only the newest owner result counts: a
      // pass on owner hardware in a later attempt clears an earlier failure (#2732). A refusal at admission is no result.
      const real = legRecord(leg, owned).failure;
      if (real && j.conclusion === "success") {
        Object.assign(row, { job: real.name, runner: where(real), conclusion: real.conclusion, id: real.id, url: real.html_url ?? null, attempt: real.run_attempt });
        v.failed.push({ key: leg.key, cls: "product", why: "failed on owner hardware in attempt " + real.run_attempt + "; a hosted pass does not replace it" });
        continue;
      }
      if (!hostedProven(leg, j)) v.unproven.push(leg.key);
    }
    if (j.shared) row.job = j.shared + " / " + SHARED_MAC_LEGS[leg.key].step;
    if (!leg.report && j.head_sha === sha && isCapacityMiss(j, capacity.notes)) {
      const substitutes = leg.fallback && capacity.tasks.has(leg.fallback)
        ? current.filter((job) => job.run_attempt === run.run_attempt && job.name === fallbackName(leg.fallback) && job.conclusion !== "skipped")
        : [];
      // The leg was started again although a replacement had run it in an earlier attempt: that record still counts.
      if (!substitutes.length && owner) {
        row.hostedMiss = j.id; row.attempt = owner.run_attempt; row.job = owner.name;
        runner = "owner-nongui";
        j = owner;
      } else if (!substitutes.length) {
        v.failed.push({ key: leg.key, cls: "not-acquired", why: "GitHub did not assign a hosted Mac" });
      } else if (substitutes.length !== 1 || substitutes[0].head_sha !== sha) {
        v.failed.push({ key: leg.key, cls: "infrastructure", why: "ambiguous owner fallback evidence" });
      } else {
        row.hostedMiss = j.id;
        j = substitutes[0];
        row.job = j.name;
        runner = "owner-nongui";
      }
      if (!row.hostedMiss) {
        Object.assign(row, { runner: where(j), conclusion: j.conclusion, id: j.id, url: j.html_url ?? null });
        continue;
      }
    }
    Object.assign(row, { runner: where(j), conclusion: j.conclusion, id: j.id, url: j.html_url ?? null });
    if (j.invalid) { v.failed.push({ key: leg.key, cls: "infrastructure", why: "invalid shared hosted Mac evidence" }); continue; }
    if (j.head_sha && j.head_sha !== sha) { v.failed.push({ key: leg.key, cls: "infrastructure", why: "ran at " + j.head_sha }); continue; }
    if (j.status !== "completed") { v.failed.push({ key: leg.key, cls: "infrastructure", why: "job " + j.status + " in a completed run" }); continue; }
    if (j.conclusion === "skipped") { v.failed.push({ key: leg.key, cls: "missing", why: "skipped" }); continue; }
    // A pass on a runner the policy does not accept stays a fault of the train, also for a report leg.
    if (leg.report && !(j.conclusion === "success" && !runnerOk(j, runner))) { report(); continue; }
    if (refused(j)) { v.failed.push({ key: leg.key, cls: "infrastructure", why: "refused at admission by " + where(j) + " before checkout" }); continue; }
    const admitted = runnerOk(j, runner);
    if (j.conclusion === "success") {
      if (!admitted) v.failed.push({ key: leg.key, cls: "infrastructure", why: "passed on " + where(j) + ", not " + runner });
      continue;
    }
    if (leg.key === "native-headless" && runnerOk(j, "owner-nongui")) {
      if (headlessLoss(j)) {
        v.failed.push({ key: leg.key, cls: "infrastructure", notRun: true, why: "owner runner lost before a result" });
        continue;
      }
      if (j.conclusion === "cancelled" && j.steps?.some((s) => s.conclusion === "failure")) {
        v.failed.push({ key: leg.key, cls: "product", why: "failed on " + where(j) + " before cancellation" });
        continue;
      }
    }
    // A failure on a runner the policy does not accept (a hosted fallback refusing the leg) is not a product result.
    v.failed.push({ key: leg.key, cls: j.conclusion === "failure" && admitted ? "product" : "infrastructure", why: j.conclusion + " on " + where(j), ...(j.shared ? { shared: true, step: j.step } : {}) });
  }
  // Called workflow jobs outside the Mac policy are still part of a full train.
  // A failed task cannot be hidden behind successful Mac evidence. Acquisition
  // substitutions are judged above by the named physical leg or shared job.
  const latestJobs = [...new Map([...carried, ...current].sort((a, b) => (a.run_attempt ?? 0) - (b.run_attempt ?? 0)).map((j) => [j.name, j])).values()];
  const unjudged = latestJobs.filter((j) => !legs.some((leg) => leg.match(j)) &&
    !j.shared && !Object.values(FALLBACK_LEGS).some((task) => fallbackName(task) === j.name) &&
    j.name !== policy.planJob && !SELECTOR_JOB.test(j.name) && j.status === "completed" && !OK.has(j.conclusion));
  for (const j of unjudged) v.failed.push({ key: j.name, cls: "infrastructure", why: "other train job " + j.conclusion });
  // A first-attempt failure without a failed job is incomplete evidence. On a
  // retry, the current job records can instead prove recovery from the earlier failure.
  if (run.run_attempt === 1 && run.conclusion !== "success" && !onlyStartFailed && !v.failed.length && !current.some((job) => !OK.has(job.conclusion))) {
    v.reasons.push("workflow " + run.conclusion + " without a recorded failed job");
  }
  if (!v.reasons.length) {
    if (!v.failed.length) v.state = "pass";
    else if (v.failed.every((f) => f.cls === "not-acquired") ||
        (v.attempt === 1 && v.failed.length === 1 && v.failed[0].notRun)) v.state = "unverified";
  }
  // #2507: a pass with an owner leg that no Mac is known to have run is its own state. It never authorizes a build or moves green.
  if (v.state === "pass" && v.unproven.length) v.state = "deferred";
  return v;
}

// The train-ok check run for a verdict; null publishes nothing (void: a coalesced-away commit acquires no evidence).
// Only "success" allows anything; pending is in_progress.
export function statusFor(state, detail) {
  const map = { pass: "success", fail: "failure", reduced: "failure", pending: null, unverified: "neutral", deferred: "neutral" };
  if (!(state in map)) return null;
  return { state: state === "pending" ? "in_progress" : map[state], description: String(detail).replace(/\s+/g, " ").slice(0, 139) };
}
export const GITHUB_ACTIONS_APP_ID = 15368;
export const GATES_APP_ID = 6060975;
// The newest train-ok check run on a commit from the github-actions app (publisher identity), or null.
export function latestCheck(runs, policy = POLICY) {
  return (runs ?? []).filter((c) => c.name === policy.context && c.app?.id === GITHUB_ACTIONS_APP_ID).sort((a, b) => b.id - a.id)[0] ?? null;
}
export const checkKey = (c) => (c ? (c.status === "completed" ? c.conclusion : c.status) + "|" + (c.output?.title ?? "") : null);

// The newest commit green may move to: passing, in main's first-parent order (newest first), and a descendant of the
// current green (or green unset). Never backwards, never sideways.
export function nextGreen({ current, passing, order, isAncestor }) {
  for (const sha of order) {
    if (!passing.has(sha)) continue;
    if (sha === current) return null;
    if (!current || isAncestor(current, sha)) return sha;
  }
  return null;
}

// --- git ---------------------------------------------------------------------------------------------------------------
export function gitTools(cwd = process.cwd()) {
  const g = (...a) => spawnSync("git", a, { cwd, encoding: "utf8", maxBuffer: 64 << 20 });
  return {
    isAncestor: (a, b) => g("merge-base", "--is-ancestor", a, b).status === 0,
    tree: (sha) => g("rev-parse", sha + "^{tree}").stdout.trim() || null,
    // The app-integration test classes at sha that only the GUI leg runs (native-test-partition.json), or null.
    guiClasses: (sha) => {
      try {
        const pkg = JSON.parse(g("show", sha + ":desktop/native/tools/ci/native-test-partition.json").stdout).packages["app-integration"];
        const r = g("grep", "-hoE", "class[[:space:]]+[A-Za-z0-9_]+[[:space:]]*:[[:space:]]*XCTestCase", sha, "--", pkg.testSources);
        const headless = new Set(pkg.headless);
        const names = r.stdout.split("\n").map((l) => /class\s+(\w+)/.exec(l)?.[1]).filter((n) => n && !headless.has(n));
        return names.length ? [...new Set(names)].sort() : null;
      } catch { return null; }
    },
    // The GUI classes that the hosted leg at sha left to the owner's Mac, each with its reason, or null when unreadable (#4336).
    ownerGui: (sha) => {
      try {
        const manifest = JSON.parse(g("show", sha + ":desktop/native/tools/ci/native-test-partition.json").stdout);
        const { ownerGui, ownerGuiReasons = {} } = manifest.packages["app-integration"];
        if (manifest.hostedGuiLeg === "disabled" || !Array.isArray(ownerGui)) return null;
        return ownerGui.map((name) => name + " (" + (ownerGuiReasons[name] ?? "no reason recorded") + ")");
      } catch { return null; }
    },
    firstParent: (ref, n) => g("rev-list", "--first-parent", "-n", String(n), ref).stdout.split("\n").filter(Boolean),
  };
}

// --- evaluation against GitHub -----------------------------------------------------------------------------------------
// Every verdict (publisher, red path, reservation) comes through here. git reads the judged commit's own partition; a caller
// without it cannot tell what the hosted GUI leg left out, so that leg stays owed. INVENTORY_SWITCH: vars.MAC_POOL_INVENTORY; a caller
// without it judges as with the switch off, which only ever accepts less.
export async function judgeTrain(gh, { run, jobs, sha, policy, carried = [], git, switchOn = process.env.INVENTORY_SWITCH?.toLowerCase() === "on" }) {
  const capacity = run?.status === "completed" && run.head_sha === sha ? await readCapacity(gh, run, jobs, { twoMisses: !switchOn }) : undefined;
  const train = trainVerdict({ run, jobs, sha, policy, capacity, carried, switchOn });
  // #4336: main's policy says what is owed today; this commit's hosted leg left out what its own partition named.
  if (train.deferred.includes("native")) train.ownerGui = git?.ownerGui?.(sha) ?? null;
  return train;
}

// The jobs of the attempts before the one judged (empty for attempt 1 and for a run that is not completed).
export async function earlierAttemptJobs(gh, run, cache = new Map()) {
  const out = [];
  if (run?.status !== "completed" || !(run.run_attempt > 1)) return out;
  for (let n = 1; n < run.run_attempt; n++) {
    const key = run.id + "#" + n;
    if (!cache.has(key)) cache.set(key, await gh.all("/actions/runs/" + run.id + "/attempts/" + n + "/jobs", "jobs", 1000));
    out.push(...cache.get(key));
  }
  return out;
}

export async function evaluateSha({ gh, git, sha, run, policy = POLICY, cache = new Map() }) {
  let jobs = [];
  if (run) {
    const key = run.id + "#" + (run.status === "completed" ? run.run_attempt : "live");
    if (!cache.has(key)) cache.set(key, run.status === "completed" && run.run_attempt
      ? await gh.all("/actions/runs/" + run.id + "/attempts/" + run.run_attempt + "/jobs", "jobs", 1000)
      : await gh.all("/actions/runs/" + run.id + "/jobs?filter=latest", "jobs", 1000));
    jobs = cache.get(key);
  }
  const train = await judgeTrain(gh, { run, jobs, sha, policy, git, carried: await earlierAttemptJobs(gh, run, cache) });
  return { sha, tree: git.tree(sha), policy: POLICY_HASH, state: train.state, train, hosted: [] };
}

// Train runs on main, the newest run per commit only (a commit's later run supersedes its earlier ones).
export function latestPerSha(runs, policy = POLICY) {
  const best = new Map();
  for (const r of runs) {
    if (!matchesRequestedSha(r) || file(r.path) !== policy.workflow || r.head_branch !== "main" || !["push", "workflow_dispatch"].includes(r.event)) continue;
    const prev = best.get(r.head_sha);
    if (!prev || r.id > prev.id) best.set(r.head_sha, r);
  }
  return best;
}
const runsAt = (gh, sha, policy = POLICY) => gh.all("/actions/workflows/" + policy.workflow.split("/").pop() + "/runs?branch=main&head_sha=" + sha, "workflow_runs", 100);

// macrevb-1543-1: the last read before any success. The train runs at exactly e.sha are listed again; the newest must
// be the judged run, completed, at the judged attempt (a rerun of it or a newer run at the commit withholds success).
export async function confirmNewest(gh, e, policy = POLICY) {
  if (!["pass", "deferred"].includes(e.state)) return false;
  const now = latestPerSha(await runsAt(gh, e.sha, policy), policy).get(e.sha);
  return !!now && now.id === e.train.run && now.status === "completed" && now.run_attempt === e.train.attempt;
}

export function describe(e) {
  const reports = e.train.reports?.length ? "; " + e.train.reports.map((r) => r.key).join(", ") + " failed (report)" : "";
  if (e.state === "deferred") return "hosted GUI fallback passed; owner evidence deferred: " + e.train.deferred.join(", ") + "; green unchanged" + reports;
  if (e.state === "pass") return "train run " + e.train.run + " attempt " + e.train.attempt + ": every required Mac leg green" + reports + (owedKeys(e.train).length ? "; owed before a public release: " + owedKeys(e.train).join(", ") : "");
  const bad = [...e.train.failed, ...e.train.reasons.map((why) => ({ key: "train", cls: "missing", why }))];
  return e.state + ": " + bad.slice(0, 3).map((f) => f.key + " " + f.cls).join(", ") + (bad.length > 3 ? " +" + (bad.length - 3) : "") + reports;
}

// What this train did not prove, one line per item: the evidence a public release still needs.
export const MEASUREMENT_FAILED = "measurement FAILED";
const UNREADABLE_PARTITION = "the GUI classes that this commit's hosted leg left out: its partition cannot be read";
const owedItems = (train, key, policy) => {
  const { deferred, unproven } = policy.legs.find((l) => l.key === key).hostedFallback;
  // ownerGui is set by judgeTrain. Without it the commit's partition was not read, which owes evidence too.
  const own = key === "native" ? train.ownerGui ?? [UNREADABLE_PARTITION] : [];
  return [...new Set([...deferred, ...own, ...(unproven && train.unproven?.includes(key) ? [unproven] : [])])];
};
// The legs that still owe evidence. A hosted leg that proved its whole share and left nothing out owes none (#4336).
export const owedKeys = (train, policy = POLICY) => (train?.deferred ?? []).filter((key) => owedItems(train, key, policy).length);
export function owedEvidence(train, policy = POLICY) {
  return (train?.deferred ?? []).flatMap((key) => {
    const failed = train.legs?.find((l) => l.key === key)?.failedAttempt;
    return owedItems(train, key, policy)
      .map((item) => key + ": " + item + (failed ? " (" + MEASUREMENT_FAILED + " in attempt " + failed + ")" : ""));
  });
}
// Full proof of a commit, for a public release and for its reservation: a passing train that owes no evidence.
// `deferred` alone does not say it: it names every leg that ran hosted, also one that owes nothing.
export const fullProof = (train, policy = POLICY) => train?.state === "pass" && !owedKeys(train, policy).length;
// #3250: how a refused public release gets the evidence.
export const ownerGuiHint = (sha) => "The release evidence comes from a main train with the input owner_gui. While " + sha
  + " is the head of main, run: gh workflow run train.yml --ref main -f owner_gui=true -f expected_sha=" + sha;
// What `verify` prints and adds to the job summary when evidence is owed.
export function owedText({ ok, owed }, { allowOwed = false, sha }) {
  const head = ok ? "Release evidence owed, not passed for this private owner build or CLI release:" : allowOwed ? "Release evidence owed:" : "A public release needs this evidence, which the train at this commit has not passed:";
  return head + "\n" + owed.map((item) => "- " + (item.includes(MEASUREMENT_FAILED) ? "" : "NOT RUN ") + item).join("\n") + (allowOwed ? "" : "\n" + ownerGuiHint(sha));
}
// What the check run adds to the verdict: failed report measurements.
export function trainNotes(train) {
  const lines = (train.reports ?? []).map((r) => "- " + r.key + ": " + r.conclusion + " on " + r.runner + ", attempt " + r.attempt + (r.url ? ", " + r.url : ""));
  return lines.length ? "\n\nFailed measurement (a report: it fails no train):\n" + lines.join("\n") : "";
}
// The same, spelled out for the check run (#2507). Empty without one.
export function deferredEvidence(e, git, policy = POLICY) {
  const lines = owedEvidence(e.train, policy).map((item) => "- " + item);
  if (!lines.length) return "";
  const classes = e.train.unproven?.includes("native") ? git.guiClasses?.(e.sha) : null;
  if (classes) lines.push("- native, GUI classes not run at this commit (" + classes.length + "): " + classes.join(", "));
  return "\n\nNot passed in this train (NOT RUN, or FAILED where it says so; owed before a public release of this commit):\n" + lines.join("\n");
}

export async function readGreen(gh, policy = POLICY) {
  try { return (await gh.get("/git/ref/heads/" + policy.greenRef))?.object?.sha ?? null; }
  catch (e) { if (/HTTP 404/.test(String(e?.message))) return null; throw e; }
}

// A train-ok check is trusted for deduplication only when its external_id names the same train run and attempt and a
// publisher run of train-ok.yml on main (macrevb-1543-3); anything else is republished.
export function parseExternal(id) {
  const m = /^train-ok:(\d+):(\d+):(\d+):(\d+)$/.exec(String(id ?? ""));
  return m ? { publisher: Number(m[1]), publisherAttempt: Number(m[2]), run: Number(m[3]), attempt: Number(m[4]) } : null;
}
export const TRAIN_OK_WORKFLOW = ".github/workflows/train-ok.yml";
export async function trustedPublisherRun(gh, id, cache = new Map()) {
  if (!cache.has("pub:" + id)) {
    let r = null;
    try { r = await gh.get("/actions/runs/" + id); } catch { r = null; }
    cache.set("pub:" + id, !!r && file(r.path) === TRAIN_OK_WORKFLOW && r.head_branch === "main" && ["workflow_run", "workflow_dispatch"].includes(r.event));
  }
  return cache.get("pub:" + id);
}

// macrevb-1543-3 (coordinator ruling, round 4): green moves only while its four protecting rules are readable and
// active on it: creation, update, deletion and non_fast_forward (GET /rules/branches/green lists only active rules), and
// every ruleset they come from reads back as enforcement "active". That the modelplan-gates App is the sole bypass actor
// is verified by the coordinator with admin credentials (a daily config check): neither publisher token can read the
// bypass list. Anything unreadable or missing: hold.
export const GREEN_RULES = Object.freeze(["creation", "update", "deletion", "non_fast_forward"]);
export async function greenPublisherOnly({ gh, app, policy = POLICY }) {
  if (!app) return { ok: false, why: "no gates App token (GREEN_TOKEN)" };
  let rules;
  try { rules = await gh.get("/rules/branches/" + policy.greenRef); } catch { return { ok: false, why: "rules of " + policy.greenRef + " unreadable" }; }
  if (!Array.isArray(rules)) return { ok: false, why: "rules of " + policy.greenRef + " unreadable" };
  const types = new Set(rules.map((r) => r.type));
  const missing = GREEN_RULES.filter((t) => !types.has(t));
  if (missing.length) return { ok: false, why: policy.greenRef + " lacks " + missing.join(", ") };
  for (const id of new Set(rules.map((r) => r.ruleset_id))) {
    let rs;
    try { rs = id ? await gh.get("/rulesets/" + id) : null; } catch { rs = null; }
    if (rs?.enforcement !== "active") return { ok: false, why: "ruleset " + id + " is not readable as active" };
  }
  return { ok: true, why: null };
}
export const RECHECK_MS = 24 * 3600 * 1000;

// gh: the workflow token (reads, check runs). app: the gates App token, used only to write green.
export async function publish({ gh, app = null, git, dryRun = false, say = () => {}, summary = null, policy = POLICY, publisher = {}, now = Date.now() }) {
  const order = git.firstParent("HEAD", policy.window);
  const runs = latestPerSha(await gh.all("/actions/workflows/" + policy.workflow.split("/").pop() + "/runs?branch=main", "workflow_runs", 100), policy);
  const green = await readGreen(gh, policy);
  const cache = new Map();
  const passing = new Set();
  const records = [];
  // Commits at or behind green are judged again too (a later failed attempt supersedes their success) while their
  // newest train run changed within RECHECK_MS; green itself never moves back.
  let behind = false;
  for (const sha of order) {
    if (sha === green) behind = true;
    const run = runs.get(sha);
    if (!run) continue;
    if (behind && green && run.updated_at && now - Date.parse(run.updated_at) > RECHECK_MS) continue;
    const e = await evaluateSha({ gh, git, sha, run, policy, cache });
    records.push(e);
    let st = statusFor(e.state, describe(e));
    say({ sha, run: run.id, attempt: run.run_attempt, state: e.state, status: st?.state ?? "none" });
    if (!st) continue;
    const existing = dryRun ? null : latestCheck((await gh.get("/commits/" + sha + "/check-runs?check_name=" + policy.context + "&filter=all&per_page=100"))?.check_runs, policy);
    const ext = parseExternal(existing?.external_id);
    const trusted = !!ext && ext.run === run.id && ext.attempt === run.run_attempt && (await trustedPublisherRun(gh, ext.publisher, cache));
    // The last read before a success: the judged run is still the newest at this commit, at that attempt.
    if (["pass", "deferred"].includes(e.state) && !(await confirmNewest(gh, e, policy))) {
      e.state = "pending";
      e.train.reasons.push("a newer run or attempt appeared at this commit after it was read");
      st = statusFor("pending", describe(e));
    }
    if (e.state === "pass") passing.add(sha);
    if (dryRun) continue;
    const want = { name: policy.context, head_sha: sha, external_id: "train-ok:" + (publisher.run ?? "local") + ":" + (publisher.attempt ?? 0) + ":" + run.id + ":" + run.run_attempt,
      details_url: publisher.url ?? run.html_url, output: { title: st.description, summary: "Train run " + run.html_url + " attempt " + run.run_attempt + ", policy " + POLICY_HASH + ", tree " + e.tree + ". Judged by " + (publisher.url ?? "a local run") + "." + deferredEvidence(e, git, policy) + trainNotes(e.train) } };
    if (st.state === "in_progress") want.status = "in_progress";
    else Object.assign(want, { status: "completed", conclusion: st.state });
    // #2507: the deferred result is its own check beside a neutral train-ok, which builds and releases keep refusing.
    if (e.state === "deferred") {
      const separate = { ...want, name: DEFERRED_CONTEXT, conclusion: "success" };
      const prior = latestCheck((await gh.get("/commits/" + sha + "/check-runs?check_name=" + DEFERRED_CONTEXT + "&filter=all&per_page=100"))?.check_runs, { ...policy, context: DEFERRED_CONTEXT });
      const priorId = parseExternal(prior?.external_id);
      if (!priorId || priorId.run !== run.id || priorId.attempt !== run.run_attempt || !(await trustedPublisherRun(gh, priorId.publisher, cache)) || checkKey(prior) !== checkKey(separate)) {
        await gh.post("/check-runs", separate);
      }
    }
    if (trusted && checkKey(existing) === (want.status === "completed" ? want.conclusion : want.status) + "|" + want.output.title) continue;
    await gh.post("/check-runs", want);
  }
  let next = nextGreen({ current: green, passing, order, isAncestor: git.isAncestor });
  let held = null;
  if (next) {
    // Ref and ruleset reads first; the evidence confirmation is the last read before the write.
    const nowGreen = await readGreen(gh, policy);
    const guard = await greenPublisherOnly({ gh, app, policy });
    if (nowGreen !== green) held = "green moved to " + String(nowGreen).slice(0, 12) + " during this pass";
    else if (!guard.ok) held = guard.why;
    else if (!(await confirmNewest(gh, records.find((e) => e.sha === next), policy))) held = "a newer run or attempt appeared at " + next.slice(0, 12);
    if (held) next = null;
  }
  say({ green, next, held, dryRun });
  if (next && !dryRun) {
    // force: false makes GitHub refuse anything but a fast-forward, whatever this process believes.
    if (green) await app.patch("/git/refs/heads/" + policy.greenRef, { sha: next, force: false });
    else await app.post("/git/refs", { ref: "refs/heads/" + policy.greenRef, sha: next });
  }
  if (!summary) return { green, next, held, records };
  const evidence = [];
  for (const { train } of records) {
    if (train.state === "void" || train.state === "pending") continue;
    for (let attempt = 1; attempt <= train.attempt; attempt++) {
      const jobs = cache.get(train.run + "#" + attempt);
      const line = await headlessEvidence(gh, { id: train.run, run_attempt: attempt }, jobs ?? []);
      if (line) evidence.push(line);
    }
  }
  summary(["## main train (" + policy.context + ")", "", "green: " + (green ?? "unset") + (next ? " -> **" + next + "**" : " (unchanged" + (held ? ": " + held : "") + ")") + (dryRun ? " (dry run)" : ""), "policy " + POLICY_HASH, "",
    "| commit | tree | run/attempt | state | detail |", "|---|---|---|---|---|",
    ...records.map((e) => "| " + e.sha.slice(0, 12) + " | " + String(e.tree).slice(0, 12) + " | " + e.train.run + "/" + e.train.attempt + " | " + e.state + " | " + describe(e).replaceAll("|", "\\|") + " |"),
    ...records.filter((e) => trainNotes(e.train)).map((e) => "\n" + e.sha.slice(0, 12) + ":" + trainNotes(e.train)),
    "", ...evidence.map((line) => "- " + line),
    "", "<details><summary>evidence</summary>", "", FENCE + "json", JSON.stringify(records, null, 1), FENCE, "</details>"].join("\n"));
  return { green, next, held, records };
}

// #2552: a scheduled walkthrough ends green without walking the app while a main train waits. The run's own job records must
// show that both required Mac jobs ran and passed. The other legs decide through the run's conclusion, which must be success (#3362).
// A rerun of the failed jobs lists only those in its attempt, so each job is judged by its newest record across attempts;
// two records at that attempt, or records that cannot be ordered, are ambiguous.
export const WALKTHROUGH_JOBS = Object.freeze(["walkthrough (synthetic)", "notch-geometry"]);
export function walkthroughProblems(walk, jobs) {
  return WALKTHROUGH_JOBS.flatMap((name) => {
    const mine = (jobs ?? []).filter((j) => j.name === name);
    const last = Math.max(...mine.map((j) => j.run_attempt));
    const newest = mine.length > 1 && mine.every((j) => Number.isSafeInteger(j.run_attempt)) ? mine.filter((j) => j.run_attempt === last) : mine;
    const j = newest.length === 1 ? newest[0] : null;
    if (j && j.run_id === walk.id && j.head_sha === walk.head_sha && j.status === "completed" && j.conclusion === "success" && j.runner_name) return [];
    return [name + " " + (!mine.length ? "has no job" : !j ? "has more than one job" : j.conclusion === "success" ? "has no matching run record" : (j.conclusion ?? j.status))];
  });
}

// allowOwed (#3053): a private owner build may go out while owner evidence is owed, and names it; so may a CLI release (#3440). A public app release never sets it.
export async function verify({ gh, git, sha, allowOwed = false }) {
  if (!SHA_RE.test(sha ?? "")) throw new Error("--sha must be a full commit sha");
  const e = await evaluateSha({ gh, git, sha, run: latestPerSha(await runsAt(gh, sha)).get(sha) ?? null });
  const green = await readGreen(gh);
  const owed = owedEvidence(e.train);
  const ok = (allowOwed ? e.state === "pass" : fullProof(e.train)) && !!green && (green === sha || git.isAncestor(sha, green)) && await confirmNewest(gh, e);
  return { ok, owed, train: e, green };
}

export async function buildCheck({ gh, git, sha, walkthroughRun }) {
  if (!SHA_RE.test(sha ?? "")) return { ok: false, problems: ["--sha must be a full commit sha"] };
  const problems = [];
  const e = await evaluateSha({ gh, git, sha, run: latestPerSha(await runsAt(gh, sha)).get(sha) ?? null });
  if (e.state !== "pass") problems.push("no passing train at exactly " + sha + " (" + describe(e) + ")");
  const green = await readGreen(gh);
  if (!green || !(green === sha || git.isAncestor(sha, green))) problems.push("green (" + (green ?? "unset") + ") has not reached " + sha);
  let walk = null;
  if (!/^[1-9][0-9]*$/.test(String(walkthroughRun ?? ""))) problems.push("--walkthrough-run is required (D553 packaged walkthrough)");
  else {
    walk = await gh.get("/actions/runs/" + walkthroughRun);
    // TG-05: a manual dispatch (title = the candidate sha it was given) or a scheduled run (title = the commit it was triggered at,
    // which must also be the run's own head, so a later commit never borrows it).
    if (file(walk.path) !== ".github/workflows/test-build-walkthrough.yml" || walk.head_branch !== "main" || !["workflow_dispatch", "schedule"].includes(walk.event)
      || (walk.event === "schedule" && walk.head_sha !== sha) || walk.display_title !== "Test build walkthrough " + sha || walk.status !== "completed" || walk.conclusion !== "success")
      problems.push("walkthrough run " + walkthroughRun + " is not a green main dispatch or scheduled run titled 'Test build walkthrough " + sha + "'");
    else {
      let jobs = null;
      try { jobs = await gh.all("/actions/runs/" + walkthroughRun + "/jobs?filter=all", "jobs", 1000); } catch { /* unreadable: refused below */ }
      const missing = jobs ? walkthroughProblems(walk, jobs) : ["its jobs are unreadable"];
      if (missing.length) problems.push("walkthrough run " + walkthroughRun + " did not walk the app: " + missing.join(", "));
    }
  }
  // The last reads before authorizing, issued together: the judged train run is still the newest at this commit, at that attempt,
  // and the walkthrough is still green at the attempt read above (#2818).
  if (!problems.length) {
    const [newest, again] = await Promise.all([confirmNewest(gh, e), gh.get("/actions/runs/" + walkthroughRun)]);
    if (!newest) problems.push("no passing train at exactly " + sha + " (a newer run or attempt appeared after it was read)");
    if (again.run_attempt !== walk.run_attempt || again.status !== "completed" || again.conclusion !== "success")
      problems.push("walkthrough run " + walkthroughRun + " changed after it was read (attempt " + again.run_attempt + ", " + again.status + ", " + again.conclusion + ")");
  }
  return { ok: !problems.length, problems, owed: owedEvidence(e.train), train: e, green, walkthrough: walk && { id: walk.id, attempt: walk.run_attempt, title: walk.display_title, conclusion: walk.conclusion } };
}

// #3059 and #2584: signing rechecks the exact attempts that passed before approval.
export function releaseProofOutputs(result) {
  if (!result.ok) return "";
  const { train, walkthrough } = result;
  const proof = "train=" + train.train.run + "/" + train.train.attempt + "\n";
  return walkthrough ? proof + "walkthrough=" + walkthrough.id + "/" + walkthrough.attempt + "\n" : proof;
}

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
async function main() {
  const env = process.env;
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan";
  const gh = client({ token: env.GITHUB_TOKEN, repo });
  const git = gitTools();
  const say = (o) => console.log(JSON.stringify(o));
  const cmd = process.argv[2];
  if (cmd === "publish") {
    const summary = env.GITHUB_STEP_SUMMARY ? (t) => appendFileSync(env.GITHUB_STEP_SUMMARY, t + "\n") : null;
    const app = env.GREEN_TOKEN ? client({ token: env.GREEN_TOKEN, repo }) : null;
    const publisher = { run: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT, url: env.GITHUB_RUN_ID ? "https://github.com/" + repo + "/actions/runs/" + env.GITHUB_RUN_ID : null };
    const r = await publish({ gh, app, git, dryRun: process.argv.includes("--dry-run"), say, summary, publisher });
    if (env.TRAIN_EVIDENCE) writeFileSync(env.TRAIN_EVIDENCE, JSON.stringify(r, null, 1));
  } else if (cmd === "verify" || cmd === "build-check") {
    const allowOwed = process.argv.includes("--allow-owed");
    const sha = arg("--sha");
    const result = cmd === "verify"
      ? await verify({ gh, git, sha, allowOwed })
      : await buildCheck({ gh, git, sha, walkthroughRun: arg("--walkthrough-run") });
    say(result);
    // Standalone build-check only reports its verdict. The owner release also hands off the judged train.
    if (cmd === "build-check" && !allowOwed) {
      process.exitCode = result.ok ? 0 : 1;
      return;
    }
    if (result.ok && env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, releaseProofOutputs(result));
    if (result.owed?.length) {
      const text = owedText(result, { allowOwed, sha });
      console.log(text);
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text + "\n");
    }
    process.exitCode = result.ok ? 0 : 1;
  } else {
    console.error("usage: train.mjs publish [--dry-run] | verify --sha <sha> [--allow-owed] | build-check --sha <sha> --walkthrough-run <id> [--allow-owed]");
    process.exitCode = 2;
  }
}

if (import.meta.url === "file://" + process.argv[1]) {
  try { await main(); } catch (e) { console.error(String(e?.stack || e)); process.exitCode = 1; }
}
