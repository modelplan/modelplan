#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #3052: a pull request may not change the approved target together with the product code that is measured against it.
// The `checks` job of repo-checks.yml runs the base branch's copy of this file on the merge commit of a pull request:
//   node approved-target.mjs        (HEAD^1 is the base, HEAD the base merged with the pull request)
// It stands alone (Node built-ins only), because the workflow takes this one file from the base.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const STATE_TABLE = /^desktop\/tests\/shared\/states\/[^/]+\.json$/;

// The approved target, in one place (docs/design-reference.md).
export const TARGET_FILES = Object.freeze([
  STATE_TABLE, // words, states, actions, movement
  /^desktop\/official-visuals\/cockpit-baselines\/.+\.png$/, // approved pictures of the pages that are switched
  /^docs\/adr\//, // architecture
  /^docs\/design-reference\.md$/, // where each fact lives
]);
// Product code is what ships or drives the build of the app in cli/, clients/ and desktop/. What only tests, lists or
// describes is not product code, so it may travel with a target.
const PRODUCT = /^(cli|clients|desktop)\//;
const NOT_SHIPPED = [
  /^(clients|desktop)\/(?:[^/]+\/)*(?:[A-Za-z]*Tests|tests)\//, // test directories
  /^cli\/(?:.*_test\.go$|(?:[^/]+\/)*testdata\/)/,
  /^desktop\/native\/tools\/ci\//, // test lists (partition, GUI map, captures) and the tools and harnesses that read them
  /^desktop\/official-visuals\/cockpit-baselines\/README\.md$/, // describes the approved pictures
];
// Folder descriptions and agent instructions, except where the folder's files are packed into the app. Other Markdown
// stays product code: release notes, notices, licences and source records ship.
const DESCRIPTION = /(^|\/)(README|AGENTS|CLAUDE)\.md$/;
const PACKED = /^desktop\/(third-party|official-visuals)\/|(^|\/)Resources\//;

export const isTarget = (path) => TARGET_FILES.some((pattern) => pattern.test(path));
export const isProduct = (path) => PRODUCT.test(path) && !isTarget(path) && !NOT_SHIPPED.some((pattern) => pattern.test(path))
  && !(DESCRIPTION.test(path) && !PACKED.test(path));

// The one change to a target that may travel with product code: rows of a state table lose their `code_differs` mark and
// nothing else changes. No row is added, removed, moved or reworded, and at least one mark goes.
export function onlyMarksRemoved(before, after) {
  let was, now;
  try { [was, now] = [JSON.parse(before), JSON.parse(after)]; } catch { return false; }
  if (!Array.isArray(was) || !Array.isArray(now) || was.length !== now.length) return false;
  let removed = 0;
  const allowed = was.every((row, i) => {
    if (isDeepStrictEqual(row, now[i])) return true;
    if (!row || typeof row !== "object" || !Object.hasOwn(row, "code_differs")) return false;
    const { code_differs: _mark, ...rest } = row;
    removed += 1;
    return isDeepStrictEqual(rest, now[i]);
  });
  return allowed && removed > 0;
}

// changes: [{status, path}] of `git diff --no-renames --name-status`, so a rename counts as a deletion and an addition.
// read(side, path): the text of a modified file, side "base" or "head".
export function judge(changes, read) {
  const product = changes.filter(({ path }) => isProduct(path)).map(({ path }) => path);
  const targets = changes.filter(({ status, path }) => isTarget(path)
    && !(status === "M" && STATE_TABLE.test(path) && onlyMarksRemoved(read("base", path), read("head", path))))
    .map(({ path }) => path);
  return { product, targets, ok: product.length === 0 || targets.length === 0 };
}

export function judgeCommits(base, head, cwd = process.cwd()) {
  const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const fields = git("diff", "--no-renames", "--name-status", "-z", base, head).split("\0");
  const changes = [];
  for (let i = 0; i + 1 < fields.length; i += 2) changes.push({ status: fields[i], path: fields[i + 1] });
  const commit = { base, head };
  return judge(changes, (side, path) => git("cat-file", "blob", `${commit[side]}:${path}`));
}

function main() {
  const { product, targets, ok } = judgeCommits("HEAD^1", "HEAD");
  if (ok) {
    console.log(`Approved target: ${targets.length} target file(s), ${product.length} product file(s); they do not travel together.`);
    return;
  }
  // %, CR and LF would end or alter a workflow command; a path may hold any of them.
  const shown = (paths) => paths.map((path) => JSON.stringify(path).replaceAll("%", "%25")).join(", ");
  console.log(`::error title=approved target (#3052)::This pull request changes the approved target (${shown(targets)}) together with product code (${shown(product)}).`);
  console.log("Put the target change in its own pull request and name its decision issue in the body. Only one target change may travel with product code: a state table row loses its `code_differs` mark and nothing else of the table changes.");
  process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
