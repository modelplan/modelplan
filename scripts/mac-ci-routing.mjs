// SPDX-License-Identifier: MIT
// D512: helpers for scripts/mac-ci-routing.json. `node scripts/mac-ci-routing.mjs --write` refreshes the snapshots
// after a deliberate routing change (review it: that is the routing decision).
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
export const read = (p) => readFileSync(new URL(p, root), "utf8");

export function jobLines(workflow, job) {
  const lines = read(".github/workflows/" + workflow).split("\n");
  const start = lines.findIndex((l) => l === "  " + job + ":");
  if (start === -1) throw new Error(workflow + ": job " + job + " not found");
  const end = lines.findIndex((l, i) => i > start && (/^  [A-Za-z][\w-]*:\s*$/.test(l) || /^[A-Za-z_"'-]+:/.test(l)));
  return lines.slice(start, end === -1 ? lines.length : end);
}

// The lines that decide where a job runs: its if:, runs-on, task, os and matrix os entries.
export function snapshot(workflow, job) {
  const keep = jobLines(workflow, job).filter((l) => !/^\s*#/.test(l)).filter((l) => /^\s*(if|runs-on|task|os):|^\s+- (macos|ubuntu)-/.test(l));
  return createHash("sha256").update(keep.join("\n")).digest("hex").slice(0, 16);
}

if (process.argv[2] === "--write") {
  const path = new URL("scripts/mac-ci-routing.json", root);
  const data = JSON.parse(readFileSync(path, "utf8"));
  for (const e of data.jobs) if (e.route === "self-hosted") e.snapshot = snapshot(e.workflow, e.job);
  writeFileSync(path, JSON.stringify(data, null, 2) + "\n");
}
