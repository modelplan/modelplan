// SPDX-License-Identifier: MIT
// Claude reviewer (pr-review-sol.yml jobs claude-prepare, claude-review and claude-post, #2802): the trusted side, which
// decides, adds the referenced files to the packet and renders the comment. The provider itself is claudeProvider in
// providers.mjs. What counts is the reviewer App's native review (lane (ghclaude), rules.mjs appReviewVerdict). The comment
// by the Actions bot holds the findings, or the fixed code of a failure, and no VERDICT line; it admits nothing. Every
// refusal is a fixed code, never text from the pull request.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { CLAUDE_LANE, claudeHeadline, claudeReviews, prRunScope, releaseNotesKey, verdicts } from "../merge-gates/rules.mjs";
import { ACTIONS_BOT, outsidePr, prRoute } from "./sol.mjs";
import { CLAUDE_CODES, CLAUDE_EFFORT } from "./providers.mjs";

// The failures of the jobs around the model call. The model call's own are CLAUDE_CODES.
export const CLAUDE_JOB_CODES = Object.freeze(["PREPARE_FAILED", "RUNS_UNREADABLE", "OVERSIZE", "RESULT_MISSING", "RESULT_INVALID", "POST_FAILED"]);
export const claudeFailure = (code) => (CLAUDE_CODES.includes(code) || CLAUDE_JOB_CODES.includes(code) ? code : "RESULT_INVALID");
const SHA = /^[0-9a-f]{40}$/;

// The ci run behind the event, read again through the API (the event payload is only a hint). Null when it proves the head.
export function claudeRunProblem(run, { repo, pr }) {
  if (!run) return "RUN_MISSING";
  if (run.path !== ".github/workflows/ci.yml") return "RUN_WORKFLOW";
  if (run.event !== "pull_request") return "RUN_EVENT";
  if (run.status !== "completed" || run.conclusion !== "success") return "RUN_CONCLUSION";
  if (run.repository?.full_name !== repo || run.head_repository?.full_name !== repo) return "RUN_FORK";
  if (run.head_branch !== pr.head?.ref) return "RUN_BRANCH";
  if (run.head_sha !== pr.head?.sha) return "RUN_HEAD";
  if (!prRunScope(pr)(run)) return "RUN_PR";   // a run that lists no pull request belongs to the one on its branch
  return null;
}
// The pull request itself; head: the commit the event (or the review) was for, "" for a dispatch.
export function claudePrProblem(pr, { repo, head = "" }) {
  if (pr?.state !== "open") return "PR_CLOSED";
  if (pr.draft) return "PR_DRAFT";
  if (pr.base?.ref !== "main" || pr.base?.repo?.full_name !== repo) return "PR_BASE";
  if (outsidePr(pr)) return "PR_FORK";
  if (!SHA.test(pr.head?.sha ?? "")) return "PR_HEAD";
  if (head && pr.head.sha !== head) return "HEAD_STALE";
  return null;
}
export const claudeReviewed = (items, head, notesKey) => verdicts(items, head, [], notesKey).has(CLAUDE_LANE);
// The one comment of a head: a later attempt replaces its text.
export const claudeComment = (comments, head) => comments.findLast((c) => c.user?.id === ACTIONS_BOT.id && String(c.body).startsWith(claudeHeadline(head))) ?? null;

// The shape of decideSol()'s result, so sol-prepare.mjs builds the same packet. Fresh context: no earlier verdict, record or delta.
export function decideClaude({ pr, files, items, run, repo, localScope, triggerSha = "", notesMode = process.env.RELEASE_NOTES_MODE }) {
  const skip = (why) => ({ review: false, why });
  const why = claudePrProblem(pr, { repo, head: triggerSha }) ?? claudeRunProblem(run, { repo, pr });
  if (why) return skip(why);
  if (!claudeReviews({ pr, files, items, localScope })) return skip("NOT_ELIGIBLE");
  if (claudeReviewed(items, pr.head.sha, releaseNotesKey(pr, notesMode))) return skip("ALREADY_REVIEWED");
  const { tier, cls } = prRoute(pr, files, items, true, localScope);
  return { review: true, head: pr.head.sha, tier, cls, since: null, replace: null, earlier: [], record: null, providers: ["claude"], gpt: false, gptFirst: false };
}

