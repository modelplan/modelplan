#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// The pull request Mac plan (mac-compile-pr.yml, #3032 and #4098): whether this head needs a Mac, whether it needs
// design captures, and which packages the job builds and tests. Runs on hosted Linux from main's copy; the pull request's
// files are only read as text (git show) and as names.
//
//   env GITHUB_TOKEN, GITHUB_REPOSITORY, PR, SHA, EVENT (pull_request | workflow_dispatch), RUN_ID, RUN_ATTEMPT,
//       RUN_SHA (the dispatched ref's commit), GITHUB_RUN_NUMBER, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY
//   outputs: pr, sha, base, mac (true|false), captures (true|false), p0 (true|false), plan (run.sh's TSV),
//       missing_declaration, lane and picture_lane (one lane per Mac, empty for priority:P0)
//
// Whether a head needs the Mac is needsMac (merge-gates/rules.mjs), the merge gate's own answer. A draft gets the job by itself
// only with the label "pictures" and a native change or a declared capture; a draft dispatch needs Linux cli or a diagnostic reason.
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { captureRegistry, declares, missingDeclaration, parseDeclaration, readCaptures, SCENE_DIR } from "../design-captures-plan.mjs";
import { git as runGit, isAncestor, parents } from "../merge-gates/git.mjs";
import { client } from "../merge-gates/github.mjs";
import { readStackMembership } from "../merge-gates/native-stacks.mjs";
import { ANCHOR_WORKFLOW, DECK_LIGHT_TESTS, MAC_PR_WORKFLOW, deckLightChanged, deckLightProof, macAffected, macBuildJob, macPicturesJob, macBuildMatchesBase, macComparison, macPrRunsOf, needsMac, prRunScope } from "../merge-gates/rules.mjs";
import { headState, superseded } from "./head.mjs";
import { forHosted, HOSTED_NEVER_RUN, LIMITED_PACKAGE, NEVER_RUN, plan, ROOT, testCases, toTsv, withTestTargets } from "./plan.mjs";

// desktop/native and ModelPlanAppIntegration build into one scratch (the app depends on the root package), so the root
// modules compile once for the headless leg and the root checks.
export const SHARED_SCRATCH = "headless";
export const CAPTURE_STEP = "Capture the declared scenarios";
// Runs only when the captures were made and kept: the capture steps themselves never fail the job.
export const CAPTURES_DONE_STEP = "The captures are made and kept";
// Runs after the pictures job tries the request, made or not.
export const CAPTURES_TRIED_STEP = "Say what the captures gave";
const ROCKET = "desktop/tests/cockpit/rocket-frozen.json";
const TREES = [ROOT, "clients/swift", "desktop/official-visuals", "desktop/third-party"];

// The rows of plan.mjs plus the two builds every job makes, ordered so that the app is the last build in the shared scratch.
export function jobRows(rows) {
  const out = rows.map((row) => ({ ...row }));
  for (const dir of [ROOT, `${ROOT}/${LIMITED_PACKAGE}`]) {
    let row = out.find((r) => r.dir === dir && !r.flags);
    if (!row) out.push(row = { dir, scratch: "", mode: "build-tests", filter: "", skip: [...NEVER_RUN, ...HOSTED_NEVER_RUN].join("|") });
    row.scratch = SHARED_SCRATCH;
  }
  const rank = (r) => (r.scratch !== SHARED_SCRATCH ? 2 : r.dir === ROOT ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || a.dir.localeCompare(b.dir) || (a.flags ?? "").localeCompare(b.flags ?? ""));
}

