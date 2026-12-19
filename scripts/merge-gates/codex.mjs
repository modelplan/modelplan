// SPDX-License-Identifier: MIT
// WP4b (process reset, owner 2026-12-03): the official Codex GitHub review as the review verdict for routine (NORMAL) tiers.
// Pure functions, no I/O: evaluate.mjs feeds the gate, scripts/pr-review/codex-request.mjs the request/fallback workflow.
//
// What counts (fail closed; silence never passes):
// - Author: the official Codex app's bot user, checked by login, numeric user id and type (verified on #1479, comment
//   7397236267: chatgpt-codex-connector[bot], user id 199175422, app id 1144995). A look-alike or renamed account never counts.
// - Completion evidence: Codex's own summary comment ("<!-- codex-pull-request-review-summary -->"), whose
//   "<!-- codex-review-state:v1 {json} -->" line names code_review.commit_sha and status. It must name the CURRENT head and
//   status "completed"; a review of an older head, a running review or an unreadable state is pending.
// - Findings: Codex's inline review comments, severity "[P0]".."[P3]" (AGENTS.md "Review guidelines") or its "![P1 Badge]"
//   form. An unresolved P0/P1 thread blocks (whatever head it was raised on: known blockers are preserved until resolved). An
//   unresolved finding whose severity cannot be read, unreadable thread state, or a summary that reports unresolved findings
//   none of which can be found, is pending. P2/P3 findings never block.
import { reviewComparisonCurrent } from "./native-stacks.mjs";
import { GLM_LANE, SOL_LANES, TERRA_LANES, dataSyncRunId, eligibleLanes, isReviewerApp, isShadowLane, isTrusted } from "./rules.mjs";

export const CODEX_BOT = Object.freeze({ login: "chatgpt-codex-connector[bot]", id: 199175422, type: "Bot", appId: 1144995 });
export const CODEX_LANE = "(codex)";
export const CODEX_WAIT_MS = 30 * 60 * 1000;
// H1 (WP4 canary 3): who may resolve a P0/P1 thread. GraphQL names bots without the "[bot]" suffix; both forms are accepted.
// The PR author or any other account resolving the thread leaves it open.
const bareLogin = (login) => String(login ?? "").replace(/\[bot\]$/, "").toLowerCase();
export const REVIEWER_APP_BOT = Object.freeze({ login: "modelplan-reviewer[bot]", id: 364608488, type: "Bot" }); // = rules.mjs REVIEWER_APP (a module cycle: no import at init)
// The resolver is bound to the immutable numeric id, not the login alone: a matching login with another or missing databaseId is
// unqualified. resolvedBy is { login, databaseId } (readCodex). GitHub types PullRequestReviewThread.resolvedBy as User, so a
// bot resolver is verifiable only if GitHub reports it there with the pinned id; a null or other resolver leaves the thread open.
export const QUALIFIED_RESOLVERS = Object.freeze({ [bareLogin(CODEX_BOT.login)]: CODEX_BOT.id, [bareLogin(REVIEWER_APP_BOT.login)]: REVIEWER_APP_BOT.id });
export const isQualifiedResolver = (u) => !!u && Object.hasOwn(QUALIFIED_RESOLVERS, bareLogin(u.login)) && u.databaseId === QUALIFIED_RESOLVERS[bareLogin(u.login)];
// The switch (V3-4): the qualified-resolver rule is enforced only while the review loop that supplies its clearing path is armed,
// i.e. vars.CODEX_LOOP_MODE is "on" (merge-gates.yml passes it to evaluate.mjs). Anything else (unset, "off", "shadow", a
// typo) keeps the legacy rule, where a resolved thread counts whoever resolved it. Enforcing it without the loop would leave
// every P0/P1 thread nobody qualified can resolve blocked for good; arming the loop without it would let the author clear its
// own blockers. One variable arms both, and unsetting it rolls both back.
export const resolverRule = (loopMode) => (String(loopMode ?? "").trim().toLowerCase() === "on" ? "qualified" : "any");
// The reviewer App's clearance of one finding (written by scripts/pr-review/codex-loop-run.mjs when the WP4 loop decides it):
// a reply IN THAT FINDING'S THREAD, authored by the App's bot user (REST user: login, numeric id and type, rules.mjs
// isReviewerApp), whose first line names the finding's comment id. It does not depend on how GraphQL types resolvedBy (a bot
// resolver may read as null there), and only the App's installation token can author it. The App also resolves the thread.
export const CLEARED_RE = /^CODEX-CLEARED: ([1-9][0-9]*)$/;
export const clearedBody = (findingId, why) => `CODEX-CLEARED: ${findingId}\n\n${String(why ?? "").trim() || "Cleared by the WP4 review loop."}`;
export const appCleared = (findingId, reviewComments = []) => reviewComments.some((r) => !!r && r.in_reply_to_id === findingId && isReviewerApp(r.user) &&
  CLEARED_RE.exec(String(r.body ?? "").split("\n")[0].replace(/\r$/, "").trim())?.[1] === String(findingId));
