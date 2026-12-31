// SPDX-License-Identifier: MIT
// #2312: the one scope decision of a merge group. ci.yml's shared-queue-scope job runs this on the exact group commit and
// hands each output to the workflow family that ci.yml calls. #3876: every required Linux family runs on every group.
// Only the visual comparison and Mac decisions still need the family workflows' path lists.
//
// Fail closed: another commit than the event's group, an unreadable diff, a missing or repeated path list and a failed
// match all exit non-zero. No output is written then, so no family starts and no decision is recorded.
//
//   env EVENT, GROUP_SHA (merge_group.head_sha), BASE (merge_group.base_sha), GITHUB_SHA, QUEUE_MAC_MODE, GITHUB_OUTPUT
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fullQueueCI } from "./producer-scope.mjs";
import { macInputs } from "./mac-inputs.mjs";
import results from "./results.json" with { type: "json" };

const SHA = /^[0-9a-f]{40}$/;
// Families with macOS jobs only: their own paths decide.
const MAC = ["dock-host-port", "official-dock", "u11-native", "u14-macos", "u7-credential-agent",
  "u7-helper-producer", "verification-pointer-helper"];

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

export function quotaLockChanged(paths) {
  return matches("^(cli/go\\.(mod|sum)$|cli/internal/(quota|consent|history|speed|appserver)/|\\.github/workflows/ci\\.yml$|scripts/ci-ok/queue-scope\\.mjs$)", paths);
}

export function queueScope({ base, mode = "" }) {
  const workflow = (family) => readFileSync(`.github/workflows/${family}.yml`, "utf8");
  const changed = (from, ...only) => git("diff", "--no-renames", "--name-only", "-z", from, "HEAD", "--", ...only);
  const own = changed(base);
  const ownMac = macInputs(own);
  const full = fullQueueCI();
  const list = (family, key = "QUEUE_PATHS") => pathList(workflow(family), key, family);
  const out = {};
  out["quota-lock-run"] = quotaLockChanged(own);
  for (const path of Object.keys(results)) {
    const family = path.slice(".github/workflows/".length, -".yml".length);
    out[`${family}-run`] = true;
  }
  for (const family of MAC) out[`${family}-run`] = matches(list(family), ownMac);
  // neutral-build discovers the distribution tests on macOS, including Darwin-only assertions.
  out["macos-distribution-run"] = matches(list("macos-distribution"), own);
  // The visual job has its own list, exactly the gate's (scripts/merge-gates/visual.mjs VISUAL_PATHS).
  out["u11-cockpit-visual"] = matches(list("u11-cockpit", "VISUAL_PATHS"), own) || full;

  const desktop = list("desktop");
  const ownDesktop = matches(desktop, ownMac);
  // The required smoke follows this candidate's own diff in both modes.
  out["desktop-smoke_mac"] = matches(list("desktop", "MAC_PATHS"), macInputs(changed(base, ":(exclude,glob)**/*.md")));
  // D587: train mode takes the full macOS and GUI legs off the group. Otherwise they follow the whole group window (D547).
  const train = mode.toLowerCase() === "train";
  const mac = !train && (ownDesktop || matches(desktop, macInputs(changed(git("merge-base", "HEAD", "origin/main").trim()))));
  out["desktop-train"] = train;
  out["desktop-gui"] = mac;
  out["desktop-hosted"] = mac;
  // native-headless is not repeated when the group commit has the tested tree of a PR head that contains the base.
  out["desktop-headless"] = mac && !testedTree(base);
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
  if (EVENT !== "merge_group") throw new Error(`unexpected event '${EVENT ?? ""}'`);
  if (![GROUP_SHA, BASE].every((sha) => SHA.test(sha ?? ""))) throw new Error("the event names no exact group commit and base");
  if (GROUP_SHA !== GITHUB_SHA || git("rev-parse", "HEAD").trim() !== GROUP_SHA) throw new Error("the checkout is not the event's group commit");
  const out = queueScope({ base: BASE, mode: env.QUEUE_MAC_MODE });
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
