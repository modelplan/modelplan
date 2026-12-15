// SPDX-License-Identifier: MIT
// The GUI-leg watchdog (desktop/native/tools/ci/gui-watchdog.pl): the deadline stops the whole process group and the
// output pipe, and an ordinary test failure keeps its own status (review macrevc-1485-1).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const WD = new URL("../../desktop/native/tools/ci/gui-watchdog.pl", import.meta.url).pathname;
const run = (script, timeout = 30000) => {
  const started = Date.now();
  const r = spawnSync("bash", ["-c", script], { encoding: "utf8", timeout });
  return { status: r.status, out: r.stdout + r.stderr, seconds: (Date.now() - started) / 1000 };
};

test("a hung child that keeps the logging pipe open is stopped at the deadline with status 142, group and pipe included", () => {
  const marker = `gui-watchdog-test-${process.pid}`;
  // a grandchild in the same group holds the pipe open; `sleep` names the marker so leftovers are findable
  const r = run(`set -o pipefail; perl ${WD} 1 bash -c 'echo started; exec -a ${marker} sleep 120 & sleep 120' 2>&1 | tee /dev/null; echo "status=\${PIPESTATUS[0]}"`);
  assert.match(r.out, /started/);
  assert.match(r.out, /status=142/);
  assert.ok(r.seconds < 15, `the pipe must close with the group, took ${r.seconds}s`);
  const left = spawnSync("pgrep", ["-f", marker], { encoding: "utf8" });
  assert.equal(left.stdout.trim(), "", "no process of the group survives");
});

test("controls: a real test failure and a pass keep their own status, never 142", () => {
  assert.equal(run(`perl ${WD} 20 bash -c 'echo Test Case failed; exit 3'`).status, 3);
  assert.equal(run(`perl ${WD} 20 bash -c 'exit 0'`).status, 0);
  assert.equal(run(`perl ${WD} 20 bash -c 'kill -9 \$\$'`).status, 128 + 9);
  assert.equal(run(`perl ${WD} 20 /no/such/command`).status, 127);
});

test("the deadline must be a number and a command is required", () => {
  assert.notEqual(run(`perl ${WD} soon true`).status, 0);
  assert.notEqual(run(`perl ${WD} 5`).status, 0);
});
