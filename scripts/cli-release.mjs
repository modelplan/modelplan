// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { client } from "./merge-gates/github.mjs";
import { gitTools, verify } from "./train/train.mjs";

const day = 86400000;
const shaPattern = /^[0-9a-f]{40}$/;
const version = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const repository = "modelplan/modelplan";
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
const cliTree = sha => git("rev-parse", "--verify", sha + ":cli");

async function list(gh, path, key) {
  const { items, complete } = await gh.pages(path, key, 3000);
  assert(complete, "incomplete GitHub evidence");
  return items;
}

async function ref(gh, name) {
  const r = await gh.get("/git/ref/" + name);
  assert(r.ref === "refs/" + name && r.object.type === "commit" && shaPattern.test(r.object.sha), "missing or ambiguous ref");
  return r.object.sha;
}

export async function baseline(gh, auto = true) {
  const releases = (await list(gh, "/releases")).filter(r => version.test(r.tag_name));
  // Manual drafts historically use the first non-draft CLI tag for generated notes.
  if (!auto) return { tag: releases.find(r => r.draft === false)?.tag_name ?? "", sha: "", releases };
  const published = releases.filter(r => r.draft === false && r.prerelease === false);
  const parts = r => r.tag_name.slice(1).split(".").map(Number);
  for (const r of published) {
    assert(parts(r).every(Number.isSafeInteger) && Number.isFinite(Date.parse(r.published_at)), "invalid CLI release");
  }
  published.sort((a, b) => {
    const [x, y, z] = parts(a), [u, v, w] = parts(b);
    return u - x || v - y || w - z;
  });
  const last = published[0];
  assert(last && published.every(r => Date.parse(r.published_at) <= Date.parse(last.published_at)), "missing or conflicting CLI baseline");
  const tag = last.tag_name;
  assert(releases.filter(r => r.tag_name === tag).length === 1, "ambiguous baseline");
  const sha = await ref(gh, "tags/" + tag);
  assert(sha === last.target_commitish, "release target disagrees with tag");
  const [major, minor, patch] = parts(last);
  assert(Number.isSafeInteger(patch + 1));
  return { tag, sha, published: Date.parse(last.published_at), next: "v" + [major, minor, patch + 1].join("."), releases };
}

export async function referenceWatch(gh, sha, now = Date.now) {
  assert(shaPattern.test(sha));
  const path = "/commits/" + sha;
  const result = await gh.get(path + "/status");
  assert(result.sha === sha && Array.isArray(result.statuses), "wrong status subject");
  const matches = result.statuses.filter(s => s.context?.toLowerCase() === "reference-watch");
  const current = matches[0];
  const error = "need a fresh reference-watch success from guanbear";
  assert(matches.length === 1 && current.context === "reference-watch" && current.state === "success" &&
    Number.isSafeInteger(current.id) && current.id > 0, error);

  // The combined response identifies the current status but omits its creator.
  // Only the newest individual status for this context may supply the author.
  for (let page = 1; ; page++) {
    const statuses = await gh.get(path + "/statuses?per_page=100&page=" + page);
    assert(Array.isArray(statuses), "individual statuses unreadable");
    const s = statuses.find(item => item.context?.toLowerCase() === "reference-watch");
    if (s) {
      const age = now() - Date.parse(s.created_at);
      assert(s.id === current.id && s.context === current.context && s.state === current.state &&
        s.created_at === current.created_at && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(s.created_at) &&
        s.creator?.login === "guanbear" && s.creator.id === 11829005 && s.creator.type === "User" &&
        age >= 0 && age <= day, error);
      return;
    }
    assert(statuses.length === 100, error);
  }
}

// Only a completed observation from this workflow on main can start the clock.
// A newer green may inherit the wait only if the CLI never returned to the released tree.
export function elapsed({ base, sha, observations, now, tree = cliTree, history }) {
  const released = tree(base.sha);
  if (tree(sha) === released) return false;
  return observations.some(o => {
    if (o.base !== base.sha || !(o.at > base.published && now - o.at > day)) return false;
    const commits = history(sha, o.sha);
    const end = commits.indexOf(o.sha);
    return end >= 0 && commits.slice(0, end + 1).every(commit => tree(commit) !== released);
  });
}

const runsPath = "/actions/workflows/release.yml/runs?event=schedule&branch=main";
function scheduled(run) {
  return run.path?.split("@")[0] === ".github/workflows/release.yml" && run.head_branch === "main" &&
    run.event === "schedule" && run.head_repository?.full_name === repository && run.run_attempt === 1 &&
    Number.isSafeInteger(run.id) && shaPattern.test(run.head_sha);
}