// pr: REST pull request; paths: its changed files (a rename lists both names).
// -> { mac, captures, why }
export function decide({ pr, paths, registry, readHead, event }) {
  const native = paths.some((p) => p.startsWith(ROOT + "/") && !p.endsWith(".md"));
  const pictures = (pr.labels ?? []).some((l) => l.name === "pictures");
  if (!needsMac({ paths, body: pr.body, listed: pr.changed_files ?? paths.length, labels: pr.labels }))
    return { mac: false, captures: false, why: "no changed file can affect the Mac build or its tests (the web cockpit has its Linux checks), or only the approved target changed (#3052), and no capture is declared" };
  if (event === "pull_request" && pr.draft && !(pictures && (native || declares(pr.body))))
    return { mac: false, captures: false, why: "a draft starts no Mac job by itself (the label pictures with a native change or a declared capture does)" };
  const captures = declares(pr.body);
  let missing = native && missingDeclaration(pr.body, paths, registry) !== null;
  if (native && !missing && !captures && readHead && paths.some(p => p.startsWith(SCENE_DIR + "/"))) {
    // A new scene can register a surface in this PR.
    try {
      missing = missingDeclaration(pr.body, paths, readHead()) !== null;
    } catch {
      // An unreadable head leaves main's result in place.
    }
  }
  return { mac: true, captures, missing, why: "a changed file can affect the Mac build, or a capture is declared" };
}

// A pull request labelled priority:P0 takes a free Mac directly instead of waiting in its lane.
export const takesNoLane = (pr) => (pr.labels ?? []).some((l) => l.name === "priority:P0");

// #3163: the lane of each last digit of a pull request number (docs/mac-ci.md), and all lanes. The digit decides only when
// GitHub cannot say which lane is free. #4227: sixteen more lanes for the Enterprise limits; only the plan gives them out.
const DIGIT_LANES = ["0-3", "0-3", "2-3", "2-3", "4-6", "4-6", "4-6", "7-9", "7-9", "7-9"].map((range) => `mac-pr-lane-${range}`);
export const MAC_PR_LANES = Object.freeze([...new Set(DIGIT_LANES), ...Array.from({ length: 16 }, (_, i) => `mac-pr-lane-extra-${i + 1}`)]);
export const LANE_READ_MS = 5000;

// How many runs and jobs hold or wait for a lane. GitHub answers 404 for a group that nothing holds or waits for.
async function laneEntries(lane, { api, repo, token, fetch, timeout }) {
  const r = await fetch(`${api}/repos/${repo}/actions/concurrency_groups/${lane}`, {
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28", "user-agent": "modelplan-merge-gates" },
    signal: AbortSignal.timeout(timeout),
  });
  if (r.status === 404) return 0;
  if (!r.ok) throw new Error(`${lane}: HTTP ${r.status}`);
  const count = (await r.json())?.total_count;
  if (!Number.isSafeInteger(count) || count < 0) throw new Error(`${lane}: no total_count`);
  return count;
}

// The build takes a least occupied lane, breaking ties by run number. The pictures take a least occupied remaining lane.
// On a failed read use the last digit and the next digit lane. A failed lane read never fails the plan.
export async function pickLane({ number, runNumber, api = "https://api.github.com", repo, token, fetch = globalThis.fetch, timeout = LANE_READ_MS }) {
  try {
    const counts = await Promise.all(MAC_PR_LANES.map((lane) => laneEntries(lane, { api, repo, token, fetch, timeout })));
    const least = Math.min(...counts);
    const tied = MAC_PR_LANES.filter((_, i) => counts[i] === least);
    const lane = tied[(Number(runNumber) || 0) % tied.length];
    const remaining = counts.filter((_, i) => MAC_PR_LANES[i] !== lane);
    const pictureLane = MAC_PR_LANES.find((name, i) => name !== lane && counts[i] === Math.min(...remaining));
    return { lane, pictureLane, why: `entries: ${MAC_PR_LANES.map((lane, i) => `${lane} ${counts[i]}`).join(", ")}` };
  } catch (error) {
    const lane = DIGIT_LANES[Number(number) % 10];
    const pictureLane = MAC_PR_LANES[(MAC_PR_LANES.indexOf(lane) + 1) % 4];
    return { lane, pictureLane, why: `by the last digit, a lane could not be read: ${String(error?.message).replace(/[\r\n]+/g, " ")}` };
  }
}