export const isCodexBot = (u) => !!u && u.login === CODEX_BOT.login && u.id === CODEX_BOT.id && u.type === CODEX_BOT.type;

const SHA = /^[0-9a-f]{40}$/;
const SUMMARY_MARK = "<!-- codex-pull-request-review-summary -->";
const STATE_RE = /<!-- codex-review-state:v1 (\{[\s\S]*?\}) -->/;
const when = (c) => String(c?.updated_at ?? c?.created_at ?? "");

// The newest Codex summary comment's code-review state: null (none), { unreadable } or { sha, status, unresolved }.
export function codexState(comments = []) {
  const mine = comments.filter((c) => isCodexBot(c.user) && String(c.body ?? "").includes(SUMMARY_MARK));
  if (!mine.length) return null;
  const c = [...mine].sort((a, b) => (when(a) < when(b) ? -1 : when(a) > when(b) ? 1 : 0)).at(-1);
  const m = STATE_RE.exec(String(c.body ?? ""));
  let s;
  try { s = m ? JSON.parse(m[1]) : null; } catch { s = null; }
  const cr = s?.code_review;
  if (!cr || typeof cr !== "object") return { unreadable: true, at: when(c) };
  // Base, head and verdict must come from this one authenticated summary.
  const approvalBase = SHA.test(cr.base_sha ?? "") ? cr.base_sha : null;
  return { ...(approvalBase && { approvalBase }), sha: typeof cr.commit_sha === "string" ? cr.commit_sha.toLowerCase() : null, status: cr.status ?? null, unresolved: cr.has_unresolved_findings, at: when(c) };
}

const cleanState = (state, head) => SHA.test(head) && state?.sha === head &&
  state.status === "completed" && state.unresolved === false;
const outdatedFinding = (finding, head) => !!finding && isCodexBot(finding.user) &&
  !finding.in_reply_to_id && SHA.test(finding.original_commit_id ?? "") && finding.original_commit_id !== head;

export function outdatedCodexThreads({ comments, head, reviewComments, threads }) {
  if (!cleanState(codexState(comments), head) || !Array.isArray(threads)) return [];
  const originals = new Map(reviewComments.map((c) => [c.id, c]));
  return threads.filter((t) => t.id && t.outdated === true && t.resolved === false &&
    outdatedFinding(originals.get(t.firstCommentId), head));
}

// Severity of one finding: "P0".."P3", or null when none can be read.
export function findingSeverity(body) {
  const m = /\[(P[0-3])\]|!\[(P[0-3]) Badge\]|\bbadge\/(P[0-3])-/i.exec(String(body ?? ""));
  return m ? (m[1] ?? m[2] ?? m[3]).toUpperCase() : null;
}

