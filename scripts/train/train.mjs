// SPDX-License-Identifier: MIT
// D587 WP2 (merge-pipeline-v3.md "Main train and build proof"). train.yml runs the Mac legs of policy.json on one main
// commit at a time (pushes coalesce: the running train finishes, the newest pending push replaces older pending ones).
// train-ok.yml runs this file from main after every train and after every hosted-leg workflow on main, and:
//   - judges each recent train run from GitHub's own job records (never from a status anyone could post);
//   - publishes the check run "train-ok" on the train commit (success / failure / in progress / neutral = missing
//     evidence) through the workflow token of train-ok.yml on main (app github-actions). external_id names the
//     publishing train-ok run and the judged train run and attempt; a guard re-reads that run to bind the check to
//     .github/workflows/train-ok.yml on main. The newest train-ok check run on a commit wins: a later failed attempt
//     on a commit that passed before gets a new failure check run, which supersedes the earlier success;
//   - moves the protected branch "green" forward, fast-forward only, to the newest passing train commit.
// A coalesced-away commit (its pending run was replaced before any leg started) has no leg jobs and gets nothing.
//
//   node scripts/train/train.mjs publish [--dry-run]
//   node scripts/train/train.mjs verify --sha <sha>                    exit 0 only for a passing train at exactly <sha>
//   node scripts/train/train.mjs build-check --sha <sha> --walkthrough-run <id>
//        a test build of <sha> is allowed only with a passing train at exactly <sha>, <sha> at or behind green, and a
//        green "Test build walkthrough <sha>" run (D553). Prints the evidence; exit 1 otherwise.
// Needs GITHUB_TOKEN and GITHUB_REPOSITORY, and main's git history in the working directory.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { client } from "../merge-gates/github.mjs";
import { HOSTED_MAC_LEGS, HOSTED_RUNNER_GROUP, unassignedGroup } from "../merge-gates/hosted.mjs";

const POLICY_TEXT = readFileSync(new URL("./policy.json", import.meta.url), "utf8");
export const POLICY = JSON.parse(POLICY_TEXT);
export const POLICY_HASH = createHash("sha256").update(POLICY_TEXT).digest("hex").slice(0, 16);
const SHA_RE = /^[0-9a-f]{40}$/;
const FENCE = "\x60\x60\x60";
const file = (p) => String(p ?? "").split("@")[0];

// --- where a job ran -------------------------------------------------------------------------------------------------
// owner-gui / owner-nongui: GitHub's job record must show an owner Mac: a self-hosted label, the matching pool label, an
// assigned runner and a runner group that is not GitHub's hosted one. any: wherever trusted-mac.yml routed it.
export function runnerOk(job, kind) {
  if (kind === "any") return true;
  const labels = (job?.labels ?? []).map(String);
  if (!labels.some((l) => /^self-hosted$/i.test(l))) return false;
  if (unassignedGroup(job.runner_group_name) || job.runner_group_name === HOSTED_RUNNER_GROUP || !job.runner_name) return false;
  if (kind === "owner-gui") return labels.includes("modelplan-mac-gui");
  if (kind === "owner-nongui") return labels.includes("modelplan-mac-nongui") && !labels.includes("modelplan-mac-gui");
  return false;
}
const where = (j) => (j?.runner_name ? j.runner_name + (j.runner_group_name ? " [" + j.runner_group_name + "]" : "") : "no runner");

