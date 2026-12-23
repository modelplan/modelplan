// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

export const touchesProducerScope = (paths) =>
  paths.some((path) => /^(?:\.github\/workflows|scripts\/(?:ci-ok|ci-pool|merge-gates))\//.test(path));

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
