// SPDX-License-Identifier: MIT
// #3183: a data mirror passes the merge gate because its data/ is byte for byte the published release, not because a model reviewed it.
// Every case runs the real comparison on a real commit and hands its answer to the gate's own rules.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { after } from "node:test";
import { SOURCE, manifestOf, readMirror, readme, sha256 } from "../merge-gates/open-data.mjs";
import * as R from "../merge-gates/rules.mjs";

const repo = "modelplan/modelplan", BOT = { ...R.DATA_SYNC.bot, type: "Bot" }, RUN = 4242, VERSION = "1.2.3";
const dir = mkdtempSync(join(tmpdir(), "mirror-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
git("init", "-q");

const file = (path, content) => ({ path, content, sha256: sha256(content), description: `about ${path}`, license: "CC-BY-SA-4.0" });
const release = (files, version = VERSION) => ({ schemaVersion: 1, version, license: { id: "CC-BY-SA-4.0", url: "https://x" }, files });
const OLD_README = "# Data\n<!-- files:start -->\nold\n<!-- files:end -->\nend\n";
const published = release([file("data/a.json", '{"price":20}\n'), file("data/sub/b.json", '{"é":1}\n')]);
// A commit whose data/ holds exactly these files; null removes one, { target } is a symbolic link.
function commit(files, parent) {
  rmSync(join(dir, "data"), { recursive: true, force: true });
  for (const [path, content] of Object.entries(files)) {
    if (content === null) continue;
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    if (content.target) symlinkSync(content.target, join(dir, path));
    else writeFileSync(join(dir, path), content);
  }
  git("add", "-A");
  return git("commit-tree", git("write-tree"), "-m", "x", ...(parent ? ["-p", parent] : []));
}
const main = commit({ "data/README.md": OLD_README, "data/LICENSE": "license\n", "data/manifest.json": "{}\n", "data/a.json": '{"price":10}\n', "data/gone.json": "{}\n" });
// What data-sync.mjs writes for a release.
const mirrored = (bundle = published) => ({ ...Object.fromEntries(bundle.files.map((f) => [f.path, f.content])),
  "data/README.md": readme(OLD_README, bundle), "data/LICENSE": "license\n", "data/manifest.json": manifestOf(bundle) });
const serve = (bundle, calls = []) => async (url, options) => { calls.push([url, options]); return { ok: true, status: 200, json: async () => structuredClone(bundle) }; };

const merge = (head, lane = "") => ({ id: 1, user: R.TRUSTED, body: `VERDICT: merge @ ${head}${lane && ` (${lane})`}`, created_at: "2026-12-18T02:00:00Z", updated_at: "2026-12-18T02:00:00Z" });
// The gate's answer for one head. compare: false is the gate without the comparison. at: look again at an earlier head.
// history: the statuses on each head, newest first, as GitHub lists them.
async function gate({ change = {}, bundle = published, fetcher = serve(bundle), version = VERSION, ref = `data/sync-${version}-${RUN}`, localScope = "off", labels = [],
  codex = null, codexAutoReview = false, comments = () => [], checks = ["ci", "repo-checks"], compare = true, user = BOT, at = null, history = {} } = {}) {
  const head = at ?? commit({ ...mirrored(), ...change }, main);
  const gh = { all: async (path) => history[/^\/commits\/([0-9a-f]{40})\/statuses$/.exec(path)[1]] ?? [] };
  const pr = { number: 7, state: "open", draft: false, title: "Data", body: "", labels, user, created_at: "2026-12-18T01:00:05Z",
    head: { sha: head, ref, repo: { full_name: repo } }, base: { ref: "main", sha: main, repo: { full_name: repo } } };
  const files = git("diff", "--name-only", "--no-renames", main, head).split("\n").map((filename) => ({ filename }));
  const run = { id: RUN, path: R.DATA_SYNC.workflow, event: "schedule", head_branch: "main", head_sha: main, created_at: "2026-12-18T01:00:00Z", updated_at: "2026-12-18T01:02:00Z",
    repository: { full_name: repo }, head_repository: { full_name: repo } };
  const sync = { run, commit: { sha: head, author: BOT, parents: [{ sha: main }] } };
  if (compare) sync.mirror = await readMirror({ cwd: dir, gh, head, parent: main, version: R.mirrorVersion(pr), fetcher });
  const runs = checks.map((name, i) => ({ id: i + 1, path: `.github/workflows/${name}.yml`, head_sha: head, event: "workflow_dispatch", head_branch: ref,
    head_repository: { full_name: repo }, pull_requests: [], status: "completed", conclusion: "success", created_at: "2026-12-18T01:03:00Z" }));
  return R.evaluatePr({ pr, items: R.feed(comments(head)), files, runs, statuses: [], verifiedEdge: () => false, conf: R.parseDesignConf(""), sync, localScope, codex, codexAutoReview });
}

test("a mirror that equals the published release passes without a model's review, in every review scope", async () => {
  for (const localScope of ["off", "minimal", "product", null]) {
    const r = await gate({ localScope });
    assert.equal(r.state, R.SUCCESS, `${localScope}: ${r.why}`);
    assert.match(r.why, /byte for byte release 1\.2\.3/);
    assert.notEqual((await gate({ localScope, compare: false })).state, R.SUCCESS, `${localScope}: without the comparison it needs a review`);
  }
});

test("the release is read from the published address, without any credential", async () => {
  const calls = [];
  await gate({ fetcher: serve(published, calls) });
  assert.deepEqual(calls.map(([url, o]) => [url, Object.keys(o.headers)]), [[SOURCE, ["user-agent"]]]);
});

// Each refusal holds beside a trusted merge and a clean Codex review, so nothing but the comparison closes the gate.
const reviewed = { codex: { state: "pass" }, comments: (head) => [merge(head)] };
const forged = release([file("data/a.json", '{"price":21}\n'), published.files[1]]);
for (const [name, over, why] of [
  ["one changed byte", { change: { "data/a.json": '{"price":21}\n' } }, /data\/a\.json differs from release 1\.2\.3/],
  ["one changed byte that the head's own manifest agrees with", { change: { "data/a.json": '{"price":21}\n', "data/manifest.json": manifestOf(forged) } }, /data\/a\.json differs from release 1\.2\.3 \(and 1 more\)/],
  ["a byte that is no valid text", { change: { "data/sub/b.json": Buffer.from([0x7b, 0xff, 0x7d]) } }, /data\/sub\/b\.json differs/],
  ["a file the release does not hold", { change: { "data/extra.json": "{}\n" } }, /data\/extra\.json is not in release 1\.2\.3/],
  ["a file the release dropped and the mirror kept", { change: { "data/gone.json": "{}\n" } }, /data\/gone\.json is not in release/],
  ["a removed file", { change: { "data/sub/b.json": null } }, /data\/sub\/b\.json is missing, release 1\.2\.3 has it/],
  ["a renamed file", { change: { "data/sub/b.json": null, "data/sub/c.json": published.files[1].content } }, /data\/sub\/b\.json is missing.*\(and 1 more\)/],
  ["a link in place of a file", { change: { "data/a.json": { target: "sub/b.json" } } }, /data\/a\.json is not a plain file \(mode 120000\)/],
  ["a manifest that is not the release's", { change: { "data/manifest.json": manifestOf(published) + "\n" } }, /data\/manifest\.json differs/],
  ["README text that is neither main's nor the release's table", { change: { "data/README.md": readme(OLD_README, published) + "more\n" } }, /data\/README\.md differs/],
  ["a changed LICENSE", { change: { "data/LICENSE": "other\n" } }, /data\/LICENSE differs/],
  ["a release that is no longer the published one", { bundle: release(published.files, "1.2.4") }, /release 1\.2\.3 cannot be read: open-data\.json now holds 1\.2\.4/],
  ["a branch that names no release", { ref: `data/sync-latest-${RUN}` }, /names no release version/],
]) test(`${name} keeps the gate closed`, async () => {
  assert.equal((await gate({ ...reviewed, ...over, compare: false })).state, R.SUCCESS, "only the comparison refuses it");
  for (const localScope of ["off", "product"]) {
    const r = await gate({ ...reviewed, ...over, localScope });
    assert.equal(r.state, R.FAILURE, r.why);
    assert.match(r.why, why);
  }
});

test("a release that cannot be read keeps the gate closed, to be read again", async () => {
  const bad = structuredClone(published);
  bad.files[0].content = "tampered";
  for (const [fetcher, why] of [
    [async () => { throw new Error("network down"); }, /release 1\.2\.3 cannot be read from open-data\.json: network down/],
    [async () => ({ ok: false, status: 503 }), /HTTP 503/],
    [serve(bad), /data\/a\.json does not match its sha256/],
    [serve({ version: VERSION }), /unknown format/],
  ]) {
    const r = await gate({ ...reviewed, fetcher });
    assert.equal(r.state, R.PENDING, r.why);
    assert.match(r.why, why);
  }
  const once = [async () => ({ ok: false, status: 503 }), serve(published)];
  assert.equal((await gate({ fetcher: (...a) => once.shift()(...a) })).state, R.SUCCESS, "one failed read is tried again");
});

test("an equal mirror still needs its checks and origin, and a block or a high-risk label still counts", async () => {
  assert.equal((await gate({ checks: ["ci"] })).state, R.PENDING);
  assert.equal((await gate({ user: { login: "someone", id: 5 } })).state, R.FAILURE);
  assert.equal((await gate({ comments: (head) => [{ ...merge(head), body: `VERDICT: block @ ${head} (macrevb)` }] })).state, R.FAILURE);
  assert.equal((await gate({ codex: { state: "block", why: "P1" } })).state, R.FAILURE);
  const risky = await gate({ localScope: "product", labels: [{ name: "high-risk" }], codexAutoReview: true });
  assert.notEqual(risky.state, R.SUCCESS, "a person asked for the two reviews");
});

test("#3645: a high-risk mirror needs both reviews even with local review scope off", async () => {
  const risky = { labels: [{ name: "high-risk" }], codexAutoReview: true };
  const clean = { codex: { state: "pass" } };
  const local = { comments: (head) => [merge(head, "macrevb")] };
  assert.notEqual((await gate(risky)).state, R.SUCCESS);
  assert.notEqual((await gate({ ...risky, ...clean })).state, R.SUCCESS);
  assert.notEqual((await gate({ ...risky, ...local })).state, R.SUCCESS);
  assert.equal((await gate({ ...risky, ...local, ...clean })).state, R.SUCCESS);
});

const GATE = { login: "modelplan-gates[bot]", id: 364911924 };
// A verdict as the gate publishes it.
const status = (why, over = {}) => ({ context: R.CONTEXT, state: "success", creator: GATE, description: R.description(why), ...over });
const newer = release(published.files, "1.2.4");

test("#3322: a proven head keeps its proof after a newer release, and the source is not read again", async () => {
  // Whatever the first verdict is, its status begins with the proof, so the 140 characters never cut it.
  for (const first of [{}, { checks: [] }, { comments: (head) => [{ ...merge(head), body: `VERDICT: block @ ${head} (macrevb)` }] },
    { localScope: "product", labels: [{ name: "high-risk" }], codexAutoReview: true }]) {
    const before = await gate(first), calls = [];
    // A later status without the proof, such as a hold, does not take the record away.
    const history = { [before.head]: [status("#7 is draft, held, overlapping or closed", { state: "pending" }), status(before.why, { state: before.state })] };
    const later = await gate({ ...first, at: before.head, history, fetcher: serve(newer, calls) });
    assert.equal(later.state, before.state, later.why);
    assert.deepEqual(calls, [], before.why);
  }
});

test("#3322: a head the gate never proved stays red once a newer release is published", async () => {
  const red = await gate({ bundle: newer });
  const proof = "data/ is byte for byte release";
  for (const history of [
    {},
    { [red.head]: [status(red.why, { state: "failure" })] },
    { [red.head]: [status(`${proof} 1.2.2; tier 0: gates pass`), status(`${proof} 1.2.31; tier 0: gates pass`)] },
    { [red.head]: [status(`changes requested by ${proof} 1.2.3; x`)] },
    { [main]: [status(`${proof} 1.2.3; tier 0: gates pass`)] },
  ]) {
    const r = await gate({ at: red.head, history, bundle: newer });
    assert.equal(r.state, R.FAILURE, r.why);
    assert.match(r.why, /^data mirror not proven: .*open-data\.json now holds 1\.2\.4/);
  }
});

test("#3322: the same text from another author or under another context is not believed", async () => {
  const proven = await gate();
  assert.equal(proven.state, R.SUCCESS, proven.why);
  const at = proven.head, again = (over) => gate({ at, history: { [at]: [status(proven.why, over)] }, bundle: newer });
  assert.equal((await again({})).state, R.SUCCESS, "the gate's own record holds");
  for (const over of [{ creator: BOT }, { creator: R.TRUSTED }, { creator: { ...GATE, id: 5 } }, { creator: { ...GATE, login: "someone" } }, { creator: null }, { context: "repo gate" }]) {
    const r = await again(over);
    assert.equal(r.state, R.FAILURE, JSON.stringify(over));
    assert.match(r.why, /now holds 1\.2\.4/);
  }
});

test("#3322: the gate's evaluator hands the comparison its client, so it can read the record", () => {
  assert.match(readFileSync(new URL("../merge-gates/evaluate.mjs", import.meta.url), "utf8"), /sync\.mirror = await readMirror\(\{ cwd, gh, head, /);
});
