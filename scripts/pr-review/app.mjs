// SPDX-License-Identifier: MIT
// WP4 (D552): the native review the modelplan-reviewer GitHub App submits beside the VERDICT comment. Pure functions; the
// I/O is app-review.mjs. While the switch vars.REVIEWER_APP_PRS is unset nothing here runs and the VERDICT comment is the
// only review record; the comment stays the gate's input either way (rules.mjs reads the App review as the same lane's
// VERDICT, so both agree by construction).
// #3036: while vars.REVIEW_RESULT_MODE is "on", submitDecision (below) is the one place that decides and submits a counting review.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import * as G from "../merge-gates/git.mjs";
import { codexReview, codexState, findingSeverity, isCodexBot, readCodexForLoop, readDataSyncEvidence, resolverRule } from "../merge-gates/codex.mjs";
import { MAIN_REF as MAIN, completeList } from "../merge-gates/native-stacks.mjs";
import { resolveCitations } from "../merge-gates/port-refs.mjs";
import { APP_DECISION_RE, APP_REVIEW_LANES, CLAUDE_LANE, FAILURE, FILE_LIST_LIMIT, PENDING, REVIEWER_APP, SUCCESS, appOpinion, changesRequestedBy, dataSyncRunId, evaluatePr, feed, isReviewerApp, isShadowLane, isTrusted, parseDesignConf, parseGlmTiers, parseLocalScope, portCitations, portTouch, prPaths } from "../merge-gates/rules.mjs";

const SHA = /^[0-9a-f]{40}$/;
const LANE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

// PR selection switches: unset, empty or "off" = off; "all" = every PR the workflow reviews; otherwise a comma or space
// separated list of PR numbers (the acceptance runs on one named PR). Anything unreadable selects nothing (fail closed).
export function appReviewSelected(setting, pr) {
  const s = String(setting ?? "").trim().toLowerCase();
  if (!s || s === "off") return false;
  if (s === "all") return true;
  const n = Number(pr);
  if (!Number.isInteger(n) || n <= 0) return false;
  return s.split(/[\s,]+/).filter(Boolean).some((x) => /^[1-9][0-9]*$/.test(x) && Number(x) === n);
}

// The job sol-post.mjs hands to app-review.mjs (a file in the runner temp): which PR, which commit, which verdict and lane,
// and where the VERDICT comment is. Returns a problem string or null.
export function appJobProblem(job) {
  if (!job || typeof job !== "object") return "no job";
  if (!Number.isInteger(job.pr) || job.pr <= 0) return "bad pr";
  if (!SHA.test(String(job.head ?? ""))) return "bad head";
  if (job.verdict !== "merge" && job.verdict !== "block") return "bad verdict";
  if (!LANE.test(String(job.lane ?? ""))) return "bad lane";
  if (!/^https:\/\/github\.com\/[^\s]+$/.test(String(job.comment ?? ""))) return "bad comment url";
  return null;
}

// The review request: bound to the reviewed commit (commit_id), APPROVE for merge and REQUEST_CHANGES for block on a
// counting lane, COMMENT on a shadow lane (it then counts for nothing; rules.mjs reads only APPROVED/CHANGES_REQUESTED).
// The body is written here from fixed text only: no model output, so nothing the model wrote reaches the App's review.
export function appReviewRequest(job, runUrl = "") {
  const problem = appJobProblem(job);
  if (problem) throw new Error(`app review: ${problem}`);
  const lane = `(${job.lane})`;
  const counting = !isShadowLane(lane) && APP_REVIEW_LANES.includes(lane);
  const event = !counting ? "COMMENT" : job.verdict === "merge" ? "APPROVE" : "REQUEST_CHANGES";
  const body = [
    `REVIEWER-APP: ${job.verdict} @ ${job.head} ${lane}`,
    "",
    `Review record (findings and the VERDICT line): ${job.comment}`,
    ...(/^https:\/\/github\.com\/[^\s]+$/.test(runUrl) ? [`Run: ${runUrl}`] : []),
    "",
    counting
      ? "modelplan-gates reads this review as the same lane's VERDICT at this exact commit; a later push makes it stale."
      : "Shadow or non-counting lane: this review is a comment and counts for nothing.",
  ].join("\n");
  return { commit_id: job.head, event, body };
}

