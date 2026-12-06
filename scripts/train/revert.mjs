// SPDX-License-Identifier: MIT
// D587 WP3: open ONE revert pull request for a culprit that scripts/train/red.mjs proved (its revert plan), through the
// normal review and checks. Run by train-ok.yml's revert job (TRAIN_REVERT=on, environment train-revert) from main.
// The plan is re-verified against GitHub before anything is written: the PR merged into main as exactly that merge
// commit, the incident is open, still names that culprit and has no revert yet, and no revert branch or PR exists for it.
// The revert is "git revert" of the merge commit on top of current main; one that does not apply cleanly opens nothing
// and is reported on the incident. The PR carries the original PR's Reference/Ported/Scenarios lines and the evidence.
//   node scripts/train/revert.mjs     PLAN (json), GH_TOKEN (an author token: contents + pull requests write),
//                                     GITHUB_REPOSITORY; main's git history in the working directory
import { spawnSync } from "node:child_process";
import { client } from "../merge-gates/github.mjs";
import { LABEL, REVERT_BRANCH, parseState, renderIncident } from "./red.mjs";

const SHA_RE = /^[0-9a-f]{40}$/;
export function validPlan(p) {
  return !!p && Number.isSafeInteger(p.pr) && p.pr > 0 && Number.isSafeInteger(p.incident) && p.incident > 0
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

export function revertBody({ plan, pull, incidentUrl, why, repo }) {
  return [
    "Reverts #" + plan.pr + " (merge " + plan.sha + "). The main train (D587 WP3) is red since " + plan.red.slice(0, 12) + " on " + plan.legs.join(", ") + "; green is " + plan.green.slice(0, 12) + ".",
    "",
    ...carriedLines(pull.body, plan.pr),
    "NEW-PR-REASON: train revert (D587 WP3, incident " + incidentUrl + ")",
    "",
    "Attribution: " + why,
    "",
    "Opened automatically and unarmed: it goes through the normal review and checks. A green train after it merges closes the incident; if the train stays red the revert did not recover it and the fixer re-lands #" + plan.pr + " (no second automatic revert).",
    "",
    "Train: https://github.com/" + repo + "/commit/" + plan.red,
  ].join("\n");
}

function git(args, extraEnv = {}) { return spawnSync("git", args, { encoding: "utf8", env: { ...process.env, ...extraEnv }, maxBuffer: 64 << 20 }); }

async function main() {
  const env = process.env;
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan";
  const say = (o) => console.log(JSON.stringify(o));
  let plan = null;
  try { plan = JSON.parse(env.PLAN ?? ""); } catch { /* invalid */ }
  if (!validPlan(plan)) throw new Error("invalid revert plan");
  if (!env.GH_TOKEN) throw new Error("TRAIN_REVERT_TOKEN is not set in the train-revert environment");
  const gh = client({ token: env.GH_TOKEN, repo });
  const branch = REVERT_BRANCH(plan.pr, plan.sha);

  const issue = await gh.get("/issues/" + plan.incident);
  const state = parseState(issue?.body);
  if (issue.state !== "open" || !(issue.labels ?? []).some((l) => (l.name ?? l) === LABEL) || !state || state.revertPr
    || state.attribution?.kind !== "culprit" || state.attribution.culprit.pr !== plan.pr || state.attribution.culprit.sha !== plan.sha || state.red !== plan.red) {
    say({ skipped: "incident " + plan.incident + " no longer asks for this revert" });
    return;
  }
  const pull = await gh.get("/pulls/" + plan.pr);
  if (!pull.merged || pull.merge_commit_sha !== plan.sha || pull.base?.ref !== "main") throw new Error("#" + plan.pr + " did not merge into main as " + plan.sha);
  if (git(["merge-base", "--is-ancestor", plan.sha, "HEAD"]).status !== 0) throw new Error(plan.sha + " is not on main");
  const owner = repo.split("/")[0];
  const existing = await gh.all("/pulls?state=all&head=" + owner + ":" + encodeURIComponent(branch), null, 10);
  let exists = existing.length > 0;
  if (!exists) { try { await gh.get("/git/ref/heads/" + branch); exists = true; } catch (e) { if (!/HTTP 404/.test(String(e?.message))) throw e; } }
  if (exists) { say({ skipped: "revert branch or PR already exists", branch, pr: existing[0]?.number ?? null }); return; }

  const id = { GIT_AUTHOR_NAME: "modelplan-train", GIT_AUTHOR_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com", GIT_COMMITTER_NAME: "modelplan-train", GIT_COMMITTER_EMAIL: "41898282+github-actions[bot]@users.noreply.github.com" };
  if (git(["switch", "-q", "-c", branch, "HEAD"]).status !== 0) throw new Error("cannot create " + branch);
  const parents = git(["rev-list", "--parents", "-n", "1", plan.sha]).stdout.trim().split(" ").length - 1;
  const rev = git(["revert", "--no-edit", ...(parents > 1 ? ["-m", "1"] : []), plan.sha], id);
  if (rev.status !== 0) {
    git(["revert", "--abort"]);
    await gh.post("/issues/" + plan.incident + "/comments", { body: "The revert of #" + plan.pr + " does not apply cleanly on main; no PR was opened. The qualified fixer decides." });
    say({ skipped: "revert conflicts" });
    return;
  }
  const auth = "AUTHORIZATION: basic " + Buffer.from("x-access-token:" + env.GH_TOKEN).toString("base64");
  const push = git(["push", "-q", "https://github.com/" + repo + ".git", "HEAD:refs/heads/" + branch], { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader", GIT_CONFIG_VALUE_0: auth });
  if (push.status !== 0) throw new Error("push of " + branch + " failed");
  const made = await gh.post("/pulls", { title: "Revert #" + plan.pr + ": main train red on " + plan.legs.join(", "), head: branch, base: "main",
    body: revertBody({ plan, pull, incidentUrl: issue.html_url, why: state.attribution.why, repo }) });
  try { await gh.post("/issues/" + made.number + "/labels", { labels: ["pipeline", "priority:P0"] }); } catch { /* labels are a convenience */ }
  const next = { ...state, revertPr: made.number };
  await gh.patch("/issues/" + plan.incident, { body: renderIncident(next, repo) });
  await gh.post("/issues/" + plan.incident + "/comments", { body: "Opened revert #" + made.number + " of #" + plan.pr + " (unarmed; normal review and checks)." });
  say({ opened: made.number, branch });
}

if (import.meta.url === "file://" + process.argv[1]) {
  try { await main(); } catch (e) { console.error(String(e?.message || e)); process.exitCode = 1; }
}
