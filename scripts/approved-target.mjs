#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #3052: the one check of a pull request's standing. It asks three things:
//   1. the approved target does not change together with the product code that is measured against it;
//   2. the pull request names its issues, and each of them is open, in an open milestone, with a done-when and without a
//      blocker that is open or was closed as not planned.
//   3. #4329: required reader proofs stay in scope unless main records the exact change.
//      First report losses. A separate target PR enables refusal after every affected
//      open PR has its evidence or has been deliberately moved.
// The `checks` job of repo-checks.yml runs main's copy (a pull request: the base branch's) on every pull request event, from
// the first draft push, and again on a merge group for each pull request it adds to its base. Issues change while a head
// does not, so nothing about them is kept from an earlier run. The repository variable ISSUE_CHECK=off switches the second
// question off, so a fault in main's rule cannot refuse its own repair. The workflow step reads it too, for a copy of this
// file that does not load.
//   node approved-target.mjs                in the checks job (reads the event)
//   node approved-target.mjs --issue <n>    at the start of work, before a pull request exists
// It stands alone (Node built-ins only), because the workflow takes this one file from the base.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const STATE_TABLE = /^desktop\/tests\/shared\/states\/[^/]+\.json$/;
const REGISTRY = "cli/internal/quota/routes.registry.json";
const ROUTE_DECISIONS = "scripts/required-route-decisions.json";

// The approved target, in one place (docs/design-reference.md).
export const TARGET_FILES = Object.freeze([
  STATE_TABLE, // words, states, actions, movement
  /^desktop\/official-visuals\/cockpit-baselines\/.+\.png$/, // regression pictures and explicitly registered looks
  /^docs\/adr\//, // architecture
  /^docs\/design-reference\.md$/, // where each fact lives
  /^scripts\/required-route-decisions\.json$/, // separate from the registry it authorises
]);
// Product code is what ships or drives the build of the app in cli/, clients/ and desktop/. What only tests, lists or
// describes is not product code, so it may travel with a target.
const PRODUCT = /^(cli|clients|desktop)\//;
const NOT_SHIPPED = [
  /^(clients|desktop)\/(?:[^/]+\/)*(?:[A-Za-z]*Tests|tests)\//, // test directories
  /^cli\/(?:.*_test\.go$|(?:[^/]+\/)*testdata\/)/,
  /^desktop\/native\/tools\/ci\//, // test lists (partition, GUI map, captures) and the tools and harnesses that read them
  /^desktop\/native\/verification\/ObservationSelfTests\.swift$/,
  /^desktop\/official-visuals\/cockpit-baselines\/README\.md$/, // describes the approved pictures
];
// Folder descriptions and agent instructions, except where the folder's files are packed into the app. Other Markdown
// stays product code: release notes, notices, licences and source records ship.
const DESCRIPTION = /(^|\/)(README|AGENTS|CLAUDE)\.md$/;
const PACKED = /^desktop\/(third-party|official-visuals)\/|(^|\/)Resources\//;

export const isTarget = (path) => TARGET_FILES.some((pattern) => pattern.test(path));
export const isProduct = (path) => PRODUCT.test(path) && !isTarget(path) && !NOT_SHIPPED.some((pattern) => pattern.test(path))
  && !(DESCRIPTION.test(path) && !PACKED.test(path));

// The name of an engine scene, or a list of them; no words.
const isScene = (value) => [value].flat().length > 0 && [value].flat().every((name) => typeof name === "string" && /^[a-z0-9_]+$/.test(name));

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

// The changes to a target that may travel with product code: rows of a state table lose their `code_differs` mark, or only
// names of its closing tag, or name another engine scene in `scene` (#3141: the scene is where the engine's test finds the
// row; it says nothing about what the row demands, and it exists only with the code that makes it). Nothing else changes: no
// row is added, removed, moved or reworded, no row loses its scene, and at least one mark, name or scene changes.
function rows(text) {
  try { return JSON.parse(text); } catch { return null; }
}

export function onlyMarksRemoved(before, after) {
  return marksRemoved(rows(before), rows(after));
}

