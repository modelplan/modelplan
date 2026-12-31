// SPDX-License-Identifier: MIT
// D587 WP3 (merge-pipeline-v3.md "Red train to attributed revert"). train-ok.yml runs this from main after publish:
//   1. The oldest train commit newer than green whose train failed is the first red. Its failed legs are rerun ONCE on
//      the same commit after any acquisition-only reruns. Nothing is attributed before that rerun has finished. The rerun is
//      requested after a fresh exact-run read; the serialized queue retains waiting trains.
//   2. A leg green on the rerun is a flake: the train passes, nothing is reverted.
//   3. A failure counts as reproduced only when both attempts failed the same legs, every one a product failure, each in
//      the same step, and that step is not runner or toolchain setup (macrevb-1544-1) or a dependency
//      install (#2282). It is then attributed over the first-parent range (green, first red]. Every commit in that range must be a pull request that GitHub records as
//      merged into main as exactly that commit (titles are never trusted), every diff must be readable, and exactly one
//      merge may change anything outside the inert paths (docs/, root markdown) (macrevb-1544-2): green passed without
//      it, the first red failed twice with it, and nothing else that can reach a Mac build changed. Anything else (two
//      candidates, a direct push, an unreadable diff, infrastructure, a mix, only inert changes, a train revert) is
//      ambiguous and goes to the qualified fixer, never to a revert.
//   4. One incident issue (label train-red) per red range, keyed green..first-red; later reds of the same streak update
//      it. It closes once green reaches its first red, or is superseded when green moved but the red did not; never
//      while an open pull request names it as its issue (#4281): the queue would refuse that repair. The
//      attribution is recomputed from GitHub on every pass. With TRAIN_REVERT=on a proved culprit without a recorded
//      revert PR is emitted as a revert plan on every pass (macrevb-1544-5); scripts/train/revert.mjs re-verifies it and is
//      idempotent: it finds and records an existing revert PR (by its branch) instead of opening another.
//   Switches (CR-1796709538): TRAIN_RED_INCIDENT=on runs this pass at all (unset: nothing, today's behaviour);
//   TRAIN_REVERT=on additionally emits revert plans. The three pre-activation follow-ups have landed: macrevb-1544-1 (named
//   checkout and runner preparation steps are infrastructure), -7 (a failed-jobs-only retry that succeeds carries the earlier
//   attempts' passing legs: the SHA passes, no incident) and -8 (the rerun is requested only for the newest run at the SHA).
//   The switches themselves stay off until the owner turns them on: TRAIN_RED_INCIDENT first, TRAIN_REVERT after its token.
//   node scripts/train/red.mjs [--dry-run]   GITHUB_TOKEN (actions: write, issues: write), GITHUB_REPOSITORY,
//                                            TRAIN_RED_INCIDENT, TRAIN_REVERT, GITHUB_OUTPUT (revert=<plan json>)
import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { failedTestIds, readJobAnnotations, testIds } from "./test-evidence.mjs";
import { ownIssues } from "../approved-target.mjs";
import { askAgain, client } from "../merge-gates/github.mjs";
import { capacityNotes, isCapacityMiss, trainUnstarted } from "../merge-gates/hosted-retry.mjs";
import { SHARED_MAC_GROUP_NAMES } from "./shared-mac.mjs";
import { replacementFor } from "./fallback.mjs";
import { POLICY, allLegs, evaluateSha, latestPerSha, readGreen, gitTools, judgeTrain, earlierAttemptJobs, interruptedHeadless, headlessLoss, headlessReleased } from "./train.mjs";

