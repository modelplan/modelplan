// SPDX-License-Identifier: MIT
// #2791: the operator's release freeze. It is run by hand, never by a workflow, and it lives outside the lander so that
// removing the lander keeps it. The merge gate holds every success while RELEASE_FREEZE is on (rules.mjs freezeOn), but
// that alone cannot stop a merge that already has its success: a change of the variable starts no run, and a gate run from
// before the change may still hold the old value.
//
//   node scripts/merge-gates/release-freeze.mjs start
//     sets RELEASE_FREEZE, waits until no merge-gates run created before that is unfinished, turns native auto-merge off
//     for the queued PRs and empties the merge queue (from the first look on, so nothing waits there during the wait),
//     reads both back and saves the list.
//   node scripts/merge-gates/release-freeze.mjs end
//     sets RELEASE_FREEZE to off and restores exactly the saved list: back into the queue, or auto-merge on until it can.
//
// Env: GH_TOKEN (Actions variables and pull request write, Actions read), GITHUB_REPOSITORY, RELEASE_FREEZE_LIST
// (optional: the saved list; by default .release-freeze.json in the repository root, which git ignores).
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { client } from "./github.mjs";
import { FREEZE_VAR, releaseFrozen } from "./rules.mjs";

export const GATE_RUNS = "/actions/workflows/merge-gates.yml/runs";
// In the order a run passes through them, so one that moves on between two listings is met in a later one.
const UNFINISHED = ["requested", "pending", "waiting", "queued", "in_progress"];
export const POLL_MS = 30_000;
export const WAIT_MS = 90 * 60_000;
const VARIABLE = `/actions/variables/${FREEZE_VAR}`;
const LIST_FILE = fileURLToPath(new URL("../../.release-freeze.json", import.meta.url));

const PR_FIELDS = "id number state headRefOid isInMergeQueue autoMergeRequest { enabledAt }";
const QUEUE = `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) {
  mergeQueue(branch: "main") { entries(first: 100) { nodes { pullRequest { ${PR_FIELDS} } } } } } }`;
const PR = `query FreezePr($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) {
  pullRequest(number: $number) { ${PR_FIELDS} } } }`;
const DISABLE = `mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { clientMutationId } }`;
const DEQUEUE = `mutation($id: ID!) { dequeuePullRequest(input: { id: $id }) { clientMutationId } }`;
const ENQUEUE = `mutation($id: ID!, $head: GitObjectID!) {
  enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) { clientMutationId } }`;
const ENABLE = `mutation($id: ID!, $head: GitObjectID!) {
  enablePullRequestAutoMerge(input: { pullRequestId: $id, expectedHeadOid: $head, mergeMethod: MERGE }) { clientMutationId } }`;

