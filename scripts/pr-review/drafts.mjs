// SPDX-License-Identifier: MIT
// #2779: a finished draft gets its connector review by program, once per head, and a cleanly reviewed one is marked ready.
// draftStep decides (pure, no I/O); draftPass reads GitHub and acts. codex-loop-run.mjs runs the pass as one matrix entry
// ("drafts") behind vars.CODEX_LOOP_MODE, serialized over all runs by codex-loop.yml's per-entry concurrency group.
//
// Fail closed: whatever cannot be verified neither requests nor marks ready. A step that is due for 60 minutes is reported in
// one comment per head and step ("DRAFT-OVERDUE: <request|review|ready> @ <sha>").
import { readFileSync } from "node:fs";
import { codexReview, codexState, outdatedCodexThreads, readThreads, requestBody, requestMark } from "../merge-gates/codex.mjs";
import { designTouch, designVerdict, feed, GATE_PATH, isTrusted, latestRuns, parseDesignConf, prPaths, prRunScope, verdicts } from "../merge-gates/rules.mjs";
import { parseVisualChange } from "../merge-gates/visual.mjs";

export const DRAFTS = "drafts";
export const DEADLINE_MS = 60 * 60 * 1000;
// Event runs look only at drafts that changed recently (three deadlines), which keeps their API use small.
export const RECENT_MS = 3 * DEADLINE_MS;
const HOLD_LABELS = ["hold", "overlap", "parked", "later"];
const conf = parseDesignConf(readFileSync(new URL("../merge-gates/design-paths.conf", import.meta.url), "utf8"));
const firstLine = (body) => String(body ?? "").split("\n")[0].trim();
const time = (t) => Date.parse(t ?? "") || 0;

export const reportLine = (step, head) => `DRAFT-OVERDUE: ${step} @ ${head}`;
const reported = (comments, step, head) => comments.some((c) => isTrusted(c.user) && firstLine(c.body) === reportLine(step, head));

// Drafts this program may touch at all, from the fields the pull request list already carries.
export const eligibleDraft = (pr) => pr.state === "open" && pr.draft === true && pr.base?.ref === "main" && isTrusted(pr.user) &&
  !!pr.head?.repo?.full_name && pr.head.repo.full_name === pr.base.repo?.full_name && !pr.labels?.some((l) => HOLD_LABELS.includes(l.name));

// The checks of the head: the latest pull_request run of every workflow and every commit status except the merge gate's own (it
// stays pending on a draft). { state: green|open, since: when ci passed, headAt: when the head's first run was created }.
export function draftChecks(pr, runs, statuses) {
  const mine = runs.filter((r) => r.event === "pull_request" && prRunScope(pr)(r));
  const latest = latestRuns(mine, () => true, { keepCancelled: true });
  const ci = latest.find((r) => String(r.path ?? "").split("@")[0] === ".github/workflows/ci.yml");
  const green = ci?.conclusion === "success" && latest.every((r) => r.status === "completed" && ["success", "skipped", "neutral"].includes(r.conclusion)) &&
    statuses.every((s) => s.context === "modelplan-gates" || s.state === "success");
  return { state: green ? "green" : "open", since: time(ci?.updated_at), headAt: Math.min(...mine.map((r) => time(r.created_at))) };
}

// A cloud attempt ends with a trusted "CLOUD-END key=<issue> turn=<t> branch=<b> sha=<head|none> state=<DONE|BLOCKED>" comment on
// its issue; the branch name carries the issue number. Starts are not recorded publicly, so only an end record that names this
// exact head counts as "no attempt is running"; no record, an older head or BLOCKED does not.
const END_RE = /^CLOUD-END key=(\d+) turn=\S+ branch=(\S+) sha=([0-9a-f]{40}|none) state=(DONE|BLOCKED)$/;
export const branchIssues = (ref) => [...new Set([...String(ref ?? "").matchAll(/(?<![0-9a-z])[1-9][0-9]{2,}(?![0-9a-z])/gi)].map((m) => Number(m[0])))];
export function cloudEnd(pr, issues) {
  const ends = issues.flatMap((i) => i.comments.filter((c) => isTrusted(c.user)).map((c) => ({ c, m: END_RE.exec(firstLine(c.body)) })))
    .filter((x) => x.m?.[2] === pr.head.ref).sort((a, b) => time(a.c.created_at) - time(b.c.created_at) || a.c.id - b.c.id);
  const last = ends.at(-1);
  if (!last) return { problem: "no CLOUD-END record names this branch, so a running cloud attempt cannot be ruled out", at: 0, body: "" };
  const done = last.m[3] === pr.head.sha && last.m[4] === "DONE";
  return { problem: done ? null : "the newest CLOUD-END record of this branch does not name this head as DONE; a cloud attempt may be running", at: time(last.c.created_at), body: String(last.c.body) };
}

