// SPDX-License-Identifier: MIT
// WP4 review loop, the I/O half (codex-loop.mjs decides). vars.CODEX_LOOP_MODE: unset/off = this does nothing; "shadow" =
// read GitHub and print what would be done; "on" = act. Shadow runs with the read-only GITHUB_TOKEN; "on" runs in
// codex-loop.yml's worker-on job with the comment token and the reviewer App token (WP4 arming, D711). D567's slot
// dispatcher is not wired: its action is skipped and logged, which fails closed: a blocker stays a blocker.
//
// Every write re-reads the PR head first and stops the pass when the head moved (no decision made for one commit is ever
// applied to another). One worker per PR at a time (deps.lock; in Actions, the worker job's per-PR concurrency group).
import { feed, isTrusted, TRUSTED } from "../merge-gates/rules.mjs";
import { prRoute } from "./sol.mjs";
import { CLEARED_RE, clearedBody, requestBody } from "../merge-gates/codex.mjs";
import { isReviewerApp } from "../merge-gates/rules.mjs";
import { appJobProblem, appReviewRequest } from "./app.mjs";
import { DRAFTS, draftPass } from "./drafts.mjs";
import { ackBody, approvalJob, assignBody, collectFindings, fixListBody, fixListComment, followupIssue, followupMark, followupReply, loopMode, nextStep, readSlots, resultBody } from "./codex-loop.mjs";

const THREADS_Q = "query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){totalCount nodes{id isResolved resolvedBy{login databaseId} comments(first:1){nodes{databaseId author{login}}}}}}}}";

