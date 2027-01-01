// SPDX-License-Identifier: MIT
// #4338: only a real fault stops a release (release-stop.mjs), and the final approval holds for one exact file
// (release-stop-approval.mjs). The real REST client and the real train verdict run here on an invented GitHub.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { client } from "../merge-gates/github.mjs";
import { milestoneProblems } from "../train/candidate-routes.mjs";
import { APPROVER_ID, MAX_EVENT_PAGES, approvalProblems } from "../train/release-stop-approval.mjs";
import { checkReleaseStop, releaseProblems, releaseStopOn } from "../train/release-stop.mjs";
import { hostedLegs, POLICY } from "../train/train.mjs";

const A = "a".repeat(40), VERSION = "1.0.0-beta.8", ISSUE = "50", RUN = "777";
const git = { tree: () => "tree", isAncestor: () => false };
const PLACES = {
  "owner-gui": { labels: ["self-hosted", "macOS", "ARM64", "modelplan-mac", "modelplan-mac-gui"], runner_name: "gui-2", runner_group_name: "modelplan-mac" },
  "pooled-headless": { labels: ["self-hosted", "macOS", "ARM64", "modelplan-mac-nongui"], runner_name: "nongui-5", runner_group_name: "modelplan-mac" },
  any: { labels: ["macos-15"], runner_name: "GitHub Actions 9", runner_group_name: "GitHub Actions" },
};
function trainJobs(failed) {
  let id = 1;
  const job = (name, place, key) => ({ id: id++, run_id: 900, name, status: "completed", conclusion: failed && key === failed ? "failure" : "success",
    run_attempt: 1, head_sha: A, started_at: "2027-01-10T00:00:00Z", steps: [], ...place });
  return [job("plan", { ...PLACES.any, labels: ["ubuntu-latest"] }), ...POLICY.legs.map((l) => job(l.job, PLACES[l.runner], l.key)),
    ...hostedLegs().map((l) => job(l.caller + " / " + l.name.source.replace(/^\^|\$/g, "").replace(/\\(.)/g, "$1"), PLACES.any, l.key))];
}

const labels = (...names) => names.map((name) => ({ name }));
const BETA8 = { number: 4, title: "beta.8" };
const issue = (number, over = {}) => ({ number, labels: labels("priority:P2"), author_association: "MEMBER", user: { id: APPROVER_ID }, milestone: BETA8, ...over });
const outside = (number, over = {}) => issue(number, { author_association: "NONE", user: { id: 5 }, labels: labels("user-report", "bug"), milestone: null, ...over });

