// SPDX-License-Identifier: MIT
// D587 WP3: open ONE revert pull request for a culprit that scripts/train/red.mjs proved (its revert plan), through the
// normal review and checks. Run by train-ok.yml's revert job (TRAIN_REVERT=on, environment train-revert) from main;
// train-ok's concurrency group (cancel-in-progress false) runs at most one writer at a time.
// Before anything is written the plan is re-verified against GitHub, never trusted (macrevb-1544-3):
//   - green is still the plan's green and the newest train run at the red commit is still the judged run and attempt;
//   - the attribution, recomputed from that attempt's job records and the verified first-parent range, still names
//     exactly this culprit;
//   - the incident is open, still names that culprit and red, and records no revert PR;
//   - the PR merged into main as exactly that merge commit, which is on main.
// It is idempotent per revert branch train-revert/pr-N-<sha12> (macrevb-1544-5): an existing PR for that branch (any
// state) is recorded on the incident and nothing else is written; a branch left without a PR by an interrupted run is
// rewritten with a fresh revert and the PR is opened. The revert is "git revert" of the merge commit on top of current
// main; one that does not apply cleanly opens nothing and is reported on the incident. The PR carries the original PR's
// Reference/Ported/Scenarios lines and the evidence.
//   node scripts/train/revert.mjs     PLAN (json), GH_TOKEN (an author token: contents + pull requests + issues write),
//                                     GITHUB_TOKEN (the job's read token: actions, issues, pull requests),
//                                     GITHUB_REPOSITORY; main's git history in the working directory
import { spawnSync } from "node:child_process";
import { client } from "../merge-gates/github.mjs";
import { readGreen } from "./train.mjs";
import { LABEL, REVERT_BRANCH, parseState, renderIncident, assess, latestRunAt, rangeOf, publicLeg, publicState } from "./red.mjs";

const SHA_RE = /^[0-9a-f]{40}$/;
const posInt = (n) => Number.isSafeInteger(n) && n > 0;
export function validPlan(p) {
  return !!p && posInt(p.pr) && posInt(p.incident) && posInt(p.run) && posInt(p.attempt) && p.attempt >= 2
    && SHA_RE.test(p.sha ?? "") && SHA_RE.test(p.red ?? "") && SHA_RE.test(p.green ?? "") && Array.isArray(p.legs);
}

// The original PR body's metadata lines the merge gate reads (Reference:, Ported from: and its "- " lines, Scenarios:),
// so the revert of a reader PR still cites what the gate expects; defaults when the original had none.
export function carriedLines(body, pr) {
  const lines = String(body ?? "").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^(Reference|Scenarios):/.test(l)) out.push(l.trimEnd());
    else if (/^Ported from:/.test(l)) {
      out.push(l.trimEnd());
      while (i + 1 < lines.length && /^- /.test(lines[i + 1])) out.push(lines[++i].trimEnd());
    }
  }
  if (!out.some((l) => l.startsWith("Reference:"))) out.unshift("Reference: none (revert of #" + pr + ", attributed by the main train; it adds no new code)");
  if (!out.some((l) => l.startsWith("Ported from:"))) out.push("Ported from: none (revert)");
  if (!out.some((l) => l.startsWith("Scenarios:"))) out.push("Scenarios: none");
  return out;
}

// macrevb-1544-6: the revert PR shows leg keys and the allow-listed attribution only (publicLeg / publicState).
const legKeys = (plan) => plan.legs.map((k) => publicLeg({ key: k }).key);
export function revertBody({ plan, pull, incidentUrl, why, repo }) {
  return [
    "Reverts #" + plan.pr + " (merge " + plan.sha + "). The main train (D587 WP3) is red since " + plan.red.slice(0, 12) + " on " + legKeys(plan).join(", ") + "; green is " + plan.green.slice(0, 12) + ".",
    "",
    ...carriedLines(pull.body, plan.pr),
    "NEW-PR-REASON: train revert (D587 WP3, incident " + incidentUrl + ")",
    "",
    "Attribution: " + publicState({ attribution: { kind: "culprit", why } }).attribution.why,
    "",
    "Opened automatically and unarmed: it goes through the normal review and checks. A green train after it merges closes the incident; if the train stays red the revert did not recover it and the fixer re-lands #" + plan.pr + " (no second automatic revert).",
    "",
    "Train: https://github.com/" + repo + "/actions/runs/" + plan.run + "/attempts/" + plan.attempt,
  ].join("\n");
}

