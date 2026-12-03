// SPDX-License-Identifier: MIT
// Local check of a PR body against the files the PR changes, with the SAME rule code the merge gate runs
// (rules.mjs bodyVerdict, which evaluatePr calls too), so the verdicts cannot differ. Every problem comes with the exact fix.
//   node scripts/check-pr-body.mjs --body-file <file> [--base origin/main] [--online] [--label reference-none-ok]
// Exit 0: the gate would not fail or hold the body. Exit 1: problems printed. Exit 2: usage. --online also resolves each cited
// <app>@<sha> <path> through the GitHub contents API (GITHUB_TOKEN optional); without it the citations are checked for form only.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { bodyVerdict, portCitations, portTouch, prPaths } from "./merge-gates/rules.mjs";
import { isTestFile } from "./merge-gates/decision-tests.mjs";
import { resolveCitations } from "./merge-gates/port-refs.mjs";

const REF_FORM = "Reference: <app>@<commit-or-tag> <path>[, <path>][; <app>@<ref> <path>]   e.g. Reference: CodexBar@0827f30 Sources/CodexBar/Providers/Codex/CodexUsage.swift";
const PORTED_FORM = "Ported from:\n- <app>@<sha> <their path>:<function> -> <our path>:<function>   e.g. - CodexBar@0827f30 Sources/CodexBar/Providers/Codex/CodexUsage.swift:fetch -> cli/internal/quota/codex.go:fetch";

// [pattern on the gate's message, exact fix]. First match wins; the gate's message stays the headline.
export const FIXES = [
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
  [/reference citations not verified/, "The gate could not resolve the citations (GitHub unreachable?). Re-run with --online and a GITHUB_TOKEN."],
  [/D493: .* test removed\/retitled/, "Add 'Supersedes: D<n> by D<m>' to the body for the removed decision test, or put the test title back."],
  [/D493: Decisions claims/, "Add a test whose title names the decision (D<n> as a delimited token), or mark it 'D<n> (no-build)' on the Decisions: line."],
];
export const fixFor = (problem) => FIXES.find(([re]) => re.test(problem))?.[1] ?? "See docs/readers/integration-standard.md section 3 and .github/PULL_REQUEST_TEMPLATE.md.";

// Changed files of base...HEAD in the shape the gate reads (filename, previous_filename, status, patch for test files).
export function changedFiles(base, git = (args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 })) {
  const out = git(["diff", "--name-status", "-M", "-z", `${base}...HEAD`]).split("\0").filter(Boolean);
  const files = [];
  for (let i = 0; i < out.length;) {
    const status = out[i++];
    if (/^[RC]/.test(status)) { files.push({ status: "renamed", previous_filename: out[i], filename: out[i + 1] }); i += 2; }
    else { files.push({ status: status === "A" ? "added" : status === "D" ? "removed" : "modified", filename: out[i++] }); }
  }
  for (const f of files) if (isTestFile(f.filename)) {
    const diff = git(["diff", "-M", `${base}...HEAD`, "--", ...(f.previous_filename ? [f.previous_filename] : []), f.filename]);
    const at = diff.indexOf("\n@@");
    f.patch = at < 0 ? "" : diff.slice(at + 1);
  }
  return files;
}

// {errors: [{problem, fix}], pending: [{problem, fix}], advisory: [string], paths}
export function checkBody(body, files, { labels = [], portRefs = null } = {}) {
  const pr = { body, labels };
  const v = bodyVerdict(pr, files, { portRefs: portRefs ?? new Proxy({}, { get: () => "ok" }), decisionTests: true });
  const item = (problem) => ({ problem, fix: fixFor(problem) });
  return { errors: v.fail ? [item(v.fail)] : [], pending: v.pending ? [item(v.pending)] : [], advisory: v.advisory, paths: prPaths(files) };
}

async function main(argv) {
  const flag = (n) => { const i = argv.indexOf(n); return i < 0 ? null : argv[i + 1] ?? null; };
  const bodyFile = flag("--body-file");
  if (!bodyFile) { console.error("usage: check-pr-body.mjs --body-file <file> [--base origin/main] [--online] [--label <name>]"); return 2; }
  const base = flag("--base") ?? "origin/main";
  const labels = argv.flatMap((a, i) => (a === "--label" && argv[i + 1] ? [argv[i + 1]] : []));
  const body = readFileSync(bodyFile, "utf8");
  const files = changedFiles(base);
  let portRefs = null;
  if (argv.includes("--online") && portTouch(prPaths(files))) {
    const token = process.env.GITHUB_TOKEN;
    const get = async (url) => {
      const r = await fetch(url, { headers: { accept: "application/vnd.github+json", "user-agent": "modelplan-check-pr-body", ...(token ? { authorization: `Bearer ${token}` } : {}) } });
      if (!r.ok) throw new Error(`GET ${url}: HTTP ${r.status}`);
    };
    portRefs = await resolveCitations(portCitations(body), get);
  }
  const r = checkBody(body, files, { labels, portRefs });
  const problems = [...r.errors, ...r.pending];
  for (const a of r.advisory) console.log(`note (the gate only reports it): ${a}`);
  if (!problems.length) { console.log(`PR body check: ok (${files.length} changed file(s) vs ${base}; same rules as modelplan-gates)`); return 0; }
  console.error(`PR body check: ${problems.length} problem(s); modelplan-gates would not pass this body`);
  problems.forEach((p, i) => console.error(`  ${i + 1}. ${p.problem}\n     Fix: ${p.fix}`));
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