export const LABEL = "train-red";
export const INERT = Object.freeze([/^docs\//, /^[^/]+\.md$/]);
const STATE_RE = /<!-- train-red-state (.*?) -->/s;
const BS = String.fromCharCode(92);
export const REVERT_BRANCH = (pr, sha) => "train-revert/pr-" + pr + "-" + sha.slice(0, 12);
// Owner legs and the shared Mac checks. Independently routed hosted jobs have their own report.
export const RED_POLICY = Object.freeze({ ...POLICY, hostedMain: false, sharedMain: true });
export const WORKFLOW_API = "/actions/workflows/" + POLICY.workflow.split("/").pop();
const trainLegs = allLegs(POLICY, true);
const sharedJobs = new Set(SHARED_MAC_GROUP_NAMES);

export const inert = (path) => INERT.some((re) => re.test(path));
export const isTrainRevert = (c) => String(c.branch ?? "").startsWith("train-revert/");

// --- product evidence (macrevb-1544-1) ------------------------------------------------------------------------------
// A failed step that only prepares the runner or the toolchain is not a product result, even on an admitted owner Mac.
// GitHub's own steps, every action step ("Run owner/action@ref"), the owner-Mac admission and Xcode selection steps and
// any step named "Infrastructure..." (trusted-mac.yml) count as setup. A job without a recorded failed step has no
// product evidence either.
// macrevb-1544-1: also the named steps of the pinned trusted-mac.yml that prepare the runner before any product test: the
// named checkout of main's build-seed script (an action step with a name of its own is not "Run owner/action@ref"), the
// fetch of main, the scratch path, the GUI-Mac refusal, the hosted Xcode requirement and the seed warm-up.
// #2283: "Pin Xcode" (desktop.yml app-smoke and the other hosted Mac jobs) fails when the pinned build is not installed.
// The named GUI artifact uploads are also action steps. Their transport errors cannot prove a product failure.
export const SETUP_STEPS = Object.freeze([/^Set up (?:job|runner)$/, /^Complete (?:job|runner)$/, /^Post /, /^Run [\w.-]+\/[\w./-]+@/, /^Run actions\//,
  /^Infrastructure\b/i, /owner Macs only/i, /^Select Xcode\b/, /^Record OS\b/,
  /^Check out\b/i, /^Checkout\b/i, /^Fetch main\b/, /^One scratch path\b/, /^Refuse the GUI Mac\b/, /^Require Xcode\b/, /^Pin Xcode\b/, /^Warm the builds\b/,
  /^Isolate home, caches and temporary files\b/, /^Remove .*scratch\b/, /^Keep the GUI leg test log$/, /^Archive offscreen Dock visual probes$/]);
export function failingStep(job) {
  const steps = Array.isArray(job?.steps) ? [...job.steps].sort((a, b) => (a.number ?? 0) - (b.number ?? 0)) : [];
  return steps.find((s) => s.conclusion === "failure")?.name ?? null;
}
// #2282: steps that run npm ci and then build or test. The Jobs API has one result for the whole step, so a failed download
// looks like a broken build: the step is named, but it is no product evidence. Split the install out to make it one again.
export const DEPENDENCY_INSTALL_STEPS = Object.freeze(["Build the official cockpit and its pins", "Canonical web/native pin regression (no GUI)",
  "Build the canonical cockpit editions and admission pins for Glance", "Build both editions, generate their pins, rebuild from scratch and require the same pins"]);
// The failed legs of one judged attempt with their failing step. A product failure without a failing step, or failing in
// a setup step, becomes infrastructure. earlier: the verdict of the attempt before; a leg rerun-failed-jobs did not rerun
// because it passed there is not a failure of this attempt.
export function evidence(verdict, jobs, earlier = null) {
  const out = [];
  for (const f of verdict.failed) {
    if (f.cls === "missing" && earlier && earlier.legs.some((l) => l.key === f.key && l.conclusion === "success") && !earlier.failed.some((e) => e.key === f.key)) continue;
    if (f.cls !== "product") {
      out.push({ ...f, ...(f.cls === "not-acquired" ? { cls: "infrastructure", outcome: "not acquired" } : {}), step: null });
      continue;
    }
    // The Jobs API has one outcome for the whole composite, including checkout,
    // setup and uploads. Name the check, but require finer evidence for a revert.
    if (f.shared) { out.push({ ...f, cls: "infrastructure" }); continue; }
    const row = verdict.legs.find((l) => l.key === f.key);
    const step = failingStep((jobs ?? []).find((j) => row?.id != null && j.id === row.id));
    if (!step) out.push({ ...f, cls: "infrastructure", step: null, why: f.why + "; no failed step recorded" });
    else if (SETUP_STEPS.some((re) => re.test(step))) out.push({ ...f, cls: "infrastructure", step, why: f.why + "; failed in setup step " + step });
    else if (DEPENDENCY_INSTALL_STEPS.includes(step)) out.push({ ...f, cls: "infrastructure", step, why: f.why + "; the failed step also installs dependencies: " + step });
    else out.push({ ...f, step });
  }
  return out;
}
// null when the judged attempt reproduces the attempt before exactly (same legs, all product, same failing step), else why not.
export function notReproduced(previous, failed) {
  if (!Array.isArray(previous)) return "no record of the attempt before";
  if (!previous.length) return "the attempt before did not fail";
  const bad = previous.filter((f) => f.cls !== "product");
  if (bad.length) return "the attempt before failed outside the product: " + bad.map((f) => f.key + " " + f.cls).join(", ");
  const key = (l) => l.map((f) => f.key + "@" + f.step).sort().join(", ");
  if (key(previous) !== key(failed)) return "the attempts failed differently: " + key(previous) + " then " + key(failed);
  return null;
}

// failed / previous: the failed legs of the judged attempt and of the attempt before ([{key, cls, step}]); attempt: the
// judged attempt's number. range: first-parent commits (green, first red], oldest first: [{sha, pr, verified, files,
// branch}] (verifyRange). -> {kind: none|await-rerun|infrastructure|ambiguous|culprit, culprit, suspects, why}
export function attribute({ failed, previous = null, attempt, range }) {
  const out = { kind: "none", culprit: null, suspects: [], why: "" };
  if (!failed.length) return out;
  const product = failed.filter((f) => f.cls === "product");
  const list = failed.map((f) => f.key + " " + f.cls).join(", ");
  if (!product.length) return { ...out, kind: "infrastructure", why: "no product failure: " + list };
  if (attempt < 2) return { ...out, kind: "await-rerun", why: "first attempt: rerun once before attributing" };
  if (product.length !== failed.length) return { ...out, kind: "ambiguous", why: "product and infrastructure failures together: " + list };
  const nr = notReproduced(previous, failed);
  if (nr) return { ...out, kind: "ambiguous", why: "not a reproduced product failure: " + nr };
  if (!range.length) return { ...out, kind: "ambiguous", why: "no commit between green and the first red" };
  const direct = range.filter((c) => !c.verified || !Number.isSafeInteger(c.pr));
  if (direct.length) return { ...out, kind: "ambiguous", why: "not a verified pull request merge: " + direct.map((c) => c.sha.slice(0, 12)).join(", ") };
  const unread = range.filter((c) => !Array.isArray(c.files) || !c.files.length);
  if (unread.length) return { ...out, kind: "ambiguous", why: "no readable diff for " + unread.map((c) => "#" + c.pr).join(", ") };
  const suspects = range.filter((c) => c.files.some((f) => !inert(f)));
  out.suspects = suspects.map((c) => ({ sha: c.sha, pr: c.pr }));
  if (!suspects.length) return { ...out, kind: "ambiguous", why: "every merge in the range is inert: the cause is outside the code (runner, toolchain, time)" };
  if (suspects.length > 1) return { ...out, kind: "ambiguous", why: "more than one merge can reach a Mac build (" + suspects.map((c) => "#" + c.pr).join(", ") + "): an interaction is not excluded" };
  if (isTrainRevert(suspects[0])) return { ...out, kind: "ambiguous", why: "the only candidate is itself a train revert" };
  return { ...out, kind: "culprit", culprit: { sha: suspects[0].sha, pr: suspects[0].pr }, why: "only #" + suspects[0].pr + " changes a non-inert path between green and the first red, whose attempt " + attempt + " reproduced the earlier failure (" + failed.map((f) => f.key + ": " + f.step).join(", ") + ")" };
}

export function parseState(body) {
  const m = STATE_RE.exec(body ?? "");
  try { return m ? JSON.parse(m[1]) : null; } catch { return null; }
}
// macrevb-1544-6: everything this module or revert.mjs writes in public (incident title, body, embedded state, comments,
// the revert PR) is built from this allow-list only. A failed leg is its policy key, its class and the failing step's
// name (text of the public workflow file); never the runner name, runner group, labels or a free-text reason, which
// carry owner-runner identity (train.mjs's "why"). Shared job outcomes are reported separately from revert eligibility.
export const CLASSES = Object.freeze({ product: "failed on an admitted runner", infrastructure: "cause not separated",
  unknown: "cause not separated", missing: "no job for this leg in the attempt" });
const SAFE_KEY = /^[a-z0-9][a-z0-9:._-]{0,80}$/i;
const safeStep = (s) => (typeof s === "string" && s ? s.replace(/[\x00-\x1f]/g, " ").slice(0, 160) : null);
const SHARED_CAUSE = "one job for several checks, cause not separated";
export function publicLeg(f) {
  const hosted = trainLegs.find((leg) => leg.caller && leg.match({ name: f?.key }));
  const leg = {
    key: hosted ? hosted.caller.slice("hosted-".length) : SAFE_KEY.test(String(f?.key ?? "")) ? f.key : "unknown",
    cls: Object.hasOwn(CLASSES, f?.cls) ? f.cls : "unknown",
    step: safeStep(f?.step),
  };
  const tests = f?.tests?.filter((id) => /^[A-Za-z_][A-Za-z0-9_./:-]{0,199}$/.test(id));
  if (f?.repetitionUnknown === true) leg.repetitionUnknown = true;
  if (tests?.length) return { ...leg, outcome: "test failure", tests };
  if (f?.shared || f?.outcome === SHARED_CAUSE) return { ...leg, outcome: SHARED_CAUSE };
  if (["not acquired", "cancelled", "setup step failed", "admission refused"].includes(f?.outcome)) leg.outcome = f.outcome;
  return leg;
}
const sha40 = (v) => (/^[0-9a-f]{40}$/.test(String(v ?? "")) ? v : null);
const int = (v) => (Number.isSafeInteger(v) ? v : null);
// The incident state as it is stored and shown: named fields only.
export function publicState(s) {
  const a = s.attribution ?? {};
  const ref = (c) => (c && sha40(c.sha) ? { sha: c.sha, pr: int(c.pr) } : null);
  return {
    fingerprint: typeof s.fingerprint === "string" && /^[0-9a-f]{40}\.\.[0-9a-f]{40}$/.test(s.fingerprint) ? s.fingerprint : null,
    green: sha40(s.green), red: sha40(s.red), latest: sha40(s.latest), run: int(s.run), attempt: int(s.attempt),
    failed: (s.failed ?? []).map(publicLeg),
    previous: Array.isArray(s.previous) ? s.previous.map(publicLeg) : null,
    range: (s.range ?? []).map((c) => ({ sha: sha40(c.sha), pr: int(c.pr), inert: !!c.inert })),
    attribution: { kind: ["none", "await-rerun", "infrastructure", "ambiguous", "culprit"].includes(a.kind) ? a.kind : "ambiguous", culprit: ref(a.culprit), suspects: (a.suspects ?? []).map(ref).filter(Boolean), why: String(a.why ?? "").slice(0, 600) },
    revertPr: int(s.revertPr), revertHead: s.revertPr ? sha40(s.revertHead) : null,
    plannedAt: typeof s.plannedAt === "string" ? s.plannedAt.slice(0, 40) : null,
  };
}
export function renderIncident(input, repo) {
  const s = publicState(input);
  const cell = (v) => String(v ?? "").replaceAll("|", BS + "|");
  const legs = s.failed.map((f) => {
    const previous = s.previous?.find((p) => p.key === f.key && p.step === f.step);
    const repeated = s.attempt >= 2 && f.tests?.length && previous?.tests?.join(",") === f.tests.join(",");
    const comparison = f.repetitionUnknown ? " (repetition unknown)" : repeated ? " (failed the same way twice)" : "";
    const detail = f.tests?.length ? f.outcome + ": " + f.tests.join(", ") : f.outcome ?? CLASSES[f.cls];
    const kind = f.tests?.length ? "test" : f.outcome === SHARED_CAUSE ? "shared job" : f.cls === "product" ? f.cls : "unconfirmed";
    return "| " + f.key + " | " + kind + " | " + cell(f.step) + " | " + cell(detail) + comparison + " |";
  });
  const a = s.attribution;
  const inconclusive = s.failed.some((f) => f.outcome === SHARED_CAUSE || f.tests?.length && f.cls !== "product");
  const next = a.kind === "culprit"
    ? "Culprit: #" + a.culprit.pr + " (merge " + a.culprit.sha.slice(0, 12) + "): " + a.why + ". " + (s.revertPr ? "Revert: #" + s.revertPr + "." : s.plannedAt ? "A revert PR is being opened (planned " + s.plannedAt + ")." : "TRAIN_REVERT is off: the qualified fixer decides.")
    : inconclusive || a.kind === "infrastructure" ? "No automatic revert: the evidence does not establish which merge caused the failure. The qualified fixer decides."
    : "No automatic revert (" + a.kind + "): " + a.why + ". The qualified fixer decides.";
  return [
    "The main train is red (D587 WP3). Merging continues; test builds are withheld for every commit from " + s.red.slice(0, 12) + " until green passes it.",
    "",
    "- green: [" + s.green.slice(0, 12) + "](https://github.com/" + repo + "/commit/" + s.green + ")",
    "- first red: [" + s.red.slice(0, 12) + "](https://github.com/" + repo + "/commit/" + s.red + "), train run " + s.run + " attempt " + s.attempt,
    "- latest red: " + s.latest.slice(0, 12),
    "- range: " + s.range.map((c) => (c.pr ? "#" + c.pr : c.sha.slice(0, 12)) + (c.inert ? " (inert)" : "")).join(", "),
    "",
    "| leg | class | failed step | detail |", "|---|---|---|---|", ...legs,
    "",
    next,
    "",
    "## Done when",
    "The repair is on main and the next train is green in the failed leg.",
    "",
    "<!-- train-red-state " + JSON.stringify(s).replaceAll("-->", "--" + BS + "u003e") + " -->",
  ].join("\n");
}

// One evaluation pass, from the train commits newer than green (evaluated, newest first) and the open incidents.
// -> {rerun: run id | null, incident: {fingerprint, green, red, latest, run, attempt, failed} | null,
//     close: [{number, why}]}
// Reduced historical coverage withholds full proof but is not a red-train incident.
// A lost headless Mac can need the ordinary retry when requeue did not run.
// Only the first attempt qualifies, so a loss alone never opens an incident.
const isRed = ({ train }) => train.state === "fail" ||
  (train.state === "unverified" && train.attempt === 1 && train.failed.length === 1 && train.failed[0].notRun);
export function plan({ green, records, open, isAncestor }) {
  const reds = records.filter(isRed);
  const first = reds.at(-1) ?? null; // the oldest red after green
  const fingerprint = first ? green + ".." + first.sha : null;
  const close = open.filter((s) => s.fingerprint !== fingerprint).map((s) => ({
    number: s.number,
    why: s.red && (s.red === green || isAncestor(s.red, green)) ? "green reached " + green.slice(0, 12) + ", past the first red " + s.red.slice(0, 12) + ": recovered" : "superseded: green moved to " + green.slice(0, 12) + (first ? "; the red range is now " + fingerprint : "; no red train after it"),
  }));
  if (!first) return { rerun: null, incident: null, close };
  const failed = first.train.failed;
  if ((first.train.attempt < 2 || first.train.ordinaryRetryAvailable) && failed.length) {
    return { rerun: first.train.run, rerunSha: first.sha, rerunAttempt: first.train.attempt, incident: null, close };
  }
  return { rerun: null, incident: { fingerprint, green, red: first.sha, latest: reds[0].sha, run: first.train.run, attempt: first.train.attempt, failed }, close };
}

// The incident state for this pass. assessed: assess() for its first red (recomputed every pass); prev: the open incident
// with this fingerprint; carry: any open incident with the same first red (a superseded one), whose revert PR is kept so
// the same red never gets a second revert. revert: emit the plan (every pass until a revert PR is recorded; the writer is
// idempotent per revert branch).
export function nextState({ incident, assessed, prev, carry, revertOn, now }) {
  const attribution = assessed.attribution;
  const s = { fingerprint: incident.fingerprint, green: incident.green, red: incident.red, latest: incident.latest, run: incident.run, attempt: incident.attempt,
    failed: assessed.failed.map(publicLeg), previous: Array.isArray(assessed.previous) ? assessed.previous.map(publicLeg) : null, range: assessed.range.map(({ sha, pr, files }) => ({ sha, pr: pr ?? null, inert: Array.isArray(files) && files.length > 0 && files.every(inert) })),
    attribution, revertPr: prev?.revertPr ?? carry?.revertPr ?? null, revertHead: prev?.revertPr ? prev.revertHead : carry?.revertHead ?? null,
    plannedAt: prev?.plannedAt ?? carry?.plannedAt ?? null };
  const revert = attribution.kind === "culprit" && revertOn && !s.revertPr;
  if (revert && !s.plannedAt) s.plannedAt = now;
  return { state: s, revert };
}
export const revertPlan = (state, incident) => ({ pr: state.attribution.culprit.pr, sha: state.attribution.culprit.sha, incident, red: state.red, green: state.green, run: state.run, attempt: state.attempt, legs: state.failed.map((f) => f.key) });

// --- reading the evidence -------------------------------------------------------------------------------------------
function git(cwd, ...a) { return spawnSync("git", a, { cwd, encoding: "utf8", maxBuffer: 64 << 20 }); }
// The first-parent commits (green, red] and their changed paths from git; files null when the diff is unreadable.
export function rangeOf(green, red, cwd = process.cwd()) {
  const list = git(cwd, "rev-list", "--first-parent", "--reverse", green + ".." + red);
  if (list.status !== 0) throw new Error("cannot list " + green + ".." + red);
  return list.stdout.split("\n").filter(Boolean).map((sha) => {
    const d = git(cwd, "diff", "--no-renames", "--name-only", "-z", sha + "^1", sha);
    return { sha, files: d.status === 0 ? d.stdout.split("\0").filter(Boolean) : null };
  });
}
// macrevb-1544-2: each commit's pull request from GitHub's own record: merged into main as exactly this commit. Anything
// else (a direct push, whatever its title says) has no pr and is unverified.
export async function verifyRange(gh, range) {
  const out = [];
  for (const c of range) {
    const pulls = await gh.get("/commits/" + c.sha + "/pulls");
    const p = (Array.isArray(pulls) ? pulls : []).find((x) => x?.merge_commit_sha === c.sha && !!x.merged_at && x.base?.ref === "main" && Number.isSafeInteger(x.number));
    out.push({ ...c, pr: p ? p.number : null, branch: p ? p.head?.ref ?? null : null, verified: !!p });
  }
  return out;
}
// One attempt of a completed train run at sha, judged from that attempt's own job records.
export async function judgeAttempt(gh, run, sha, n) {
  const jobs = await gh.all("/actions/runs/" + run.id + "/attempts/" + n + "/jobs", "jobs", 1000);
  const attempt = { ...run, run_attempt: n };
  const carried = await earlierAttemptJobs(gh, attempt);
  const verdict = await judgeTrain(gh, { run: attempt, jobs, sha, policy: RED_POLICY, carried });
  return { verdict, jobs: [...jobs, ...carried] };
}

// Restore the ordinary retry for an executed failure only when every intervening
// attempt proves a physical acquisition rerun. Dependent result jobs may also run.
async function ordinaryRetryAfterAcquisition(gh, run, cache, train) {
  const previous = new Map();
  const seen = new Set();
  for (let n = 1; n <= run.run_attempt; n++) {
    const jobs = cache.get(run.id + "#" + n) ?? [];
    const current = jobs.filter((j) => !seen.has(j.id));
    if (!current.length || current.some((j) => j.run_id !== run.id || j.head_sha !== run.head_sha || j.run_attempt !== n
        || j.status !== "completed" || !Number.isSafeInteger(j.id) || !j.name)
        || new Set(current.map((j) => j.name)).size !== current.length) return false;
    if (n > 1) {
      const rerun = current.map((j) => previous.get(j.name)).filter(Boolean);
      if (rerun.some((j) => j.runner_name && ["failure", "cancelled", "timed_out"].includes(j.conclusion)
          && (sharedJobs.has(j.name) || trainLegs.some((leg) => leg.match(j))) && !headlessLoss(j))) return false;
      if (rerun.some((j) => headlessLoss(j) || headlessReleased(j))) {
        if ([...previous.values()].some((j) => j.steps?.some((step) => step.conclusion === "failure"))) return false;
      } else {
        const notes = await capacityNotes(gh, rerun, trainUnstarted);
        if (!rerun.some((j) => isCapacityMiss(j, notes, trainUnstarted))) return false;
      }
    }
    for (const j of current) {
      seen.add(j.id);
      previous.set(j.name, j);
    }
  }
  const failedKeys = new Set(train.failed.map((leg) => leg.key));
  const failedIds = new Set(train.legs.filter((leg) => failedKeys.has(leg.key)).map((leg) => leg.id));
  return [...previous.values()].some((j) => failedIds.has(j.id) && j.runner_name
    && ["failure", "cancelled", "timed_out"].includes(j.conclusion)
    && j.steps?.some((step) => step.conclusion && step.conclusion !== "skipped"));
}
// Standalone jobs do not all emit the shared Mac annotations. Only the
// bounded identifiers from the test reader may leave the job log.
async function jobTests(job, step, repo, subtests) {
  const token = process.env.GITHUB_TOKEN;
  const headers = { "user-agent": "modelplan-train-red" };
  if (token) headers.authorization = "Bearer " + token;
  try {
    const log = await askAgain(async () => {
      const response = await fetch(`https://api.github.com/repos/${repo}/actions/jobs/${job.id}/logs`, {
        headers, signal: AbortSignal.timeout(15000),
      });
      return response.ok ? response.text() : null;
    });
    if (log === null) return [];
    const failed = job.steps.find((s) => s.name === step && s.conclusion === "failure");
    const start = Date.parse(failed.started_at);
    const end = Date.parse(failed.completed_at);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return [];
    const lines = log.split("\n").map((line) => {
      const stamp = /^\d{4}-\d\d-\d\dT[\d:.]+Z /.exec(line);
      if (!stamp) return "";
      const time = Date.parse(stamp[0].trim());
      if (!Number.isFinite(time) || time < start || time >= end + 1000) return "";
      return line.slice(stamp[0].length);
    });
    return failedTestIds(lines.join("\n"), { structuredOnly: true, subtests }).sort();
  } catch {
    return [];
  }
}

async function describeFailures(gh, repo, attempt, failures, annotations, subtests, earlier = false) {
  for (const f of failures) {
    const row = attempt.verdict.legs.find((l) => l.key === f.key);
    const job = attempt.jobs.find((j) => j.run_attempt === attempt.verdict.attempt && (row ? j.id === row.id : j.name === f.key));
    if (job?.conclusion === "cancelled") f.outcome = "cancelled";
    if (!job || job.conclusion !== "failure" || !Number.isSafeInteger(job.id) || job.head_sha !== attempt.verdict.sha) continue;
    if (!f.shared) f.step = failingStep(job);
    if (!f.step) continue;
    if (SETUP_STEPS.some((re) => re.test(f.step))) {
      f.outcome = /owner Macs only|^Infrastructure admission/i.test(f.step) ? "admission refused" : "setup step failed";
      continue;
    }
    if (!annotations.has(job.id)) {
      try {
        annotations.set(job.id, await readJobAnnotations(gh, job.id));
      } catch (error) {
        // A composite job needs stage-specific annotations. A standalone
        // job can still supply evidence from its own failed step.
        if (f.shared && !earlier) throw error;
        annotations.set(job.id, null);
      }
    }
    f.tests = testIds(annotations.get(job.id), f.step);
    if (!f.shared && !f.tests.length) {
      const paths = new Set();
      f.tests = await jobTests(job, f.step, repo, paths);
      subtests.set(f, paths);
    }
    if (earlier && !f.tests.length && annotations.get(job.id) === null) f.repetitionUnknown = true;
  }
}

// Everything an attribution of the train run at red rests on, read fresh from GitHub and git.
export async function assess({ gh, green, red, run, readRange = rangeOf, recordTests = false, repo = "modelplan/modelplan" }) {
  const n = run.run_attempt;
  const cur = await judgeAttempt(gh, run, red, n);
  const before = n >= 2 ? await judgeAttempt(gh, run, red, n - 1) : null;
  const failed = evidence(cur.verdict, cur.jobs, before?.verdict ?? null);
  const previous = before ? evidence(before.verdict, before.jobs) : null;
  const range = await verifyRange(gh, readRange(green, red));
  const separateExecutions = failed.every(({ key }) => {
    const current = cur.verdict.legs.find((leg) => leg.key === key);
    const earlier = before?.verdict.legs.find((leg) => leg.key === key);
    return current?.id != null && earlier?.id != null && current.attempt === n && current.id !== earlier.id;
  });
  const attribution = attribute({ failed, previous: separateExecutions ? previous : null, attempt: n, range });
  if (recordTests) {
    const annotations = new Map();
    const subtests = new Map();
    await describeFailures(gh, repo, cur, failed, annotations, subtests);
    if (before) {
      const comparable = previous.filter((p) => failed.some((f) => f.key === p.key && f.tests?.length));
      await describeFailures(gh, repo, before, comparable, annotations, subtests, true);
      for (const f of failed) {
        const prior = comparable.find((p) => p.key === f.key && p.step === f.step);
        if (!prior) continue;
        const currentPaths = subtests.get(f) ?? new Set();
        const earlierPaths = subtests.get(prior) ?? new Set();
        if (prior.repetitionUnknown || currentPaths.size !== earlierPaths.size ||
            [...currentPaths].some((path) => !earlierPaths.has(path))) {
          f.repetitionUnknown = true;
        }
      }
    }
  }
  return { run: run.id, attempt: n, failed, previous, range, attribution };
}

// The newest train run at exactly sha (a later run or rerun supersedes the earlier ones).
export async function latestRunAt(gh, sha) {
  return latestPerSha(await gh.all(WORKFLOW_API + "/runs?branch=main&head_sha=" + sha, "workflow_runs", 100)).get(sha) ?? null;
}

// #4281: the open pull requests that name one of the issues as their own ("Closes" or "Part of"), by the rule of the gate
// that refuses a queued pull request whose issue is closed (approved-target.mjs). Returns issue number -> pull requests.
// An incomplete list closes nothing: the pass fails and the next one reads again.
async function openRepairs(gh, repo, numbers) {
  const { items, complete } = await gh.pages("/pulls?state=open", null, 3000);
  if (!complete) throw new Error("the open pull requests were not read completely: no incident is closed");
  const repairs = new Map();
  for (const pr of items) {
    for (const n of ownIssues(pr.body, repo)) if (numbers.includes(n)) repairs.set(n, [...(repairs.get(n) ?? []), pr.number]);
  }
  return repairs;
}

// A later red train must not block an already proven release candidate.
async function createIncident(gh, issue, say) {
  let milestone;
  try {
    const { items, complete } = await gh.pages("/milestones?state=open", null, 1000);
    if (complete) milestone = items.find((m) => m.title === "Later")?.number;
  } catch { /* Keep the incident visible if the plan cannot be read. */ }
  if (Number.isSafeInteger(milestone)) {
    try {
      return await gh.post("/issues", { ...issue, milestone });
    } catch (error) {
      // Retry only a rejected create, never an uncertain outcome.
      if (!/^POST \/issues: HTTP 4\d\d\b/.test(error.message)) throw error;
    }
  }
  say({ warning: "Opening the red train incident without the Later milestone" });
  return gh.post("/issues", issue);
}

// One pass. Returns the revert plan to hand to the revert job (or null).
export async function runRed({ gh, tools, incidentOn = false, revertOn, dryRun = false, switchOn = true, readRange = rangeOf, now = () => new Date().toISOString(), repo = "modelplan/modelplan", say = () => {} }) {
  // CR-1796709538: TRAIN_RED_INCIDENT (default off) gates every write of this pass: reruns, incidents and closes.
  if (!incidentOn) { say({ off: "TRAIN_RED_INCIDENT is not on: no rerun, no incident" }); return null; }
  const green = await readGreen(gh);
  if (!green) { say({ green: null, note: "no green yet: nothing to attribute" }); return null; }
  const runs = latestPerSha(await gh.all(WORKFLOW_API + "/runs?branch=main", "workflow_runs", 100));
  const commits = tools.firstParent("HEAD", POLICY.window);
  const records = [];
  const cache = new Map();
  for (const sha of commits) {
    if (sha === green) break;
    const run = runs.get(sha);
    if (!run) continue;
    const record = run.status === "completed" ? await evaluateSha({ gh, git: tools, sha, run, policy: RED_POLICY, cache })
      : { sha, train: { state: "pending", run: run.id, status: run.status } };
    // A cancelled run alone is not a product incident, but cancellation must
    // not hide a product failure that already ran on this exact commit.
    const lost = record.train.state === "unverified" && record.train.failed?.some((failure) => failure.notRun);
    if (lost || (run.conclusion === "cancelled" && !record.train.failed?.some((failure) => failure.cls === "product"))) {
      if ([...runs.values()].some((r) => r.id > run.id) ||
          !await interruptedHeadless(gh, run, cache.get(run.id + "#" + run.run_attempt))) continue;
    }
    records.push(record);
  }
  const firstRed = records.findLast(isRed);
  if (firstRed?.train.attempt > 1) {
    firstRed.train.ordinaryRetryAvailable = await ordinaryRetryAfterAcquisition(gh, runs.get(firstRed.sha), cache, firstRed.train);
  }
  const issues = (await gh.all("/issues?state=open&labels=" + LABEL, null, 300)).filter((i) => !i.pull_request);
  const open = issues.map((i) => ({ ...(parseState(i.body) ?? {}), number: i.number })).filter((s) => s.fingerprint);
  const p = plan({ green, records, open, isAncestor: tools.isAncestor });
  say({ green, reds: records.filter(isRed).map((e) => e.sha), rerun: p.rerun, wait: p.wait ?? null, incident: p.incident?.fingerprint ?? null, close: p.close });
  if (p.rerun) {
    // Check the exact SHA first, then read the branch-wide waiting slot immediately before the write.
    const exact = await latestRunAt(gh, p.rerunSha);
    const fresh = await gh.all(WORKFLOW_API + "/runs?branch=main", "workflow_runs", 100);
    const newest = latestPerSha(fresh).get(p.rerunSha) ?? exact;
    const sameAttempt = (r) => r?.id === p.rerun && r.status === "completed" && r.run_attempt === p.rerunAttempt;
    const train = records.find((e) => e.sha === p.rerunSha).train;
    const superseded = train.state === "unverified" && [...latestPerSha(fresh).values()].some((r) => r.id > p.rerun);
    if (!sameAttempt(exact) || !sameAttempt(newest) || superseded) say({ deferred: p.rerun, why: "run " + p.rerun + " is no longer the newest completed run at " + p.rerunSha.slice(0, 12) });
    else {
      // Rerunning every failed job would also start hosted misses that a replacement already covered. Then rerun one failed leg
      // only; the others are not reproduced, so the attribution goes to the fixer. Not with MAC_POOL_INVENTORY off.
      const all = Array.from({ length: p.rerunAttempt }, (_, i) => cache.get(p.rerun + "#" + (i + 1)) ?? []).flat();
      const covered = switchOn && all.some((j) => replacementFor(all, j));
      // A failure outside every named check has the physical job's name as its key, not a leg's (#2555).
      const physical = (key) => all.filter((j) => j.name === key && j.runner_name && ["failure", "cancelled", "timed_out"].includes(j.conclusion)).at(-1)?.id;
      const target = covered ? train.failed.map((f) => train.legs.find((l) => l.key === f.key && l.id != null)?.id ?? physical(f.key)).find(Boolean) : null;
      if (covered && !target) {
        // Nothing can be started again on its own: open the incident now, or this red would be deferred on every pass.
        say({ norerun: p.rerun, why: "no failed job can be rerun without a hosted miss that its replacement covers" });
        p.incident = { fingerprint: green + ".." + p.rerunSha, green, red: p.rerunSha, latest: records.find(isRed).sha, run: p.rerun, attempt: p.rerunAttempt, failed: train.failed };
      }
      else if (dryRun) {
        const jobs = cache.get(p.rerun + "#" + p.rerunAttempt);
        say({ wouldRerun: p.rerun, jobs: jobs.filter((j) => ["failure", "cancelled", "timed_out"].includes(j.conclusion)).map((j) => j.name),
          kept: jobs.filter((j) => j.conclusion === "success").map((j) => j.name) });
      } else await gh.post(target ? "/actions/jobs/" + target + "/rerun" : "/actions/runs/" + p.rerun + "/rerun-failed-jobs", {});
      if (!dryRun && !(covered && !target)) say({ reran: p.rerun, ...(target ? { job: target } : {}) });
    }
  }
  let out = null;
  if (p.incident) {
    const prev = open.find((s) => s.fingerprint === p.incident.fingerprint);
    const carry = open.find((s) => s.red === p.incident.red && s.fingerprint !== p.incident.fingerprint);
    const run = runs.get(p.incident.red);
    const assessed = await assess({ gh, green, red: p.incident.red, run, readRange, recordTests: true, repo });
    const { state, revert } = nextState({ incident: p.incident, assessed, prev, carry, revertOn, now: now() });
    const body = renderIncident(state, repo);
    let number = prev?.number;
    const changed = !number || issues.find((i) => i.number === number)?.body !== body;
    if (dryRun) {
      say({ wouldWriteIncident: changed ? (number ? "update" : "create") : null, state: publicState(state), revert: revert ? revertPlan(state, number ?? null) : null });
    } else if (number) { if (changed) await gh.patch("/issues/" + number, { body }); }
    else {
      try { await gh.post("/labels", { name: LABEL, color: "b60205", description: "The main train is red (D587 WP3); merging continues, builds are held" }); } catch { /* exists */ }
      number = (await createIncident(gh, {
        title: "Main train red at " + state.red.slice(0, 12) + ": " + state.failed.map((f) => f.key).join(", "),
        body, labels: [LABEL, "priority:P0"],
      }, say)).number;
    }
    if (!dryRun) {
      if (revert) out = revertPlan(state, number);
      say({ incident: number, attribution: state.attribution.kind, revert });
    }
  }
  // Read last, so that a repair opened during this pass counts.
  const repairs = p.close.length ? await openRepairs(gh, repo, p.close.map((c) => c.number)) : new Map();
  for (const c of p.close) {
    if (repairs.has(c.number)) { say({ kept: c.number, repairs: repairs.get(c.number) }); continue; }
    if (dryRun) continue; // The initial plan already reports the closures.
    await gh.post("/issues/" + c.number + "/comments", { body: c.why + ". Closing." });
    await gh.patch("/issues/" + c.number, { state: "closed", state_reason: "completed" });
  }
  return out;
}

async function main() {
  const env = process.env;
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan";
  const gh = client({ token: env.GITHUB_TOKEN, repo });
  const out = await runRed({ gh, tools: gitTools(), incidentOn: env.TRAIN_RED_INCIDENT === "on", revertOn: env.TRAIN_RED_INCIDENT === "on" && env.TRAIN_REVERT === "on",
    dryRun: process.argv.includes("--dry-run"), switchOn: env.INVENTORY_SWITCH?.toLowerCase() === "on", repo, say: (o) => console.log(JSON.stringify(o)) });
  if (out && env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, "revert=" + JSON.stringify(out) + "\n");
}

if (import.meta.url === "file://" + process.argv[1]) {
  try { await main(); } catch (e) { console.error(String(e?.stack || e)); process.exitCode = 1; }
}