// GitHub, as far as the two checks read it. Lists come in pages of 100 with a Link header. fail: the paths that answer 403.
function world(over = {}) {
  const w = { label: "release-stop", open: [issue(41), issue(42, { labels: labels("enhancement") }), issue(43, { pull_request: {} }), outside(44, { labels: labels("user-report", "priority:P3") })],
    closed: 3, comments: [], events: [], jobs: trainJobs(), fail: [], reads: [], ...over };
  const paged = (items, url) => {
    const page = Number(url.searchParams.get("page") ?? 1), next = new URL(url);
    next.searchParams.set("page", page + 1);
    return [items.slice((page - 1) * 100, page * 100), items.length > page * 100 && !w.noLink ? { link: `<${next}>; rel="next"` } : {}];
  };
  w.fetch = async (address) => {
    const url = new URL(address), at = url.pathname.replace("/repos/modelplan/modelplan", "");
    w.reads.push(at);
    const json = (body, headers = {}, status = 200) => new Response(JSON.stringify(body), { status, headers });
    if (w.fail.includes(at)) return json({ message: "refused" }, {}, 403);
    if (at === "") return json({ open_issues_count: w.count ?? w.open.length });
    if (at === "/labels/release-stop") return w.label ? json({ name: w.label }) : json({ message: "Not Found" }, {}, 404);
    if (at === "/milestones") return json(...paged(w.milestones ?? [{ ...BETA8, open_issues: w.open.filter((i) => i.milestone?.number === 4).length, closed_issues: w.closed }], url));
    if (at === "/issues") {
      const only = url.searchParams.get("milestone"), answer = paged(w.open.filter((i) => !only || i.milestone?.number === Number(only)), url);
      w.onIssues?.(url);
      return json(...answer);
    }
    if (at === "/issues/" + ISSUE) return json({ comments: w.commentCount ?? w.comments.length });
    if (at === "/issues/" + ISSUE + "/comments") { const answer = paged(w.comments, url); w.onComments?.(); return json(...answer); }
    const one = /^\/issues\/(\d+)(\/events)?$/.exec(at);
    if (one && w.history?.[one[1]]) return one[2] ? json(...paged(w.history[one[1]], url)) : json({ labels: w.labelsNow ?? [] });
    if (at === "/issues/events") return json(...paged(w.events, url));
    if (at === "/git/ref/heads/green") return json({ object: { sha: A } });
    if (/^\/actions\/workflows\/[^/]+\/runs$/.test(at)) return json({ workflow_runs: [{ id: 900, path: ".github/workflows/train.yml", head_sha: A, head_branch: "main",
      event: "push", status: "completed", conclusion: "success", run_attempt: 1 }] });
    if (/^\/actions\/runs\/900\/attempts\/1\/jobs$/.test(at)) return json({ jobs: w.jobs });
    return json({ message: "Not Found" }, {}, 404);
  };
  return w;
}
async function on(w, call) {
  const before = globalThis.fetch;
  globalThis.fetch = w.fetch;
  try { return await call(client({ token: "synthetic", repo: "modelplan/modelplan" })); } finally { globalThis.fetch = before; }
}
const check = (over = {}, version = VERSION) => on(world(over), (gh) => checkReleaseStop({ gh, git, sha: A, version }));
const open = (...items) => ({ open: items });

test("#4338: a release passes with open wishes, which are only listed", async () => {
  assert.deepEqual(await check(), { problems: [], listed: [41, 42], train: "900/1" });
});

test("#4338: an open item with the label release-stop refuses, in any milestone or none", async () => {
  for (const item of [issue(41, { labels: labels("priority:P3", "release-stop") }), issue(41, { milestone: null, labels: labels("Release-Stop") }), issue(41, { pull_request: {}, labels: labels("release-stop") })]) {
    const r = await check(open(item, issue(42)));
    assert.deepEqual([r.problems, r.listed], [["open with the label release-stop: #41"], [42]]);
  }
});

test("#4338: a report from outside refuses until it is judged", async () => {
  const refused = (n) => ["a report from outside has no judgement (release-stop or priority:P0 to P3): #" + n];
  const mine = issue(41);
  // Through the form, whoever sent it; without the form's label; by another app; with an unset priority.
  for (const item of [outside(60), issue(60, { labels: labels("user-report") }), outside(60, { labels: [] }), outside(60, { user: { id: 6, type: "Bot" }, labels: [] }),
    outside(60, { author_association: undefined, labels: [] }), outside(60, { labels: labels("user-report", "priority:unset") })])
    assert.deepEqual((await check(open(mine, item))).problems, refused(60));
  // Judged as no fault; the maintainers' own issues and the workflow bot's need no judgement; a pull request is no report.
  for (const item of [outside(60, { labels: labels("user-report", "priority:P1") }), issue(60, { labels: [] }), outside(60, { user: { id: 41898282 }, labels: [] }), outside(60, { pull_request: {}, labels: [] })])
    assert.deepEqual((await check(open(mine, item))).problems, []);
});

test("#4338: a failed test at the commit refuses, and so does a missing or unreadable result", async () => {
  const failed = await check({ jobs: trainJobs("transport") });
  assert.match(failed.problems.join("\n"), new RegExp("^the tests have no full proof at " + A + ": fail: transport"));
  assert.equal(failed.train, null);
  assert.match((await check({ jobs: trainJobs().slice(0, -1) })).problems.join("\n"), /^the tests have no full proof/);
  assert.match((await check({ fail: ["/actions/runs/900/attempts/1/jobs"] })).problems.join("\n"), /^the test results of a{40} cannot be read: .*HTTP 403/);
  // Owner evidence that is still owed refuses a public release, as today.
  const owed = await on(world(), (gh) => checkReleaseStop({ gh, git, sha: A, version: VERSION,
    proof: async () => ({ ok: false, owed: ["native: D41"], green: A, train: { state: "pass", train: { run: 900, attempt: 1, failed: [], reasons: [] } } }) }));
  assert.match(owed.problems.join("\n"), /owed: native: D41/);
});