// comments: REST issue comments; reviewComments: REST pull review comments (/pulls/{n}/comments); threads: review threads as
// [{ resolved, resolvedBy: {login}|null, firstCommentId }] (GraphQL), or null when they could not be read. Returns { state: pass|block|pending, why }.
// rule: resolverRule(vars.CODEX_LOOP_MODE). "qualified" (the default, and the armed gate): H1 below. "any" (unarmed): the legacy
// rule, unchanged from before H1 (a thread resolved by anyone counts; unreadable thread state is pending).
export function codexReview({ comments = [], reviewComments = [], threads = [], head, approvalBase = null, rule = "qualified", strictSummary = false }) {
  const pending = (why) => ({ state: "pending", why });
  if (!SHA.test(String(head ?? ""))) return pending("no head");
  const st = codexState(comments);
  // A trusted clean re-review supersedes only old findings whose diff anchors GitHub marks outdated.
  const obsolete = strictSummary && cleanState(st, head) && (!approvalBase || st.approvalBase === approvalBase) && Array.isArray(threads)
    ? new Set(threads.filter((t) => t.outdated === true).map((t) => t.firstCommentId))
    : new Set();
  const findings = reviewComments.filter((c) => isCodexBot(c.user) && !c.in_reply_to_id &&
    !(obsolete.has(c.id) && outdatedFinding(c, head)));
  let open = findings;
  const unqualified = new Set();
  // macrevb-1540-1: findings the reviewer App cleared (its authenticated CODEX-CLEARED reply, or its pinned resolver). Codex's summary flag
  // is edited by Codex alone and can stay "unresolved" for exactly those, so they account for it; nothing else does.
  let accounted = 0;
  if (findings.length && rule === "any") {
    if (!Array.isArray(threads)) return pending("Codex finding threads unreadable");
    const resolved = new Set(threads.filter((t) => t?.resolved === true).map((t) => t.firstCommentId));
    open = findings.filter((c) => !resolved.has(c.id));
  } else if (findings.length) {
    // Fail closed (WP4 round 3): unreadable thread state resolves nothing, so P0/P1 and unreadable-severity findings block (never pending,
    // which the GLM fallback could admit).
    const threadsRead = Array.isArray(threads);
    if (!threadsRead) threads = [];
    // A thread counts as resolved when resolved at all, except that a P0/P1 (or unreadable-severity) finding needs a qualified resolver (H1).
    const resolvedBy = new Map(threads.filter((t) => t?.resolved === true).map((t) => [t.firstCommentId, t.resolvedBy ?? null]));
    // macrevb-1545-2: a thread that was read and is still open has no qualified resolver either, so an unreadable severity blocks there too.
    const openThread = new Set(threads.filter((t) => t && t.resolved !== true).map((t) => t.firstCommentId));
    open = findings.filter((c) => {
      // The reviewer App's clearance reply in the finding's own thread clears it, whatever its severity or thread state.
      if (appCleared(c.id, reviewComments)) { accounted++; return false; }
      if (!resolvedBy.has(c.id)) { if ((!threadsRead || openThread.has(c.id)) && findingSeverity(c.body) === null) unqualified.add(c.id); return true; }
      const sev = findingSeverity(c.body);
      if (sev === "P2" || sev === "P3") return false;
      if (isQualifiedResolver(resolvedBy.get(c.id))) { if (bareLogin(resolvedBy.get(c.id).login) === bareLogin(REVIEWER_APP_BOT.login)) accounted++; return false; }
      if (sev === null) unqualified.add(c.id); // unreadable severity + unqualified resolver: as blocking as a P1 (cannot be waved through)
      return true;
    });
  }
  const sev = open.map((c) => ({ id: c.id, sev: unqualified.has(c.id) ? "P1" : findingSeverity(c.body) }));
  const hard = sev.filter((s) => s.sev === "P0" || s.sev === "P1");
  if (hard.length) return { state: "block", why: `Codex ${hard[0].sev} finding open (${hard.length})` };
  if (sev.some((s) => s.sev === null)) return pending("a Codex finding has no readable severity");
  if (!st) return pending("no Codex review");
  if (st.unreadable) return pending("Codex review state unreadable");
  if (st.sha !== head) return pending(st.sha ? `Codex reviewed ${st.sha.slice(0, 8)}, not the head` : "Codex review names no commit");
  if (st.status !== "completed") return pending(`Codex review ${st.status ?? "status unknown"}`);
  if (approvalBase && st.approvalBase !== approvalBase) return pending("connector review has no matching reviewed base SHA");
  if (typeof st.unresolved !== "boolean") return pending("Codex review state unreadable");
  const openThreadIds = new Set(Array.isArray(threads) ? threads.filter((t) => t?.resolved === false).map((t) => t.firstCommentId) : []);
  const advisories = open.filter((c) => openThreadIds.has(c.id)).length;
  if (st.unresolved && !advisories && !accounted) return pending("Codex reports unresolved findings that cannot be read");
  return { state: "pass", ...(st.approvalBase && { approvalBase: st.approvalBase }), why: advisories ? `Codex reviewed the head; ${advisories} P2/P3 finding(s) open` : "Codex reviewed the head: no open P0/P1" };
}

