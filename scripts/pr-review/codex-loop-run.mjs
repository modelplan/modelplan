// SPDX-License-Identifier: MIT
// WP4 review loop, the I/O half (codex-loop.mjs decides). vars.CODEX_LOOP_MODE: unset/off = this does nothing; "shadow" =
// read GitHub and print what would be done; "on" = act. Draft D582(a): the workflow (codex-loop.yml) runs shadow only, with
// the read-only GITHUB_TOKEN. The "on" path is here and tested against a fake API, but arming it needs, after WP3 lands:
// the pr-review environment token in codex-loop.yml (workflow-policy entry), #1478's reviewer App for the approval and thread
// resolution, and D567's slot dispatcher for re-review requests. Until each exists, its action is skipped and logged, which
// fails closed: a blocker stays a blocker and nothing is approved.
//
// Every write re-reads the PR head first and drops the action when the head moved (no decision made for one commit is ever
// applied to another).
import { isTrusted } from "../merge-gates/rules.mjs";
import { requestBody } from "../merge-gates/codex.mjs";
import { ackBody, approvalJob, assignBody, collectFindings, fixListBody, fixListComment, followupIssue, followupMark, followupReply, loopMode, nextStep, readSlots } from "./codex-loop.mjs";

const THREADS_Q = "query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){totalCount nodes{id isResolved resolvedBy{login} comments(first:1){nodes{databaseId author{login}}}}}}}}";

// Reads one PR. threads is null when the GraphQL read fails or is cut (more than 100 threads): the decision is then pending.
export async function readSnapshot({ gh, repo, n, log = () => {} }) {
  const pr = await gh.get("/pulls/" + n);
  const head = String(pr?.head?.sha ?? "");
  const [reviews, reviewComments, comments] = await Promise.all([gh.all("/pulls/" + n + "/reviews"), gh.all("/pulls/" + n + "/comments"), gh.all("/issues/" + n + "/comments")]);
  let threads = null;
  try {
    const [o, r] = String(repo).split("/");
    const t = (await gh.graphql(THREADS_Q, { o, r, n }))?.repository?.pullRequest?.reviewThreads;
    if (t && t.totalCount <= 100) threads = t.nodes.map((x) => ({ id: x.id, resolved: x.isResolved === true, resolvedBy: x.resolvedBy ?? null, comments: x.comments?.nodes ?? [] }));
  } catch (e) { log("#" + n + ": review threads unreadable: " + String(e?.message || e).slice(0, 120)); }
  let ciGreen = null;
  if (/^[0-9a-f]{40}$/.test(head)) {
    try {
      const runs = (await gh.get("/actions/workflows/ci.yml/runs?head_sha=" + head + "&event=pull_request&per_page=20"))?.workflow_runs ?? [];
      const last = [...runs].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0];
      ciGreen = !!last && last.status === "completed" && last.conclusion === "success";
    } catch { ciGreen = null; }
  }
  const appReviews = reviews.filter((r) => String(r?.user?.login ?? "") === "modelplan-reviewer[bot]");
  return { pr, reviews, reviewComments, threads, comments, slots: readSlots(comments), ciGreen, appReviews };
}

