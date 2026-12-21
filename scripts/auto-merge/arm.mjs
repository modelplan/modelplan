// SPDX-License-Identifier: MIT
// auto-merge-on-approval.yml (WP5, final spec 2.2). Entry point of the lander: it checks the switch and the selector,
// then async.mjs reads the PRs in scope (every open PR for "on", the listed ones for "canary") and the main ruleset's
// required checks, decides each PR with decide.mjs and submits it to the merge queue through GitHub's asynchronous merge
// endpoint with the author's token, so the merge_group actor is the author (trusted-mac.yml admits owner-Mac jobs for
// that actor only). Every submission is re-decided on a fresh read first and names the head it was decided on (sha):
// a push between the read and the submission makes GitHub refuse it.
//
// Env: GH_TOKEN (author token), GITHUB_REPOSITORY, AUTO_MERGE_ON_APPROVAL (off | on | canary:<pr>[,<pr>]),
// AUTO_MERGE_STACKS (off | on | canary:<pr>[,<pr>]; native stacks, off when unset), RELEASE_FREEZE (off | on),
// PR (optional: only this PR), FORCE ("true" with PR: ignore an earlier merge-queue removal at this head),
// WAKE_HEAD (status, workflow_run and pull_request_target events: the head the event concerns; the run evaluates only PRs
// at that head, plus the higher priorities that could hold them, and earlier P2/P3 merge requests that a ready P0/P1
// withdraws; a PR that leaves that head during the run is not submitted), WAKE_PR, WAKE_ACTION and WAKE_LABEL (pull_request_target: the PR, action and label of the event),
// WAKE_RUN_EVENT (workflow_run: the event of the completed run; pull_request_review is an approval signal),
// WAKE_BRANCH (workflow_run: the head branch of the completed run, which identifies the approved PR).
// A pull_request_target or approval wake submits only the PR it concerns, or the stack prefix that ends at it,
// LANDER_READINESS_FILE (optional: not-ready evidence that the workflow carries between runs, evidence.mjs).
// Each run logs its REST and GraphQL request counts (LANDER_API).
import { appendFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { client } from "../merge-gates/github.mjs";
import { REMOVAL_FIELDS } from "./queue-removals.mjs";
import { evidenceFile } from "./evidence.mjs";
import { LANDING_BLOCKERS, STACK_SWITCH, SWITCH, parseSwitch, releaseFrozen, requiredChecks } from "./decide.mjs";

const ROLLUP_NODES = `nodes { __typename
    ... on StatusContext { context state creator { login } }
    ... on CheckRun { name status conclusion startedAt checkSuite { app { databaseId } } } }`;
const ROLLUP_PAGE_INFO = "pageInfo { hasNextPage endCursor }";
// The head commit with its first page of checks; completeRollup reads the rest.
export const HEAD_ROLLUP = `commits(last: 1) { nodes { commit { oid committedDate statusCheckRollup { contexts(first: 100) { ${ROLLUP_PAGE_INFO} ${ROLLUP_NODES} } } } } }`;
const fields = `id number state isDraft baseRefName headRefOid isCrossRepository isInMergeQueue mergeable mergeStateStatus reviewDecision
  headRepository { nameWithOwner }
  author { login ... on User { databaseId } }
  labels(first: 50) { nodes { name } }
  autoMergeRequest { enabledAt enabledBy { login } }
  ${HEAD_ROLLUP}
  timelineItems(last: 20, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) { ${REMOVAL_FIELDS} }`;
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

// Withdraws an auto-merge request that an earlier lander or a person enabled.
export const DISARM = `mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { pullRequest { number } } }`;
const SHA = /^[0-9a-f]{40}$/;
const NO_RIGHTS = /resource not accessible|must have (?:write|admin)|permission|forbidden|HTTP 403/i;

// Use a fixed error category for run failures and redact API diagnostics before logging per-PR errors.
export function errorCode(e) {
  const m = String(e?.message ?? e);
  if (NO_RIGHTS.test(m)) return "no_rights";
  if (/expected ?head|head (?:branch )?(?:was )?(?:changed|modified)/i.test(m)) return "head_moved";
  const http = /HTTP (\d{3})/.exec(m);
  if (http) return `http_${http[1]}`;
  return /^graphql:/.test(m) ? "graphql_error" : "error";
}
const safe = (v) => String(v ?? "").replace(/[^\w .,:/@#=()-]/g, "?").slice(0, 120);
const httpStatus = error => Number.isInteger(error?.status) ? error.status :
  /\bHTTP (\d{3})\b/.exec(String(error?.message ?? error))?.[1] ?? "unavailable";

// Keep the first API diagnostic only. The shared GraphQL client truncates its JSON, so extract
// the two allowed string fields independently. Never print the raw response, metadata or headers.
function sweepFailures(out, token) {
  const numbers = new Set();
  const scope = new AsyncLocalStorage();
  let runFailed = false;
  return {
    withPr: (number, read) => scope.run(number, read),
    retry(status) {
      const number = scope.getStore();
      out(`::warning::${number ? `#${number}` : "repository"}: GitHub API HTTP ${status}; retrying read`);
    },
    run(stage, error) {
      runFailed = true;
      out(`::error::auto-merge ${stage} failed (${errorCode(error)}) [repository, HTTP ${httpStatus(error)}]`);
    },
    record(number, action, error, head) {
      numbers.add(number);
      const raw = String(error?.message ?? error);
      const field = (key) => {
        const quoted = new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(raw)?.[1];
        try { return quoted ? JSON.parse(quoted) : ""; } catch { return ""; }
      };
      const code = errorCode(error);
      const graphql = raw.startsWith("graphql:");
      const type = graphql ? field("type") : error?.type;
      let message = graphql ? field("message") || raw.slice("graphql:".length).replace(/^\s*\[.*/s, "") : field("message") || raw;
      if (token) message = message.replaceAll(token, "[redacted]");
      if (message.includes("::")) message = message.split("::", 1)[0];
      message = message
        .split(/\r?\n|\\[rn]|[\s"{,](?:headers?|authorization|cookie|set-cookie|x-[\w-]+|[\w-]*token)\s*["']?\s*[:=]/i)[0]
        .replace(/\b(?:bearer|basic)\s+\S+|\b(?:gh[pousr]_|github_pat_)\w+/gi, "[redacted]")
        .trim();
      const safeType = typeof type === "string" && /^[A-Z][A-Z_]{0,60}$/i.test(type) && (!token || !type.includes(token));
      const category = safeType ? `${code}/${type}` : code;
      const at = /^[0-9a-f]{40}$/.test(head) ? ` [head ${head}]` : "";
      out(`::error::#${number}: ${action} failed (${category}): ${safe(message) || "GitHub supplied no diagnostic"} [HTTP ${httpStatus(error)}]${at}`);
    },
    finish(acted) {
      if (numbers.size) out(`::error::auto-merge failed for ${[...numbers].map(number => `#${number}`).join(", ")}`);
      return { acted, failed: numbers.size + Number(runFailed) };
    },
  };
}

// The PRs an event concerns: {head, pr, approval, branch}, all null or false for scheduled and manual runs, which carry no wake.
// pr: only this PR; approval: only the PR of this branch, and only while GitHub shows it as approved at this head. {skip}: the event cannot clear a
// blocker. {error}: a PR event or an approval that names no exact PR or head; it never widens to other PRs.
export function wakeOf(env) {
  const event = env.GITHUB_EVENT_NAME;
  const wake = { head: null, pr: null, approval: false, branch: null };
  if (!["status", "workflow_run", "pull_request_target"].includes(event)) return wake;
  const head = String(env.WAKE_HEAD ?? "").trim();
  if (head && !SHA.test(head)) return { error: "WAKE_HEAD is not a commit SHA" };
  if (event === "pull_request_target") {
    const cleared = env.WAKE_ACTION === "ready_for_review"
      || (env.WAKE_ACTION === "unlabeled" && LANDING_BLOCKERS.includes(env.WAKE_LABEL));
    if (!cleared) return { skip: "the PR event clears no landing blocker" };
    if (!/^[1-9]\d*$/.test(String(env.WAKE_PR ?? ""))) return { error: "WAKE_PR is not a pull request number" };
    wake.pr = Number(env.WAKE_PR);
  }
  wake.approval = event === "workflow_run" && env.WAKE_RUN_EVENT === "pull_request_review";
  if (wake.approval) {
    wake.branch = String(env.WAKE_BRANCH ?? "");
    if (!wake.branch) return { error: "the approval names no branch" };
  }
  if (!head && (wake.pr !== null || wake.approval)) return { error: "the event names no head" };
  return { ...wake, head: head || null };
}

async function reconcile(env, { gh, now, out, failures, requestCounts, store }) {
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
  const wake = wakeOf(env);
  if (wake.error) { out(`::error::${wake.error}; nothing done`); return { acted: [], failed: 1 }; }
  if (wake.skip) { out(`${wake.skip}; nothing to do`); return { acted: [], failed: 0 }; }
  const stacks = parseSwitch(env[STACK_SWITCH]);
  if (stacks.malformed) out(`::warning::${STACK_SWITCH}="${safe(stacks.malformed)}" is not off, on or canary:<pr>; treated as off`);
  gh ??= client({ token: env.GH_TOKEN, repo, onRetry: failures.retry, requestCounts, ...(env.GITHUB_API_URL ? { api: env.GITHUB_API_URL } : {}) });
  const only = rawPr ? Number(rawPr) : null;
  const force = only !== null && env.FORCE === "true";
  const releaseFreeze = typeof env.RELEASE_FREEZE !== "string" || releaseFrozen(env.RELEASE_FREEZE);
  const loadRequired = async () => releaseFreeze ? [] : requiredChecks(await gh.get("/rules/branches/main"));
  // "on" and "canary" share one submission path; "on" only widens the scope to every open PR.
  const { runAsync, submitMerge } = await import("./async.mjs");
  return runAsync({ gh, submit: gh.put ?? submitMerge(env, requestCounts), now, out, repo, sw, stacks, loadRequired, only, force, owner, name,
    releaseFreeze, failures, wake: only === null ? wake.head : null, wakePr: wake.pr, wakeApproval: wake.approval, wakeBranch: wake.branch, store });
}

// The client counts every request attempt by endpoint family; everything but GraphQL is REST.
export function apiUsage(requestCounts) {
  let rest = 0, graphql = 0;
  for (const [family, count] of requestCounts) family === "graphql" ? graphql += count : rest += count;
  return `LANDER_API rest=${rest} graphql=${graphql}`;
}

export async function run(env, { gh = null, now = Date.now(), out = console.log, requestCounts = gh ? null : new Map(),
  store = evidenceFile(env.LANDER_READINESS_FILE) } = {}) {
  const failures = sweepFailures(out, env.GH_TOKEN);
  try {
    const result = await reconcile(env, { gh, now, out, failures, requestCounts, store });
    if (requestCounts && parseSwitch(env[SWITCH]).mode !== "off") out(apiUsage(requestCounts));
    if (env.GITHUB_EVENT_NAME === "schedule" && parseSwitch(env[SWITCH]).mode !== "off" && !result.failed)
      out("LANDER_SWEEP completed");
    return result;
  } catch (e) {
    failures.run("reconcile", e);
    return failures.finish([]);
  }
}

async function main() {
  const { acted, failed } = await run(process.env);
  if (process.env.GITHUB_STEP_SUMMARY && acted.length)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, acted.map((a) => `- #${a.number} ${a.action} @ ${a.head.slice(0, 12)}: ${safe(a.why)}\n`).join(""));
  if (failed) process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // Let this module finish loading before async.mjs imports its shared queries.
  main().catch(e => {
    console.log(`::error::auto-merge run failed (${errorCode(e)})`);
    process.exitCode = 1;
  });
}