export const REVIEW_THREADS_QUERY = "query($o:String!,$r:String!,$n:Int!,$cursor:String){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100,after:$cursor){totalCount pageInfo{hasNextPage endCursor} nodes{id isOutdated isResolved resolvedBy{login databaseId} comments(first:1){nodes{databaseId}}}}}}}";

// The same thread read feeds the gate and the outdated-thread cleanup. Reject partial results.
async function readThreads(gh, repo, number) {
  const [owner, name] = String(repo).split("/");
  const threads = [];
  let cursor;
  do {
    const t = (await gh.graphql(REVIEW_THREADS_QUERY, { o: owner, r: name, n: number, ...(cursor ? { cursor } : {}) }))?.repository?.pullRequest?.reviewThreads;
    if (!Array.isArray(t?.nodes) || !Number.isInteger(t.totalCount)) throw new Error("Codex review threads missing");
    threads.push(...t.nodes.map((x) => ({ id: x.id, outdated: x.isOutdated, resolved: x.isResolved, resolvedBy: x.resolvedBy ?? null, firstCommentId: x.comments?.nodes?.[0]?.databaseId ?? null })));
    const next = t.pageInfo?.hasNextPage ? t.pageInfo.endCursor : undefined;
    if (t.pageInfo?.hasNextPage && (!next || next === cursor)) throw new Error("Codex review thread cursor missing");
    cursor = next;
    if (!cursor && t.totalCount !== threads.length) throw new Error("Codex review threads incomplete");
  } while (cursor);
  return threads;
}

// A data-sync PR's evidence, read only for a bot PR on a data/sync-* branch: the workflow run its branch names and
// the head commit. An unreadable run or commit (404) is "not proven", never a pass.
export async function readDataSyncEvidence(gh, pr) {
  const runId = dataSyncRunId(pr);
  if (!runId) return null;
  const orNull = (e) => { if (/HTTP 404/.test(String(e))) return null; throw e; };
  const [run, commit] = await Promise.all([gh.get(`/actions/runs/${runId}`).catch(orNull), gh.get(`/commits/${pr.head.sha}`).catch(orNull)]);
  return { run, commit };
}

export async function closeOutdatedCodexThreads({ gh, repo, pr, comments, admittedDataSync = false, approvalBase = null }) {
  const head = pr.head.sha;
  const number = pr.number;
  if (approvalBase || !cleanState(codexState(comments), head) || (!isTrusted(pr.user) && !admittedDataSync) || pr.state !== "open" ||
    pr.head.repo?.full_name !== repo || pr.base.repo?.full_name !== repo || pr.base.ref !== "main") return 0;
  const reviewComments = await gh.all(`/pulls/${number}/comments`);
  if (!reviewComments.some((c) => outdatedFinding(c, head))) return 0;
  const threads = await readThreads(gh, repo, number);
  let resolved = 0;
  for (const t of outdatedCodexThreads({ comments, head, reviewComments, threads })) {
    const latest = await gh.all(`/issues/${number}/comments`);
    if (!cleanState(codexState(latest), head)) break;
    const live = await gh.get(`/pulls/${number}`);
    if (live?.state !== "open" || live.head?.sha !== head || live.base?.ref !== "main") break;
    const q = "mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}";
    if (!(await gh.graphql(q, { id: t.id }))?.resolveReviewThread?.thread?.isResolved) throw new Error("Codex thread resolution unconfirmed");
    resolved++;
  }
  return resolved;
}

