#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #3052: the one check of a pull request's standing. It asks two things:
//   1. the approved target does not change together with the product code that is measured against it;
//   2. the pull request names its issues, and each of them is open, in an open milestone, with a done-when and without an
//      open blocker.
// The `checks` job of repo-checks.yml runs main's copy (a pull request: the base branch's) on every pull request event, from
// the first draft push, and again on a merge group for each pull request it adds to its base. Issues change while a head
// does not, so nothing about them is kept from an earlier run. The repository variable ISSUE_CHECK=off switches the second
// question off, so a fault in main's rule cannot refuse its own repair. The workflow step reads it too, for a copy of this
// file that does not load.
//   node approved-target.mjs                in the checks job (reads the event)
//   node approved-target.mjs --audit        on a push to main, for skipped merge-group reads (#3403)
//   node approved-target.mjs --issue <n>    at the start of work, before a pull request exists
// It stands alone (Node built-ins only), because the workflow takes this one file from the base.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const STATE_TABLE = /^desktop\/tests\/shared\/states\/[^/]+\.json$/;

// The approved target, in one place (docs/design-reference.md).
export const TARGET_FILES = Object.freeze([
  STATE_TABLE, // words, states, actions, movement
  /^desktop\/official-visuals\/cockpit-baselines\/.+\.png$/, // approved pictures of the pages that are switched
  /^docs\/adr\//, // architecture
  /^docs\/design-reference\.md$/, // where each fact lives
]);
// Product code is what ships or drives the build of the app in cli/, clients/ and desktop/. What only tests, lists or
// describes is not product code, so it may travel with a target.
const PRODUCT = /^(cli|clients|desktop)\//;
const NOT_SHIPPED = [
  /^(clients|desktop)\/(?:[^/]+\/)*(?:[A-Za-z]*Tests|tests)\//, // test directories
  /^cli\/(?:.*_test\.go$|(?:[^/]+\/)*testdata\/)/,
  /^desktop\/native\/tools\/ci\//, // test lists (partition, GUI map, captures) and the tools and harnesses that read them
  /^desktop\/official-visuals\/cockpit-baselines\/README\.md$/, // describes the approved pictures
];
// Folder descriptions and agent instructions, except where the folder's files are packed into the app. Other Markdown
// stays product code: release notes, notices, licences and source records ship.
const DESCRIPTION = /(^|\/)(README|AGENTS|CLAUDE)\.md$/;
const PACKED = /^desktop\/(third-party|official-visuals)\/|(^|\/)Resources\//;

export const isTarget = (path) => TARGET_FILES.some((pattern) => pattern.test(path));
export const isProduct = (path) => PRODUCT.test(path) && !isTarget(path) && !NOT_SHIPPED.some((pattern) => pattern.test(path))
  && !(DESCRIPTION.test(path) && !PACKED.test(path));

// Whether `now` is the note `was` with names taken out of its closing [differs: ...] tag, the tag of
// cli/internal/surfaces/table_marks_test.go. The text before the tag stays; the last name takes the tag and its space.
function fewerNames(was, now) {
  const closing = /\[differs: ([a-z, ]+)\]$/, old = closing.exec(was);
  if (!old || !now) return false;
  const text = was.slice(0, old.index);
  if (now === text.replace(/ $/, "")) return true;
  const tag = closing.exec(now), names = old[1].split(", ");
  if (!tag || now.slice(0, tag.index) !== text) return false;
  const kept = tag[1].split(", ");
  let from = 0;
  return kept.length < names.length && kept.every((name) => (from = names.indexOf(name, from) + 1) > 0);
}

// The one change to a target that may travel with product code: rows of a state table lose their `code_differs` mark, or
// only names of its closing tag, and nothing else changes. No row is added, removed, moved or reworded, and at least one
// mark or name goes.
export function onlyMarksRemoved(before, after) {
  let was, now;
  try { [was, now] = [JSON.parse(before), JSON.parse(after)]; } catch { return false; }
  if (!Array.isArray(was) || !Array.isArray(now) || was.length !== now.length) return false;
  let removed = 0;
  const allowed = was.every((row, i) => {
    if (isDeepStrictEqual(row, now[i])) return true;
    if (!row || typeof row !== "object" || !Object.hasOwn(row, "code_differs")) return false;
    const { code_differs: mark, ...rest } = row, note = now[i]?.code_differs;
    removed += 1;
    return isDeepStrictEqual(fewerNames(mark, note) ? { ...rest, code_differs: note } : rest, now[i]);
  });
  return allowed && removed > 0;
}