// --- one train run ---------------------------------------------------------------------------------------------------
// state: pass | fail | pending | void (coalesced away, or not a main train run at all: never evidence for anything).
// Each failed leg has a class: product (it ran where the policy wants and failed), infrastructure (not admitted,
// cancelled, timed out, wrong runner or commit) or missing (the policy's leg has no job in this attempt).
export function trainVerdict({ run, jobs, sha, policy = POLICY }) {
  const v = { state: "void", sha, run: run?.id ?? null, attempt: run?.run_attempt ?? null, reasons: [], legs: [], failed: [] };
  if (!run || file(run.path) !== policy.workflow || run.head_sha !== sha || run.head_branch !== "main" || !["push", "workflow_dispatch"].includes(run.event)) {
    v.reasons.push("not a main train run for " + sha);
    return v;
  }
  if (run.status !== "completed") { v.state = "pending"; v.reasons.push("train run " + run.id + " is " + run.status); return v; }
  const attempt = (j) => j.run_attempt === undefined || j.run_attempt === run.run_attempt;
  const current = (jobs ?? []).filter(attempt);
  const legJobs = current.filter((j) => policy.legs.some((l) => l.job === j.name));
  // A leg started only if GitHub assigned it a runner: skipped and never-assigned jobs carry timestamps too.
  const started = legJobs.some((j) => !!j.runner_name);
  if (run.conclusion === "cancelled" && !started) {
    v.reasons.push("coalesced or cancelled before any leg started");
    return v;
  }
  // The plan job is the switch (MAIN_TRAIN): without a green plan no leg could start, so the run is no train at all.
  const plan = current.find((j) => j.name === policy.planJob);
  if (!plan || plan.conclusion !== "success") {
    if (!started) { v.reasons.push("plan job " + (plan ? plan.conclusion : "missing") + ": switch off, no train"); return v; }
    v.reasons.push("plan job " + (plan ? plan.conclusion : "missing"));
  }
  v.state = "fail";
  for (const leg of policy.legs) {
    const found = (jobs ?? []).filter((j) => j.name === leg.job);
    const mine = found.filter(attempt);
    const row = { key: leg.key, job: leg.job, runner: null, conclusion: null, attempt: run.run_attempt, id: null };
    v.legs.push(row);
    if (mine.length !== 1) {
      v.failed.push({ key: leg.key, cls: "missing", why: mine.length ? "more than one job named " + leg.job : (found.length ? "only in a superseded attempt" : "no job " + leg.job) });
      continue;
    }
    const j = mine[0];
    Object.assign(row, { runner: where(j), conclusion: j.conclusion, id: j.id, url: j.html_url ?? null });
    if (j.head_sha && j.head_sha !== sha) { v.failed.push({ key: leg.key, cls: "infrastructure", why: "ran at " + j.head_sha }); continue; }
    if (j.status !== "completed") { v.failed.push({ key: leg.key, cls: "infrastructure", why: "job " + j.status + " in a completed run" }); continue; }
    const admitted = runnerOk(j, leg.runner);
    if (j.conclusion === "success") {
      if (!admitted) v.failed.push({ key: leg.key, cls: "infrastructure", why: "passed on " + where(j) + ", not " + leg.runner });
      continue;
    }
    // A failure on a runner the policy does not accept (a hosted fallback refusing the leg) is not a product result.
    v.failed.push({ key: leg.key, cls: j.conclusion === "failure" && admitted ? "product" : "infrastructure", why: j.conclusion + " on " + where(j) });
  }
  if (!v.failed.length && !v.reasons.length) v.state = "pass";
  return v;
}

// --- hosted macOS legs on main (hosted.mjs) --------------------------------------------------------------------------
// Only a push run of the workflow AT the train commit is evidence (macrevb-1543-2: a workflow's push paths do not list
// every input, so an ancestor's result is never reused). At the commit: a red leg fails the train, a running one holds it.
// No run there (the push did not touch the workflow's paths): "absent", reported with the train but not required, since
// nothing proves it either way; the build still needs the D553 walkthrough. jobsOf(run) -> that run's current-attempt jobs.
export async function hostedWorkflowVerdict({ workflow, legs, runs, sha, jobsOf }) {
  const out = { workflow, state: "absent", evidence: null, failed: [], why: "no push run at the train commit" };
  const mine = runs.filter((r) => r.event === "push" && r.head_branch === "main" && r.head_sha === sha).sort((a, b) => b.id - a.id);
  const r = mine.find((x) => x.status !== "completed" || !["cancelled", "skipped"].includes(x.conclusion));
  if (!r) return out;
  out.evidence = { run: r.id, sha, attempt: r.run_attempt ?? null };
  if (r.status !== "completed") return { ...out, state: "pending", why: "run " + r.id + " is " + r.status };
  const jobs = await jobsOf(r);
  out.why = null;
  for (const leg of legs) {
    const j = jobs.find((x) => leg.name.test(String(x.name ?? "")));
    if (!j || (j.status === "completed" && j.conclusion === "skipped")) continue; // the leg did not run there: nothing either way
    if (j.status !== "completed") out.failed.push({ key: leg.key, cls: "infrastructure", why: j.status });
    else if (j.conclusion !== "success") out.failed.push({ key: leg.key, cls: j.conclusion === "failure" ? "product" : "infrastructure", why: j.conclusion + " at " + sha.slice(0, 12) });
  }
  out.state = out.failed.length ? "fail" : "pass";
  return out;
}