// A failed read leaves the ordinary gate result publishable and never supplies a connector pass.
export async function readCodex({ gh, repo, number, comments, head, approvalBase = null, rule = "qualified", strictSummary = false, requireReadable = false, log = () => {} }) {
  let reviewComments;
  try {
    const { items, complete } = await gh.pages(`/pulls/${number}/comments`, null, 3000);
    if (!Array.isArray(items)) throw new Error("invalid review comments list");
    if (!complete) {
      if (requireReadable) throw new Error("Codex comment read incomplete");
      return { state: "incomplete", why: "Codex comment read incomplete. Maintainer: raise the review comment read limit and rerun the gate." };
    }
    reviewComments = items;
  } catch (e) {
    if (requireReadable) throw e;
    log({ pr: number, codexComments: `unreadable: ${String(e?.message || e).slice(0, 120)}` });
    return { state: "pending", why: "Codex findings unreadable" };
  }
  let threads = null;
  try { threads = await readThreads(gh, repo, number); }
  catch (e) { if (requireReadable) throw e; log({ pr: number, codexThreads: `unreadable: ${String(e?.message || e).slice(0, 120)}` }); }
  try {
    const result = codexReview({ comments, reviewComments, threads, head, approvalBase, rule, strictSummary });
    // The second request uses the same complete read and the unarmed resolver rule.
    if (!approvalBase && result.state === "pending" && rule === "any" && allCodexThreadsResolved({ reviewComments, threads })) {
      return { ...result, threadsResolved: true };
    }
    return result;
  }
  catch (e) { if (requireReadable) throw e; return { state: "pending", why: "Codex records unreadable" }; }
}

// The one read of a Codex review for the merge gate and for the request workflow: who may clear a P0/P1 thread follows the review
// loop's switch (resolverRule), so both see the same state for the same records (macrev2-1922-1).
export const readCodexForLoop = ({ loopMode, ...args }) => readCodex({ ...args, rule: resolverRule(loopMode), strictSummary: true });

// A Codex reply saying its quota or usage limit is out, posted at or after `since` (ISO time).
const QUOTA_RE = /usage limit|quota|rate[ -]?limit|limit (?:has been |was )?reached|reached (?:your|the|its) (?:\w+ )?limit|out of credits|credits? (?:are |is )?(?:exhausted|depleted|used up)/i;
export function codexQuota(comments = [], since = "") {
  return comments.some((c) => isCodexBot(c.user) && when(c) >= since && !String(c.body ?? "").includes(SUMMARY_MARK) && QUOTA_RE.test(String(c.body ?? "")));
}

// The trusted account's "@codex review" request for one head, and the fallback marker the request workflow posts.
export const requestMark = (sha, approvalBase = null) => `<!-- codex-review-request: ${sha}${approvalBase ? ` base ${approvalBase}` : ""} -->`;
export const requestBody = (sha, approvalBase = null) => approvalBase
  ? `@codex review\n\nReview the complete contribution of head ${sha} against base ${approvalBase} (the three-dot comparison). After completing the review, include the verified base SHA in the authenticated review state alongside the reviewed head and verdict\n\n${requestMark(sha, approvalBase)}`
  : `@codex review\n\n${requestMark(sha)}`;
