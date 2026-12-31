// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { client } from "../merge-gates/github.mjs";
import { onHostedMac } from "../merge-gates/hosted.mjs";
import { main as busy } from "./busy.mjs";
import { buildCheck, gitTools, readGreen, runnerOk, verify } from "./train.mjs";

const shaPattern = /^[a-f0-9]{40}$/;
const versionPattern = /^\d+\.\d+\.\d+-beta\.\d+$/;
const proofPattern = /^([1-9]\d*)-([1-9]\d*)\.([1-9]\d*)-([1-9]\d*)\.([1-9]\d*)-([1-9]\d*)$/;
const ownerTitle = /^Owner test ([a-f0-9]{40}) (\d+\.\d+\.\d+-beta\.\d+) ([\d.-]+)$/;
const appPaths = ["desktop/", "cli/", "clients/swift/", "schema/app-cli/", "codex/cli-pin.json"];
const hour = 3600000;
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const runPath = id => "/actions/runs/" + id;
const passed = item => item?.status === "completed" && item.conclusion === "success";
const pathOf = run => run.path?.split("@")[0];
const attempt = run => run.id + "-" + run.run_attempt;
const trainAttempt = result => result.train.train.run + "-" + result.train.train.attempt;

function jobPassed(run, jobs, name, step) {
  const found = jobs.filter(job => job.name === name);
  const job = found[0];
  return found.length === 1 && passed(job) && job.run_id === run.id && job.run_attempt === run.run_attempt &&
    job.head_sha === run.head_sha && onHostedMac(job) && !!job.runner_name &&
    (name === "sign" || runnerOk(job, "hosted-gui")) &&
    job.steps?.filter(s => s.name === step && passed(s)).length === 1;
}

export async function performance(gh, sha, id) {
  if (!/^[1-9]\d*$/.test(id)) return null;
  const run = await gh.get(runPath(id));
  if (String(run.id) !== String(id) || !passed(run) || run.head_sha !== sha || !Number.isSafeInteger(run.run_attempt)) return null;
  if (pathOf(run) !== ".github/workflows/desktop.yml" || run.head_branch !== "green" ||
    run.event !== "workflow_dispatch" || run.display_title !== "Desktop performance " + sha) return null;
  const jobs = await gh.runJobs(run);
  const step = "Measure the cockpit (cold start, attached and detached open/close, idle CPU)";
  return jobPassed(run, jobs, "perf", step) ? attempt(run) : null;
}

export async function proofFor(gh, sha, walkId, perfId, git = gitTools()) {
  const result = await buildCheck({ gh, git, sha, walkthroughRun: walkId });
  if (!result.ok || String(result.walkthrough.id) !== String(walkId)) return null;
  const train = trainAttempt(result);
  const perf = await performance(gh, sha, perfId);
  if (!perf) return null;
  const proof = [train, result.walkthrough.id + "-" + result.walkthrough.attempt, perf].join(".");
  return proofPattern.test(proof) ? proof : null;
}

// Each check can survive a failed delivery or a failed sibling. Titles only locate runs.
export async function reusableChecks(gh, sha, git = gitTools()) {
  const list = async (file, query, title) => {
    const { workflow_runs: runs } = await gh.get("/actions/workflows/" + file + ".yml/runs?" + query + "&per_page=100");
    return runs.filter(r => passed(r) && r.display_title === title + sha && Number.isSafeInteger(r.id) && r.id > 0);
  };
  const [walks, measurements] = await Promise.all([
    list("test-build-walkthrough", "branch=main", "Test build walkthrough "),
    list("desktop", "branch=green&head_sha=" + sha, "Desktop performance "),
  ]);
  const checks = {};
  for (const run of walks) {
    const result = await buildCheck({ gh, git, sha, walkthroughRun: String(run.id) });
    if (result.ok && result.walkthrough.id === run.id && result.walkthrough.attempt === run.run_attempt) {
      checks.walk = run.id;
      break;
    }
  }
  for (const run of measurements) {
    if (await performance(gh, sha, run.id) === attempt(run)) {
      checks.perf = run.id;
      break;
    }
  }
  return checks;
}