export function combine(train, hosted) {
  if (train.state !== "pass") return train.state;
  const s = hosted.map((h) => h.state);
  if (s.includes("fail")) return "fail";
  if (s.includes("pending")) return "pending";
  return "pass"; // "absent" hosted workflows are reported, not required
}
// The train-ok check run for a verdict; null publishes nothing (void: a coalesced-away commit acquires no evidence).
// Only "success" allows anything; pending is in_progress, missing evidence is neutral.
export function statusFor(state, detail) {
  const map = { pass: "success", fail: "failure", pending: null, missing: "neutral" };
  if (!(state in map)) return null;
  return { state: state === "pending" ? "in_progress" : map[state], description: String(detail).replace(/\s+/g, " ").slice(0, 139) };
}
export const GITHUB_ACTIONS_APP_ID = 15368;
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
    distance: (a, b) => Number(g("rev-list", "--count", a + ".." + b).stdout.trim() || 1e9),
    diff: (a, b) => { const r = g("diff", "--no-renames", "--name-only", "-z", a, b); return r.status === 0 ? r.stdout.split("\0").filter(Boolean) : null; },
    show: (sha, path) => { const r = g("show", sha + ":" + path); return r.status === 0 ? r.stdout : null; },
    tree: (sha) => g("rev-parse", sha + "^{tree}").stdout.trim() || null,
    firstParent: (ref, n) => g("rev-list", "--first-parent", "-n", String(n), ref).stdout.split("\n").filter(Boolean),
  };
}

// --- evaluation against GitHub -----------------------------------------------------------------------------------------
export async function evaluateSha({ gh, git, sha, run, policy = POLICY, cache = new Map() }) {
  const jobsOf = async (r) => {
    const key = r.id + "#" + (r.status === "completed" ? r.run_attempt : "live");
    if (!cache.has(key)) cache.set(key, r.status === "completed" && r.run_attempt
      ? await gh.all("/actions/runs/" + r.id + "/attempts/" + r.run_attempt + "/jobs", "jobs", 500)
      : await gh.all("/actions/runs/" + r.id + "/jobs?filter=latest", "jobs", 500));
    return cache.get(key);
  };
  const train = trainVerdict({ run, jobs: run ? await jobsOf(run) : [], sha, policy });
  const hosted = [];
  if (train.state === "pass" && policy.hostedMain) {
    const byWorkflow = new Map();
    for (const l of HOSTED_MAC_LEGS) byWorkflow.set(l.workflow, [...(byWorkflow.get(l.workflow) ?? []), l]);
    for (const [workflow, legs] of byWorkflow) {
      const rk = "runs:" + workflow;
      if (!cache.has(rk)) cache.set(rk, await gh.all("/actions/workflows/" + workflow.split("/").pop() + "/runs?branch=main&event=push", "workflow_runs", 100));
      hosted.push(await hostedWorkflowVerdict({ workflow, legs, runs: cache.get(rk), sha, jobsOf }));
    }
  }
  const e = { sha, tree: git.tree(sha), policy: POLICY_HASH, state: combine(train, hosted), train, hosted };
  // macrevb-1543-1: a pass counts only if every run it read is still at that completed attempt now (a rerun started
  // after the listing makes it pending until the new attempt is judged).
  if (e.state === "pass" && !(await confirmAttempts(gh, evidenceRuns(e)))) {
    e.state = "pending";
    e.train = { ...train, reasons: [...train.reasons, "an evidence run moved to a new attempt after it was read"] };
  }
  return e;
}

// The runs a verdict rests on, with the attempt that was read: the train run and every hosted run at the commit.
export const evidenceRuns = (e) => [{ id: e.train.run, attempt: e.train.attempt },
  ...e.hosted.filter((h) => h.evidence && h.state !== "absent").map((h) => ({ id: h.evidence.run, attempt: h.evidence.attempt }))];
// Re-read each run fresh: still completed, still that attempt.
export async function confirmAttempts(gh, runs) {
  for (const { id, attempt } of runs) {
    const now = await gh.get("/actions/runs/" + id);
    if (now?.status !== "completed" || now?.run_attempt !== attempt) return false;
  }
  return true;
}