// Connector translation is independent of the legacy Sol lane markers during the pilot.
// The verdict is the merge gate's own (codexReview, under the same resolver rule): APPROVE only when the gate passes
// this exact head. The checks here are about completeness and can only make the translator wait. Only a completed
// current-head summary can produce a verdict, including when a blocking finding is present.
export function connectorDecision({ head, comments, reviewComments, threads, loopMode }) {
  if (!SHA.test(head) || !Array.isArray(comments) || !Array.isArray(threads) || !Array.isArray(reviewComments)) return null;
  const state = codexState(comments);
  if (state?.sha !== head || state.status !== "completed") return null;
  if (typeof state.unresolved !== "boolean" || typeof state.any !== "boolean" || (state.unresolved && !state.any)) return null;
  const findings = reviewComments.filter((c) => isCodexBot(c.user) && !c.in_reply_to_id);
  // A complete thread read must also have its root comments. Without those,
  // a missing connector finding could be mistaken for a clean review.
  const commentIds = new Set(reviewComments.map((c) => c.id));
  if (threads.some((t) => !commentIds.has(t.firstCommentId))) return null;
  const gate = codexReview({ comments, reviewComments, threads, head, rule: resolverRule(loopMode), strictSummary: true });
  if (gate.state === "pending") return null;
  const event = gate.state === "block" ? "REQUEST_CHANGES" : "APPROVE";
  const evidence = [];
  for (const finding of findings) {
    const thread = threads.find((t) => t.firstCommentId === finding.id);
    if (!thread || typeof thread.resolved !== "boolean") return null;
    if (thread.outdated === true && SHA.test(finding.original_commit_id ?? "") && finding.original_commit_id !== head && !state.unresolved) continue;
    const severity = findingSeverity(finding.body);
    if (!severity) return null;
    // Fingerprint input only: a passing gate leaves no blocker open, so a change of verdict changes the marker.
    const settled = severity === "P0" || severity === "P1" ? event === "APPROVE" : thread.resolved;
    evidence.push([finding.id, severity, settled, finding.body]);
  }
  if (state.any && !evidence.length) return null;
  const fingerprint = createHash("sha256").update(JSON.stringify([head, state.unresolved, evidence.sort((a, b) => a[0] - b[0])])).digest("hex");
  return { commit_id: head, event, body: `CODEX-TRANSLATOR: ${fingerprint}\n\nCodex connector completed its review of ${head}. ${event === "APPROVE" ? "No unresolved P0/P1 findings." : "Unresolved P0/P1 findings remain."}` };
}

// ---- #3036: the one decision ----
export const decides = (env) => env.REVIEW_RESULT_MODE === "on";
export const countingJob = (job) => !appJobProblem(job) && !isShadowLane(job.lane) && APP_REVIEW_LANES.includes(`(${job.lane})`);
const conf = parseDesignConf(readFileSync(new URL("../merge-gates/design-paths.conf", import.meta.url), "utf8"));
const EVIDENCE = /^(VERDICT|VERDICT-CARRY|REVIEW-TIER|CODEX-FALLBACK|REVIEW-GPT-FALLBACK|DESIGN): /;
const RECORD = /^(REVIEWER-APP|Review record|Run): /;
const recordOf = (body) => String(body ?? "").split(/\r?\n/).filter((l) => RECORD.test(l)).join("\n");

