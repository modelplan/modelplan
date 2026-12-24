// SPDX-License-Identifier: MIT
// #2312: the one scope decision of a merge group. ci.yml's shared-queue-scope job runs this on the exact group commit and
// hands each output to the workflow family that ci.yml calls. The path lists stay in the family workflows, which also apply
// them to pull requests, so there is no second copy that could drift.
//
// Fail closed: another commit than the event's group, an unreadable diff, a missing or repeated path list and a failed
// match all exit non-zero. No output is written then, so no family starts and no decision is recorded.
//
//   env EVENT, GROUP_SHA (merge_group.head_sha), BASE (merge_group.base_sha), GITHUB_SHA, QUEUE_MAC_MODE, GITHUB_OUTPUT
//
// #3034, preparation: EVENT=pull_request with PR_HEAD (pull_request.head.sha) and DRAFT decides a pull request the same way, for
// the draft workflow checks.yml. No live workflow asks for that yet.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fullQueueCI } from "./producer-scope.mjs";

const SHA = /^[0-9a-f]{40}$/;
// Linux families: a producer change (producer-scope.mjs) runs them whatever the paths say.
const LINUX = ["official-visuals", "transport-fuzz", "u10-candidate", "u11-cockpit", "u11a-aggregate", "u14-engine-drive",
  "u14-harness", "u4-swift-wire", "u4b-engine-client", "u6-engine-store-core"];
// Families with macOS jobs only: their own paths decide.
const MAC = ["dock-host-port", "macos-distribution", "official-dock", "u11-native", "u14-macos", "u7-credential-agent",
  "u7-helper-producer", "verification-pointer-helper"];
// Families whose pull-request scope leaves Markdown files out (scripts/tests/ci-ok.test.mjs keeps this equal to the workflows).
export const NO_MARKDOWN = Object.freeze(["desktop", "u10-candidate", "u14-engine-drive", "u4-swift-wire", "u4b-engine-client", "u6-engine-store-core"]);

const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// The single `KEY: ^(...)` line of a workflow.
export function pathList(text, key, name = "workflow") {
  const found = [...text.matchAll(new RegExp(`^ +${key}: (\\^\\(.+\\))$`, "gm"))];
  if (found.length !== 1) throw new Error(`${name}: expected one ${key} list, found ${found.length}`);
  return found[0][1];
}

// grep as in the family workflows: 0 is a match, 1 is none, anything else is an error.
export function matches(pattern, paths) {
  const { status, error } = spawnSync("grep", ["-qzE", pattern], { input: paths });
  // grep -q can close its input on the first match (EPIPE) and still exit 0.
  if (status !== 0 && status !== 1) throw new Error(`path match failed (grep ${status ?? error?.code})`);
  return status === 0;
}

export function queueScope({ base, mode = "" }) {
  const workflow = (family) => readFileSync(`.github/workflows/${family}.yml`, "utf8");
  const changed = (from, ...only) => git("diff", "--no-renames", "--name-only", "-z", from, "HEAD", "--", ...only);
  const own = changed(base);
  const full = fullQueueCI();
  const list = (family, key = "QUEUE_PATHS") => pathList(workflow(family), key, family);
  const out = { "ci-run": true, "repo-checks-run": true };
  for (const family of LINUX) out[`${family}-run`] = matches(list(family), own) || full;
  for (const family of MAC) out[`${family}-run`] = matches(list(family), own);
  // The visual job has its own list, exactly the gate's (scripts/merge-gates/visual.mjs VISUAL_PATHS).
  out["u11-cockpit-visual"] = matches(list("u11-cockpit", "VISUAL_PATHS"), own) || full;

  const desktop = list("desktop");
  const ownDesktop = matches(desktop, own);
  out["desktop-run"] = ownDesktop || full;
  // The required smoke follows this candidate's own diff in both modes.
  out["desktop-smoke_mac"] = matches(list("desktop", "MAC_PATHS"), changed(base, ":(exclude,glob)**/*.md"));
  // D587: train mode takes the full macOS and GUI legs off the group. Otherwise they follow the whole group window (D547).
  const train = mode.toLowerCase() === "train";
  const mac = !train && (ownDesktop || matches(desktop, changed(git("merge-base", "HEAD", "origin/main").trim())));
  out["desktop-train"] = train;
  out["desktop-gui"] = mac;
  out["desktop-hosted"] = mac;
  // native-headless is not repeated when the group commit has the tested tree of a PR head that contains the base.
  out["desktop-headless"] = mac && !testedTree(base);
  return out;
}

