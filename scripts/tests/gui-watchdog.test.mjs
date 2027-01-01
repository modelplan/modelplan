// SPDX-License-Identifier: MIT
// The GUI-leg watchdog (desktop/native/tools/ci/gui-watchdog.pl): the deadline stops the whole process group and the
// output pipe, and an ordinary test failure keeps its own status (review macrevc-1485-1).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("a hosted deadline samples the group's live XCTest before termination, with a bound on a stuck sampler", () => {
  const dir = mkdtempSync(join(tmpdir(), "gui-sample-"));
  try {
    writeFileSync(join(dir, "ps"), `#!/bin/bash
      echo "999 999 xctest"
      echo "$(cat "$RUNNER_TEMP/child") $(cat "$RUNNER_TEMP/group") /bin/xctest"
    `, { mode: 0o755 });
    writeFileSync(join(dir, "sample"), `#!/bin/bash
      kill -0 "$1" && echo "$1" > "$4"
      if [ "$STALL" = yes ]; then sleep 120; fi
    `, { mode: 0o755 });
    for (const stall of ["no", "yes"]) {
      const result = run(`export RUNNER_TEMP='${dir}' PATH='${dir}':"$PATH" RUNNER_ENVIRONMENT=github-hosted STALL=${stall}
        export GITHUB_SHA=train GUI_COMMIT=merged ImageOS=macos15 ImageVersion=123
        perl ${WD} 1 bash -c 'echo $$ > "$RUNNER_TEMP/group"; sleep 120 & echo $! > "$RUNNER_TEMP/child"; wait'`);
      assert.equal(result.status, 142, result.out);
      assert.match(readFileSync(join(dir, "app-integration-runner.log"), "utf8"),
        /Commit: merged\nRunner: github-hosted macos15 123/);
      assert.ok(result.seconds < 15);
      const group = readFileSync(join(dir, "group"), "utf8").trim();
      assert.equal(readFileSync(join(dir, `app-integration-sample-${group}.log`), "utf8"),
        readFileSync(join(dir, "child"), "utf8"));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("owner GUI timeout keeps selected frames from the live process without the raw sample", () => {
  const dir = mkdtempSync(join(tmpdir(), "gui-owner-"));
  try {
    writeFileSync(join(dir, "sample"), `#!/bin/bash
      kill -0 "$1" || exit 1
      echo 'Path: private-data'
      echo '  + 12 waitForWindow (in XCTestCore) + 5 (private-data:7)'
      echo '  + 12 private-data (in OtherApp)'
    `, { mode: 0o755 });
    const result = run(`export RUNNER_TEMP='${dir}' PATH='${dir}':"$PATH" RUNNER_ENVIRONMENT=self-hosted LEG=gui
      perl ${WD} 1 bash -c 'echo $$ > "$RUNNER_TEMP/group"; sleep 120'`);
    assert.equal(result.status, 142, result.out);
    const group = readFileSync(join(dir, "group"), "utf8").trim();
    const sample = readFileSync(join(dir, `app-integration-sample-${group}.log`), "utf8");
    assert.equal(sample, `Sample of PID ${group}\n12 XCTestCore waitForWindow\n`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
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

test("a test process that ended by a signal on a hosted Mac leaves its crash report and the crashed thread's frames", () => {
  const dir = mkdtempSync(join(tmpdir(), "gui watchdog ")), reports = join(dir, "Library/Logs/DiagnosticReports");
  try {
    mkdirSync(reports, { recursive: true });
    const report = (image) => `{"app_name":"xctest"}\n${JSON.stringify({
      exception: { type: "EXC_BREAKPOINT", signal: "SIGTRAP" }, usedImages: [{ name: image }],
      threads: [{ frames: [{ imageIndex: 0, symbol: "main waits" }] },
        { triggered: true, frames: [{ imageIndex: 0, symbol: "Window.deinit", sourceFile: "Window.swift", sourceLine: 7 }] }],
    })}\n`;
    writeFileSync(join(dir, "ours"), report("ModelPlanAppIntegrationPackageTests"));
    writeFileSync(join(dir, "other"), report("SomeoneElse"));
    const crash = (last, runner = "github-hosted") => run(`export HOME='${dir}' RUNNER_TEMP='${dir}' RUNNER_ENVIRONMENT=${runner} GUI_CRASH_WAIT_S=3
      rm -f '${dir}'/app-integration-*
      perl ${WD} 20 bash -c 'cp "$HOME/ours" "$HOME/Library/Logs/DiagnosticReports/xctest-1.ips"; cp "$HOME/other" "$HOME/Library/Logs/DiagnosticReports/xctest-2.ips"; echo "${last}"; exit 1' 2>&1 | tee '${dir}/app-integration-hosted-gui.log'
      exit \${PIPESTATUS[0]}`);
    const kept = join(dir, "app-integration-crash-xctest-1.log");
    const signal = crash("error: Exited with unexpected signal code 5");
    assert.equal(signal.status, 1, "the command's own status stays");
    assert.match(signal.out, /Crash report xctest-1: EXC_BREAKPOINT SIGTRAP\n +ModelPlanAppIntegrationPackageTests +Window\.deinit \(Window\.swift:7\)/);
    assert.doesNotMatch(signal.out, /main waits|SomeoneElse/);
    assert.equal(readFileSync(kept, "utf8"), report("ModelPlanAppIntegrationPackageTests"));
    assert.equal(existsSync(join(dir, "app-integration-crash-xctest-2.log")), false, "never another program's report");
    assert.doesNotMatch(crash("a test failed").out, /Crash report/);
    assert.equal(existsSync(kept), false, "an ordinary failure keeps nothing");
    assert.doesNotMatch(crash("error: Exited with unexpected signal code 5", "self-hosted").out, /Crash report/);
    assert.equal(existsSync(kept), false, "nothing leaves an owner Mac");
    writeFileSync(join(dir, "swift"), `#!/bin/bash
      cp "$HOME/ours" "$HOME/Library/Logs/DiagnosticReports/xctest-1.ips"
      exit 1
    `, { mode: 0o755 });
    const silent = run(`export HOME='${dir}' RUNNER_TEMP='${dir}' PATH='${dir}':"$PATH" RUNNER_ENVIRONMENT=self-hosted LEG=owner-gui GUI_CRASH_WAIT_S=3
      perl ${WD} 20 swift test`);
    assert.equal(silent.status, 1);
    assert.equal(readFileSync(kept, "utf8"),
      "XCTest crash: EXC_BREAKPOINT SIGTRAP\n  ModelPlanAppIntegrationPackageTests Window.deinit\n");
    assert.doesNotMatch(silent.out, /Window.swift|SomeoneElse/);
    const direct = run(`export HOME='${dir}' RUNNER_TEMP='${dir}' RUNNER_ENVIRONMENT=github-hosted GUI_CRASH_WAIT_S=3
      perl ${WD} 20 bash -c 'cp "$HOME/ours" "$HOME/Library/Logs/DiagnosticReports/xctest-1.ips"; kill -9 $$'`);
    assert.equal(direct.status, 137);
    assert.equal(readFileSync(kept, "utf8"), report("ModelPlanAppIntegrationPackageTests"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
