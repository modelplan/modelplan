#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// The plan of the one pull request Mac job (mac-compile-pr.yml, #3032): whether this head needs a Mac, whether it needs
// design captures, and which packages the job builds and tests. Runs on hosted Linux from main's copy; the pull request's
// files are only read as text (git show) and as names.
//
//   env GITHUB_TOKEN, GITHUB_REPOSITORY, PR, SHA, EVENT (pull_request | workflow_dispatch), RUN_ID, RUN_ATTEMPT,
//       RUN_SHA (the dispatched ref's commit), GITHUB_RUN_NUMBER, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY
//   outputs: pr, sha, base, mac (true|false), captures (true|false), request, p0 (true|false), plan (run.sh's TSV),
//       lane (the Mac lane the job waits in, #3163; empty without a Mac job and for priority:P0)
//
// Whether a head needs the Mac is needsMac (merge-gates/rules.mjs), the merge gate's own answer. A draft gets the job by itself
// only with the label "pictures" and a native change or a declared capture; a dispatch on the branch gets it for any such head.
import { appendFileSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { captureRequest, declares, missingDeclaration, readCaptures, visualChange } from "../design-captures-plan.mjs";
import { git as runGit, isAncestor, parents } from "../merge-gates/git.mjs";
import { client } from "../merge-gates/github.mjs";
import { readStackMembership } from "../merge-gates/native-stacks.mjs";
import { DECK_LIGHT_TESTS, MAC_PR_WORKFLOW, deckLightChanged, deckLightProof, macAffected, macBuildJob, macBuildMatchesBase, macComparison, macPrRunsOf, needsMac } from "../merge-gates/rules.mjs";
import { forHosted, HOSTED_NEVER_RUN, LIMITED_PACKAGE, NEVER_RUN, plan, ROOT, testCases, toTsv, withTestTargets } from "./plan.mjs";

// desktop/native and ModelPlanAppIntegration build into one scratch (the app depends on the root package), so the root
// modules compile once; the headless leg, the root checks and the captures use those products.
export const SHARED_SCRATCH = "headless";
export const CAPTURE_STEP = "Capture the declared scenarios";
// Runs only when the captures were made and kept: the capture steps themselves never fail the job.
export const CAPTURES_DONE_STEP = "The captures are made and kept";
// Runs after a good build whenever captures were asked for, made or not.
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
export function decide({ pr, paths, registry, event }) {
  const native = paths.some((p) => p.startsWith(ROOT + "/") && !p.endsWith(".md"));
  const pictures = (pr.labels ?? []).some((l) => l.name === "pictures");
  if (!needsMac({ paths, body: pr.body, listed: pr.changed_files ?? paths.length, labels: pr.labels }))
    return { mac: false, captures: false, why: "no changed file can affect the Mac build or its tests (the web cockpit has its Linux checks), or only the approved target changed (#3052), and no capture is declared" };
  if (event === "pull_request" && pr.draft && !(pictures && (native || declares(pr.body))))
    return { mac: false, captures: false, why: "a draft starts no Mac job by itself (the label pictures with a native change or a declared capture does)" };
  const captures = declares(pr.body) || native && (pictures || visualChange(pr.body) || missingDeclaration(pr.body, paths, registry) !== null);
  return { mac: true, captures, why: "a changed file can affect the Mac build, or a capture is declared" };
}

// A pull request labelled priority:P0 takes a free Mac directly instead of waiting in its lane.
export const takesNoLane = (pr) => (pr.labels ?? []).some((l) => l.name === "priority:P0");

// #3163: the lane of each last digit of a pull request number (docs/mac-ci.md), and the four lanes themselves. The digit
// decides only when GitHub cannot say which lane is free.
const DIGIT_LANES = ["0-3", "0-3", "2-3", "2-3", "4-6", "4-6", "4-6", "7-9", "7-9", "7-9"].map((range) => `mac-pr-lane-${range}`);
export const MAC_PR_LANES = Object.freeze([...new Set(DIGIT_LANES)]);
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

// The lane this run waits in: of the lanes with the fewest entries, the run number picks one. When any lane cannot be
// read, the lane of the last digit. It never throws: the plan does not fail over a lane. -> { lane, why }
export async function pickLane({ number, runNumber, api = "https://api.github.com", repo, token, fetch = globalThis.fetch, timeout = LANE_READ_MS }) {
  try {
    const counts = await Promise.all(MAC_PR_LANES.map((lane) => laneEntries(lane, { api, repo, token, fetch, timeout })));
    const least = Math.min(...counts);
    const tied = MAC_PR_LANES.filter((_, i) => counts[i] === least);
    return { lane: tied[(Number(runNumber) || 0) % tied.length], why: `entries: ${MAC_PR_LANES.map((lane, i) => `${lane} ${counts[i]}`).join(", ")}` };
  } catch (error) {
    return { lane: DIGIT_LANES[Number(number) % 10], why: `by the last digit, a lane could not be read: ${String(error?.message).replace(/[\r\n]+/g, " ")}` };
  }
}

export function macRequest(tsv, captures, body) {
  const packages = createHash("sha256").update(tsv).digest("hex");
  return `${packages}-${captures ? captureRequest(body) : "none"}`;
}

// A rerun of a build is intentional. A refused PR run can still take over
// a green build, as before. An unreadable history cannot prove equivalence.
export async function reused(gh, repo, number, sha, runId, captures, event, attempt, base, paths, request) {
  const rerun = attempt !== "1";
  if (event !== "pull_request" && (event !== "workflow_dispatch" || rerun)) return null;
  if (rerun) {
    try {
      if (macBuildJob(await gh.all(`/actions/runs/${runId}/jobs?filter=all`, "jobs"))) return null;
    } catch {
      return null;
    }
  }
  return doneBy(gh, repo, number, sha, runId, captures, base, rerun, paths, request, event);
}

const git = (...args) => runGit(".", args);

// A base change fires no event here, so the refusal names the way to retry.
export async function comparisonBase(pr, { gh, repo, number, sha }) {
  if (pr.state !== "open" || pr.head.repo?.full_name !== repo)
    throw new Error(`PR #${number} is not an open pull request from a branch of ${repo}`);
  if (pr.head.sha !== sha)
    throw new Error(`superseded, nothing built: PR #${number} is at ${pr.head.sha}, this run is for ${sha}`);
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

// Compare submission times, not the time the concurrency group let the plan start.
// Actions timestamps have second precision. A tie at completion could be a retry.
function overlaps(current, run, job, jobs) {
  const asked = Date.parse(current?.created_at);
  const created = Date.parse(run.created_at);
  if (current?.run_attempt !== 1 || run.status !== "completed" || run.run_attempt !== 1 || job.run_attempt !== 1) return false;
  // Use the last job, including the report. A later edit to the run can
  // change updated_at long after a deliberate retry was requested.
  const ended = Math.max(...jobs.map(j => Date.parse(j.completed_at)));
  return jobs.every(j => j.status === "completed") && created <= Date.parse(job.completed_at) && asked < ended;
}

function recorded(job, prefix, value) {
  const steps = (job.steps ?? []).filter(s => value ? s.name?.startsWith(prefix) : s.name === prefix);
  return steps.length === 1 && steps[0].name === prefix + value && steps[0].conclusion === "success";
}

// Old jobs read the body but did not record a digest. A ready transition
// changes updated_at, so check the last content edit against the actual read.
async function unchangedDeclaration(gh, repo, number, sha, job, digest) {
  const read = job.steps.find(s => s.name === "Read the Design-captures declaration");
  if (read?.conclusion !== "success" || !Number.isFinite(Date.parse(read.started_at))) return false;
  const [owner, name] = repo.split("/");
  try {
    const { repository } = await gh.graphql(`query ($owner: String!, $name: String!, $number: Int!) {
      repository(owner: $owner, name: $name) {
        pullRequest(number: $number) { headRefOid body lastEditedAt }
      }
    }`, { owner, name, number });
    const pr = repository?.pullRequest;
    return pr?.headRefOid === sha && typeof pr.body === "string" && captureRequest(pr.body) === digest &&
      (pr.lastEditedAt === null || Date.parse(pr.lastEditedAt) < Date.parse(read.started_at));
  } catch {
    return false;
  }
}

// The first build decides. Even a different request or an unproven comparison
// ends the search, so an older green build cannot hide a newer failure.
export async function doneBy(gh, repo, number, sha, runId, captures, base, rerun = false, paths = [], request, event) {
  if (!request) return null;
  const file = MAC_PR_WORKFLOW.split("/").pop();
  let current, run, job, jobs;
  try {
    const { workflow_runs } = await gh.get(`/actions/workflows/${file}/runs?head_sha=${sha}&per_page=100`);
    const runs = macPrRunsOf(workflow_runs, { number, head: sha, repo });
    current = runs.find(r => r.id === Number(runId));
    for (const candidate of runs) {
      if (candidate === current) continue;
      jobs = await gh.all(`/actions/runs/${candidate.id}/jobs?filter=all`, "jobs");
      if (!jobs.length) return null;
      job = macBuildJob(jobs);
      if (job) {
        run = candidate;
        break;
      }
    }
  } catch {
    return null;
  }
  if (!job || !macBuildMatchesBase(job, base)) return null;
  // Only PR events inherit the pre-rollout proof. A skipped, malformed or
  // mismatched record is still a record and must never trigger this fallback.
  const legacy = event === "pull_request" && !job.steps.some(s => s.name?.startsWith("Mac request") ||
    s.name?.startsWith("Mac capture request"));
  if (!legacy && !recorded(job, "Mac request ", request)) return null;
  const digest = request.split("-")[1];
  const liveCapture = captures && recorded(job, "Mac capture request ", digest);
  if (captures && !liveCapture && job.steps.some(s => s.name?.startsWith("Mac capture request "))) return null;
  if (event === "workflow_dispatch" && (current?.event !== event || !overlaps(current, run, job, jobs))) return null;
  if (job.conclusion !== "success" || run.conclusion === "failure" || run.conclusion === "cancelled") {
    if (rerun) return null;
    throw new Error(`run ${run.id} already builds or built this head and has not succeeded; nothing is built again: re-run this run once run ${run.id} has succeeded, or push`);
  }
  if (job.status !== "completed" || run.status !== "completed" || run.conclusion !== "success" ||
      !recorded(job, "Build", "")) return null;
  if (deckLightChanged(paths) && !deckLightProof({ run, job }, { number, head: sha, repo }, base)) return null;
  if (!captures) return { id: run.id };
  if (!recorded(job, CAPTURES_TRIED_STEP, "")) return null;
  if (legacy) {
    if (!await unchangedDeclaration(gh, repo, number, sha, job, digest)) return null;
  } else if (!liveCapture) return null;
  const report = jobs.find(j => j.name === "design captures (report only)" && j.run_attempt === job.run_attempt);
  const made = recorded(job, CAPTURES_DONE_STEP, "");
  if (report && report.conclusion !== (made ? "success" : "failure")) return null;
  return report ? { id: run.id, made, reportId: report.id } : { id: run.id, made };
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
  if (rows.length !== 1 || rows[0].length !== 6 || !scratch || !skip || flags !== "-" ||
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
  let { mac, captures, why } = decide({ pr, paths, registry, event: EVENT });
  let tsv = "", request = "", done;
  if (mac) {
    const files = list("ls-tree", "-r", "-z", "--name-only", SHA, "--", ...TREES);
    // D709: only exclusions already on main can take effect.
    const main = git("rev-parse", "origin/main").trim();
    const rocket = list("ls-tree", "-z", "--name-only", main, "--", ROCKET).includes(ROCKET)
      ? JSON.parse(git("show", `${main}:${ROCKET}`)) : {};
    tsv = buildPlan({ changed: paths, files, read: (f) => git("show", `${SHA}:${f}`), rocket });
    request = macRequest(tsv, captures, pr.body);
    done = await reused(gh, repo, Number(PR), SHA, RUN_ID, captures, EVENT, RUN_ATTEMPT, comparison, paths, request);
    if (done) {
      mac = false;
      captures = false;
      tsv = "";
      why = `run ${done.id} already did this job for this head and base`;
    }
  }
  const p0 = takesNoLane(pr);
  // Read last, so the picture of the lanes is as fresh as it can be when the Mac job joins one (#3163).
  const { lane = "", why: laneWhy } = mac && !p0
    ? await pickLane({ number: PR, runNumber: process.env.GITHUB_RUN_NUMBER, api, repo, token }) : {};
  appendFileSync(GITHUB_OUTPUT, `pr=${PR}\nsha=${SHA}\nbase=${comparison}\nmac=${mac}\ncaptures=${captures}\nrequest=${request}\np0=${p0}\nlane=${lane}\nplan<<MAC_PR_PLAN_EOF\n${tsv}\nMAC_PR_PLAN_EOF\n`);
  const lines = [`Mac job for ${SHA.slice(0, 8)} against ${base.slice(0, 8)}: ${mac ? "yes" : "no"} (${why}); captures: ${captures ? "yes" : "no"}.`];
  if (lane) lines.push(`Lane: ${lane} (${laneWhy}).`);
  if (done?.made !== undefined) {
    const url = `https://github.com/${repo}/actions/runs/${done.id}`;
    const result = done.made ? "made and kept" : "not made";
    const pictures = done.made ? "pictures" : "any partial pictures";
    const report = done.reportId ? `${url}/job/${done.reportId}` : url;
    lines.push(`Design captures: ${result}. See the [original report](${report}) and [${pictures}](${url}#artifacts).`);
  }
  if (tsv) lines.push("```", ...tsv.split("\n").map((row) => row.split("\t").filter((_, i) => i !== 1 && i < 3).join("  ")), "```");
  console.log(lines.join("\n"));
  if (GITHUB_STEP_SUMMARY) appendFileSync(GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().catch((error) => {
  console.log(`::error title=Mac pull request plan::${error.message.replace(/[\r\n]+/g, " ")}`);
  process.exitCode = 1;
});
