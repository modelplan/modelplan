// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import results from "./results.json" with { type: "json" };

// The files that can write a merge group's job results or its scope record: ci.yml, the workflows it calls and scripts/ci-ok.
// A change of one of them runs every Linux family, so a wrong scope cannot hide a missing check. The merge gate itself, the
// runner choice and all other workflows cannot: the gate runs from main. queue-scope.test.mjs compares this list with ci.yml.
export const PRODUCER_WORKFLOWS = Object.freeze([...Object.keys(results), ...["dock-host-port", "mac-tail", "macos-distribution",
  "official-dock", "u11-native", "u14-macos", "u7-credential-agent", "u7-helper-producer", "verification-pointer-helper"]
  .map((name) => `.github/workflows/${name}.yml`)]);
export const touchesProducerScope = (paths) =>
  paths.some((path) => path.startsWith("scripts/ci-ok/") || PRODUCER_WORKFLOWS.includes(path));

export function fullQueueCI() {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  // The event base can be an earlier queue entry. Use the first parent on main,
  // matching the trusted evaluator's cumulative queue diff.
  const firstQueued = git("rev-list", "--first-parent", "HEAD", "--not", "origin/main").trim().split("\n").at(-1);
  if (!firstQueued) return false;
  const paths = git("diff", "--no-renames", "--name-only", "-z", `${firstQueued}^1`, "HEAD");
  return touchesProducerScope(paths.split("\0"));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  console.log(process.env.EVENT === "merge_group" && fullQueueCI());
}
