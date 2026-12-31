// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { baseline, elapsed, heartbeat, manifest, observations, publish, referenceWatch } from "../cli-release.mjs";

const hour = 3600000, now = Date.parse("2026-12-31T12:00:00Z");
const at = hours => new Date(now - hours * hour).toISOString();
const base = { sha: "a".repeat(40), published: now - 48 * hour };
const middle = "b".repeat(40), sha = "c".repeat(40);
const subject = { previous: "v0.5.99", tag: "v0.5.100", sha };
const run = {
  id: 44, run_attempt: 1, head_sha: sha, head_repository: { full_name: "modelplan/modelplan" },
  path: ".github/workflows/release.yml", head_branch: "main", event: "schedule",
  created_at: at(2), status: "completed", conclusion: "success",
};

test("a missed tick alarms independently and a later successful tick clears it", async () => {
  const plan = { name: "plan", run_id: run.id, run_attempt: 1, head_sha: sha,
    status: "completed", conclusion: "success", completed_at: at(1) };
  const check = (runs, time, jobs = [plan]) => heartbeat({
    pages: async (path, key) => ({ complete: true, items: key === "workflow_runs" ? runs : jobs }),
  }, time);
  await check([run], now);
  await assert.rejects(check([], now));
  await assert.rejects(check([run], now + 7 * hour));
  await assert.rejects(check([run], now, []));
  await assert.rejects(check([run], now, [{ ...plan, conclusion: "skipped" }]));
  for (const wrong of [{ event: "workflow_dispatch" }, { head_branch: "other" }, { run_attempt: 2 },
    { conclusion: "failure" }, { status: "queued" }, { created_at: at(-1) }]) {
    await assert.rejects(check([{ ...run, ...wrong }], now));
  }
  await check([run, { ...run, id: 45, created_at: at(-6) }], now + 7 * hour,
    [{ ...plan, run_id: 45, completed_at: at(-6.5) }]);
});

test("only a successful first-attempt observation from the scheduled release can start the clock", async () => {
  const tick = { ...run, created_at: at(26) };
  const job = { name: "Observe " + base.sha + " " + middle, run_id: tick.id, run_attempt: 1,
    head_sha: tick.head_sha, status: "completed", conclusion: "success", completed_at: at(25) };
  const read = (record, result) => observations({
    pages: async (path, key) => {
      if (key === "workflow_runs") {
        assert.match(path, /^\/actions\/workflows\/release.yml\/runs\?event=schedule&branch=main/);
        return { complete: true, items: [record] };
      }
      assert.equal(path, "/actions/runs/44/attempts/1/jobs");
      return { complete: true, items: [result] };
    },
  }, now);
  assert.deepEqual(await read(tick, job), [{ base: base.sha, sha: middle, at: now - 25 * hour }]);
  for (const wrong of [{ run_attempt: 2 }, { conclusion: "failure" }, { event: "pull_request" },
    { head_branch: "other" }, { path: ".github/workflows/other.yml" }]) {
    assert.deepEqual(await read({ ...tick, ...wrong }, job), []);
  }
  for (const wrong of [{ name: "Observe" }, { run_id: 43 }, { head_sha: middle }, { run_attempt: 2 },
    { conclusion: "skipped" }, { completed_at: undefined }]) {
    assert.deepEqual(await read(tick, { ...job, ...wrong }), []);
  }
});

test("only a continuous difference observed for over a day is due", () => {
  const observation = { base: base.sha, sha: middle, at: now - 25 * hour };
  const input = { base, sha, now, observations: [observation], history: () => [sha, middle],
    tree: commit => commit === base.sha ? "old" : "new" };
  assert(elapsed(input));
  assert(!elapsed({ ...input, observations: [] }));
  assert(!elapsed({ ...input, now: observation.at + 24 * hour }));
  assert(!elapsed({ ...input, base: { ...base, published: now - 20 * hour } }));
  assert(!elapsed({ ...input, history: () => [sha] }));
  assert(!elapsed({ ...input, history: () => [sha, "revert", middle], tree: c => c === sha ? "new" : "old" }));
  assert(!elapsed({ ...input, tree: () => "same" }));
});

