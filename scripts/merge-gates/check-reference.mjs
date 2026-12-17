// SPDX-License-Identifier: MIT
// Local version of the merge gate's reference rule (D239, D507), same logic as rules.mjs, to run before pushing:
//   node scripts/merge-gates/check-reference.mjs --diff origin/main --body <file with the PR body> [--online] [--label reference-none-ok]
// Exit 0: the diff touches no mapped area, or the body declares an allowed reference (and, in a port-gated area, the
// Ported from: and Deviations: blocks). Exit 1: it says what is missing. --online also resolves each cited <app>@<sha> <path>
// through the GitHub contents API (GITHUB_TOKEN optional); without it the citations are only checked for form.
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { portCitations, portProblem, portTouch, referenceGroups, referenceProblem } from "./rules.mjs";
import { resolveCitations } from "./port-refs.mjs";

const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i < 0 ? null : argv[i + 1] ?? null; };
const base = flag("--diff");
const bodyFile = flag("--body");
const online = argv.includes("--online");
const labels = argv.flatMap((a, i) => (a === "--label" && argv[i + 1] ? [argv[i + 1]] : []));
if (!base) { console.error("usage: check-reference.mjs --diff <base> [--body <file>] [--online] [--label <name>]"); process.exit(2); }

const out = execFileSync("git", ["diff", "--name-status", "-M", "-z", `${base}...HEAD`], { encoding: "utf8" }).split("\0").filter(Boolean);
const paths = [];
for (let i = 0; i < out.length;) {
  const status = out[i++];
  const n = /^[RC]/.test(status) ? 2 : 1;
  paths.push(...out.slice(i, i + n));  // renamed-from paths count, like the gate
  i += n;
}
const body = bodyFile ? readFileSync(bodyFile, "utf8") : "";
const pr = { body, labels };
const groups = referenceGroups(paths).map((g) => g.name);
let refs = null;
if (online && portTouch(paths)) {
  const token = process.env.GITHUB_TOKEN;
  const get = async (url) => {
    const r = await fetch(url, { headers: { accept: "application/vnd.github+json", "user-agent": "modelplan-check-reference", ...(token ? { authorization: `Bearer ${token}` } : {}) } });
    if (!r.ok) throw new Error(`GET ${url}: HTTP ${r.status}`);
    return r.json();
  };
  refs = await resolveCitations(portCitations(body), get);
}
const port = portTouch(paths) ? portProblem(pr, paths, refs ?? new Proxy({}, { get: () => "ok" })) : null;
const problem = portTouch(paths) ? (port?.fail ?? port?.pending ?? null) : referenceProblem(pr, paths);
if (problem) { console.error(`Reference check: ${problem}`); process.exit(1); }
const note = portTouch(paths) && !online && portCitations(body).length ? "; citations not resolved (add --online)" : "";
console.log(groups.length ? `Reference check: ok (${groups.join(", ")})${note}` : "Reference check: no mapped area touched");
