// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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

const repo = fileURLToPath(new URL("../..", import.meta.url));
const script = join(repo, "scripts/release-policy.mjs");

function fixture(run) {
  const root = mkdtempSync(join(tmpdir(), "release-policy-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe", encoding: "utf8" });
  const put = (file, text) => {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  };
  const commit = (message, file, text) => {
    put(file, text);
    git("add", ".");
    git("commit", "-m", message);
  };
  const pullRequest = (ref, labels = []) => {
    put(".git/event.json", JSON.stringify({ pull_request: { head: { ref }, labels } }));
    return { GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: join(root, ".git/event.json") };
  };
  try {
    git("init", "-b", "main");
    git("config", "user.name", "Policy test");
    git("config", "user.email", "policy-test@example.invalid");
    for (const [file, text] of Object.entries(before)) put(file, text);
    git("add", ".");
    git("commit", "-m", "base");
    run({ root, git, commit, pullRequest });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("a multi-commit PR is compared as a whole against the current base of its merge commit", () => {
  fixture(({ root, git, commit, pullRequest }) => {
    // Sections far enough apart that the base and a PR can change different ones without a conflict.
    const history = "## Unreleased\n\n\n\n\n## CLI v0.5.91\n\n- Previous release.\n";
    commit("history", "CHANGELOG.md", history);
    git("switch", "-c", "edits");
    commit("edit release history", "CHANGELOG.md", history.replace("Previous", "Edited"));
    commit("later work", "docs/later.md", "Later.");
    git("switch", "-c", "clean", "main");
    commit("first", "changelog.d/first.md", "First.");
    commit("temporary edit", "CHANGELOG.md", "## Temporary\n");
    commit("undo it", "CHANGELOG.md", history);
    // The base moves after both branches fork: its release collation must not count against either PR.
    git("switch", "main");
    commit("release on main", "CHANGELOG.md", history.replace("## Unreleased", "## Unreleased\n\n- Collated on main."));
    const base = git("rev-parse", "HEAD").trim();
    const merge = branch => {
      git("switch", "--detach", base);
      git("merge", "--no-ff", branch, "-m", "PR merge commit");
    };
    merge("clean");
    assert.deepEqual(checkReleasePolicy(root, pullRequest("clean")), []);
    merge("edits");
    assert.match(checkReleasePolicy(root, pullRequest("edits"))[0], /CHANGELOG.md/);
    assert.match(checkReleasePolicy(root, pullRequest("release-policy-fix"))[0], /CHANGELOG.md/);
    assert.deepEqual(checkReleasePolicy(root, pullRequest("release/v0.5.91")), []);
    assert.deepEqual(checkReleasePolicy(root, pullRequest("edits", [{ name: "release-candidate" }])), []);
    const run = env => execFileSync(process.execPath, [script], { cwd: root, stdio: "pipe", env: { ...process.env, ...env } });
    assert.throws(() => run(pullRequest("edits")), error => /CHANGELOG.md/.test(String(error.stderr)));
    run({ GITHUB_EVENT_NAME: "merge_group" });
  });
});

test("a shallow checkout of a PR head passes the shared source policy, which needs no git history", () => {
  const root = mkdtempSync(join(tmpdir(), "release-policy-shallow-"));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe", encoding: "utf8" });
  try {
    // As u10-candidate.yml does: one commit, the PR head itself, no parent and no origin/main.
    git("init");
    git("fetch", "--depth=1", pathToFileURL(repo).href, "HEAD");
    git("checkout", "--detach", "FETCH_HEAD");
    assert.throws(() => git("rev-parse", "--verify", "HEAD^1"));
    const event = join(root, ".git/event.json");
    writeFileSync(event, JSON.stringify({ pull_request: { head: { ref: "ordinary" }, labels: [] } }));
    const env = { ...process.env, GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: event };
    execFileSync(process.execPath, ["scripts/check-source-policy.mjs"], { cwd: root, stdio: "pipe", env });
    // The comparison itself cannot run there, and must fail instead of passing without a base.
    assert.throws(() => checkReleasePolicy(root, env), /HEAD\^1/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("only repo-checks.yml runs the release comparison, from a full-history checkout", () => {
  const dir = join(repo, ".github/workflows");
  const callers = readdirSync(dir).filter(file => /node scripts\/release-policy\.mjs/.test(readFileSync(join(dir, file), "utf8")));
  assert.deepEqual(callers, ["repo-checks.yml"]);
  assert.match(readFileSync(join(dir, "repo-checks.yml"), "utf8"), /fetch-depth: 0/);
});