const reason = (e) => String(e?.message ?? e).replace(/[^\w .,:/@#=()'-]/g, "?").slice(0, 200);
const repoVars = (repository) => {
  const [owner, name] = String(repository).split("/");
  return { owner, name };
};

// The saved list, [{ number, id, head }] in queue order. null: no list was saved.
export function listFile(path = LIST_FILE) {
  return {
    path,
    read() {
      let text;
      try { text = readFileSync(path, "utf8"); }
      catch (e) { if (e.code === "ENOENT") return null; throw e; }
      const { prs } = JSON.parse(text);
      if (!Array.isArray(prs)) throw new Error(`${path} is not a saved freeze list`);
      return prs;
    },
    write(prs) {
      writeFileSync(`${path}.tmp`, `${JSON.stringify({ prs }, null, 2)}\n`);
      renameSync(`${path}.tmp`, path);
    },
    remove() { rmSync(path, { force: true }); },
  };
}

// null: the variable does not exist. Any other failed read throws.
const readVariable = (gh) => gh.get(VARIABLE).catch((e) => {
  if (!/\bHTTP 404\b/.test(String(e?.message))) throw e;
  return null;
});

async function setVariable(gh, variable, value) {
  const body = { name: FREEZE_VAR, value };
  await (variable ? gh.patch(VARIABLE, body) : gh.post("/actions/variables", body, { retry: false }));
  const next = await readVariable(gh);
  if (next?.value !== value) throw new Error(`${FREEZE_VAR} is not set to ${value}`);
  return next;
}

async function queued(gh, repo) {
  const nodes = (await gh.graphql(QUEUE, repo)).repository?.mergeQueue?.entries?.nodes;
  if (!Array.isArray(nodes) || nodes.some((e) => !e?.pullRequest?.id)) throw new Error("merge queue unreadable");
  return nodes.map((e) => e.pullRequest);
}

async function readPr(gh, repo, number) {
  const pr = (await gh.graphql(PR, { ...repo, number })).repository?.pullRequest;
  if (pr?.number !== number || !["OPEN", "CLOSED", "MERGED"].includes(pr.state) ||
    typeof pr.isInMergeQueue !== "boolean" || !Object.hasOwn(pr, "autoMergeRequest"))
    throw new Error(`#${number}: state unreadable`);
  return pr;
}

// The PRs in the queue are saved before anything changes, so an interrupted run loses none. Auto-merge goes off first, or
// GitHub could queue the PR again on the success it already has.
async function emptyQueue(gh, repo, { list, out }) {
  for (const pr of await queued(gh, repo)) {
    const saved = list.read() ?? [];
    const entry = { number: pr.number, id: pr.id, head: pr.headRefOid };
    list.write(saved.some((p) => p.number === pr.number)
      ? saved.map((p) => p.number === pr.number ? entry : p)
      : [...saved, entry]);
    try {
      if (pr.autoMergeRequest) await gh.graphql(DISABLE, { id: pr.id }, { retry: false });
      await gh.graphql(DEQUEUE, { id: pr.id }, { retry: false });
      out(`#${pr.number}: removed from the merge queue for the freeze`);
    } catch (e) {
      out(`#${pr.number}: not removed (${reason(e)})`);
    }
  }
}

// merge-gates runs created up to the change of the variable that have not finished, queued and waiting ones included:
// such a run may still write what it decided without the freeze. Listed twice before the answer "none".
async function olderRuns(gh, since) {
  for (let read = 0; read < 2; read++) {
    const ids = new Set();
    for (const status of UNFINISHED) {
      for (const run of await gh.all(`${GATE_RUNS}?status=${status}`, "workflow_runs")) {
        if (!(Date.parse(run.created_at) > since)) ids.add(run.id);
      }
    }
    if (ids.size) return ids.size;
  }
  return 0;
}

// Returns the change time of the variable, the saved list and the PRs that still are queued or armed: none of those, or the
// freeze is not confirmed. A repeated start keeps the change time and adds to the saved list.
export async function startFreeze(gh, { repository, list = listFile(), out = console.log, clock = Date.now, wait = delay }) {
  const repo = repoVars(repository);
  let variable = await readVariable(gh);
  if (!releaseFrozen(variable?.value)) variable = await setVariable(gh, variable, "on");
  const since = Date.parse(variable.updated_at);
  if (!Number.isFinite(since)) throw new Error(`${FREEZE_VAR} has no change time`);
  list.write(list.read() ?? []);
  for (const deadline = clock() + WAIT_MS; ;) {
    const older = await olderRuns(gh, since);
    // After the listing, so that what a run did before it ended is taken out as well.
    await emptyQueue(gh, repo, { list, out });
    if (!older) break;
    if (clock() >= deadline) throw new Error(`${older} merge-gates run(s) from before the freeze still unfinished`);
    out(`Waiting for ${older} merge-gates run(s) from before the freeze`);
    await wait(POLL_MS);
  }
  const left = new Set((await queued(gh, repo)).map((p) => p.number));
  for (const { number } of list.read()) {
    let pr = await readPr(gh, repo, number);
    if (pr.state === "OPEN" && pr.autoMergeRequest) {
      await gh.graphql(DISABLE, { id: pr.id }, { retry: false }).catch((e) => out(`#${number}: auto-merge still on (${reason(e)})`));
      pr = await readPr(gh, repo, number);
    }
    if (pr.state === "OPEN" && (pr.isInMergeQueue || pr.autoMergeRequest)) left.add(number);
  }
  return { since, saved: list.read(), left: [...left] };
}

// Ends the freeze and restores the saved PRs, in their queue order, and no other. An entry leaves the list once it is
// restored or there is nothing to restore; what failed stays for the next run.
export async function endFreeze(gh, { repository, list = listFile(), out = console.log }) {
  const repo = repoVars(repository);
  const saved = list.read();
  const variable = await readVariable(gh);
  if (releaseFrozen(variable?.value)) await setVariable(gh, variable, "off");
  out("Release freeze ended");
  if (saved === null) {
    out(`No saved list at ${list.path}: nothing was restored`);
    return { failed: true };
  }
  const keep = [], moved = [];
  for (const entry of saved) {
    const { number, id, head } = entry;
    try {
      let pr = await readPr(gh, repo, number);
      if (pr.state !== "OPEN") { out(`#${number}: ${pr.state.toLowerCase()}; nothing to restore`); continue; }
      if (pr.headRefOid !== head) {
        moved.push(number);
        out(`#${number}: NOT restored, its head moved during the freeze; queue it again by hand`);
        continue;
      }
      if (!pr.isInMergeQueue && !pr.autoMergeRequest) {
        const vars = { id, head };
        // A PR that cannot enter yet (the gate judges a held head again first) gets auto-merge, which queues it when it can.
        await gh.graphql(ENQUEUE, vars, { retry: false }).catch(() => gh.graphql(ENABLE, vars, { retry: false }));
        pr = await readPr(gh, repo, number);
        if (!pr.isInMergeQueue && !pr.autoMergeRequest) throw new Error("neither queued nor auto-merge on");
      }
      out(`#${number}: ${pr.isInMergeQueue ? "in the merge queue again" : "auto-merge on"}`);
    } catch (e) {
      keep.push(entry);
      out(`#${number}: not restored (${reason(e)})`);
    }
  }
  if (keep.length) {
    list.write(keep);
    out(`Kept in ${list.path}: ${keep.map((p) => `#${p.number}`).join(", ")}. Run end again; if "Allow auto-merge" is off for the repository, turn it on first`);
  } else list.remove();
  return { failed: keep.length + moved.length > 0 };
}

export async function main(argv, env, { gh, out = console.log, clock, wait } = {}) {
  const [mode] = argv;
  if (argv.length !== 1 || !["start", "end"].includes(mode) || !/^[^/]+\/[^/]+$/.test(env.GITHUB_REPOSITORY ?? "")) {
    out("usage: GITHUB_REPOSITORY=<owner>/<name> GH_TOKEN=... node scripts/merge-gates/release-freeze.mjs start|end");
    return 1;
  }
  const repository = env.GITHUB_REPOSITORY;
  gh ??= client({ token: env.GH_TOKEN, repo: repository });
  const list = listFile(env.RELEASE_FREEZE_LIST || undefined);
  try {
    if (mode === "end") return (await endFreeze(gh, { repository, list, out })).failed ? 1 : 0;
    const { saved, left } = await startFreeze(gh, { repository, list, out, clock, wait });
    if (left.length) {
      out(`Release freeze NOT confirmed: ${left.map((n) => `#${n}`).join(", ")} still queued or with auto-merge on; run start again`);
      return 1;
    }
    out(`Release freeze active; ${saved.length} PR(s) saved in ${list.path}`);
    return 0;
  } catch (e) {
    out(`Release freeze ${mode} NOT confirmed: ${reason(e)}. Run ${mode} again`);
    return 1;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  process.exitCode = await main(process.argv.slice(2), process.env);
