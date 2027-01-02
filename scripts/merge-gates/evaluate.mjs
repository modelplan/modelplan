// SPDX-License-Identifier: MIT
// Computes and publishes the `modelplan-gates` commit status (see rules.mjs) for a PR head or a
// merge-group commit. Runs from the default branch only (workflow_run, issue_comment, workflow_dispatch),
// so a PR never runs its own version of the rules that judge it.
//
//   node scripts/merge-gates/evaluate.mjs                       from a GitHub Actions event
//   node scripts/merge-gates/evaluate.mjs --pr 123 [--dry-run]   one PR head
//   node scripts/merge-gates/evaluate.mjs --group <sha> [--dry-run]
// Needs GITHUB_TOKEN (statuses: write to post) and GITHUB_REPOSITORY; the working directory is a clone
// of the repository (blobless is enough; objects are fetched on demand).
import { readFileSync, appendFileSync, writeFileSync, renameSync } from "node:fs";
import { activeCompileRuns, effectiveCompileStatuses } from "../mac-compile/result.mjs";
import { blob, designSource, generatedRevert, ownIssues, passRenewal, targetOnly } from "../approved-target.mjs";
import { client } from "./github.mjs";
import { batchEvidence, canSkipPr } from "./pr-evidence-cache.mjs";
import { RateLimitError, RATE_WAKE_NOTICE, QUEUE_WAKE_NOTICE, PR_HANDOFF_NOTICE, SWEEP_MIN_REMAINING, SWEEP_TICK_MS, EVENT_RESERVE, SERVE_LIMITS, SERVE_MIN_REMAINING, SERVE_START_MS, serveBudget, orderPrBatch, recoveryOrder, sweepTargets, validRecovery, wakeHop, wakeNote, withinEventWindow } from "./budget.mjs";
import { RELEASES, NEVER_RELEASED, gateCovers, groupRelease, lastRelease, releaseUrl } from "./release.mjs";
import { greenOnCurrentAttempts, passReads, prKey, pullsKey, queueKey, settleStack } from "./group-pass.mjs";
import { readQueue } from "./gui-defer.mjs";
import { notQueued } from "./group-gone.mjs";
import * as G from "./git.mjs";
import { EVALUATION_BUDGET, MAIN_REF as MAIN, commitReader, completeList, openPulls, readStackAdmission, samePr, sameStack } from "./native-stacks.mjs";
import { isTestFile } from "./decision-tests.mjs";
import { canHaveCapacityMiss, readHostedRetry } from "./hosted-retry.mjs";
import { HOSTED_WORKFLOWS, touchesWorkflows } from "./hosted.mjs";
import { TRAIN, queueMacMode, readQueueJobs, queueFamilyRun, queueFamilyRuns, queueRunSources, smokeRun, memberVisualRuns, SHARED_SCOPE_OUTPUTS, producerJobsState, touchesProducerScope, sharedQueueScope } from "./queue-mac.mjs";
import { verifiedMacCover } from "./rules.mjs";
import { DRAIN_MS, NOTHING_TO_DO, PICKS_TITLE, PROGRESS_TITLE, SERVE_TRIES, headOrPr, judge, lostPending, pendingPulls, picksNotice, progressNotice, readPulls, setTries, triesOf, waitingRuns, waitingSubjects } from "./waiting.mjs";
import { groupRuns, headRuns, unfinishedRequired } from "./unfinished.mjs";
import { VISUAL_JOB, VISUAL_WORKFLOW, queueBase, skinSplit } from "./visual.mjs";
import { resolveCitations } from "./port-refs.mjs";
import { generatedFiles } from "./generated.mjs";
import { readCodexForLoop, readDataSyncEvidence } from "./codex.mjs";
import { readMirror } from "./open-data.mjs";
import { designPictureReport } from "./design-pictures.mjs";
import { ABSENT_TITLE, MAP_PATH, RECORD_TITLE, advisoryMaps, parseMap } from "./gui-map.mjs";
import { CI_FILE, MAC_TAIL_WORKFLOWS, macCovered, macCoverCandidate, macCoverRunState, SUCCESS, latestRuns, selectRuns, macBuildJob, macPrRunsOf, newestMacBuild, CONTEXT, GUI_COVER_TITLE, GUI_DEFER_JOB, parseCoverRecord, prGuiRunScope, isPrGuiRun, RETRY_WORKFLOWS, prPolicyRuns, queueNativeSmoke, DESKTOP_WORKFLOW, PR_GUI_TITLE, PENDING, FAILURE, ownerGuiList, parseFallbackUntil, portCitations, portTouch, prPaths, parseGlmTiers, parseLocalScope, description, prRunScope, evaluateGroup, evaluatePr, designTouch, designVerdict, queueRunScope, feed, isTrain, parseDesignConf, supersededPrs, TIER_TABLE, tiersFrom, trainMembers, claudeSelected, claudeWait, dataSyncProblem, dataSyncRunId, mirrorVersion, DATA_SYNC, queuePrOf, changesRequestedBy } from "./rules.mjs";

const env = process.env;
// A submitted stack can follow the entries already building in main's merge queue.
const MAX_ENTRIES_TO_BUILD = 4;
const QUEUE_WALK_LIMIT = EVALUATION_BUDGET + MAX_ENTRIES_TO_BUILD;
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i < 0 ? null : argv[i + 1] ?? ""; };
const dryRun = argv.includes("--dry-run");
const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan";
const cwd = flag("--repo-dir") ?? process.cwd();
const evaluatorCounts = new Map();
const issuesCounts = new Map();
const unchangedCounts = new Map();
// The limits of the head group's evaluation while it runs (serveHeadGroup); every client here obeys them.
let serving = null;
// The runs that a read by id showed as completed, for every client here (github.mjs withFinished).
const finishedRuns = new Map();
const guard = { before: (...a) => serving?.before(...a), after: (...a) => serving?.after(...a), mayWait: (...a) => serving?.mayWait(...a) ?? true, track: (...a) => serving?.track(...a) };
const githubOptions = { guard, token: env.GITHUB_TOKEN, repo, api: env.GITHUB_API_URL || undefined, requestCounts: evaluatorCounts, unchangedCounts, etags: new Map(), finishedRuns, budgets: new Map() };
const issuesOptions = { ...githubOptions, token: env.GATE_ISSUES_TOKEN || githubOptions.token, requestCounts: issuesCounts, unchangedCounts: undefined, etags: undefined, budgets: new Map() };
const appUnavailable = env.GATE_TOKEN_SOURCE === "fallback" ||
  (env.GATE_TOKEN_SOURCE === "app" && (!githubOptions.token || githubOptions.token === env.GATE_ISSUES_TOKEN));
const batchGh = client(githubOptions);
let gh = batchGh;
let invalidateEvidence;
const issuesGh = client(issuesOptions);
const conf = parseDesignConf(readFileSync(new URL("./design-paths.conf", import.meta.url), "utf8"));
// From the gate's own checkout of the default branch, so no pull request names its own files generated.
const isGenerated = generatedFiles(readFileSync(new URL("../../.gitattributes", import.meta.url), "utf8"));
const tiers = tiersFrom(() => readFileSync(new URL(`../../${TIER_TABLE}`, import.meta.url), "utf8"));
// D587 WP1: repository variable QUEUE_MAC_MODE (merge-gates.yml passes it; unset, unknown or "legacy" = today's contract).
const queueMac = queueMacMode(env.QUEUE_MAC_MODE);
const designMode = env.DESIGN_VERDICT_MODE === "enforce" ? "enforce" : "shadow";
const runUrl = env.GITHUB_RUN_ID ? `${env.GITHUB_SERVER_URL || "https://github.com"}/${repo}/actions/runs/${env.GITHUB_RUN_ID}` : undefined;

function log(obj) {
  const line = JSON.stringify(obj);
  console.log(line);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, "`" + line.replaceAll("`", "'") + "`\n\n");
}

// charged: the requests that GitHub takes from the hourly REST budget. GET /rate_limit and a 304 are free, GraphQL has its own.
function apiUsage(token, counts, unchanged) {
  const sum = (map) => [...map].reduce((n, [family, count]) => (["rate-limit", "graphql"].includes(family) ? n : n + count), 0);
  return { token, requests: counts.size ? Object.fromEntries(counts) : "unknown",
    ...(unchanged && counts.size && { unchanged: sum(unchanged), charged: sum(counts) - sum(unchanged) }) };
}

async function reportApiUsage() {
  const budget = await batchGh.rateLimit().catch(() => null);
  const evaluatorToken = !githubOptions.token ? "none"
    : (env.GATE_ISSUES_TOKEN && githubOptions.token === env.GATE_ISSUES_TOKEN) || env.GATE_TOKEN_SOURCE === "fallback" ? "github.token"
    : env.GATE_TOKEN_SOURCE === "app" ? "GitHub App token" : "unknown";
  log({
    apiBudget: Number.isFinite(budget?.remaining) ? { remaining: budget.remaining, limit: budget.limit, reset: budget.reset } : "unavailable",
    apiRequests: {
      evaluator: apiUsage(evaluatorToken, evaluatorCounts, unchangedCounts),
      hostedRetryIssues: apiUsage(env.GATE_ISSUES_TOKEN ? "github.token" : evaluatorToken, issuesCounts),
    },
  });
}

if (!tiers.size) log({ warning: `${TIER_TABLE} unreadable: every scenario needs evidence` });

// Repeated full batches must not fill GitHub's per-SHA status history with identical writes.
const sameGate = ({ previousGate, state, why }) => runUrl && previousGate?.state === state && previousGate.description === description(why)
  && previousGate.target_url?.startsWith(runUrl.slice(0, runUrl.lastIndexOf("/") + 1));

// #2545: the PR's last release (release.mjs), or null when it cannot be read. The read before a publication is not retried: a
// wait would age the evidence. batchGh keeps this read out of the reusable evidence.
async function readRelease(number, options) {
  try {
    const [owner, name] = repo.split("/");
    return lastRelease((await batchGh.graphql(RELEASES, { owner, name, number }, options)).repository?.pullRequest?.releases);
  } catch (e) {
    if (e instanceof RateLimitError) throw e;
    log({ pr: number, releases: `unreadable: ${String(e).slice(0, 120)}` });
    return null;
  }
}

// The group whose status must name this run (serveHeadGroup).
let recordRun = null;
// The group whose last status write during serving got no confirmed answer: a green may stand there (withdrawUnconfirmed).
let unconfirmed = null;
// A commit status write. During serving each attempt has a time limit (budget.mjs), there are no retry waits, and a write
// that may be repeated is repeated once.
async function writeStatus(sha, body, { retry = true } = {}) {
  const path = `/statuses/${sha}`;
  if (serving) {
    unconfirmed = sha;
    try { await gh.post(path, body, { retry: false }); }
    catch (e) {
      log({ sha, statusWrite: String(e).slice(0, 160), state: body.state });
      if (!retry) throw e;
      await gh.post(path, body, { retry: false });
    }
  } else await gh.post(path, body, { retry });
  if (unconfirmed === sha) unconfirmed = null;
}