// A pull request's own change, by the same lists the families apply to it: no producer rule and no Mac or smoke leg, which are
// merge-group decisions. A draft defers every family.
export function pullScope({ draft }) {
  const workflow = (family) => readFileSync(`.github/workflows/${family}.yml`, "utf8");
  const changed = (...only) => git("diff", "--no-renames", "--name-only", "-z", "HEAD^1", "HEAD", "--", ...only);
  const own = changed();
  const hit = (family, key = "QUEUE_PATHS", paths = own) => matches(pathList(workflow(family), key, family), paths) && !draft;
  const out = { "ci-run": true, "repo-checks-run": true };
  const code = changed(":(exclude,glob)**/*.md");
  for (const family of [...LINUX, "desktop"]) out[`${family}-run`] = hit(family, "QUEUE_PATHS", NO_MARKDOWN.includes(family) ? code : own);
  out["u11-cockpit-visual"] = hit("u11-cockpit", "VISUAL_PATHS");
  return out;
}

function testedTree(base) {
  const [first, second, ...more] = git("rev-list", "--parents", "-n", "1", "HEAD").trim().split(" ").slice(1);
  if (first !== base || !second || more.length) return false;
  const { status } = spawnSync("git", ["merge-base", "--is-ancestor", base, second]);
  if (status !== 0 && status !== 1) throw new Error(`cannot compare ${second} with the queue base`);
  return status === 0 && git("rev-parse", "HEAD^{tree}") === git("rev-parse", `${second}^{tree}`);
}

function main(env) {
  const { EVENT, GROUP_SHA, BASE, GITHUB_SHA } = env;
  if (EVENT === "pull_request" && env.PR_HEAD) return record(pullDecision(env), env);
  if (EVENT !== "merge_group") throw new Error(`unexpected event '${EVENT ?? ""}'`);
  if (![GROUP_SHA, BASE].every((sha) => SHA.test(sha ?? ""))) throw new Error("the event names no exact group commit and base");
  if (GROUP_SHA !== GITHUB_SHA || git("rev-parse", "HEAD").trim() !== GROUP_SHA) throw new Error("the checkout is not the event's group commit");
  record(queueScope({ base: BASE, mode: env.QUEUE_MAC_MODE }), env);
}

function pullDecision({ PR_HEAD, DRAFT, GITHUB_SHA }) {
  if (!SHA.test(PR_HEAD) || !["true", "false"].includes(DRAFT)) throw new Error("the event names no exact head and draft state");
  const [commit, ...parents] = git("rev-list", "--parents", "-n", "1", "HEAD").trim().split(" ");
  if (commit !== GITHUB_SHA || parents.length !== 2 || parents[1] !== PR_HEAD) throw new Error("the checkout is not the merge of the event's head");
  return pullScope({ draft: DRAFT === "true" });
}

function record(out, env) {
  // All cockpit shards use the same trusted main commit even if main advances while jobs are starting.
  const frozen = git("rev-parse", "--verify", "refs/remotes/origin/main^{commit}").trim();
  const lines = [...Object.entries(out).map(([key, value]) => `${key}=${value}`), `u11-cockpit-rocket_frozen_base=${frozen}`];
  console.log(lines.join("\n"));
  appendFileSync(env.GITHUB_OUTPUT, lines.join("\n") + "\n");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try { main(process.env); }
  catch (e) { console.log(`::error title=shared queue scope::${String(e.message).replace(/[\r\n]+/g, " ")}`); process.exitCode = 1; }
}