// changes: [{status, path}] of `git diff --no-renames --name-status`, so a rename counts as a deletion and an addition.
// read(side, path): the text of a modified file, side "base" or "head".
export function judge(changes, read) {
  const product = changes.filter(({ path }) => isProduct(path)).map(({ path }) => path);
  const targets = changes.filter(({ status, path }) => isTarget(path)
    && !(status === "M" && STATE_TABLE.test(path) && onlyMarksRemoved(read("base", path), read("head", path))))
    .map(({ path }) => path);
  return { product, targets, ok: product.length === 0 || targets.length === 0 };
}

export function judgeCommits(base, head, cwd = process.cwd()) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const fields = git("diff", "--no-renames", "--name-status", "-z", base, head).split("\0");
  const changes = [];
  for (let i = 0; i + 1 < fields.length; i += 2) changes.push({ status: fields[i], path: fields[i + 1] });
  const commit = { base, head };
  return judge(changes, (side, path) => git("cat-file", "blob", `${commit[side]}:${path}`));
}

// ---- pull requests this repository's own workflows open ----

// They carry no issue and are asked neither question. pr: {ref, own, bot}: the head branch, whether it is in this
// repository, and whether the workflow bot opened the pull request (unknown is not the bot).
export function isExempt({ ref, own, bot }) {
  return own === true && (/^train-revert\/pr-/.test(ref) || (bot === true && /^(data\/sync-|deps\/codexbar-v)/.test(ref)));
}

// ---- the issues a pull request belongs to ----

const CANDIDATES = 100;
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Without comments and fenced blocks; one that is never closed reaches to the end, as on GitHub.
export const visible = (text) => String(text ?? "").replace(/\r/g, "").replace(/<!--[\s\S]*?(?:-->|$)/g, " ").replace(/^ {0,3}(```|~~~)[\s\S]*?(?:^ {0,3}\1.*|(?![\s\S]))/gm, " ");

// The issues a body says the pull request belongs to: GitHub's closing keywords, or "Part of #<n>" at the start of a line or
// sentence. "Refs #<n>", "left: #<n>" and a number in passing only mention an issue.
export function ownIssues(body, repo) {
  const own = `(?:(?:${escaped(repo)})?#|https://github\\.com/${escaped(repo)}/issues/)(\\d+)\\b`;
  const prose = visible(body).replace(/`[^`\n]*`/g, " ");
  const closing = prose.matchAll(new RegExp(`\\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\\b[ \\t]*:?[ \\t]+${own}`, "gi"));
  const part = prose.matchAll(new RegExp(`(?:^[ \\t>*_-]*|[.;][ \\t]+)Part of[ \\t]*:?[ \\t]+${own}`, "gm"));
  return [...new Set([...closing, ...part].map((match) => Number(match[1])))];
}

// A line that starts with "Done when" (a heading, bold or plain), with text on it or below it before the next heading. A
// bare bullet or an empty box is no text.
export function hasDoneWhen(body) {
  const lines = visible(body).split("\n");
  const says = (text) => /[\p{L}\p{N}]/u.test(text.replace(/^\s*(?:[-*+]|\d+[.)])(?=\s|$)/, "").replace(/^\s*\[[ xX]?\]/, ""));
  return lines.some((line, at) => {
    const start = /^\s*(#{1,6}\s+)?(?:\*\*|__)?\s*done[ -]when\b(.*)$/i.exec(line);
    if (!start) return false;
    if (says(start[2])) return true;
    // Under a bold or plain "Done when", a line in bold alone is a heading as well.
    const heading = start[1] ? /^ {0,3}#{1,6}\s/ : /^ {0,3}#{1,6}\s|^\s*(\*\*|__)[^*_]+\1\s*:?\s*$/;
    const below = lines.slice(at + 1), end = below.findIndex((next) => heading.test(next));
    return (end < 0 ? below : below.slice(0, end)).some(says);
  });
}

// What is wrong with one issue, each with its repair; [] when work on it may go on. `issue` is a node of readBatch, null when
// the number is no issue here.
export function issueProblems(number, issue, repo) {
  if (!issue) return [`#${number} is not an issue of this repository. Name the issue, not a pull request.`];
  const problems = [];
  if (issue.state !== "OPEN") problems.push(`Issue #${number} is closed. Reopen it if work is left, or name the open issue this work belongs to.`);
  if (issue.milestone?.state !== "OPEN" || issue.milestone.title.trim().toLowerCase() === "later") {
    const now = !issue.milestone ? "has no milestone" : issue.milestone.state !== "OPEN" ? "sits in a closed milestone" : 'sits in "Later"';
    problems.push(`Issue #${number} ${now}: move the issue to an open milestone other than "Later", or let this work wait.`);
  }
  if (!hasDoneWhen(issue.body)) problems.push(`Issue #${number} has no done-when. Add a "## Done when" section to the issue that says how one sees that it is finished.`);
  const blockers = issue.blockedBy.nodes.filter((node) => node?.state === "OPEN");
  const open = blockers.filter((node) => node.repository.nameWithOwner === repo).map((node) => `#${node.number}`);
  const count = Math.max(blockers.length, issue.issueDependenciesSummary.blockedBy);
  if (count) {
    const hidden = count - open.length;
    const named = [...open, ...(hidden ? [`${hidden} that cannot be named here`] : [])].join(", ");
    problems.push(`Issue #${number} has an open blocker (${named}). Finish the blocker first, or remove the "blocked by" link if it no longer holds.`);
  }
  return problems;
}

// ---- reading GitHub ----

// GitHub gave no complete answer. Only this is a failed read; any other error is a fault of the rule.
export class ReadError extends Error {
  constructor(message, { again = false, after = 0 } = {}) { super(message); this.again = again; this.after = after; }
}
// Three tries within 60 seconds for all requests of a run: at most 13 seconds each, 5 and 15 seconds apart.
const TRIES = 3, BUDGET = 60_000, TRY = 13_000, WAITS = [5_000, 15_000];
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });
export const newBudget = () => ({ tries: TRIES, until: Date.now() + BUDGET });