export function describe(e) {
  if (e.state === "pass") return "owner Mac train run " + e.train.run + " attempt " + e.train.attempt + ": every leg green";
  const bad = [...e.train.failed, ...e.train.reasons.map((why) => ({ key: "train", cls: "missing", why })),
    ...e.hosted.flatMap((h) => (h.failed.length ? h.failed : h.state === "pass" ? [] : [{ key: h.workflow.split("/").pop(), cls: h.state, why: h.why }]))];
  return e.state + ": " + bad.slice(0, 3).map((f) => f.key + " " + f.cls).join(", ") + (bad.length > 3 ? " +" + (bad.length - 3) : "");
}

// Train runs on main, the newest run per commit only (a commit's later run supersedes its earlier ones).
export function latestPerSha(runs, policy = POLICY) {
  const best = new Map();
  for (const r of runs) {
    if (file(r.path) !== policy.workflow || r.head_branch !== "main" || !["push", "workflow_dispatch"].includes(r.event)) continue;
    const prev = best.get(r.head_sha);
    if (!prev || r.id > prev.id) best.set(r.head_sha, r);
  }
  return best;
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
// green may move only while a ruleset protects it: no deletion and no non-fast-forward update (macrevb-1543-3). Without
// both rules the publisher leaves green alone and says so.
export const GREEN_RULES = Object.freeze(["deletion", "non_fast_forward"]);
export async function greenProtected(gh, policy = POLICY) {
  let rules = [];
  try { rules = (await gh.get("/rules/branches/" + policy.greenRef)) ?? []; } catch { return false; }
  const types = new Set(rules.map((r) => r.type));
  return GREEN_RULES.every((t) => types.has(t));
}
export const RECHECK_MS = 24 * 3600 * 1000;

export async function publish({ gh, git, dryRun = false, say = () => {}, summary = null, policy = POLICY, publisher = {}, now = Date.now() }) {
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
    if (e.state === "pass") passing.add(sha);
    const st = statusFor(e.state, describe(e));
    say({ sha, run: run.id, attempt: run.run_attempt, state: e.state, status: st?.state ?? "none" });
    if (!st || dryRun) continue;
    const existing = latestCheck((await gh.get("/commits/" + sha + "/check-runs?check_name=" + policy.context + "&filter=all&per_page=100"))?.check_runs, policy);
    const want = { name: policy.context, head_sha: sha, external_id: "train-ok:" + (publisher.run ?? "local") + ":" + (publisher.attempt ?? 0) + ":" + run.id + ":" + run.run_attempt,
      details_url: publisher.url ?? run.html_url, output: { title: st.description, summary: "Train run " + run.html_url + " attempt " + run.run_attempt + ", policy " + POLICY_HASH + ", tree " + e.tree + ". Judged by " + (publisher.url ?? "a local run") + "." } };
    if (st.state === "in_progress") want.status = "in_progress";
    else Object.assign(want, { status: "completed", conclusion: st.state });
    const ext = parseExternal(existing?.external_id);
    if (checkKey(existing) === (want.status === "completed" ? want.conclusion : want.status) + "|" + want.output.title
      && ext && ext.run === run.id && ext.attempt === run.run_attempt && (await trustedPublisherRun(gh, ext.publisher, cache))) continue;
    await gh.post("/check-runs", want);
  }
  let next = nextGreen({ current: green, passing, order, isAncestor: git.isAncestor });
  let held = null;
  if (next) {
    // Right before the write: the chosen commit's evidence is still at the attempts that were judged, and green is protected.
    const rec = records.find((e) => e.sha === next);
    if (!(await confirmAttempts(gh, evidenceRuns(rec)))) held = "an evidence run of " + next.slice(0, 12) + " moved to a new attempt";
    else if (!(await greenProtected(gh, policy))) held = "no ruleset protects " + policy.greenRef + " (needs " + GREEN_RULES.join(" + ") + ")";
    if (held) next = null;
  }
  say({ green, next, held, dryRun });
  if (next && !dryRun) {
    // force: false makes GitHub refuse anything but a fast-forward, whatever this process believes.
    if (green) await gh.patch("/git/refs/heads/" + policy.greenRef, { sha: next, force: false });
    else await gh.post("/git/refs", { ref: "refs/heads/" + policy.greenRef, sha: next });
  }
  summary?.(["## main train (" + policy.context + ")", "", "green: " + (green ?? "unset") + (next ? " -> **" + next + "**" : " (unchanged" + (held ? ": " + held : "") + ")") + (dryRun ? " (dry run)" : ""), "policy " + POLICY_HASH, "",
    "| commit | tree | run/attempt | state | detail |", "|---|---|---|---|---|",
    ...records.map((e) => "| " + e.sha.slice(0, 12) + " | " + String(e.tree).slice(0, 12) + " | " + e.train.run + "/" + e.train.attempt + " | " + e.state + " | " + describe(e).replaceAll("|", "\\|") + " |"),
    "", "<details><summary>evidence</summary>", "", FENCE + "json", JSON.stringify(records, null, 1), FENCE, "</details>"].join("\n"));
  return { green, next, held, records };
}