export async function observations(gh, now, published) {
  // Keep the first observation across failed runs until the baseline changes.
  const since = new Date(published).toISOString();
  const runs = await list(gh, runsPath + "&created=" + encodeURIComponent(">=" + since), "workflow_runs");
  const result = [];
  for (const run of runs.filter(scheduled)) {
    if (run.conclusion !== "success" || run.status !== "completed" || !(now - Date.parse(run.created_at) > day)) continue;
    const jobs = await list(gh, "/actions/runs/" + run.id + "/attempts/1/jobs", "jobs");
    for (const job of jobs) {
      const match = /^Observe ([0-9a-f]{40}) ([0-9a-f]{40})$/.exec(job.name);
      if (match && job.run_id === run.id && job.run_attempt === 1 && job.head_sha === run.head_sha && job.conclusion === "success" &&
          job.status === "completed" && Date.parse(job.completed_at) >= Date.parse(run.created_at)) {
        result.push({ base: match[1], sha: match[2], at: Date.parse(job.completed_at) });
      }
    }
  }
  return result;
}

export async function heartbeat(gh, now) {
  const runs = await list(gh, runsPath, "workflow_runs");
  const latest = runs.filter(scheduled).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))[0];
  const age = now - Date.parse(latest?.created_at);
  assert(age >= 0 && age <= 8 * 3600000 && latest.status === "completed" && latest.conclusion === "success",
    "CLI release schedule missing, late or unsuccessful");
  const jobs = await list(gh, "/actions/runs/" + latest.id + "/attempts/1/jobs", "jobs");
  const plans = jobs.filter(job => job.name === "plan");
  const plan = plans[0];
  assert(plans.length === 1 && plan.run_id === latest.id && plan.run_attempt === 1 &&
    plan.head_sha === latest.head_sha && plan.status === "completed" && plan.conclusion === "success" &&
    Date.parse(plan.completed_at) >= Date.parse(latest.created_at) && Date.parse(plan.completed_at) <= now,
    "scheduled release plan did not run");
}

async function eligible(gh, base, sha, tag) {
  assert(version.test(tag) && shaPattern.test(sha) && gitTools().isAncestor(sha, "HEAD") &&
    (!base.sha || gitTools().isAncestor(base.sha, sha)), "release is outside main history");
  assert(!base.releases.some(r => r.tag_name === tag) && !git("tag", "-l", tag), "version already used");
  const refs = await list(gh, "/git/matching-refs/tags/" + tag);
  assert(refs.every(r => typeof r.ref === "string" && r.ref !== "refs/tags/" + tag), "tag already exists");
}

async function dueOnGreen(gh, base, sha, now) {
  return elapsed({ base, sha, now, observations: await observations(gh, now, base.published),
    history: head => git("rev-list", "--first-parent", base.sha + ".." + head).split("\n") });
}

export async function plan(gh, env, now = Date.now()) {
  const auto = env.GITHUB_EVENT_NAME === "schedule";
  assert(auto || env.GITHUB_EVENT_NAME === "workflow_dispatch", "unexpected release event");
  const base = await baseline(gh, auto);
  const sha = auto ? await ref(gh, "heads/green") : env.SHA;
  const tag = auto ? base.next : "v" + env.VERSION;
  await eligible(gh, base, sha, tag);
  const due = !auto || await dueOnGreen(gh, base, sha, now);
  if (due && (auto || env.CLI_RELEASE_SCHEDULE === "on")) await referenceWatch(gh, sha);
  return { sha, tag, base: base.sha, previous: base.tag, due };
}

const archives = ["darwin_amd64", "darwin_arm64", "linux_amd64", "linux_arm64", "windows_amd64", "windows_arm64"]
  .map(target => "modelplan_" + target + (target.startsWith("windows") ? ".zip" : ".tar.gz"));

export function manifest(dir) {
  const files = [...archives, "checksums.txt"];
  assert.deepEqual(readdirSync(dir).sort(), [...files].sort());
  const assets = files.map(name => {
    const bytes = readFileSync(dir + "/" + name);
    assert(bytes.length > 0);
    return { name, bytes, digest: "sha256:" + createHash("sha256").update(bytes).digest("hex") };
  });
  const sums = assets.slice(0, -1).map(a => a.digest.slice(7) + "  " + a.name + "\n").join("");
  assert.equal(assets.at(-1).bytes.toString(), sums, "build checksums disagree");
  return assets;
}