export function treeProblems(sha, version) {
  const missing = [];
  try {
    execFileSync("python3", ["desktop/native/tools/distribution/check_cli_pin_consistency.py",
      "--release-candidate", "--exact", "--commit", sha], { stdio: "ignore" });
  } catch { missing.push("CLI pin"); }
  for (const language of ["en", "zh"]) {
    const file = "desktop/native/update/notes/" + version + "." + language + ".md";
    try {
      if (!versionPattern.test(version) || !git("show", sha + ":" + file)) missing.push("notes " + language);
    } catch { missing.push("notes " + language); }
  }
  return missing;
}

async function published(gh, history) {
  const releases = await gh.all("/releases", null, 1000);
  const build = r => Number(r.tag_name.split("-b").at(-1));
  const release = releases.filter(r => !r.draft && r.published_at && /^macos-v[\d.]+(?:-(?:rc|beta)\.\d+)?-b\d+$/.test(r.tag_name))
    .sort((a, b) => build(b) - build(a))[0];
  if (!release) return null;
  const asset = release.assets?.find(a => a.name === "build-receipt.json");
  const url = "https://github.com/" + process.env.GITHUB_REPOSITORY + "/releases/download/" + release.tag_name + "/build-receipt.json";
  if (asset?.browser_download_url !== url) throw Error("Missing publication receipt");
  const response = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw Error("Unreadable publication receipt");
  const receipt = await response.json();
  if (receipt.ownerTestBuild !== false || receipt.updateCandidate !== true ||
    release.tag_name !== "macos-v" + receipt.version + "-b" + receipt.build || !history.includes(receipt.sourceCommit))
    throw Error("Invalid publication receipt");
  return receipt.sourceCommit;
}

function changes(base, head) {
  const range = base ? base + ".." + head : head;
  return git("log", "--first-parent", "--format=%H %ct", range, "--", ...appPaths)
    .split("\n").filter(Boolean).map(line => {
      const [sha, seconds] = line.split(" ");
      return { sha, time: Number(seconds) * 1000 };
    });
}

async function ownerRuns(gh, history) {
  const runs = await gh.all("/actions/workflows/macos-release.yml/runs?branch=main&event=workflow_dispatch", "workflow_runs", 1000);
  return runs.flatMap(run => {
    const match = ownerTitle.exec(run.display_title);
    if (!match || !proofPattern.test(match[3]) || pathOf(run) !== ".github/workflows/macos-release.yml" ||
      run.event !== "workflow_dispatch" || run.head_branch !== "main" || !history.includes(match[1]) ||
      !shaPattern.test(run.head_sha)) return [];
    const [, sha, version, proof] = match;
    return [{ run, sha, version, proof }];
  }).sort((a, b) => history.indexOf(a.sha) - history.indexOf(b.sha) || b.run.id - a.run.id);
}

export async function candidate(gh, owners, { checkTree = treeProblems, git = gitTools() } = {}) {
  for (const { run, sha, version, proof } of owners) {
    if (!passed(run) || !proofPattern.test(proof) || checkTree(sha, version).length) continue;
    const jobs = await gh.runJobs(run);
    if (!jobPassed(run, jobs, "sign", "Deliver the owner test package to the private draft release (owner only)")) continue;
    const [, , , walk, , perf] = proofPattern.exec(proof);
    if (await proofFor(gh, sha, walk, perf, git) !== proof) continue;
    const current = await gh.get(runPath(run.id));
    if (passed(current) && current.head_sha === run.head_sha && current.display_title === run.display_title && attempt(current) === attempt(run)) return { sha, version, proof, owner: attempt(run) };
  }
  return null;
}

async function snapshot(gh, env) {
  const history = git("rev-list", "--first-parent", env.GITHUB_SHA).split("\n");
  const sha = await readGreen(gh);
  const owners = await ownerRuns(gh, history);
  const ready = await candidate(gh, owners);
  const base = await published(gh, history);
  const oldest = changes(base, env.GITHUB_SHA).at(-1);
  if (!shaPattern.test(sha) || !history.includes(sha)) {
    return { sha: null, ready, oldest, missing: ["train", "walkthrough", "performance", "CLI pin", "notes en", "notes zh", "owner package"] };
  }
  const train = await verify({ gh, git: gitTools(), sha, allowOwed: true });
  const missing = treeProblems(sha, env.VERSION);
  if (!train.ok) missing.push("train");
  return { sha, ready, oldest, train, missing, owners, base };
}

