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
// LANDER_READINESS_FILE (optional: not-ready evidence that the workflow carries between runs, evidence.mjs).
// Every run without PR reconciles all PRs in scope, whatever event started it (#2553).
// Each run logs its REST and GraphQL request counts (LANDER_API).
import { appendFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { client } from "../merge-gates/github.mjs";
import { RELEASE_FIELDS } from "../merge-gates/release.mjs";
import { REMOVAL_FIELDS } from "./queue-removals.mjs";
import { evidenceFile } from "./evidence.mjs";
import { STACK_SWITCH, SWITCH, TRIAL_EXCLUDED_PRS, parseSwitch, releaseFrozen, requiredChecks } from "./decide.mjs";

const ROLLUP_NODES = `nodes { __typename
    ... on StatusContext { context state creator { login ... on Bot { databaseId } } }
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
  timelineItems(last: 20, itemTypes: [REMOVED_FROM_MERGE_QUEUE_EVENT]) { ${REMOVAL_FIELDS} }
  ${RELEASE_FIELDS}`;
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
export const withdrawAutoMerge = (gh, pr) => gh.graphql(DISARM, { id: pr.id }, { retry: false });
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
      const raw = String(error?.message ?? error);
      // Match the entire refusal before redaction or truncation can hide a second reason.
      const diagnostic = action === "submit" ? raw.replace(/^HTTP (?:200|202|405|409|422) /, "") : raw;
      if ((action === "submit" || action === "async merge") &&
          /^(?:Pull request could not be added to the merge queue: )?Required status check "[^"\r\n]+" is expected\.$/.test(diagnostic)) {
        out(`::warning::#${number}: awaiting a required status check; will reconsider on a later run`);
        return;
      }
      numbers.add(number);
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
    releaseFreeze, failures, store });
}

const FREEZE_VARIABLE = "/actions/variables/RELEASE_FREEZE";
const LANDER_RUNS = "/actions/workflows/auto-merge-on-approval.yml/runs";
// In the order a run passes through them, so a run that advances between two reads is seen in the later one.
const ACTIVE_RUNS = ["requested", "waiting", "pending", "queued", "in_progress"];
// A lander run that ends without success may leave a merge request that GitHub accepted and has not settled. GitHub offers
// no list of such requests and documents no limit for them, so freeze activation gives them this long after the run ended.
export const FREEZE_SETTLE_MS = 15 * 60 * 1000;
export const FREEZE_POLL_MS = 20 * 1000;
export const FREEZE_WAIT_MS = 25 * 60 * 1000;
// How far back a run that ended recently may have been created: far beyond its five-minute limit and its wait for the writer lock.
const FREEZE_LOOKBACK_MS = 60 * 60 * 1000;

// #2648: a run reads RELEASE_FREEZE once, so one created before the variable was set may still submit. Returns after two
// consecutive reads (the run listing may lag) find no such run active and none that ended uncertainly a moment ago;
// throws when that takes too long. since: GitHub's own time of the variable's last change.
async function drainLanderRuns(gh, since, { out, clock, wait }) {
  const cutoff = Date.parse(since);
  if (!Number.isFinite(cutoff)) throw new Error("RELEASE_FREEZE has no change time");
  const list = async query => {
    const { items, complete } = await gh.pages(`${LANDER_RUNS}?${query}`, "workflow_runs", 1000);
    if (!complete || items.some(r => !Number.isSafeInteger(r?.id) || !Number.isFinite(Date.parse(r.created_at)) || !Number.isFinite(Date.parse(r.updated_at))))
      throw new Error("incomplete lander run listing");
    return items.filter(r => Date.parse(r.created_at) <= cutoff);
  };
  // A waiting run that a newer event replaced is cancelled before its job starts; it submitted nothing.
  const idle = new Map();
  const neverStarted = async id => {
    if (!idle.has(id)) {
      const { items, complete } = await gh.pages(`/actions/runs/${id}/jobs?filter=all`, "jobs", 100);
      idle.set(id, complete && items.every(job => Array.isArray(job?.steps) && !job.steps.length && !job.runner_id));
    }
    return idle.get(id);
  };
  const outstanding = async () => {
    const found = new Set();
    for (const status of ACTIVE_RUNS) for (const r of await list(`status=${status}`)) found.add(r.id);
    const from = new Date(Math.min(clock(), cutoff) - FREEZE_LOOKBACK_MS).toISOString();
    for (const r of await list(`created=${from}..${new Date(cutoff).toISOString()}`)) {
      if (r.status !== "completed") { found.add(r.id); continue; }
      if (clock() - Date.parse(r.updated_at) >= FREEZE_SETTLE_MS) continue;
      // A rerun's conclusion says nothing about the attempt before it.
      if (r.run_attempt === 1 && ["success", "skipped"].includes(r.conclusion)) continue;
      if (r.conclusion === "cancelled" && await neverStarted(r.id)) continue;
      found.add(r.id);
    }
    return [...found];
  };
  const deadline = clock() + FREEZE_WAIT_MS;
  let reported = "";
  for (let clear = 0; ;) {
    const runs = await outstanding();
    clear = runs.length ? 0 : clear + 1;
    if (clear === 2) return;
    if (clock() >= deadline) throw new Error(`lander runs from before the freeze are not settled: ${runs.join(", ") || "unconfirmed"}`);
    const now = runs.join(", ");
    if (now && now !== reported) out(`Waiting for lander runs from before the freeze: ${now}`);
    reported = now;
    await wait(FREEZE_POLL_MS);
  }
}