// The parsed answer of one request. Network errors, 5xx, 429 and rate limits are tried again while the budget lasts.
async function ask(query, variables, env, budget) {
  const token = env.GITHUB_TOKEN || env.GH_TOKEN;
  if (!token) throw new ReadError("no GITHUB_TOKEN");
  for (let failures = 0; ; ) {
    try {
      const left = budget.until - Date.now();
      if (left <= 0) throw new ReadError("no answer in time");
      let response, text;
      try {
        response = await fetch(env.GITHUB_GRAPHQL_URL || "https://api.github.com/graphql", {
          method: "POST", signal: AbortSignal.timeout(Math.min(TRY, left)),
          headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "user-agent": "modelplan-approved-target" },
          body: JSON.stringify({ query, variables }),
        });
        text = await response.text();
      } catch (error) { throw new ReadError(error.name === "TimeoutError" ? "no answer in time" : "network error", { again: true }); }
      const { status, headers } = response;
      const limited = status === 429 || (status === 403 && (headers.has("retry-after") || headers.get("x-ratelimit-remaining") === "0" || /rate limit/i.test(text)));
      if (!response.ok) throw new ReadError(`HTTP ${status}${limited ? ", rate limit" : ""}`, { again: limited || status >= 500, after: Number(headers.get("retry-after")) * 1000 || 0 });
      let answer;
      try { answer = JSON.parse(text); } catch { throw new ReadError("an answer that is not JSON"); }
      if (answer?.errors?.some?.(({ type }) => type === "RATE_LIMITED")) throw new ReadError("rate limit", { again: true });
      return answer;
    } catch (error) {
      if (!(error instanceof ReadError) || !error.again || (budget.tries -= 1) < 1) throw error;
      const wait = Math.max(WAITS[failures++], error.after);
      if (Date.now() + wait >= budget.until) throw error;
      console.log(`GitHub: ${error.message}; trying again.`);
      await pause(wait);
    }
  }
}

const PULL = "number state mergedAt body headRefName isCrossRepository author{__typename login}";
const ISSUE = "number state closedAt body milestone{title state} issueDependenciesSummary{blockedBy} blockedBy(first:50){nodes{number state repository{nameWithOwner}}}";