async function post(sha, { previousGate, release, snapshots, ...result }) {
  if (appUnavailable) throw new Error("gate App token unavailable");
  // #2723: a withdrawal may be late, a success not. What was cut off at the limit can look like a failure, and a failure
  // removes the group from the queue, so a late result is always pending, and the next run evaluates again (headGroupWaits).
  if (serving?.publish(result.state)) result = { ...result, state: PENDING, why: `evaluation limit reached: ${result.why}` };
  // A successful status must name the release read before its evidence, and still
  // refer to eligible PRs. Check again after a write in case GitHub delayed it.
  const stale = async () => {
    try {
      if (!snapshots?.length) return true;
      for (const { pr, release: before, reviewEvidence } of snapshots) {
        const current = await batchGh.get(`/pulls/${pr.number}`);
        if (!ready(current) || !sameEvidencePr(pr, current) ||
            before === null || await readRelease(pr.number, { retry: false }) !== before) return true;
        if (!reviewEvidence || JSON.stringify(await currentReviewEvidence(pr.number, pr.head.sha)) !== JSON.stringify(reviewEvidence)) return true;
      }
      return false;
    } catch (e) {
      log({ sha, publicationEvidence: String(e).slice(0, 120) });
      return true;
    }
  };
  if (previousGate === undefined) {
    try {
      const combined = await gh.get(`/commits/${sha}/status`);
      if (!Array.isArray(combined?.statuses)) throw new Error("gate status evidence unreadable");
      previousGate = gateStatus(combined.statuses);
    } catch (e) {
      if (result.state === SUCCESS) throw e;
      log({ sha, previousGate: "unreadable; publishing non-success" });
      previousGate = null;
    }
  }
  const wasSuccess = result.state === SUCCESS;
  // A green from before the last release is published again, naming the release: the lander waits for that.
  // The head group served by another run is written even if it is the same, to record that (headGroupWaits).
  let unchanged = false;
  if (recordRun !== sha && previousGate?.id != null && sameGate({ previousGate, ...result }) && (!release || gateCovers(previousGate, release))) {
    // Combined statuses omit creator. Walk individual statuses in newest-first
    // order until this context is found; the id binds it to the combined read.
    for (let page = 1; ; page++) {
      const statuses = await batchGh.get(`/commits/${sha}/statuses?per_page=100&page=${page}`);
      if (!Array.isArray(statuses)) throw new Error("individual gate statuses unreadable");
      const publisher = statuses.find((s) => s.context === CONTEXT);
      if (publisher) {
        unchanged = publisher.id === previousGate.id
          && publisher.creator?.login === "modelplan-gates[bot]" && publisher.creator.id === 364911924;
        break;
      }
      if (statuses.length < 100) break;
    }
  }
  if (result.state === SUCCESS && await stale()) {
    result = { ...result, state: PENDING, why: "PR eligibility, release or review evidence changed before publication" };
    unchanged = false;
    invalidateEvidence?.();
  }
  if (wasSuccess) {
    let currentGate = previousGate;
    try {
      const live = await batchGh.get(`/commits/${sha}/status`);
      if (!Array.isArray(live?.statuses)) throw new Error("gate status evidence unreadable");
      currentGate = gateStatus(live.statuses);
    } catch (e) {
      // At the serving limit this read is refused; the withdrawal must not be lost with it (#2723).
      if (!serving || result.state === SUCCESS) throw e;
      log({ sha, currentGate: "unreadable; publishing non-success" });
    }
    // Stale evidence invalidates a competing green too. Preserve a newer non-success.
    if (JSON.stringify(currentGate) !== JSON.stringify(previousGate) &&
        !(result.state === PENDING && currentGate?.state === SUCCESS)) {
      invalidateEvidence?.();
      log({ sha, skipped: "gate status changed before publication" });
      return { unchanged: true, state: currentGate?.state ?? PENDING, moved: true };
    }
  }
  const text = description(result.why);
  log({ sha, ...result, dryRun, ...(unchanged && { unchanged: true }) });
  if (!dryRun && !unchanged) {
    // The reads above may have passed the publication's own time.
    if (result.state === SUCCESS) serving?.publish();
    // Never retry a green write with an old snapshot.
    try {
      await writeStatus(sha, { state: result.state, context: CONTEXT, description: text, target_url: releaseUrl(runUrl, release) }, { retry: result.state !== SUCCESS });
    } finally {
      // A failed HTTP response also can follow an applied write. During serving such a green is always withdrawn: the error
      // only ends the serving there, so nothing else would report it.
      if (result.state === SUCCESS && (unconfirmed === sha || await stale())) {
        invalidateEvidence?.();
        result.state = PENDING;
        await writeStatus(sha, { state: PENDING, context: CONTEXT, description: "PR eligibility, release or review evidence changed during publication", target_url: runUrl });
      }
    }
  }
  // The run's own evaluation has read or written this status itself.
  if (!serving && unconfirmed === sha) unconfirmed = null;
  return { unchanged: Boolean(unchanged), state: result.state, moved: wasSuccess && result.state !== SUCCESS };
}

const carryCache = new Map();
function proveCarry(oldSha, newSha) {
  const k = `${oldSha}>${newSha}`;
  if (carryCache.has(k)) return carryCache.get(k);
  let r;
  try { r = G.verifyCarry(cwd, oldSha, newSha, MAIN); }
  catch { r = { ok: false, why: "git error", unreadable: true }; }
  log({ carry: k, ...r });
  if (!r.unreadable) carryCache.set(k, r);
  return r;
}

// D243 G6 auto-carry proof (git.verifyMainMerges). The checkout has full history of main (fetch-depth 0, blobless);
// main is refetched once before the first proof; PR commits are fetched by sha and blobs on demand, so no
// shallow-history limit applies.
const mainMergeCache = new Map();
let mainFresh = false;
function refreshMain() {
  G.git(cwd, ["fetch", "-q", "--no-tags", "--filter=blob:none", "origin", `+refs/heads/main:${MAIN}`]);
  mainFresh = true;
}

const stackCommits = new Map();
function readAdmission(pr, pulls) {
  return readStackAdmission({ gh, repo, pr, pulls, commits: () => {
    if (!mainFresh) refreshMain();
    const main = G.git(cwd, ["rev-parse", MAIN]).trim();
    return commitReader(cwd, main, stackCommits);
  } });
}

function proveMainMerges(oldSha, newSha) {
  const k = `${oldSha}>${newSha}`;
  if (!mainMergeCache.has(k)) {
    let r;
    try {
      // Refresh main once, so a main commit merged after the job's checkout is still found on main.
      if (!mainFresh) refreshMain();
      r = G.verifyMainMerges(cwd, oldSha, newSha, MAIN);
    } catch (e) {
      r = { ok: false, why: `git error: ${String(e?.message || e).split("\n")[0]}`, between: [], unreadable: true };
    }
    log({ autoCarry: k, ok: r.ok, why: r.why });
    if (r.unreadable) return r;
    mainMergeCache.set(k, r);
  }
  return mainMergeCache.get(k);
}

// A train's members, read only for a train: the extra calls would otherwise run on every evaluation. A number in
// Supersedes that is not a PR is skipped; any other read error stops the evaluation, so the gate never passes on
// a partial member list.
async function readTrainMembers(pr) {
  if (!isTrain(pr)) return [];
  const notFound = (e) => { if (/HTTP 404/.test(String(e))) return null; throw e; };
  const [based, open, superseded] = await Promise.all([
    gh.all(`/pulls?state=all&base=${encodeURIComponent(pr.head.ref)}`),
    gh.all("/pulls?state=open&base=main"),
    Promise.all(supersededPrs(pr.body).map((n) => gh.get(`/pulls/${n}`).catch(notFound))),
  ]);
  G.git(cwd, ["fetch", "-q", "--no-tags", "--filter=blob:none", "origin", `+refs/heads/main:${MAIN}`]);
  return trainMembers(pr, { based, open, superseded: superseded.filter(Boolean), commits: G.commitsOnlyIn(cwd, pr.head.sha, MAIN) });
}

// D314: the jobs of runs that may hold a GitHub-hosted macOS leg (hosted.mjs), attached as run.jobs so the rules can set
// those legs aside. Only runs that are not already green are read. An unreadable list leaves run.jobs unset, and the
// rules then judge the whole run as before (fail closed).
async function readJobs(runs) {
  await Promise.all(runs.filter((r) => HOSTED_WORKFLOWS.includes(String(r.path).split("@")[0]) || canHaveCapacityMiss(r) && supportsHostedRetry(r)).map(async (r) => {
    try { r.jobs = await gh.runJobs(r); }
    catch (e) { if (e instanceof RateLimitError) throw e; log({ run: r.id, jobs: `unreadable: ${String(e).slice(0, 120)}` }); }
  }));
}

// #3032: the build-and-test job that decides this head's mac-compile proof (rules.mjs newestMacBuild).
async function readMacBuild(pr, runs) {
  try {
    return await newestMacBuild(macPrRunsOf(runs, { number: pr.number, head: pr.head.sha, repo }), async (r) => {
      let jobs = await gh.runJobs(r);
      // An attempt that built nothing replaces no earlier attempt's build.
      for (let n = r.run_attempt - 1; n > 0 && !macBuildJob(jobs); n--)
        jobs = await gh.runJobs({ ...r, run_attempt: n, status: "completed" }, 500, { historical: true });
      return jobs;
    });
  } catch (e) {
    if (e instanceof RateLimitError) throw e;
    invalidateEvidence?.();
    log({ pr: pr.number, macBuild: `unreadable: ${String(e).slice(0, 120)}` });
    return { unreadable: true };
  }
}

const supportsHostedRetry = (r) => RETRY_WORKFLOWS.includes(r.path);

async function readHostedRetries(runs) {
  await Promise.all(runs.filter((r) => canHaveCapacityMiss(r) && supportsHostedRetry(r) && r.hostedCapacityOnly === undefined && Array.isArray(r.jobs)).map(async (r) => {
    try {
      invalidateEvidence?.();
      await readHostedRetry(gh, r, Date.now(), issuesGh);
    } catch (e) {
      if (e instanceof RateLimitError) throw e;
      log({ run: r.id, hostedRetry: String(e).slice(0, 120) });
    }
  }));
}

async function classifyCancellation(run) {
  if (!supportsHostedRetry(run)) return;
  await readJobs([run]);
  await readHostedRetries([run]);
}

// D481: main's GUI test map (merge-gates.yml checks out desktop/native/tools/ci) plus the head's map: the same union the
// PR GUI leg selects with, so its hashed records compare (rules.mjs prGuiState). An unreadable or invalid map throws:
// the evaluation fails and posts nothing, so the gate never passes without it. A head without the map (404) adds nothing.
let mainGuiMap = null;
async function guiMaps(pr, files) {
  mainGuiMap ??= parseMap(readFileSync(new URL(`../../${MAP_PATH}`, import.meta.url), "utf8"), `main:${MAP_PATH}`);
  let blob;
  try { blob = await gh.get(`/contents/${MAP_PATH}?ref=${pr.head.sha}`); }
  catch (e) { if (/HTTP 404/.test(String(e))) return [mainGuiMap]; throw e; }
  return [mainGuiMap, parseMap(Buffer.from(blob.content ?? "", "base64").toString("utf8"), `${pr.head.sha.slice(0, 8)}:${MAP_PATH}`)];
}

// Owner 2026-12-02: the ownerGui classes of main's native-test-partition.json (merge-gates.yml checks out
// desktop/native/tools/ci). Unreadable -> null: a hosted PR GUI run must then show native-owner-gui green as before.
function ownerGuiClasses() {
  try {
    const m = JSON.parse(readFileSync(new URL("../../desktop/native/tools/ci/native-test-partition.json", import.meta.url), "utf8"));
    return ownerGuiList(m);
  } catch { return null; }
}

// D481: the jobs of the newest PR GUI run bound to this head (rules.mjs prGuiState needs them to see that its GUI leg ran)
// and the class set its gui-scope job recorded (a notice annotation titled RECORD_TITLE; check-run id = job id). An
// unreadable list or record leaves it unset, which never passes.
async function readPrGuiJobs(pr, runs) {
  const r = runs.filter(prGuiRunScope(pr)).sort((a, b) => b.id - a.id)[0];
  if (!r || r.status !== "completed" || r.conclusion !== "success") return;
  try {
    r.jobs = await gh.runJobs(r);
    const scope = r.jobs.find((j) => j.name === "gui-scope" && j.conclusion === "success");
    if (!scope) return;
    const all = await gh.all(`/check-runs/${scope.id}/annotations`, null, 100);
    const one = (title) => { const n = all.filter((a) => a.title === title && a.annotation_level === "notice"); return n.length === 1 ? n[0].message : undefined; };
    r.guiRecord = one(RECORD_TITLE);
    r.guiAbsent = one(ABSENT_TITLE);
    log({ run: r.id, guiRecord: String(r.guiRecord).slice(0, 200), guiAbsent: String(r.guiAbsent).slice(0, 200) });
  } catch (e) { if (e instanceof RateLimitError) throw e; log({ run: r.id, jobs: `unreadable: ${String(e).slice(0, 120)}` }); }
}

// D488: a group whose gui-defer job says a later group's GUI leg covers it names that run in a notice annotation
// (GUI_COVER_TITLE). Read the run and its jobs, and prove with git that its commit contains this group commit; the rules
// (guiCoverState) check the rest. Anything unreadable returns null, which never passes.
async function readGuiCover(groupSha, jobs) {
  const job = (jobs ?? []).find((j) => j.name === GUI_DEFER_JOB && j.conclusion === "success");
  if (!job) return null;
  try {
    const notes = (await gh.all(`/check-runs/${job.id}/annotations`, null, 100)).filter((a) => a.title === GUI_COVER_TITLE && a.annotation_level === "notice");
    const record = notes.length === 1 ? parseCoverRecord(notes[0].message) : null;
    if (!record) return log({ group: groupSha, guiCover: `no single valid ${GUI_COVER_TITLE} record` }), null;
    // D576: the run first, so its jobs are read for the attempt it names (a completed attempt's list is read once per process).
    let run = await gh.get(`/actions/runs/${record.runId}`);
    let runJobs = await gh.runJobs(run);
    const view = queueFamilyRun(run, runJobs, DESKTOP_WORKFLOW);
    if (!view) return null;
    run = view;
    runJobs = view.jobs;
    const contains = G.ensure(cwd, run.head_sha) && G.isAncestor(cwd, groupSha, run.head_sha) && run.head_sha !== groupSha;
    log({ group: groupSha, guiCover: record.runId, coverSha: run.head_sha, contains });
    return { record, run, jobs: runJobs, contains };
  } catch (e) { if (e instanceof RateLimitError) throw e; log({ group: groupSha, guiCover: `unreadable: ${String(e).slice(0, 120)}` }); return null; }
}

