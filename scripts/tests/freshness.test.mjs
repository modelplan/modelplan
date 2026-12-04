// SPDX-License-Identifier: MIT
// D507 amendment (owner 2026-12-04, row D563): owner-Mac freshness agent, its installer and the Linux evaluator.
// Run: node --test scripts/tests/freshness.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate, loadRecords, vendorChanges } from "../freshness/evaluate.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const check = join(root, "scripts/freshness/freshness-check.sh");
const install = join(root, "scripts/freshness/install.sh");

const reader = (provider, state, last, extra = {}) => ({ provider, detected: "yes", consent: "granted", admitted: "yes", state, windows: 2, last, beta: false, ...extra });
const rec = (at, readers, vendors = { "app:Codex": "1.0" }, trigger = "nightly") => ({ schema: "modelplan-freshness/1", capturedAt: at, trigger, modelplan: "1.2.3", vendors, doctor: { readers } });
const NOW = Date.parse("2026-12-05T09:30:00Z");

test("fresh readers raise nothing; set-up states are not freshness failures", () => {
  const r = evaluate([rec("2026-12-05T09:17:00Z", [reader("codex", "ok", "120s"), reader("claude", "ok", "1800s"),
    reader("kiro", "unavailable:runtime_missing", "unknown"), reader("gemini", "ok", "unknown", { admitted: "no" }), reader("grok", "stale", "99999s", { detected: "no" })])], NOW);
  assert.deepEqual(r.alerts, []);
});

test("b9-owner-105 shape: Codex signed in but its reading is hours old, and a failing state, are alerts", () => {
  const r = evaluate([rec("2026-12-05T09:17:00Z", [reader("codex", "ok", String(15 * 3600) + "s"), reader("zai", "unavailable:reader_error", "7300s", { cause: "reader_error:http_5xx" }), reader("claude", "ok", "7300s")])], NOW);
  assert.equal(r.alerts.length, 3);
  assert.match(r.alerts[0], /^codex: last reading 900 min old, ceiling 60 min$/);
  assert.match(r.alerts[1], /^zai: unavailable:reader_error \(reader_error:http_5xx\)/);
  assert.match(r.alerts[2], /^claude: last reading 122 min old, ceiling 120 min$/);
});

test("a vendor upgrade is named on the alerts of the run that follows it", () => {
  const before = rec("2026-12-04T09:17:00Z", [reader("codex", "ok", "60s")], { "app:Codex": "26.1", "cli:codex": "100-1" });
  const after = rec("2026-12-05T09:00:00Z", [reader("codex", "unavailable:reader_error", "40000s")], { "app:Codex": "26.2", "cli:codex": "100-1" }, "upgrade");
  assert.deepEqual(vendorChanges(before, after), ["app:Codex 26.1 -> 26.2"]);
  const r = evaluate([before, after], NOW);
  assert.match(r.alerts[0], /\[after vendor upgrade: app:Codex 26\.1 -> 26\.2\]$/);
});

test("no record, a missing night pair and a failed doctor run are alerts", () => {
  assert.match(evaluate([], NOW).alerts[0], /no freshness record yet/);
  assert.match(evaluate([rec("2026-12-03T05:00:00Z", [])], NOW).alerts[0], /no freshness record since 2026-12-03T05:00:00Z \(53 h\)/);
  const failed = { ...rec("2026-12-05T09:17:00Z", []), doctor: { error: "doctor_failed" } };
  assert.match(evaluate([failed], NOW).alerts[0], /doctor run failed \(doctor_failed\)/);
});