// The first request for this head: requestBody's marker, or a hand-written "@codex review" posted since the head exists.
export function requestedAt(comments, head, headAt) {
  const times = comments.filter((c) => isTrusted(c.user) && (String(c.body ?? "").includes(requestMark(head)) ||
    /^@codex review\b/i.test(firstLine(c.body)) && !String(c.body).includes("<!-- codex-review-request:") && time(c.created_at) >= headAt)).map((c) => time(c.created_at));
  return times.length ? Math.min(...times) : null;
}

// Conditions people write into the description or the attempt's report. They cannot be verified here, so they stop the marking.
const STATED = /\bdraft (?:until|till|while)\b|\b(?:keep|stays?|remains?|leave)\b[^.\n]{0,40}\bdraft\b|\b(?:do not|don't|must not) (?:merge|land|mark)\b|\b(?:blocked by|depends on|waits? for|stacks? on) #\d+|\b(?:lands?|merges?) (?:only )?after\b/i;
const NEEDS_ARCHITECTURE = /\bprocess change\b[\s:*]*yes\b|\barchitecture (?:review|pass)\b/i;

// What still keeps a cleanly reviewed draft from being ready (empty = nothing).
function readyProblems({ pr, items, files, reviews, issues, end, readyCount, readyLimit }) {
  const head = pr.head.sha, out = [];
  const lanes = verdicts(items, head, []);
  if ([...lanes.values()].includes("block")) out.push("a blocking verdict stands at this head");
  const states = new Map(reviews.filter((r) => ["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(r.state)).map((r) => [r.user?.id, r.state]));
  if ([...states.values()].includes("CHANGES_REQUESTED")) out.push("a review requests changes");
  const complete = Array.isArray(files) && files.length > 0 && files.length === pr.changed_files;
  if (!complete) out.push("the changed files could not be read completely");
  const declared = parseVisualChange(pr.body);
  const visual = !complete || designTouch(files, conf).touching || declared.areas.length > 0;
  if (visual && designVerdict(items, head, []) !== "pass") out.push("visible change without a machine-readable designer pass (DESIGN: pass @ head)");
  const gated = !complete || prPaths(files).some((p) => GATE_PATH.test(p)) || [pr.body, ...issues.map((i) => i.body)].some((b) => NEEDS_ARCHITECTURE.test(String(b ?? "")));
  if (gated && lanes.get("(astra)") !== "merge") out.push("needs an architecture pass; none is recorded as VERDICT: merge @ head (astra)");
  if (STATED.test(String(pr.body ?? "")) || STATED.test(end.body)) out.push("the description or the attempt's report states a condition that a program cannot check");
  const limit = /^[1-9][0-9]*$/.test(String(readyLimit ?? "").trim()) ? Number(readyLimit) : null;
  if (limit === null) out.push("no limit of ready pull requests is set (vars.READY_PR_LIMIT)");
  else if (!Number.isInteger(readyCount) || readyCount >= limit) out.push(`the limit of ready pull requests is reached (${readyCount} of ${limit})`);
  return out;
}

// snap: readDraft's shape. Returns { action: none|request|ready|report, step, why, since }.
export function draftStep(snap) {
  const { pr, comments = [], runs = [], statuses = [], issues = [], now } = snap;
  const none = (why) => ({ action: "none", why });
  if (!eligibleDraft(pr)) return none("not an open, unheld, trusted draft into main");
  if (pr.mergeable === false) return none("conflicts with main");
  const head = pr.head.sha;
  const checks = draftChecks(pr, runs, statuses);
  if (checks.state !== "green") return none("checks of the head are not all green");
  const late = (step, since, why) => now - since >= DEADLINE_MS && !reported(comments, step, head) ? { action: "report", step, why, since } : none(why);
  const st = codexState(comments), asked = requestedAt(comments, head, checks.headAt), end = cloudEnd(pr, issues);
  const here = st?.sha === head;
  if (!here && asked === null) {
    const since = Math.max(checks.since, end.at);
    if (st?.unreadable) return late("request", since, "the connector's review state is unreadable");
    if (pr.mergeable !== true) return late("request", since, "GitHub has not computed whether the branch merges");
    return end.problem ? late("request", since, end.problem) : { action: "request", step: "request", why: "complete draft without a review request at this head", since };
  }
  if (!here || st.status !== "completed") return late("review", asked ?? time(st.at), "the connector has not finished a review of this head");
  const { reviewComments = [], threads = null } = snap;
  const since = Math.max(time(st.at), checks.since, end.at);
  if (!Array.isArray(threads)) return late("ready", since, "review threads unreadable");
  const superseded = new Set(outdatedCodexThreads({ comments, head, reviewComments, threads }));
  if (threads.some((t) => t.resolved !== true && !superseded.has(t))) return none("the review has open findings");
  const review = codexReview({ comments, reviewComments, threads, head, strictSummary: true });
  if (review.state === "block") return none("the review has open findings: " + review.why);
  const problems = [...(review.state === "pass" ? [] : [review.why]), ...(pr.mergeable === true ? [] : ["GitHub has not computed whether the branch merges"]),
    ...(end.problem ? [end.problem] : []), ...readyProblems({ ...snap, items: feed(comments, snap.reviews ?? []), reviews: snap.reviews ?? [], issues, end })];
  return problems.length ? late("ready", since, problems.join("; ")) : { action: "ready", step: "ready", why: "clean review at this head and no other condition", since };
}

const openPrs = (gh) => gh.all("/pulls?state=open&base=main", null, 1000);

// One draft, read fresh. The review details are read only when the connector finished a review of this head.
export async function readDraft({ gh, repo, n, readyLimit, now, log = () => {} }) {
  const pr = await gh.get("/pulls/" + n);
  if (!eligibleDraft(pr) || pr.mergeable === false) return { pr, now };
  const head = pr.head.sha;
  const [comments, runs, status, issues] = await Promise.all([gh.all(`/issues/${n}/comments`), gh.all(`/actions/runs?head_sha=${head}&event=pull_request`, "workflow_runs"),
    gh.get(`/commits/${head}/status?per_page=100`), Promise.all(branchIssues(pr.head.ref).map(async (i) => {
      // A number in a branch name need not be an issue.
      try { return { number: i, body: (await gh.get("/issues/" + i)).body, comments: await gh.all(`/issues/${i}/comments`) }; }
      catch (e) { if (/HTTP (404|410)/.test(String(e))) return { number: i, body: "", comments: [] }; throw e; }
    }))]);
  const snap = { pr, comments, runs, statuses: status?.statuses ?? [], issues, readyLimit, now };
  const st = codexState(comments);
  if (st?.sha !== head || st.status !== "completed") return snap;
  const threads = readThreads(gh, repo, n).catch((e) => { log(`#${n}: review threads unreadable: ${String(e?.message || e).slice(0, 120)}`); return null; });
  const [reviews, reviewComments, files, open] = await Promise.all([gh.all(`/pulls/${n}/reviews`), gh.all(`/pulls/${n}/comments`), gh.all(`/pulls/${n}/files`), openPrs(gh)]);
  return { ...snap, reviews, reviewComments, files, threads: await threads, readyCount: open.filter((p) => !p.draft).length };
}

const READY_M = "mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{isDraft}}}";
export async function draftOne({ gh, repo, n, mode, readyLimit, now = Date.now(), log = () => {} }) {
  const read = () => readDraft({ gh, repo, n, readyLimit, now, log });
  const step = draftStep(await read());
  log(`#${n} draft: ${step.action}${step.step ? " " + step.step : ""}: ${step.why}`);
  if (step.action === "none" || mode !== "on") return step;
  // Decide again on fresh reads right before the write: a push, a hold, a request by hand or a new verdict stops it.
  const snap = await read(), again = draftStep(snap);
  if (again.action !== step.action || again.step !== step.step) { log(`#${n} draft: state changed; nothing written`); return again; }
  // No automatic retry: a comment that landed despite an error answer is found by the next pass instead of being posted twice.
  const comment = (body) => gh.post(`/issues/${n}/comments`, { body }, { retry: false });
  const report = (why) => comment(`${reportLine(step.step, snap.pr.head.sha)}\n\nThis step is due for more than 60 minutes and the program did not take it: ${why}.`);
  if (again.action === "request") await comment(requestBody(snap.pr.head.sha));
  else if (again.action === "report") await report(again.why);
  else {
    try {
      if ((await gh.graphql(READY_M, { id: snap.pr.node_id }))?.markPullRequestReadyForReview?.pullRequest?.isDraft !== false) throw new Error("GitHub did not confirm it");
    } catch (e) {
      // GitHub's own text stays in the run log.
      if (now - again.since >= DEADLINE_MS && !reported(snap.comments, "ready", snap.pr.head.sha)) await report("GitHub refused or did not confirm marking it ready");
      throw e;
    }
  }
  return again;
}

// Every eligible draft, one after the other (the ready limit is counted fresh before each marking). Returns the number of
// drafts whose pass failed.
export async function draftPass({ gh, repo, mode, readyLimit, recentOnly = false, now = Date.now(), log = () => {} }) {
  if (mode === "off") return 0;
  let failed = 0;
  for (const p of (await openPrs(gh)).filter((x) => eligibleDraft(x) && (!recentOnly || now - time(x.updated_at) <= RECENT_MS))) {
    try { await draftOne({ gh, repo, n: p.number, mode, readyLimit, now, log }); }
    catch (e) { failed++; log(`#${p.number} draft: ${String(e?.message || e).slice(0, 200)}`); }
  }
  return failed;
}
