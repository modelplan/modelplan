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
import { GUI_COVER_TITLE, GUI_DEFER_JOB, parseCoverRecord, queueRunScope } from "../merge-gates/rules.mjs";
import { CHECKS, FAILURE, PENDING, SUCCESS, VERDICT_TITLE, judgeCommit, judgeGroup, judgePr, verdictLine } from "./judge.mjs";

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
async function post(path, body) {
  const url = API + "/repos/" + repo + path;
  const r = await fetch(url, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new SafeError("POST " + endpointClass(url) + ": HTTP " + r.status);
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

// D488 cover, as evaluate.mjs readGuiCover: anything unreadable is null, which never passes.
async function readGuiCover(groupSha, jobs) {
  const job = (jobs ?? []).find((j) => j.name === GUI_DEFER_JOB && j.conclusion === "success");
  if (!job) return null;
  try {
    const notes = (await all("/check-runs/" + job.id + "/annotations", null, 100)).filter((a) => a.title === GUI_COVER_TITLE && a.annotation_level === "notice");
    const record = notes.length === 1 ? parseCoverRecord(notes[0].message) : null;
    if (!record) return null;
    const [run, runJobs] = await Promise.all([get("/actions/runs/" + record.runId), all("/actions/runs/" + record.runId + "/jobs?filter=latest", "jobs", 500)]);
    const contains = G.ensure(cwd, run.head_sha) && G.isAncestor(cwd, groupSha, run.head_sha) && run.head_sha !== groupSha;
    return { record, run, jobs: runJobs, contains };
  } catch (e) { console.log("cover unreadable: " + safeReason(e)); return null; }
}

async function commitResult(sha) {
  const [queueRuns, combined, queueCheckRuns] = await Promise.all([
    all("/actions/runs?head_sha=" + sha, "workflow_runs", 500),
    get("/commits/" + sha + "/status"),
    all("/commits/" + sha + "/check-runs", "check_runs", 1000),
  ]);
  const input = { cls, sha, queueRuns, queueStatuses: combined.statuses ?? [], queueCheckRuns, repo, now: Date.now() };
  let r = judgeCommit(input);
  if (r.state === PENDING && r.why === "desktop jobs not read") {
    const desktop = queueRuns.filter(queueRunScope(repo)).filter((x) => String(x.path).split("@")[0] === ".github/workflows/desktop.yml").sort((x, y) => y.id - x.id)[0];
    const desktopJobs = await all("/actions/runs/" + desktop.id + "/jobs", "jobs", 500);
    const guiCover = await readGuiCover(sha, desktopJobs);
    r = judgeCommit({ ...input, desktopJobs, guiCover, desktopRunId: desktop.id });
  }
  return r;
}

let commits = null;
async function groupResult(groupSha) {
  commits ??= groupCommits(groupSha);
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
  const r = judgePr({ cls, pr, runs, statuses, files: null });
  if (r.state === PENDING && r.why !== "changed files not read") return r;
  // Decided without the file list, or waiting only for it: read the files once, and the jobs of hosted-leg workflows that are
  // not green (the gate's readJobs), then judge with them.
  files ??= await all("/pulls/" + pr.number + "/files", null, 3000);
  await Promise.all(runs.filter((x) => HOSTED_WORKFLOWS.includes(String(x.path).split("@")[0]) && !(x.status === "completed" && ["success", "skipped", "neutral"].includes(x.conclusion)))
    .map(async (x) => { x.jobs = await all("/actions/runs/" + x.id + "/jobs?filter=latest", "jobs", 500); }));
  return judgePr({ cls, pr, runs, statuses, files });
}

// The verdict of this pass. On pull_request and merge_group it is the job's own annotation. On workflow_run it is also
// published as the check run of the judged commit (the job itself belongs to the default branch's head).
async function report(sha, result, { publish = false } = {}) {
  const line = verdictLine({ check, state: result.state, sha, mode, why: result.why });
  console.log("::notice title=" + VERDICT_TITLE + "::" + line);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, "**" + check + "** " + result.state + " (" + mode + ") at " + sha + "\n\n" + String(result.why).replace(/`/g, "'") + "\n");
  const failing = mode === "enforce" && result.state !== SUCCESS;
  if (publish) {
    try {
      await post("/check-runs", { name: check, head_sha: sha, status: "completed", conclusion: failing ? "failure" : "success",
        output: { title: check + " " + result.state, summary: line, annotations: [{ path: ".github", start_line: 1, end_line: 1, annotation_level: "notice", title: VERDICT_TITLE, message: line }] } });
    } catch (e) { console.log("::warning title=ci-ok publish::" + safeReason(e)); process.exitCode = 1; }
  }
  if (failing) process.exitCode = 1;
}

const event = env.GITHUB_EVENT_NAME;
const ev = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
const QUEUE_REF = "refs/heads/gh-readonly-queue/main/";
let sha, once, publish = false;
if (event === "merge_group") {
  sha = ev.merge_group?.head_sha;
  if (!String(ev.merge_group?.head_ref ?? "").startsWith(QUEUE_REF)) {
    await report(sha ?? "0".repeat(40), { state: FAILURE, why: "not a main merge-queue group: " + ev.merge_group?.head_ref });
    process.exit();
  }
  once = () => groupResult(sha);
} else if (event === "pull_request") {
  sha = ev.pull_request.head.sha;
  once = () => prResult(ev.pull_request);
} else if (event === "workflow_run") {
  // A judged workflow finished: evaluate its commit once more and publish the verdict on that commit.
  const wr = ev.workflow_run ?? {};
  sha = wr.head_sha;
  publish = true;
  if (wr.event === "merge_group" && String(wr.head_branch ?? "").startsWith("gh-readonly-queue/main/")) {
    once = () => groupResult(sha);
  } else if (wr.event === "pull_request" && wr.pull_requests?.[0]?.number) {
    once = async () => {
      const pr = await get("/pulls/" + wr.pull_requests[0].number);
      if (pr.head.sha !== sha) return null; // a newer head exists; its own runs will report
      return prResult(pr);
    };
  } else {
    console.log("::notice title=ci-ok::workflow_run of event " + wr.event + " is not judged");
    process.exit();
  }
} else if (event === "workflow_dispatch") {
  console.log("::notice title=ci-ok::a manual dispatch judges nothing");
  process.exit();
} else {
  await report(env.GITHUB_SHA ?? "0".repeat(40), { state: FAILURE, why: "event " + event + " is not judged" });
  process.exit();
}

let result;
try { result = await once(); }
catch (e) { result = { state: PENDING, why: "read error: " + safeReason(e) }; }
if (result === null) console.log("::notice title=ci-ok::stale head " + sha + "; not reported");
else await report(sha, result, { publish });