// Is the plan still current? null when it is, else why not. reader: the workflow token (reads only).
export async function stale({ reader, plan, readRange = rangeOf }) {
  const green = await readGreen(reader);
  if (green !== plan.green) return "green is " + (green ? green.slice(0, 12) : "unset") + ", not the plan's " + plan.green.slice(0, 12);
  const run = await latestRunAt(reader, plan.red);
  if (!run || run.id !== plan.run || run.status !== "completed" || run.run_attempt !== plan.attempt)
    return "the train at " + plan.red.slice(0, 12) + " is now " + (run ? "run " + run.id + " attempt " + run.run_attempt + " (" + run.status + ")" : "missing") + ", not run " + plan.run + " attempt " + plan.attempt;
  const a = await assess({ gh: reader, green, red: plan.red, run, readRange });
  if (a.attribution.kind !== "culprit" || a.attribution.culprit.pr !== plan.pr || a.attribution.culprit.sha !== plan.sha)
    return "the attribution is now " + a.attribution.kind + (a.attribution.culprit ? " #" + a.attribution.culprit.pr : "") + ": " + a.attribution.why;
  return null;
}

function gitIn(cwd) { return (args, extraEnv = {}) => spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...extraEnv }, maxBuffer: 64 << 20 }); }

// gh: the author token (writes); reader: the workflow token (reads). Returns what it did.
export async function openRevert({ gh, reader, plan, repo, token, cwd = process.cwd(), pushUrl = "https://github.com/" + repo + ".git", readRange = (g, r) => rangeOf(g, r, cwd), say = () => {} }) {
  if (!validPlan(plan)) throw new Error("invalid revert plan");
  const git = gitIn(cwd);
  const branch = REVERT_BRANCH(plan.pr, plan.sha);

  const why = await stale({ reader, plan, readRange });
  if (why) { say({ skipped: "stale plan: " + why }); return { skipped: "stale", why }; }
  const issue = await reader.get("/issues/" + plan.incident);
  const state = parseState(issue?.body);
  if (issue?.state !== "open" || !(issue.labels ?? []).some((l) => (l.name ?? l) === LABEL) || !state || state.revertPr
    || state.attribution?.kind !== "culprit" || state.attribution.culprit.pr !== plan.pr || state.attribution.culprit.sha !== plan.sha || state.red !== plan.red || state.green !== plan.green) {
    say({ skipped: "incident " + plan.incident + " no longer asks for this revert" });
    return { skipped: "incident" };
  }
  const pull = await reader.get("/pulls/" + plan.pr);
  if (!pull?.merged || pull.merge_commit_sha !== plan.sha || pull.base?.ref !== "main") throw new Error("#" + plan.pr + " did not merge into main as " + plan.sha);
  if (git(["merge-base", "--is-ancestor", plan.sha, "HEAD"]).status !== 0) throw new Error(plan.sha + " is not on main");

  const record = async (number, note, { revertHead = null, title } = {}) => {
    await gh.patch("/issues/" + plan.incident, { body: renderIncident({ ...state, revertPr: number, revertHead }, repo) });
    // #3953: the opening check may already have read the old incident. The author token's
    // title edit triggers repo-checks on the same head even when the optional labels fail.
    if (title) await gh.patch("/pulls/" + number, { title: title + " (incident #" + plan.incident + ")" });
    await gh.post("/issues/" + plan.incident + "/comments", { body: note });
  };
  const owner = repo.split("/")[0];
  const existing = await reader.all("/pulls?state=all&head=" + owner + ":" + encodeURIComponent(branch), null, 10);
  if (existing.length) {
    const n = existing.map((p) => p.number).sort((a, b) => a - b)[0];
    await record(n, "Revert #" + n + " of #" + plan.pr + " already exists; recorded (no second revert PR).");
    say({ recorded: n, branch });
    return { recorded: n };
  }

  // The revert is built on main's tip as checked out (the base), and the working copy is put back there afterwards.
  const base = git(["rev-parse", "HEAD"]).stdout.trim();
  if (!/^[0-9a-f]{40}$/.test(base)) throw new Error("no checkout");
  try { return await writeRevert({ gh, git, plan, pull, issue, state, branch, base, record, repo, token, pushUrl, say }); }
  finally { git(["checkout", "-q", "--detach", base]); }
}