export async function buildCheck({ gh, git, sha, walkthroughRun }) {
  if (!SHA_RE.test(sha ?? "")) return { ok: false, problems: ["--sha must be a full commit sha"] };
  const problems = [];
  const runs = latestPerSha(await gh.all("/actions/workflows/" + POLICY.workflow.split("/").pop() + "/runs?branch=main&head_sha=" + sha, "workflow_runs", 100));
  const e = await evaluateSha({ gh, git, sha, run: runs.get(sha) ?? null });
  if (e.state !== "pass") problems.push("no passing train at exactly " + sha + " (" + describe(e) + ")");
  const green = await readGreen(gh);
  if (!green || !(green === sha || git.isAncestor(sha, green))) problems.push("green (" + (green ?? "unset") + ") has not reached " + sha);
  let walk = null;
  if (!/^[1-9][0-9]*$/.test(String(walkthroughRun ?? ""))) problems.push("--walkthrough-run is required (D553 packaged walkthrough)");
  else {
    walk = await gh.get("/actions/runs/" + walkthroughRun);
    if (file(walk.path) !== ".github/workflows/test-build-walkthrough.yml" || walk.head_branch !== "main" || walk.event !== "workflow_dispatch"
      || walk.display_title !== "Test build walkthrough " + sha || walk.status !== "completed" || walk.conclusion !== "success")
      problems.push("walkthrough run " + walkthroughRun + " is not a green main dispatch titled 'Test build walkthrough " + sha + "'");
  }
  return { ok: !problems.length, problems, train: e, green, walkthrough: walk && { id: walk.id, title: walk.display_title, conclusion: walk.conclusion } };
}

const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
async function main() {
  const env = process.env;
  const gh = client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY || "modelplan/modelplan" });
  const git = gitTools();
  const say = (o) => console.log(JSON.stringify(o));
  const cmd = process.argv[2];
  if (cmd === "publish") {
    const summary = env.GITHUB_STEP_SUMMARY ? (t) => appendFileSync(env.GITHUB_STEP_SUMMARY, t + "\n") : null;
    const publisher = { run: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT, url: env.GITHUB_RUN_ID ? "https://github.com/" + (env.GITHUB_REPOSITORY || "modelplan/modelplan") + "/actions/runs/" + env.GITHUB_RUN_ID : null };
    const r = await publish({ gh, git, dryRun: process.argv.includes("--dry-run"), say, summary, publisher });
    if (env.TRAIN_EVIDENCE) writeFileSync(env.TRAIN_EVIDENCE, JSON.stringify(r, null, 1));
  } else if (cmd === "verify") {
    const sha = arg("--sha");
    if (!SHA_RE.test(sha ?? "")) throw new Error("--sha must be a full commit sha");
    const runs = latestPerSha(await gh.all("/actions/workflows/" + POLICY.workflow.split("/").pop() + "/runs?branch=main&head_sha=" + sha, "workflow_runs", 100));
    const e = await evaluateSha({ gh, git, sha, run: runs.get(sha) ?? null });
    say(e);
    process.exitCode = e.state === "pass" ? 0 : 1;
  } else if (cmd === "build-check") {
    const r = await buildCheck({ gh, git, sha: arg("--sha"), walkthroughRun: arg("--walkthrough-run") });
    say(r);
    process.exitCode = r.ok ? 0 : 1;
  } else {
    console.error("usage: train.mjs publish [--dry-run] | verify --sha <sha> | build-check --sha <sha> --walkthrough-run <id>");
    process.exitCode = 2;
  }
}

if (import.meta.url === "file://" + process.argv[1]) {
  try { await main(); } catch (e) { console.error(String(e?.stack || e)); process.exitCode = 1; }
}
