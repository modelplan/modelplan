// SPDX-License-Identifier: MIT
// design-capture-readiness.yml: once an open, non-draft visual PR's exact head has its build proof, make sure
// design-captures.yml has captured the declared scenarios for it, and dispatch the capture when it has not. Every run
// recomputes from GitHub's records, so a missed or replaced event loses nothing. Runs from main on hosted Linux; reads PRs
// through the API only.
//  - Build proof: mac-compile success at the head for Swift or desktop/native changes; otherwise (no Mac compile exists)
//    the U11 cockpit web success at the head, or ci for paths U11 does not watch.
//  - One key per PR, head and scenario set: design-captures.yml records it as the artifact
//    design-capture-set-pr-<pr>-<sha>-<set> before capturing, for manual, pull_request and dispatched runs alike.
//  - Only a successful run of main's definition (or a pull_request run of a PR that leaves the workflow alone) with the
//    images still stored counts, and only for the set its latest attempt proved with
//    design-capture-done-pr-<pr>-<sha>-<set>-attempt-<n>. Results for an older head never count.
//  - A scenario that failed is the head's own result and is not run again. Any other failed run (no runner, a failed
//    checkout or upload) gets one retry: MAX_ATTEMPTS such runs end a key. MAX_IN_FLIGHT caps the captures queued or running.
//  - A dispatch is sent once, right after the head is read again. When the request fails, the run is looked for; with none
//    to show, nothing else is sent until the next sweep.
//  - Capture failures of two PRs with no success between them are a shared harness fault: one issue is opened (that run
//    fails), and nothing is dispatched until somebody closes it.
// `node scripts/design-capture-readiness.mjs dedupe` is design-captures.yml's own check of the same key.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { declares, missingDeclaration, parseDeclaration, visualChange } from "./design-captures-plan.mjs";
import { compileResult } from "./mac-compile/result.mjs";
import { client } from "./merge-gates/github.mjs";
import { isTrusted, needsCompile, prPaths } from "./merge-gates/rules.mjs";
import { visualPathsChanged } from "./merge-gates/visual.mjs";

export const MAX_ATTEMPTS = 2;
export const MAX_IN_FLIGHT = 2;
const WORKFLOW = ".github/workflows/design-captures.yml";
const RUNS = "/actions/workflows/design-captures.yml";
const SUSPENDED = "<!-- design-capture-suspended -->";
const BOT = { login: "github-actions[bot]", id: 41898282 };
const RECORD_STEP = "Record the scenario set";
const CAPTURE_STEP = "Capture the declared scenarios";
const HEAD_STEP = "Verify the current PR head";
const PLAN_STEP = "Read the Design-captures declaration";
const FAILED = new Set(["failure", "timed_out", "startup_failure"]);
const TITLE = /^design-captures PR #([1-9][0-9]*) @ ([0-9a-f]{40})$/;

export const setKey = (ids) => [...ids].sort().join("+");
const imagesName = (pr, sha) => `design-captures-pr-${pr}-${sha}`;
const setName = (pr, sha, ids) => `design-capture-set-pr-${pr}-${sha}-${setKey(ids)}`;
const doneName = (pr, sha, ids, attempt) => `design-capture-done-pr-${pr}-${sha}-${setKey(ids)}-attempt-${attempt}`;

const prFiles = async (gh, pr) => prPaths(await gh.all(`/pulls/${pr}/files`));
const recordedRuns = async (gh, name) =>
  (await gh.all(`/actions/artifacts?name=${encodeURIComponent(name)}`, "artifacts")).map((a) => a.workflow_run.id);
const stepsOf = async (gh, run) => (await gh.all(`/actions/runs/${run.id}/jobs?filter=latest`, "jobs")).flatMap((j) => j.steps ?? []);
const conclusionOf = (steps, name) => steps.find((s) => s.name === name)?.conclusion;

function trustedDefinition(run, repo, paths) {
  if (run.path !== WORKFLOW || run.head_repository?.full_name !== repo) return false;
  if (run.event === "workflow_dispatch") return run.head_branch === "main";
  return run.event === "pull_request" && !paths.includes(WORKFLOW);
}

// The images, and the latest attempt's proof for this set: a rerun keeps what earlier attempts uploaded.
async function hasProof(gh, run, pr, sha, ids) {
  const stored = (await gh.all(`/actions/runs/${run.id}/artifacts`, "artifacts"))
    .filter((a) => !a.expired && a.size_in_bytes > 0).map((a) => a.name);
  return [imagesName(pr, sha), doneName(pr, sha, ids, run.run_attempt)].every((name) => stored.includes(name));
}