export function readback(release, { id, tag, sha, body, assets, draft }) {
  assert(release.id === id && release.tag_name === tag && release.target_commitish === sha &&
    release.draft === draft && release.prerelease === false && release.body === body &&
    (draft ? release.published_at === null : Number.isFinite(Date.parse(release.published_at))), "wrong release identity");
  assert.equal(release.assets.length, assets.length);
  for (const asset of assets) {
    const uploaded = release.assets.find(a => a.name === asset.name);
    assert(uploaded?.state === "uploaded" && uploaded.size === asset.bytes.length && uploaded.digest === asset.digest,
      "missing or mismatched release asset " + asset.name);
  }
}

export async function publish(gh, subject, assets, { upload, prove, auto }) {
  const { tag, sha, previous } = subject;
  const body = auto
    ? "ModelPlan CLI " + tag + "\n\n[Changes since " + previous + "](https://github.com/" +
      repository + "/compare/" + previous + "..." + sha + ")\n\nBuilt and tested at " + sha + "."
    : (await gh.post("/releases/generate-notes", { tag_name: tag, target_commitish: sha,
        ...(previous && { previous_tag_name: previous }) })).body;
  assert(typeof body === "string" && body.trim(), "missing release notes");
  await prove();
  const { id } = await gh.post("/releases", { tag_name: tag, target_commitish: sha, name: tag, draft: true,
    prerelease: false, body }, { retry: false });
  assert(Number.isSafeInteger(id) && id > 0);
  for (const asset of assets) await upload(id, asset);
  const path = "/releases/" + id;
  const expected = { id, tag, sha, body, assets };
  readback(await gh.get(path), { ...expected, draft: true });
  if (!auto) return;
  await prove(id);
  await gh.patch(path, { tag_name: tag, target_commitish: sha, draft: false, make_latest: "true" });
  readback(await gh.get("/releases/tags/" + tag), { ...expected, draft: false });
  assert.equal(await ref(gh, "tags/" + tag), sha, "published tag points elsewhere");
}

export async function proveRelease(gh, subject, env, ownDraft, verifyTrain = verify) {
  const auto = env.GITHUB_EVENT_NAME === "schedule";
  assert(auto || env.GITHUB_EVENT_NAME === "workflow_dispatch", "unexpected release event");
  const last = await baseline(gh, auto);
  assert(last.tag === subject.previous && last.sha === subject.base, "baseline changed");
  // The second check sees our own draft. Only that draft may occupy the version.
  if (ownDraft) {
    const matches = last.releases.filter(r => r.tag_name === subject.tag);
    assert(matches.length === 1 && matches[0].id === ownDraft && matches[0].draft === true);
    last.releases = last.releases.filter(r => r.id !== ownDraft);
  }
  await eligible(gh, last, subject.sha, subject.tag);
  if (auto) {
    assert(subject.tag === last.next && await dueOnGreen(gh, last, subject.sha, Date.now()), "release no longer due");
  }
  const train = await verifyTrain({ gh, git: gitTools(), sha: subject.sha, allowOwed: true });
  assert(train.ok && (!auto || train.green === subject.sha), "train or green changed");
  if (auto) assert.equal(await ref(gh, "heads/green"), subject.sha);
  if (auto || env.CLI_RELEASE_SCHEDULE === "on") await referenceWatch(gh, subject.sha);
}

async function main(env) {
  const mode = process.argv[2];
  assert.equal(env.GITHUB_REPOSITORY, repository);
  const gh = client({ repo: repository, token: env.GITHUB_TOKEN });
  if (mode === "alarm") {
    await heartbeat(gh, Date.now());
    return;
  }
  if (mode === "plan") {
    const result = await plan(gh, env);
    appendFileSync(env.GITHUB_OUTPUT, Object.entries(result).map(([k, v]) => k + "=" + v + "\n").join(""));
    return;
  }
  assert.equal(mode, "publish");
  const subject = { tag: env.TAG, sha: env.SHA, base: env.BASE, previous: env.PREVIOUS };
  const auto = env.GITHUB_EVENT_NAME === "schedule";
  assert(auto || env.GITHUB_EVENT_NAME === "workflow_dispatch", "unexpected release event");
  const prove = ownDraft => proveRelease(gh, subject, env, ownDraft);
  const upload = async (id, asset) => {
    const url = "https://uploads.github.com/repos/" + repository + "/releases/" + id + "/assets?name=" + asset.name;
    const response = await fetch(url, { method: "POST", redirect: "error", body: asset.bytes,
      headers: { authorization: "Bearer " + env.GITHUB_TOKEN, "content-type": "application/octet-stream" } });
    assert.equal(response.status, 201, "asset upload failed");
  };
  await publish(gh, subject, manifest("dist"), { auto, prove, upload });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main(process.env);
