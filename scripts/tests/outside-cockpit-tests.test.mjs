// SPDX-License-Identifier: MIT
// #2933: the list of cockpit unit tests that read outside desktop/cockpit stays complete. A static scan of the paths a
// test and its local helpers name; a test that builds such a path some other way still has to be listed by hand.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { posix } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { OUTSIDE_TESTS, OWN_STEP, outsideTestsFor, testPath } from "../outside-cockpit-tests.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const UNIT = "desktop/tests/cockpit/unit/";
// These name an outside path and read nothing there: they import fixture.mjs without its capture(), or the path is test data.
const NAMED_NOT_READ = ["b8-owner-55-first-run", "hardware-bridge", "runtime-graph"];
const inside = (path) => /^desktop\/(tests\/)?cockpit(\/|$)/.test(path);

// The outside paths named by a test file or by a helper it names under desktop/tests/cockpit.
export function outsidePaths(file, read, seen = new Set()) {
  if (seen.has(file)) return [];
  seen.add(file);
  const found = [];
  for (const [, , relative] of read(file).matchAll(/(['"`])(\.\.\/[^'"`\n]*)\1/g)) {
    const path = posix.join(posix.dirname(file), relative.split("${")[0]);
    // A helper's bare "../../" is a symlink target (compiled-study-link.mjs), not a read.
    if (/^(\.\.\/)+$/.test(relative) && !file.startsWith(UNIT)) continue;
    if (!inside(path)) found.push(path === "./" ? "" : path);
    else if (path.startsWith("desktop/tests/cockpit/") && path.endsWith(".mjs") && !path.endsWith(".test.mjs")) found.push(...outsidePaths(path, read, seen));
  }
  return found;
}
const read = (file) => (existsSync(root + file) ? readFileSync(root + file, "utf8") : "");

test("#2933: every cockpit unit test that names a path outside desktop/cockpit is listed", () => {
  const listed = new Set([...Object.keys(OUTSIDE_TESTS), OWN_STEP, ...NAMED_NOT_READ]);
  const missing = readdirSync(root + UNIT).filter((f) => f.endsWith(".test.mjs"))
    .filter((f) => !listed.has(f.slice(0, -".test.mjs".length)) && outsidePaths(UNIT + f, read).length);
  assert.deepEqual(missing, [], "Add each to OUTSIDE_TESTS in scripts/outside-cockpit-tests.mjs, with what it opens");
});

test("#2933: every row is an existing test, and its entries cover the outside paths its text names", () => {
  for (const [name, entries] of Object.entries(OUTSIDE_TESTS)) {
    assert.ok(existsSync(root + testPath(name)), `${testPath(name)} does not exist`);
    for (const entry of entries) assert.ok(existsSync(root + entry), `${name}: ${entry} does not exist`);
    // The test's own text only: a helper's function may go unused. A named path that does not exist is resolved against
    // another base (a build directory), not read from here.
    const own = (file) => (file === testPath(name) ? read(file) : "");
    for (const path of outsidePaths(testPath(name), own).filter((p) => existsSync(root + p))) {
      assert.ok(entries.some((entry) => entry.startsWith(path) || path.startsWith(entry)), `${name}: names ${path || "the repository root"}, not in its row`);
    }
  }
});

test("#2933: the scan follows helpers, and the word-list test is picked by a native Swift change", () => {
  const files = {
    [`${UNIT}a.test.mjs`]: "import x from '../helper.mjs';",
    "desktop/tests/cockpit/helper.mjs": "new URL('../../../docs/adr/x.md', import.meta.url); link('../../' + dir)",
  };
  assert.deepEqual(outsidePaths(`${UNIT}a.test.mjs`, (f) => files[f]), ["docs/adr/x.md"]);
  assert.ok(outsideTestsFor(["desktop/native/ModelPlanSettings/Sources/A/b.swift"]).includes(testPath("d516-glossary")));
  assert.deepEqual(outsideTestsFor(["cli/cmd/modelplan/main.go"]), []);
});
