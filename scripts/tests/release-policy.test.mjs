// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkReleasePolicy, releaseProblems } from "../release-policy.mjs";

const plugin = "claude-code/.claude-plugin/plugin.json";
const lock = "codex/package-lock.json";
const pin = "codex/cli-pin.json";
const native = "desktop/native/consent-cli-pin.json";
const versions = [plugin, "codex/.codex-plugin/plugin.json", "codex/package.json", lock];
const manifest = version => JSON.stringify({ version });
const lockfile = version => JSON.stringify({ version, packages: { "": { version } } });
const before = {
  ...Object.fromEntries(versions.map(file => [file, manifest("1.0.0")])),
  [lock]: lockfile("1.0.0"),
  [pin]: manifest("0.5.91"),
  [native]: manifest("0.5.91"),
  "CHANGELOG.md": "## Unreleased\n\n## CLI v0.5.91\n\n- Previous release.\n",
};
const problems = (changes, release = false) => releaseProblems(file => before[file], file => ({ ...before, ...changes })[file], release);

test("ordinary PRs can add fragments and edit dependencies", () => {
  assert.deepEqual(problems({ "changelog.d/new.md": "New feature.", "codex/package.json": JSON.stringify({ version: "1.0.0", dependencies: { zod: "2" } }) }), []);
});

test("ordinary PRs cannot edit collated changelog or coordinated versions", () => {
  assert.match(problems({ "CHANGELOG.md": before["CHANGELOG.md"].replace("Previous", "Edited") })[0], /changelog.d fragment/);
  for (const file of versions) {
    assert.match(problems({ [file]: file === lock ? lockfile("1.0.1") : manifest("1.0.1") })[0], /coordinated plugin versions/);
  }
  assert.throws(() => problems({ [lock]: JSON.stringify({ version: "1.0.0", packages: { "": { version: "1.0.1" } } }) }), /root package version/);
});

test("release changes may collate and bump versions without changing the CLI pin", () => {
  assert.deepEqual(problems({ "CHANGELOG.md": "## CLI v0.5.91\n- Release.\n", [plugin]: manifest("1.0.1") }, true), []);
});

test("a CLI pin change permits collation only with all required plugin increases", () => {
  const changes = { [pin]: manifest("0.5.92"), "CHANGELOG.md": "## CLI v0.5.92\n- Release.\n" };
  assert.equal(problems(changes).length, versions.length);
  assert.equal(problems(changes, true).length, versions.length);
  for (const file of versions) changes[file] = file === lock ? lockfile("1.0.1") : manifest("1.0.1");
  assert.deepEqual(problems(changes), []);
  assert.match(problems({ ...changes, [plugin]: manifest("0.9.9") })[0], /increase the plugin version/);
});

test("native CLI pin changes also permit release metadata", () => {
  assert.deepEqual(problems({ [native]: manifest("0.5.92"), "CHANGELOG.md": "## CLI v0.5.92\n- Release.\n" }), []);
});


test("the source policy compares the whole local PR and the CI merge commit against their base", () => {
  const root = mkdtempSync(join(tmpdir(), "release-policy-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe", encoding: "utf8" });
  const put = (file, text) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  try {
    git("init", "-b", "main");
    git("config", "user.name", "Policy test");
    git("config", "user.email", "policy-test@example.invalid");
    for (const [file, text] of Object.entries(before)) put(file, text);
    git("add", ".");
    git("commit", "-m", "base");
    git("update-ref", "refs/remotes/origin/main", "HEAD");
    git("switch", "-c", "ordinary");
    put("CHANGELOG.md", "## CLI v0.5.91\n- Edited.\n");
    git("commit", "-am", "edit release history");
    git("commit", "--allow-empty", "-m", "unrelated later commit");
    assert.match(checkReleasePolicy(root, {})[0], /CHANGELOG.md/);
    git("switch", "main");
    git("merge", "--no-ff", "ordinary", "-m", "PR merge commit");
    const event = join(root, "event.json");
    const env = { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: event };
    const setEvent = (ref, labels = []) => put("event.json", JSON.stringify({ pull_request: { head: { ref }, labels } }));
    setEvent("ordinary");
    assert.match(checkReleasePolicy(root, env)[0], /CHANGELOG.md/);
    setEvent("release-policy-fix");
    assert.match(checkReleasePolicy(root, env)[0], /CHANGELOG.md/);
    setEvent("release/v0.5.91");
    assert.deepEqual(checkReleasePolicy(root, env), []);
    setEvent("ordinary", [{ name: "release-candidate" }]);
    assert.deepEqual(checkReleasePolicy(root, env), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