const captured = async (gh, repo, run, paths, pr, sha, ids) =>
  run.status === "completed" && run.conclusion === "success" && trustedDefinition(run, repo, paths) && hasProof(gh, run, pr, sha, ids);

export async function dedupe({ gh, repo, pr, sha, ids, runId }) {
  const paths = await prFiles(gh, pr);
  for (const id of await recordedRuns(gh, setName(pr, sha, ids))) {
    if (id === Number(runId)) continue;
    const run = await gh.get(`/actions/runs/${id}`);
    if (id < Number(runId) && run.status !== "completed" && trustedDefinition(run, repo, paths)) return true;
    if (await captured(gh, repo, run, paths, pr, sha, ids)) return true;
  }
  return false;
}

// Every capture run that has not completed, however old: asked for by status, because the latest runs are only one page.
// head_sha cannot find them (a dispatched run's is main's; only its title names the PR head). The statuses are read in
// lifecycle order, so a run that advances between two reads is still seen.
async function activeRuns(gh) {
  const runs = new Map();
  for (const status of ["requested", "waiting", "pending", "queued", "in_progress"]) {
    for (const run of await gh.all(`${RUNS}/runs?status=${status}`, "workflow_runs")) runs.set(run.id, run);
  }
  return [...runs.values()];
}

// The scenario ids this PR needs captured, or null.
function wanted(pr, paths, registry, log) {
  if (!declares(pr.body) && (!visualChange(pr.body) || !needsCompile(paths))) return null;
  const missing = missingDeclaration(pr.body, paths, registry);
  if (missing) {
    log(`::warning::#${pr.number}: ${missing}`);
    return null;
  }
  const parsed = parseDeclaration(pr.body, registry);
  if (parsed.error) log(`::warning::#${pr.number}: ${parsed.error}`);
  return parsed.ids ?? null;
}

async function buildProof(gh, repo, pr, paths) {
  const sha = pr.head.sha;
  if (needsCompile(paths) || paths.some((p) => p.endsWith(".swift"))) {
    const status = await compileResult(gh, repo, sha, pr.number);
    return { ok: status?.state === "success", of: "mac-compile" };
  }
  const file = visualPathsChanged(paths) ? "u11-cockpit" : "ci";
  const { workflow_runs: runs } = await gh.get(`/actions/workflows/${file}.yml/runs?head_sha=${sha}&event=pull_request&per_page=10`);
  return { ok: runs.find((r) => r.status === "completed")?.conclusion === "success", of: file };
}

// Every failed capture run, asked for by conclusion: newer runs of any head push a head's failures off the latest page.
async function failedRuns(gh) {
  const runs = [];
  for (const conclusion of FAILED) runs.push(...await gh.all(`${RUNS}/runs?status=${conclusion}`, "workflow_runs"));
  return runs;
}

// Failed runs of this key. A run that stopped before recording its set (a failed head read included) counts for every
// set of its head; a run that read the head and found it moved counts for none. Only runs trustedDefinition accepts count:
// artifact names and run titles are whatever the producing workflow wrote.
// scenario: one of them failed in the capture step, so a retry would repeat it. A run created up to `since`, when the last
// shared harness fault was closed, may have failed for that fault and is only an attempt.
async function attempts(gh, repo, failures, paths, pr, sha, ids, since) {
  const failed = new Set();
  let scenario = false;
  for (const id of await recordedRuns(gh, setName(pr, sha, ids))) {
    const run = await gh.get(`/actions/runs/${id}`);
    if (run.status !== "completed" || !(FAILED.has(run.conclusion) || run.conclusion === "cancelled")) continue;
    if (!trustedDefinition(run, repo, paths)) continue;
    failed.add(run.id);
    scenario ||= Date.parse(run.created_at) > since && conclusionOf(await stepsOf(gh, run), CAPTURE_STEP) === "failure";
  }
  for (const run of failures) {
    const [, n, head] = TITLE.exec(run.display_title ?? "") ?? [];
    if (Number(n) !== pr || head !== sha || run.status !== "completed" || !FAILED.has(run.conclusion) || failed.has(run.id)) continue;
    if (!trustedDefinition(run, repo, paths)) continue;
    const steps = await stepsOf(gh, run);
    if (conclusionOf(steps, HEAD_STEP) !== "failure" && conclusionOf(steps, RECORD_STEP) !== "success") failed.add(run.id);
  }
  return { tried: failed.size, scenario };
}