// The earlier build this start takes over, or null to build. A re-run of a run that built builds again.
// A refused dispatch can take over a green automatic build on retry.
export async function reused(gh, repo, number, sha, runId, captures, event, attempt, base, paths = []) {
  if (event === "workflow_dispatch")
    return dispatchReuse(gh, repo, number, sha, runId, captures, base, paths, Number(attempt));
  if (event !== "pull_request") return null;
  const rerun = attempt !== "1";
  if (rerun && macBuildJob(await gh.all(`/actions/runs/${runId}/jobs?filter=all`, "jobs"))) return null;
  return doneBy(gh, repo, number, sha, runId, captures, base, rerun, paths);
}

const git = (...args) => runGit(".", args);

// A retry can start while we read the jobs. Confirm the newest run and attempt once more before admitting a build.
async function requireLinux(gh, repo, pr) {
  const sha = pr.head.sha;
  const path = `/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${sha}`;
  const belongs = prRunScope(pr);
  const latest = async () => {
    const { items, complete } = await gh.pages(path, "workflow_runs", 100);
    const runs = items.filter(r => r.event === "pull_request" && r.path === ANCHOR_WORKFLOW && belongs(r));
    if (!complete || runs.some(r => !Number.isSafeInteger(r.id) || !Number.isSafeInteger(r.run_attempt) || r.run_attempt < 1))
      throw new Error("incomplete CI history");
    return runs.sort((a, b) => b.id - a.id || b.run_attempt - a.run_attempt)[0];
  };
  const actions = `https://github.com/${repo}/actions`;
  let link = `${actions}/workflows/ci.yml?query=event%3Apull_request+head%3A${sha}`;
  let state = "unreadable";
  try {
    const run = await latest();
    if (!run) state = "missing";
    else {
      link = `${actions}/runs/${run.id}/attempts/${run.run_attempt}`;
      const jobs = await gh.runJobs(run, 500, { confirmAttempt: true });
      const cli = jobs.filter(j => j.name === "cli");
      const [job] = cli;
      if (!job) state = "missing";
      else if (cli.length === 1 && job.run_id === run.id && job.run_attempt === run.run_attempt &&
          job.head_sha === sha && Number.isSafeInteger(job.id)) {
        link = `${actions}/runs/${run.id}/job/${job.id}`;
        state = (job.status === "completed" ? job.conclusion : job.status) || "unreadable";
        if (job.status === "completed" && job.conclusion === "success") {
          const current = await latest();
          if (current?.id === run.id && current.run_attempt === run.run_attempt) return;
          state = "superseded";
        }
      }
    }
  } catch {
    state = "unreadable";
  }
  throw new Error(`Linux cli for ${sha}: ${state} (${link}). Check CI, fix or retry if needed, then re-run plan after cli passes. For early diagnosis dispatch with diagnostic_reason.`);
}

// A base change fires no event here, so the refusal names the way to retry.
export async function comparisonBase(pr, { gh, repo, number, sha }) {
  if (pr.state !== "open" || pr.head.repo?.full_name !== repo)
    throw new Error(`PR #${number} is not an open pull request from a branch of ${repo}`);
  if (headState(pr.head.sha, sha) !== "same")
    throw new Error(superseded(number, pr.head.sha, sha, "nothing built"));
  if (pr.base.ref === "main") return git("merge-base", "origin/main", sha).trim();

  const membership = await readStackMembership({ gh, repo, pr });
  const members = membership.stack?.members ?? [];
  const index = members.findIndex(m => m.number === Number(number));
  const parent = members[index - 1];
  if (membership.state !== "success" || !parent || parent.sha !== pr.base.sha) {
    throw new Error(`PR #${number}: ${membership.why ?? "base is not main: retarget it to main, then re-run this run"}`);
  }

  // Membership proves the live base, but only Git can show that this head contains it.
  if (!isAncestor(".", parent.sha, sha))
    throw new Error(`PR #${number}: cannot prove this head contains current parent #${parent.number}; update the stack`);
  return parent.sha;
}

