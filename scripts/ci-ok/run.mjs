// SPDX-License-Identifier: MIT
// WP3 phase 1 (shadow): computes one fail-closed check (linux-ok or mac-ok) for the event's commit and reports it as the
// verdict of this job. .github/workflows/ci-ok.yml runs it from the default branch's scripts (like merge-gates.yml), so a PR
// never runs its own version of the rules that judge it.
//
//   node scripts/ci-ok/run.mjs --check linux-ok|mac-ok          from a pull_request or merge_group event
// Env: GITHUB_TOKEN (actions/checks/statuses/pull-requests: read), GITHUB_REPOSITORY, GITHUB_EVENT_NAME, GITHUB_EVENT_PATH;
// CI_OK_MODE: "enforce" fails the job on any verdict but success; anything else (shadow, the default) records the verdict
// in a notice annotation titled VERDICT_TITLE and the step summary and ends the job green, so the shadow check never
// blocks anything.
//
// It never waits. One pass reads GitHub and ends in seconds (the job has a 3-minute cap), so no runner is held while the
// judged workflows run. A result that is still undecided is reported as pending; the verdict is completed by the
// workflow_run events of the judged workflows (ci-ok.yml), each of which evaluates once more and publishes the check run
// "linux-ok" / "mac-ok" on the judged commit through the Checks API (the newest one per name wins, as compare.mjs reads).
// A missing required workflow therefore stays pending until a later event, and enforcement (CI_OK_MODE=enforce) needs the
// ruleset to read the published check run; both are for the enforcement rollout, not for this shadow phase.
// Reads use ETags (an unchanged answer is a 304, which GitHub does not count against the repository's GITHUB_TOKEN rate limit).
import { appendFileSync, readFileSync } from "node:fs";
import * as G from "../merge-gates/git.mjs";
import { HOSTED_WORKFLOWS } from "../merge-gates/hosted.mjs";
import { prRunScope, queueRunScope } from "../merge-gates/rules.mjs";
import { readGuiCover as sharedGuiCover, readMacCovers } from "../merge-gates/mac-cover.mjs";
import { CHECKS, FAILURE, PENDING, SELF_WORKFLOW, SUCCESS, VERDICT_TITLE, claimsReuse, judgeCommit, judgeGroup, judgePr, producerRuns, producerSpec, verdictLine } from "./judge.mjs";

const env = process.env;
const argv = process.argv.slice(2);
const flag = (name) => { const i = argv.indexOf(name); return i < 0 ? null : argv[i + 1] ?? ""; };
const check = flag("--check");
const cls = CHECKS[check];
if (!cls) { console.error("--check must be one of " + Object.keys(CHECKS).join(", ")); process.exit(2); }
const mode = env.CI_OK_MODE === "enforce" ? "enforce" : "shadow";
const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan";
const cwd = flag("--repo-dir") ?? process.cwd();
const MAIN = "refs/remotes/origin/main";
// Astra r1 finding 3: the commit this job's concurrency group serialises (ci-ok.yml passes the same expression as CI_OK_SHA). The
// linux-ok job writes the check run of this commit only; any other commit it has to re-judge (a group above the one whose
// workflow finished, a PR named by the retry wake) is handed off to a new run keyed to that commit, so two evaluations never
// write one commit's linux-ok at the same time and a later write is always a later read.
const KEY_SHA = /^[0-9a-f]{40}$/.test(env.CI_OK_SHA ?? "") ? env.CI_OK_SHA : null;

// ---- GitHub REST with ETags ----
const API = "https://api.github.com";
const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "modelplan-ci-ok" };
if (env.GITHUB_TOKEN) headers.authorization = "Bearer " + env.GITHUB_TOKEN;
const etags = new Map();
// macrevb-1476-6: errors carry only method, endpoint class and HTTP status, never a response body or other free text, because
// the reason reaches logs, the verdict annotation and the step summary.
class SafeError extends Error {}
const endpointClass = (path) => String(path).replace(/^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+/, "").split("?")[0]
  .replace(/[0-9a-f]{40}/g, "{sha}").replace(/\/[0-9]+(?=\/|$)/g, "/{id}");