// A run is evidence about the harness only when trustedDefinition accepts it. The repository is checked before the
// PR's files are read, so a fork costs no request.
async function trustedEvidence(gh, repo, run) {
  if (run.head_repository?.full_name !== repo) return false;
  const pr = TITLE.exec(run.display_title ?? "")?.[1];
  if (run.event !== "pull_request") return trustedDefinition(run, repo, []);
  return !!pr && trustedDefinition(run, repo, await prFiles(gh, Number(pr)));
}

// The failed runs that show a shared harness fault (last finished first), or null. "Between" is by when each run's latest
// attempt finished (updated_at): captures overlap and old runs are rerun. since: ignore failures of runs created up to then.
async function sharedFault(gh, repo, recent, since) {
  const prs = new Set(), evidence = [];
  const finished = recent.filter((r) => r.status === "completed").sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  for (const run of finished) {
    if (run.conclusion !== "success" && !FAILED.has(run.conclusion)) continue;
    if (run.conclusion !== "success" && Date.parse(run.created_at) <= since) continue;
    if (!await trustedEvidence(gh, repo, run)) continue;
    const steps = await stepsOf(gh, run);
    if (run.conclusion === "success") {
      if (conclusionOf(steps, CAPTURE_STEP) === "skipped") continue;
      return null;
    }
    // A moved head and a bad declaration are the PR's own.
    if ([HEAD_STEP, PLAN_STEP].some((name) => conclusionOf(steps, name) === "failure")) continue;
    prs.add(TITLE.exec(run.display_title ?? "")?.[1] ?? String(run.id));
    evidence.push(run);
    if (prs.size === 2) return evidence;
  }
  return null;
}

// Returns { suspended, newFault, since }; since: when the last suspension issue was closed (0: never).
async function suspension(gh, repo, recent, dryRun) {
  const issues = (await gh.all(`/issues?state=all&creator=${encodeURIComponent(BOT.login)}`))
    .filter((i) => i.user?.id === BOT.id && i.body?.includes(SUSPENDED));
  if (issues.some((i) => i.state === "open")) return { suspended: true, newFault: false };
  const since = Math.max(0, ...issues.map((i) => Date.parse(i.closed_at)));
  const evidence = await sharedFault(gh, repo, recent, since);
  if (!evidence) return { suspended: false, newFault: false, since };
  const list = evidence.map((r) => `- https://github.com/${repo}/actions/runs/${r.id} (${r.display_title})`).join("\n");
  if (!dryRun) {
    // No retry: a gateway failure can answer a request GitHub already accepted, and a second send would open a second
    // issue. A failure ends this sweep before anything is dispatched; the next one opens the issue only if none is open.
    await gh.post("/issues", {
      title: "Design captures: automatic dispatch suspended after a shared harness failure",
      body: `${SUSPENDED}\nCaptures of two pull requests failed with no success between them:\n\n${list}\n\n` +
        "Automatic dispatch is suspended. Fix the shared cause (harness, registry, verifier or runner image) on `main`, " +
        "then close this issue to resume. Manual `design-captures` dispatches still work.",
    }, { retry: false });
  }
  return { suspended: true, newFault: true };
}