// D547: a queue run of a MAC_TAIL_WORKFLOWS workflow whose mac-tail job says a later group covers its macOS legs. Read the jobs
// of every such run (unreadable ones are marked, which keeps the group pending), and for each deferred one find a later
// merge_group run of the same workflow that contains this group commit and ran its macOS legs green (rules.mjs macCoverState).
async function readMacCovers(sha, queueRuns) {
  for (const r of latestRuns(queueRuns, queueRunScope(repo))) {
    const workflow = String(r.path ?? "").split("@")[0];
    if (!MAC_TAIL_WORKFLOWS.includes(workflow)) continue;
    if (!Array.isArray(r.jobs)) {
      try { r.jobs = await gh.runJobs(r); }
      catch (e) { if (e instanceof RateLimitError) throw e; r.jobsUnreadable = true; log({ run: r.id, jobs: `unreadable: ${String(e).slice(0, 120)}` }); continue; }
    }
    if (!macCovered(r.jobs)) continue;
    r.macCover = await readMacCover(sha, r, workflow);
  }
}
async function readMacCover(sha, run, workflow) {
  try {
    for (const path of queueRunSources(workflow)) {
      const runs = await gh.all(`/actions/workflows/${path.split("/").pop()}/runs?event=merge_group`, "workflow_runs", 100);
      for (const candidate of runs) {
        if (!queueRunScope(repo)(candidate) || candidate.id === run.id || candidate.head_sha === sha) continue;
        if (!(G.ensure(cwd, candidate.head_sha) && G.isAncestor(cwd, sha, candidate.head_sha))) continue;
        const c = queueFamilyRun(candidate, await gh.runJobs(candidate), workflow);
        if (!macCoverCandidate(c, { workflow, repo, runId: run.id, groupSha: sha })) continue;
        if (macCoverRunState(c, c.jobs, workflow).state !== SUCCESS) continue;
        log({ group: sha, macCover: c.id, workflow });
        return { run: c, jobs: c.jobs, contains: true };
      }
    }
    log({ group: sha, macCover: `no covering run of ${workflow}` });
  } catch (e) { if (e instanceof RateLimitError) throw e; log({ group: sha, macCover: `unreadable: ${String(e).slice(0, 120)}` }); }
  return null;
}

// D489: the visual job of the latest green U11 cockpit run in scope and its annotations (visual.mjs reads the records).
// A run that is not green returns only the run (ciState decides it); an unreadable job list or annotation list leaves
// the annotations unset, which fails the visual check. For a PR it also reads the base the report must name: the first
// parent of the PR's current merge ref (R11 ruling); unreadable leaves it unset, which keeps the PR pending.
async function readVisual(runs, scope, pr = null) {
  const run = latestRuns(runs, scope).find((r) => String(r.path).split("@")[0] === VISUAL_WORKFLOW) ?? null;
  if (!run || run.status !== "completed" || run.conclusion !== "success") return { run };
  try {
    const jobs = run.sharedFamily ? run.jobs : await gh.runJobs(run);
    const job = jobs.find((j) => j.name === VISUAL_JOB) ?? null;
    const annotations = job?.conclusion === "success" ? await gh.all(`/check-runs/${job.id}/annotations`, null, 100) : undefined;
    const out = { run, job, annotations };
    if (pr && job?.conclusion === "success") {
      try {
        const parents = pr.merge_commit_sha ? ((await gh.get(`/commits/${pr.merge_commit_sha}`)).parents ?? []).map((x) => x.sha) : [];
        out.expectedBase = parents.length === 2 && parents[1] === pr.head.sha ? parents[0] : null;
      } catch (e) { if (e instanceof RateLimitError) throw e; log({ run: run.id, visualBase: `unreadable: ${String(e).slice(0, 120)}` }); }
      log({ run: run.id, mergeRef: pr.merge_commit_sha, expectedBase: out.expectedBase ?? null });
    }
    return out;
  } catch (e) { if (e instanceof RateLimitError) throw e;
    log({ run: run.id, visual: `unreadable: ${String(e).slice(0, 120)}` });
    return { run, job: { conclusion: "success" }, annotations: undefined };
  }
}

// WP4b: the official Codex review of one head (codex.mjs readCodexForLoop). A failed read is never a pass and never
// stops this evaluation from publishing a status (macrev2-1483-4); findings that cannot be read at all hold that status pending (#2519).
// V3-4: who may clear a Codex P0/P1 thread follows the review loop's switch (vars.CODEX_LOOP_MODE), exactly as in the request workflow.
const codexAutoReview = env.CODEX_AUTO_REVIEW === "on";
const codexDecides = codexAutoReview || env.CODEX_REVIEW_MODE === "on";
const localScope = parseLocalScope(env.LOCAL_REVIEW_SCOPE, codexDecides);   // D870: product (default) | sensitive | minimal | off
const readCodexHere = (number, comments, head, requireReadable = false) => readCodexForLoop({ gh, repo, number, comments, head, requireReadable, loopMode: env.CODEX_LOOP_MODE, log });

const ready = (pr) => pr.state === "open" && !pr.draft && !pr.labels?.some((label) => ["hold", "overlap"].includes(label.name));
const sameEvidencePr = (a, b) => samePr(a, b) && a.body === b.body && a.title === b.title &&
  a.base.sha === b.base.sha && JSON.stringify(a.labels) === JSON.stringify(b.labels);
const gateStatus = (statuses) => statuses?.find((s) => s.context === CONTEXT) ?? null;

// #3389: a patch that cannot be read is no reason to end without a verdict, which would leave an earlier approval standing.
class UnreadPatch extends Error {
  constructor(file, cause) { super(`cannot read the patch of ${file}`, { cause }); }
}