// Reads one PR. threads is null when the GraphQL read fails or is cut (more than 100 threads): the decision is then pending.
export async function readSnapshot({ gh, repo, n, log = () => {} }) {
  const pr = await gh.get("/pulls/" + n);
  const head = String(pr?.head?.sha ?? "");
  const [reviews, reviewComments, comments] = await Promise.all([gh.all("/pulls/" + n + "/reviews"), gh.all("/pulls/" + n + "/comments"), gh.all("/issues/" + n + "/comments")]);
  let threads = null;
  try {
    const [o, r] = String(repo).split("/");
    const t = (await gh.graphql(THREADS_Q, { o, r, n }))?.repository?.pullRequest?.reviewThreads;
    if (t && t.totalCount <= 100) threads = t.nodes.map((x) => ({ id: x.id, resolved: x.isResolved, resolvedBy: x.resolvedBy ?? null, comments: x.comments?.nodes ?? [] }));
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

// deps: { dispatcher: { reserve({ key, sha, scope, lane, base, fixes, escape }) -> { granted, slot, reason }, release?(grant) }
// | null (D567), reviewerApp: { resolve({ n, threadId, commentId, body }), approve(job) } | null (#1478; reviewerAppClient below),
// trustedLogin, lock(n, fn) }.
// Every write is preceded by a fresh read of the PR head; the first time it moved, the pass stops (nothing decided for one
// commit is written for another). Returns the list of steps taken (shadow: planned) as strings.
export async function act({ gh, repo, n, snap, decision, mode, deps = {}, log = () => {} }) {
  const done = [];
  const say = (s) => { done.push(s); log("#" + n + ": " + s); };
  if (mode === "off") return done;
  const head = snap.pr.head.sha;
  const fs = collectFindings(snap).findings;
  const byId = new Map(fs.map((f) => [f.id, f]));
  const fresh = async (what) => {
    if ((await gh.get("/pulls/" + n))?.head?.sha === head) return true;
    say("head moved; stopped before " + what);
    return false;
  };
  for (const a of decision.actions) {
    if (mode === "shadow") { say("would " + a.kind + (a.finding ? " " + a.finding : "") + (a.key ? " key=" + a.key : "") + (a.sha ? " @ " + a.sha.slice(0, 8) : "")); continue; }
    if (a.kind === "fixlist") {
      const body = fixListBody(n, fs), cur = fixListComment(snap.comments, n);
      if (cur && cur.body === body) continue;
      if (!(await fresh("the fix list"))) return done;
      if (cur) await gh.patch("/issues/comments/" + cur.id, { body }); else await gh.post("/issues/" + n + "/comments", { body });
      say((cur ? "updated" : "posted") + " the fix list");
    } else if (a.kind === "slotresult") {
      if (!(await fresh("the slot result"))) return done;
      await gh.post("/issues/" + n + "/comments", { body: resultBody(a.slot, a.sha, a.outcome, a.lane, a.covered) });
      say("recorded slot " + a.slot + " answer: " + a.outcome);
    } else if (a.kind === "followup") {
      const f = byId.get(a.finding);
      if (!(await fresh("follow-up " + f.id))) return done;
      const num = await fileFollowup({ gh, repo, n, f, trustedLogin: deps.trustedLogin, fresh });
      if (num == null || !(await fresh("the follow-up reply for " + f.id))) return done;
      await gh.post("/pulls/" + n + "/comments/" + f.commentId + "/replies", { body: followupReply(num) });
      say("follow-up #" + num + " for " + f.id);
    } else if (a.kind === "assign") {
      if (!(await fresh("the assignment"))) return done;
      await gh.post("/issues/" + n + "/comments", { body: assignBody(n, head, a.key, a.findings.map((id) => byId.get(id))) });
      say("assigned " + a.findings.length + " blocker(s), key " + a.key);
    } else if (a.kind === "rereview") {
      if (!deps.dispatcher) { say("re-review waits for the D567 slot dispatcher"); continue; }
      if (!(await fresh("the slot reservation"))) return done;
      const r = await deps.dispatcher.reserve({ key: "pr:" + repo + "#" + n, sha: a.sha, scope: "delta", lane: "(codex)", base: a.base, fixes: a.fixes, escape: a.escape ?? null });
      if (!r?.granted) { say("slot refused: " + (r?.reason ?? "no answer")); continue; }
      // A push between the reservation and the request: no request; the reservation is handed back (no reviewer attempt was
      // accepted, D567 4.4).
      if (!(await fresh("the re-review request"))) { await deps.dispatcher.release?.(r); return done; }
      await gh.post("/issues/" + n + "/comments", { body: requestBody(a.sha) + "\n\nDelta review (slot " + r.slot + ", D567" + (a.escape ? "; D569 escape " + a.escape.commentId : "") + ") of " + a.base.slice(0, 8) + ".." + a.sha.slice(0, 8) + ": verify the fixes for " + a.fixes.join(", ") + "; flag only regressions in that range and evidenced credential, privacy or CI-trust risk." });
      say("requested slot " + r.slot + " delta re-review at " + a.sha.slice(0, 8));
    } else if (a.kind === "resolve") {
      if (!deps.reviewerApp) { say("resolving " + a.finding + " waits for the reviewer App (#1478); the thread stays a blocker"); continue; }
      const f = byId.get(a.finding);
      let note = a.why;
      if (a.followup) {
        if (!(await fresh("follow-up " + f.id))) return done;
        const num = await fileFollowup({ gh, repo, n, f, trustedLogin: deps.trustedLogin, fresh });
        if (num == null) return done;
        note = "Filed as follow-up #" + num + " (" + a.why + ").";
      }
      if (!(await fresh("resolving " + f.id))) return done;
      await deps.reviewerApp.resolve({ n, threadId: f.threadId, commentId: f.commentId, body: clearedBody(f.commentId, note) });
      say("resolved " + f.id + ": " + note);
    } else if (a.kind === "park") {
      if (!(await fresh("parking"))) return done;
      await gh.post("/issues/" + n + "/labels", { labels: ["needs-design"] });
      say("parked for the owner: " + a.reason + " " + (a.findings ?? []).join(","));
    }
  }
  if (decision.approve) {
    const job = approvalJob(n, decision.approve, "https://github.com/" + repo + "/pull/" + n);
    if (mode === "shadow") say("would approve " + job.head.slice(0, 8) + " as " + decision.approve.lane);
    else if (!deps.reviewerApp) say("approval of " + job.head.slice(0, 8) + " waits for the reviewer App (#1478)");
    else if (await fresh("the approval")) { await deps.reviewerApp.approve(job); say("approved " + job.head.slice(0, 8)); }
  }
  return done;
}

// The reviewer App's side of the loop (V3-4), given a client on the App's installation token (pull_requests: write). It is the
// only writer of the gate's clearing record: resolve() posts the CODEX-CLEARED reply in the finding's own thread and checks
// the API's answer (authored by the App's pinned bot user, in that thread, naming that finding), then resolves the thread.
// The reply is the record the gate reads (codex.mjs appCleared); resolving is for people reading the PR, so a failed resolve
// mutation is logged and the record still stands. A reply that is not provably the App's throws (nothing is cleared).
export function reviewerAppClient({ gh, log = () => {} }) {
  return {
    async resolve({ n, threadId, commentId, body }) {
      if (!Number.isInteger(n) || !Number.isInteger(commentId) || CLEARED_RE.exec(String(body ?? "").split("\n")[0])?.[1] !== String(commentId)) throw new Error("reviewer App: bad clearance");
      const r = await gh.post("/pulls/" + n + "/comments/" + commentId + "/replies", { body });
      if (!isReviewerApp(r?.user) || r?.in_reply_to_id !== commentId) throw new Error("reviewer App: the clearance was not posted as " + REVIEWER_LOGIN + " in thread " + commentId);
      if (threadId) {
        try { await gh.graphql("mutation($t:ID!){resolveReviewThread(input:{threadId:$t}){thread{isResolved}}}", { t: threadId }); }
        catch (e) { log("#" + n + ": thread " + threadId + " not resolved (the clearance reply stands): " + String(e?.message || e).slice(0, 120)); }
      }
      return r;
    },
    async approve(job) {
      const problem = appJobProblem(job);
      if (problem) throw new Error("reviewer App: " + problem);
      const r = await gh.post("/pulls/" + job.pr + "/reviews", appReviewRequest(job));
      if (!isReviewerApp(r?.user) || r?.commit_id !== job.head) throw new Error("reviewer App: the review is not the App's at " + job.head);
      return r;
    },
  };
}
const REVIEWER_LOGIN = "modelplan-reviewer[bot]";

// The two clients of an "on" run (codex-loop.yml's worker-on job): gh on the comment token (GH_TOKEN) for fix lists, records,
// issues and labels; reviewerApp on the App's installation token (REVIEWER_APP_TOKEN) for resolution and approval. Both tokens
// are required and must differ, so the App's authority is never the comment account's.
export function armedClients(env, makeClient) {
  if (!env.GH_TOKEN) throw new Error("GH_TOKEN (the comment token) is missing");
  if (!env.REVIEWER_APP_TOKEN) throw new Error("REVIEWER_APP_TOKEN (the reviewer App installation token) is missing");
  if (env.GH_TOKEN === env.REVIEWER_APP_TOKEN) throw new Error("the comment token and the App token must be distinct");
  const gh = makeClient({ token: env.GH_TOKEN });
  return { gh, reviewerApp: reviewerAppClient({ gh: makeClient({ token: env.REVIEWER_APP_TOKEN }) }) };
}

// One issue per finding. Before filing, an issue carrying the finding's marker is reused; after filing, the list is read again
// and if an older issue with the marker exists (a racing worker), ours is closed as a duplicate and the older one is used.
const markedIssues = async (gh, mark, trustedLogin) => (await gh.all("/issues?state=all&creator=" + encodeURIComponent(trustedLogin) + "&sort=created&direction=desc", null, 300))
  .filter((i) => !i.pull_request && isTrusted(i.user) && i.state !== "closed" && String(i.body ?? "").includes(mark)).sort((a, b) => a.number - b.number);
// fresh(): the caller's head check, run right before the issue is created and right before a duplicate is closed; when the
// head moved it returns null and writes nothing more.
export async function fileFollowup({ gh, repo, n, f, trustedLogin = TRUSTED.login, fresh = async () => true }) {
  const mark = followupMark(n, f.commentId);
  const old = (await markedIssues(gh, mark, trustedLogin))[0];
  if (old) return old.number;
  if (!(await fresh("creating follow-up " + f.id))) return null;
  const mine = (await gh.post("/issues", followupIssue(repo, n, f))).number;
  const first = (await markedIssues(gh, mark, trustedLogin))[0];
  if (first && first.number < mine) {
    if (!(await fresh("closing duplicate follow-up #" + mine))) return null;
    await gh.patch("/issues/" + mine, { state: "closed", state_reason: "not_planned" });
    return first.number;
  }
  return mine;
}

// One worker per PR at a time (deps.lock). In Actions the worker job's concurrency group codex-loop-pr-<n> is that lock for
// both the review event and the hourly sweep; memoryLock() is the same contract in one process.
export function memoryLock() {
  const tails = new Map();
  return (n, fn) => {
    const prev = tails.get(n) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    tails.set(n, run.catch(() => {}));
    return run;
  };
}

export async function loopOne({ gh, repo, n, mode, deps = {}, now = Date.now(), log = () => {} }) {
  const work = async () => {
    const snap = await readSnapshot({ gh, repo, n, log });
    if (!deps.dispatcher && !snap.slots.slots.length) snap.slots = null;
    try {
      const files = await gh.all("/pulls/" + n + "/files");
      snap.route = prRoute(snap.pr, files, feed(snap.comments, snap.reviews), true, ["off", "minimal"].includes(process.env.LOCAL_REVIEW_SCOPE) ? process.env.LOCAL_REVIEW_SCOPE : null);
    } catch (e) { snap.route = null; log("#" + n + ": routing unreadable: " + String(e?.message || e).slice(0, 120)); }
    const decision = nextStep({ ...snap, now });
    log("#" + n + " @ " + String(snap.pr?.head?.sha ?? "").slice(0, 8) + ": " + decision.state + ": " + decision.why);
    const steps = await act({ gh, repo, n, snap, decision, mode, deps, log });
    return { decision, steps };
  };
  return deps.lock ? deps.lock(n, work) : work();
}

// CLI (codex-loop.yml): PR_INPUT one PR, or every open trusted PR into main.
if (import.meta.url === "file://" + process.argv[1]) {
  const env = process.env;
  const mode = loopMode(env.CODEX_LOOP_MODE);
  const say = (s) => console.log("codex-loop: " + s);
  if (mode === "off") { say("CODEX_LOOP_MODE is off; nothing to do"); process.exit(0); }
  const { client } = await import("../merge-gates/github.mjs");
  const repo = env.GITHUB_REPOSITORY;
  const api = env.GITHUB_API_URL || "https://api.github.com";
  // "on" acts: the comment token writes the records, the App token (a second client) only resolves and approves. A missing
  // token stops before any request. D567's dispatcher is not wired: without it no slot 2 is requested (fails closed).
  let gh, deps = {};
  if (mode === "on" && !process.argv.includes("--list")) {
    try { const a = armedClients(env, (o) => client({ ...o, repo, api })); gh = a.gh; deps = { reviewerApp: a.reviewerApp }; }
    catch (e) { say("CODEX_LOOP_MODE=on needs its tokens: " + String(e?.message || e)); process.exit(1); }
  } else gh = client({ token: env.GH_TOKEN, repo, api });
  const input = String(env.PR_INPUT ?? "").trim();
  const prs = input ? [input === DRAFTS ? DRAFTS : Number(input)] : (await gh.all("/pulls?state=open&base=main", null, 300)).filter((p) => !p.draft && isTrusted(p.user)).map((p) => p.number).concat(DRAFTS);
  // Plan job: the PRs to reconcile, one matrix worker each (the event's PR, or every open trusted PR for the sweep).
  if (process.argv.includes("--list")) {
    const list = JSON.stringify(prs.filter((n) => n === DRAFTS || Number.isInteger(n) && n > 0));
    if (env.GITHUB_OUTPUT) (await import("node:fs")).appendFileSync(env.GITHUB_OUTPUT, "prs=" + list + "\n");
    say("PRs: " + list);
    process.exit(0);
  }
  for (const n of prs) {
    if (n === DRAFTS) {
      // An event run looks at the recently changed drafts only; the sweep looks at all of them. A failed draft makes the run red.
      const failed = await draftPass({ gh, repo, mode, readyLimit: env.READY_PR_LIMIT, recentOnly: env.GITHUB_EVENT_NAME === "workflow_run", log: say });
      if (failed) process.exitCode = 1;
      continue;
    }
    if (!Number.isInteger(n) || n <= 0) continue;
    try { await loopOne({ gh, repo, n, mode, deps, log: say }); } catch (e) { console.error("codex-loop: #" + n + ": " + String(e?.message || e).slice(0, 200)); }
  }
}
// Re-exported for the coordinator's delivery pass (node -e import): which assignments still need delivering, and the ack line.
export { pendingAssignments } from "./codex-loop.mjs";
export { ackBody };