// One request for any number of pull requests and issues: {pulls: Map number -> node, issues: Map number -> node, null or
// the ReadError of that issue alone}. Every other answer that is not complete throws a ReadError.
export async function readBatch({ pulls = [], issues = [] }, env, budget = newBudget()) {
  const [owner, name] = (env.GITHUB_REPOSITORY || "modelplan/modelplan").split("/");
  const fields = [...pulls.map((n) => `p${n}:pullRequest(number:${n}){${PULL}}`), ...issues.map((n) => `i${n}:issue(number:${n}){${ISSUE}}`)];
  const answer = await ask(`query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${fields.join(" ")}}}`, { owner, name }, env, budget);
  // One refusal is an answer: a number that is no issue. Another error inside an issue is that issue's alone: the numbers a
  // commit only mentions are read too, and their errors must not take the question from the issues the bodies name.
  const missing = new Set(), failed = new Map();
  for (const { type, path } of answer?.errors ?? []) {
    const n = Number(path?.[0] === "repository" && /^i(\d+)$/.exec(path[1])?.[1]);
    const error = new ReadError(`GraphQL error ${type ?? "without a type"}`);
    if (!n) throw error;
    if (type === "NOT_FOUND" && path.length === 2) missing.add(n);
    else failed.set(n, error);
  }
  const read = answer?.data?.repository;
  if (!read) throw new ReadError("an answer without data");
  const complete = (n, node, more) => {
    if (node?.number !== n || typeof node.state !== "string" || typeof node.body !== "string" || !more(node)) throw new ReadError(`an incomplete answer for #${n}`);
    return [n, node];
  };
  return {
    pulls: new Map(pulls.map((n) => complete(n, read[`p${n}`], (node) => typeof node.headRefName === "string" && typeof node.isCrossRepository === "boolean"))),
    issues: new Map(issues.map((n) => {
      if (failed.has(n)) return [n, failed.get(n)];
      if (read[`i${n}`] === null && missing.has(n)) return [n, null];
      return complete(n, read[`i${n}`], (node) => node.milestone !== undefined && Array.isArray(node.blockedBy?.nodes) && Number.isInteger(node.issueDependenciesSummary?.blockedBy));
    })),
  };
}

// members: [{number, named}], `named` the numbers the event or the commits already give. They go into the one batched read
// with the current bodies. Only bodies that name an issue which none of them gave cost a second one.
// Returns Map number -> {problems, error} (of every issue the body names; error: one could not be read) or {skip} (nothing
// to ask), with {pull}, the node read.
export async function judgeIssues(members, { env, group, audit = false }) {
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan", budget = newBudget();
  const pulls = members.map(({ number }) => number);
  const readable = (n) => n > 0 && n < 2 ** 31; // GraphQL takes no other number
  const named = [...new Set(members.flatMap((member) => member.named))].filter((n) => readable(n) && !pulls.includes(n)).slice(0, CANDIDATES);
  const read = await readBatch({ pulls, issues: named }, env, budget);
  const verdicts = new Map(), waiting = new Map();
  for (const n of pulls) {
    const pull = read.pulls.get(n), list = ownIssues(pull.body, repo);
    // A pull request that has landed was judged before it did, and its issue may be closed since. Of a closed one nothing is asked.
    const askPull = audit ? pull.state === "MERGED" : group ? pull.state !== "MERGED" : pull.state === "OPEN";
    if (!askPull) verdicts.set(n, { pull, skip: "no longer open" });
    else if (isExempt(headOf(pull))) verdicts.set(n, { pull, skip: "opened by a workflow of this repository" });
    else if (!list.length) verdicts.set(n, { pull, problems: ['The body names no issue this pull request belongs to. Write "Closes #<n>" when it finishes the issue, or "Part of #<n>, left: ..." when it does not. "Refs #<n>" only mentions one.'] });
    else waiting.set(n, { pull, issues: list });
  }
  const own = [...new Set([...waiting.values()].flatMap(({ issues }) => issues))];
  // A number GitHub cannot be asked for is no issue. In the read it would fail it for every other issue.
  for (const n of own) if (!readable(n)) read.issues.set(n, null);
  const unread = own.filter((n) => !read.issues.has(n));
  if (unread.length) {
    try { for (const [n, issue] of (await readBatch({ issues: unread }, env, budget)).issues) read.issues.set(n, issue); }
    catch (failure) { if (!(failure instanceof ReadError)) throw failure; for (const n of unread) read.issues.set(n, failure); }
  }
  for (const [n, { pull, issues }] of waiting) {
    const problems = [];
    let error;
    for (const issue of issues) {
      const found = read.issues.get(issue);
      if (found instanceof ReadError) error = found;
      else {
        // A closing keyword can close an eligible issue on landing. Only an earlier closure counts against the PR.
        const closedOnLanding = audit && found?.state === "CLOSED" && Date.parse(found.closedAt) >= Date.parse(pull.mergedAt);
        problems.push(...issueProblems(issue, closedOnLanding ? { ...found, state: "OPEN" } : found, repo));
      }
    }
    verdicts.set(n, { pull, problems, error });
  }
  return verdicts;
}