test("#4338: a list that cannot be read completely refuses", async () => {
  const many = Array.from({ length: 150 }, (_, i) => issue(100 + i));
  assert.deepEqual((await check({ open: many })).problems, []);
  const cases = [
    [{ fail: ["/issues"] }, /HTTP 403/], [{ fail: [""] }, /HTTP 403/], [{ fail: ["/milestones"] }, /HTTP 403/],
    [{ open: many, noLink: true }, /only 100 of 150 open items were read/],
    [{ open: Array.from({ length: 3100 }, (_, i) => issue(100 + i)) }, /more than 3000 open items/],
    [open({ number: 41 }), /without its number or labels/], [open(issue(41, { labels: ["bug"] })), /without its number or labels/],
    [{ label: null }, /HTTP 404/],
    [{ count: "9" }, /gave no number of open items/],
    [{ label: "other" }, /the label release-stop does not exist/],
    [{ milestones: [{ ...BETA8, open_issues: 3, closed_issues: 3 }, ...Array.from({ length: 3000 }, (_, i) => ({ number: 10 + i, title: "old." + i }))] }, /more than 3000 milestones/],
    [{ milestones: [] }, /milestone beta\.8 does not exist/],
    [{ milestones: [{ ...BETA8, open_issues: 0, closed_issues: 0 }] }, /milestone beta\.8 is empty/],
    [{ milestones: [{ ...BETA8, open_issues: 9, closed_issues: 0 }] }, /milestone beta\.8 was not read completely: 3 of 9/],
  ];
  for (const [over, why] of cases) {
    const { problems } = await check(over);
    assert.equal(problems.length, 1, String(why));
    assert.match(problems[0], /^the open issues cannot be judged: /);
    assert.match(problems[0], why);
  }
  assert.match((await check({}, "beta.8")).problems[0], /names no milestone/);
});

test("#4338: a stop that moves onto a page already read is still found", async () => {
  const items = Array.from({ length: 150 }, (_, i) => issue(100 + i, i === 100 ? { labels: labels("release-stop") } : {}));
  // After the first page an earlier issue closes, so the stop at place 101 slides to place 100, onto the page already read.
  // A new issue opens at the same time, so the number of open items stays the same.
  let moved = false;
  const w = world({ open: items });
  w.onIssues = () => { if (!moved) { moved = true; w.open = [...items.slice(1), issue(900)]; } };
  const r = await on(w, (gh) => checkReleaseStop({ gh, git, sha: A, version: VERSION }));
  assert.deepEqual(r.problems, ["open with the label release-stop: #200"]);
});

test("#4338: with the switch off the answer and the reads are those of today's milestone check", async () => {
  const worlds = [{}, open(issue(41, { labels: labels("release-stop") })), open(outside(60)), { open: [] }, { open: [], closed: 0 }, { milestones: [] }, { fail: ["/issues"] }, { jobs: trainJobs("transport"), open: [] }];
  for (const over of worlds) for (const value of [undefined, "", "off"]) {
    const now = world(over), next = world(over);
    const today = await on(now, (gh) => milestoneProblems({ gh, version: VERSION }));
    const r = await on(next, (gh) => releaseProblems({ value, today: () => milestoneProblems({ gh, version: VERSION }), gh, git, sha: A, version: VERSION }));
    assert.deepEqual([r, next.reads], [{ problems: today, listed: [], train: null }, now.reads]);
  }
});

