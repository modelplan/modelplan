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
import { recordSubmissions } from "./mac-retry.mjs";
import { RELEASE_FIELDS } from "../merge-gates/release.mjs";
import { freezeOn } from "../merge-gates/rules.mjs";
import { listFile, startFreeze } from "../merge-gates/release-freeze.mjs";
import { REMOVAL_FIELDS } from "./queue-removals.mjs";
import { evidenceFile, submissionRecord } from "./evidence.mjs";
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
// The refusal that only says a required check has not reported yet, as the whole message. The async merge puts a second
// "Pull request " after the colon (#2705). The run logs mask the quote characters, so every usual matching pair counts; a
// name never contains one, so no second reason can hide in it.
const CHECK_NAME = "[^\"'`\u201c\u201d\u2018\u2019\\r\\n]+";
const EXPECTED_CHECK = new RegExp("^(?:Pull request could not be added to the merge queue: (?:Pull request )?)?Required status check "
  + `(?:${["\"\"", "''", "``", "\u201c\u201d", "\u2018\u2019"].map(([open, close]) => open + CHECK_NAME + close).join("|")}) is expected\\.$`);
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
      if ((action === "submit" || action === "async merge") && EXPECTED_CHECK.test(diagnostic)) {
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

async function reconcile(env, { gh, now, out, failures, requestCounts, store, submissions }) {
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
  // #2724: a retry after a missing hosted Mac waits for the Mac PRs that this run submitted. runAsync submits through gh.put.
  gh.put = recordSubmissions(gh, gh.put ?? (await import("./async.mjs")).submitMerge(env, requestCounts));
  const releaseFreeze = freezeOn(env);
  const loadRequired = async () => releaseFreeze ? [] : requiredChecks(await gh.get("/rules/branches/main"));
  // "on" and "canary" share one submission path; "on" only widens the scope to every open PR.
  const { runAsync, submitMerge } = await import("./async.mjs");
  const result = await runAsync({ gh, submit: gh.put ?? submitMerge(env, requestCounts), now, out, repo, sw, stacks, loadRequired, only, force, owner, name,
    releaseFreeze, failures, store, submissions });
  if (releaseFrozen(env.RELEASE_FREEZE)) out(freezeSeen(submissions));
  return result;
}

export const FREEZE_POLL_MS = 60 * 1000;
export const FREEZE_WAIT_MS = 25 * 60 * 1000;
const FREEZE_SEEN = "Release freeze seen";
const NONE_UNRESOLVED = "unresolved submissions: none";
// A frozen run's last word, as an annotation of its job: activation reads it there without any workflow permission.
const freezeSeen = record => {
  const open = record?.open()?.map(({ number, state }) => `#${number} (${state})`);
  return `::notice title=${FREEZE_SEEN}::${!open ? "submission record unavailable" : open.length ? `unresolved submissions: ${open.join(", ")}` : NONE_UNRESOLVED}`;
};

// #2648: every lander job runs in one concurrency group (auto-merge-on-approval) and jobs of a group never overlap. So a
// job that started after the freeze was set, has finished and saw it proves that no earlier sweep, listed or not, is still
// alive, and every later one starts with the new value. Returns what the newest such job reported. The listing only
// finds that job: when it is late, activation waits longer.
async function frozenLanderRun(gh, cutoff, { out, clock, wait }) {
  const read = new Set();
  out("Waiting for a lander run that started after the freeze was set");
  for (const deadline = clock() + FREEZE_WAIT_MS; ;) {
    const { workflow_runs: runs } = await gh.get("/actions/workflows/auto-merge-on-approval.yml/runs?branch=main&status=completed&per_page=100");
    for (const run of runs) {
      const key = `${run.id}/${run.run_attempt}`;
      if (run.conclusion === "skipped" || !(Date.parse(run.updated_at) > cutoff) || read.has(key)) continue;
      read.add(key);
      for (const job of (await gh.get(`/actions/runs/${run.id}/jobs`)).jobs) {
        if (job.status !== "completed" || !(Date.parse(job.started_at) > cutoff)) continue;
        const seen = (await gh.get(`/check-runs/${job.id}/annotations`)).find(a => a.title === FREEZE_SEEN);
        if (seen) return seen.message;
      }
    }
    if (clock() >= deadline) throw new Error("no lander run has reported the freeze; the lander switch must be on");
    await wait(FREEZE_POLL_MS);
  }
}

// The lander's half of a freeze (#2603, #2648); it goes with the lander. The freeze itself is release-freeze.mjs: the
// variable, the wait for gate runs from before it, auto-merge off and an empty merge queue, and the saved list that
// `release-freeze.mjs end` restores. This adds what only the lander needs. Disable native arming first so a verified
// withdrawal of the trial requests cannot be rearmed while the freeze is active, start the freeze, wait for a lander run
// that saw it, and check the trial requests once more and start again, because an earlier run may have queued a PR.
// Success is reported only after that, and never while a submission has no known outcome. Keep arming disabled, and the
// variable set, if activation fails; repeat the command.
async function activateReleaseFreeze(env, { gh, out, failures, clock, wait, list }) {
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
        // A queued PR belongs to startFreeze.
        if (!confirmed.isInMergeQueue && confirmed.state === "OPEN" && confirmed.autoMergeRequest !== null) {
          failures.record(number, "freeze activation", new Error("native auto-merge request still present"));
        }
      } catch (e) {
        failures.record(number, "freeze activation", e);
      }
    }
  };
  const freeze = async () => {
    const { since, left } = await startFreeze(gh, { repository: repo, list, out, clock, wait });
    for (const number of left) {
      failures.record(number, "freeze activation", new Error("PR is still in the merge queue or has auto-merge on"));
    }
    return since;
  };
  await drainTrial();
  const before = failures.finish(acted);
  if (before.failed) return before;
  let since;
  try {
    // A retry keeps the earlier change time, so the newest frozen run since then counts.
    since = await freeze();
    const report = await frozenLanderRun(gh, since, { out, clock, wait });
    if (report !== NONE_UNRESOLVED) throw new Error(report);
  } catch (e) {
    failures.run("freeze activation", e);
    out(`Release freeze not confirmed: ${String(e?.message ?? e).replace(/[^\w .,:/@#=()-]/g, "?")}`);
  }
  await drainTrial();
  // What that lander run or an earlier sweep queued is taken out as well.
  if (since !== undefined) await freeze().catch(e => failures.run("freeze activation", e));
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
  store = evidenceFile(env.LANDER_READINESS_FILE), submissions = submissionRecord(env.LANDER_READINESS_FILE), activateFreeze = false,
  clock = Date.now, wait = delay, freezeList = listFile(env.RELEASE_FREEZE_LIST || undefined) } = {}) {
  const failures = sweepFailures(out, env.GH_TOKEN);
  try {
    if (activateFreeze) return await activateReleaseFreeze(env, { gh, out, failures, clock, wait, list: freezeList });
    const result = await reconcile(env, { gh, now, out, failures, requestCounts, store, submissions });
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
