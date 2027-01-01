// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { client } from "../merge-gates/github.mjs";
import { onHostedMac } from "../merge-gates/hosted.mjs";
import { main as busy } from "./busy.mjs";
import { buildCheck, fullProof, gitTools, owedKeys, readGreen, verify } from "./train.mjs";
import { commitRoutes, REGISTRY } from "./candidate-routes.mjs";
import { reserveCandidate } from "./requeue.mjs";
import { checkOpenWork, checkReleaseStop, releaseStopOn } from "./release-stop.mjs";

const shaPattern = /^[a-f0-9]{40}$/;
const versionPattern = /^1\.0\.0-beta\.8$/;
const proofPattern = /^([1-9]\d*)-([1-9]\d*)\.([1-9]\d*)-([1-9]\d*)$/;
const candidateTitle = /^Daily candidate ([a-f0-9]{40}) (1\.0\.0-beta\.8) ([\d.-]+)$/;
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
    job.steps?.filter(s => s.name === step && passed(s)).length === 1;
}

export async function proofFor(gh, sha, walkId, git = gitTools()) {
  const result = await buildCheck({ gh, git, sha, walkthroughRun: walkId });
  if (!result.ok || !fullProof(result.train.train) || String(result.walkthrough.id) !== String(walkId)) return null;
  const train = trainAttempt(result);
  const proof = [train, result.walkthrough.id + "-" + result.walkthrough.attempt].join(".");
  return proofPattern.test(proof) ? proof : null;
}

// A walkthrough can survive a failed delivery. Titles only locate runs.
export async function reusableChecks(gh, sha, git = gitTools()) {
  const list = async (file, query, title) => {
    const { workflow_runs: runs } = await gh.get("/actions/workflows/" + file + ".yml/runs?" + query + "&per_page=100");
    return runs.filter(r => passed(r) && r.display_title === title + sha && Number.isSafeInteger(r.id) && r.id > 0);
  };
  const walks = await list("test-build-walkthrough", "branch=main", "Test build walkthrough ");
  const checks = {};
  for (const run of walks) {
    const result = await buildCheck({ gh, git, sha, walkthroughRun: String(run.id) });
    if (result.ok && result.walkthrough.id === run.id && result.walkthrough.attempt === run.run_attempt) {
      checks.walk = run.id;
      break;
    }
  }
  return checks;
}