// A failed plan stops the Mac call. Require positive evidence for every earlier attempt, including the first.
async function refusedDispatch(gh, current) {
  const { items, complete } = await gh.pages(`/actions/runs/${current.id}/jobs?filter=all`, "jobs", 500);
  if (!complete || items.some(j => j.run_id !== current.id || j.head_sha !== current.head_sha ||
      !Number.isSafeInteger(j.run_attempt) || j.run_attempt < 1 || j.run_attempt > current.run_attempt)) return false;
  for (let n = 1; n < current.run_attempt; n++) {
    const jobs = items.filter(j => j.run_attempt === n);
    const plans = jobs.filter(j => j.name === "plan");
    if (plans.length !== 1 || plans[0].conclusion !== "failure") return false;
    if (jobs.some(j => j.status !== "completed" || !j.conclusion)) return false;
    if (jobs.some(j => j.conclusion !== "skipped" && (j.name.startsWith("mac / ") || j.name === "build"))) return false;
  }
  return true;
}

// Only the newest build can qualify. Ties at Actions' second precision are ambiguous.
async function dispatchReuse(gh, repo, number, sha, runId, captures, base, paths, attempt) {
  const file = MAC_PR_WORKFLOW.split("/").pop();
  let run, job, jobs;
  try {
    const { workflow_runs } = await gh.get(`/actions/workflows/${file}/runs?head_sha=${sha}&per_page=100`);
    const runs = macPrRunsOf(workflow_runs, { number, head: sha, repo });
    const current = runs.find(r => r.id === Number(runId));
    if (current?.event !== "workflow_dispatch" || current.run_attempt !== attempt ||
        !Number.isSafeInteger(attempt) || attempt < 1) return null;
    const retry = attempt > 1;
    if (retry && !(await refusedDispatch(gh, current))) return null;
    for (const candidate of runs) {
      if (candidate === current) continue;
      jobs = await gh.all(`/actions/runs/${candidate.id}/jobs?filter=all`, "jobs");
      if (!jobs.length) return null;
      job = macBuildJob(jobs);
      if (job) { run = candidate; break; }
    }
    if (run?.status !== "completed" || run.run_attempt !== 1 || !macBuildMatchesBase(job, base)) return null;
    if (retry && (run.event !== "pull_request" || job.conclusion !== "success" ||
        job.run_id !== run.id || job.head_sha !== sha)) return null;
    if (job.conclusion === "success" && run.conclusion !== "success") return null;
    if (!jobs.every(j => j.status === "completed" && j.run_attempt === 1)) return null;
    const created = Date.parse(run.created_at);
    // A refused dispatch can be retried after the ready event has finished its build.
    if (!retry) {
      const asked = Date.parse(current.created_at);
      const ended = Math.max(...jobs.map(j => Date.parse(j.completed_at)));
      if (!(created < asked && asked < ended)) return null;
    }
    const [owner, name] = repo.split("/");
    const { repository } = await gh.graphql(`query ($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) { pullRequest(number: $number) { headRefOid lastEditedAt } }
    }`, { owner, name, number });
    const pr = repository?.pullRequest;
    if (pr?.headRefOid !== sha || !(pr.lastEditedAt === null || Date.parse(pr.lastEditedAt) < created)) return null;
  } catch { return null; }
  // Judge exactly the evidence checked above. Keep doneBy's red result outside the API fallback.
  const history = { get: async () => ({ workflow_runs: [run] }), all: async () => jobs };
  return doneBy(history, repo, number, sha, runId, captures, base, false, paths);
}

