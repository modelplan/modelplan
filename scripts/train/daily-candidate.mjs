// SPDX-License-Identifier: MIT
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { client } from "../merge-gates/github.mjs";
import { onHostedMac } from "../merge-gates/hosted.mjs";
import { main as busy } from "./busy.mjs";
import { buildCheck, fullProof, gitTools, latestPerSha, owedKeys, readGreen, verify } from "./train.mjs";
import { commitRoutes, REGISTRY } from "./candidate-routes.mjs";
import { reserveCandidate, WORKFLOW_API } from "./requeue.mjs";
import { checkOpenWork, releaseStopOn } from "./release-stop.mjs";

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

// A private draft may owe the performance report alone. The readiness clock
// and publication still require full proof at the exact train attempt.
function privateTrain(train) {
  return train?.state === "pass" && owedKeys(train).join() === "perf";
}

export async function proofFor(gh, sha, walkId, git = gitTools(), privateDraft = false) {
  const result = await buildCheck({ gh, git, sha, walkthroughRun: walkId });
  const train = result.train.train;
  if (!result.ok || !(fullProof(train) || (privateDraft && privateTrain(train))) ||
      String(result.walkthrough.id) !== String(walkId)) return null;
  const proof = [trainAttempt(result), result.walkthrough.id + "-" + result.walkthrough.attempt].join(".");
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

export async function candidate(gh, deliveries, { checkTree = treeProblems, git = gitTools(), privateDraft = false } = {}) {
  for (const { run, sha, version, proof } of deliveries) {
    const notes = {};
    if (!passed(run) || !proofPattern.test(proof) || checkTree(sha, version, notes).length) continue;
    const jobs = await gh.runJobs(run);
    if (!jobPassed(run, jobs, "sign", "Deliver the signed release candidate to a private draft (owner only)")) continue;
    // A delivered draft stays delivered when a newer train runs at its commit.
    // Only a complete candidate must still match the current proof.
    const [, , , walk] = proofPattern.exec(proof);
    if (!privateDraft && await proofFor(gh, sha, walk, git) !== proof) continue;
    const current = await gh.get(runPath(run.id));
    if (passed(current) && current.head_sha === run.head_sha && current.display_title === run.display_title && attempt(current) === attempt(run)) return { sha, version, proof, delivery: attempt(run), notes };
  }
  return null;
}

// Read green first. Main can advance during the walkthrough and signing.
// Fetch only the pinned object, leaving the workflow's checkout in place.
export async function mainHistory(gh, read = git) {
  const sha = await readGreen(gh);
  const tip = (await gh.get("/git/ref/heads/main"))?.object?.sha;
  if (!shaPattern.test(tip)) throw Error("Main tip unavailable");
  try {
    read("cat-file", "-e", tip + "^{commit}");
  } catch {
    read("fetch", "--no-tags", "--no-recurse-submodules", "origin", tip);
  }
  const history = read("rev-list", "--first-parent", tip).split("\n");
  return { history, tip, sha: shaPattern.test(sha) && history.includes(sha) ? sha : null };
}

async function snapshot(gh, env) {
  const { history, tip, sha } = await mainHistory(gh);
  const deliveries = await deliveryRuns(gh, history);
  const ready = await candidate(gh, deliveries);
  const base = await published(gh, history);
  const oldest = changes(base, tip).at(-1);
  const newer = deliveries.filter(d => !ready || history.indexOf(d.sha) < history.indexOf(ready.sha));
  const packaged = await candidate(gh, newer, { privateDraft: true }) ?? ready;
  const pending = changes(packaged?.sha ?? base, tip);
  const state = { sha, history, ready, packaged, oldest, deliveries, base, pending };
  if (!sha) {
    return { ...state, missing: ["green commit on main"] };
  }
  const missing = treeProblems(sha, env.VERSION);
  const evidence = missing.length ? { missing } : await trainEvidence(gh, sha, env);
  return { ...state, ...evidence };
}

export async function trainEvidence(gh, sha, env, git = gitTools()) {
  const train = await verify({ gh, git, sha, allowOwed: true });
  const verdict = train.train.train;
  const performanceOnly = train.ok && privateTrain(verdict);
  // Open release work bars every commit. A train problem bars only this one.
  const open = releaseStopOn(env.RELEASE_STOP) ? (await checkOpenWork({ gh, version: env.VERSION })).problems : [];
  const missing = [...open];
  if (!train.ok || (!performanceOnly && !fullProof(verdict))) {
    missing.push("full train", ...verdict.reasons, ...verdict.failed.map(f => f.key + ": " + f.why), ...train.owed);
  }
  return { train, missing, open, publicationOwed: performanceOnly ? train.owed : [] };
}

// The newest commit from the private draft to green whose train passed completely,
// or else whether a train on that line is still queued or running.
async function trainsSince(gh, git, from, to, history) {
  const runs = latestPerSha(await gh.all(WORKFLOW_API + "/runs?branch=main", "workflow_runs", 1000));
  const line = history.slice(history.indexOf(to), history.indexOf(from) + 1);
  for (const sha of line) {
    if (runs.get(sha)?.status === "completed" && (await verify({ gh, git, sha })).ok) return { proven: sha };
  }
  return { active: line.some(sha => runs.has(sha) && runs.get(sha).status !== "completed") };
}

export async function planCandidate(gh, state, { git = gitTools(), changed = changes } = {}) {
  const { sha, history, packaged, ready, missing, open, train, deliveries, base } = state;
  const previous = packaged?.sha ?? ready?.sha ?? base;
  if (!sha) return {};
  if (previous && !git.isAncestor(previous, sha)) {
    if (!missing.length) missing.push("green train at or after the last package");
    return {};
  }
  let target = sha, expectedTrain;
  if (changed(previous, sha).length > 0) {
    if (missing.length) return {};
  } else {
    // The private draft holds the app at green. Only full proof is left, and any
    // commit from the draft to green can give it, also after process-only merges.
    if (!packaged || (ready && !changed(ready.sha, sha).length)) return {};
    // There is no train evidence while release inputs are missing.
    if (!train || open.length) return {};
    const { proven, active } = await trainsSince(gh, git, packaged.sha, sha, history);
    if (proven) {
      target = proven;
    } else if (active) {
      missing.push("main train queued or running");
      return {};
    } else {
      const { run, attempt } = train.train.train;
      if (!run) return {};
      expectedTrain = run + "-" + attempt;
    }
  }
  if (deliveries.some(d => d.sha === target && d.run.status !== "completed")) {
    missing.push("private delivery already in progress");
    return {};
  }
  if ((await busy("busy", {}, { gh })).busy) {
    missing.push("main train queued or running");
    return {};
  }
  // A new train supersedes the accepted attempt. Request it only after a
  // private draft exists, never while it is being prepared or signed.
  if (expectedTrain) return { request: sha, ordinary: expectedTrain };
  const checks = await reusableChecks(gh, target, git);
  return { sha: target, walk: checks.walk ?? "" };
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

export function packageFailure(state, { TARGET, DELIVERY, FAILED_STAGE, PENDING } = {}) {
  const { packaged, pending, missing } = state;
  if (FAILED_STAGE) missing.push("failed job " + FAILED_STAGE);
  const undelivered = TARGET && (!packaged || packaged.sha !== TARGET || packaged.delivery.split("-")[0] !== DELIVERY);
  const waiting = !TARGET && PENDING === "true" && pending.length > 0;
  if (undelivered) {
    missing.push("private draft for " + TARGET);
  } else if (waiting && !missing.length) {
    missing.push("green train covering the new app changes");
  }
  return !!(FAILED_STAGE || undelivered || waiting);
}

export function record({ sha, ready, packaged, oldest, missing, publicationOwed = [] }, now) {
  const time = ready ? Number(git("show", "-s", "--format=%ct", ready.sha)) * 1000 : null;
  const age = stamp => stamp ? Math.floor((now - stamp) / hour) + "h" : "none";
  const name = ready ? "readiness-" + ready.sha + "-" + time : "readiness-none";
  const data = { at: now, green: sha, candidate: ready, packaged, publicationOwed, candidateAge: age(time), missing, oldest, oldestAge: age(oldest?.time) };
  const summary = ["## Daily readiness", "Green " + (sha ?? "none"), "Candidate " + (ready?.sha ?? "none") + " (" + age(time) + ")",
    "Missing at green " + (missing.join(", ") || "none"), "Oldest unpublished app change " + (oldest?.sha ?? "none") + " (" + age(oldest?.time) + ")"];
  if (packaged) summary.push("Private draft " + packaged.sha + " (delivery " + packaged.delivery + ")");
  if (publicationOwed.length) summary.push("Still owed for publication " + publicationOwed.join(", "));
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
    const proof = await proofFor(gh, env.EXPECTED_SHA, env.WALKTHROUGH_RUN, gitTools(), true);
    if (!proof || proof !== env.DAILY_PROOF || env.OWNER_TEST !== "false" || !versionPattern.test(env.VERSION)) throw Error("Daily evidence changed");
    const [train, walk] = proof.split(".");
    out("train", train.replace("-", "/"));
    out("walkthrough", walk.replace("-", "/"));
    return;
  }
  if (mode === "verify") {
    if (!await waitFor(gh, env.WALK, 3 * hour)) throw Error("Walkthrough incomplete");
    const proof = await proofFor(gh, env.SHA, env.WALK, gitTools(), true);
    if (!proof || treeProblems(env.SHA, env.VERSION).length) throw Error("Missing daily evidence");
    out("proof", proof);
    return;
  }
  const deliveryFailed = mode === "record" && env.DELIVERY && !await waitFor(gh, env.DELIVERY, 4 * hour);
  const state = await snapshot(gh, env);
  const { sha, ready, missing, train, publicationOwed } = state;
  if (mode === "plan") {
    const plan = await planCandidate(gh, state);
    if (missing.length) appendFileSync(env.GITHUB_STEP_SUMMARY, "Missing at green " + missing.join(", ") + "\n");
    if (publicationOwed?.length) appendFileSync(env.GITHUB_STEP_SUMMARY, "Still owed for publication " + publicationOwed.join(", ") + "\n");
    if (state.pending.length) out("pending", "true");
    for (const [key, value] of Object.entries(plan)) out(key, value);
    return;
  }
  if (mode !== "record") throw Error("Unknown mode");
  if (deliveryFailed) missing.push("delivery " + env.DELIVERY + " failed or timed out");
  if (sha && ready?.sha !== sha && train?.ok && !missing.length && state.packaged?.sha !== sha) {
    const checks = await reusableChecks(gh, sha);
    const walk = env.WALK || checks.walk;
    const check = walk && await buildCheck({ gh, git: gitTools(), sha, walkthroughRun: walk });
    if (!check?.walkthrough || check.problems.some(p => p.includes("walkthrough"))) missing.push("walkthrough");
    missing.push("release candidate");
  }
  const failed = packageFailure(state, env);
  const result = record(state, Date.now());
  writeFileSync("readiness.json", JSON.stringify(result.data, null, 2));
  appendFileSync(env.GITHUB_STEP_SUMMARY, result.summary + "\n");
  out("name", result.name);
  if (failed) {
    console.error("::error::Missing " + missing.join(", "));
    out("failed", "true");
  }
}

if (import.meta.url === "file://" + process.argv[1]) {
  main(process.argv[2], process.env).catch(() => {
    console.error("::error::Daily candidate " + process.argv[2] + " evidence unavailable or incomplete");
    process.exitCode = 1;
  });
}