export function treeProblems(sha, version, notes = {}) {
  const missing = [];
  if (!versionPattern.test(version)) missing.push("version 1.0.0-beta.8");
  try {
    const main = JSON.parse(readFileSync(new URL("../../" + REGISTRY, import.meta.url), "utf8"));
    const show = (at, path) => git("show", at + ":" + path);
    missing.push(...commitRoutes({ show, main, sha }).routes.problems);
  } catch { missing.push("required routes"); }
  try {
    execFileSync("python3", ["desktop/native/tools/distribution/check_cli_pin_consistency.py",
      "--release-candidate", "--commit", sha], { stdio: "ignore" });
  } catch { missing.push("CLI pin"); }
  for (const language of ["en", "zh"]) {
    const file = "desktop/native/update/notes/" + version + "." + language + ".md";
    try {
      if (!versionPattern.test(version)) throw Error("Invalid version");
      const bytes = execFileSync("git", ["show", sha + ":" + file], { stdio: ["ignore", "pipe", "ignore"] });
      if (!bytes.toString().trim()) throw Error("Empty notes");
      notes[language] = createHash("sha256").update(bytes).digest("hex");
    } catch { missing.push("notes " + language); }
  }
  try {
    if (!git("show", sha + ":desktop/native/update/sparkle-public-key.txt")) missing.push("Sparkle public key");
  } catch { missing.push("Sparkle public key"); }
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

async function deliveryRuns(gh, history) {
  const runs = await gh.all("/actions/workflows/macos-release.yml/runs?branch=main&event=workflow_dispatch", "workflow_runs", 1000);
  return runs.flatMap(run => {
    const match = candidateTitle.exec(run.display_title);
    if (!match || !proofPattern.test(match[3]) || pathOf(run) !== ".github/workflows/macos-release.yml" ||
      run.event !== "workflow_dispatch" || run.head_branch !== "main" || !history.includes(match[1]) ||
      !shaPattern.test(run.head_sha)) return [];
    const [, sha, version, proof] = match;
    return [{ run, sha, version, proof }];
  }).sort((a, b) => history.indexOf(a.sha) - history.indexOf(b.sha) || b.run.id - a.run.id);
}

export async function candidate(gh, deliveries, { checkTree = treeProblems, git = gitTools() } = {}) {
  for (const { run, sha, version, proof } of deliveries) {
    const notes = {};
    if (!passed(run) || !proofPattern.test(proof) || checkTree(sha, version, notes).length) continue;
    const jobs = await gh.runJobs(run);
    if (!jobPassed(run, jobs, "sign", "Deliver the signed release candidate to a private draft (owner only)")) continue;
    const [, , , walk] = proofPattern.exec(proof);
    if (await proofFor(gh, sha, walk, git) !== proof) continue;
    const current = await gh.get(runPath(run.id));
    if (passed(current) && current.head_sha === run.head_sha && current.display_title === run.display_title && attempt(current) === attempt(run)) return { sha, version, proof, delivery: attempt(run), notes };
  }
  return null;
}

async function snapshot(gh, env) {
  const history = git("rev-list", "--first-parent", env.GITHUB_SHA).split("\n");
  const sha = await readGreen(gh);
  const deliveries = await deliveryRuns(gh, history);
  const ready = await candidate(gh, deliveries);
  const base = await published(gh, history);
  const oldest = changes(base, env.GITHUB_SHA).at(-1);
  if (!shaPattern.test(sha) || !history.includes(sha)) {
    return { sha: null, ready, oldest, missing: ["train", "walkthrough", "performance", "CLI pin", "notes en", "notes zh", "release candidate"] };
  }
  const missing = treeProblems(sha, env.VERSION);
  const evidence = missing.length ? { missing } : await trainEvidence(gh, sha, env);
  return { sha, ready, oldest, deliveries, base, ...evidence };
}

export async function trainEvidence(gh, sha, env, git = gitTools()) {
  const train = await verify({ gh, git, sha });
  const verdict = train.train.train;
  const perf = verdict.legs.find(leg => leg.key === "perf");
  // Only the successful ordinary plan can defer performance without a job.
  // A failed or incomplete measurement must stay visible in the record.
  const ordinary = verdict.state === "pass" && perf?.deferred && perf.id === null &&
    owedKeys(verdict).join() === "perf" && train.green === sha;
  const missing = [];
  if (releaseStopOn(env.RELEASE_STOP)) {
    const options = { gh, git, sha, version: env.VERSION, proof: async () => train };
    const stop = ordinary ? await checkOpenWork(options) : await checkReleaseStop(options);
    missing.push(...stop.problems);
  }
  const request = ordinary && !missing.length ? trainAttempt(train) : undefined;
  if (!train.ok) missing.push("full train", ...train.owed);
  return { train, missing, ordinary: request };
}

export async function planCandidate(gh, state, { git = gitTools(), changed = changes } = {}) {
  const { sha, ready, missing, deliveries, base, ordinary } = state;
  const previous = ready?.sha ?? base;
  if (!sha || (missing.length && !ordinary) || (previous && !git.isAncestor(previous, sha)) ||
      !changed(previous, sha).length || deliveries.some(d => d.sha === sha && d.run.status !== "completed")) return {};
  if ((await busy("busy", {}, { gh })).busy) return {};
  if (ordinary) return { request: sha, ordinary };
  const checks = await reusableChecks(gh, sha, git);
  return { sha, walk: checks.walk ?? "" };
}

export async function requestProof(gh, sha, expectedTrain, git = gitTools()) {
  return reserveCandidate({ gh, sha, expectedTrain, git });
}

export async function waitFor(gh, id, limit, report = console.error, pause = sleep) {
  if (!/^[1-9]\d*$/.test(id)) return false;
  const until = Date.now() + limit;
  const reported = new Set();
  while (Date.now() < until) {
    const run = await gh.get(runPath(id));
    const jobs = await gh.runJobs(run);
    for (const job of jobs) {
      if (job.status !== "completed" || !["failure", "timed_out", "cancelled", "startup_failure"].includes(job.conclusion) || reported.has(job.id)) continue;
      reported.add(job.id);
      report("::error::Run " + id + " job " + job.id + " " + job.name.replace(/[\r\n]/g, " ") + " " + job.conclusion);
    }
    if (run.status === "completed") return passed(run);
    await pause(30000);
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
  if (mode === "request") {
    if (!shaPattern.test(env.REQUEST) || !/^[1-9]\d*-[1-9]\d*$/.test(env.ORDINARY)) throw Error("Invalid train request");
    const result = await requestProof(gh, env.REQUEST, env.ORDINARY);
    const message = result.dispatch ? "Requested a full train for " + env.REQUEST + ". The next daily run will check its result." : result.why;
    appendFileSync(env.GITHUB_STEP_SUMMARY, message + "\n");
    return;
  }
  if (mode === "check") {
    const proof = await proofFor(gh, env.EXPECTED_SHA, env.WALKTHROUGH_RUN);
    if (!proof || proof !== env.DAILY_PROOF || env.OWNER_TEST !== "false" || !versionPattern.test(env.VERSION)) throw Error("Daily evidence changed");
    const [train, walk] = proof.split(".");
    out("train", train.replace("-", "/"));
    out("walkthrough", walk.replace("-", "/"));
    return;
  }
  if (mode === "verify") {
    if (!await waitFor(gh, env.WALK, 3 * hour)) throw Error("Walkthrough incomplete");
    const proof = await proofFor(gh, env.SHA, env.WALK);
    if (!proof || treeProblems(env.SHA, env.VERSION).length) throw Error("Missing daily evidence");
    out("proof", proof);
    return;
  }
  if (mode === "record" && env.DELIVERY) await waitFor(gh, env.DELIVERY, 4 * hour);
  const state = await snapshot(gh, env);
  const { sha, ready, missing, train, deliveries, base } = state;
  if (mode === "plan") {
    if (missing.length) appendFileSync(env.GITHUB_STEP_SUMMARY, "Missing at green " + missing.join(", ") + "\n");
    const plan = await planCandidate(gh, state);
    for (const [key, value] of Object.entries(plan)) out(key, value);
    return;
  }
  if (mode !== "record") throw Error("Unknown mode");
  if (sha && ready?.sha !== sha && train?.ok && !missing.length) {
    const checks = await reusableChecks(gh, sha);
    const walk = env.WALK || checks.walk;
    const check = walk && await buildCheck({ gh, git: gitTools(), sha, walkthroughRun: walk });
    if (!check?.walkthrough || check.problems.some(p => p.includes("walkthrough"))) missing.push("walkthrough");
    missing.push("release candidate");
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