// The pictures job records the requested IDs even when a scene fails.
function triedCaptures(job, captures) {
  const steps = job.steps ?? [];
  if (!steps.some(s => [CAPTURES_DONE_STEP, CAPTURES_TRIED_STEP].includes(s.name) && s.conclusion === "success")) return false;
  if (captures === true) return true;
  const evidence = steps.filter(s => typeof s.name === "string" && s.name.startsWith("Requested scenes:"));
  if (evidence.length !== 1 || evidence[0].conclusion !== "success") return false;
  const match = /^Requested scenes: ([a-z0-9][a-z0-9-]*(?:,[a-z0-9][a-z0-9-]*)*)$/.exec(evidence[0].name);
  if (!match || !captures.length || match[0] !== evidence[0].name) return false;
  const requested = new Set(match[1].split(","));
  return captures.every(id => requested.has(id));
}

// The earlier run of this workflow that already did this job for this pull request at this head, or null.
// ready_for_review and the label follow a push or a hand start of the same head. Newest first, and
// a run that did nothing is passed over. When the newest build has not succeeded (failed, stopped or still running) this
// throws: nothing is built again and the run stays red. A re-run asked for by hand (rerun) builds instead. Captures that were tried count, made or not (they are a report);
// only captures that no build of the head was asked for start another, and never past an older build that did not succeed.
export async function doneBy(gh, repo, number, sha, runId, captures, base, rerun = false, paths = []) {
  const file = MAC_PR_WORKFLOW.split("/").pop();
  const { workflow_runs: runs = [] } = await gh.get(`/actions/workflows/${file}/runs?head_sha=${sha}&per_page=100`);
  let newest = true;
  for (const run of macPrRunsOf(runs, { number, head: sha, repo })) {
    if (run.id === Number(runId)) continue;
    const jobs = await gh.all(`/actions/runs/${run.id}/jobs?filter=all`, "jobs");
    const job = macBuildJob(jobs);
    if (!job) continue;
    if (job.conclusion !== "success") {
      if (!newest || rerun) return null;
      throw new Error(`run ${run.id} already builds or built this head and has not succeeded; nothing is built again: re-run this run once run ${run.id} has succeeded, or push`);
    }
    // A different comparison ends the search, including for captures from an older run.
    if (!macBuildMatchesBase(job, base)) return null;
    if (deckLightChanged(paths) && !deckLightProof({ run, job }, { number, head: sha, repo }, base)) return null;
    newest = false;
    if (!captures) return run.id;
    const pictures = macPicturesJob(jobs, run, job.run_attempt);
    if (pictures && macBuildMatchesBase(pictures, base) && triedCaptures(pictures, captures)) return run.id;
  }
  return null;
}

// #4129: discovery may add coverage but cannot change these XCTest identities.
const deckPackage = `${ROOT}/ModelPlanTEShell`;
const deckClass = "TEDeckLightTests";
const deckCases = [
  "testADisplayLeftOfAndBelowTheMainOneCountsFromItsOwnCorner",
  "testADisplayWithNoRoomOrTheDecksOwnSizeKeepsTheRestLampOnThatAxis",
  "testADragDuringTheWayKeepsItSmooth",
  "testAReplayOfADragDrawsAtMostSixtyTimesASecondInStepsOfTwoAndEndsExactly",
  "testAtRestNothingIsAskedFor",
  "testBlackNeverGoesBelowItsAngleAndTheMappingHasNoJump",
  "testCancelChangeOfDisplayAndSwitchingTake300Milliseconds",
  "testMovesOfLessThanAStepAreNotDrawnUntilTheRelease",
  "testTheBendOfBlackIsSmooth",
  "testTheLampStopsAtTheEndOfTheWayAndSoftly",
  "testTheMappingIsTheApprovedOne",
  "testTheOpeningPlaceIsTheRestLampOnEveryDisplay",
].map(method => `ModelPlanTEShellTests.${deckClass} ${method}`);

