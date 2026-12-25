// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { findRouteContracts, replayPassed, routeContracts } from "../merge-gates/route-contracts.mjs";
import { selectChecks } from "../preflight.mjs";
import { portTouch } from "../merge-gates/rules.mjs";

test("D702 selects route tests for their own adapter and shared reader code", () => {
  const ids = (files) => findRouteContracts(files).map(({ id }) => id);
  const all = routeContracts.map(({ id }) => id);
  assert.deepEqual(ids(["cli/internal/quota/zcode_login.go"]), ["zcode.signin"]);
  for (const path of ["cli/internal/readers/admission.go", "cli/internal/rows/build.go", "cli/internal/appserver/refresh.go"]) {
    assert.equal(portTouch([path]), true);
    assert.deepEqual(ids([path]), all);
  }
  assert.deepEqual(ids(["cli/internal/appserver/plugin.go", "docs/readers/zai.md"]), []);
  assert.ok(selectChecks({ changed: ["cli/internal/rows/build.go"], goAvailable: true })
    .some(({ name }) => name === "reader route contracts"));
});

test("D702 requires a passing selected test, not a package exit or a skipped replay", () => {
  const event = (Action, Test) => JSON.stringify({ Action, Test });
  const events = [event("pass"), event("skip", "TestReplay/route"), event("pass", "TestReplay/other")];
  assert.equal(replayPassed(events.join("\n"), "TestReplay/route"), false);
  assert.equal(replayPassed([...events, event("pass", "TestReplay/route/sample")].join("\n"), "TestReplay/route"), true);
  assert.equal(replayPassed(event("fail", "TestReplay/route"), "TestReplay/route"), false);
});

test("#2966: the CI step selects routes from the pull request's own files, not from its older base.sha", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "route-base-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = new URL("../../", import.meta.url).pathname, reader = "cli/internal/quota/zcode_login.go";
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.test", ...args], { encoding: "utf8" }).trim();
  const commit = (path, text) => { writeFileSync(join(dir, path), text); git("add", "."); git("commit", "-qm", path); return git("rev-parse", "HEAD"); };
  for (const path of ["scripts/merge-gates/route-contracts.mjs", "scripts/merge-gates/reference-map.json", "cli/internal/quota/routes.registry.json"]) cpSync(join(root, path), join(dir, path));
  git("init", "-qb", "main");
  const base = commit(reader, "old"), main = commit(reader, "new");
  const step = readFileSync(join(root, ".github/workflows/ci.yml"), "utf8").split("- name: Reader route contracts\n")[1].split("\n      - ")[0];
  const event = { merge_group: {}, pull_request: { base: { sha: base } } };
  const ROUTE_BASE = new Function("github", `return ${/ROUTE_BASE: \$\{\{ (.+) \}\}/.exec(step)[1]}`)({ event });
  // The fixture has no replay inputs, so a selected route fails by name before any Go test.
  const select = (path, text) => {
    git("checkout", "-q", "--detach", main);
    commit(path, text);
    git("checkout", "-q", "-B", "merge", main);
    git("merge", "-q", "--no-ff", "--no-edit", "HEAD@{1}");
    return spawnSync("bash", ["-ec", step.split("run: |\n")[1]], { cwd: dir, encoding: "utf8", env: { ...process.env, ROUTE_BASE } });
  };
  assert.match(select("README.md", "own").stdout, /^No affected reader route contracts/, "main's reader change is not the pull request's");
  assert.match(select(reader, "old").stderr, /zcode\.signin: missing replay input/, "a file put back to its old state is listed");
});
