// SPDX-License-Identifier: MIT
// auto-merge-on-approval.yml (WP5, final spec 2.2). Reads the open PRs into main (or one PR on dispatch) and the main
// ruleset's required checks, decides each PR with decide.mjs and arms or withdraws GitHub's native auto-merge through
// GraphQL with the author's token, so the merge_group actor is the author (trusted-mac.yml admits owner-Mac jobs for
// that actor only). Every mutation is re-decided on a fresh read of that PR first, and an arm names the head it was
// decided on (expectedHeadOid): a push between the read and the arm makes GitHub refuse it.
//
// Env: GH_TOKEN (author token), GITHUB_REPOSITORY, AUTO_MERGE_ON_APPROVAL (off | on | canary:<pr>[,<pr>]),
// RELEASE_FREEZE (off | only:<pr>[,<pr>...] | on),
// PR (optional: only this PR), FORCE ("true" with PR: ignore an earlier merge-queue removal at this head).
import { appendFileSync } from "node:fs";
import { client } from "../merge-gates/github.mjs";
import { SWITCH, decide, hasHigherTier, parseSwitch, releaseAllowlist, requiredChecks } from "./decide.mjs";
import { mainPushRed } from "./main-push.mjs";

const ROLLUP_NODES = `nodes { __typename
    ... on StatusContext { context state }
    ... on CheckRun { name status conclusion startedAt checkSuite { app { databaseId } } } }`;
const ROLLUP_PAGE_INFO = "pageInfo { hasNextPage endCursor }";
const fields = `id number state isDraft baseRefName headRefOid isCrossRepository isInMergeQueue mergeable reviewDecision
  headRepository { nameWithOwner }
  author { login ... on User { databaseId } }
  labels(first: 50) { nodes { name } }
  autoMergeRequest { enabledAt enabledBy { login } }
  commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { contexts(first: 100) { ${ROLLUP_PAGE_INFO} ${ROLLUP_NODES} } } } } }
  timelineItems(last: 20, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) { nodes { ... on RemovedFromMergeQueueEvent { createdAt reason beforeCommit { oid } } } }`;
export const LIST = `query($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) {
  pullRequests(states: OPEN, baseRefName: "main", first: 25, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${fields} } } } }`;