export const FALLBACK_RE = /^CODEX-FALLBACK: (timeout|quota) @ ([0-9a-f]{40})(?: base ([0-9a-f]{40}))?[ \t\r]*$/m;
export const fallbackBody = (reason, sha, runUrl = "", runId = null, approvalBase = null) =>
  `CODEX-FALLBACK: ${reason} @ ${sha}${approvalBase ? ` base ${approvalBase}` : ""}\n\nNo usable Codex review for this ${approvalBase ? "comparison" : "head"} (${reason === "quota" ? "Codex reported its quota or usage limit" : "none within 30 minutes of the request"}); the workflow reviewer (GLM routing) reviews it instead.${runUrl ? `\nRun: ${runUrl}` : ""}${runId ? `\nFallback run: ${runId}` : ""}`;
export const fallbackMarked = (comments = [], sha, approvalBase = null) => comments.some((c) => {
  if (!isTrusted(c.user)) return false;
  const marker = FALLBACK_RE.exec(String(c.body ?? ""));
  return !!marker && marker[2] === sha && (marker[3] ?? null) === approvalBase;
});
// An accepted workflow dispatch can finish before the requester writes its marker.
export async function recordDispatchedFallback({ gh, repo, pr, comments, head, reason, runUrl, runId, admittedDataSync, approvalBase = null }) {
  if (fallbackMarked(comments, head, approvalBase) || !["timeout", "quota"].includes(reason)) return comments;
  if (pr.state !== "open" || pr.draft || pr.head?.sha !== head ||
      pr.head?.repo?.full_name !== repo || pr.base?.repo?.full_name !== repo ||
      (!isTrusted(pr.user) && !admittedDataSync)) return comments;
  if (approvalBase) {
    if (!fallbackEligible(comments, head, approvalBase, reason) ||
        !(await reviewComparisonCurrent(gh, { repository: repo, pr: pr.number, head, approvalBase }, pr))) return comments;
  } else if (pr.base?.ref !== "main") return comments;
  const marker = await gh.post(`/issues/${pr.number}/comments`, { body: fallbackBody(reason, head, runUrl, runId, approvalBase) });
  return [...comments, marker];
}
const requestTimes = (comments, sha, approvalBase = null) => comments.filter((c) => isTrusted(c.user) && String(c.body ?? "").includes(requestMark(sha, approvalBase))).map((c) => String(c.created_at ?? "")).sort();
// The newest request: the fallback clock runs from it (one request per head, or the one second request below).
const requestedAt = (comments, sha, approvalBase = null) => requestTimes(comments, sha, approvalBase).at(-1) ?? null;

// A delayed quota reply to another comparison cannot start a scoped fallback.
export function fallbackEligible(comments, head, approvalBase, reason, now = Date.now(), waitMs = CODEX_WAIT_MS) {
  const asked = requestedAt(comments, head, approvalBase);
  if (!asked || !Number.isFinite(Date.parse(asked))) return false;
  if (reason === "timeout") return now - Date.parse(asked) > waitMs;
  if (reason !== "quota") return false;
  const replies = approvalBase ? comments.filter((c) => String(c.body ?? "").split(/\r?\n/).includes(`CODEX-REVIEW-BASE: ${head} base ${approvalBase}`)) : comments;
  return codexQuota(replies, asked);
}

// x182: are all of Codex's finding threads resolved? Pure part: at least one Codex finding, and every one has a resolved thread.
export function allCodexThreadsResolved({ reviewComments = [], threads }) {
  if (!Array.isArray(threads)) return false;
  const findings = reviewComments.filter((c) => isCodexBot(c.user) && !c.in_reply_to_id);
  const resolved = new Set(threads.filter((t) => t?.resolved === true).map((t) => t.firstCommentId));
  return findings.length > 0 && findings.every((c) => resolved.has(c.id));
}
// What the request workflow does for one PR head. routine: NORMAL class at tier 1/2 (rules.mjs prReview); ciGreen: ci.yml
// passed at the head (the PR-stage checks the review waits for); reviewed: a counting workflow VERDICT already exists at the
// head. At most one request and one fallback dispatch per head; a tracked fallback can be rerun once.
// AUD-06: does one of the head's verdicts (Map lane -> merge|block, rules.mjs verdicts) settle the review the way the merge gate counts it? A block
// from any non-shadow lane stops the gate; a merge counts only from a lane eligible at this tier and class (Terra is advice on tier 2, D482).
export function reviewSettled(lanes, tier, cls, glmTiers) {
  const eligible = eligibleLanes(tier, glmTiers, cls);
  // macrevb-1500-1: a block settles it only from a lane the gate lets block (rules.mjs blockers: Sol, Terra, an unnamed lane, and (ghglm) where it counts);
  // an advisory lane such as (sonnet) is ignored by the gate, so it must not suppress the request or the overdue fallback.
  const blocks = (lane) => [...SOL_LANES, ...TERRA_LANES, "(unnamed)"].includes(lane) || (lane === GLM_LANE && eligible.includes(GLM_LANE));
  return [...lanes].some(([lane, v]) => lane !== CODEX_LANE && !isShadowLane(lane) && (v === "block" ? blocks(lane) : eligible.includes(lane)));
}

