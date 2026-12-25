#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #3052: the one check of a pull request's standing. It asks two things:
//   1. the approved target does not change together with the product code that is measured against it;
//   2. the pull request belongs to one open issue that is committed, has a checkable done-when and no open blocker.
// The `checks` job of repo-checks.yml runs main's copy (a pull request: the base branch's) on every pull request event, from
// the first draft push, and again on a merge group for each pull request in it. Issues change while a head does not, so
// nothing about them is kept from an earlier run.
//   node approved-target.mjs                in the checks job (reads the event)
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
  /^desktop\/shared\/te\/params\/params\.json$/, // values: timing, curves, thresholds, shader constants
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
// What desktop/shared/te/params/generate.mjs writes from the values. The cockpit unit suite fails when one of these differs
// from its sources, so they hold no decision of their own and must travel with params.json.
export const GENERATED_VALUES = Object.freeze([
  "desktop/cockpit/generated/te-params.ts",
  "desktop/native/ModelPlanTEShell/Sources/ModelPlanTEShell/Generated/TEDesignParams.swift",
  "desktop/shared/te/params/generated/scene-params.json",
  "desktop/official-visuals/te-shell/Sources/ModelPlanTEShellVisuals/Scenes/silver.scene.json",
  "desktop/official-visuals/te-shell/Sources/ModelPlanTEShellVisuals/Scenes/black.scene.json",
]);
// Folder descriptions and agent instructions, except where the folder's files are packed into the app. Other Markdown
// stays product code: release notes, notices, licences and source records ship.
const DESCRIPTION = /(^|\/)(README|AGENTS|CLAUDE)\.md$/;
const PACKED = /^desktop\/(third-party|official-visuals)\/|(^|\/)Resources\//;

export const isTarget = (path) => TARGET_FILES.some((pattern) => pattern.test(path));
export const isProduct = (path) => PRODUCT.test(path) && !isTarget(path) && !NOT_SHIPPED.some((pattern) => pattern.test(path))
  && !GENERATED_VALUES.includes(path) && !(DESCRIPTION.test(path) && !PACKED.test(path));