export async function reconcile({ gh, repo, registry, only = null, dryRun = false, log = console.log }) {
  const recent = [...(await gh.get(`${RUNS}/runs?per_page=100`)).workflow_runs].sort((a, b) => b.id - a.id);
  const state = await suspension(gh, repo, recent, dryRun);
  const result = { ...state, dispatched: [], failed: 0 };
  if (state.suspended) {
    log(state.newFault ? "::error::design captures: shared harness failure; dispatch suspended, see the issue just opened"
      : "design captures: dispatch is suspended while the harness-failure issue is open");
    return result;
  }
  const running = await activeRuns(gh);
  let active = running.length;
  let failures; // read once, by the first PR that needs it
  for (const pr of await gh.all("/pulls?state=open&base=main")) {
    if (only && !(only.pr === pr.number || only.sha === pr.head.sha)) continue;
    if (pr.draft || !isTrusted(pr.user) || pr.head.repo?.full_name !== repo) continue;
    if (!declares(pr.body) && !visualChange(pr.body)) continue;
    const sha = pr.head.sha;
    const say = (why) => log(`design-captures: #${pr.number} @ ${sha.slice(0, 12)}: ${why}`);
    try {
      const paths = await prFiles(gh, pr.number);
      const ids = wanted(pr, paths, registry, log);
      if (!ids) continue;
      const proof = await buildProof(gh, repo, pr, paths);
      if (!proof.ok) { say(`waiting for ${proof.of}`); continue; }
      const title = `design-captures PR #${pr.number} @ ${sha}`;
      if (running.some((r) => r.display_title === title)) { say("a capture run is queued or running"); continue; }
      let done = false;
      for (const id of await recordedRuns(gh, setName(pr.number, sha, ids))) {
        done ||= await captured(gh, repo, await gh.get(`/actions/runs/${id}`), paths, pr.number, sha, ids);
      }
      if (done) { say(`${setKey(ids)} is captured`); continue; }
      failures ??= await failedRuns(gh);
      const { tried, scenario } = await attempts(gh, repo, failures, paths, pr.number, sha, ids, state.since);
      if (scenario) { say(`::warning::a scenario of ${setKey(ids)} failed at this head; push a fix or dispatch design-captures by hand`); continue; }
      if (tried >= MAX_ATTEMPTS) { say(`::warning::${setKey(ids)} failed ${tried} times; push a fix or dispatch design-captures by hand`); continue; }
      if (active >= MAX_IN_FLIGHT) { say(`waiting: ${active} captures are queued or running`); continue; }
      // The list of PRs is as old as this sweep.
      const now = await gh.get(`/pulls/${pr.number}`);
      if (now.state !== "open" || now.draft || now.head.sha !== sha) { say("the head moved, or the PR closed or became a draft; nothing sent"); continue; }
      if (!dryRun) {
        try {
          // No retry: a gateway failure can answer a request GitHub already accepted.
          await gh.post(`${RUNS}/dispatches`, { ref: "main", inputs: { pr: String(pr.number), sha } }, { retry: false });
        } catch (e) {
          const accepted = await activeRuns(gh).then((runs) => runs.some((r) => r.display_title === title), () => false);
          if (!accepted) {
            result.failed++;
            log(`::error::design-captures: #${pr.number}: the dispatch failed and no run shows at this head; ` +
              `nothing else is sent in this sweep, the next one looks again (${e.message})`);
            return result;
          }
        }
      }
      active++;
      result.dispatched.push({ pr: pr.number, sha, ids });
      say(`${dryRun ? "would dispatch" : "dispatched"} ${setKey(ids)} (attempt ${tried + 1})`);
    } catch (e) {
      result.failed++;
      log(`::error::design-captures: #${pr.number}: ${e.message}`);
    }
  }
  return result;
}

// Which PRs the triggering event is about; null means all of them, false means none.
export function scope(event, input) {
  if (input) return { pr: Number(input) };
  const run = event?.workflow_run;
  if (!run) return null;
  if (run.path === WORKFLOW) {
    const pr = TITLE.exec(run.display_title ?? "")?.[1];
    return pr ? { pr: Number(pr) } : false;
  }
  return run.event === "pull_request" ? { sha: run.head_sha } : false;
}

async function main(env) {
  const repo = env.GITHUB_REPOSITORY;
  const gh = client({ token: env.GH_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  if (process.argv[2] === "dedupe") {
    const ids = JSON.parse(env.PLAN).scenarios.map((s) => s.id);
    const skip = env.FORCE !== "true" && await dedupe({ gh, repo, pr: Number(env.PR), sha: env.HEAD_SHA, ids, runId: env.GITHUB_RUN_ID });
    console.log(skip ? `${setKey(ids)} is captured, or an earlier run is capturing it, at this head; skipping (force to capture again)` : "No stored capture of this set at this head");
    fs.appendFileSync(env.GITHUB_OUTPUT, `skip=${skip}\n`);
    return;
  }
  const only = scope(env.GITHUB_EVENT_PATH ? JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, "utf8")) : null, env.PR);
  if (only === false) return console.log("design captures: the triggering run names no PR");
  const registry = JSON.parse(fs.readFileSync(new URL("../desktop/native/tools/ci/design-capture-registry.json", import.meta.url), "utf8"));
  const result = await reconcile({ gh, repo, registry, only, dryRun: env.DRY_RUN === "true" });
  if (result.newFault || result.failed) process.exitCode = 1;
}
if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.env);