async function waitFor(gh, id, limit) {
  if (!/^[1-9]\d*$/.test(id)) return false;
  const until = Date.now() + limit;
  while (Date.now() < until) {
    const run = await gh.get(runPath(id));
    if (run.status === "completed") return passed(run);
    await sleep(60000);
  }
  return false;
}

export function record({ sha, ready, oldest, missing }, now) {
  const time = ready ? Number(git("show", "-s", "--format=%ct", ready.sha)) * 1000 : null;
  const age = stamp => stamp ? Math.floor((now - stamp) / hour) + "h" : "none";
  const name = ready ? "readiness-" + ready.sha + "-" + time : "readiness-none";
  const data = { at: now, green: sha, candidate: ready, candidateAge: age(time), missing, oldest, oldestAge: age(oldest?.time) };
  const summary = ["## Daily readiness", "Green " + (sha ?? "none"), "Candidate " + (ready?.sha ?? "none") + " (" + age(time) + ")",
    "Missing at green " + (missing.join(", ") || "none"), "Oldest unpublished app change " + (oldest?.sha ?? "none") + " (" + age(oldest?.time) + ")"];
  return { name, data, summary: summary.join("\n\n") };
}

async function main(mode, env) {
  const gh = client({ token: env.GITHUB_TOKEN, repo: env.GITHUB_REPOSITORY });
  const out = (key, value) => appendFileSync(env.GITHUB_OUTPUT, key + "=" + value + "\n");
  if (mode === "check") {
    const proof = await proofFor(gh, env.EXPECTED_SHA, env.WALKTHROUGH_RUN, proofPattern.exec(env.DAILY_PROOF)?.[5]);
    if (!proof || proof !== env.DAILY_PROOF || env.OWNER_TEST !== "true") throw Error("Daily evidence changed");
    return;
  }
  if (mode === "verify") {
    const done = await Promise.all([waitFor(gh, env.WALK, 3 * hour), waitFor(gh, env.PERF, 3 * hour)]);
    if (!done.every(Boolean)) throw Error("Walkthrough or performance incomplete");
    const proof = await proofFor(gh, env.SHA, env.WALK, env.PERF);
    if (!proof || treeProblems(env.SHA, env.VERSION).length) throw Error("Missing daily evidence");
    out("proof", proof);
    return;
  }
  if (mode === "record" && env.OWNER) await waitFor(gh, env.OWNER, 4 * hour);
  const state = await snapshot(gh, env);
  const { sha, ready, missing, train, owners, base } = state;
  if (mode === "plan") {
    const previous = ready?.sha ?? base;
    if (missing.length || (previous && !gitTools().isAncestor(previous, sha)) || !changes(previous, sha).length ||
      owners.some(o => o.sha === sha && o.run.status !== "completed")) return;
    if ((await busy("busy", {}, { gh })).busy) return;
    const checks = await reusableChecks(gh, sha);
    out("sha", sha);
    out("walk", checks.walk ?? "");
    out("perf", checks.perf ?? "");
    return;
  }
  if (mode !== "record") throw Error("Unknown mode");
  if (sha && ready?.sha !== sha) {
    const checks = train.ok ? await reusableChecks(gh, sha) : {};
    const walk = env.WALK || checks.walk;
    const perf = env.PERF || checks.perf;
    const check = walk && await buildCheck({ gh, git: gitTools(), sha, walkthroughRun: walk });
    if (!check?.walkthrough || check.problems.some(p => p.includes("walkthrough"))) missing.push("walkthrough");
    if (!perf || !(await performance(gh, sha, perf))) missing.push("performance");
    missing.push("owner package");
  }
  const result = record(state, Date.now());
  writeFileSync("readiness.json", JSON.stringify(result.data, null, 2));
  appendFileSync(env.GITHUB_STEP_SUMMARY, result.summary + "\n");
  out("name", result.name);
}

if (import.meta.url === "file://" + process.argv[1]) {
  main(process.argv[2], process.env).catch(() => {
    console.error("Daily candidate evidence unavailable or incomplete");
    process.exitCode = 1;
  });
}