// Operator entry point for starting a freeze. Disable native arming first so a verified withdrawal cannot be rearmed
// while the freeze is active. Then stop ordinary admission by setting the variable, wait for the lander runs that may have
// read it before, and check the trial PRs once more, because such a run may have queued one (#2648). Success is reported
// only after that. Keep arming disabled, and the variable set, if activation fails; retry after queued entries have drained.
async function activateReleaseFreeze(env, { gh, out, failures, clock, wait }) {
  const repo = env.GITHUB_REPOSITORY;
  const [owner, name] = repo.split("/");
  gh ??= client({ token: env.GH_TOKEN, repo });
  const { trialDecision } = await import("./trial.mjs");
  const acted = [];
  await gh.patch("", { allow_auto_merge: false });
  if ((await gh.get("")).allow_auto_merge !== false) throw new Error("native auto-merge still enabled");
  const read = async number => {
    const pr = (await gh.graphql(ONE, { owner, name, number })).repository?.pullRequest;
    if (pr?.number !== number || !["OPEN", "CLOSED", "MERGED"].includes(pr.state) ||
      typeof pr.isInMergeQueue !== "boolean" || !Object.hasOwn(pr, "autoMergeRequest"))
      throw new Error("trial PR state unavailable");
    return pr;
  };
  const drainTrial = async () => {
    for (const number of TRIAL_EXCLUDED_PRS) {
      try {
        const pr = await read(number);
        if (trialDecision(pr, { repo, trialEligible: true, releaseFreeze: true })?.action === "disarm") {
          await withdrawAutoMerge(gh, pr);
          acted.push({ number, action: "disarm", head: pr.headRefOid, why: "armed but freeze" });
        }
        const confirmed = await read(number);
        if (pr.isInMergeQueue || confirmed.isInMergeQueue) {
          out(`#${number}: in the merge queue; wait for it to leave before activating freeze`);
          failures.record(number, "freeze activation", new Error("trial PR is in the merge queue"));
        } else if (confirmed.state === "OPEN" && confirmed.autoMergeRequest !== null) {
          failures.record(number, "freeze activation", new Error("native auto-merge request still present"));
        }
      } catch (e) {
        failures.record(number, "freeze activation", e);
      }
    }
  };
  await drainTrial();
  const before = failures.finish(acted);
  if (before.failed) return before;
  try {
    // A retry keeps an earlier change time: runs created since then already read the freeze.
    let variable = await gh.get(FREEZE_VARIABLE);
    if (!releaseFrozen(variable?.value)) {
      await gh.patch(FREEZE_VARIABLE, { name: "RELEASE_FREEZE", value: "on" });
      variable = await gh.get(FREEZE_VARIABLE);
      if (!releaseFrozen(variable?.value)) throw new Error("RELEASE_FREEZE is not set");
    }
    await drainLanderRuns(gh, variable.updated_at, { out, clock, wait });
  } catch (e) {
    failures.run("freeze activation", e);
    out(`Release freeze not confirmed: ${safe(e?.message ?? e)}`);
  }
  await drainTrial();
  const result = failures.finish(acted);
  out(result.failed ? "Release freeze NOT confirmed; keep RELEASE_FREEZE and native auto-merge as they are and run this command again"
    : "Release freeze active; native auto-merge disabled");
  return result;
}

// The client counts every request attempt by endpoint family; everything but GraphQL is REST.
export function apiUsage(requestCounts) {
  let rest = 0, graphql = 0;
  for (const [family, count] of requestCounts) family === "graphql" ? graphql += count : rest += count;
  return `LANDER_API rest=${rest} graphql=${graphql}`;
}

export async function run(env, { gh = null, now = Date.now(), out = console.log, requestCounts = gh ? null : new Map(),
  store = evidenceFile(env.LANDER_READINESS_FILE), activateFreeze = false,
  clock = Date.now, wait = delay } = {}) {
  const failures = sweepFailures(out, env.GH_TOKEN);
  try {
    if (activateFreeze) return await activateReleaseFreeze(env, { gh, out, failures, clock, wait });
    const result = await reconcile(env, { gh, now, out, failures, requestCounts, store });
    if (requestCounts && parseSwitch(env[SWITCH]).mode !== "off") out(apiUsage(requestCounts));
    if (["status", "workflow_run", "schedule"].includes(env.GITHUB_EVENT_NAME) && parseSwitch(env[SWITCH]).mode !== "off" && !result.failed)
      out("LANDER_SWEEP completed");
    return result;
  } catch (e) {
    failures.run("reconcile", e);
    return failures.finish([]);
  }
}

async function main() {
  const { acted, failed } = await run(process.env, { activateFreeze: process.argv[2] === "--freeze" });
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