test("published stable versions only, numeric ordering and exact tag proof", async () => {
  const stable = { tag_name: "v0.5.99", published_at: at(48), draft: false, prerelease: false, target_commitish: base.sha };
  const gh = {
    pages: async () => ({ complete: true, items: [
      { ...stable, tag_name: "v0.5.101", draft: true }, { ...stable, tag_name: "v1.0.0", prerelease: true },
      { ...stable, tag_name: "macos-v2.0.0" }, { ...stable, tag_name: "v0.5.9", published_at: at(72) }, stable,
    ] }),
    get: async path => ({ ref: "refs/tags/v0.5.99", object: { type: "commit", sha: base.sha } }),
  };
  assert.equal((await baseline(gh)).next, subject.tag);
  await assert.rejects(baseline({ ...gh, pages: async () => ({ items: [stable], complete: false }) }));
  await assert.rejects(baseline({ ...gh, get: async () => ({ ref: "refs/tags/v0.5.99", object: { type: "commit", sha } }) }));
});

test("the current status belongs to the exact subject and owner and is at most 24 hours old", async () => {
  const status = { state: "success", context: "reference-watch", created_at: at(24),
    creator: { login: "guanbear", id: 11829005, type: "User" } };
  const check = result => referenceWatch({ get: async path => {
    assert.equal(path, "/commits/" + sha + "/status");
    return result;
  } }, sha, () => now);
  await check({ sha, statuses: [status] });
  for (const wrong of [{ state: "pending" }, { state: "failure" }, { context: "other" },
    { created_at: at(25) }, { created_at: at(-1) }, { created_at: "invalid" },
    { creator: { ...status.creator, login: "other" } }, { creator: { ...status.creator, id: 123 } }]) {
    await assert.rejects(check({ sha, statuses: [{ ...status, ...wrong }] }));
  }
  for (const result of [{ sha }, { sha, statuses: [] }, { sha: middle, statuses: [status] },
    { sha, statuses: [{ ...status, state: "failure" }, status] }]) await assert.rejects(check(result));
});

