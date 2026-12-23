// SPDX-License-Identifier: MIT
// Claude shadow reviewer (pr-review-sol.yml jobs claude-prepare, claude-review and claude-post, #2802 PR A): the trusted
// side, which decides, adds the referenced files to the packet and renders the comment. The provider itself is
// claudeProvider in providers.mjs. Shadow only: the result is a comment by the Actions bot, an account whose comments the
// merge gate never reads, and it holds no VERDICT line. Every refusal is a fixed code, never text from the pull request.
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { NORMAL } from "../merge-gates/rules.mjs";
import { ACTIONS_BOT, outsidePr, prRoute } from "./sol.mjs";
import { CLAUDE_EFFORT } from "./providers.mjs";

export const CLAUDE_SHADOW_LANE = "ghclaudeshadow";
export const CLAUDE_TIERS = Object.freeze([1, 2]);
const SHA = /^[0-9a-f]{40}$/;

// The ci run behind the event, read again through the API (the event payload is only a hint). Null when it proves the head.
export function claudeRunProblem(run, { repo, pr }) {
  if (!run) return "RUN_MISSING";
  if (run.path !== ".github/workflows/ci.yml") return "RUN_WORKFLOW";
  if (run.event !== "pull_request") return "RUN_EVENT";
  if (run.status !== "completed" || run.conclusion !== "success") return "RUN_CONCLUSION";
  if (run.repository?.full_name !== repo || run.head_repository?.full_name !== repo) return "RUN_FORK";
  if (!(run.pull_requests ?? []).some((p) => p.number === pr.number)) return "RUN_PR";
  if (run.head_branch !== pr.head?.ref) return "RUN_BRANCH";
  if (run.head_sha !== pr.head?.sha) return "RUN_HEAD";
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
const firstLine = (head) => `Claude shadow review @ ${head} (${CLAUDE_SHADOW_LANE}): `;
export const claudeNoted = (comments, head) => comments.some((c) => c.user?.id === ACTIONS_BOT.id && String(c.body).startsWith(firstLine(head)));

// The shape of decideSol()'s result, so sol-prepare.mjs builds the same packet. Fresh context: no earlier verdict, record or
// delta. The class and tier are the original ones (no connector or fallback routing), so a sensitive head is never admitted.
export function decideClaude({ pr, files, items, comments, run, repo, triggerSha = "" }) {
  const skip = (why) => ({ review: false, why });
  const why = claudePrProblem(pr, { repo, head: triggerSha }) ?? claudeRunProblem(run, { repo, pr });
  if (why) return skip(why);
  const { tier, cls } = prRoute(pr, files, items);
  if (cls !== NORMAL) return skip("CLASS_IMPORTANT");
  if (!CLAUDE_TIERS.includes(tier)) return skip("TIER");
  if (claudeNoted(comments, pr.head.sha)) return skip("ALREADY_REVIEWED");
  return { review: true, head: pr.head.sha, tier, cls, since: null, replace: null, earlier: [], record: null, providers: ["claude"], gpt: false, gptFirst: false };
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
  const out = [`${firstLine(head)}${a.verdict}`, "",
    `_Advisory shadow review, tier ${tier}, complete review against merge base ${base}. It counts for nothing at the merge gate._`, "", `Summary: ${plain(a.summary)}`];
  for (const f of a.findings) out.push("", `- **${f.severity}** ${f.path ? `${plain(f.path)}${f.line ? `:${f.line}` : ""}: ` : ""}${plain(f.title)}`, `  Detail: ${plain(f.detail)}`);
  if (!a.findings.length) out.push("", "No findings.");
  out.push("", `<sub>Model that answered: ${result.model}, effort ${CLAUDE_EFFORT} · ${result.seconds} s · tokens in ${result.usage.input} (cached ${result.usage.cached}) out ${result.usage.output} · [run](${runUrl})</sub>`);
  return out.join("\n");
}
