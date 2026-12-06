// SPDX-License-Identifier: MIT
// D587 WP3 (merge-pipeline-v3.md "Red train to attributed revert"). train-ok.yml runs this from main after publish:
//   1. The oldest train commit newer than green whose train failed is the first red. Its failed legs are rerun ONCE on
//      the same commit (rerun-failed-jobs, attempt 2). Nothing is attributed before that rerun has finished.
//   2. A leg green on the rerun is a flake: the train passes, nothing is reverted.
//   3. A product failure reproduced on the rerun is attributed over the first-parent range (green, first red]. The
//      culprit is proved only when every commit in that range is a pull request merge and exactly one of them changes
//      anything outside the inert paths (docs/, root markdown): green passed without it, the first red failed twice with
//      it, and nothing else that can reach a Mac build changed. Anything else (two candidates, a direct push,
//      infrastructure, product and infrastructure together, only inert changes, a train revert) is ambiguous and goes to
//      the qualified fixer, never to a revert.
//   4. One incident issue (label train-red) per red range, keyed green..first-red; later reds of the same streak update
//      it. It closes once green reaches its first red, or is superseded when green moved but the red did not. One revert
//      per first red: with TRAIN_REVERT=on a proved culprit becomes a revert plan for the revert job
//      (scripts/train/revert.mjs), which opens one revert PR through the normal review and checks. A repeated completion
//      finds the recorded plan (or the revert branch) and opens nothing.
//   5. A rerun can replace the pending train of a newer commit (one concurrency group): when no train is queued or
//      running and main's head has none, one train is dispatched on main.
//   node scripts/train/red.mjs [--dry-run]   GITHUB_TOKEN (actions: write, issues: write), GITHUB_REPOSITORY,
//                                            TRAIN_REVERT, GITHUB_OUTPUT (revert=<plan json>)
import { appendFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { client } from "../merge-gates/github.mjs";
import { POLICY, evaluateSha, latestPerSha, readGreen, gitTools } from "./train.mjs";

export const LABEL = "train-red";
export const INERT = Object.freeze([/^docs\//, /^[^/]+\.md$/]);
const STATE_RE = /<!-- train-red-state (.*?) -->/s;
const BS = String.fromCharCode(92);
export const REVERT_BRANCH = (pr, sha) => "train-revert/pr-" + pr + "-" + sha.slice(0, 12);

// The pull request a first-parent commit of main merged: "Merge pull request #N from owner/branch" or a squash subject
// ending "(#N)". null for anything else (a direct push).
export function commitPr(message) {
  const first = String(message ?? "").split("\n")[0];
  const m = /^Merge pull request #(\d+) from \S+/.exec(first) ?? /\(#(\d+)\)$/.exec(first);
  return m ? Number(m[1]) : null;
}
export const inert = (path) => INERT.some((re) => re.test(path));
export const isTrainRevert = (c) => String(c.branch ?? "").startsWith("train-revert/");

// failed: the train legs that failed on the attempt being judged ([{key, cls}]); attempt: its number.
// range: first-parent commits (green, first red], oldest first: [{sha, pr, files, branch}].
// -> {kind: none|await-rerun|infrastructure|ambiguous|culprit, culprit, suspects, why}
export function attribute({ failed, attempt, range }) {
  const out = { kind: "none", culprit: null, suspects: [], why: "" };
  if (!failed.length) return out;
  const product = failed.filter((f) => f.cls === "product");
  const list = failed.map((f) => f.key + " " + f.cls).join(", ");
  if (!product.length) return { ...out, kind: "infrastructure", why: "no product failure: " + list };
  if (attempt < 2) return { ...out, kind: "await-rerun", why: "first attempt: rerun once before attributing" };
  if (product.length !== failed.length) return { ...out, kind: "ambiguous", why: "product and infrastructure failures together: " + list };
  if (!range.length) return { ...out, kind: "ambiguous", why: "no commit between green and the first red" };
  const direct = range.filter((c) => !c.pr);
  if (direct.length) return { ...out, kind: "ambiguous", why: "not a pull request merge: " + direct.map((c) => c.sha.slice(0, 12)).join(", ") };
  const suspects = range.filter((c) => !Array.isArray(c.files) || !c.files.length || c.files.some((f) => !inert(f)));
  out.suspects = suspects.map((c) => ({ sha: c.sha, pr: c.pr }));
  if (!suspects.length) return { ...out, kind: "ambiguous", why: "every merge in the range is inert: the cause is outside the code (runner, toolchain, time)" };
  if (suspects.length > 1) return { ...out, kind: "ambiguous", why: "more than one merge can reach a Mac build (" + suspects.map((c) => "#" + c.pr).join(", ") + "): an interaction is not excluded" };
  if (isTrainRevert(suspects[0])) return { ...out, kind: "ambiguous", why: "the only candidate is itself a train revert" };
  return { ...out, kind: "culprit", culprit: { sha: suspects[0].sha, pr: suspects[0].pr }, why: "only #" + suspects[0].pr + " changes a non-inert path between green and the first red, which failed again on attempt " + attempt };
}

export function parseState(body) {
  const m = STATE_RE.exec(body ?? "");
  try { return m ? JSON.parse(m[1]) : null; } catch { return null; }
}
export function renderIncident(s, repo) {
  const legs = s.failed.map((f) => "| " + f.key + " | " + f.cls + " | " + String(f.why ?? "").replaceAll("|", BS + "|") + " |");
  const a = s.attribution;
  const next = a.kind === "culprit"
    ? "Culprit: #" + a.culprit.pr + " (merge " + a.culprit.sha.slice(0, 12) + "): " + a.why + ". " + (s.revertPr ? "Revert: #" + s.revertPr + "." : s.plannedAt ? "A revert PR is being opened (" + s.plannedAt + ")." : "TRAIN_REVERT is off: the qualified fixer decides.")
    : "No automatic revert (" + a.kind + "): " + a.why + ". The qualified fixer decides.";
  return [
    "The main train is red (D587 WP3). Merging continues; test builds are withheld for every commit from " + s.red.slice(0, 12) + " until green passes it.",
    "",
    "- green: [" + s.green.slice(0, 12) + "](https://github.com/" + repo + "/commit/" + s.green + ")",
    "- first red: [" + s.red.slice(0, 12) + "](https://github.com/" + repo + "/commit/" + s.red + "), train run " + s.run + " attempt " + s.attempt,
    "- latest red: " + s.latest.slice(0, 12),
    "- range: " + s.range.map((c) => (c.pr ? "#" + c.pr : c.sha.slice(0, 12)) + (c.inert ? " (inert)" : "")).join(", "),
    "",
    "| leg | class | detail |", "|---|---|---|", ...legs,
    "",
    next,
    "",
    "<!-- train-red-state " + JSON.stringify(s).replaceAll("-->", "--" + BS + "u003e") + " -->",
  ].join("\n");
}

// One evaluation pass, from the train commits newer than green (evaluated, newest first) and the open incidents.
// -> {rerun: run id | null, incident: {fingerprint, green, red, latest, run, attempt, failed} | null,
//     close: [{number, why}]}
// records may hold unfinished runs as {sha, train: {state: "pending", status}}: an unfinished run older than the first red
// (a rerun under way) defers everything; a waiting run (queued behind the running train) defers the rerun, which would
// replace it in the one concurrency group.
const WAITING = new Set(["queued", "pending", "waiting", "requested"]);
export function plan({ green, records, open, isAncestor }) {
  const reds = records.filter((e) => e.train.state === "fail");
  const first = reds.at(-1) ?? null; // the oldest red after green
  if (first && records.slice(records.indexOf(first) + 1).some((e) => e.train.state === "pending")) return { rerun: null, incident: null, close: [], wait: "an older train is still running" };
  const fingerprint = first ? green + ".." + first.sha : null;
  const close = open.filter((s) => s.fingerprint !== fingerprint).map((s) => ({
    number: s.number,
    why: s.red && (s.red === green || isAncestor(s.red, green)) ? "green reached " + green.slice(0, 12) + ", past the first red " + s.red.slice(0, 12) + ": recovered" : "superseded: green moved to " + green.slice(0, 12) + (first ? "; the red range is now " + fingerprint : "; no red train after it"),
  }));
  if (!first) return { rerun: null, incident: null, close };
  const failed = first.train.failed;
  if (first.train.attempt < 2 && failed.length) {
    const waiting = records.some((e) => e.train.state === "pending" && WAITING.has(e.train.status));
    return { rerun: waiting ? null : first.train.run, incident: null, close, wait: waiting ? "a newer train is waiting; rerun after it starts" : null };
  }
  return { rerun: null, incident: { fingerprint, green, red: first.sha, latest: reds[0].sha, run: first.train.run, attempt: first.train.attempt, failed }, close };
}

// The incident state for this pass. prev: the open incident with this fingerprint; carry: any open incident with the
// same first red (a superseded one), whose revert plan or PR is kept so the same red never gets a second revert.
export function nextState({ incident, prev, carry, range, revertOn, now }) {
  const attribution = prev?.attribution ?? attribute({ failed: incident.failed, attempt: incident.attempt, range });
  const s = { ...incident, range: range.map(({ sha, pr, inert: i }) => ({ sha, pr, inert: !!i })), attribution,
    revertPr: prev?.revertPr ?? carry?.revertPr ?? null, plannedAt: prev?.plannedAt ?? carry?.plannedAt ?? null };
  const revert = attribution.kind === "culprit" && revertOn && !s.revertPr && !s.plannedAt;
  if (revert) s.plannedAt = now;
  return { state: s, revert };
}

function git(...a) { return spawnSync("git", a, { encoding: "utf8", maxBuffer: 64 << 20 }); }
export function rangeOf(green, red) {
  const shas = git("rev-list", "--first-parent", "--reverse", green + ".." + red).stdout.split("\n").filter(Boolean);
  return shas.map((sha) => {
    const msg = git("log", "-1", "--format=%B", sha).stdout;
    const d = git("diff", "--no-renames", "--name-only", "-z", sha + "^1", sha);
    const files = d.status === 0 ? d.stdout.split("\0").filter(Boolean) : null;
    const branch = /^Merge pull request #\d+ from [^/\s]+\/(\S+)/.exec(msg)?.[1] ?? null;
    return { sha, pr: commitPr(msg), branch, files, inert: !!files && files.length > 0 && files.every(inert) };
  });
}

async function main() {
  const env = process.env;
  const dryRun = process.argv.includes("--dry-run");
  const repo = env.GITHUB_REPOSITORY || "modelplan/modelplan";
  const gh = client({ token: env.GITHUB_TOKEN, repo });
  const tools = gitTools();
  const say = (o) => console.log(JSON.stringify(o));
  const wf = "/actions/workflows/" + POLICY.workflow.split("/").pop();
  const green = await readGreen(gh);
  if (!green) { say({ green: null, note: "no green yet: nothing to attribute" }); return; }
  const runs = latestPerSha(await gh.all(wf + "/runs?branch=main", "workflow_runs", 100));
  const records = [];
  const cache = new Map();
  for (const sha of tools.firstParent("HEAD", POLICY.window)) {
    if (sha === green) break;
    const run = runs.get(sha);
    if (!run) continue;
    records.push(run.status === "completed" ? await evaluateSha({ gh, git: tools, sha, run, policy: { ...POLICY, hostedMain: false }, cache })
      : { sha, train: { state: "pending", run: run.id, status: run.status } });
  }
  const issues = (await gh.all("/issues?state=open&labels=" + LABEL, null, 300)).filter((i) => !i.pull_request);
  const open = issues.map((i) => ({ ...(parseState(i.body) ?? {}), number: i.number })).filter((s) => s.fingerprint);
  const p = plan({ green, records, open, isAncestor: tools.isAncestor });
  say({ green, reds: records.filter((e) => e.train.state === "fail").map((e) => e.sha), rerun: p.rerun, wait: p.wait ?? null, incident: p.incident?.fingerprint ?? null, close: p.close });
  if (dryRun) return;
  if (p.rerun) {
    await gh.post("/actions/runs/" + p.rerun + "/rerun-failed-jobs", {});
    say({ reran: p.rerun });
  }
  if (p.incident) {
    const prev = open.find((s) => s.fingerprint === p.incident.fingerprint);
    const carry = open.find((s) => s.red === p.incident.red && s.fingerprint !== p.incident.fingerprint);
    const range = prev?.range ?? rangeOf(green, p.incident.red);
    const { state, revert } = nextState({ incident: p.incident, prev, carry, range, revertOn: env.TRAIN_REVERT === "on", now: new Date().toISOString() });
    const body = renderIncident(state, repo);
    let number = prev?.number;
    if (number) { if (issues.find((i) => i.number === number)?.body !== body) await gh.patch("/issues/" + number, { body }); }
    else {
      try { await gh.post("/labels", { name: LABEL, color: "b60205", description: "The main train is red (D587 WP3); merging continues, builds are held" }); } catch { /* exists */ }
      number = (await gh.post("/issues", { title: "Main train red at " + state.red.slice(0, 12) + ": " + state.failed.map((f) => f.key).join(", "), body, labels: [LABEL] })).number;
    }
    if (revert && env.GITHUB_OUTPUT)
      appendFileSync(env.GITHUB_OUTPUT, "revert=" + JSON.stringify({ pr: state.attribution.culprit.pr, sha: state.attribution.culprit.sha, incident: number, red: state.red, green, legs: state.failed.map((f) => f.key) }) + "\n");
    say({ incident: number, attribution: state.attribution.kind, revert });
  }
  for (const c of p.close) {
    await gh.post("/issues/" + c.number + "/comments", { body: c.why + ". Closing." });
    await gh.patch("/issues/" + c.number, { state: "closed", state_reason: "completed" });
  }
  // A rerun may have replaced the pending train of a newer commit: make sure main's head gets one.
  const head = tools.firstParent("HEAD", 1)[0];
  const headRun = runs.get(head);
  if (!p.rerun && (!headRun || (headRun.status === "completed" && headRun.conclusion === "cancelled"))) {
    const busy = [...(await gh.all(wf + "/runs?branch=main&status=in_progress", "workflow_runs", 20)), ...(await gh.all(wf + "/runs?branch=main&status=queued", "workflow_runs", 20))];
    if (!busy.length) { await gh.post(wf + "/dispatches", { ref: "main" }); say({ dispatched: "main", head }); }
  }
}

if (import.meta.url === "file://" + process.argv[1]) {
  try { await main(); } catch (e) { console.error(String(e?.stack || e)); process.exitCode = 1; }
}