// Our own SafeError messages pass; anything else is reduced to its error class.
const safeReason = (e) => (e instanceof SafeError ? e.message : (e?.name && /^[A-Za-z]+$/.test(e.name) ? e.name : "Error") + " (details withheld)");
async function req(path) {
  const url = path.startsWith("http") ? path : API + "/repos/" + repo + path;
  {
    const cached = etags.get(url);
    const r = await fetch(url, { headers: cached ? { ...headers, "if-none-match": cached.etag } : headers });
    if (r.status === 304 && cached) return cached;
    if (!r.ok) throw new SafeError("GET " + endpointClass(url) + ": HTTP " + r.status);
    const out = { json: await r.json(), link: r.headers.get("link") ?? "" };
    const etag = r.headers.get("etag");
    if (etag) etags.set(url, { ...out, etag });
    return out;
  }
}
async function post(path, body, method = "POST") {
  const url = API + "/repos/" + repo + path;
  const r = await fetch(url, { method, headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new SafeError(method + " " + endpointClass(url) + ": HTTP " + r.status);
}
const get = async (path) => (await req(path)).json;
async function all(path, key, max = 3000) {
  const out = [];
  let next = path + (path.includes("?") ? "&" : "?") + "per_page=100";
  while (next && out.length < max) {
    const { json, link } = await req(next);
    out.push(...(key ? json[key] : json));
    next = /<([^>]+)>;\s*rel="next"/.exec(link)?.[1] ?? null;
  }
  return out;
}

// ---- Merge queue ----
// The group commit and the queue commits below it down to main, head first (the gate's evaluate.mjs walk).
function groupCommits(groupSha) {
  G.git(cwd, ["fetch", "-q", "--no-tags", "--filter=blob:none", "origin", "+refs/heads/main:" + MAIN]);
  if (!G.ensure(cwd, groupSha)) throw new SafeError("group commit " + groupSha + " not found");
  const out = [];
  let c = groupSha;
  for (let i = 0; i < 10 && !G.isAncestor(cwd, c, MAIN); i++) {
    const p = G.parents(cwd, c);
    if (p.length !== 2) return { error: c.slice(0, 8) + " is not a merge-queue merge" };
    out.push(c);
    c = p[0];
  }
  if (!G.isAncestor(cwd, c, MAIN)) return { error: "group does not start on main within 10 entries" };
  return { commits: out };
}

// WP3.2 (AUD-03): the D488 GUI cover and the D547 macOS covers come from the shared reader (scripts/merge-gates/mac-cover.mjs), the
// code modelplan-gates reads them with; judge.mjs judges them with the gate's own rules. Unreadable is null or pending, never green.
const coverDeps = {
  repo,
  runJobs: (r) => all("/actions/runs/" + r.id + "/jobs?filter=latest", "jobs", 500),
  mergeGroupRuns: (file) => all("/actions/workflows/" + file + "/runs?event=merge_group", "workflow_runs", 100),
  contains: async (groupSha, coverSha) => G.ensure(cwd, coverSha) && G.isAncestor(cwd, groupSha, coverSha),
  annotations: (id) => all("/check-runs/" + id + "/annotations", null, 100),
  getRun: (id) => get("/actions/runs/" + id),
  log: (o) => console.log("cover: " + JSON.stringify(o)),
};

// WP3.1: the jobs of each producing workflow's newest run (its final "result" job decides), keyed by run id.
async function readJobs(runs) {
  const out = {};
  await Promise.all(runs.map(async (r) => { out[r.id] = await all("/actions/runs/" + r.id + "/jobs?filter=latest", "jobs", 500); }));
  return out;
}

// WP3.1: a merge-group run whose scope job claims it reused the PR head's result is re-verified here, never trusted: the group
// commit's tree must be its second parent's (the PR head), the head must contain the first parent (the queue base), and the
// same workflow's newest pull_request run at that head (this repository, a PR into main) must itself be green.
async function reuseRead(sha, run) {
  if (!G.ensure(cwd, sha)) return null;
  const ps = G.parents(cwd, sha);
  if (ps.length !== 2 || !G.ensure(cwd, ps[1])) return { treeEqual: false, baseContained: false, headSha: ps[1] ?? null };
  const [base, head] = ps;
  const v = { headSha: head, treeEqual: G.tree(cwd, sha) === G.tree(cwd, head), baseContained: G.isAncestor(cwd, base, head), prRun: null, prJobs: null };
  if (!v.treeEqual || !v.baseContained) return v;
  const path = String(run.path).split("@")[0];
  const prRuns = (await all("/actions/runs?event=pull_request&head_sha=" + head, "workflow_runs", 500)).filter((r) => String(r.path).split("@")[0] === path
    && r.head_repository?.full_name === repo && r.head_sha === head && (r.pull_requests ?? []).some((p) => p.base?.ref === "main"));
  v.prRun = prRuns.sort((a, b) => b.id - a.id)[0] ?? null;
  if (v.prRun) v.prJobs = await all("/actions/runs/" + v.prRun.id + "/jobs?filter=latest", "jobs", 500);
  return v;
}

async function commitResult(sha) {
  const [queueRuns, combined, queueCheckRuns] = await Promise.all([
    all("/actions/runs?head_sha=" + sha, "workflow_runs", 500),
    get("/commits/" + sha + "/status"),
    all("/commits/" + sha + "/check-runs", "check_runs", 1000),
  ]);
  const input = { cls, sha, queueRuns, queueStatuses: combined.statuses ?? [], queueCheckRuns, repo, now: Date.now() };
  if (cls === "linux") {
    const producing = producerRuns(queueRuns, queueRunScope(repo));
    const jobsByRun = await readJobs(producing);
    const reused = {};
    for (const r of producing) if (claimsReuse(jobsByRun[r.id], producerSpec(r))) reused[String(r.path).split("@")[0]] = await reuseRead(sha, r);
    return judgeCommit({ ...input, jobsByRun, reused });
  }
  // WP3.2: the jobs of every D547 workflow run (the mixed producers' macOS legs among them) and each deferral's cover, read by
  // the shared reader exactly as modelplan-gates reads them.
  await readMacCovers(sha, queueRuns, coverDeps);
  // macrevb-1500-2: the Jobs read is newer than the Checks read, and the timeout rule prefers it (AUD-05). The mac check therefore reads the
  // desktop run's jobs BEFORE the first judgement, so a stale queued Checks record never fails the group on its own.
  const desktop = queueRuns.filter(queueRunScope(repo)).filter((x) => String(x.path).split("@")[0] === ".github/workflows/desktop.yml").sort((x, y) => y.id - x.id)[0];
  if (!desktop) return judgeCommit(input);
  const desktopJobs = await all("/actions/runs/" + desktop.id + "/jobs", "jobs", 500);
  const guiCover = await sharedGuiCover(sha, desktopJobs, coverDeps);
  return judgeCommit({ ...input, desktopJobs, guiCover, desktopRunId: desktop.id });
}

const chains = new Map();
async function groupResult(groupSha) {
  if (!chains.has(groupSha)) chains.set(groupSha, groupCommits(groupSha));
  const commits = chains.get(groupSha);
  if (commits.error) return { state: FAILURE, why: commits.error };
  const [head, ...below] = commits.commits;
  const own = await commitResult(head);
  if (own.state !== SUCCESS) return judgeGroup(own);
  const members = [];
  for (const sha of below) members.push({ sha, ...(await commitResult(sha)) });
  return judgeGroup(own, members);
}

// ---- Pull request head ----
let files = null;
async function prResult(pr) {
  const head = pr.head.sha;
  const [runs, combined] = await Promise.all([all("/actions/runs?head_sha=" + head, "workflow_runs", 500), get("/commits/" + head + "/status")]);
  const statuses = combined.statuses ?? [];
  // WP3.1: linux-ok needs the producers' jobs, not the file list (scope is decided inside the workflows).
  if (cls === "linux") return judgePr({ cls, pr, runs, statuses, jobsByRun: await readJobs(producerRuns(runs, prRunScope(pr))), now: Date.now() });
  // WP3.2: mac-ok judges the macOS legs of the mixed producers (ci.yml, repo-checks.yml) from their jobs.
  const mixedJobs = await readJobs(producerRuns(runs, prRunScope(pr)).filter((x) => producerSpec(x)?.mac?.length));
  const r = judgePr({ cls, pr, runs, statuses, files: null, jobsByRun: mixedJobs, now: Date.now() });
  if (r.state === PENDING && r.why !== "changed files not read") return r;
  // Decided without the file list, or waiting only for it: read the files once, and the jobs of hosted-leg workflows that are
  // not green (the gate's readJobs), then judge with them.
  files ??= await all("/pulls/" + pr.number + "/files", null, 3000);
  await Promise.all(runs.filter((x) => HOSTED_WORKFLOWS.includes(String(x.path).split("@")[0]) && !(x.status === "completed" && ["success", "skipped", "neutral"].includes(x.conclusion)))
    .map(async (x) => { x.jobs = await all("/actions/runs/" + x.id + "/jobs?filter=latest", "jobs", 500); }));
  return judgePr({ cls, pr, runs, statuses, files, jobsByRun: mixedJobs, now: Date.now() });
}

// The verdict of this pass. On pull_request and merge_group it is the job's own annotation. On workflow_run it is also
// published as the check run of the judged commit (the job itself belongs to the default branch's head). A pass that could
// not read GitHub (readError) is never published: a terminal verdict already recorded on that commit must not be replaced by
// a newer pending one (compare.mjs takes the newest check run per name); it stays visible as a warning and in the summary.
// A genuinely undecided pass (a newer upstream attempt, a still-missing workflow) is published as pending.
async function report(sha, result, { publish = false, readError = false } = {}) {
  const line = verdictLine({ check, state: result.state, sha, mode, why: result.why });
  console.log("::notice title=" + VERDICT_TITLE + "::" + line);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, "**" + check + "** " + result.state + " (" + mode + ") at " + sha + "\n\n" + String(result.why).replace(/`/g, "'") + "\n");
  const failing = mode === "enforce" && result.state !== SUCCESS;
  if (publish && readError) console.log("::warning title=ci-ok not published::" + sha + " " + result.why);
  else if (publish) {
    try { await publishOne(sha, result, line); } catch (e) { console.log("::warning title=ci-ok publish::" + safeReason(e)); process.exitCode = 1; }
  }
  if (failing) process.exitCode = 1;
}

// WP3.1 / WP3.2: one linux-ok and one mac-ok check run per tested commit. The first evaluation creates it, every later one updates
// it in place (PATCH), so there is never a second check run of that name with an older verdict beside it. Only the job keyed to this commit
// writes it (KEY_SHA), so no two evaluations race here; any copies left from before that rule are updated alike. The verdict line is the output summary (annotations
// accumulate across updates; compare.mjs reads the summary). Shadow (the default): the check run stays green and its title
// and summary carry the verdict. Enforce: pending is in_progress (never green while work runs), failure is red.
async function publishOne(sha, result, line) {
  const pending = result.state === PENDING;
  const state = mode === "enforce"
    ? (pending ? { status: "in_progress" } : { status: "completed", conclusion: result.state === SUCCESS ? "success" : "failure" })
    : { status: "completed", conclusion: "success" };
  const output = { title: check + " " + result.state, summary: line };
  const mine = (await all("/commits/" + sha + "/check-runs?check_name=" + check + "&filter=all", "check_runs", 100))
    .filter((c) => c.name === check && c.app?.slug === "github-actions");
  if (!mine.length) return post("/check-runs", { name: check, head_sha: sha, ...state, output });
  for (const c of mine) await post("/check-runs/" + c.id, { ...state, output }, "PATCH");
}

// Queue groups that sit above commit sha (their group judges sha as an earlier entry): when sha's workflows finish last,
// those groups' verdicts change too (the gate's evaluate.mjs re-evaluates descendants the same way).
async function queueDescendants(sha) {
  const refs = await all("/git/matching-refs/heads/gh-readonly-queue/main/", null, 200);
  const out = [];
  for (const r of refs) {
    const top = r.object?.sha;
    if (!top || top === sha) continue;
    try { if (groupCommits(top).commits?.includes(sha)) out.push(top); } catch { /* an unreadable group is judged by its own events */ }
  }
  return out;
}

// The PR a mac-compile run compiled: its run title names the head ("mac-compile <sha>", "mac-compile PR #n @ <sha>",
// "mac-compile PR #n"). The PR must still be at that head; a superseded head is skipped.
async function compilePr(title) {
  const m = /^mac-compile (?:PR #(\d+)(?: @ ([0-9a-f]{40}))?|([0-9a-f]{40}))$/.exec(String(title ?? ""));
  if (!m) return null;
  const want = m[2] ?? m[3] ?? null;
  const pr = m[1] ? await get("/pulls/" + m[1]) : (await get("/commits/" + want + "/pulls")).find((p) => p.state === "open" && p.base?.ref === "main" && p.head?.sha === want);
  return pr && pr.state === "open" && (!want || pr.head.sha === want) ? pr : null;
}

const event = env.GITHUB_EVENT_NAME;
const ev = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
const QUEUE_REF = "refs/heads/gh-readonly-queue/main/";
// plan() resolves to the commits to judge: [{ sha, once }]; once() resolves to a verdict, or null for a stale head.
// WP3.1 / WP3.2: linux-ok and mac-ok are each published as their own check run on every event (the jobs that compute them are
// "linux-ok judge" and "mac-ok judge").
let plan, publish = true;
const groupTarget = (sha) => ({ sha, once: () => groupResult(sha), handoff: { group_sha: sha, sha, check } });
const prTarget = (pr) => ({ sha: pr.head.sha, once: () => prResult(pr), handoff: { pr: String(pr.number), sha: pr.head.sha, check } });
// The hand-off (finding 3): a workflow_dispatch of ci-ok.yml with sha = the commit to re-judge, so its linux-ok job runs under that
// commit's concurrency key and judges that commit alone (no fan-out). Queued behind any running evaluation of the commit, it
// reads GitHub after it, so the newest write carries the newest reading. A pending hand-off that GitHub replaces with a newer
// evaluation of the same commit loses nothing: the newer one reads later still (and a fan-out it would have done was already
// done by the run that dispatched it).
const handOff = (t) => post("/actions/workflows/" + SELF_WORKFLOW.split("/").pop() + "/dispatches", { ref: ev.repository?.default_branch || "main", inputs: t.handoff });
if (event === "merge_group") {
  const sha = ev.merge_group?.head_sha;
  if (!String(ev.merge_group?.head_ref ?? "").startsWith(QUEUE_REF)) {
    await report(sha ?? "0".repeat(40), { state: FAILURE, why: "not a main merge-queue group: " + ev.merge_group?.head_ref });
    process.exit();
  }
  plan = async () => [groupTarget(sha)];
} else if (event === "pull_request") {
  plan = async () => [prTarget(ev.pull_request)];
} else if (event === "workflow_run") {
  // A judged workflow finished: evaluate what its result can change, once, and publish each verdict on its commit.
  const wr = ev.workflow_run ?? {};
  publish = true;
  if (wr.event === "merge_group" && String(wr.head_branch ?? "").startsWith("gh-readonly-queue/main/")) {
    plan = async () => {
      let above = [];
      try { above = await queueDescendants(wr.head_sha); } catch (e) { console.log("::warning title=ci-ok queue::descendant groups not read: " + safeReason(e)); }
      return [groupTarget(wr.head_sha), ...above.map(groupTarget)];
    };
  } else if (wr.name === "mac-compile") {
    // mac-compile posts a mac-class status; linux-ok's verdict does not read it.
    if (check === "linux-ok") { console.log("::notice title=ci-ok::a mac-compile completion does not change linux-ok"); process.exit(); }
    plan = async () => { const pr = await compilePr(wr.display_title); return pr ? [prTarget(pr)] : []; };
  } else if (wr.event === "pull_request" && wr.pull_requests?.[0]?.number) {
    plan = async () => {
      const pr = await get("/pulls/" + wr.pull_requests[0].number);
      return pr.head.sha === wr.head_sha ? [prTarget(pr)] : []; // a newer head reports through its own runs
    };
  } else {
    console.log("::notice title=ci-ok::workflow_run of event " + wr.event + " is not judged");
    process.exit();
  }
} else if (event === "workflow_dispatch") {
  // AUD-03: the retry-expiry wake of rerun-once.yml names one queue commit or one PR; the verdict is published like a workflow_run's.
  const sha = String(ev.inputs?.group_sha ?? ""), num = String(ev.inputs?.pr ?? ""), only = String(ev.inputs?.sha ?? "");
  if (/^[0-9a-f]{40}$/.test(only)) {
    // A hand-off (finding 3, both checks since WP3.2): judge exactly this commit for the check that handed it off, no fan-out.
    const want = String(ev.inputs?.check ?? "");
    if (want && want !== check) { console.log("::notice title=ci-ok::a " + want + " hand-off; " + check + " is judged by its own runs"); process.exit(); }
    publish = true;
    if (sha === only) plan = async () => [groupTarget(only)];
    else if (/^[1-9][0-9]*$/.test(num)) plan = async () => { const pr = await get("/pulls/" + num); return pr.state === "open" && pr.head.sha === only ? [prTarget(pr)] : []; };
    else { console.log("::notice title=ci-ok::a hand-off names neither its group nor its PR; nothing judged"); process.exit(); }
  } else if (/^[0-9a-f]{40}$/.test(sha)) {
    publish = true;
    plan = async () => {
      let above = [];
      try { above = await queueDescendants(sha); } catch (e) { console.log("::warning title=ci-ok queue::descendant groups not read: " + safeReason(e)); }
      return [groupTarget(sha), ...above.map(groupTarget)];
    };
  } else if (/^[1-9][0-9]*$/.test(num)) {
    publish = true;
    plan = async () => { const pr = await get("/pulls/" + num); return pr.state === "open" ? [prTarget(pr)] : []; };
  } else {
    console.log("::notice title=ci-ok::a manual dispatch without group_sha or pr judges nothing");
    process.exit();
  }
} else {
  await report(env.GITHUB_SHA ?? "0".repeat(40), { state: FAILURE, why: "event " + event + " is not judged" });
  process.exit();
}

let targets = [];
try { targets = await plan(); }
catch (e) { console.log("::warning title=ci-ok not published::" + safeReason(e)); if (event === "pull_request" || event === "merge_group") await report(env.GITHUB_SHA ?? "0".repeat(40), { state: PENDING, why: "read error: " + safeReason(e) }); }
if (!targets.length) console.log("::notice title=ci-ok::nothing to judge (stale or unmatched head)");
for (const t of targets) {
  if (publish && t.sha !== KEY_SHA) {
    try { await handOff(t); console.log("::notice title=ci-ok hand-off::" + t.sha + " is judged by its own run (its concurrency key)"); }
    catch (e) { console.log("::warning title=ci-ok hand-off::" + t.sha + " not handed off: " + safeReason(e)); process.exitCode = 1; }
    continue;
  }
  let result, readError = false;
  try { result = await t.once(); }
  catch (e) { result = { state: PENDING, why: "read error: " + safeReason(e) }; readError = true; }
  await report(t.sha, result, { publish, readError });
}