function marksRemoved(was, now) {
  if (!Array.isArray(was) || !Array.isArray(now) || was.length !== now.length) return false;
  let removed = 0;
  const allowed = was.every((old, i) => {
    let row = old;
    if (isDeepStrictEqual(row, now[i])) return true;
    if (row && typeof row === "object" && isScene(now[i]?.scene) && !isDeepStrictEqual(now[i].scene, row.scene)) {
      row = { ...row, scene: now[i].scene };
      removed += 1;
      if (isDeepStrictEqual(row, now[i])) return true;
    }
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
  const targets = [], nullMarks = [];
  for (const { status, path } of changes) {
    if (!isTarget(path)) continue;
    if (STATE_TABLE.test(path) && status !== "D") {
      const before = status === "M" ? rows(read("base", path)) : [];
      const after = rows(read("head", path));
      // Older tables already contain nulls. Only a newly cleared mark needs repair.
      const previous = new Set(Array.isArray(before) ? before.filter((row) => row?.code_differs === null).map((row) => row.id) : []);
      if (Array.isArray(after) && after.some((row) => row?.code_differs === null && !previous.has(row.id))) {
        nullMarks.push(path);
      }
      if (status === "M" && marksRemoved(before, after)) continue;
    }
    targets.push(path);
  }
  return { product, targets, nullMarks, ok: !nullMarks.length && (!product.length || !targets.length) };
}

export function judgeCommits(base, head, cwd = process.cwd()) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const fields = git("diff", "--no-renames", "--name-status", "-z", base, head).split("\0");
  const changes = [];
  for (let i = 0; i + 1 < fields.length; i += 2) changes.push({ status: fields[i], path: fields[i + 1] });
  const commit = { base, head };
  return judge(changes, (side, path) => git("cat-file", "blob", `${commit[side]}:${path}`));
}

// #4329: compare the native journey cases, including nested expectations. New fields and
// inserted steps are fine, but one step cannot stand in for two or change their order.
function retains(before, after) {
  if (Array.isArray(before)) {
    if (!Array.isArray(after)) return false;
    let next = 0;
    for (const item of after) {
      if (next < before.length && retains(before[next], item)) next++;
    }
    return next === before.length;
  }
  if (before && typeof before === "object") {
    return after && typeof after === "object" && !Array.isArray(after) &&
      Object.keys(before).every((key) => Object.hasOwn(after, key) && retains(before[key], after[key]));
  }
  return isDeepStrictEqual(before, after);
}

// D726 assertAsked compares fallback to true. Missing and false both assert no fallback.
const assertedSteps = (steps) => steps?.map((step) => ({ ...step, fallback: step.fallback === true }));

// Match journeyStepProblems in d726_reader_journey_binary_test.go. A reason can
// disappear when its case shows the omitted step. The Go fixture owns Keychain
// credentials, so a change there also needs a step handing over a Keychain value.
function shows(steps, omission) {
  const failure = steps.findIndex((step) => step.lastFailure);
  switch (omission) {
    case "failure": return failure >= 0;
    case "recovery": return failure >= 0 && steps.slice(failure + 1).some((step) => !step.lastFailure);
    case "change-of-sign-in": return steps.some((step) => step.newSignIn || step.answer?.startsWith("other-"));
    case "keychain": return steps.some((step) => step.keychain);
    default: return false;
  }
}

function missingProof(before, after) {
  if (!after) return "required route removed or renamed";
  if (!after.required) return "candidate.required is no longer true";
  for (const { fixture, steps, omitted = {}, ...expected } of before.cases) {
    const current = after.cases?.find((c) => c.fixture === fixture);
    if (!current) return `case ${fixture} missing`;
    if (!retains(expected, current)) return `case ${fixture} lost or changed an expected value`;
    if (!retains(assertedSteps(steps), assertedSteps(current.steps))) return `case ${fixture} lost a step or changed its expected values`;
    for (const [name, reason] of Object.entries(omitted)) {
      if (current.omitted?.[name] !== reason && !shows(current.steps ?? [], name)) {
        return `case ${fixture} lost the reason for omitting ${name} without showing it`;
      }
    }
  }
  return null;
}

function readRoutes(commit) {
  const { routes } = JSON.parse(execFileSync("git", ["cat-file", "blob", `${commit}:${REGISTRY}`], { encoding: "utf8" }));
  if (!Array.isArray(routes)) throw new Error("missing routes");
  const proofs = new Map();
  for (const route of routes) {
    const { id, candidate, journey } = route;
    const cases = journey?.cases;
    if (typeof id !== "string" || !id.trim() || proofs.has(id) || typeof candidate?.required !== "boolean" ||
        (cases !== undefined && !Array.isArray(cases))) throw new Error("invalid route");
    const fixtures = new Set();
    for (const { fixture, steps } of cases ?? []) {
      if (typeof fixture !== "string" || !fixture.trim() || fixtures.has(fixture) ||
          (steps !== undefined && !Array.isArray(steps))) throw new Error("invalid journey case");
      fixtures.add(fixture);
    }
    proofs.set(id, { required: candidate.required, cases: cases ?? [] });
  }
  return proofs;
}

// A separate target PR on main records "#123": {id, before, after}, with both proofs
// shaped as {required, cases} and null for a removed route. Each line in the body
// names one decision. The group may include earlier PRs that have yet to land on main.
async function judgeRoutes({ number, base, head }, pull, main, env) {
  let before, after;
  try {
    before = readRoutes(base);
    after = readRoutes(head);
  } catch {
    return annotate("required reader routes", `Pull request #${number}: cannot read ${REGISTRY} at ${before ? head : base}.`);
  }
  const losses = [];
  for (const [id, proof] of before) {
    if (!proof.required) continue;
    const proposed = after.get(id) ?? null;
    const loss = missingProof(proof, proposed);
    if (loss) losses.push({ loss, change: { id, before: proof, after: proposed } });
  }
  if (!losses.length) return;
  // Both activation and decisions come from the trusted revision, never the proposed tree.
  let decisions;
  try {
    decisions = JSON.parse(execFileSync("git", ["cat-file", "blob", `${main}:${ROUTE_DECISIONS}`], { encoding: "utf8" }));
    if (typeof decisions.enforce !== "boolean") throw new Error("missing enforcement mode");
  } catch {
    return annotate("required reader routes", `Pull request #${number}: cannot read ${ROUTE_DECISIONS} on main.`);
  }
  const report = ({ change, loss }, message) => {
    const text = `Pull request #${number}: ${change.id}: ${loss}. ${message}`;
    if (decisions.enforce) annotate("required reader routes", text);
    else console.log(`::warning title=required reader routes (#4329)::${data(text)}`);
  };
  // Issue checks may be off or exempt. Only a loss needs a body in that case.
  if (!pull) {
    try {
      pull = (await readBatch({ pulls: [number] }, env)).pulls.get(number);
    } catch (error) {
      if (!(error instanceof ReadError)) throw error;
      return report(losses[0], "Cannot read the current pull request body.");
    }
  }
  const named = [...visible(pull.body).matchAll(/^Route decision: (#[1-9]\d*)[ \t]*$/gm)].map((m) => m[1]);
  if (named.length) {
    const sha = execFileSync("git", ["rev-parse", `${head}^2`], { encoding: "utf8" }).trim();
    if (pull.headRefOid !== sha) return report(losses[0], "The decision must name the checked pull request head.");
  }
  for (const loss of losses) {
    if (!named.some((key) => isDeepStrictEqual(decisions[key], loss.change))) {
      report(loss, `Record this exact change in ${ROUTE_DECISIONS} on main first and name it with "Route decision: #<issue>".`);
    }
  }
}

// ---- pull requests this repository's own workflows open ----

// They carry no issue and skip the first two questions. pr: {ref, own, bot}: the head branch, whether it is in this
// repository, and whether the workflow bot opened the pull request (unknown is not the bot).
export function isExempt({ ref, own, bot }) {
  return own === true && bot === true && /^(train-revert\/pr-|data\/sync-)/.test(ref);
}

// The train opens its revert with an author token. Its incident, created by the workflow bot,
// records the PR number and the head the writer pushed. A branch or a copied body alone proves neither.
const revertBranch = /^train-revert\/pr-\d+-[0-9a-f]{12}$/;
const isWorkflowBot = (author) => author?.__typename === "Bot" && author.login === "github-actions";

function revertIncident(pull, repo) {
  if (pull.isCrossRepository !== false || !pull.author?.login || !revertBranch.test(pull.headRefName)) return null;
  const prefix = `NEW-PR-REASON: train revert (D587 WP3, incident https://github.com/${repo}/issues/`;
  const line = pull.body.split("\n").find((line) => line.startsWith(prefix));
  const number = line?.slice(prefix.length).match(/^(\d+)\)$/)?.[1];
  return number ? Number(number) : null;
}

function recordedRevert(pull, incident, head) {
  if (!isWorkflowBot(incident?.author)) return false;
  const record = /<!-- train-red-state (.*?) -->/s.exec(incident.body);
  if (!record) return false;
  let state;
  try { state = JSON.parse(record[1]); } catch { return false; }
  const culprit = state?.attribution?.culprit;
  if (!Number.isSafeInteger(culprit?.pr) || typeof culprit.sha !== "string" || !/^[0-9a-f]{40}$/.test(culprit.sha)) return false;
  return state?.attribution?.kind === "culprit" && state.revertPr === pull.number &&
    /^[0-9a-f]{40}$/.test(head) && state.revertHead === head && pull.headRefOid === head &&
    pull.headRefName === `train-revert/pr-${culprit.pr}-${culprit.sha.slice(0, 12)}`;
}

// Adapt the REST evidence used by merge-gates to the same exact-head proof as the issue check.
export async function generatedRevert(pr, readIssue) {
  const repo = pr.base?.repo?.full_name;
  const pull = {
    number: pr.number, body: pr.body ?? "", author: pr.user,
    headRefName: pr.head?.ref, headRefOid: pr.head?.sha,
    isCrossRepository: !repo || pr.head?.repo?.full_name !== repo,
  };
  const number = revertIncident(pull, repo);
  if (!number) return false;
  const issue = await readIssue(number);
  const author = issue?.user?.type === "Bot" && issue.user.login === "github-actions[bot]"
    ? { __typename: "Bot", login: "github-actions" } : null;
  return recordedRevert(pull, { author, body: issue?.body ?? "" }, pr.head.sha);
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

const VISUAL_LINE = /^\s*\**Visual-change(?::\*{0,2}|\*{0,2}:)\s*(.*)$/i;
// The PR body's declaration: every `Visual-change:` line counts (names split on commas or spaces, lower-cased).
export function parseVisualChange(body) {
  const areas = new Set();
  let present = false;
  for (const line of String(body ?? "").split("\n")) {
    const m = VISUAL_LINE.exec(line.replace(/\r$/, ""));
    if (!m) continue;
    present = true;
    for (const name of m[1].replace(/[`*]/g, "").split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))
      if (name !== "none") areas.add(name);
  }
  return { present, areas: [...areas] };
}

// Every lane posts through this account; anybody can comment on a public repo, so nothing else counts.
// The numeric id is checked too, so a renamed or recycled login never inherits the trust.
export const TRUSTED = Object.freeze({ login: "guanbear", id: 11829005 });
export function isTrusted(user) {
  return !!user && user.login === TRUSTED.login && user.id === TRUSTED.id;
}

// Only the configured trusted account's issue comments can supply design evidence.
export function* designReviews(items) {
  for (const x of items) {
    if (x.kind !== "comment" || !isTrusted(x.user)) continue;
    const body = x.body.split("\n").map((line) => line.replace(/\r$/, ""));
    // The designer writes the heading as Markdown; the bare line counts too.
    if (body[0].replace(/^## /, "") !== "Design-conformance review") continue;
    const markers = body.filter((line) => line.trimStart().startsWith("DESIGN:"));
    const evidence = body.filter((line) => line.trimStart().startsWith("EVIDENCE:"));
    const verdict = markers.length === 1 && /^DESIGN: (pass|fail) @ ([0-9a-f]{40})$/.exec(markers[0]);
    const valid = verdict && evidence.length === 1 && /^EVIDENCE: \S.*$/.test(evidence[0]);
    yield { head: verdict?.[2], decision: valid ? verdict[1] : "ambiguous", body, at: x.at };
  }
}

export function designVerdict(items, head, digest) {
  let pass = false, stale = false;
  for (const review of designReviews(items)) {
    if (review.head && review.head !== head) continue;
    if (review.decision !== "pass") return review.decision;
    // Undefined skips source checking. Null means the selection was checked and is empty.
    if (digest !== undefined) {
      const sources = review.body.filter((line) => line.trimStart().startsWith("Design-source:"));
      if (digest === null ? sources.length !== 0 : sources.length !== 1 || sources[0] !== digest) {
        stale = true;
        continue;
      }
    }
    pass = true;
  }
  return pass ? "pass" : stale ? "stale" : "missing";
}

// #4554: only the index on main can register a source. The issue-order job has
// no checkout, so it supplies a reader pinned to its workflow revision.
const INDEX = "docs/design-reference.md";
export const blob = (main, path, cwd = process.cwd()) => execFileSync("git", ["cat-file", "blob", `${main}:${path}`],
  { cwd, maxBuffer: 64 * 1024 * 1024, stdio: "pipe" });

// D489 cockpit areas share the Deck. A page covers the Deck as well as itself.
const surfaces = {
  deck: { aliases: ["band", "mfd", "tape", "strip", "canopy", "hull", "grip", "knob", "base",
    "session-lamps", "session-cards", "levers", "faders", "big-screen", "sessions-tape",
    "porthole", "header", "engine", "engine-table", "lamps", "cards", "bells", "flames", "shell", "frame"] },
  quota: { page: true }, usage: { page: true }, where: { page: true }, models: { page: true },
  alerts: { page: true }, presses: { page: true }, movements: { page: true }, launch: { page: true },
  glance: {},
  widget: { aliases: ["hover-card", "quota-widget", "quota-bar"] },
  settings: { aliases: ["native-settings", "subscriptions-page", "settings-quota-bar"] },
};

// null means invisible. A visible declaration with no known name still needs a source.
export function declaredSurfaces(body, looks = []) {
  const names = new Map();
  for (const [surface, { aliases = [] }] of Object.entries(surfaces)) {
    for (const name of [surface, ...aliases]) names.set(name, surface);
  }
  for (const name of looks) if (!names.has(name)) names.set(name, name);
  const required = new Set();
  let change = false;
  for (const line of visible(body).split("\n")) {
    const value = VISUAL_LINE.exec(line)?.[1].toLowerCase().replace(/[`*]/g, "").trim();
    if (!value || /^(?:none|no)\s*(?:$|[(,;.:]|\s[-–—]\s)/.test(value)) continue;
    change = true;
    // A comma separates two declarations, even when their words could form an alias.
    const words = value.match(/[\w-]+|[^\s\w-]+/g) ?? [];
    for (let i = 0; i < words.length; i++) {
      const triple = names.get(`${words[i]}-${words[i + 1]}-${words[i + 2]}`);
      if (triple) {
        required.add(triple);
        i += 2;
        continue;
      }
      const pair = names.get(`${words[i]}-${words[i + 1]}`);
      if (pair) {
        required.add(pair);
        i++;
      } else {
        const word = words[i];
        for (const part of names.has(word) ? [word] : word.split("-")) {
          if (names.has(part)) required.add(names.get(part));
        }
      }
    }
  }
  return change ? [...required] : null;
}

function designMaterial(number, body, main, repo, read, looks) {
  const lines = [...visible(body).matchAll(/^[ \t]*Design:[ \t]*(.*)$/gmi)];
  const reject = (reason) => ({ problem: `Issue #${number}: ${reason}. Name registered state rows or pictures in one Design: line from ${repo}'s ${INDEX} on main, or write "Design: none, <reason>" for invisible work.` });
  if (lines.length !== 1) return reject("expected one Design: line");
  const value = lines[0][1].trim();
  if (value === "target only") return { registration: true };
  if (/^none,.*[\p{L}\p{N}]/u.test(value)) return {};
  const material = [];
  try {
    const index = read(main, INDEX).toString().split("\n");
    const place = (fact) => index.find((line) => line.startsWith(`| ${fact} |`))?.split("|")[2];
    const states = place("Words, states, actions, movement");
    const look = place("Look") ?? "";
    const pictures = [...look.matchAll(/(?:^|;)\s*([\w-]+) \/ ([\w-]+) \/ ([\w-]+) `(desktop\/official-visuals\/cockpit-baselines\/[\w./-]+\.png)`(?=\s*(?:;|$))/g)];
    for (const [, surface] of pictures) looks.add(surface.toLowerCase());
    for (const reference of value.split(/\s+/)) {
      const [name, ids, extra] = reference.split("#");
      const path = /^[\w-]+$/.test(name) ? `desktop/tests/shared/states/${name}.json` : name;
      if (STATE_TABLE.test(path) && ids && !extra && states?.includes("`desktop/tests/shared/states/*.json`")) {
        const surface = path.split("/").at(-1).slice(0, -5);
        const table = rows(read(main, path).toString());
        for (const id of ids.split(",")) {
          const matches = table.filter(row => row.id === id);
          if (!id || matches.length !== 1) return reject(`unknown state row ${path}#${id}`);
          material.push([surface, path, matches[0]]);
        }
        continue;
      }
      const matches = pictures.filter(([, , , , file]) => file === reference ||
        file.split("/").at(-1) === reference || file.split("/").at(-1).slice(0, -4) === reference);
      if (matches.length !== 1) return reject(`unregistered or ambiguous reference "${reference}"`);
      const [, surface, state, finish, file] = matches[0];
      if (file.includes("..")) return reject(`invalid picture path "${file}"`);
      material.push([surface.toLowerCase(), state, finish, file, read(main, file).toString("base64")]);
    }
  } catch {
    return reject("cannot read the referenced material on main");
  }
  return { material };
}

export function designDigest(material) {
  if (material.length) return "Design-source: " + createHash("sha256").update(JSON.stringify(material)).digest("hex");
  return null;
}

export function passRenewal(digest) {
  return digest === null ? "without a Design-source line" : `with ${digest}`;
}

export function targetOnly(paths, body) {
  return paths.some(isTarget) && !paths.some(isProduct) && !declaredSurfaces(body);
}

export function designSource(issues, main, repo, prBody, read = blob, parent) {
  const problems = [], material = [], looks = new Set();
  for (const { number, body } of issues) {
    const result = designMaterial(number, body, main, repo, read, looks);
    if (result.problem) problems.push(result.problem);
    if (result.registration && prBody !== undefined) problems.push(`Issue #${number}: reserve Design: target only for a registration. Name the source or give a reason for invisible work.`);
    if (result.material) material.push(...result.material);
  }
  const visual = declaredSurfaces(prBody, looks);
  const covered = new Set(material.map(([surface]) => surface));
  if (material.some(([surface, path, row]) => surfaces[surface]?.page ||
    (path === "desktop/tests/shared/states/about.json" && /\bDeck\b/.test(row.input_condition)))) {
    covered.add("deck");
  }
  const missing = (visual ?? []).filter(area => !covered.has(area));
  if (visual && !visual.length && !material.length) missing.push("the visible change");
  if (missing.length) {
    problems.push(`Missing registered sources for ${missing.join(", ")} in Visual-change. The sources cover ${[...covered].join(", ") || "no visible surface"}. Replace Design: none or the unrelated reference with a registered source for this change.`);
  }
  const digest = designDigest(material);
  if (digest && parent && parent !== main && designSource(issues, parent, repo, prBody, read).digest !== digest) {
    problems.push("The queued parent changes the selected design. Wait for it to land, then review against main again.");
  }
  return { problems, digest };
}

function checkDesign(mode, problems, ...args) {
  if (mode === "off") return;
  const result = designSource(...args);
  if (mode === "on") problems.push(...result.problems);
  else for (const problem of result.problems) console.error(`Design report: would refuse. ${problem}`);
  if (result.digest) console.log(result.digest);
  return result.digest;
}

// What is wrong with one issue, each with its repair; [] when work on it may go on. `issue` is a node of readBatch, null when
// the number is no issue here.
export function issueProblems(number, issue, repo, main, { mode = "report", prBody, read } = {}) {
  if (!issue) return [`#${number} is not an issue of this repository. Name the issue, not a pull request.`];
  const problems = [];
  if (issue.state !== "OPEN") problems.push(`Issue #${number} is closed. Reopen it if work is left, or name the open issue this work belongs to.`);
  // The train deliberately opens incidents in Later to keep a proven release candidate unblocked (#4095).
  const incident = isWorkflowBot(issue.author) && issue.labels?.nodes?.some((label) => label?.name === "train-red");
  if (issue.milestone?.state !== "OPEN" || (issue.milestone.title.trim().toLowerCase() === "later" && !incident)) {
    const now = !issue.milestone ? "has no milestone" : issue.milestone.state !== "OPEN" ? "sits in a closed milestone" : 'sits in "Later"';
    problems.push(`Issue #${number} ${now}: move the issue to an open milestone other than "Later", or let this work wait.`);
  }
  if (!hasDoneWhen(issue.body)) problems.push(`Issue #${number} has no done-when. Add a "## Done when" section to the issue that says how one sees that it is finished.`);
  // Of `count` blockers only this repository's are named.
  const named = (blockers, count) => {
    const own = blockers.filter((node) => node.repository.nameWithOwner === repo).map((node) => `#${node.number}`);
    const hidden = count - own.length;
    return [...own, ...(hidden ? [`${hidden} that cannot be named here`] : [])].join(", ");
  };
  const open = issue.blockedBy.nodes.filter((node) => node?.state === "OPEN");
  const count = Math.max(open.length, issue.issueDependenciesSummary.blockedBy);
  if (count) problems.push(`Issue #${number} has an open blocker (${named(open, count)}). Finish the blocker first, or remove the "blocked by" link if it no longer holds.`);
  // #4251: dropped work is not done work. GitHub's summary counts open blockers only, so the list alone tells of it.
  const dropped = issue.blockedBy.nodes.filter((node) => node?.state === "CLOSED" && node.stateReason === "NOT_PLANNED");
  if (dropped.length) problems.push(`Issue #${number} has a blocker closed as not planned (${named(dropped, dropped.length)}), so that work was not done. Remove the "blocked by" link if it no longer holds, or reopen the blocker and finish it.`);
  checkDesign(mode, problems, [{ number, body: issue.body }], main, repo, prBody, read);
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

const PULL = "number state body headRefName headRefOid isCrossRepository author{__typename login}";
// Without enableDuplicate a duplicate reads as not planned.
const ISSUE = "number state body author{__typename login} labels(first:100){nodes{name}} milestone{title state} issueDependenciesSummary{blockedBy} blockedBy(first:50){nodes{number state stateReason(enableDuplicate:true) repository{nameWithOwner}}}";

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
      try {
        return complete(n, read[`i${n}`], (node) => node.milestone !== undefined && Array.isArray(node.blockedBy?.nodes) && Number.isInteger(node.issueDependenciesSummary?.blockedBy));
      } catch (error) {
        if (!(error instanceof ReadError)) throw error;
        return [n, error];
      }
    })),
  };
}

// members: [{number, named}], `named` the numbers the event or the commits already give. They go into the one batched read
// with the current bodies. Only bodies that name an issue which none of them gave cost a second one.
// Returns Map number -> {problems, error} (of every issue the body names; error: one could not be read) or {skip} (nothing
// to ask), with {pull}, the node read.
export async function judgeIssues(members, { env, group, off = false, main = "origin/main" }) {
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan", budget = newBudget();
  const pulls = members.filter((member) => !member.draft).map(({ number }) => number);
  const readable = (n) => n > 0 && n < 2 ** 31; // GraphQL takes no other number
  const named = off ? [] : [...new Set(members.flatMap((member) => member.named))].filter((n) => readable(n) && !pulls.includes(n)).slice(0, CANDIDATES);
  const read = pulls.length || named.length ? await readBatch({ pulls, issues: named }, env, budget) : { issues: new Map() };
  const verdicts = new Map(), waiting = new Map();
  for (const member of members) {
    const n = member.number, pull = member.draft ?? read.pulls.get(n), list = off ? [] : ownIssues(pull.body, repo);
    const incident = revertIncident(pull, repo);
    // A pull request that has landed was judged before it did, and its issue may be closed since. Of a closed one nothing is asked.
    if (group ? pull.state === "MERGED" : pull.state !== "OPEN") verdicts.set(n, { pull, skip: "no longer open" });
    else if (isExempt(headOf(pull))) verdicts.set(n, { pull, skip: "opened by a workflow of this repository" });
    else waiting.set(n, { pull, issues: list, incident, member });
  }
  const own = [...new Set([...waiting.values()].flatMap(({ issues, incident }) => incident ? [...issues, incident] : issues))];
  // A number GitHub cannot be asked for is no issue. In the read it would fail it for every other issue.
  for (const n of own) if (!readable(n)) read.issues.set(n, null);
  const unread = own.filter((n) => !read.issues.has(n));
  if (unread.length) {
    try { for (const [n, issue] of (await readBatch({ issues: unread }, env, budget)).issues) read.issues.set(n, issue); }
    catch (failure) { if (!(failure instanceof ReadError)) throw failure; for (const n of unread) read.issues.set(n, failure); }
  }
  for (const [n, { pull, issues, incident, member }] of waiting) {
    if (incident) {
      const head = execFileSync("git", ["rev-parse", `${member.head}^2`], { encoding: "utf8" }).trim();
      if (recordedRevert(pull, read.issues.get(incident), head)) {
        verdicts.set(n, { pull, exempt: true, skip: "opened by a workflow of this repository" });
        continue;
      }
    }
    if (off) continue;
    if (!issues.length) {
      verdicts.set(n, { pull, problems: ['The body names no issue this pull request belongs to. Write "Closes #<n>" when it finishes the issue, or "Part of #<n>, left: ..." when it does not. "Refs #<n>" only mentions one.'] });
      continue;
    }
    const problems = [], ordered = [];
    if (!member.draft && member.base && env.DESIGN_SOURCE_CHECK !== "off") {
      member.comparison = judgeCommits(member.base, member.head);
      const { targets, product } = member.comparison;
      member.targetOnly = targets.length > 0 && !product.length;
    }
    const mode = member.targetOnly && !declaredSurfaces(pull.body) ? "off" : env.DESIGN_SOURCE_CHECK;
    let error;
    for (const issue of issues) {
      const found = read.issues.get(issue);
      if (found instanceof ReadError) error = found;
      else {
        problems.push(...issueProblems(issue, found, repo, main, { mode: "off" }));
        if (found) ordered.push(found);
      }
    }
    const digest = checkDesign(mode, problems, ordered, main, repo, pull.body, blob, group ? member.base : undefined);
    verdicts.set(n, { pull, problems, error, digest });
  }
  return verdicts;
}

const headOf = ({ headRefName, isCrossRepository, author }) => ({ ref: headRefName, own: !isCrossRepository, bot: isWorkflowBot(author) });

// ---- the pull requests of this run ----

// The merge commits a group adds to its base, oldest first: [{number, base, head, named, pr}]. Earlier entries of the queue
// have their own group. The merge subject gives the head's owner and branch. Only GitHub can confirm the author.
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
function unreadable(error, group = false) {
  const what = `The issue could not be read from GitHub (${error.message})`;
  // The pull request was green with the same question before it was queued, and a red group throws it out of the queue.
  if (group) console.log(`::warning title=${ISSUE_TITLE} (#3052)::${data(`${what}, so this merge group is not asked about it.`)}`);
  else annotate(ISSUE_TITLE, `${what}, so nothing shows that this work may go on. Re-run the failed job; the pull request needs no change.`);
}

function judgeTarget({ number, base, head, pr, comparison }, recorded = false) {
  if (recorded || isExempt(pr)) return console.log(`Approved target of #${number}: not asked, opened by a workflow of this repository.`);
  const { product, targets, nullMarks, ok } = comparison ?? judgeCommits(base, head);
  if (nullMarks.length) return annotate("approved target", `${nullMarks.map(JSON.stringify).join(", ")}: code_differs is null. Remove the key.`);
  const subject = number ? `Pull request #${number}` : "Local diff";
  if (ok) {
    const label = number ? `Approved target of #${number}` : subject;
    console.log(`${label}: ${targets.length} target file(s), ${product.length} product file(s); they do not travel together.`);
    return targets.length > 0;
  }
  const shown = (paths) => paths.map((path) => JSON.stringify(path)).join(", ");
  annotate("approved target", `${subject} changes the approved target (${shown(targets)}) together with product code (${shown(product)}).`);
  console.log("Put the target change in its own pull request and name its decision issue in the body. With product code, a state table row may remove its `code_differs` mark, remove names from the closing `[differs: ...]` tag, or add or replace engine scene names in `scene`. Nothing else in the table may change.");
}

async function preflight([base, head, bodyFile], env, repo) {
  const member = { base, head, pr: {} };
  member.targetOnly = judgeTarget(member);
  if (process.exitCode) return;
  const skip = (reason) => {
    console.log(`approved target: SKIP ${reason}`);
    process.exitCode = 2;
  };
  if (!bodyFile) return skip("no PR body draft for the issue check");
  const body = readFileSync(bodyFile, "utf8");
  const draft = { body, state: "OPEN" };
  const named = ownIssues(body, repo);
  try {
    const verdicts = await judgeIssues([{ ...member, number: 0, draft, named }], { env, main: base });
    const { problems, error } = verdicts.get(0);
    for (const problem of problems) annotate(ISSUE_TITLE, problem);
    if (error && !problems.length) skip(error.message);
  } catch (error) {
    if (!(error instanceof ReadError)) throw error;
    skip(error.message);
  }
}

function startMode(env, repo) {
  if (env.DESIGN_SOURCE_CHECK) return env.DESIGN_SOURCE_CHECK;
  try {
    const mode = execFileSync("gh", ["api", `repos/${repo}/actions/variables/DESIGN_SOURCE_CHECK`, "--jq", ".value"],
      { encoding: "utf8", stdio: "pipe", timeout: 13000 }).trim();
    if (["off", "report", "on"].includes(mode)) return mode;
  } catch {
    // A local token may lack access to repository variables.
  }
  console.log("Cannot read DESIGN_SOURCE_CHECK from GitHub. Using report mode. Set DESIGN_SOURCE_CHECK explicitly if known.");
  return "report";
}

async function startOfWork(argv, env, repo) {
  const number = argv.length === 2 && argv[0] === "--issue" && /^[1-9]\d{0,8}$/.test(argv[1]) ? Number(argv[1]) : null;
  if (!number) throw new Error("usage: approved-target.mjs [--issue <number>]");
  const found = (await readBatch({ issues: [number] }, env)).issues.get(number);
  if (found instanceof ReadError) throw found;
  const problems = issueProblems(number, found, repo, "origin/main", { mode: startMode(env, repo) });
  for (const problem of problems) annotate(ISSUE_TITLE, problem);
  if (!problems.length) console.log(`Issue #${number}: work may start.`);
}

// A draft may have no review yet. An existing pass must cover the current material.
async function checkPass({ number, head }, digest, env, repo) {
  const sha = execFileSync("git", ["rev-parse", `${head}^2`], { encoding: "utf8" }).trim();
  const items = [];
  const api = env.GITHUB_API_URL || "https://api.github.com";
  try {
    for (let page = 1; ; page++) {
      if (page > 10 && env.DESIGN_SOURCE_CHECK !== "on") throw new Error("report limit");
      const response = await fetch(`${api}/repos/${repo}/issues/${number}/comments?per_page=100&page=${page}`, {
        headers: { authorization: `Bearer ${env.GITHUB_TOKEN || env.GH_TOKEN}` }, signal: AbortSignal.timeout(13000),
      });
      const comments = await response.json();
      if (!response.ok || !Array.isArray(comments)) throw new Error("incomplete comments");
      items.push(...comments.map((item) => ({ ...item, kind: "comment" })));
      if (comments.length < 100) break;
    }
    if (designVerdict(items, sha, digest) !== "stale") return;
  } catch {
    const text = `Pull request #${number}: cannot read design reviews. Re-run the job.`;
    if (env.DESIGN_SOURCE_CHECK === "on") return annotate("design source", text);
    return console.log(`Design report: would refuse. ${text}`);
  }
  const text = `Pull request #${number}: renew the design pass for this head ${passRenewal(digest)}. Then rerun checks with gh run rerun ${env.GITHUB_RUN_ID || "<run-id>"} --failed.`;
  if (env.DESIGN_SOURCE_CHECK === "on") annotate("design source", text);
  else console.log(`Design report: would refuse. ${text}`);
}

async function judgeEvent(env, repo) {
  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, "utf8")), group = Boolean(event.merge_group);
  const own = event.pull_request;
  const members = group ? groupMembers(event, repo) : [{ number: own.number, base: "HEAD^1", head: "HEAD", named: ownIssues(own.body, repo),
    pr: { ref: own.head.ref, own: own.head.repo?.full_name === repo, bot: own.user?.login === "github-actions[bot]" } }];
  const main = "refs/remotes/origin/main";
  const mode = env.DESIGN_SOURCE_CHECK;
  let verdicts = new Map(), failure;
  const off = env.ISSUE_CHECK === "off";
  if (off) console.log("::notice::The repository variable ISSUE_CHECK is off: no pull request is asked about its issue.");
  // Even with issue validation off, a candidate revert needs the train's record to skip the target check.
  const candidates = off ? members.filter(({ pr }) => pr.own && revertBranch.test(pr.ref) && !isExempt(pr)) : members;
  if (candidates.length && (group || !isExempt(candidates[0].pr))) {
    try { verdicts = await judgeIssues(candidates, { env, group, off, main }); }
    catch (error) { if (!(error instanceof ReadError)) throw error; if (!off) failure = error; }
  }
  for (const member of members) {
    const verdict = verdicts.get(member.number);
    judgeTarget(verdict?.pull ? { ...member, pr: headOf(verdict.pull) } : member, verdict?.exempt);
    const routeMain = group || (own.base && own.base.ref !== "main") ? main : member.base;
    await judgeRoutes(member, verdict?.pull, routeMain, env);
    if (verdict?.digest !== undefined && !verdict.error) await checkPass(member, verdict.digest, env, repo);
  }
  if (off) return;
  if (failure) unreadable(failure, group && mode !== "on");
  let red = false;
  for (const [number, { skip, error, problems = [] }] of verdicts) {
    if (error) unreadable(error, group && mode !== "on");
    else if (!problems.length) console.log(`Issue of #${number}: ${skip ? `not asked, ${skip}` : "open, in an open milestone, with a done-when and no open blocker"}.`);
    for (const problem of problems) annotate(ISSUE_TITLE, `Pull request #${number}: ${problem}`);
    red ||= problems.length > 0;
  }
  if (red) console.log("A changed issue starts no check: re-run this job after the repair. A changed pull request body starts it by itself.");
}