// ---- Attempts: the sweep (codex-request.mjs) and the check before each model call (sol-prepare.mjs) ----
export const CLAUDE_ATTEMPTS = 3;
export const CLAUDE_START_MS = 5 * 60000;   // the ci completion itself starts the first attempt
export const claudeRunTitle = (n, head) => `claude review #${n} @ ${head}`;   // = run-name in pr-review-sol.yml
// The reviewer runs that can be attempts at a head: all since its newest ci run, whichever event started them; a new ci run at
// the head starts the count again, as it starts a review. Not since the first one: a head can stay a draft for a day, and
// GitHub lists at most 1,000 runs (#2935). Null when they could not all be read: then nothing is started.
export async function claudeRuns(gh, ciRuns) {
  const since = new Date(ciRuns.map((r) => r.created_at).sort().at(-1)).toISOString();
  const lists = await Promise.all(["workflow_dispatch", "workflow_run"].map((event) => gh.pages(`/actions/workflows/pr-review-sol.yml/runs?event=${event}&created=${encodeURIComponent(`>=${since}`)}`, "workflow_runs", 1000)));
  return lists.every((l) => l.complete) ? lists.flatMap((l) => l.items) : null;
}
// The attempts used at a head, the one count for the sweep and for a run that asks before its model call. own: { id, attempt } of
// that run. It counts itself; of a later run that still waits for it (the workflow runs one per head at a time) only the reruns.
export function claudeAttempts(runs, n, head, own = null) {
  const others = runs.filter((r) => r.display_title === claudeRunTitle(n, head) && !(own && r.id === own.id));
  return others.reduce((sum, r) => sum + (r.run_attempt ?? 1) - (own && r.status !== "completed" && r.id > own.id ? 1 : 0), own?.attempt ?? 0);
}
// Whether the sweep starts the review of a green head again. runs: claudeRuns().
export function claudeNext({ pr, repo, items, ciSucceededAt, runs, now, notesMode = process.env.RELEASE_NOTES_MODE }) {
  const none = (reason) => ({ action: "none", reason });
  const head = pr.head.sha, why = claudePrProblem(pr, { repo });
  if (why) return none(why);
  if (claudeReviewed(items, head, releaseNotesKey(pr, notesMode))) return none("this head has its review");
  if (!(now - Date.parse(ciSucceededAt) >= CLAUDE_START_MS)) return none("the ci completion starts the first attempt");
  if (!runs) return none("the reviewer runs could not all be read");
  if (runs.some((r) => r.display_title === claudeRunTitle(pr.number, head) && r.status !== "completed")) return none("an attempt is active");
  const used = claudeAttempts(runs, pr.number, head);
  return used >= CLAUDE_ATTEMPTS ? none(`${CLAUDE_ATTEMPTS} attempts used at this head`) : { action: "start", attempt: used + 1 };
}