async function comparisonAtPrHead(pr) {
  const head = pr.head.sha;
  // #2966: GitHub keeps base.sha from an earlier moment. Against it, a head that merged main lists main's files and hides one
  // put back to its state there. Its changed_files is as old, so it says nothing about this list, which is always complete.
  // A stack layer keeps its base.sha: the admission proves it is the parent's live head.
  if (pr.base.ref === "main") refreshMain();
  const base = !G.ensure(cwd, head) ? null : pr.base.ref === "main" ? G.mergeBase(cwd, MAIN, head) : pr.base.sha;
  if (base === head || !G.ensure(cwd, base)) throw new Error("PR comparison commits unavailable");
  const range = `${base}...${head}`;
  const patch = (file, paths) => {
    try { return G.git(cwd, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--find-renames", range, "--", ...paths]); }
    catch (e) { throw new UnreadPatch(file, e); }
  };
  const { files } = await gh.get(`/compare/${range}?per_page=1`);
  if (!Array.isArray(files)) throw new Error("PR comparison returned no file list");
  if (files.length < 300) {
    // GitHub can omit a patch for a large file. Workflow pins and protected tests need the complete diff. An enforced design
    // verdict reads the pin file's own diff; in shadow GitHub's patch serves, so that no fetch can stop an evaluation.
    const missing = files.filter((f) => {
      const omitted = typeof f.patch !== "string";
      return (omitted && (isTestFile(f.filename) || touchesWorkflows(prPaths([f]))))
        || ((omitted || designMode === "enforce") && conf.pinonly.some(({ re }) => re.test(f.filename)));
    });
    for (const f of missing) f.patch = patch(f.filename, prPaths([f]));
    return { base, files };
  }
  // GitHub caps compare's file list at 300. Read the complete comparison from the same commits.
  const fields = G.git(cwd, ["diff", "--name-status", "-z", "--find-renames", range]).split("\0");
  const complete = [];
  while (fields.length > 1) {
    const paths = fields.splice(0, fields[0].startsWith("R") ? 3 : 2).slice(1);
    const filename = paths.at(-1);
    // CI_FILE: sensitiveReview reads these patches, so the gate classifies the head as the request and prepare scripts do.
    const read = isTestFile(filename) || touchesWorkflows(paths) || paths.some((p) => CI_FILE.test(p)) || conf.pinonly.some(({ re }) => re.test(filename));
    complete.push({ filename, previous_filename: paths.at(-2), patch: read ? patch(filename, paths) : undefined });
  }
  return { base, files: complete };
}

async function readReviewEvidence(number) {
  const [comments, reviews] = await Promise.all([
    gh.pages(`/issues/${number}/comments`, null, 3000),
    gh.pages(`/pulls/${number}/reviews`, null, 3000),
  ]);
  if (!comments.complete || !reviews.complete) throw new Error("PR review evidence incomplete");
  return { comments: comments.items, reviews: reviews.items };
}

async function currentReviewEvidence(number, head) {
  const fresh = await readReviewEvidence(number);
  const codex = localScope || codexDecides ? await readCodexHere(number, fresh.comments, head, true) : null;
  return { ...fresh, codex };
}

// A queue evaluation re-reads the issue and main even with an unchanged PR head.
async function currentDesign(pr, files, comments, parent) {
  const mode = env.DESIGN_SOURCE_CHECK;
  if (mode === "off" || targetOnly(prPaths(files), pr.body)) return {};
  const named = ownIssues(pr.body, repo);
  if (!named.length) return {};
  try {
    if (mode !== "on" && named.length > 10) throw new Error("report limit");
    const issues = await Promise.all(named.map(n => gh.get(`/issues/${n}`)));
    if (!mainFresh) refreshMain();
    const main = G.git(cwd, ["rev-parse", MAIN]).trim();
    const { problems, digest } = designSource(issues, main, repo, pr.body, (rev, path) => blob(rev, path, cwd), parent);
    if (digest) console.log(digest);
    if (mode === "on") return { digest, problem: problems[0] };
    if (designVerdict(feed(comments, []), pr.head.sha, digest) === "stale") {
      problems.push(`Renew the design pass ${passRenewal(digest)}.`);
    }
    for (const problem of problems) log({ pr: pr.number, wouldRefuse: problem });
  } catch (error) {
    if (mode === "on") throw error;
    log({ pr: pr.number, designReport: "unavailable", reason: error.message });
  }
  return {};
}

async function prResult(number, { strictGui = false, expectedHead, pulls, parent } = {}) {
  const pr = await gh.get(`/pulls/${number}`);
  const head = pr.head.sha;
  if (!ready(pr) || (expectedHead && expectedHead !== head)) return { pr, result: null };
  // Read the publication baseline before any verdict evidence, so a subsequent
  // publisher cannot be mistaken for part of this evaluation's original snapshot.
  const combined = await gh.get(`/commits/${head}/status`);
  if (!Array.isArray(combined?.statuses)) throw new Error("PR status evidence unreadable");
  const admission = await readAdmission(pr, pulls);
  if (admission.state !== SUCCESS) {
    invalidateEvidence?.();
    return { pr, result: { ...admission, head, admissionPending: admission.state === PENDING, previousGate: gateStatus(combined.statuses) } };
  }
  let unread;
  const [reviewEvidence, comparison, runs, members] = await Promise.all([
    readReviewEvidence(number),
    comparisonAtPrHead(pr).catch((e) => { if (!(e instanceof UnreadPatch)) throw e; unread = e; }),
    gh.all(`/actions/runs?head_sha=${head}`, "workflow_runs", 500),
    readTrainMembers(pr),
  ]);
  if (unread) {
    invalidateEvidence?.();
    log({ pr: number, head, unreadPatch: unread.message, git: String(unread.cause?.stderr || unread.cause).slice(0, 200) });
    return { pr, result: { state: PENDING, why: `${unread.message}; a later run reads it again`, head, unreadPatch: true, previousGate: gateStatus(combined.statuses) } };
  }
  const { files, base: macBase } = comparison;
  const { comments, reviews } = reviewEvidence;
  combined.statuses = await effectiveCompileStatuses(gh, repo, head, number, combined.statuses ?? [], () => activeCompileRuns(gh));
  const policyRuns = prPolicyRuns(runs, prPaths(files), { dataSync: !!dataSyncRunId(pr), base: pr.base.ref, strictVisual: skinSplit(pr) });
  const current = await selectRuns(policyRuns.filter((r) => !isPrGuiRun(r)), prRunScope(pr), classifyCancellation);
  await readJobs(current.filter((r) => !Array.isArray(r.jobs) && !(r.status === "completed" && ["success", "skipped", "neutral"].includes(r.conclusion))));
  await readHostedRetries(current);
  const macBuild = await readMacBuild(pr, runs);
  await readPrGuiJobs(pr, runs);
  const { maps, error: guiMapError } = strictGui ? { maps: await guiMaps(pr, files), error: null } : await advisoryMaps(() => guiMaps(pr, files));
  const ownerGui = ownerGuiClasses();
  const visual = await readVisual(runs, prRunScope(pr), pr);
  // REVIEW_GLM_TIERS (repository variable, default empty): the tiers the (ghglm) workflow lane may decide.
  // GLM-out fallback window (repository variable GLM_FALLBACK_UNTIL, the GLM reset time); unset = closed.
  const now = Date.now();
  const glmFallbackUntil = parseFallbackUntil(env.GLM_FALLBACK_UNTIL || "", now);
  const codex = localScope || codexDecides ? await readCodexHere(number, comments, head) : null;
  if (codex) log({ pr: number, codex });
  if (guiMapError || ["incomplete", "unreadable"].includes(codex?.state)) invalidateEvidence?.();
  let carryUnreadable = false;
  const trackProof = (prove) => (oldSha, newSha) => {
    const proof = prove(oldSha, newSha);
    carryUnreadable ||= proof.unreadable === true;
    return proof;
  };
  const explicitCarry = trackProof(proveCarry);
  // #3183: an admitted data mirror is compared with the published release at this exact head. Until it is proven, no evidence is
  // kept: the release is not among the recorded reads, so the next sweep has to look again.
  const sync = await readDataSyncEvidence(gh, pr);
  if (sync && !dataSyncProblem({ pr, files, sync, requireVerdict: false })) {
    sync.mirror = await readMirror({ cwd, gh, head, parent: sync.commit.parents[0].sha, version: mirrorVersion(pr) });
    log({ pr: number, head, mirror: sync.mirror });
    if (sync.mirror.state !== SUCCESS) invalidateEvidence?.();
  }
  const generated = env.RELEASE_NOTES_MODE === "on" && await generatedRevert(pr, (n) => gh.get(`/issues/${n}`));
  const source = await currentDesign(pr, files, comments, parent);
  let result = evaluatePr({ designSource: source.digest, generated, notesMode: env.RELEASE_NOTES_MODE, designMode, codex, claudeWait: claudeSelected(env.AUTO_REVIEW_PROVIDER) ? claudeWait(comments, head) : null, codexAutoReview, localScope, codexDecides, pr, items: feed(comments, reviews), files, runs, statuses: combined.statuses ?? [], verifiedEdge: (oldSha, newSha) => explicitCarry(oldSha, newSha).ok, reviews, macBuild, macBase, proveMainMerges: trackProof(proveMainMerges), conf, members, tiers, sync, glmFallbackUntil, now, glmTiers: parseGlmTiers(env.REVIEW_GLM_TIERS), guiMaps: maps, guiMapError, ownerGui, visual, portRefs: portTouch(prPaths(files)) ? await resolveCitations(portCitations(pr.body), (u) => gh.get(u)) : null, admission, isGenerated });
  if (source.problem) result = { ...result, state: FAILURE, why: source.problem };
  if (carryUnreadable) {
    invalidateEvidence?.();
    if (result.state !== FAILURE) result = { ...result, state: PENDING, why: "carry proof temporarily unavailable", carryUnreadable };
  }
  // #2791: a standing native "changes requested" blocks the head and every group with it, like a block verdict.
  const requested = changesRequestedBy(reviews, head);
  if (requested.length && result.state !== FAILURE) result = { ...result, state: FAILURE, why: `changes requested by ${requested.join(", ")}` };
  log({ pr: number, head, designMode, designDecision: result.designDecision, design: result.design, picture: result.picture });
  // #4099: a second, advisory decision. A missing archive or a reader error
  // must never change the published verdict or the withdrawal of a pass.
  if (result.design?.length) {
    try {
      const report = await designPictureReport({ gh, cwd, pr, files, items: feed(comments, []), macBuild, macBase,
        onUnreadable: invalidateEvidence });
      if (report) log({ designPictures: { pr: number, head, at: new Date(now).toISOString(), ...report } });
    } catch {
      invalidateEvidence?.();
      log({ pr: number, head, designPicturesError: "unreadable evidence" });
    }
  }
  return { pr, reviewEvidence: { ...reviewEvidence, codex }, result: { ...result, previousGate: gateStatus(combined.statuses) } };
}

// D576 (Astra 02:24Z): a green verdict only on job lists of attempts their runs still name (group-pass.mjs greenOnCurrentAttempts).
const attemptsMoved = (target) => (moved) => log({ ...target, jobAttemptsMoved: moved, why: "re-evaluated on fresh reads (D576)" });

// The verdict to publish for a PR, or null when there is none.
async function evaluateOnce(number, expectedHead) {
  let evaluated;
  const result = await greenOnCurrentAttempts(gh.confirmJobAttempts, async () => {
    evaluated = await prResult(number, { expectedHead });
    return evaluated.result;
  }, attemptsMoved({ pr: number }));
  if (!result) return log({ pr: number, skipped: "PR is not ready at the listed head" }), null;
  const now = await gh.get(`/pulls/${number}`);
  if (!ready(now) || now.head.sha !== result.head) return log({ pr: number, skipped: "PR readiness or head changed during evaluation" }), null;
  let verdict = result;
  if (result.state === SUCCESS) {
    const fresh = await currentReviewEvidence(number, result.head);
    const admission = await readAdmission(now);
    const current = await gh.get(`/pulls/${number}`);
    if (!ready(current) || current.head.sha !== result.head) return log({ pr: number, skipped: "PR readiness or head changed during evaluation" }), null;
    const combined = await gh.get(`/commits/${result.head}/status`);
    if (!Array.isArray(combined?.statuses)) throw new Error("PR status evidence unreadable");
    const previousGate = gateStatus(combined.statuses);
    // Also guard against a publisher from the old workflow concurrency slot.
    // A fresh failure must remain published until an evaluation that began after it.
    if (JSON.stringify(previousGate) !== JSON.stringify(result.previousGate)) {
      return log({ pr: number, skipped: "gate status changed during evaluation" }), null;
    }
    if (JSON.stringify(fresh) !== JSON.stringify(evaluated.reviewEvidence)
      || current.body !== evaluated.pr.body || current.title !== evaluated.pr.title
      || current.base.sha !== evaluated.pr.base.sha || JSON.stringify(current.labels) !== JSON.stringify(evaluated.pr.labels)) {
      verdict = { ...result, state: PENDING, why: "review evidence changed during evaluation" };
    } else if (admission.state !== SUCCESS || !samePr(now, current) || !samePr(current, evaluated.pr)
      || !sameStack(admission.stack, result.stack ?? null)) {
      verdict = { ...result, state: admission.state === FAILURE ? FAILURE : PENDING, why: admission.why ?? "stack membership or base changed during evaluation" };
    }
  }
  return { ...verdict, snapshots: [{ pr: evaluated.pr, reviewEvidence: evaluated.reviewEvidence }] };
}

const EVALUATIONS = 3;
async function evaluatePrAndPost(number, expectedHead, reserveAfterInvalidation = false, bulkGroups) {
  const current = await gh.get(`/pulls/${number}`);
  if (!ready(current)) {
    await voidApproval(current, bulkGroups?.get(current.head.sha));
    return { head: current.head.sha, state: PENDING, unchanged: false };
  }
  let verdict;
  for (let i = 1; ; i++) {
    // Read before any evidence: a release after this read is not covered, however late the status is written.
    const release = await readRelease(number);
    if (release !== NEVER_RELEASED) await voidReleasedApprovals(current, release);
    if (reserveAfterInvalidation) await admit();
    verdict = await evaluateOnce(number, expectedHead);
    if (!verdict) {
      const latest = await gh.get(`/pulls/${number}`);
      if (!ready(latest)) await voidApproval(latest, bulkGroups?.get(latest.head.sha));
      return;
    }
    if (verdict.state !== SUCCESS) { verdict = { ...verdict, release }; break; }
    const latest = release && await readRelease(number, { retry: false });
    if (latest && latest === release) { verdict = { ...verdict, release, snapshots: verdict.snapshots.map((snapshot) => ({ ...snapshot, release })) }; break; }
    const why = latest ? "PR released during the evaluation" : "release history unreadable";
    log({ pr: number, evaluation: i, why });
    if (latest && i < EVALUATIONS) continue;
    invalidateEvidence?.();
    verdict = { ...verdict, state: PENDING, why };
    break;
  }
  const published = await post(verdict.head, { pr: number, ...verdict });
  return { head: verdict.head, ...published, release: verdict.release, autoCarried: verdict.autoCarried };
}

// The train fast path reads scope and job evidence without fetching check runs or Mac covers.
async function readQueueCommit(sha, macExempt, requireProducerJobs) {
  const nativeSmokeOnly = queueMac === TRAIN && macExempt && !requireProducerJobs;
  const [listing, combined, queueCheckRuns] = await Promise.all([
    gh.pages(`/actions/runs?head_sha=${sha}`, "workflow_runs", 500),
    gh.get(`/commits/${sha}/status`),
    nativeSmokeOnly ? [] : gh.all(`/commits/${sha}/check-runs`, "check_runs", 1000),
  ]);
  if (!Array.isArray(combined?.statuses)) throw new Error("queue status evidence unreadable");
  if (!listing.complete) throw new Error("queue run list incomplete");
  const queueRuns = listing.items;
  const exact = nativeSmokeOnly || requireProducerJobs;
  const scope = (run) => run.head_sha === sha && queueRunScope(repo)(run);
  const selected = exact ? latestRuns(queueRuns, scope, { keepCancelled: true }) : await selectRuns(queueRuns, scope, classifyCancellation);
  const desktop = selected.find((r) => String(r.path).split("@")[0] === DESKTOP_WORKFLOW);
  const evidenceRuns = nativeSmokeOnly ? selected.filter((r) => Object.hasOwn(SHARED_SCOPE_OUTPUTS, r.path)) : selected;
  await readQueueJobs(evidenceRuns, { queueMac, runJobs: (r) => gh.runJobs(r, 500, { confirmAttempt: exact }),
    rethrow: (err) => err instanceof RateLimitError,
    log: (r, err) => log({ run: r.id, jobs: `unreadable: ${String(err).slice(0, 120)}` }) });
  const desktopJobs = desktop?.jobs ?? null;
  await readHostedRetries(nativeSmokeOnly ? selected.filter((run) => run === smokeRun(selected)) : selected);
  const layout = queueFamilyRuns(selected);
  if (queueMac === TRAIN && !layout.problem) {
    const decisions = sharedQueueScope(layout.runs, sha)?.decisions;
    const workflow = ".github/workflows/macos-distribution.yml";
    if (decisions?.get(`${DESKTOP_WORKFLOW}:train`) === false && decisions.get(`${workflow}:run`) === true) {
      const distribution = layout.runs.find((run) => run.path === workflow);
      if (macCovered(distribution?.jobs)) {
        // The smoke and producer checks project the original CI run into families again.
        const source = selected.find((run) => run.id === distribution.id);
        distribution.macCover = await readMacCover(sha, distribution, workflow);
        source.macCover = distribution.macCover;
      }
    }
  }
  if (nativeSmokeOnly) return { queueRuns: layout.problem ? selected : layout.runs, scopeRuns: selected, queueStatuses: combined.statuses };
  const familyRuns = !layout.problem && layout.runs.some((r) => r.sharedFamily) ? layout.runs : queueRuns;
  const desktopFamily = familyRuns.find((r) => r.sharedFamily && r.path === DESKTOP_WORKFLOW) ?? desktop;
  const familyDesktopJobs = desktopFamily?.jobs ?? desktopJobs;
  const guiCover = familyDesktopJobs && queueMac !== TRAIN ? await readGuiCover(sha, familyDesktopJobs) : null;
  if (queueMac !== TRAIN) await readMacCovers(sha, familyRuns);
  // Legacy covers are attached to the family views, not the original shared CI run.
  const scopeRuns = queueMac === TRAIN ? selected : layout.runs;
  return { queueRuns: familyRuns, scopeRuns: requireProducerJobs ? scopeRuns : undefined, queueStatuses: combined.statuses ?? [], queueCheckRuns, desktopJobs: familyDesktopJobs, guiCover, desktopRunId: desktopFamily?.id ?? null };
}

const QUEUE_BRANCH = "gh-readonly-queue/main/";
const queueRefs = () => gh.all(`/git/matching-refs/heads/${QUEUE_BRANCH}`);

// Queue commits whose history contains sha (the groups stacked on it).
async function laterQueueCommits(sha) {
  const refs = await queueRefs();
  const out = [];
  for (const r of refs) {
    const s = r.object?.sha;
    if (s && s !== sha && G.ensure(cwd, s) && G.isAncestor(cwd, sha, s)) out.push(s);
  }
  return out;
}

// D489: one queue commit's visual report, if its run recorded one.
async function readQueueVisual(sha, queueRuns) {
  const visual = await readVisual(queueRuns, queueRunScope(repo));
  log({ queueCommit: sha, queueBase: queueBase(visual.run ?? queueRuns.filter(queueRunScope(repo))[0]) });
  return { visual };
}

// #2312: an earlier entry's cockpit jobs can be part of its ci.yml run (queue-mac.mjs memberVisualRuns).
async function memberRuns(sha, runs) {
  const latest = latestRuns(runs, (run) => run.head_sha === sha && queueRunScope(repo)(run));
  try {
    return await memberVisualRuns(runs, { latest, workflow: VISUAL_WORKFLOW, runJobs: (run) => gh.runJobs(run) });
  } catch (e) {
    if (e instanceof RateLimitError) throw e;
    // Without the job list the shared layout stays unseen, so its cockpit evidence is missing, never green.
    return log({ group: sha, member: `ci jobs unreadable: ${String(e).slice(0, 120)}` }), runs;
  }
}

// macrevb-1445-2: overlapping evaluations of one group commit (rules.mjs postSettled) re-read after writing. group-pass.mjs settleStack
// keeps that contract for a stack of commits: the first pass shares one read set, every settling round reads everything again.
// The groups this run evaluated completely, with the state it published, so a drain serves each of them once. A serving that
// its limits cut short does not count, and neither does a result whose evidence moved.
const refreshed = new Map();
async function evaluateStack(shas, onGroupStart) {
  const last = await settleStack(shas, (sha, reads) => groupResult(sha, reads), async (sha, r) => { Object.assign(r, await post(sha, r)); }, undefined,
    (pass, stats) => log({ groupReads: pass, loads: stats.loads, reused: stats.reused }),
    (sha) => log({ groupRecheck: sha, why: "green on a reused read: evaluated again on its own reads (macrevb-1510-1)" }), onGroupStart);
  if (!serving || serving.complete) for (const sha of shas) if (sha !== unconfirmed && !last.get(sha)?.moved) refreshed.set(sha, last.get(sha)?.state);
}
const evaluateGroupAndPost = (groupSha) => evaluateStack([groupSha]);

// A group's status carries the legs of every earlier entry below it (evaluateGroup members), so when one entry's run
// finishes (or its retry window expires), the queue commits built on top of it are re-evaluated too; otherwise a head that
// finished first would stay pending.
// completion: the wake says only that a workflow ended, so the groups that wait for another required one are left out.
async function refreshGroupAndLater(groupSha, { completion = false } = {}) {
  let later;
  try {
    later = await laterQueueCommits(groupSha);
  } catch (e) {
    if (e instanceof RateLimitError) throw e;
    log({ group: groupSha, laterGroups: `unreadable: ${String(e).slice(0, 120)}` });
    // Refresh the known commit, but report the failed stack read so the workflow can be retried.
    await evaluateGroupAndPost(groupSha);
    throw e;
  }
  if (completion) later = await withoutWaiting(later);
  await evaluateStack([groupSha, ...later].filter((sha) => !refreshed.has(sha)));
}

// #2425: only a commit without a success or failure can wait for another required workflow to finish.
// #2925: a completion can wake the gate before the list shows it. Check that run first, even if
// another required run is still open. Keep confirmed completions for the evaluation's own list.
const waitingCommits = new Set();
let completionRun;
async function waitsForRequired(sha, scope) {
  if (waitingCommits.has(sha)) return true;
  try {
    // The same requests as headGroupWaits and the evaluation of a PR head make, so a repeated one is free (github.mjs etags).
    const { items, complete } = await gh.pages(`/actions/runs?head_sha=${sha}${scope === groupRuns ? "&event=merge_group" : ""}`, "workflow_runs", 500);
    if (!complete) return false;
    const applies = scope(repo, sha);
    let runs = items, open;
    if (completionRun?.head_sha === sha) {
      // Only reorder the latest runs. An older wake must not displace a newer run of the same workflow.
      const latest = latestRuns(items, applies, { keepCancelled: true });
      const index = latest.findIndex((run) => run.id === completionRun.id);
      if (index > 0) runs = [latest[index], ...items.filter((run) => run.id !== completionRun.id)];
    }
    for (;;) {
      open = unfinishedRequired(runs, applies);
      if (!open) return false;
      const live = await gh.get(`/actions/runs/${open.id}`);
      if (live?.id !== open.id || live.head_sha !== sha || typeof live.status !== "string") return false;
      if (live.status !== "completed") break;
      if (!(live.run_attempt >= open.run_attempt)) return false;
      finishedRuns.set(live.id, live);
      runs = runs.map((run) => run.id === live.id ? live : run);
    }
    const { statuses } = await gh.get(`/commits/${sha}/status`);
    if (!Array.isArray(statuses) || ![undefined, PENDING].includes(gateStatus(statuses)?.state)) return false;
    waitingCommits.add(sha);
    log({ sha, skipped: `required workflow unfinished: ${open.name ?? open.path}`, run: open.id });
    return true;
  } catch (e) {
    if (e instanceof RateLimitError) throw e;
    log({ sha, unfinishedLookup: String(e).slice(0, 160) });
    return false;
  }
}
async function withoutWaiting(shas) {
  const out = [];
  for (const sha of shas) if (refreshed.has(sha) || !await waitsForRequired(sha, groupRuns)) out.push(sha);
  return out;
}

// The group at the head of the merge queue: the one built on main itself. Main's first parents are read locally, so a ref
// whose commit was never fetched costs nothing.
function headGroup(refs) {
  refreshMain();
  const onMain = new Map(G.git(cwd, ["rev-list", "--first-parent", "-n", "2000", MAIN]).trim().split("\n").map((sha, i) => [sha, i]));
  return refs.map((ref) => ({ sha: ref?.object?.sha, base: queueBase({ head_branch: String(ref?.ref).replace(/^refs\/heads\//, "") }) }))
    .filter(({ sha, base }) => SHA.test(sha ?? "") && !onMain.has(sha) && onMain.has(base))
    .sort((a, b) => onMain.get(a.base) - onMain.get(b.base))[0]?.sha;
}

// Whether the group's CI finished after the run that wrote its status had started: that run may have read older results.
// This does not ask for the group's wakes, which GitHub rejects beyond 100 pending publisher jobs. A lookup that fails
// proves nothing, so the group is then evaluated.
async function headGroupWaits(sha) {
  try {
    const gate = gateStatus((await gh.get(`/commits/${sha}/status`))?.statuses);
    const runId = /\/actions\/runs\/(\d+)(?:#|$)/.exec(gate?.target_url ?? "")?.[1];
    if (!runId || /^evaluation limit reached|evidence changed (?:before|during) publication/.test(gate.description ?? "")) return true;
    const [jobs, runs] = await Promise.all([
      gh.runJobs({ id: runId }, 100),
      gh.all(`/actions/runs?head_sha=${sha}&event=merge_group`, "workflow_runs", 500),
    ]);
    // A schedule has two gate jobs and the status does not say which one wrote it: take the earlier start. A rerun keeps
    // the run id, so the status itself must be as new.
    const gates = jobs.filter((job) => /^gates(?: \(|$)/.test(job.name));
    const read = Math.min(Date.parse(gate.created_at), ...gates.map((job) => Date.parse(job.started_at)));
    return !runs.every((run) => run.status !== "completed" || Date.parse(run.updated_at) <= read);
  } catch (e) {
    log({ group: sha, headGroupLookup: String(e).slice(0, 160) });
    return true;
  }
}

// #2652: the publisher queue is first in, first out, so the wakes of a merge group wait behind every run queued before them.
// Each run therefore also evaluates the head group, whose merge the whole queue waits for: a PR batch or a drain before its own
// work, a run for one head or group after it. So the head group waits behind at most one batch, the one in progress when its CI
// finishes. Wakes of departed groups end at once and do not serve; a recovery and a scheduled sweep evaluate
// the queue themselves. This only adds an evaluation: every wake keeps its place and its own work. It never takes the run's
// own work away: it serves one group, within fixed limits (budget.mjs SERVE_LIMITS), only while the shared budget covers both,
// and an error or a limit only ends the serving.
const evaluatedGroups = new Set();
// Tests shorten the time limits; they can never grow.
const serveScale = Math.min(1, Number(env.GATE_SERVE_MS) / SERVE_LIMITS.ms || 1);
const serveLimits = Object.fromEntries(Object.entries(SERVE_LIMITS).map(([k, v]) => [k, /ms$/i.test(k) ? Math.ceil(v * serveScale) : v]));
// waiting: the groups that a drain evaluates itself. If the head group is one of them, it is returned instead.
async function serveHeadGroup(waiting = new Set()) {
  const skipped = (why) => log({ warning: "head group serving stopped", why: String(why).slice(0, 200) });
  if (process.uptime() * 1000 > SERVE_START_MS) return skipped("too late in this step");
  const limit = serving = serveBudget(serveLimits);
  const own = gh;
  // Its own client: job reads that this evaluation leaves unconfirmed must not count against the run's own work.
  gh = client({ ...githubOptions, guard: limit });
  G.limitTime(limit.gitTimeout);
  try {
    const refs = await completeList(gh, `/git/matching-refs/heads/${QUEUE_BRANCH}`);
    if (!refs.length) return;
    const sha = headGroup(refs);
    if (waiting.has(sha)) return sha;
    const budget = await gh.rateLimit();
    if (!(budget?.remaining >= SERVE_MIN_REMAINING)) return skipped(`${budget?.remaining ?? "unknown"} requests left, ${SERVE_MIN_REMAINING} needed`);
    if (!sha || evaluatedGroups.has(sha) || !await headGroupWaits(sha) || await waitsForRequired(sha, groupRuns)) return;
    log({ headGroup: sha });
    recordRun = sha;
    await evaluateStack([sha]);
    // The evaluator reads some refusals as missing evidence, so they need not end in an error.
    if (limit.refused) skipped("limit reached while settling");
  } catch (e) { skipped(e); }
  finally {
    await limit.close();
    G.limitTime(null);
    for (const key of Object.keys(own.stats)) own.stats[key] += gh.stats[key];
    gh = own;
    serving = recordRun = null;
    log({ headGroupRequests: limit.used });
  }
}

// A status write during serving that never got an answer may have left a green that nobody confirmed. If the run's own work
// has not evaluated that group since, the group is set to pending here, in a fresh allowance of the same size; the text makes
// the next run evaluate it again (headGroupWaits). If this fails too, the run fails and hands the group on as a wake.
async function withdrawUnconfirmed() {
  if (!unconfirmed) return;
  const sha = unconfirmed;
  serving = serveBudget(serveLimits);
  try {
    await writeStatus(sha, { state: PENDING, context: CONTEXT, description: "PR eligibility, release or review evidence changed during publication", target_url: runUrl });
    log({ headGroup: sha, unconfirmedWrite: "withdrawn after the run's own work" });
  } finally { serving = null; }
}

// Match the exact PR head as the second parent of a queue step. Walk the first-parent
// chain so a stacked head is found even after the lower step's queue ref disappears.
const unknownGroups = new Set();
function requireGroupRecovery() {
  if (!unknownGroups.size) return;
  wake.push({ recovery: recoveryOrder(unknownGroups) });
  throw new Error("queue membership could not be established; independent recovery required");
}

async function groupsByHead(onlyHead) {
  const matches = new Map(), visited = new Set();
  for (const ref of await completeList(gh, `/git/matching-refs/heads/${QUEUE_BRANCH}`)) {
    const sha = ref.object?.sha;
    if (!SHA.test(sha ?? "")) throw new Error("live queue ref has no commit");
    if (visited.has(sha)) continue;
    visited.add(sha);
    if (!G.ensure(cwd, sha)) {
      // Recover this group independently, without attributing it to the PR.
      unknownGroups.add(sha);
      continue;
    }
    try {
      let step = sha;
      for (let depth = 0; depth < QUEUE_WALK_LIMIT && !G.isAncestor(cwd, step, MAIN); depth++) {
        const parents = G.parents(cwd, step);
        if (parents.length !== 2) break;
        const head = parents[1];
        if (!onlyHead || head === onlyHead) {
          if (!matches.has(head)) matches.set(head, new Map());
          if (!matches.get(head).has(sha)) matches.get(head).set(sha, depth);
          if (onlyHead) break;
        }
        step = parents[0];
      }
    } catch {
      unknownGroups.add(sha);
    }
  }
  for (const [head, groups] of matches) {
    matches.set(head, [...groups.keys()].sort((a, b) => groups.get(a) - groups.get(b)));
  }
  return matches;
}

async function groupsForPrHead(head) {
  return (await groupsByHead(head)).get(head) ?? [];
}

async function refreshGroupsForPrHead(head, { completion = false } = {}) {
  const groups = (await groupsForPrHead(head)).filter((sha) => !refreshed.has(sha));
  await evaluateStack(completion ? await withoutWaiting(groups) : groups);
  requireGroupRecovery();
}

// The PR is not approved, but a group with it that this run evaluated before is: the approval was withdrawn in between.
async function refreshGreenGroups(head) {
  if (![...refreshed.values()].includes(SUCCESS)) return;
  const green = (await groupsForPrHead(head)).filter((sha) => refreshed.get(sha) === SUCCESS);
  for (const sha of green) refreshed.delete(sha);
  if (green.length) await evaluateStack(green);
}

async function voidHeadAndGroups(pr, why, previousGate, scanned = []) {
  // Use the current head and every live queue commit that merged it.
  let failure;
  try { await post(pr.head.sha, { state: PENDING, why, previousGate }); }
  catch (e) { failure = e; }
  const groups = new Set(await groupsForPrHead(pr.head.sha));
  // A live ref can disappear between the full pass's scan and this withdrawal.
  const missing = scanned.filter((sha) => !groups.has(sha));
  if (missing.length) refreshMain();
  for (const sha of missing) {
    if (!G.isAncestor(cwd, sha, MAIN)) groups.add(sha);
  }
  for (const sha of groups) {
    refreshed.delete(sha);
    try { await post(sha, { state: PENDING, why }); }
    catch (e) { failure ??= e; }
  }
  requireGroupRecovery();
  if (failure) throw failure;
}

// A previous invalidation may have written the head and failed before reaching
// its groups. Check each proven group's member release independently of the head.
async function voidReleasedApprovals(pr, release) {
  let failure;
  try {
    const active = await gh.get(`/commits/${pr.head.sha}/status`);
    if (!Array.isArray(active?.statuses)) throw new Error("PR status evidence unreadable");
    const previousGate = gateStatus(active.statuses);
    if (previousGate?.state === SUCCESS && !gateCovers(previousGate, release)) {
      await post(pr.head.sha, { state: PENDING, why: "fresh evaluation required after PR release", previousGate });
      invalidateEvidence?.();
    }
  } catch (e) { failure = e; }
  for (const sha of await groupsForPrHead(pr.head.sha)) {
    try {
      const combined = await gh.get(`/commits/${sha}/status`);
      if (!Array.isArray(combined?.statuses)) throw new Error("group status evidence unreadable");
      const gate = gateStatus(combined.statuses);
      const marker = String(gate?.target_url ?? "").split("#release-")[1]?.split(".");
      if (gate?.state === SUCCESS && (!release || !marker?.includes(`${pr.number}-${release}`))) {
        refreshed.delete(sha);
        await post(sha, { state: PENDING, why: "fresh evaluation required after member release", previousGate: gate });
      }
    } catch (e) { failure ??= e; }
  }
  requireGroupRecovery();
  if (failure) throw failure;
}

async function voidApproval(pr, scanned) {
  invalidateEvidence?.();
  if (pr.merged_at) refreshMain(); // Groups built on its merge are not about it any more.
  try {
    await voidHeadAndGroups(pr, `#${pr.number} is draft, held, overlapping or closed`, undefined, pr.merged_at ? undefined : scanned);
  } finally {
    if (!dryRun) {
      const current = await batchGh.get(`/pulls/${pr.number}`);
      if (!ready(current) && current.auto_merge) await issuesGh.graphql(
        "mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { pullRequest { number } } }",
        { id: current.node_id });
    }
  }
}

// The group commit's result to post, or null when there is nothing to post. reads: this pass's read set (group-pass.mjs).
// D576 (Astra 02:24Z): a green result only on job lists of attempts their runs still name; otherwise evaluated again on a
// fresh read set (group-pass.mjs greenOnCurrentAttempts).
async function groupResult(groupSha, reads) {
  evaluatedGroups.add(groupSha);
  serving?.evaluate();
  const result = await greenOnCurrentAttempts(gh.confirmJobAttempts,
    (fresh) => groupResultOnce(groupSha, fresh ? passReads() : reads), attemptsMoved({ group: groupSha }));
  if (!result) return null;
  const { steps, ...verdict } = result;
  if (verdict.state === SUCCESS) {
    const current = await Promise.all(steps.map((s) => gh.get(`/pulls/${s.pr}`)));
    const changed = current.find((pr, i) => !ready(pr) || !sameEvidencePr(pr, steps[i].snapshot));
    if (changed) return { ...verdict, state: PENDING, why: `#${changed.number} readiness, head or base changed during evaluation` };
    let latestOpen;
    const pulls = () => (latestOpen ??= openPulls(gh));
    const admissions = await Promise.all(current.map((pr) => readAdmission(pr, pulls)));
    const moved = admissions.findIndex((a, i) => a.state !== SUCCESS || !sameStack(a.stack, steps[i].prResult.stack ?? null));
    if (moved >= 0) {
      const a = admissions[moved];
      return { ...verdict, state: a.state === FAILURE ? FAILURE : PENDING, why: `#${current[moved].number}: ${a.why ?? "stack membership changed during evaluation"}` };
    }
    if (admissions.some((a) => a.stack)) {
      try {
        const refs = await completeList(gh, `/git/matching-refs/heads/${QUEUE_BRANCH}`);
        if (!refs.some((r) => r.ref?.startsWith(`refs/heads/${QUEUE_BRANCH}`) && r.object?.sha === groupSha)) {
          return { ...verdict, state: PENDING, why: "native stack group is no longer in the merge queue" };
        }
      } catch (e) {
        if (e instanceof RateLimitError) throw e;
        return { ...verdict, state: PENDING, why: "native stack queue membership could not be established" };
      }
    }
  }
  return steps ? { ...verdict, release: groupRelease(steps), snapshots: steps.map((s) => ({ pr: s.snapshot, release: s.release, reviewEvidence: s.reviewEvidence })) } : verdict;
}
async function groupResultOnce(groupSha, reads) {
  refreshMain();
  if (!G.ensure(cwd, groupSha)) return { state: FAILURE, why: "group commit not found" };
  if (G.isAncestor(cwd, groupSha, MAIN)) return log({ group: groupSha, skipped: "already on main" }), null;
  const steps = [];
  let open;
  const readOpen = () => (open ??= reads.once("open-pulls", () => openPulls(gh)));
  let c = groupSha;
  for (let i = 0; i < QUEUE_WALK_LIMIT && !G.isAncestor(cwd, c, MAIN); i++) {
    const p = G.parents(cwd, c);
    if (p.length !== 2) return { state: FAILURE, why: `${c.slice(0, 8)} is not a merge-queue merge` };
    let mergeProof = G.verifyCleanMerge(cwd, c);
    // The queue's merge commits are made and signed by GitHub; anything else is not the queue's merge.
    const meta = await gh.get(`/commits/${c}`);
    if (mergeProof.ok && !meta.commit?.verification?.verified) mergeProof = { ok: false, why: "group commit is not GitHub-signed" };
    let associated;
    try { associated = await reads.once(pullsKey(p[1]), () => completeList(gh, `/commits/${p[1]}/pulls`)); }
    catch (e) {
      if (e instanceof RateLimitError) throw e;
      return { state: PENDING, why: `PR membership of queue parent ${p[1].slice(0, 8)} could not be established` };
    }
    const pulls = associated.filter((x) => x?.state === "open" && x.head?.sha === p[1]);
    if (pulls.length !== 1) return { state: PENDING, why: `no single open PR has head ${p[1].slice(0, 8)}` };
    // The groups stacked on one another read the same PRs: one reading per PR and exact head in this pass.
    const parent = env.DESIGN_SOURCE_CHECK === "off" ? undefined : p[0];
    const { result, pr, release, reviewEvidence } = await reads.once(prKey(pulls[0].number, p[1], parent), async () => {
      const release = await readRelease(pulls[0].number);
      return { ...await prResult(pulls[0].number, { strictGui: true, expectedHead: p[1], pulls: readOpen, parent }), release };
    });
    if (pr.head.sha !== p[1]) return { state: PENDING, why: `#${pr.number} head moved` };
    if (!result) return { state: PENDING, why: `#${pr.number} is draft, held or closed` };
    if (result.unreadPatch) return { state: PENDING, why: `#${pr.number}: ${result.why}` };
    steps.unshift({ pr: pulls[0].number, prResult: result, mergeProof, sha: c, snapshot: pr, release, reviewEvidence });
    c = p[0];
  }
  if (!G.isAncestor(cwd, c, MAIN)) return { state: FAILURE, why: `group does not start on main within ${QUEUE_WALK_LIMIT} PRs` };
  const macExempt = steps.every(({ prResult }) => prResult.hostedExempt === true);
  const diff = G.git(cwd, ["diff", "--no-renames", "--name-only", "-z", c, groupSha], { allowFail: true });
  if (diff === null) return { state: PENDING, why: "queue diff unavailable for producer scope validation" };
  const requireProducerJobs = touchesProducerScope(diff.split("\0"));
  // The native smoke follows this candidate's own diff, against the queue entry below it.
  const ownDiff = requireProducerJobs ? G.git(cwd, ["diff", "--no-renames", "--name-only", "-z", G.parents(cwd, groupSha)[0], groupSha], { allowFail: true }) : "";
  const { scopeRuns, ...own } = await readQueueCommit(groupSha, macExempt, requireProducerJobs);
  const producer = requireProducerJobs ? producerJobsState(scopeRuns, groupSha, {
    allowSmokeRetry: queueMac === TRAIN && macExempt, candidatePaths: ownDiff?.split("\0") ?? null,
    hasMacCover: verifiedMacCover(groupSha, repo),
  }) : null;
  const visual = await readQueueVisual(groupSha, own.queueRuns);
  // Earlier entries report their own required CI and Mac results. Re-read only
  // their visual evidence: a comparison for this group cannot show their changes.
  const members = await Promise.all(steps.slice(0, -1).map((step) => reads.once(queueKey(step.sha), async () => {
    const runs = await memberRuns(step.sha, await gh.all(`/actions/runs?head_sha=${step.sha}`, "workflow_runs", 500));
    return { pr: step.pr, sha: step.sha, ...(await readQueueVisual(step.sha, runs)) };
  })));
  const mac = queueMac === TRAIN && macExempt ? queueNativeSmoke({ queueRuns: scopeRuns, queueStatuses: own.queueStatuses, groupSha, repo }) : null;
  const result = evaluateGroup({ steps, ...own, ...visual, groupSha, repo, members, queueMac, mac, producer });
  return { steps, group: steps.map((s) => s.pr), queueMac, ...result, previousGate: gateStatus(own.queueStatuses) };
}

// Failed targeted runs retain their group SHA in Actions even when the App had
// no budget to write a status. A failed title only affects retry order.
async function failedGroupRuns() {
  const since = new Date(Date.now() - 3_600_000 - SWEEP_TICK_MS).toISOString();
  const { items } = await issuesGh.pages(`/actions/workflows/merge-gates.yml/runs?branch=main&status=failure&created=>=${since}`, "workflow_runs", 1000);
  return items.map((r) => /^merge-gates group ([0-9a-f]{40})(?: gh-readonly-queue\/\S+)?(?: \(wake \d\))?$/.exec(r.display_title)?.[1]).filter(Boolean);
}

// #2425: every gate run that a spent budget stopped asks for a recovery after the reset, and all of them are dispatched in the
// same second (eight on 2026-12-23), before one can see another in the run list. The publishers run one after the other, so here
// the first successful one is known: it began after the reset and swept every live group, so it answers for the others with the
// same reset. One that also hands on the PR batch answers for one that does not. Whatever cannot be read is swept.
async function recoveryAnswered(reset, withBatch) {
  if (!Number.isFinite(Date.parse(reset))) return false;
  try {
    const { workflow_runs: runs } = await issuesGh.get(`/actions/workflows/merge-gates.yml/runs?branch=main&event=workflow_dispatch&status=success&created=${encodeURIComponent(`>=${reset}`)}&per_page=100`);
    const title = `merge-gates recovery ${reset}`, batch = `${title} with PR batch`;
    const by = runs.find((run) => run.conclusion === "success" && String(run.id) !== env.GITHUB_RUN_ID && (run.display_title === batch || !withBatch && run.display_title === title));
    if (by) log({ sweep: "skipped", why: `recovery already done by run ${by.id}` });
    return Boolean(by);
  } catch (e) {
    log({ warning: "earlier recoveries unreadable", why: String(e).slice(0, 160) });
    return false;
  }
}

async function sweepQueue(recovery, preferred, retryPr = []) {
  // An explicit wake covers the live queue. Ordinary catch-up stays bounded,
  // including on a fresh runner with no cache.
  const budget = await gh.rateLimit().catch((error) => {
    if (error instanceof RateLimitError) throw error;
    return null;
  });
  if (!Number.isFinite(budget?.remaining)) {
    if (recovery) throw new Error("queue recovery: request budget unreadable");
    return log({ sweep: "skipped", why: "request budget unreadable" });
  }
  if (budget.remaining < SWEEP_MIN_REMAINING) {
    throw new RateLimitError(`only ${budget.remaining} requests left for the queue sweep`,
      Number.isFinite(budget.reset) ? new Date(budget.reset * 1000).toISOString() : null);
  }
  const { items: refs, complete } = await gh.pages(`/git/matching-refs/heads/${QUEUE_BRANCH}`, undefined, 3000);
  if (!complete || refs.some((ref) => !SHA.test(ref?.object?.sha ?? ""))) throw new Error("queue sweep: incomplete or invalid queue refs");
  // The catch-up takes the head group along, in the same target set (#2652). A recovery covers every group in its own order.
  let head;
  if (!recovery && refs.length) {
    try { head = headGroup(refs); } catch (e) { log({ warning: "head group not known", why: String(e).slice(0, 160) }); }
  }
  const live = sweepTargets(refs, recovery ? refs.length : 3, recovery ? 0 : Math.floor(Date.now() / SWEEP_TICK_MS), head);
  const failed = recovery === "start" && live.length ? await failedGroupRuns().catch(() => {
    log({ warning: "failed group runs unreadable; sweeping all live groups" });
    return [];
  }) : [];
  const deferred = recovery && recovery !== "start" ? recovery.split(".") : [preferred, ...failed];
  const targets = [...new Set([...deferred, ...live])].filter((sha) => live.includes(sha));
  log({ sweep: "queue", heads: refs.length, targets, recovery: Boolean(recovery) });
  const retryOrder = new Set(targets);
  const saveOrder = () => { wake = [{ recovery: recoveryOrder(retryOrder) }, ...retryPr]; };
  saveOrder();
  if (targets.length) await evaluateStack(targets, (sha) => {
    // Carry the unvisited prefix forward in the failure annotation.
    retryOrder.delete(sha);
    retryOrder.add(sha);
    saveOrder();
  });
}

// Ordinary (event) evaluations keep EVENT_RESERVE requests of the shared hourly budget free for the sweep: below it they
// stop with the named rate-limit notice instead of spending the recovery headroom (GET /rate_limit is free).
async function admit() {
  const b = await batchGh.rateLimit().catch(() => null);
  if (b && b.remaining < EVENT_RESERVE) throw new RateLimitError(`only ${b.remaining} requests left of the shared budget (reserve ${EVENT_RESERVE} kept for the queue sweep)`, new Date(b.reset * 1000).toISOString());
}

// Whether GitHub's merge queue itself no longer holds this group commit: the second sign beside a missing queue ref, which
// can be absent for a moment. An unreadable list proves nothing. pr: null when the wake does not name it.
async function leftQueue(groupSha, pr) {
  try {
    return notQueued(await readQueue(gh, repo), groupSha, pr);
  } catch (e) {
    if (e instanceof RateLimitError) throw e;
    log({ group: groupSha, warning: "merge queue not read", why: String(e).slice(0, 160) });
    return false;
  }
}

const SHA = /^[0-9a-f]{40}$/;
let wake = [], wakeHops = 0, failure;

// PR CI can release a group waiting on that exact member, including CI dispatched on a PR branch.
function queueHeadOfRun(wr) {
  if (wr?.status !== "completed" || wr.head_repository?.full_name !== repo || !SHA.test(wr.head_sha ?? "")) return null;
  const path = String(wr.path ?? "").split("@")[0];
  if (!RETRY_WORKFLOWS.includes(path)) return null;
  if (wr.event === "pull_request" || wr.event === "pull_request_review") return wr.head_sha;
  if (wr.event === "workflow_dispatch" && !(path === DESKTOP_WORKFLOW && PR_GUI_TITLE.test(wr.display_title ?? "")) &&
    wr.head_branch && wr.head_branch !== "main" && !wr.head_branch.startsWith(QUEUE_BRANCH)) return wr.head_sha;
  return null;
}

const PROBE_PATH = ".github/workflows/merge-gates-probe.yml";
// Remember the first error and go on with the other subjects. A rate limit ends the run.
function record(e) {
  if (e instanceof RateLimitError) throw e;
  failure ??= e;
  console.error(String(e?.stack || e));
}

const evaluationsFile = env.GATE_PR_EVALUATIONS_FILE;
function readEvaluations() {
  if (!evaluationsFile) return undefined;
  try { return JSON.parse(readFileSync(evaluationsFile, "utf8")); }
  catch (e) { if (e.code !== "ENOENT") log({ warning: "PR evaluation times could not be read" }); }
}

// One wake of a merge group. Returns "left" for a group that is gone, "missing" if its queue ref is missing without proof of that.
async function evaluateGroupWake(groupSha, { created = false, pr = null, completion = false } = {}) {
  // A merged or dequeued group has no queue ref left: end here instead of evaluating it and every group after it.
  // An unreadable or incomplete list proves nothing, and a ref can be absent for a moment, so a second sign is needed: the
  // commit is on main, or the merge queue no longer holds it. Without one the gate stays as it is, and the next run
  // evaluates the group from its queue ref (serveHeadGroup, sweepQueue). The creation probe can beat both listings, so
  // that wake ends only for a commit on main and evaluates otherwise.
  const queued = await completeList(gh, `/git/matching-refs/heads/${QUEUE_BRANCH}`).catch((e) => {
    if (e instanceof RateLimitError) throw e;
    return null;
  });
  const merged = () => { refreshMain(); return G.ensure(cwd, groupSha) && G.isAncestor(cwd, groupSha, MAIN); };
  if (queued && !queued.some((ref) => ref.object?.sha === groupSha)) {
    if (merged() || (!created && await leftQueue(groupSha, pr))) {
      log({ group: groupSha, skipped: "no longer in the merge queue" });
      return "left";
    }
    if (!created) {
      log({ group: groupSha, skipped: "queue ref missing, but not known to have left the merge queue: left to the next run" });
      return "missing";
    }
  }
  if (completion && await waitsForRequired(groupSha, groupRuns)) return;
  await refreshGroupAndLater(groupSha, { completion });
}

// #2526: the approval of a design-touching head stands on the designer's comments as they are now. A wake that a newer one
// replaced leaves only the PR number, so every pull request a drain serves is read, not only the one a comment named. Its
// head and every live group with it lose their success before anything is evaluated.
async function voidUnapprovedDesign(number) {
  const pr = await gh.get(`/pulls/${number}`);
  if (!ready(pr)) return;
  const comparison = await comparisonAtPrHead(pr).catch((e) => { if (e instanceof RateLimitError) throw e; return null; });
  const files = comparison?.files;
  if (!designTouch(files, conf).touching) return;
  const comments = await gh.pages(`/issues/${number}/comments`, null, 3000);
  if (comments.complete) {
    const source = env.DESIGN_SOURCE_CHECK === "on" && files ? await currentDesign(pr, files, comments.items) : {};
    if (!source.problem && designVerdict(feed(comments.items, []), pr.head.sha, source.digest) === "pass") return;
  }
  const combined = await gh.get(`/commits/${pr.head.sha}/status`);
  if (!Array.isArray(combined?.statuses)) throw new Error("PR status evidence unreadable");
  const gate = gateStatus(combined.statuses);
  if (gate?.state === SUCCESS || (await groupsForPrHead(pr.head.sha)).length) await voidHeadAndGroups(pr, "designer evidence changed; re-evaluation required", gate);
}

// #3267: after everything else, a drain evaluates one PR whose wake may be lost: ready, its checks finished, its gate pending
// (waiting.mjs lostPending). It is the evaluation that a wake of this PR would get. Like the head group's serving it takes nothing
// from the run's own work: it starts only within the drain's time and while the budget covers later work, and an error only ends it.
async function servePending(subjects, pulls, picks, name, seen) {
  const stopped = (why) => log({ warning: "pending PR not evaluated", why: String(why).slice(0, 200) });
  try {
    const candidates = pendingPulls(pulls, subjects, picks);
    if (!candidates.length) return;
    const budget = await gh.rateLimit();
    if (!(budget?.remaining >= SERVE_MIN_REMAINING)) return stopped(`${budget?.remaining ?? "unknown"} requests left, ${SERVE_MIN_REMAINING} needed`);
    const before = gh.stats.requests, pick = await lostPending(gh, repo, candidates, picks);
    if (!pick) return;
    // Noted before the evaluation, so one that fails gives way to the others too.
    picks.set(pick.head, Date.now());
    log({ pendingPr: pick.number, head: pick.head, since: new Date(pick.since).toISOString(), candidates: candidates.length });
    // A queued workflow run without a job has no check run yet.
    if (!await waitsForRequired(pick.head, headRuns)) await evaluatePrHeads(stopped, { pr: pick.number, open: pulls.open }, name, seen);
    log({ pendingPrRequests: gh.stats.requests - before });
  } catch (e) { stopped(e); }
}

// #2737: one run serves every ordinary wake that waits. The wakes were listed before any of their evidence is read here, so
// one evaluation serves all runs of a subject, and a wake that arrives later is served by a later run. First the heads whose
// success must be withdrawn, then the head group, then the rest, oldest first (#2823), then one PR whose wake may be lost (#3267).
async function drain(name, own) {
  // Tests shorten the limit; it can never grow.
  const until = Date.now() + Math.min(DRAIN_MS, Number(env.GATE_DRAIN_MS) || DRAIN_MS);
  // Below the reserve of the scheduled sweep: only this run's lifecycle event and the withdrawals that the open PRs show.
  const limited = await admit().then(() => null, (e) => e);
  const listedAt = Date.now();
  const listed = limited ? null : await waitingRuns(gh, log, listedAt).catch((e) => {
    if (e instanceof RateLimitError) throw e;
    log({ warning: "waiting wakes unreadable", why: String(e).slice(0, 160) });
    return null;
  });
  const { runs, progress } = listed ?? { runs: [], progress: { through: 0, tries: new Map(), picks: new Map() } };
  const { all, subjects } = waitingSubjects(runs, progress, own);
  const pulls = await readPulls(batchGh, repo, subjects).catch((e) => log({ warning: "open PRs unreadable", why: String(e).slice(0, 160) }) ?? null);
  const left = new Set(subjects.flatMap((subject) => subject.runs));
  const mark = (served, tries) => { for (const run of served) { setTries(progress, run, tries(run)); left.delete(run); } };
  const seen = new Set(), first = [], rest = [];
  // The green open PRs too: a success on one that is not eligible is withdrawn even if the wake that said so is lost.
  const green = pulls?.open.filter((pull) => pulls.gates.get(pull.headRefOid) === "SUCCESS") ?? [];
  for (const subject of [...subjects, ...green.map((pull) => ({ head: pull.headRefOid, runs: [], newest: -Infinity }))]) {
    const verdict = judge(pulls, subject);
    if (verdict === "idle") mark(subject.runs, () => NOTHING_TO_DO);
    else if (verdict || limited && subject.lifecycle) first.push({ ...subject, lifecycle: true });
    else if (subject.runs.length) rest.push(subject);
  }
  log({ drain: subjects.length, wakes: left.size, withdrawals: first.length, oldest: rest[0]?.at, through: progress.through, everything: all || !listed });
  // Without the list of waiting wakes (a spent budget, an unreadable list) the green open PRs stand in for it.
  if (designMode === "enforce") {
    const named = [...subjects.map((subject) => subject.pr), ...(listed ? [] : green.map((pull) => pull.number))];
    for (const number of new Set(named.filter(Boolean))) {
      try { await voidUnapprovedDesign(number); } catch (e) { record(e); }
    }
  }
  const serve = async (served, evaluate) => {
    let failed = false;
    const note = (e) => { record(e); failed = true; };
    let result;
    try { result = await evaluate(note); } catch (e) { note(e); }
    if (result !== "missing") mark(served, (run) => (failed ? triesOf(progress, run) + 1 : SERVE_TRIES));
  };
  const each = async (list) => {
    for (const [i, { runs: served, group, branch, ...subject }] of list.entries()) {
      if (i && Date.now() > until) return record(new Error(`${left.size} waiting wakes left to the next run`));
      await serve(served, async (note) => {
        if (group) return refreshed.has(group) ? undefined : evaluateGroupWake(group, { pr: queuePrOf(branch), completion: true });
        // A verdict comment or a GUI run names the PR: the groups that contain its live head rest on the same evidence. A
        // lifecycle event can withdraw the approval, so there the PR goes first.
        // A wake that names only the head is a completed workflow or a review; a review also counts when the last workflow ends.
        const completion = Boolean(subject.head) && !subject.lifecycle;
        if (!subject.lifecycle) try { await refreshGroupsForPrHead(subject.head ?? (await gh.get(`/pulls/${subject.pr}`)).head.sha, { completion }); } catch (e) { note(e); }
        if (completion && await waitsForRequired(subject.head, headRuns)) return;
        await evaluatePrHeads(note, { ...subject, open: pulls?.open }, name, seen);
      });
    }
  };
  try {
    await each(first);
    if (limited) throw limited;
    if (all || !listed) {
      // The record names no subject for some wake: evaluate every live group and every open PR.
      const before = wake;
      return await serve(rest.flatMap((subject) => subject.runs), async (note) => {
        try { await sweepQueue("start", undefined, [{ batch: true }]); wake = before; } catch (e) { note(e); }
        await evaluatePrHeads(note, { snapshot: pulls }, name, seen);
      });
    }
    const head = await serveHeadGroup(new Set(rest.map(({ group }) => group).filter(Boolean)));
    if (head) rest.unshift(...rest.splice(rest.findIndex(({ group }) => group === head), 1));
    await each(rest);
    if (Date.now() <= until) await servePending(subjects, pulls, progress.picks, name, seen);
  } finally {
    if (listed && progress.picks.size) console.log(`::notice title=${PICKS_TITLE}::${picksNotice(progress.picks, pulls)}`);
    if (listed) console.log(`::notice title=${PROGRESS_TITLE}::${progressNotice(progress, [...runs, own], [...left], listedAt)}`);
  }
}

async function fromEvent() {
  const name = env.GITHUB_EVENT_NAME;
  const ev = name === "schedule" ? {} : JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  wakeHops = wakeHop(name, ev);
  if (appUnavailable) throw new Error("gate App token unavailable; retry gate evaluation");
  if (name === "workflow_dispatch" && ev.inputs?.queue_recovery) {
    const { queue_recovery: recovery, group_sha: preferred, recover_pr: retryPr } = ev.inputs;
    if (!validRecovery(recovery)) throw new Error("invalid queue recovery order");
    const batch = String(retryPr) === "true" ? [{ batch: true }] : [];
    wake = [{ recovery }, ...batch];
    if (recovery === "start" && await recoveryAnswered(ev.inputs.queue_reset, batch.length > 0)) { wake = []; return; }
    await sweepQueue(recovery, preferred, batch);
    wake = [];
    // The wake dispatches this batch into the publisher slot.
    if (batch.length) console.log(`::notice title=merge-gates PR handoff::${PR_HANDOFF_NOTICE} [${wakeNote(undefined, batch, wakeHops)}]`);
    return;
  }
  const wr = name === "workflow_run" ? ev.workflow_run : null;
  if (ev.action === "completed") completionRun = wr;
  const path = String(wr?.path ?? "").split("@")[0];
  const inQueue = wr?.event === "merge_group" && queueRunScope(repo)(wr);
  if (wr?.event === "merge_group" && !inQueue) log({ skipped: `queue branch ${wr.head_branch}` });
  // The probe of a new group can beat the ref listing, so it keeps its own path.
  if (name === "issue_comment" || (wr && !(path === PROBE_PATH && wr.event === "merge_group"))) {
    const gui = wr?.event === "workflow_dispatch" && path === DESKTOP_WORKFLOW;
    const subject = name === "issue_comment" ? { pr: ev.issue?.number }
      : !SHA.test(wr.head_sha ?? "") ? log({ skipped: "invalid wake head" })
      : wr.event === "merge_group" ? inQueue ? { group: wr.head_sha, branch: wr.head_branch } : null
      : path === PROBE_PATH && wr.event === "pull_request" ? { head: wr.head_sha, lifecycle: true } : headOrPr(wr.head_sha, gui && wr.display_title);
    // What a rate limit hands on. The wake runs the PR batch after the queue for a queue head too: its PR need not be queued.
    const queueHead = queueHeadOfRun(wr);
    const targeted = ["pull_request", "pull_request_review"].includes(wr?.event) && (RETRY_WORKFLOWS.includes(path) || path === PROBE_PATH);
    wake = subject?.group ? [{ group_sha: subject.group }] : [...(targeted ? [] : [{ batch: true }]), ...(queueHead ? [{ queue_head: queueHead }] : [])];
    await drain(name, { id: Number(env.GITHUB_RUN_ID) || 0, run_attempt: Number(env.GITHUB_RUN_ATTEMPT) || 1, subject, created_at: (wr ?? ev.comment)?.created_at });
    if (failure) throw failure;
    return;
  }
  const groupSha = inQueue ? wr.head_sha : ev.inputs?.group_sha;
  if (wr?.event === "merge_group" || groupSha) {
    if (wr && !inQueue) return;
    if (!SHA.test(groupSha ?? "")) return log({ skipped: "invalid group SHA" });
    wake = [{ group_sha: groupSha }];
    await admit();
    return await evaluateGroupWake(groupSha, { created: Boolean(wr) }) === "left" ? undefined : serveHeadGroup();
  }
  if (ev.inputs?.queue_head) {
    if (!SHA.test(ev.inputs.queue_head)) return log({ skipped: "invalid queue head" });
    wake = [{ queue_head: ev.inputs.queue_head }];
    await admit();
    await refreshGroupsForPrHead(ev.inputs.queue_head);
    return serveHeadGroup();
  }

  // Left: a dispatched PR batch and the schedule, whose queue and PR catch-up are two jobs in the workflow.
  if (name === "schedule" && env.GATE_SCHEDULE_MODE === "sweep") return sweepQueue();
  wake = [{ batch: true }];
  if (name !== "schedule") await admit();
  // Keep the original bounded queue sweep ahead of PR work.
  try {
    if (name === "schedule" && env.GATE_SCHEDULE_MODE !== "pr") await sweepQueue();
    wake = [{ batch: true }];
  } catch (e) { record(e); }
  await serveHeadGroup();
  await evaluatePrHeads(record, {}, name);
  if (failure) throw failure;
}

// No open PR has this head any more: a success on it, or on a live group that contains it, is withdrawn. A merged head has none.
async function voidClosedHead(sha) {
  refreshMain();
  if (G.ensure(cwd, sha) && G.isAncestor(cwd, sha, MAIN)) return;
  const combined = await gh.get(`/commits/${sha}/status`);
  if (!Array.isArray(combined?.statuses)) throw new Error("PR status evidence unreadable");
  const gate = gateStatus(combined.statuses);
  if (gate?.state === SUCCESS || (await groupsForPrHead(sha)).length) await voidHeadAndGroups({ head: { sha } }, "no open PR has this head", gate);
  requireGroupRecovery();
}

// The bulk scan can rule out a withdrawal. Keep its positive matches across a gap in the live refs.
async function withdrawalState(snapshot) {
  try {
    const pulls = snapshot === undefined ? await readPulls(batchGh, repo, []) : snapshot;
    if (!pulls?.complete) return;
    const groups = await groupsByHead();
    const byNumber = new Map(pulls.open.map((pull) => [pull.number, pull]));
    const idle = ({ number, head: { sha } }) => {
      if (unknownGroups.size) return false;
      const pull = byNumber.get(number);
      const commit = pull?.commits?.nodes?.[0]?.commit;
      if (pull?.headRefOid !== sha || commit?.oid !== sha || pull.autoMergeRequest !== null
          || pull.isInMergeQueue !== false || groups.has(sha)) return false;
      const gate = pulls.gates.get(sha);
      if (gate === "NONE") return commit.status === null || commit.status?.context === null;
      return ["PENDING", "FAILURE", "ERROR"].includes(gate);
    };
    return { idle, groups };
  } catch (e) {
    log({ warning: "withdrawal state unreadable", why: String(e).slice(0, 160) });
  }
}

// The PR numbered `number`, the PRs with the head `prHead`, or every open PR. lifecycle: the approval may be withdrawn, so the PR
// goes before its groups and the request reserve. open: the PRs that the drain has read; seen: those that it has evaluated.
async function evaluatePrHeads(record, { pr: number, head: prHead, lifecycle, open, snapshot }, name, seen = new Set()) {
  const associated = number ? [await gh.get(`/pulls/${number}`)] : await gh.all(prHead ? `/commits/${prHead}/pulls` : "/pulls?state=open");
  // A merged PR's event can name the merge commit.
  const here = (pr) => !prHead || pr.head.sha === prHead || (pr.merged_at && pr.merge_commit_sha === prHead);
  let pulls = associated.filter(here);
  if (lifecycle || !pulls.length) {
    const numbers = new Set([...pulls.map((pr) => pr.number), ...(open ?? []).filter((pull) => prHead && pull.headRefOid === prHead).map((pull) => pull.number)]);
    pulls = (await Promise.all([...numbers].map((n) => gh.get(`/pulls/${n}`)))).filter(here);
  }
  if (prHead && !pulls.length) return voidClosedHead(prHead);
  const file = evaluationsFile;
  const saved = readEvaluations();
  // Namespaced by the checked-out policy and effective configuration. Legacy timestamps still order the batch.
  let revision;
  if (file && !dryRun && !env.GLM_FALLBACK_UNTIL) {
    try { revision = G.git(cwd, ["rev-parse", "HEAD"]).trim(); }
    catch { /* A missing checkout identity disables evidence reuse. */ }
  }
  const policy = revision
    ? JSON.stringify([repo, revision, env.GATE_TOKEN_SOURCE, env.CODEX_AUTO_REVIEW, env.CODEX_REVIEW_MODE,
      env.LOCAL_REVIEW_SCOPE, env.CODEX_LOOP_MODE, env.REVIEW_GLM_TIERS, env.AUTO_REVIEW_PROVIDER, designMode, env.DESIGN_SOURCE_CHECK, env.RELEASE_NOTES_MODE]) : null;
  const candidates = [];
  const withdrawals = !number && !prHead && pulls.some((pr) => !ready(pr)) ? await withdrawalState(snapshot) : undefined;
  let invalidated = false;
  const last = {};
  const current = {};
  const savedEntries = saved?.entries ?? saved ?? {};
  if (prHead || number) {
    // A targeted wake may update one entry. Preserve other heads' order and carry forward only same-policy evidence.
    for (const [sha, entry] of Object.entries(savedEntries)) {
      const at = entry?.at ?? entry;
      if (!SHA.test(sha) || !Number.isFinite(at)) continue;
      current[sha] = entry?.number && saved?.policy === policy ? entry : { number: entry?.number, at };
    }
  }
  for (const pr of pulls) {
    const { number, head: { sha } } = pr;
    const entry = savedEntries[sha];
    const at = entry?.number === number ? entry.at : entry?.number == null ? entry?.at ?? entry : undefined;
    if (!ready(pr)) {
      // A release can restore the original PR metadata. Discard reusable evidence when an event sees the hold.
      if (saved?.policy === policy && entry?.number === number && entry.reads && withinEventWindow(name, at)) {
        current[sha] = { number, at };
        invalidated = true;
      }
      if (!withdrawals?.idle(pr)) candidates.unshift(pr);
      continue;
    }
    candidates.push(pr);
    if (!Number.isFinite(at)) continue;
    last[sha] = at;
    // Keep each head's place in the batch even if its evidence cannot be reused or
    // the budget runs out before this evaluation reaches it.
    current[sha] = entry?.number === number && saved?.policy === policy ? entry : { number, at };
  }
  const save = () => { writeFileSync(`${file}.tmp`, JSON.stringify({ policy, entries: current })); renameSync(`${file}.tmp`, file); };
  if (invalidated) save();
  for (const pr of [...candidates.filter((p) => !ready(p)), ...orderPrBatch(candidates.filter(ready), last)]) {
    const head = pr.head.sha;
    const prior = current[head];
    const key = `${pr.number}@${head}`;
    if (seen.has(key)) continue;
    try {
      if (env.DESIGN_SOURCE_CHECK !== "on" && ready(pr) && policy && prior?.release != null && withinEventWindow(name, prior?.at) && await readRelease(pr.number) === prior.release && await canSkipPr(batchGh, githubOptions, pr, prior?.reads)) {
        log({ pr: pr.number, head, skipped: "validated unchanged PR evidence inside event window" });
        if (lifecycle) await refreshGroupsForPrHead(head);
        seen.add(key);
        continue;
      }
      // Invalidate before evaluating so errors and interruptions cannot bless a prior entry.
      if (file && prior?.reads) {
        current[head] = { number: pr.number, at: prior.at };
        save();
      }
      if (ready(pr) && !lifecycle) await admit();
      const evidence = policy && batchEvidence(githubOptions, pr);
      if (evidence) {
        gh = client({ ...githubOptions, observe: evidence.observe });
        invalidateEvidence = evidence.invalidate;
      }
      const result = await evaluatePrAndPost(pr.number, head, Boolean(lifecycle), withdrawals?.groups);
      if (result && result.state !== SUCCESS) await refreshGreenGroups(head);
      if (lifecycle && ready(pr)) await refreshGroupsForPrHead(head);
      seen.add(key);
      if (!result || !file) continue;
      let reads;
      if (evidence && !result.autoCarried) {
        if (!result.unchanged) await gh.get(`/commits/${head}/status`).catch(() => null);
        // Check runs can change independently of the combined commit status.
        await gh.pages(`/commits/${head}/check-runs`, "check_runs", 100).catch(() => null);
        reads = evidence.reads();
      }
      current[head] = { number: pr.number, at: Date.now(), release: result.release, reads };
      save();
    } catch (e) { record(e); }
    finally {
      if (gh !== batchGh) {
        for (const key of Object.keys(batchGh.stats)) batchGh.stats[key] += gh.stats[key];
      }
      gh = batchGh;
      invalidateEvidence = undefined;
    }
  }
}

const pr = flag("--pr"), group = flag("--group");
try {
  if (pr) await evaluatePrAndPost(Number(pr));
  else if (group) await evaluateGroupAndPost(group);
  else if (argv.includes("--sweep")) await sweepQueue();
  else {
    let failed;
    try { await fromEvent(); } catch (e) { failed = e; }
    try { await withdrawUnconfirmed(); } catch (e) {
      log({ headGroup: unconfirmed, unconfirmedWrite: "not withdrawn; handed on", why: String(e).slice(0, 160) });
      failed ??= e;
    }
    if (failed) throw failed;
  }
  log({ requests: gh.stats.requests, cached: gh.stats.cached, jobsCached: gh.stats.jobsCached });
} catch (e) {
  log({ requests: gh.stats.requests, cached: gh.stats.cached, jobsCached: gh.stats.jobsCached });
  const limited = e instanceof RateLimitError;
  if (limited || unconfirmed || wake.some((target) => target.recovery)) {
    // An unconfirmed green is handed on beside the run's own targets, which are due only if they failed for the budget.
    const own = limited || wake.some((target) => target.recovery) ? wake : [];
    const targets = unconfirmed ? [{ group_sha: unconfirmed }, ...own] : own.length ? own : [{ recovery: "start" }];
    const after = limited ? e.resetAt : new Date().toISOString();
    const msg = `${limited ? RATE_WAKE_NOTICE : QUEUE_WAKE_NOTICE} [${wakeNote(after, targets, wakeHops)}]`;
    console.log(`::error title=merge-gates retry::${msg}`);
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, msg + "\n\n");
  }
  // An evaluator error never turns into a pass; the status stays as it was and the run fails visibly.
  console.error(String(e?.stack || e));
  process.exitCode = 1;
} finally {
  if (env.GITHUB_STEP_SUMMARY) await reportApiUsage();
}