export function orderedIssue(issue) {
  return issue.labels.some(({ name }) => ["cloud:auto", "cloud:codex", "needs-order"].includes(name))
    && !/^No order:[ \t]*\S/m.test(visible(issue.body));
}

// Read-only rollout inventory. GitHub's issues endpoint includes pull requests.
function dryRun(repo, main, milestone) {
  const api = (path) => execFileSync("gh", ["api", `repos/${repo}/${path}`, "--paginate", "--jq", "if type == \"array\" then .[] else . end"],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }).trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
  const entries = api(`issues?state=open&milestone=${milestone}&per_page=100`).sort((a, b) => a.number - b.number);
  const issues = entries.filter(item => !item.pull_request && orderedIssue(item));
  const pulls = entries.filter((item) => item.pull_request);
  const gaps = [], accepted = [];
  for (const issue of issues) {
    const { problems } = designSource([issue], main, repo);
    if (problems.length) gaps.push(issue.number);
    else accepted.push(issue.number);
  }
  console.log(`Main ${main}. Open orders: ${issues.length}, pull requests: ${pulls.length}.`);
  console.log(`Issues accepted: ${accepted.join(", ") || "none"}`);
  console.log(`Issues that would be refused: ${gaps.join(", ") || "none"}`);
  for (const pull of pulls) {
    const files = api(`pulls/${pull.number}/files?per_page=100`);
    const paths = files.flatMap((file) => [file.filename, file.previous_filename].filter(Boolean));
    const registration = targetOnly(paths, pull.body);
    const named = ownIssues(pull.body, repo);
    const linked = named.map((n) => issues.find((issue) => issue.number === n) ?? api(`issues/${n}`)[0]);
    const { problems, digest } = designSource(linked, main, repo, pull.body);
    if (!registration) {
      const comments = api(`issues/${pull.number}/comments?per_page=100`).map(item => ({ ...item, kind: "comment" }));
      if (designVerdict(comments, api(`pulls/${pull.number}`)[0].head.sha, digest) === "stale") {
        problems.push("stale pass");
      }
    }
    console.log(`PR #${pull.number}: ${registration ? "target only" : problems.length ? "would refuse" : "accepted"} (issues: ${named.join(", ")})`);
  }
}

async function main(argv, env) {
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan";
  if (!argv.length) return judgeEvent(env, repo);
  if (argv[0] === "--dry-run" && /^[1-9]\d*$/.test(argv[1]) && argv.length === 2) {
    return dryRun(repo, execFileSync("git", ["rev-parse", "origin/main"], { encoding: "utf8" }).trim(), argv[1]);
  }
  if (argv[0] === "--preflight") return preflight(argv.slice(1), env, repo);
  try { await startOfWork(argv, env, repo); } catch (error) { if (!(error instanceof ReadError)) throw error; unreadable(error); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2), process.env);