test("#4338: with the switch on the new check replaces today's, and a misspelt switch refuses", async () => {
  const today = () => assert.fail("today's check must not run");
  assert.deepEqual(await on(world(), (gh) => releaseProblems({ value: "on", today, gh, git, sha: A, version: VERSION })), { problems: [], listed: [41, 42], train: "900/1" });
  for (const value of ["On", "true", "1", " on", null]) {
    assert.throws(() => releaseStopOn(value), /RELEASE_STOP must be on or off/);
    await assert.rejects(releaseProblems({ value, today }), /RELEASE_STOP must be on or off/);
  }
});

// --- the final approval --------------------------------------------------------------------------------------------------
const AT = "2027-01-12T10:00:00Z", LATER = "2027-01-12T11:00:00Z", EARLIER = "2027-01-12T09:00:00Z";
const NAME = "ModelPlan-" + VERSION + "-9400-arm64.zip", BYTES = "the notarized archive";
const said = (body, over = {}) => ({ id: 1, user: { id: APPROVER_ID }, body, created_at: AT, updated_at: AT, performed_via_github_app: null, ...over });
const lineFor = (over = {}) => "RELEASE-APPROVAL " + Object.entries({ file: NAME, sha256: createHash("sha256").update(BYTES).digest("hex"), commit: A, train: "900/1", run: RUN, ...over }).map((p) => p.join("=")).join(" ");
const stopEvent = (over = {}) => ({ event: "labeled", label: { name: "release-stop" }, created_at: LATER, issue: { number: 88 }, ...over });
function archive(t, bytes = BYTES, name = NAME) {
  const dir = fs.mkdtempSync(join(tmpdir(), "release-approval-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(join(dir, name), bytes);
  return join(dir, name);
}
const approve = (file, over = {}, args = {}) => { const w = over.fetch ? over : world({ comments: [said(lineFor())], ...over });
  return on(w, (gh) => approvalProblems({ value: "on", gh, git, file, sha: A, version: VERSION, run: RUN, issue: ISSUE, ...args })); };

test("#4338: the final approval holds for exactly the file and the proof it names", async (t) => {
  const file = archive(t);
  assert.deepEqual(await approve(file), { on: true, problems: [], listed: [41, 42], line: lineFor() });
  // Other people's words, a stop set and lifted before the approval, and other labels change nothing.
  const comments = [said(lineFor({ run: "1" }), { id: 7, user: { id: 5 } }), said("RELEASE-APPROVAL withdrawn", { id: 8, user: { id: 5 } }), said(lineFor() + "\r\n"), said("Looks good.", { id: 9 })];
  const events = [stopEvent({ label: { name: "bug" } }), stopEvent({ event: "unlabeled" }), stopEvent({ created_at: EARLIER })];
  assert.deepEqual((await approve(file, { comments, events })).problems, []);
});

test("#4338: a changed byte or another proof makes the approval void", async (t) => {
  const file = archive(t);
  assert.deepEqual((await approve(archive(t, BYTES.replace("t", "T")))).problems, ["the approval is for another sha256"]);
  assert.deepEqual((await approve(archive(t, BYTES, NAME.replace("9400", "9401")))).problems, ["the approval is for another file"]);
  for (const [key, value] of [["commit", "b".repeat(40)], ["train", "900/2"], ["run", "778"]])
    assert.deepEqual((await approve(file, { comments: [said(lineFor({ [key]: value }))] })).problems, ["the approval is for another " + key]);
  assert.deepEqual((await approve(file, {}, { run: "778" })).problems, ["the approval is for another run"]);
});

test("#4338: a new stop makes the approval void, also when it is lifted again", async (t) => {
  const file = archive(t);
  const open88 = [issue(41), issue(88, { labels: labels("release-stop") })];
  assert.deepEqual((await approve(file, { open: open88, events: [stopEvent()] })).problems, ["open with the label release-stop: #88", "a stop was set after the approval: #88; approve again"]);
  assert.deepEqual((await approve(file, { events: [stopEvent()] })).problems, ["a stop was set after the approval: #88; approve again"]);
  assert.deepEqual((await approve(file, { events: [stopEvent({ created_at: AT })] })).problems, ["a stop was set after the approval: #88; approve again"]);
  assert.match((await approve(file, { open: [issue(41), outside(60)] })).problems.join("\n"), /^a report from outside has no judgement .*#60$/);
  assert.match((await approve(file, { jobs: trainJobs("transport") })).problems.join("\n"), /^the tests have no full proof/);
});

// Issue 88 got the label before the approval (10:00), was closed, and is reopened after it and closed again.
const event = (id, name, hour, label) => ({ id, event: name, created_at: `2027-01-12T${hour}:00:00Z`, ...(label ? { label: { name: label } } : {}) });
const LIFE = [event(1, "labeled", "07", "release-stop"), event(2, "closed", "08"), event(3, "reopened", "11"), event(4, "closed", "13")];
const reopening = (history, over = {}) => ({ history: { 88: history }, labelsNow: labels("release-stop"),
  events: history.map((e) => ({ ...e, issue: { number: 88 } })).reverse(), ...over });

test("#4338: a stop reopened after the approval voids it, also when it is closed again or loses its label", async (t) => {
  const file = archive(t), again = said(lineFor(), { id: 3, created_at: "2027-01-12T14:00:00Z", updated_at: "2027-01-12T14:00:00Z" });
  const removed = [...LIFE.slice(0, 3), event(5, "unlabeled", "12", "release-stop"), LIFE[3]];
  for (const over of [reopening(LIFE), reopening(removed, { labelsNow: [] })]) {
    assert.deepEqual((await approve(file, over)).problems, ["a stop was set after the approval: #88; approve again"]);
    // The old approval withdrawn and a fresh one given after all of it.
    const comments = [said(lineFor()), said("RELEASE-APPROVAL withdrawn", { id: 2 }), again];
    assert.deepEqual((await approve(file, { ...over, comments })).problems, []);
  }
  // No stop when it was reopened: never labelled, or the label was gone before. A reopening before the approval is no new one.
  for (const over of [reopening(LIFE.slice(1), { labelsNow: [] }), reopening([LIFE[0], event(5, "unlabeled", "08", "release-stop"), ...LIFE.slice(1)], { labelsNow: labels("bug") }),
    reopening(LIFE.map((e) => (e.id === 3 ? { ...e, created_at: EARLIER } : e)))])
    assert.deepEqual((await approve(file, over)).problems, []);
});

test("#4338: a reopened issue whose label history is not certain refuses", async (t) => {
  const file = archive(t), bug = event(9, "labeled", "07", "bug");
  for (const [over, why] of [
    [{ fail: ["/issues/88/events"] }, /HTTP 403/], [{ fail: ["/issues/88"] }, /HTTP 403/],
    [{ labelsNow: [] }, /does not end at the labels of today/], [{ labelsNow: {} }, /does not end at the labels of today/],
    [{ history: { 88: LIFE.slice(1) } }, /does not end at the labels of today/],
    [{ history: { 88: [...LIFE.slice(1), event(5, "unlabeled", "14", "release-stop")] }, labelsNow: [] }, /removed but never set/],
    [{ history: { 88: LIFE.slice(0, 2) } }, /the reopening is missing/],
    [{ history: { 88: [event(1, "labeled", "07"), ...LIFE.slice(1)] } }, /an event names no label/],
    [{ history: { 88: [...LIFE, ...Array.from({ length: 3000 }, () => bug)] } }, /more than 3000 events/],
    [{ events: [event(3, "reopened", "11")] }, /a reopening came without its issue/],
  ]) {
    const { problems } = await approve(file, reopening(LIFE, over));
    assert.equal(problems.length, 1, String(why));
    assert.match(problems[0], /^the stops since the approval cannot be read: /);
    assert.match(problems[0], why);
  }
});

test("#4338: a withdrawn, edited, deleted, doubled or foreign approval is void", async (t) => {
  const file = archive(t), good = said(lineFor());
  const withdrawn = said("RELEASE-APPROVAL withdrawn: the wrong archive", { id: 2, created_at: LATER, updated_at: LATER });
  for (const [comments, why] of [
    [[good, withdrawn], "the approval was withdrawn"],
    [[good, { ...withdrawn, performed_via_github_app: { slug: "x" } }], "the approval was withdrawn"],
    [[], "#50 holds no approval"],
    [[said(lineFor(), { user: { id: 5 } })], "#50 holds no approval"],
    [[said(lineFor(), { updated_at: LATER })], "the approval was edited after it was given"],
    [[good, said(lineFor(), { id: 3 })], "#50 holds 2 approvals; withdraw them, then approve one file"],
    [[said(lineFor(), { performed_via_github_app: { slug: "x" } })], "the approval was written through an app"],
    [[said(lineFor(), { performed_via_github_app: undefined })], "the approval was written through an app"],
    [[said("ok\n" + lineFor())], "the approval is not the one exact line"],
    [[said("RELEASE-APPROVAL file=" + NAME)], "the approval is not the one exact line"],
  ]) assert.deepEqual((await approve(file, { comments })).problems, ["no final approval: " + why]);
  // After a withdrawal a new approval counts.
  assert.deepEqual((await approve(file, { comments: [good, withdrawn, said(lineFor(), { id: 3, created_at: LATER, updated_at: LATER })] })).problems, []);
  // Withdrawn while the other lists are read.
  const w = world({ comments: [good] });
  w.onComments = () => { w.comments = [good, withdrawn]; };
  assert.deepEqual((await approve(file, w)).problems, ["no final approval: the approval was withdrawn"]);
  // Given only while they are read: its date was never compared with the stops.
  const late = world();
  late.onComments = () => { late.comments = [good]; };
  assert.deepEqual((await approve(file, late)).problems, ["the approval changed while it was checked"]);
});

test("#4338: an approval, a file or an event list that cannot be read completely refuses", async (t) => {
  const file = archive(t);
  const old = stopEvent({ label: { name: "bug" } });
  for (const [over, args, why] of [
    [{ commentCount: 2 }, {}, /^no final approval: the comments of #50 were not read completely$/],
    [{ fail: ["/issues/50/comments"] }, {}, /^no final approval: .*HTTP 403/],
    [{ fail: ["/issues/events"] }, {}, /^the stops since the approval cannot be read: .*HTTP 403/],
    [{ events: [stopEvent({ created_at: undefined })] }, {}, /invalid event list$/],
    [{ events: Array.from({ length: MAX_EVENT_PAGES * 100 }, () => old) }, {}, /the events do not reach back to the approval; approve again$/],
    [{}, { issue: undefined }, /^no final approval: no release issue is named$/],
    [{}, { run: undefined }, /^the file and its proof cannot be named: no release run is named$/],
    [{}, { file: undefined }, /^the file and its proof cannot be named: /],
    [{}, { file: file.replace("9400", "9499") }, /^the file and its proof cannot be named: ENOENT/],
    [{}, { version: "1.0.0-beta.9" }, /is not named ModelPlan-1\.0\.0-beta\.9-<build>-arm64\.zip/],
  ]) assert.match((await approve(file, over, args)).problems.join("\n"), new RegExp(why.source, "m"));
  const target = archive(t, BYTES, "other.zip");
  fs.rmSync(file);
  fs.symlinkSync(target, file);
  assert.match((await approve(file)).problems.join("\n"), /is not a plain file$/);
});

test("#4338: with the switch off no approval is read and nothing is refused", async () => {
  for (const value of [undefined, "", "off"]) {
    const w = world();
    assert.deepEqual(await approve("missing.zip", w, { value }), { on: false, problems: [], listed: [], line: null });
    assert.deepEqual(w.reads, []);
  }
  await assert.rejects(approve("missing.zip", {}, { value: "yes" }), /RELEASE_STOP must be on or off/);
});

test("#4338: the approval command passes while the switch is off and stops on a misspelt one", () => {
  const command = fileURLToPath(new URL("../train/release-stop-approval.mjs", import.meta.url));
  const at = (RELEASE_STOP) => spawnSync(process.execPath, [command], { encoding: "utf8", env: { PATH: process.env.PATH, RELEASE_STOP } });
  const off = at("");
  assert.deepEqual([off.status, off.stdout], [0, "RELEASE_STOP is off: no final approval is read\n"]);
  assert.equal(at("ON").status, 1);
});

test("#4460: a deployment review binds the three proofs, the file and the issue until closure", async () => {
  const { authorize, closeRelease } = await import("../train/one-yes.mjs");
  const target = issue(50, { title: "Release ModelPlan " + VERSION, state: "open" });
  const w = world({ open: [target, outside(55)] });
  const writes = [];
  await on(w, async (gh) => {
    const get = gh.get, pages = gh.pages;
    let attempt = 1;
    const jobs = [];
    gh.get = async (path) => {
      if (path === "/issues/50") return { ...target, comments: w.comments.length };
      if (path === "/actions/runs/777") return { id: 777, run_attempt: attempt, head_branch: "main",
        event: "workflow_dispatch", path: ".github/workflows/macos-update-publish.yml" };
      return get(path);
    };
    const approval = { state: "approved", user: { id: APPROVER_ID }, environments: [{ name: "macos-publish" }] };
    gh.pages = async (path, ...args) => {
      if (path.endsWith("/jobs?filter=all")) return { items: jobs, complete: true };
      if (path.endsWith("/approvals")) return { items: [approval], complete: true };
      return pages(path, ...args);
    };
    gh.post = async (path, { body }) => {
      writes.push(path);
      w.comments.push({ body, user: { id: 41898282 } });
    };
    gh.patch = async (path, fields) => {
      writes.push(path);
      Object.assign(target, fields);
    };
    const walk = async () => ({ ok: true, train: { train: { run: 900, attempt: 1 } },
      walkthrough: { id: 23, attempt: 1, conclusion: "success" } });
    const args = { gh, git, walk, value: "on", stage: "request", issue: ISSUE, run: RUN, attempt: "1", walkthrough: "23",
      candidate: { sha: A, version: VERSION, archive: "ModelPlan-" + VERSION + "-42-arm64.zip", digest: "b".repeat(64), release: "123" } };
    const { question } = await authorize(args);
    assert.equal(question, args.candidate.archive + " " + A + " " + "b".repeat(64) + " train 900/1 pass walk 23/1 pass release 123 update pending #50");
    jobs.push({ name: question, run_id: 777, run_attempt: 1, created_at: AT, status: "in_progress" });
    const check = (over = {}) => authorize({ ...args, stage: "prerelease", ...over });
    await check();
    await assert.rejects(check({ value: "off" }), /off/);
    await assert.rejects(check({ candidate: { ...args.candidate, digest: "c".repeat(64) } }), /exact question/);
    await assert.rejects(check({ walk: async () => ({ ...await walk(), ok: false }) }), /walkthrough/);
    approval.state = "rejected";
    await assert.rejects(check(), /review/);
    approval.state = "approved";
    jobs[0].status = "completed";
    jobs[0].conclusion = "success";
    attempt = 2;
    args.attempt = "2";
    await check({ stage: "upload" });
    await assert.rejects(check({ stage: "upload", candidate: { ...args.candidate, digest: "d".repeat(64) } }), /exact question/);
    w.comments.push({ user: { id: APPROVER_ID }, body: "RELEASE-APPROVAL withdrawn", updated_at: LATER });
    await assert.rejects(check(), /withdrawn/);
    w.comments.pop();
    w.events.push(stopEvent());
    await assert.rejects(check(), /release-stop since/);
    w.events.pop();
    target.title = "Release ModelPlan 1.0.0-beta.9";
    await assert.rejects(check(), /wrong release issue/);
    target.title = "Release ModelPlan " + VERSION;
    const read = gh.get;
    gh.get = async (path) => path === "/issues/50" ? { ...target, comments: 1 } : read(path);
    await assert.rejects(check(), /incomplete/);
    gh.get = read;
    assert.deepEqual(writes, []);
    for (let retry = 0; retry < 2; retry++) {
      args.attempt = String(++attempt);
      const { item } = await check({ stage: "close" });
      await closeRelease(gh, item, ISSUE, VERSION, RUN);
    }
    assert.deepEqual(writes, ["/issues/50/comments", "/issues/50"]);
    assert.equal(target.state, "closed");
    assert.match(w.comments[0].body, /actions\/runs\/777$/);
  });
});