// The one change to a target that may travel with product code: rows of a state table lose their `code_differs` mark and
// nothing else changes. No row is added, removed, moved or reworded, and at least one mark goes.
export function onlyMarksRemoved(before, after) {
  let was, now;
  try { [was, now] = [JSON.parse(before), JSON.parse(after)]; } catch { return false; }
  if (!Array.isArray(was) || !Array.isArray(now) || was.length !== now.length) return false;
  let removed = 0;
  const allowed = was.every((row, i) => {
    if (isDeepStrictEqual(row, now[i])) return true;
    if (!row || typeof row !== "object" || !Object.hasOwn(row, "code_differs")) return false;
    const { code_differs: _mark, ...rest } = row;
    removed += 1;
    return isDeepStrictEqual(rest, now[i]);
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

// ---- the issue a pull request belongs to ----

// The ordered plan every step of the provider work hangs under.
export const PLAN = 2155;
// The current release and the process plan can be issues this repository's token cannot read. This label on an issue, or on
// a public issue above it, says in public that its real parent is one of the two. Only people who may triage can set it,
// and the dispatcher's start check compares it with the real parent.
export const COMMITTED = "committed";
const PARENT_LEVELS = 7; // GitHub nests sub-issues eight deep.
const CANDIDATES = 100;

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const withoutCode = (text) => String(text ?? "").replace(/\r/g, "").replace(/<!--[\s\S]*?-->/g, " ").replace(/^ {0,3}(```|~~~)[\s\S]*?^ {0,3}\1/gm, " ").replace(/`[^`\n]*`/g, " ");

// The issues a body says the pull request belongs to: GitHub's closing keywords, or "Part of #<n>" at the start of a line or
// sentence. "Refs #<n>", "left: #<n>" and a number in passing only mention an issue.
export function ownIssues(body, repo) {
  const own = `(?:(?:${escaped(repo)})?#|https://github\\.com/${escaped(repo)}/issues/)(\\d+)\\b`;
  const prose = withoutCode(body);
  const closing = prose.matchAll(new RegExp(`\\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\\b[ \\t]*:?[ \\t]+${own}`, "gi"));
  const part = prose.matchAll(new RegExp(`(?:^[ \\t>*_-]*|[.;][ \\t]+)Part of[ \\t]*:?[ \\t]+${own}`, "gm"));
  return [...new Set([...closing, ...part].map((match) => Number(match[1])))];
}

// A done-when somebody can tick: a line that starts with "Done when" (a heading, bold or plain), and before the next heading
// at least one box with text.
export function hasDoneWhen(body) {
  const lines = withoutCode(body).split("\n");
  const start = lines.findIndex((line) => /^\s*(?:#{1,6}\s+)?(?:\*\*|__)?\s*done[ -]when\b/i.test(line));
  if (start < 0) return false;
  const rest = lines.slice(start + 1), end = rest.findIndex((line) => /^\s{0,3}#{1,6}\s/.test(line));
  return (end < 0 ? rest : rest.slice(0, end)).some((line) => /^\s*[-*+]\s+\[[ xX]\]\s+\S/.test(line));
}

// What is wrong with one issue, each with its repair; [] when work on it may go on. `issue` is a node of `readIssues`, null when
// the number is no issue here.
export function issueProblems(number, issue, repo) {
  if (!issue) return [`#${number} is not an issue of this repository. Name the issue, not a pull request.`];
  const problems = [];
  if (issue.state !== "OPEN") problems.push(`Issue #${number} is closed. Reopen it if work is left, or name the open issue this work belongs to.`);
  if (!committedBy(issue, repo)) {
    problems.push(`Issue #${number} hangs under neither the current release, #${PLAN} nor the process plan. Make it a sub-issue of one of them. `
      + `If that parent is not public, the dispatcher then sets the label "${COMMITTED}" on #${number} or on the public issue above it. Otherwise this work waits.`);
  }
  if (!hasDoneWhen(issue.body)) problems.push(`Issue #${number} has no checkable done-when. Add a "## Done when" section to the issue with at least one "- [ ] ..." line.`);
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

// What commits an issue: {number, by: "plan" | "label"} of the first issue that does, from the issue itself upwards, or null.
// A parent outside this repository says nothing here, even to a token that can read it.
export function committedBy(issue, repo) {
  for (let at = issue; at && at.repository.nameWithOwner === repo; at = at.parent) {
    if (at.number === PLAN) return { number: at.number, by: "plan" };
    if (at.labels.nodes.some(({ name }) => name === COMMITTED)) return { number: at.number, by: "label" };
  }
  return null;
}

const NODE = "number repository{nameWithOwner} labels(first:100){nodes{name}}";
const parents = (levels) => (levels ? `parent{${NODE} ${parents(levels - 1)}}` : "");
const ISSUE = `${NODE} state body issueDependenciesSummary{blockedBy} blockedBy(first:50){nodes{number state repository{nameWithOwner}}} ${parents(PARENT_LEVELS)}`;

// One request for any number of pull requests and issues: {pulls: Map number -> node, issues: Map number -> node or null}.
// Everything that is not a complete answer throws.
export async function readBatch({ pulls = [], issues = [] }, { env = process.env, request = fetch } = {}) {
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan", token = env.GITHUB_TOKEN || env.GH_TOKEN;
  if (!token) throw new Error("no GITHUB_TOKEN");
  const [owner, name] = repo.split("/");
  const fields = [...pulls.map((n) => `p${n}:pullRequest(number:${n}){number state body}`), ...issues.map((n) => `i${n}:issue(number:${n}){${ISSUE}}`)];
  const response = await request(env.GITHUB_GRAPHQL_URL || "https://api.github.com/graphql", {
    method: "POST", signal: AbortSignal.timeout(20_000),
    headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "user-agent": "modelplan-approved-target" },
    body: JSON.stringify({ query: `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${fields.join(" ")}}}`, variables: { owner, name } }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const { data, errors = [] } = await response.json();
  // Two refusals are answers: a number that is no issue, and a parent this token may not see. The parent then counts for
  // nothing, so the issue needs its public mark.
  const missing = new Set();
  for (const { type, path } of errors) {
    if (type === "NOT_FOUND" && path?.length === 2 && /^i\d+$/.test(path[1])) missing.add(Number(path[1].slice(1)));
    else if (!(["NOT_FOUND", "FORBIDDEN"].includes(type) && path?.at(-1) === "parent")) throw new Error(`GraphQL error ${type ?? "without a type"}`);
  }
  const read = data?.repository;
  if (!read) throw new Error("an answer without data");
  const complete = (n) => {
    const node = read[`i${n}`];
    if (node === null && missing.has(n)) return null;
    if (node?.number !== n || typeof node.state !== "string" || typeof node.body !== "string" || !Array.isArray(node.blockedBy?.nodes)
      || !Number.isInteger(node.issueDependenciesSummary?.blockedBy)) throw new Error(`an incomplete answer for #${n}`);
    for (let at = node; at; at = at.parent) if (!Array.isArray(at.labels?.nodes) || !at.repository?.nameWithOwner) throw new Error(`an incomplete answer for the parents of #${n}`);
    return node;
  };
  return {
    pulls: new Map(pulls.map((n) => {
      const node = read[`p${n}`];
      if (node?.number !== n || typeof node.state !== "string" || typeof node.body !== "string") throw new Error(`an incomplete answer for pull request #${n}`);
      return [n, node];
    })),
    issues: new Map(issues.map((n) => [n, complete(n)])),
  };
}

// members: [{number, named}], `named` the numbers the event or the commits already give. They go into the one batched read
// with the current bodies. Only a body that names an issue which none of them gave costs a second one.
// Returns Map number -> problems.
export async function judgeIssues(members, { env = process.env, group = false, request = fetch } = {}) {
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan";
  const pulls = members.map(({ number }) => number);
  const named = [...new Set(members.flatMap((member) => member.named))].filter((n) => n > 0 && n < 2 ** 31 && !pulls.includes(n)).slice(0, CANDIDATES);
  const read = await readBatch({ pulls, issues: named }, { env, request });
  // A pull request that has landed was judged before it did, and its issue may be closed since. Of a closed one nothing is asked.
  const judged = pulls.filter((n) => (group ? read.pulls.get(n).state !== "MERGED" : read.pulls.get(n).state === "OPEN"));
  const owners = new Map(judged.map((n) => [n, ownIssues(read.pulls.get(n).body, repo)]));
  const unread = [...new Set([...owners.values()].filter((list) => list.length === 1).flat())].filter((n) => !read.issues.has(n));
  if (unread.length) for (const [n, issue] of (await readBatch({ issues: unread }, { env, request })).issues) read.issues.set(n, issue);
  return new Map(judged.map((n) => {
    const list = owners.get(n);
    if (!list.length) return [n, ['The body names no issue this pull request belongs to. Write "Closes #<n>" when it finishes the issue, or "Part of #<n>, left: ..." when it does not. "Refs #<n>" only mentions one.']];
    if (list.length > 1) return [n, [`The body names ${list.length} issues (${list.map((i) => `#${i}`).join(", ")}). Keep "Closes" or "Part of" for the one it belongs to and mention the others with "Refs #<n>".`]];
    return [n, issueProblems(list[0], read.issues.get(list[0]), repo)];
  }));
}

// ---- the pull requests of this run ----

// The merge commits of a group that are not on main yet, oldest first: [{number, base, head, named}].
export function groupMembers(event, cwd = process.cwd()) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim();
  const line = (...range) => git("rev-list", "--first-parent", "--reverse", ...range).split("\n").filter(Boolean);
  let commits = line("HEAD", "--not", "refs/remotes/origin/main");
  if (!commits.length) commits = line(`${event.merge_group.base_sha}..HEAD`); // a run after the group landed
  if (!commits.length) throw new Error("the merge group holds no commit");
  return commits.map((head) => {
    const number = /^Merge pull request #(\d+) from /.exec(git("log", "-1", "--format=%s", head))?.[1];
    if (!number || git("rev-list", "--parents", "-n", "1", head).split(" ").length !== 3) throw new Error(`${head} is not the merge of one pull request`);
    const text = git("log", "--format=%B", `${head}^1..${head}`);
    return { number: Number(number), base: `${head}^1`, head, named: [...text.matchAll(/#(\d+)\b/g)].map((match) => Number(match[1])) };
  });
}

// %, CR and LF would end or alter a workflow command; a path may hold any of them.
const data = (text) => text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
const annotate = (title, text) => {
  console.log(`::error title=${title} (#3052)::${data(text)}`);
  process.exitCode = 1;
};
const unreadable = (error) => annotate("issue of a pull request", `The issue could not be read from GitHub (${error.name === "TimeoutError" ? "no answer in time" : error.message}), so nothing shows that this work may go on. Re-run the failed job; the pull request needs no change.`);

function judgeTarget({ number, base, head }) {
  const { product, targets, ok } = judgeCommits(base, head);
  if (ok) {
    console.log(`Approved target of #${number}: ${targets.length} target file(s), ${product.length} product file(s); they do not travel together.`);
    return;
  }
  const shown = (paths) => paths.map((path) => JSON.stringify(path)).join(", ");
  annotate("approved target", `Pull request #${number} changes the approved target (${shown(targets)}) together with product code (${shown(product)}).`);
  console.log("Put the target change in its own pull request and name its decision issue in the body. Only one target change may travel with product code: a state table row loses its `code_differs` mark and nothing else of the table changes.");
}

async function main(argv, env) {
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan";
  if (argv.length) {
    const number = argv.length === 2 && argv[0] === "--issue" && /^[1-9]\d{0,8}$/.test(argv[1]) ? Number(argv[1]) : null;
    if (!number) throw new Error("usage: approved-target.mjs [--issue <number>]");
    let issue;
    try { issue = (await readBatch({ issues: [number] }, { env })).issues.get(number); } catch (error) { return unreadable(error); }
    const problems = issueProblems(number, issue, repo), by = issue && committedBy(issue, repo);
    if (by) console.log(by.by === "plan" ? `Committed: #${number} hangs under #${PLAN}.` : `Committed: label "${COMMITTED}" on #${by.number}. Compare it with the real parent of #${by.number}.`);
    for (const problem of problems) annotate("issue of a pull request", problem);
    if (!problems.length) console.log(`Issue #${number}: work may start.`);
    return;
  }
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")), group = Boolean(event.merge_group);
  const members = group ? groupMembers(event)
    : [{ number: event.pull_request.number, base: "HEAD^1", head: "HEAD", named: ownIssues(event.pull_request.body, repo) }];
  for (const member of members) judgeTarget(member);
  let judged;
  try { judged = await judgeIssues(members, { env, group }); } catch (error) { return unreadable(error); }
  for (const { number } of members) {
    const problems = judged.get(number);
    if (!problems) console.log(`Issue of #${number}: not asked, the pull request is no longer open.`);
    else if (!problems.length) console.log(`Issue of #${number}: open, committed, with a done-when and no open blocker.`);
    for (const problem of problems ?? []) annotate("issue of a pull request", `Pull request #${number}: ${problem}`);
  }
  if ([...judged.values()].some((problems) => problems.length)) console.log("A changed issue starts no check: re-run this job after the repair. A changed pull request body starts it by itself.");
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2), process.env);