export const ONE = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
  pullRequest(number: $number) { ${fields} } } }`;
const ROLLUP_PAGE = `query($owner: String!, $name: String!, $head: GitObjectID!, $after: String!) {
  repository(owner: $owner, name: $name) { object(oid: $head) { ... on Commit { oid
    statusCheckRollup { contexts(first: 100, after: $after) { ${ROLLUP_PAGE_INFO} ${ROLLUP_NODES} } }
  } } } }`;
export async function completeRollup(gh, vars, head, first, beforePage) {
  const nodes = [];
  const seen = new Set();
  for (let page = first; ;) {
    if (!Array.isArray(page?.nodes) || typeof page.pageInfo?.hasNextPage !== "boolean") throw new Error("incomplete status rollup");
    nodes.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) return { nodes };
    const after = page.pageInfo.endCursor;
    if (typeof after !== "string" || !after || seen.has(after)) throw new Error("incomplete status rollup");
    seen.add(after);
    await beforePage?.();
    const data = await gh.graphql(ROLLUP_PAGE, { ...vars, head, after });
    const commit = data.repository?.object;
    if (commit?.oid !== head) throw new Error("incomplete status rollup");
    page = commit.statusCheckRollup?.contexts;
    if (!page?.nodes?.length) throw new Error("incomplete status rollup");
  }
}

export const ARM = `mutation($id: ID!, $head: GitObjectID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, expectedHeadOid: $head }) {
  pullRequest { number autoMergeRequest { enabledAt } isInMergeQueue } } }`;
// A PR that is already mergeable cannot take an auto-merge request on some API paths; it is queued directly, under
// the same expected head and the same account.
export const ENQUEUE = `mutation($id: ID!, $head: GitObjectID!) { enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) {
  mergeQueueEntry { position } } }`;
export const DISARM = `mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { pullRequest { number } } }`;
const CLEAN = /clean status|is in clean|already mergeable|can(?:not|'t) enable auto-?merge/i;
const NO_RIGHTS = /resource not accessible|must have (?:write|admin)|permission|forbidden|HTTP 403/i;

// Upstream text (GraphQL/HTTP errors, API enums, ruleset names) never reaches the workflow log: only fixed codes and
// strings reduced to a safe alphabet do, so it cannot forge a workflow command or carry a token into the log.
export function errorCode(e) {
  const m = String(e?.message ?? e);
  if (NO_RIGHTS.test(m)) return "no_rights";
  if (/expected ?head|head (?:branch )?(?:was )?(?:changed|modified)/i.test(m)) return "head_moved";
  const http = /HTTP (\d{3})/.exec(m);
  if (http) return `http_${http[1]}`;
  return /^graphql:/.test(m) ? "graphql_error" : "error";
}
const safe = (v) => String(v ?? "").replace(/[^\w .,:/@#=()-]/g, "?").slice(0, 120);

export async function run(env, { gh = null, now = Date.now(), out = console.log, readWorkflow } = {}) {
  const repo = env.GITHUB_REPOSITORY;
  const [owner, name] = String(repo).split("/");
  const sw = parseSwitch(env[SWITCH]);
  if (sw.malformed) out(`::warning::${SWITCH}="${safe(sw.malformed)}" is not off, on or canary:<pr>; treated as off`);
  if (sw.mode === "off") { out(`${SWITCH} is off; nothing to do`); return { acted: [], failed: 0 }; }
  // A selector that is malformed, or missing where one is required, never widens to a sweep of every open PR.
  const rawPr = String(env.PR ?? "").trim();
  if (rawPr && !/^[1-9]\d*$/.test(rawPr)) { out("::error::PR selector is not a pull request number; nothing done"); return { acted: [], failed: 1 }; }
  if (!rawPr && (env.GITHUB_EVENT_NAME === "workflow_dispatch" || env.FORCE === "true")) {
    out("::error::a manual run or force needs a PR number; nothing done");
    return { acted: [], failed: 1 };
  }
  gh ??= client({ token: env.GH_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  const only = rawPr ? Number(rawPr) : null;
  const force = only !== null && env.FORCE === "true";
  const required = requiredChecks(await gh.get("/rules/branches/main"));
  const vars = { owner, name };
  let failed = 0;
  const withCompleteRollup = async (pr) => {
    const commit = pr?.commits?.nodes?.[0]?.commit;
    if (!commit?.statusCheckRollup || commit.oid !== pr.headRefOid) return pr;
    try {
      const contexts = await completeRollup(gh, vars, commit.oid, commit.statusCheckRollup.contexts);
      return { ...pr, commits: { nodes: [{ commit: { ...commit, statusCheckRollup: { contexts } } }] } };
    } catch (e) {
      failed++;
      out(`::error::#${pr.number}: incomplete status rollup evidence (${errorCode(e)})`);
      return null;
    }
  };
  const readOne = async (number) => (await gh.graphql(ONE, { ...vars, number })).repository.pullRequest;
  const readFresh = async (number) => withCompleteRollup(await readOne(number));
  let prs = [];
  if (only !== null) prs = [await readOne(only)].filter(Boolean);
  else if (sw.mode === "canary") prs = (await Promise.all([...sw.prs].map(readOne))).filter(Boolean);
  else for (let after = null; ;) {
    const page = (await gh.graphql(LIST, { owner, name, after })).repository.pullRequests;
    prs.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) break;
    after = page.pageInfo.endCursor;
  }
  const complete = [];
  for (const pr of prs) {
    const candidate = await withCompleteRollup(pr);
    if (candidate) complete.push(candidate);
  }
  prs = complete;
  let mainRed = null;
  try {
    const sha = (await gh.get("/branches/main"))?.commit?.sha;
    if (typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha)) mainRed = await mainPushRed(gh, repo, sha, readWorkflow);
  } catch (e) {
    out(`::warning::main push state unavailable (${errorCode(e)})`);
  }
  const ctx = { sw, required, now, force, repo, mainRed, releaseSet: releaseAllowlist(env.RELEASE_FREEZE) };
  // A pending higher-tier arm is still waiting for the queue. Evaluate it as a candidate with the same holds and checks.
  ctx.higherTierWaiting = prs.some(p => hasHigherTier(p) &&
    decide({ ...p, autoMergeRequest: null }, { ...ctx, force: false }).action === "arm");
  out(`${SWITCH}=${sw.mode}${sw.mode === "canary" ? ` (${[...sw.prs].join(",")})` : ""}; required: ${safe(required.map((c) => c.context).join(", ")) || "none"}; ${prs.length} PR(s)`);
  const acted = [];
  for (const p of prs) {
    let d = decide(p, ctx);
    if (d.action === "none") { if (only !== null || sw.mode === "canary") out(`#${p.number}: none (${safe(d.why)})`); continue; }
    try {
      const fresh = await readFresh(p.number);
      const again = fresh ? decide(fresh, { ...ctx, now: Date.now() }) : { action: "none", why: "PR unreadable" };
      if (again.action !== d.action) { out(`#${p.number}: ${d.action} dropped on a fresh read (${safe(again.why)})`); continue; }
      d = again;
      if (d.action === "arm") {
        let target = fresh;
        try {
          await gh.graphql(ARM, { id: fresh.id, head: fresh.headRefOid });
        } catch (e) {
          if (!CLEAN.test(String(e.message))) throw e;
          // The direct queue entry is a new decision: read the PR again (a hold label may have arrived since).
          target = await readFresh(p.number);
          const last = target ? decide(target, { ...ctx, now: Date.now() }) : { action: "none", why: "PR unreadable" };
          if (last.action !== "arm") { out(`#${p.number}: enqueue dropped on a fresh read (${safe(last.why)})`); continue; }
          await gh.graphql(ENQUEUE, { id: target.id, head: target.headRefOid });
        }
        fresh.headRefOid = target.headRefOid;
      } else {
        await gh.graphql(DISARM, { id: fresh.id });
      }
      acted.push({ number: p.number, action: d.action, head: fresh.headRefOid, why: d.why });
      out(`#${p.number}: ${d.action === "arm" ? "armed" : "disarmed"} at ${String(fresh.headRefOid).slice(0, 12)} (${safe(d.why)})`);
    } catch (e) {
      failed++;
      const code = errorCode(e);
      out(`::error::#${p.number}: ${d.action} failed (${code})`);
      if (code === "no_rights") out(`::error::the author token (PR_REVIEW_COMMENT_TOKEN) needs Pull requests and Contents write on ${repo} to arm auto-merge`);
    }
  }
  return { acted, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let acted = [], failed = 1;
  try { ({ acted, failed } = await run(process.env)); } catch (e) { console.log(`::error::auto-merge run failed (${errorCode(e)})`); }
  if (process.env.GITHUB_STEP_SUMMARY && acted.length)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, acted.map((a) => `- #${a.number} ${a.action} @ ${a.head.slice(0, 12)}: ${safe(a.why)}\n`).join(""));
  if (failed) process.exitCode = 1;
}
