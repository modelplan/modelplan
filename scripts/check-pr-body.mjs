// SPDX-License-Identifier: MIT
// Local check of a PR body against the files the PR changes, with the SAME rule code the merge gate runs
// (rules.mjs bodyVerdict, which evaluatePr calls too), so the verdicts cannot differ. Every problem comes with the exact fix.
//   node scripts/check-pr-body.mjs --body-file <file> [--base origin/main] [--offline] [--label reference-none-ok]
// Same inputs as the gate: citations are resolved through the GitHub contents API (GITHUB_TOKEN or GH_TOKEN optional), labels
// come from --label, PR_LABELS (comma list) or, failing both, the open PR of this branch (gh). Only
// trusted same-repository PRs are checked here; the gate's data-sync exception (bot PRs) has no local equivalent.
// Generated files come from origin/main's .gitattributes (else --base's), never the branch's; the size rule takes a branch
// without an open PR as new.
// Pin approvals come from the branch PR's live comments. Offline or unreadable approvals leave changed pins pending.
// Exit 0: the gate would admit the body. Exit 1: problems printed. Exit 2: usage. Exit 3: the gate would hold the PR pending.
import { readFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { releaseNotesFix, bodyVerdict, feed, portCitations, portTouch, prPaths, sizeProblem } from "./merge-gates/rules.mjs";
import { generatedFiles } from "./merge-gates/generated.mjs";
import { touchesWorkflows } from "./merge-gates/hosted.mjs";
import { isTestFile } from "./merge-gates/decision-tests.mjs";
import { resolveCitations } from "./merge-gates/port-refs.mjs";

const REF_FORM = "Reference: <app>@<commit-or-tag> <path>[, <path>][; <app>@<ref> <path>]   e.g. Reference: CodexBar@0827f30 Sources/CodexBar/Providers/Codex/CodexUsage.swift";
const PORTED_FORM = "Ported from:\n- <app>@<sha> <their path>:<function> -> <our path>:<function>   e.g. - CodexBar@0827f30 Sources/CodexBar/Providers/Codex/CodexUsage.swift:fetch -> cli/internal/quota/codex.go:fetch";

const ISSUE_FORM = "'Supersedes: D<n> by #<issue>' is the whole line. '#<issue>' counts when it is the issue this PR closes or is part of, or when the body also gives, on another line, the address of the comment that holds the decision: https://github.com/<owner>/<repo>/issues/<issue>#issuecomment-<id>";

// [pattern on the gate's message, exact fix]. First match wins; the gate's message stays the headline.
export const FIXES = [
  [/^Release notes declaration/, releaseNotesFix],
  [/handwritten files.*label large-ok/, "Split the pull request, or add the line 'Why together: <reason, at least 30 characters>' to the body and ask the coordinator to apply the large-ok label. Files that main's .gitattributes marks linguist-generated=true are not counted."],
  [/handwritten files/, "Split the pull request, or add the line 'Why together: <reason, at least 30 characters>' to the body. Files that main's .gitattributes marks linguist-generated=true are not counted."],
  [/no Reference: line/, `Add one line to the body: ${REF_FORM}. Or, if no reference app covers it: Reference: none (<reason of 20+ characters>); in a reader PR that also needs the coordinator's reference-none-ok label.`],
  [/Reference: line malformed entry/, `One entry per app, separated by ';': no parenthesised notes, no trailing words, a path that contains '.' or '/'. Form: ${REF_FORM}. Move prose to its own line.`],
  [/Reference: line none needs a reason in brackets/, "Write Reference: none (<reason>) with the reason inside one pair of brackets."],
  [/Reference: line none needs a reason of at least/, "Make the reason in Reference: none (...) at least 20 characters, and say what you searched."],
  [/Reference: none in a .* PR needs the .* label/, "Cite a reference app instead (Reference: <app>@<sha> <path>), or ask the coordinator to apply the reference-none-ok label."],
  [/PR must follow one of/, "Cite at least one of the listed apps in the Reference: line for that area."],
  [/no Ported from: block/, `Add a block with one line per ported behaviour:\n${PORTED_FORM}`],
  [/Ported from: block is empty/, `Put at least one line under 'Ported from:':\n${PORTED_FORM}`],
  [/Ported from: block has a malformed line/, `Each line must have the path form with function names on both sides (a bare 'app@sha' or free text fails):\n${PORTED_FORM}`],
  [/no Deviations: block/, "Add 'Deviations: none', or one line per deviation with its reason ('... because ...', '... - ...' or 'reason: ...')."],
  [/Deviations: block/, "Each deviation line needs a reason ('... because ...', '... - ...', 'reason: ...'); for no deviations write exactly 'Deviations: none'."],
  [/per-tool reference/, "For each changed reader file add a 'Ported from:' line whose destination (after '->') is that file and whose source is the tool's primary reference app; a shared file needs 'Tool: <tool>/<aspect>'. See reference-map.json tools and docs/readers/integration-standard.md section 3a."],
  [/new adapter:/, "Add the tool's entry to scripts/merge-gates/reference-map.json (tools) first; see docs/readers/integration-standard.md section 3a."],
  [/distinct citations/, "Cite fewer files in Reference: and Ported from:."],
  [/cited reference not found/, "Fix the sha or path of the cited file; it must exist in the app's repository at that sha."],
  [/mac-pin-allowed/, "Ask the coordinator to admit each new ref to the Mac runner group, post a comment starting with MAC-PIN-ALLOWED: <full workflow SHA> for each new ref, and apply the mac-pin-allowed label."],
  [/reference citations not verified/, "The gate could not resolve the citations (GitHub unreachable?). Re-run with --online and a GITHUB_TOKEN."],
  [/Scenarios line must be/, "Write 'Scenarios: none' or spec scenario IDs such as 'Scenarios: G3-12, S1-04' (letters, a dash, two or three digits); a free-text note goes in brackets after an ID."],
  [/D493: .* test removed\/retitled/, `Add 'Supersedes: D<n> by D<m>' (a numbered decision) or 'Supersedes: D<n> by #<issue>' (the issue that holds the new decision) to the body for the removed decision test, or put the test title back. ${ISSUE_FORM}`],
  [/D493: Decisions claims/, "Add a test whose title names the decision (D<n> as a delimited token), or mark it 'D<n> (no-build)' on the Decisions: line."],
];
export const fixFor = (problem) => FIXES.find(([re]) => re.test(problem))?.[1] ?? "See docs/readers/integration-standard.md section 3 and .github/PULL_REQUEST_TEMPLATE.md.";

// Changed files of base...HEAD in the shape the gate reads (filename, previous_filename, status, patch for test and workflow files).
export function changedFiles(base, git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 })) {
  const out = git(["diff", "--name-status", "-M", "-z", `${base}...HEAD`]).split("\0").filter(Boolean);
  const files = [];
  for (let i = 0; i < out.length;) {
    const status = out[i++];
    if (/^[RC]/.test(status)) { files.push({ status: "renamed", previous_filename: out[i], filename: out[i + 1] }); i += 2; }
    else { files.push({ status: status === "A" ? "added" : status === "D" ? "removed" : "modified", filename: out[i++] }); }
  }
  for (const f of files) if (isTestFile(f.filename) || touchesWorkflows(prPaths([f]))) {
    const diff = git(["diff", "-M", `${base}...HEAD`, "--", ...(f.previous_filename ? [f.previous_filename] : []), f.filename]);
    const at = diff.indexOf("\n@@");
    f.patch = at < 0 ? "" : diff.slice(at + 1);
  }
  return files;
}