test("freshness-check.sh: one record with the doctor output, cleaned vendor values, no credential read; upgrade runs only on change", () => {
  const dir = mkdtempSync(join(tmpdir(), "fresh-"));
  const bin = join(dir, "modelplan"), out = join(dir, "out"), state = join(dir, "state"), apps = join(dir, "Applications");
  mkdirSync(join(apps, "Codex.app", "Contents"), { recursive: true });
  writeFileSync(join(apps, "Codex.app", "Contents", "Info.plist"), "<plist/>");
  // A fake modelplan that logs its arguments; the doctor output is what the real CLI prints.
  writeFileSync(bin, "#!/bin/sh\necho \"$@\" >> '" + join(dir, "calls") + "'\n[ \"$1\" = --version ] && { echo 'modelplan 1.2.3 (abc)'; exit 0; }\necho '{\"readers\":[{\"provider\":\"codex\",\"detected\":\"yes\",\"consent\":\"granted\",\"admitted\":\"yes\",\"state\":\"ok\",\"windows\":2,\"last\":\"60s\",\"beta\":false}],\"message\":\"x\"}'\n");
  chmodSync(bin, 0o755);
  const env = { ...process.env, MODELPLAN_BIN: bin, FRESHNESS_OUT: out, FRESHNESS_STATE: state, FRESHNESS_APPS_DIR: apps, FRESHNESS_APPS: "Codex Claude", FRESHNESS_CLIS: "sh nosuchtool-xyz" };
  execFileSync("/bin/sh", [check, "nightly"], { env });
  let files = readdirSync(out);
  assert.equal(files.length, 1);
  const r = JSON.parse(readFileSync(join(out, files[0]), "utf8"));
  assert.deepEqual(Object.keys(r), ["schema", "capturedAt", "trigger", "modelplan", "vendors", "doctor"]);
  assert.equal(r.trigger, "nightly");
  assert.equal(r.modelplan, "modelplan1.2.3abc", "only safe characters survive");
  assert.equal(r.vendors["app:Claude"], "absent");
  assert.match(r.vendors["cli:sh"], /^\d+-\d+$/, "a CLI is fingerprinted by size and mtime, not run");
  assert.equal(r.vendors["cli:nosuchtool-xyz"], "absent");
  assert.equal(r.doctor.readers[0].provider, "codex");
  assert.equal(loadRecords(out).length, 1);
  // The nightly run reads the cache only; nothing else is asked of the CLI.
  assert.deepEqual(readFileSync(join(dir, "calls"), "utf8").trim().split("\n"), ["--version", "doctor readers --json"]);
  // An upgrade trigger with no vendor change records nothing; after a change it records the cached state once.
  execFileSync("/bin/sh", [check, "upgrade"], { env });
  assert.equal(readdirSync(out).length, 1);
  writeFileSync(join(apps, "Codex.app", "Contents", "Info.plist"), "<plist><!-- changed --></plist>");
  execFileSync("/bin/sh", [check, "upgrade"], { env: { ...env, FRESHNESS_CLIS: "nosuchtool-xyz" } });
  files = readdirSync(out).sort();
  assert.equal(files.length, 2);
  assert.match(files[1], /-upgrade\.json$/);
  // macrevb-1503-1: neither run refreshes, so no credential file, Keychain prompt or vendor runtime is reached.
  assert.deepEqual(readFileSync(join(dir, "calls"), "utf8").trim().split("\n"), ["--version", "doctor readers --json", "--version", "doctor readers --json"]);
  assert.doesNotMatch(readFileSync(check, "utf8").replace(/^#.*$/gm, ""), /--refresh/);
  // The script never names a credential store.
  assert.doesNotMatch(readFileSync(check, "utf8").replace(/^\s*#.*$/gm, ""), /auth\.json|credentials|Keychain|security find|oauth_creds|state\.vscdb/i);
});

test("macrevb-1503-2: a CLI found only on the install-time PATH is fingerprinted under the agent's PATH, so its upgrade is recorded", () => {
  const dir = mkdtempSync(join(tmpdir(), "fresh-path-"));
  const only = join(dir, "only-at-install"), out = join(dir, "out"), state = join(dir, "state");
  mkdirSync(only);
  const cli = join(only, "codex");
  writeFileSync(cli, "#!/bin/sh\nexit 0\n");
  chmodSync(cli, 0o755);
  const bin = join(dir, "modelplan");
  writeFileSync(bin, "#!/bin/sh\n[ \"$1\" = --version ] && { echo 1; exit 0; }\necho '{\"readers\":[]}'\n");
  chmodSync(bin, 0o755);
  const plist = execFileSync("/bin/sh", [install, "--print-plist", "upgrade", "--out", out, "--modelplan", bin],
    { env: { ...process.env, HOME: dir, PATH: only + ":" + process.env.PATH }, encoding: "utf8" });
  assert.ok(plist.includes("<string>" + cli + "</string>"), "the installer watches the CLI");
  const agentPath = plist.match(/<key>PATH<\/key><string>([^<]*)<\/string>/)[1];
  assert.ok(agentPath.split(":").includes(only), "the agent's PATH reaches it");
  // The collector under launchd's environment: baseline, then the watched file changes.
  const env = { HOME: dir, PATH: agentPath, MODELPLAN_BIN: bin, FRESHNESS_OUT: out, FRESHNESS_STATE: state, FRESHNESS_APPS: "Codex", FRESHNESS_APPS_DIR: join(dir, "Applications"), FRESHNESS_CLIS: "codex" };
  execFileSync("/bin/sh", [check, "nightly"], { env });
  assert.match(JSON.parse(readFileSync(join(out, readdirSync(out)[0]), "utf8")).vendors["cli:codex"], /^\d+-\d+$/);
  writeFileSync(cli, "#!/bin/sh\n# a newer build\nexit 0\n");
  execFileSync("/bin/sh", [check, "upgrade"], { env });
  assert.equal(readdirSync(out).filter((x) => x.endsWith("-upgrade.json")).length, 1, "the upgrade is recorded");
});

test("install.sh --print-plist: nightly calendar agent and upgrade WatchPaths agent, values escaped, nothing installed", () => {
  const dir = mkdtempSync(join(tmpdir(), "fresh-inst-"));
  const env = { ...process.env, HOME: dir };
  const nightly = execFileSync("/bin/sh", [install, "--print-plist", "nightly", "--out", "/tmp/a&b", "--modelplan", "/opt/mp/modelplan", "--hour", "5"], { env, encoding: "utf8" });
  assert.match(nightly, /<key>Label<\/key><string>ai\.modelplan\.dev\.freshness<\/string>/);
  assert.match(nightly, /<key>Hour<\/key><integer>5<\/integer>/);
  assert.match(nightly, /<string>\/tmp\/a&amp;b<\/string>/);
  assert.match(nightly, /freshness-check\.sh<\/string>\s*<string>nightly<\/string>/);
  const upgrade = execFileSync("/bin/sh", [install, "--print-plist", "upgrade", "--out", "/tmp/x", "--modelplan", "/opt/mp/modelplan"], { env, encoding: "utf8" });
  assert.match(upgrade, /ai\.modelplan\.dev\.freshness-upgrade/);
  assert.match(upgrade, /<key>WatchPaths<\/key>[\s\S]*\/Applications\/Codex\.app\/Contents\/Info\.plist/);
  assert.match(upgrade, /<key>ThrottleInterval<\/key><integer>600<\/integer>/);
  assert.equal(readdirSync(dir).length, 0, "printing installs nothing");
  assert.throws(() => execFileSync("/bin/sh", [install, "--out", "/tmp/x", "--modelplan", "/x", "--hour", "24"], { env, stdio: "pipe" }));
});
