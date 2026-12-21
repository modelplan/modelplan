// SPDX-License-Identifier: MIT
// Catch direct live-state reads in unit tests. URLs, queue names, and refs in
// assertions or mock responses are legitimate fixture data.
const rules = [
  {
    message: "GitHub CLI invocation",
    pattern: /\b(?:execFile(?:Sync)?|spawn(?:Sync)?|exec(?:Sync)?|Command(?:Context)?|run|check_output|Popen)\s*\(\s*(?:\[\s*)?["'`]gh(?:["'`]|\s+(?:api|pr|run|repo)\b)/g,
  },
  {
    message: "GitHub HTTP request",
    pattern: /\b(?:fetch|requests\.get|requests\.post|urlopen|http\.Get|https\.get)\s*\(\s*["'`]https?:\/\/(?:(?:api\.|www\.)?github\.com|raw\.githubusercontent\.com)\b/g,
  },
  {
    message: "remote Git command",
    pattern: /\b(?:execFile(?:Sync)?|spawn(?:Sync)?|exec(?:Sync)?|Command)\s*\(\s*["'`]git(?:\s+(?:fetch|ls-remote)\b|["'`]\s*,\s*\[?\s*["'](?:fetch|ls-remote)["'])/g,
  },
  {
    message: "read of a moving Git ref",
    pattern: /\b(?:execFile(?:Sync)?|spawn(?:Sync)?|exec(?:Sync)?|Command)\s*\(\s*["'`]git["'`]\s*,\s*\[?\s*["'](?:show|merge-base|rev-parse|log|diff|branch)["'][^\];]*?(?:origin\/[\w./-]+|refs\/remotes\/origin\/|gh-readonly-queue\/)/g,
  },
];

export function liveStateViolations(file, source) {
  const violations = [];
  for (const { pattern, message } of rules) {
    for (const match of source.matchAll(pattern)) {
      const line = source.slice(0, match.index).split("\n").length;
      // This is a checkout integration guard for changes to the pinned
      // reusable workflow. Its explicit comparison with the PR base is the
      // policy being tested, so retain that existing guard.
      if (file === "scripts/tests/workflow-policy.test.mjs" &&
          message === "read of a moving Git ref" &&
          source.split("\n")[line - 1].includes('["diff", "--quiet", "origin/main", "--", ".github/workflows/trusted-mac.yml"]')) continue;
      violations.push(`${file}:${line}: ${message}; use a fixture`);
    }
  }
  return violations;
}