// The .gitattributes the gate will read: origin/main's, or --base's in a clone without that ref; "" when it has none.
export function trustedAttributes(base, git = (args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })) {
  const has = (ref) => { try { git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]); return true; } catch { return false; } };
  try { return git(["show", `${has("origin/main") ? "origin/main" : base}:.gitattributes`]); } catch { return ""; }
}

// When the open PR of this branch was created, or of this commit: a checkout of a head without its branch has no PR for gh.
// undefined without one, which the size rule takes as new.
function prCreatedAt() {
  const gh = (...args) => { const r = spawnSync("gh", args, { encoding: "utf8", timeout: 15000 }); return r.status === 0 ? r.stdout.trim() : ""; };
  const sha = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim();
  return gh("pr", "view", "--json", "createdAt,state", "-q", 'select(.state == "OPEN").createdAt') ||
    (sha && gh("api", `repos/{owner}/{repo}/commits/${sha}/pulls`, "-q", `[.[] | select(.state == "open" and .head.sha == "${sha}")][0].created_at // empty`)) || undefined;
}

// {errors, pending, advisory: [{problem, fix}], paths}. portRefs: citation key -> ok|missing|error, as resolveCitations returns;
// null leaves every citation unverified (pending), as in the gate.
export function checkBody(body, files, { labels = [], portRefs = null, dataSync = false, items = [], notesMode, isGenerated, createdAt } = {}) {
  const v = bodyVerdict({ body, labels, created_at: createdAt }, files, { portRefs, dataSync, items, notesMode, isGenerated });
  const item = (problem) => ({ problem, fix: fixFor(problem) });
  return { errors: v.fails.map(item), pending: v.pending ? [item(v.pending)] : [], advisory: v.advisory.map(item), paths: prPaths(files) };
}

