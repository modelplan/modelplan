// SPDX-License-Identifier: MIT
// auto-merge-on-approval.yml (WP5, final spec 2.2). Reads the open PRs into main (or one PR on dispatch) and the main
// ruleset's required checks, decides each PR with decide.mjs and arms or withdraws GitHub's native auto-merge through
// GraphQL with the author's token, so the merge_group actor is the author (trusted-mac.yml admits owner-Mac jobs for
// that actor only). Every mutation is re-decided on a fresh read of that PR first, and an arm names the head it was
// decided on (expectedHeadOid): a push between the read and the arm makes GitHub refuse it.
//
// Env: GH_TOKEN (author token), GITHUB_REPOSITORY, AUTO_MERGE_ON_APPROVAL (off | on | canary:<pr>[,<pr>]),
// PR (optional: only this PR), FORCE ("true" with PR: ignore an earlier merge-queue removal at this head).
import { appendFileSync } from "node:fs";
import { client } from "../merge-gates/github.mjs";
import { SWITCH, decide, parseSwitch, requiredContexts } from "./decide.mjs";

const FIELDS = `id number state isDraft baseRefName headRefOid isCrossRepository isInMergeQueue mergeable reviewDecision
  headRepository { nameWithOwner }
  author { login ... on User { databaseId } }
  labels(first: 50) { nodes { name } }
  autoMergeRequest { enabledAt enabledBy { login } }
  commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { contexts(first: 100) { nodes { __typename
    ... on StatusContext { context state }
    ... on CheckRun { name status conclusion startedAt } } } } } } }
  timelineItems(last: 20, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) { nodes { ... on RemovedFromMergeQueueEvent { createdAt reason } } }`;
export const LIST = `query($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) {
  pullRequests(states: OPEN, baseRefName: "main", first: 25, after: $after) { pageInfo { hasNextPage endCursor } nodes { ${FIELDS} } } } }`;
export const ONE = `query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
  pullRequest(number: $number) { ${FIELDS} } } }`;
export const ARM = `mutation($id: ID!, $head: GitObjectID!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, expectedHeadOid: $head }) {
  pullRequest { number autoMergeRequest { enabledAt } isInMergeQueue } } }`;
// A PR that is already mergeable cannot take an auto-merge request on some API paths; it is queued directly, under
// the same expected head and the same account.
export const ENQUEUE = `mutation($id: ID!, $head: GitObjectID!) { enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) {
  mergeQueueEntry { position } } }`;
export const DISARM = `mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { pullRequest { number } } }`;
const CLEAN = /clean status|is in clean|already mergeable|can(?:not|'t) enable auto-?merge/i;
const NO_RIGHTS = /resource not accessible|must have (?:write|admin)|permission|forbidden|HTTP 403/i;

export async function run(env, { gh = null, now = Date.now(), out = console.log } = {}) {
  const repo = env.GITHUB_REPOSITORY;
  const [owner, name] = String(repo).split("/");
  const sw = parseSwitch(env[SWITCH]);
  if (sw.malformed) out(`::warning::${SWITCH}="${sw.malformed}" is not off, on or canary:<pr>; treated as off`);
  if (sw.mode === "off") { out(`${SWITCH} is off; nothing to do`); return { acted: [], failed: 0 }; }
  gh ??= client({ token: env.GH_TOKEN, repo, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  const only = /^\d+$/.test(String(env.PR ?? "").trim()) ? Number(env.PR) : null;
  const force = only !== null && env.FORCE === "true";
  const required = requiredContexts(await gh.get("/rules/branches/main"));
  const readOne = async (number) => (await gh.graphql(ONE, { owner, name, number })).repository.pullRequest;
  let prs = [];
  if (only !== null) prs = [await readOne(only)].filter(Boolean);
  else if (sw.mode === "canary") prs = (await Promise.all([...sw.prs].map(readOne))).filter(Boolean);
  else for (let after = null; ;) {
    const page = (await gh.graphql(LIST, { owner, name, after })).repository.pullRequests;
    prs.push(...page.nodes);
    if (!page.pageInfo.hasNextPage) break;
    after = page.pageInfo.endCursor;
  }
  const ctx = { sw, required, now, force, repo };
  out(`${SWITCH}=${sw.mode}${sw.mode === "canary" ? ` (${[...sw.prs].join(",")})` : ""}; required: ${required.join(", ") || "none"}; ${prs.length} PR(s)`);
  const acted = [];
  let failed = 0;
  for (const p of prs) {
    let d = decide(p, ctx);
    if (d.action === "none") { if (only !== null || sw.mode === "canary") out(`#${p.number}: none (${d.why})`); continue; }
    try {
      const fresh = await readOne(p.number);
      const again = fresh ? decide(fresh, { ...ctx, now: Date.now() }) : { action: "none", why: "PR unreadable" };
      if (again.action !== d.action) { out(`#${p.number}: ${d.action} dropped on a fresh read (${again.why})`); continue; }
      d = again;
      if (d.action === "arm") {
        try {
          await gh.graphql(ARM, { id: fresh.id, head: fresh.headRefOid });
        } catch (e) {
          if (!CLEAN.test(String(e.message))) throw e;
          await gh.graphql(ENQUEUE, { id: fresh.id, head: fresh.headRefOid });
        }
      } else {
        await gh.graphql(DISARM, { id: fresh.id });
      }
      acted.push({ number: p.number, action: d.action, head: fresh.headRefOid, why: d.why });
      out(`#${p.number}: ${d.action === "arm" ? "armed" : "disarmed"} at ${String(fresh.headRefOid).slice(0, 12)} (${d.why})`);
    } catch (e) {
      failed++;
      const msg = String(e?.message ?? e).split("\n")[0];
      out(`::error::#${p.number}: ${d.action} failed: ${msg}`);
      if (NO_RIGHTS.test(msg)) out(`::error::the author token (PR_REVIEW_COMMENT_TOKEN) needs Pull requests and Contents write on ${repo} to arm auto-merge`);
    }
  }
  return { acted, failed };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { acted, failed } = await run(process.env);
  if (process.env.GITHUB_STEP_SUMMARY && acted.length)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, acted.map((a) => `- #${a.number} ${a.action} @ ${a.head.slice(0, 12)}: ${a.why}\n`).join(""));
  if (failed) process.exitCode = 1;
}