// Approves the pull request's head as the reviewer App when the gate's own review rules pass (rules.mjs evaluatePr, reviewOnly: verdicts,
// Codex findings, sensitive paths, PR body, design receipt), and requests changes otherwise. job: a hosted reviewer's verdict (above),
// or null for the sweep, which stays silent on a head that only waits for its first review. Draft, hold and conversations are GitHub's.
// Returns the event, or why nothing was submitted. A read that fails throws, so it neither approves nor withdraws anything.
export async function submitDecision({ gh, repo, number, job = null, runUrl = "", cwd = process.cwd(), env = process.env }) {
  if (job && (!countingJob(job) || job.pr !== number)) throw new Error("app review: not a counting job for this pull request");
  const codexAutoReview = env.CODEX_AUTO_REVIEW === "on", codexDecides = codexAutoReview || env.CODEX_REVIEW_MODE === "on";
  const localScope = parseLocalScope(env.LOCAL_REVIEW_SCOPE, codexDecides);
  const record = job ? [...(job.lane === "ghclaude" ? [`REVIEWER-APP: ${job.verdict} @ ${job.head} ${CLAUDE_LANE}`] : []), `Review record: ${job.comment}`,
    ...(/^https:\/\/github\.com\/[^\s]+$/.test(runUrl) ? [`Run: ${runUrl}`] : [])] : [];
  let fetched = false;
  const main = () => {
    if (!fetched) G.git(cwd, ["fetch", "-q", "--no-tags", "--filter=blob:none", ...(G.git(cwd, ["rev-parse", "--is-shallow-repository"]).trim() === "true" ? ["--unshallow"] : []), "origin", `+refs/heads/main:${MAIN}`]);
    fetched = true;
  };
  const prove = (verify) => (from, to) => {
    main();
    const proof = verify(cwd, from, to, MAIN);
    if (proof.unreadable) throw new Error(`carry proof unavailable: ${proof.why}`);
    return proof;
  };
  const read = async () => {
    const pr = await gh.get(`/pulls/${number}`);
    const [comments, reviews] = await Promise.all([completeList(gh, `/issues/${number}/comments`), completeList(gh, `/pulls/${number}/reviews`)]);
    return { pr, comments, reviews, key: JSON.stringify([pr.head.sha, pr.base.ref, pr.state, pr.draft, pr.title, pr.body, pr.labels, comments.map((c) => [c.id, c.user?.id, c.body]), reviews.map((r) => [r.id, r.state, r.commit_id, r.body])]) };
  };
  // The files against main as it is now: base.sha is older than a main the head has merged (#2966). Above the 300 files of a comparison, both lists.
  const readFiles = async (pr) => {
    const { files } = await gh.get(`/compare/${encodeURIComponent(pr.base.ref)}...${pr.head.sha}?per_page=1`);
    if (!Array.isArray(files)) throw new Error("the comparison has no file list");
    const seen = new Set(files.map((f) => f.filename)), more = files.length < 300 ? [] : await gh.all(`/pulls/${number}/files`, null, FILE_LIST_LIMIT);
    const all = [...files, ...more.filter((f) => !seen.has(f.filename))];
    // As in evaluate.mjs: an enforced design decision reads a pin file's own diff.
    for (const f of all) if (conf.pinonly.some(({ re }) => re.test(f.filename))) {
      main();
      if (!G.ensure(cwd, pr.head.sha)) throw new Error("the head commit is unavailable");
      f.patch = G.git(cwd, ["--literal-pathspecs", "diff", "--no-color", "--no-ext-diff", "--no-textconv", `${MAIN}...${pr.head.sha}`, "--", ...prPaths([f])]);
    }
    return { files: all, filesComplete: files.length < 300 || all.length === pr.changed_files };
  };
  const judge = async ({ pr, comments, reviews }, codex) => {
    const head = pr.head.sha, items = feed(comments, reviews);
    if (job?.lane === "ghclaude") items.push({ kind: "review", user: REVIEWER_APP, app: true, body: `VERDICT: ${job.verdict} @ ${head} ${CLAUDE_LANE}`, at: "" });
    const requested = changesRequestedBy(reviews.filter((r) => !isReviewerApp(r.user)), head);
    if (requested.length) return { state: FAILURE, why: `changes requested by ${requested.join(", ")}` };
    // #2791: the latest hosted verdict of this head stops it, also from a lane that could not admit it.
    const hosted = items.flatMap((x) => x.body.split(/\r?\n/)).filter((l) => APP_REVIEW_LANES.some((lane) => l === `VERDICT: merge @ ${head} ${lane}` || l === `VERDICT: block @ ${head} ${lane}`)).at(-1);
    if (job?.verdict === "block" || hosted?.startsWith("VERDICT: block")) return { state: FAILURE, why: "the hosted reviewer blocks this head" };
    const { files, filesComplete } = await readFiles(pr);
    const portRefs = portTouch(prPaths(files)) ? await resolveCitations(portCitations(pr.body), (url) => gh.get(url)) : null;
    if (portRefs && [...portRefs.values()].includes("error")) throw new Error("a Ported from citation could not be read");
    return evaluatePr({ reviewOnly: true, designMode: "enforce", decisionTests: true, pr: { ...pr, draft: false }, items, files, filesComplete, runs: [], statuses: [], conf, portRefs,
      codex, codexAutoReview, codexDecides, localScope, glmTiers: parseGlmTiers(env.REVIEW_GLM_TIERS), sync: await readDataSyncEvidence(gh, pr),
      verifiedEdge: (from, to) => prove(G.verifyCarry)(from, to).ok, proveMainMerges: prove(G.verifyMainMerges) });
  };
  for (let round = 0; round < 3; round++) {
    const seen = await read(), { pr, comments, reviews } = seen, head = pr.head.sha;
    if (pr.state !== "open") return "not open";
    if (job && head !== job.head) return "head moved";
    // The sweep says nothing where the rule on main does not apply, and nothing on a stranger's pull request.
    if (!job && (pr.draft || pr.base.ref !== "main" || pr.head.repo?.full_name !== repo || !(isTrusted(pr.user) || dataSyncRunId(pr)))) return "wait";
    const stands = appOpinion(reviews, head);
    const codex = localScope || codexDecides ? await readCodexForLoop({ gh, repo, number, comments, head, loopMode: env.CODEX_LOOP_MODE, requireReadable: true }) : null;
    const known = new Set(reviews.filter((r) => isReviewerApp(r.user) && r.commit_id === head).map((r) => recordOf(r.body)).filter(Boolean));
    const fresh = job && !known.has(record.join("\n"));
    const lines = comments.filter((c) => isTrusted(c.user)).flatMap((c) => String(c.body ?? "").split(/\r?\n/)).filter((l) => EVIDENCE.test(l));
    const digest = createHash("sha256").update(JSON.stringify([head, codex, lines, [...known, ...(fresh ? [record.join("\n")] : [])].sort()])).digest("hex");
    // A dismissal is a person's decision about this evidence. Only a new verdict, receipt or connector result reopens it.
    if (stands?.state === "DISMISSED" && !fresh && [undefined, digest].includes(APP_DECISION_RE.exec(String(stands.body).split("\n")[0])?.[3])) return "dismissed";
    const result = await judge(seen, codex), approve = result.state === SUCCESS;
    if (!job && result.state === PENDING && stands?.state !== "APPROVED") return "wait";
    if (!fresh && stands?.state === (approve ? "APPROVED" : "CHANGES_REQUESTED")) return "duplicate";
    if ((await read()).key !== seen.key) continue;   // directly before the write
    const why = String(result.why).split("; info: ")[0].replace(/[`\s]+/g, " ").slice(0, 300);
    const body = [`REVIEW-DECISION: ${approve ? "approve" : "changes"} @ ${head} ${digest}`, ...record, "", `\`${why}\``, "", "Decided by the review rules of the merge gate at this exact commit."].join("\n");
    const event = approve ? "APPROVE" : "REQUEST_CHANGES";
    const r = await gh.post(`/pulls/${number}/reviews`, { commit_id: head, event, body }, { retry: false });
    if (!isReviewerApp(r?.user) || r.commit_id !== head || r.state !== (approve ? "APPROVED" : "CHANGES_REQUESTED")) throw new Error(`the review was not submitted as ${REVIEWER_APP.login} at ${head}`);
    return event;
  }
  throw new Error("the review evidence kept changing; nothing was submitted");
}
