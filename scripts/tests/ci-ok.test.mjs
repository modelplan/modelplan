// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { finalVerdict } from "../ci-ok/final.mjs";

test("final.mjs is red on a failed, cancelled, unexpectedly skipped or omitted job, green when all ended as expected", () => {
  const ok = (r) => ({ result: r });
  assert.equal(finalVerdict({ s: ok("success"), t: ok("success") }, { s: "success", t: "success" }).ok, true);
  assert.equal(finalVerdict({ s: ok("success"), t: ok("skipped") }, { s: "success", t: "skipped" }).ok, true, "out of scope: skipped as expected");
  const cases = [
    [{ s: ok("success"), t: ok("failure") }, { s: "success", t: "success" }, /t: failure/],
    [{ s: ok("success"), t: ok("cancelled") }, { s: "success", t: "success" }, /t: cancelled/],
    [{ s: ok("success"), t: ok("skipped") }, { s: "success", t: "success" }, /unexpected skip/],
    [{ s: ok("success"), t: ok("cancelled") }, { s: "success", t: "skipped" }, /t: cancelled/],
    [{ s: ok("success"), t: ok("success") }, { s: "success", t: "skipped" }, /ran although/],
    [{ s: ok("success") }, { s: "success", t: "success" }, /expected but not needed/],
    [{ s: ok("success"), t: ok("success") }, { s: "success" }, /needed but has no expectation/],
    [{ s: ok("success"), t: ok("skipped") }, { s: "success", t: "unreadable" }, /expectation unreadable/],
    [{}, {}, /judges nothing/],
    [null, { s: "success" }, /NEEDS/],
  ];
  for (const [needs, expect, why] of cases) {
    const v = finalVerdict(needs, expect);
    assert.equal(v.ok, false, JSON.stringify([needs, expect]));
    assert.match(v.problems.join("; "), why);
  }
  // The script itself: exit code and annotation, no input echoed but job names.
  const run = (env) => spawnSync(process.execPath, [fileURLToPath(new URL("../ci-ok/final.mjs", import.meta.url))], { encoding: "utf8", env: { PATH: process.env.PATH, ...env } });
  assert.equal(run({ NEEDS: JSON.stringify({ a: ok("success") }), EXPECT: '{"a": "success"}' }).status, 0);
  const red = run({ NEEDS: JSON.stringify({ a: ok("skipped") }), EXPECT: '{"a": "success"}' });
  assert.equal(red.status, 1);
  assert.match(red.stdout, /::error title=workflow result::a: skipped although it had to run/);
  assert.equal(run({ NEEDS: "not json", EXPECT: "{}" }).status, 1);
});