function checkDeckSource(source) {
  // Keep the opt-in skip scanner conservative. Here we need declarations
  // across branches, with actual execution checked separately by XCTest.
  const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|(#*)"""[\s\S]*?"""\1|#"[^\n]*?"#|"(?:\\.|[^"\\\n])*"/g,
    (text, hashes) => hashes !== undefined || text.startsWith('#"') ? " " : text)
    .replace(/^[ \t]*#(?:if|elseif|else|endif)\b[^\n]*/gm, "");
  const methods = new Set((testCases(code) ?? []).filter(([owner]) => owner === deckClass).map(([, method]) => method));
  for (const identity of deckCases) {
    if (!methods.has(identity.split(" ")[1])) throw new Error(`Missing Deck light declaration: ${identity}`);
  }
}

function checkDeckSelection(tsv) {
  const rows = tsv.split("\n").map(line => line.split("\t")).filter(([dir]) => dir === deckPackage);
  const [, scratch, mode, filter, skip, flags] = rows[0] ?? [];
  if (rows.length !== 1 || ![6, 7].includes(rows[0].length) || !scratch || !skip || flags !== "-" ||
      !(mode === "skip" && filter === "-" || mode === "filter" && filter.split("|").includes(deckClass)))
    throw new Error("Missing Deck light test selection");
}

// Recompute applicability from the exact comparison, even for an empty plan.
export function hostedDeckPackage(comparison, sha, tsv) {
  if (!/^(main|parent):[0-9a-f]{40}$/.test(comparison) || !/^[0-9a-f]{40}$/.test(sha))
    throw new Error("Missing hosted Mac comparison or head");
  const [kind, base] = comparison.split(":");
  const merged = git("rev-parse", "HEAD").trim();
  const [live, incoming] = merged === sha ? [base, sha] : parents(".", merged);
  if (incoming !== sha || (kind === "parent" && live !== base) || git("merge-base", live, sha).trim() !== base)
    throw new Error("Hosted Mac checkout does not match the comparison");
  const paths = git("diff", "--no-renames", "--name-only", "-z", base, sha).split("\0");
  if (!deckLightChanged(paths)) return "";
  checkDeckSource(git("show", `${sha}:${DECK_LIGHT_TESTS}`));
  checkDeckSource(readFileSync(DECK_LIGHT_TESTS, "utf8"));
  checkDeckSelection(tsv);
  return deckPackage;
}

export function checkDeckResults(log) {
  const missing = new Set(deckCases);
  for (const line of log.split("\n")) {
    const match = /^Test Case '-\[(\w+\.\w+ \w+)\]' (passed|failed|skipped)\b/.exec(line);
    if (!match || !deckCases.includes(match[1])) continue;
    if (match[2] !== "passed") throw new Error(`Deck light ${match[2]}: ${match[1]}`);
    if (/ passed \(\d+(?:\.\d+)? seconds\)\.?\s*$/.test(line)) missing.delete(match[1]);
  }
  if (missing.size) throw new Error(`Missing Deck light passes: ${[...missing].join(", ")}`);
}

export function buildPlan({ changed, files, read, rocket }) {
  const deck = deckLightChanged(changed);
  if (deck) {
    if (!files.includes(DECK_LIGHT_TESTS)) throw new Error("Missing Deck light test source");
    checkDeckSource(read(DECK_LIGHT_TESTS));
  }
  const rows = withTestTargets(plan(changed, files, read, rocket, macAffected), files, changed, read, { affected: macAffected });
  const tsv = toTsv(jobRows(forHosted(rows)));
  if (deck) checkDeckSelection(tsv);
  return tsv;
}

async function main() {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_API_URL: api, PR, SHA, EVENT, RUN_ID, RUN_ATTEMPT,
    RUN_SHA, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY } = process.env;
  if (!/^[1-9][0-9]*$/.test(PR ?? "") || !/^[0-9a-f]{40}$/.test(SHA ?? "")) throw new Error("need a PR number and its full 40-character head SHA");
  if (EVENT === "workflow_dispatch" && RUN_SHA !== SHA)
    throw new Error(`start this on the pull request's branch: the dispatched ref is at ${RUN_SHA}, not at ${SHA}`);
  const gh = client({ repo, token, api });
  const pr = await gh.get(`/pulls/${PR}`);
  const base = await comparisonBase(pr, { gh, repo, number: PR, sha: SHA });
  const comparison = macComparison(pr, base);
  const list = (...args) => git(...args).split("\0").filter(Boolean);
  const paths = list("diff", "--no-renames", "--name-only", "-z", base, SHA);
  const registry = readCaptures();
  const readHead = () => {
    const names = list("ls-tree", "--name-only", "-z", `${SHA}:${SCENE_DIR}`).filter(file => file.endsWith(".json"));
    return captureRegistry(names, file => git("show", `${SHA}:${SCENE_DIR}/${file}`));
  };
  const decision = decide({ pr, paths, registry, readHead, event: EVENT });
  const { missing = false } = decision;
  let { mac, captures, why } = decision;
  if (mac) {
    let request = captures;
    if (captures) {
      // The Mac reads the head's scenes. An unreadable declaration must reach its capture report.
      try {
        request = parseDeclaration(pr.body, readHead()).ids ?? [];
      } catch {
        request = [];
      }
    }
    const done = await reused(gh, repo, Number(PR), SHA, RUN_ID, request, EVENT, RUN_ATTEMPT, comparison, paths);
    if (done) { mac = false; captures = false; why = `run ${done} already did this job for this head and base`; }
  }
  let tsv = "";
  let diagnostic;
  if (mac && EVENT === "workflow_dispatch" && pr.draft) {
    diagnostic = process.env.DIAGNOSTIC_REASON?.trim();
    if (!diagnostic) await requireLinux(gh, repo, pr);
  }
  if (mac) {
    const files = list("ls-tree", "-r", "-z", "--name-only", SHA, "--", ...TREES);
    // D709: only exclusions already on main can take effect.
    const main = git("rev-parse", "origin/main").trim();
    const rocket = list("ls-tree", "-z", "--name-only", main, "--", ROCKET).includes(ROCKET)
      ? JSON.parse(git("show", `${main}:${ROCKET}`)) : {};
    tsv = buildPlan({ changed: paths, files, read: (f) => git("show", `${SHA}:${f}`), rocket });
  }
  const p0 = takesNoLane(pr);
  // Read last, so the picture of the lanes is as fresh as it can be when the Mac job joins one (#3163).
  const { lane = "", pictureLane = "", why: laneWhy } = mac && !p0
    ? await pickLane({ number: PR, runNumber: process.env.GITHUB_RUN_NUMBER, api, repo, token }) : {};
  appendFileSync(GITHUB_OUTPUT, `pr=${PR}\nsha=${SHA}\nbase=${comparison}\nmac=${mac}\ncaptures=${captures}\np0=${p0}\nlane=${lane}\nplan<<MAC_PR_PLAN_EOF\n${tsv}\nMAC_PR_PLAN_EOF\n`);
  appendFileSync(GITHUB_OUTPUT, `missing_declaration=${missing}\npicture_lane=${captures ? pictureLane : ""}\n`);
  const lines = [`Mac job for ${SHA.slice(0, 8)} against ${base.slice(0, 8)}: ${mac ? "yes" : "no"} (${why}); captures: ${captures ? "yes" : "no"}.`];
  if (lane) lines.push(`Lane: ${lane} (${laneWhy}).`);
  if (captures && pictureLane) lines.push(`Pictures lane: ${pictureLane}.`);
  if (tsv) lines.push("```", ...tsv.split("\n").map((row) => row.split("\t").filter((_, i) => i !== 1 && i < 3).join("  ")), "```");
  console.log(lines.join("\n"));
  if (diagnostic) lines.push("Diagnostic reason", `<pre>${diagnostic.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")}</pre>`);
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((error) => {
  console.log(`::error title=Mac pull request plan::${error.message.replace(/[\r\n]+/g, " ")}`);
  process.exitCode = 1;
});