function build(t) {
  const dir = mkdtempSync(join(tmpdir(), "release-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let checksums = "";
  for (const platform of ["darwin_amd64", "darwin_arm64", "linux_amd64", "linux_arm64", "windows_amd64", "windows_arm64"]) {
    const name = "modelplan_" + platform + (platform.startsWith("windows") ? ".zip" : ".tar.gz");
    writeFileSync(join(dir, name), platform);
    checksums += createHash("sha256").update(platform).digest("hex") + "  " + name + "\n";
  }
  writeFileSync(join(dir, "checksums.txt"), checksums);
  return dir;
}

test("publication waits for the checked draft, rechecks proof and reads the public release and tag", async t => {
  const assets = manifest(build(t));
  async function replay({ auto = true, badDraft, badPublic, badProof } = {}) {
    const calls = [];
    let release;
    const gh = {
      post: async (path, request) => {
        calls.push("draft");
        assert.equal(request.draft, true);
        assert.equal(request.target_commitish, sha);
        release = { ...request, id: 12, published_at: null, assets: [] };
        return release;
      },
      patch: async (path, request) => {
        calls.push("publish");
        assert.equal(path, "/releases/12");
        assert.equal(request.target_commitish, sha);
        assert.equal(request.draft, false);
        release = { ...release, ...request, published_at: at(0) };
      },
      get: async path => {
        if (path === "/git/ref/tags/" + subject.tag) {
          calls.push("tag");
          return { ref: "refs/tags/" + subject.tag, object: { type: "commit", sha: badPublic === "tag" ? middle : sha } };
        }
        calls.push(release.draft ? "draft read" : "public read");
        assert.equal(path, release.draft ? "/releases/12" : "/releases/tags/" + subject.tag);
        return { ...release, ...(release.draft ? badDraft : badPublic) };
      },
    };
    const run = publish(gh, subject, assets, {
      auto, prove: async id => {
        calls.push("proof");
        if (id && badProof) throw Error("review expired");
      },
      upload: async (id, a) => {
        assert.equal(id, 12);
        release.assets.push({ name: a.name, digest: a.digest, size: a.bytes.length, state: "uploaded" });
      },
    });
    if (badDraft || badPublic || badProof) await assert.rejects(run);
    else await run;
    return calls;
  }
  const draft = ["proof", "draft", "draft read"];
  assert.deepEqual(await replay({ auto: false }), draft);
  assert.deepEqual(await replay(), [...draft, "proof", "publish", "public read", "tag"]);
  for (const badDraft of [{ assets: [] }, { target_commitish: middle }, { draft: false }, { id: 13 }]) {
    assert.deepEqual(await replay({ badDraft }), draft);
  }
  assert.deepEqual(await replay({ badProof: true }), [...draft, "proof"]);
  await replay({ badPublic: { assets: [] } });
  await replay({ badPublic: "tag" });
});

test("missing or corrupted build evidence stops before draft creation", t => {
  const dir = build(t);
  writeFileSync(join(dir, "modelplan_linux_amd64.tar.gz"), "wrong");
  assert.throws(() => manifest(dir));
  rmSync(join(dir, "checksums.txt"));
  assert.throws(() => manifest(dir));
});

test("pin preparation binds unmodified consent bytes and the helper to the release", () => {
  // Replace the network and sandbox, keeping the real archive and provenance checks.
  execFileSync("python3", ["-B", "-c", String.raw`
import io, json, runpy, tarfile, tempfile
from pathlib import Path
from unittest.mock import patch

m = runpy.run_path("scripts/cli-release-pin.py")
version = json.loads((m["NATIVE"] / "consent-cli-pin.json").read_text())["version"]
preview = (m["FIXTURES"] / ("consent-v" + version + "-synthetic.json")).read_bytes()
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    name = m["NAME"] + ".tar.gz"
    with tarfile.open(root / name, "w:gz") as tar:
        member = tarfile.TarInfo(m["NAME"] + "/modelplan")
        member.size = 4
        tar.addfile(member, io.BytesIO(b"test"))
    archive = m["digest"]((root / name).read_bytes())
    (root / "checksums.txt").write_text(archive + "  " + name + "\n")
    def fetch(url, timeout):
        return (root / url.split("/")[-1]).open("rb")
    def sandbox(directory, args, upgrade=False):
        if upgrade:
            (directory / "state" / "test").write_bytes(b"synthetic")
        return preview
    fixture = root / "fixtures"
    fixture.mkdir()
    upgrade = root / "upgrade"
    upgrade.mkdir()
    check = root / "test.py"
    check.write_text(m["TEST"].read_text())
    with patch.dict(m["capture"].__globals__, FIXTURES=fixture, UPGRADE=upgrade, TEST=check, sandbox=sandbox, urlopen=fetch):
        m["capture"]("v9.9.9", "a"*40, root)
        evidence = json.loads((fixture / "consent-v9.9.9-provenance.json").read_text())
        assert evidence["rawSourceHelperSHA256"] == m["digest"](b"test")
        assert evidence["sourceArchiveSHA256"] == archive
        assert evidence["outputSHA256"] == m["digest"](preview)
        assert evidence["sourceCommit"] in check.read_text()
        assert (fixture / "consent-v9.9.9-synthetic.json").read_bytes() == preview
        assert (upgrade / "v9.9.9" / "test").exists()
    with patch.dict(m["helper"].__globals__, urlopen=lambda *a, **kw: io.BytesIO(b"wrong")):
        try:
            m["helper"]("https://example.invalid", root, root)
        except ValueError:
            pass
        else:
            raise AssertionError("wrong public bytes accepted")
    for change in [{"mode":"on"}, {"tools":[]}, {"scopes":[]}]:
        try:
            m["validate_preview"](json.dumps({**json.loads(preview), **change}))
        except ValueError:
            continue
        raise AssertionError("unsafe preview accepted")
`], { cwd: new URL("../../", import.meta.url) });
});