export function codexNext({ pr, comments = [], routine, ciGreen, admittedDataSync = false, reviewed = false, codex, localOnly = false, now = Date.now(), waitMs = CODEX_WAIT_MS, approvalBase = null }) {
  const none = (reason) => ({ action: "none", reason });
  const head = String(pr?.head?.sha ?? "");
  if (!SHA.test(head)) return none("no head");
  if (pr.state !== "open" || pr.draft) return none("not an open ready PR");
  if ((!isTrusted(pr.user) && !admittedDataSync) || pr.head?.repo?.full_name !== pr.base?.repo?.full_name) return none("not a trusted same-repository PR");
  if (!routine) return none("not a routine tier (Sol path or no review needed)");
  if (!ciGreen) return none("ci has not passed at this head");
  if (codex?.state === "incomplete") return none(codex.why);
  if (reviewed) return none("a workflow verdict already exists at this head");
  const st = codexState(comments);
  // AUD-04: "completed" alone is not a review the gate can use (unresolved findings it cannot read, no severity); then the normal request/fallback
  // clock applies, so the GLM fallback stays eligible.
  const codexUsable = (!codex || codex.state === "pass" || codex.state === "block") && (!approvalBase || codex?.approvalBase === approvalBase || codex?.state === "block");
  if (st && !st.unreadable && st.sha === head && st.status === "completed" && codexUsable) return none("Codex reviewed this head");
  if (approvalBase && !requestedAt(comments, head, approvalBase)) return { action: "request", reason: "no request for this comparison" };
  if (fallbackMarked(comments, head, approvalBase)) {
    const runs = comments.filter((c) => fallbackMarked([c], head, approvalBase))
      .map((c) => Number(/^Fallback run: ([1-9][0-9]*)$/m.exec(c.body)?.[1])).filter(Number.isSafeInteger);
    // An overlapping dispatch for the same comparison must not grant another retry.
    const runId = approvalBase ? runs[0] : runs.at(-1);
    return !localOnly && runId ? { action: "check-fallback", runId } : none("fallback already taken for this comparison");
  }
  const asked = requestedAt(comments, head, approvalBase);
  if (!asked) return { action: "request", reason: "no request for this head" };
  // x182: the summary names this head, completed, still flags unresolved findings (the gate cannot use it), and every Codex thread was
  // read and is resolved since: Codex refreshes its flag only on a review, so ask once more. One second request per head: it must
  // be the only request so far and older than the summary; the fallback clock then runs from it.
  if (!approvalBase && codex?.threadsResolved && st && !st.unreadable && st.sha === head && st.status === "completed" && st.unresolved === true) {
    const times = requestTimes(comments, head, approvalBase);
    if (times.length === 1 && times[0] <= st.at) return { action: "request", reason: "all Codex threads resolved, summary still flags unresolved" };
  }
  for (const reason of ["quota", "timeout"]) {
    if (fallbackEligible(comments, head, approvalBase, reason, now, waitMs)) return { action: "fallback", reason };
  }
  return none("waiting for Codex");
}