const headOf = ({ headRefName, isCrossRepository, author }) => ({ ref: headRefName, own: !isCrossRepository, bot: author?.__typename === "Bot" && author.login === "github-actions" });

// ---- the pull requests of this run ----

// The merge commits a group adds to its base, oldest first: [{number, base, head, named, pr}]. Earlier entries of the queue
// have their own group. The merge subject gives the head's owner and branch, so a revert is known without GitHub.
export function groupMembers(event, repo, cwd = process.cwd()) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
  const commits = git("rev-list", "--first-parent", "--reverse", `${event.merge_group.base_sha}..HEAD`).split("\n").filter(Boolean);
  if (!commits.length) throw new Error("the merge group holds no commit");
  return commits.map((head) => {
    const [, number, owner, ref] = /^Merge pull request #(\d+) from ([^/\s]+)\/(\S+)$/.exec(git("log", "-1", "--format=%s", head)) ?? [];
    if (!number || git("rev-list", "--parents", "-n", "1", head).split(" ").length !== 3) throw new Error(`${head} is not the merge of one pull request`);
    const text = git("log", "--format=%B", `${head}^1..${head}`);
    return { number: Number(number), base: `${head}^1`, head, named: [...text.matchAll(/#(\d+)\b/g)].map((match) => Number(match[1])), pr: { ref, own: owner === repo.split("/")[0] } };
  });
}

// %, CR and LF would end or alter a workflow command; a path may hold any of them.
const data = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const annotate = (title, text) => {
  console.log(`::error title=${title} (#3052)::${data(text)}`);
  process.exitCode = 1;
};
const ISSUE_TITLE = "issue of a pull request";
function unreadable(error, group = false, number) {
  const what = `The issue could not be read from GitHub (${error.message})`;
  // The pull request was green with the same question before it was queued, and a red group throws it out of the queue.
  if (group) console.log(`::warning title=${ISSUE_TITLE} (#3052)::${data(`${what}, so this merge group is not asked about it. Skipped eligibility read for #${number}.`)}`);
  else annotate(ISSUE_TITLE, `${what}, so nothing shows that this work may go on. Re-run the failed job; the pull request needs no change.`);
}

function judgeTarget({ number, base, head, pr }) {
  if (isExempt(pr)) return console.log(`Approved target of #${number}: not asked, opened by a workflow of this repository.`);
  const { product, targets, ok } = judgeCommits(base, head);
  if (ok) return console.log(`Approved target of #${number}: ${targets.length} target file(s), ${product.length} product file(s); they do not travel together.`);
  const shown = (paths) => paths.map((path) => JSON.stringify(path)).join(", ");
  annotate("approved target", `Pull request #${number} changes the approved target (${shown(targets)}) together with product code (${shown(product)}).`);
  console.log("Put the target change in its own pull request and name its decision issue in the body. Only one target change may travel with product code: a state table row loses its `code_differs` mark, or only names of the mark's closing `[differs: ...]` tag, and nothing else of the table changes.");
}

async function startOfWork(argv, env, repo) {
  const number = argv.length === 2 && argv[0] === "--issue" && /^[1-9]\d{0,8}$/.test(argv[1]) ? Number(argv[1]) : null;
  if (!number) throw new Error("usage: approved-target.mjs [--issue <number>]");
  const found = (await readBatch({ issues: [number] }, env)).issues.get(number);
  if (found instanceof ReadError) throw found;
  const problems = issueProblems(number, found, repo);
  for (const problem of problems) annotate(ISSUE_TITLE, problem);
  if (!problems.length) console.log(`Issue #${number}: work may start.`);
}

async function judgeEvent(env, repo) {
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")), group = Boolean(event.merge_group);
  const own = event.pull_request;
  const members = group ? groupMembers(event, repo) : [{ number: own.number, base: "HEAD^1", head: "HEAD", named: ownIssues(own.body, repo),
    pr: { ref: own.head.ref, own: own.head.repo?.full_name === repo, bot: own.user?.login === "github-actions[bot]" } }];
  let verdicts = new Map(), failure;
  const off = env.ISSUE_CHECK === "off";
  if (off) console.log("::notice::The repository variable ISSUE_CHECK is off: no pull request is asked about its issue.");
  else if (group || !isExempt(members[0].pr)) {
    try { verdicts = await judgeIssues(members, { env, group }); }
    catch (error) { if (!(error instanceof ReadError)) throw error; failure = error; }
  }
  for (const member of members) {
    const pull = verdicts.get(member.number)?.pull;
    judgeTarget(pull ? { ...member, pr: headOf(pull) } : member);
  }
  if (failure) for (const { number } of members) unreadable(failure, group, number);
  let red = false;
  for (const [number, { skip, error, problems = [] }] of verdicts) {
    if (error) unreadable(error, group, number);
    else if (!problems.length) console.log(`Issue of #${number}: ${skip ? `not asked, ${skip}` : "open, in an open milestone, with a done-when and no open blocker"}.`);
    for (const problem of problems) annotate(ISSUE_TITLE, `Pull request #${number}: ${problem}`);
    red ||= problems.length > 0;
  }
  if (red) console.log("A changed issue starts no check: re-run this job after the repair. A changed pull request body starts it by itself.");
}

// The warning annotation belongs to the checked commit. Look at every landed merge in the push, including lower
// entries of a stack. A warning on an abandoned group or a PR outside this push cannot select a PR here.
async function audit(env, repo) {
  if (env.ISSUE_CHECK === "off") return;
  const { before } = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8"));
  const commits = execFileSync("git", ["log", "--first-parent", "--merges", "--format=%H %s", `${before}..HEAD`], { encoding: "utf8" });
  const landed = new Set(), skipped = new Set();
  async function pages(path, key, query = "") {
    const items = [];
    for (let page = 1; ; page++) {
      const response = await fetch(`${env.GITHUB_API_URL}/repos/${repo}${path}?per_page=100&page=${page}${query}`, {
        headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
        signal: AbortSignal.timeout(TRY),
      });
      if (!response.ok) throw new Error(`GitHub answered HTTP ${response.status} for ${path}`);
      const result = await response.json(), list = key ? result[key] : result;
      if (!Array.isArray(list)) throw new Error(`Incomplete answer for ${path}`);
      items.push(...list);
      if (list.length < 100) return items;
    }
  }
  for (const line of commits.split("\n")) {
    const merge = /^([a-f0-9]{40}) Merge pull request #(\d+) from /.exec(line);
    if (!merge) continue;
    landed.add(Number(merge[2]));
    const runs = await pages(`/commits/${merge[1]}/check-runs`, "check_runs", "&filter=all&check_name=repo-checks%20%2F%20checks");
    for (const run of runs) {
      if (run.app?.slug !== "github-actions" || run.name !== "repo-checks / checks" || !run.output?.annotations_count) continue;
      for (const note of await pages(`/check-runs/${run.id}/annotations`)) {
        const match = /Skipped eligibility read for #(\d+)\./.exec(note.message);
        if (note.annotation_level === "warning" && match) skipped.add(Number(match[1]));
      }
    }
  }
  const members = [...skipped].filter((number) => landed.has(number)).map((number) => ({ number, named: [] }));
  if (!members.length) return;
  let verdicts;
  try { verdicts = await judgeIssues(members, { env, audit: true }); }
  catch (error) {
    if (!(error instanceof ReadError)) throw error;
    console.log(`::warning::${data(`Could not repeat the eligibility reads for ${members.map(({ number }) => "#" + number).join(", ")} (${error.message}).`)}`);
    return;
  }
  for (const [number, { error, problems = [] }] of verdicts) {
    for (const problem of problems) console.log(`::warning title=Eligibility after merge (#3403)::${data(`Pull request #${number} should have been refused. ${problem}`)}`);
    if (error) console.log(`::warning::${data(`Could not repeat the eligibility read for #${number} (${error.message}).`)}`);
    else if (!problems.length) console.log(`Repeated the eligibility read for #${number} without a refusal.`);
  }
}

async function main(argv, env) {
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan";
  if (!argv.length) return judgeEvent(env, repo);
  if (argv.length === 1 && argv[0] === "--audit") return audit(env, repo);
  try { await startOfWork(argv, env, repo); } catch (error) { if (!(error instanceof ReadError)) throw error; unreadable(error); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2), process.env);