// deps: { dispatcher: { reserve({ key, sha, scope, lane, base, fixes }) -> { granted, slot, reason } } | null (D567),
// reviewerApp: { resolve(threadId, body), approve(job) } | null (#1478), trustedLogin } . Returns the list of steps taken
// (shadow: planned) as strings.
export async function act({ gh, repo, n, snap, decision, mode, deps = {}, log = () => {} }) {
  const done = [];
  const say = (s) => { done.push(s); log("#" + n + ": " + s); };
  if (mode === "off") return done;
  const head = snap.pr.head.sha;
  const fs = collectFindings(snap).findings;
  const byId = new Map(fs.map((f) => [f.id, f]));
  const stillHead = async () => (await gh.get("/pulls/" + n))?.head?.sha === head;
  for (const a of decision.actions) {
    if (mode === "shadow") { say("would " + a.kind + (a.finding ? " " + a.finding : "") + (a.key ? " key=" + a.key : "") + (a.sha ? " @ " + a.sha.slice(0, 8) : "")); continue; }
    if (a.kind === "fixlist") {
      const body = fixListBody(n, fs), cur = fixListComment(snap.comments, n);
      if (cur && cur.body === body) continue;
      if (cur) await gh.patch("/issues/comments/" + cur.id, { body }); else await gh.post("/issues/" + n + "/comments", { body });
      say((cur ? "updated" : "posted") + " the fix list");
    } else if (a.kind === "followup") {
      const f = byId.get(a.finding);
      const num = await fileFollowup({ gh, repo, n, f, trustedLogin: deps.trustedLogin });
      await gh.post("/pulls/" + n + "/comments/" + f.commentId + "/replies", { body: followupReply(num) });
      say("follow-up #" + num + " for " + f.id);
    } else if (a.kind === "assign") {
      if (!(await stillHead())) { say("head moved; assignment not posted"); return done; }
      await gh.post("/issues/" + n + "/comments", { body: assignBody(n, head, a.key, a.findings.map((id) => byId.get(id))) });
      say("assigned " + a.findings.length + " blocker(s), key " + a.key);
    } else if (a.kind === "rereview") {
      if (!deps.dispatcher) { say("re-review waits for the D567 slot dispatcher"); continue; }
      if (!(await stillHead())) { say("head moved; no re-review requested"); return done; }
      const r = await deps.dispatcher.reserve({ key: "pr:" + repo + "#" + n, sha: a.sha, scope: "delta", lane: "(codex)", base: a.base, fixes: a.fixes });
      if (!r?.granted) { say("slot refused: " + (r?.reason ?? "no answer")); continue; }
      await gh.post("/issues/" + n + "/comments", { body: requestBody(a.sha) + "\n\nDelta review (slot " + r.slot + " of 2, D567) of " + a.base.slice(0, 8) + ".." + a.sha.slice(0, 8) + ": verify the fixes for " + a.fixes.join(", ") + "; flag only regressions in that range and evidenced credential, privacy or CI-trust risk." });
      say("requested slot " + r.slot + " delta re-review at " + a.sha.slice(0, 8));
    } else if (a.kind === "resolve") {
      if (!deps.reviewerApp) { say("resolving " + a.finding + " waits for the reviewer App (#1478); the thread stays a blocker"); continue; }
      const f = byId.get(a.finding);
      let note = a.why;
      if (a.followup) { const num = await fileFollowup({ gh, repo, n, f, trustedLogin: deps.trustedLogin }); note = "Filed as follow-up #" + num + " (" + a.why + ")."; }
      await deps.reviewerApp.resolve(f.threadId, note);
      say("resolved " + f.id + ": " + note);
    } else if (a.kind === "park") {
      await gh.post("/issues/" + n + "/labels", { labels: ["needs-design"] });
      say("parked for the owner: " + a.reason + " " + (a.findings ?? []).join(","));
    }
  }
  if (decision.approve) {
    const job = approvalJob(n, decision.approve, "https://github.com/" + repo + "/pull/" + n);
    if (mode === "shadow") say("would approve " + job.head.slice(0, 8) + " as " + decision.approve.lane);
    else if (!deps.reviewerApp) say("approval of " + job.head.slice(0, 8) + " waits for the reviewer App (#1478)");
    else if (!(await stillHead())) say("head moved; nothing approved");
    else { await deps.reviewerApp.approve(job); say("approved " + job.head.slice(0, 8)); }
  }
  return done;
}

// One issue per finding: an earlier issue carrying the finding's marker (a pass that died between filing and replying) is reused.
export async function fileFollowup({ gh, repo, n, f, trustedLogin = "guanbear" }) {
  const mark = followupMark(n, f.commentId);
  const mine = await gh.all("/issues?state=all&creator=" + encodeURIComponent(trustedLogin) + "&sort=created&direction=desc", null, 300);
  const old = mine.find((i) => !i.pull_request && isTrusted(i.user) && String(i.body ?? "").includes(mark));
  if (old) return old.number;
  const issue = followupIssue(repo, n, f);
  return (await gh.post("/issues", issue)).number;
}

export async function loopOne({ gh, repo, n, mode, deps, now = Date.now(), log = () => {} }) {
  const snap = await readSnapshot({ gh, repo, n, log });
  if (!deps?.dispatcher) snap.slots = snap.slots.slots.length ? snap.slots : null;
  const decision = nextStep({ ...snap, now });
  log("#" + n + " @ " + String(snap.pr?.head?.sha ?? "").slice(0, 8) + ": " + decision.state + ": " + decision.why);
  const steps = await act({ gh, repo, n, snap, decision, mode, deps, log });
  return { decision, steps };
}

// CLI (codex-loop.yml): PR_INPUT one PR, or every open trusted PR into main.
if (import.meta.url === "file://" + process.argv[1]) {
  const env = process.env;
  const mode = loopMode(env.CODEX_LOOP_MODE);
  const say = (s) => console.log("codex-loop: " + s);
  if (mode === "off") { say("CODEX_LOOP_MODE is off; nothing to do"); process.exit(0); }
  if (mode === "on") { say("CODEX_LOOP_MODE=on is not armed in this workflow (shadow only until WP3 lands and the arming PR wires the tokens)"); process.exit(1); }
  const { client } = await import("../merge-gates/github.mjs");
  const repo = env.GITHUB_REPOSITORY;
  const gh = client({ token: env.GH_TOKEN, repo, api: env.GITHUB_API_URL || "https://api.github.com" });
  const input = String(env.PR_INPUT ?? "").trim();
  const prs = input ? [Number(input)] : (await gh.all("/pulls?state=open&base=main", null, 300)).filter((p) => !p.draft && isTrusted(p.user)).map((p) => p.number);
  for (const n of prs) {
    if (!Number.isInteger(n) || n <= 0) continue;
    try { await loopOne({ gh, repo, n, mode, deps: {}, log: say }); } catch (e) { console.error("codex-loop: #" + n + ": " + String(e?.message || e).slice(0, 200)); }
  }
}
// Re-exported for the coordinator's delivery pass (node -e import): which assignments still need delivering, and the ack line.
export { pendingAssignments } from "./codex-loop.mjs";
export { ackBody };