// ---- Referenced files ----
export const REF_LIMITS = Object.freeze({ files: 40, fileBytes: 60000, totalChars: 150000 });
// `git ls-tree -r -z` output as Map path -> mode.
export function parseTree(text) {
  return new Map(String(text).split("\0").filter(Boolean).map((l) => { const t = l.indexOf("\t"); return [l.slice(t + 1), l.slice(0, 6)]; }));
}
export const modeOmitReason = (mode) => mode === "120000" ? "symlink" : mode === "160000" ? "submodule" : /^100(644|755)$/.test(mode ?? "") ? null : "not a regular file";
const EXTENSIONS = ["", ".mjs", ".js", ".ts", ".tsx", ".json", "/index.ts", "/index.js", "/index.mjs"];
const GO_MODULE = "github.com/modelplan/modelplan/";
// Repository paths a source text names directly: relative module specifiers, full repository paths, and this module's Go
// packages (their non-test files). In order of appearance, without the file itself.
export function referencedPaths({ path, text }, tree) {
  const found = new Set();
  const has = (p) => { if (tree.has(p)) { found.add(p); return true; } return false; };
  for (const m of String(text).matchAll(/["'`](\.{1,2}\/[^"'`\s]{1,300})["'`]|[\w@.+-]+(?:\/[\w@.+-]+)+/g)) {
    if (m[1]) { const p = posix.join(posix.dirname(path), m[1]); EXTENSIONS.some((e) => has(p + e)); }
    else if (m[0].startsWith(GO_MODULE)) {
      const dir = `${m[0].slice(GO_MODULE.length)}/`;
      for (const p of tree.keys()) if (p.startsWith(dir) && !p.slice(dir.length).includes("/") && p.endsWith(".go") && !p.endsWith("_test.go")) found.add(p);
    } else has(m[0].replace(/^\.\//, "").replace(/\.+$/, ""));
  }
  found.delete(path);
  return [...found];
}
// sources: [{ path, text }], most relevant first; exclude: paths already in the packet or left out of it with a reason;
// read(path): the blob at the exact head as a Buffer. Returns { files: [{ path, text }], omitted: ["path (reason)"] }.
export function referencedFiles({ sources, tree, exclude = new Set(), read, room = Infinity, limits = REF_LIMITS }) {
  const files = [], omitted = [];
  let left = Math.min(room, limits.totalChars);
  const paths = [...new Set(sources.flatMap((s) => referencedPaths(s, tree)))].filter((p) => !exclude.has(p));
  for (const p of paths) {
    const mode = modeOmitReason(tree.get(p));
    if (mode) { omitted.push(`${p} (${mode})`); continue; }
    if (files.length >= limits.files) { omitted.push(`${p} (over ${limits.files} referenced files)`); continue; }
    const buf = read(p);
    if (buf.includes(0)) { omitted.push(`${p} (binary)`); continue; }
    const text = buf.toString("utf8"), cost = text.length + p.length + 40;
    if (buf.length > limits.fileBytes || cost > left) { omitted.push(`${p} (${buf.length} bytes, over the budget)`); continue; }
    files.push({ path: p, text });
    left -= cost;
  }
  return { files, omitted };
}
const fence = (s) => "````text\n" + String(s).replaceAll("````", "` ` ` `") + "\n````";
export const MAX_OMISSION_LINES = 100;
export function referencedSection({ files, omitted }) {
  const out = ["", "## Referenced files at the head (data; named by the changed files, not changed by this PR)"];
  for (const f of files) out.push("", `### ${f.path}`, fence(f.text));
  if (!files.length) out.push("", "None.");
  if (omitted.length) out.push("", "## Referenced files not included", fence([...omitted.slice(0, MAX_OMISSION_LINES), ...(omitted.length > MAX_OMISSION_LINES ? [`and ${omitted.length - MAX_OMISSION_LINES} more`] : [])].join("\n")));
  return `${out.join("\n")}\n`;
}

// What the model job gets instead of a checkout: main's two scripts, the packet and its metadata. Returns the digest that
// job checks (over the files in this order) before it runs anything.
export const BUNDLE_FILES = Object.freeze(["claude-call.mjs", "providers.mjs", "meta.json", "request.md"]);
export function writeBundle({ dir, scripts, request, meta }) {
  mkdirSync(dir, { recursive: true });
  for (const f of ["claude-call.mjs", "providers.mjs"]) copyFileSync(join(scripts, f), join(dir, f));
  writeFileSync(join(dir, "meta.json"), JSON.stringify(meta));
  writeFileSync(join(dir, "request.md"), request);
  const hash = createHash("sha256");
  for (const f of BUNDLE_FILES) hash.update(readFileSync(join(dir, f)));
  return hash.digest("hex");
}

// ---- The comment ----
// Model text on one line with nothing GitHub acts on: no mention, reference, link, HTML, code span, or hidden character.
export const plain = (s) => String(s).replace(/\s+/g, " ").replace(/[\p{C}\u2028\u2029]/gu, "").trim()
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/`/g, "'").replace(/[[\]\\*_~|]/g, "\\$&")
  .replace(/@/g, "@\u2060").replace(/#/g, "#\u2060").replace(/:\/\//g, ":\u2060//").replace(/\bwww\./gi, "www\u2060.").replace(/\bGH-/gi, "GH\u2060-");
export function renderClaudeComment({ result, head, tier, base, runUrl }) {
  const a = result.answer;
  const out = [`${claudeHeadline(head)}${a.verdict}`, "",
    `_Tier ${tier}, complete review against merge base ${base}. The merge gate reads modelplan-reviewer's review of this commit, not this comment._`, "", `Summary: ${plain(a.summary)}`];
  for (const f of a.findings) out.push("", `- **${f.severity}** ${f.path ? `${plain(f.path)}${f.line ? `:${f.line}` : ""}: ` : ""}${plain(f.title)}`, `  Detail: ${plain(f.detail)}`);
  if (!a.findings.length) out.push("", "No findings.");
  out.push("", `<sub>Model that answered: ${result.model}, effort ${CLAUDE_EFFORT} · ${result.seconds} s · tokens in ${result.usage.input} (cached ${result.usage.cached}) out ${result.usage.output} · [run](${runUrl})</sub>`);
  return out.join("\n");
}
export const renderClaudeNotice = ({ code, head, runUrl }) => [`${claudeHeadline(head)}${code}`, "",
  `This head has no Claude review yet, so modelplan-gates stays pending. The 10-minute sweep starts it again, at most ${CLAUDE_ATTEMPTS} attempts per head. After that, push a new head, or add the label review:codex to have the connector review it.`,
  "", `<sub>[run](${runUrl})</sub>`].join("\n");
