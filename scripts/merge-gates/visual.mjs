// SPDX-License-Identifier: MIT
// The `Visual-change:` line of a PR body and the paths whose change can move a cockpit pixel. preflight requires the line
// when such a path changes, and auto-merge keeps such a PR for a person (scripts/auto-merge/trial.mjs).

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

// U11 cockpit web's pull_request/queue path list (VISUAL_PATHS in .github/workflows/u11-cockpit.yml; a test keeps the two
// equal).
export const VISUAL_PATHS = "^(desktop/cockpit/|desktop/tests/cockpit/|desktop/official-visuals/|desktop/third-party/fonts/|schema/app-cli/|source-policy\\.json$|scripts/check-source-policy\\.mjs$|scripts/check-visual-pack\\.mjs$|\\.github/workflows/u11-cockpit\\.yml$)";
const VISUAL_PATHS_RE = new RegExp(VISUAL_PATHS);
export const visualPathsChanged = (paths) => !Array.isArray(paths) || paths.some((p) => VISUAL_PATHS_RE.test(p));