// Labels of the PR: --label, else PR_LABELS, else the open PR of this branch (gh); [] when none can be read.
export function prLabels(argv, env = process.env, ghLabels = () => {
  const r = spawnSync("gh", ["pr", "view", "--json", "labels", "-q", ".labels[].name"], { encoding: "utf8", timeout: 15000 });
  return r.status === 0 ? r.stdout.split("\n").filter(Boolean) : [];
}) {
  const flagged = argv.flatMap((a, i) => (a === "--label" && argv[i + 1] ? [argv[i + 1]] : []));
  if (flagged.length) return flagged;
  if (env.PR_LABELS !== undefined) return env.PR_LABELS.split(",").map((s) => s.trim()).filter(Boolean);
  return ghLabels();
}

function pinApprovalItems() {
  const gh = (args) => spawnSync("gh", args, { encoding: "utf8", timeout: 15000 });
  const pr = gh(["pr", "view", "--json", "url", "--jq", ".url"]);
  const match = pr.status === 0 && /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/([0-9]+)$/.exec(pr.stdout.trim());
  if (!match) return [];
  const comments = gh(["api", "--paginate", "--slurp", `repos/${match[1]}/issues/${match[2]}/comments`]);
  if (comments.status !== 0) return [];
  try { return feed(JSON.parse(comments.stdout).flat()); } catch { return []; }
}

async function main(argv) {
  const flag = (n) => { const i = argv.indexOf(n); return i < 0 ? null : argv[i + 1] ?? null; };
  const bodyFile = flag("--body-file");
  if (!bodyFile) { console.error("usage: check-pr-body.mjs --body-file <file> [--base origin/main] [--offline] [--label <name>]"); return 2; }
  const base = flag("--base") ?? "origin/main";
  const labels = prLabels(argv);
  const body = readFileSync(bodyFile, "utf8");
  const files = changedFiles(base);
  let portRefs = null;
  if (!argv.includes("--offline") && portTouch(prPaths(files))) {
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    const get = async (url) => {
      const r = await fetch(url, { headers: { accept: "application/vnd.github+json", "user-agent": "modelplan-check-pr-body", ...(token && new URL(url).origin === "https://api.github.com" ? { authorization: `Bearer ${token}` } : {}) } });
      if (!r.ok) throw new Error(`GET ${url}: HTTP ${r.status}`);
      return r.json();
    };
    portRefs = await resolveCitations(portCitations(body), get, process.env.MODELPLAN_CHECK_API ? { api: process.env.MODELPLAN_CHECK_API } : {});
  }
  const options = { labels, portRefs, notesMode: process.env.RELEASE_NOTES_MODE, isGenerated: generatedFiles(trustedAttributes(base)) };
  // The creation time is read only when the size can matter.
  if (sizeProblem({ body, labels }, files, options)) options.createdAt = prCreatedAt();
  let r = checkBody(body, files, options);
  if (!argv.includes("--offline") && labels.includes("mac-pin-allowed") && r.pending.some(({ problem }) => /mac-pin-allowed/.test(problem))) {
    r = checkBody(body, files, { ...options, items: pinApprovalItems() });
  }
  for (const a of r.advisory) console.log(`note (the gate only reports it): ${a.problem}\n     Fix: ${a.fix}`);
  if (r.errors.length) {
    console.error(`PR body check: ${r.errors.length} problem(s); modelplan-gates would fail this body`);
    r.errors.forEach((p, i) => console.error(`  ${i + 1}. ${p.problem}\n     Fix: ${p.fix}`));
    return 1;
  }
  if (r.pending.length) {
    console.error(`PR body check: UNVERIFIED; nothing fails, but modelplan-gates would hold this PR pending: ${r.pending[0].problem}`);
    console.error(`     Fix: ${r.pending[0].fix}`);
    return 3;
  }
  console.log(`PR body check: ok (${files.length} changed file(s) vs ${base}; same rules and inputs as modelplan-gates)`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
