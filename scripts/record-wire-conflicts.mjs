// SPDX-License-Identifier: MIT
// Run immediately after a failed merge/refresh, before resolving the index.
import { appendFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { git, isAncestor, mergeBase } from "./merge-gates/git.mjs";

const generated = /^(schema\/app-cli\/(captures\/[^/]+|app-server\.json|child-environment\.json|provider-descriptors\.json)|clients\/swift\/ModelPlanWire\/(Sources\/ModelPlanWire\/(Generated(?:Providers)?|OfflineSurfaces)\.swift|Tests\/ModelPlanWireTests\/CaptureTypes\.swift)|cli\/internal\/providerdesc\/generated\.go|desktop\/cockpit\/generated\/(wire|providers)\.ts)$/;
const paths = (cwd, args) => git(cwd, args).split("\0").filter(Boolean);

export function recordConflicts(cwd, parentRef) {
  const conflicts = paths(cwd, ["diff", "--name-only", "--diff-filter=U", "-z"]);
  if (!conflicts.length) throw new Error("No unresolved conflict paths; record before resolution");
  const head = git(cwd, ["rev-parse", "HEAD"]).trim();
  const main = git(cwd, ["rev-parse", "origin/main"]).trim();
  const mergeHead = git(cwd, ["rev-parse", "--verify", "MERGE_HEAD"], { allowFail: true })?.trim() ?? null;
  let stack = null;
  let inherited = [];
  if (parentRef) {
    stack = git(cwd, ["rev-parse", "--verify", `${parentRef}^{commit}`]).trim();
    if (!isAncestor(cwd, stack, head)) throw new Error("Stack parent must be an ancestor of HEAD");
    const base = mergeBase(cwd, main, stack);
    if (!base) throw new Error("Stack parent has no merge base with main");
    const stackPaths = new Set(paths(cwd, ["diff", "--name-only", "--no-renames", "-z", base, stack]));
    const ownPaths = new Set(paths(cwd, ["diff", "--name-only", "--no-renames", "-z", stack, head]));
    inherited = conflicts.filter(path => stackPaths.has(path) && !ownPaths.has(path));
  }
  const wirePaths = conflicts.filter(path => generated.test(path) && !path.endsWith("/rows-subscribe-busy.json"));
  const category = !wirePaths.length ? null
    : inherited.length === conflicts.length ? "inherited stack overlap"
    : wirePaths.length === conflicts.length ? "generated-only" : "source-plus-generated";
  const record = { at: new Date().toISOString(), head, main, mergeHead, stack, category, conflicts, inherited };
  const common = git(cwd, ["rev-parse", "--git-common-dir"]).trim();
  appendFileSync(resolve(cwd, common, "wire-conflicts.jsonl"), JSON.stringify(record) + "\n");
  return record;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  console.log(JSON.stringify(recordConflicts(process.cwd(), process.argv[2])));
}