async function writeRevert({ gh, git, plan, pull, issue, state, branch, base, record, repo, token, pushUrl, say }) {
  const id = { GIT_AUTHOR_NAME: "modelplan-train", GIT_AUTHOR_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com", GIT_COMMITTER_NAME: "modelplan-train", GIT_COMMITTER_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com" };
  if (git(["switch", "-q", "-C", branch, base]).status !== 0) throw new Error("cannot create " + branch);
  const parents = git(["rev-list", "--parents", "-n", "1", plan.sha]).stdout.trim().split(" ").length - 1;
  const rev = git(["revert", "--no-edit", ...(parents > 1 ? ["-m", "1"] : []), plan.sha], id);
  if (rev.status !== 0) {
    git(["revert", "--abort"]);
    await gh.post("/issues/" + plan.incident + "/comments", { body: "The revert of #" + plan.pr + " does not apply cleanly on main; no PR was opened. The qualified fixer decides." });
    say({ skipped: "revert conflicts" });
    return { skipped: "conflict" };
  }
  // A branch left by an interrupted run (pushed, no PR) is replaced by this fresh revert of the same merge commit.
  const extra = token ? { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader", GIT_CONFIG_VALUE_0: "AUTHORIZATION: basic " + Buffer.from("x-access-token:" + token).toString("base64") } : {};
  const push = git(["push", "-q", "--force", pushUrl, "HEAD:refs/heads/" + branch], extra);
  if (push.status !== 0) throw new Error("push of " + branch + " failed");
  const title = "Revert #" + plan.pr + ": main train red on " + legKeys(plan).join(", ");
  const made = await gh.post("/pulls", { title, head: branch, base: "main",
    body: revertBody({ plan, pull, incidentUrl: issue.html_url, why: state.attribution.why, repo }) });
  try { await gh.post("/issues/" + made.number + "/labels", { labels: ["pipeline", "priority:P0"] }); } catch { /* labels are a convenience */ }
  // Only a PR opened here can attest to this revert. Finding a branch on retry proves no authorship.
  const revertHead = git(["rev-parse", "HEAD"]).stdout.trim();
  await record(made.number, "Opened revert #" + made.number + " of #" + plan.pr + " (unarmed; normal review and checks).", { revertHead, title });
  say({ opened: made.number, branch });
  return { opened: made.number };
}

async function main() {
  const env = process.env;
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan";
  let plan = null;
  try { plan = JSON.parse(env.PLAN ?? ""); } catch { /* invalid */ }
  if (!env.GH_TOKEN) throw new Error("TRAIN_REVERT_TOKEN is not set in the train-revert environment");
  if (!env.GITHUB_TOKEN) throw new Error("GITHUB_TOKEN (the job's read token) is not set");
  await openRevert({ gh: client({ token: env.GH_TOKEN, repo }), reader: client({ token: env.GITHUB_TOKEN, repo }), plan, repo, token: env.GH_TOKEN, say: (o) => console.log(JSON.stringify(o)) });
}

if (import.meta.url === "file://" + process.argv[1]) {
  try { await main(); } catch (e) { console.error(String(e?.message || e)); process.exitCode = 1; }
}
