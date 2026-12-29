// SPDX-License-Identifier: MIT
// D540: docs/adapters/levels.json must list every reader in cli/internal and may
// only claim a level whose evidence exists. Rules are in docs/adapters/README.md.
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const internal = path.join(root, "cli", "internal");
const levels = JSON.parse(fs.readFileSync(path.join(root, "docs", "adapters", "levels.json"), "utf8"));
const STATUS = new Set(["met", "partial", "missing", "n/a"]);
const rows = levels.tools;

const exists = (rel) => fs.existsSync(path.join(internal, rel));
const base = (f) => f.replace(/\.go$/, "");
const ids = (row) => [row.tool, ...(row.readerIds ?? [])];
const listGo = (dir) =>
  fs.readdirSync(path.join(internal, dir)).filter((f) => /^[a-z0-9]+\.go$/.test(f));

// What the code says exists: the tool ids of the route registry, the local-history
// adapters and the token accounting files.
function codeTools() {
  const found = new Map();
  const add = (id, where) => found.set(id, [...(found.get(id) ?? []), where]);
  const registry = JSON.parse(fs.readFileSync(path.join(internal, "quota", "routes.registry.json"), "utf8"));
  for (const r of registry.routes) add(r.reader, "quota/routes.registry.json");
  const hist = fs.readFileSync(path.join(internal, "localusage", "history_adapters.go"), "utf8");
  const allowed = hist.slice(hist.indexOf("func historyAllowed"), hist.indexOf("var historyDepths"));
  for (const m of allowed.matchAll(/case "([a-z0-9-]+)":/g)) add(m[1], "localusage/history_adapters.go");
  for (const m of hist.matchAll(/"([a-z0-9]+)":\s*\d+/g)) add(m[1], "localusage/history_adapters.go");
  for (const f of listGo("tokenacct")) if (!levels.notReaders.tokenacct.includes(base(f))) add(base(f), "tokenacct/" + f);
  return found;
}

test("every row is well formed", () => {
  assert.match(levels.lastUpstreamCheck, /^\d{4}-\d{2}-\d{2}$/);
  const seen = new Set();
  for (const row of rows) {
    assert.ok(!seen.has(row.tool), "duplicate row " + row.tool);
    seen.add(row.tool);
    assert.ok([0, 1, 2, 3].includes(row.v1Target), row.tool + ": v1Target must be 0..3");
    assert.ok([1, 2, 3].includes(row.postV1Target), row.tool + ": postV1Target must be 1, 2 or 3");
    assert.ok(row.postV1Target >= row.v1Target, row.tool + ": postV1Target cannot be below v1Target");
    assert.match(row.lastUpstreamCheck, /^\d{4}-\d{2}-\d{2}$/, row.tool);
    for (const k of ["L1", "L2", "L3"]) {
      const lv = row.levels[k];
      assert.ok(lv && STATUS.has(lv.status), row.tool + " " + k + ": bad status");
      if (Number(k[1]) <= row.postV1Target && lv.status !== "n/a") {
        const ref = row.reference[k];
        assert.ok(ref && ref.app && ref.file, row.tool + " " + k + ": reference app and file required up to the target");
        assert.equal(ref.pin, levels.pins[ref.app], row.tool + " " + k + ": pin of " + ref.app + " differs from the pins table");
      }
    }
  }
});

test("saved resets have independent evidence, an open issue or a dated reference", () => {
  for (const row of rows) {
    const saved = row.savedResets;
    const name = row.tool + " savedResets";
    assert.ok(saved && ["met", "missing", "n/a"].includes(saved.status), name + ": required");
    if (saved.status === "met") {
      assert.ok(Array.isArray(saved.evidence) && saved.evidence.length > 0, name + ": met needs a test");
    }
    for (const rel of saved.evidence ?? []) {
      assert.ok(rel.endsWith("_test.go") && exists(rel), name + ": missing Go test " + rel);
    }
    if (saved.status === "missing") {
      assert.ok(typeof saved.reason === "string" && saved.reason.trim(), name + ": missing needs a reason");
      assert.ok(Number.isSafeInteger(saved.issue) && saved.issue > 0, name + ": missing needs an issue");
    }
    if (saved.status === "n/a") {
      assert.ok(typeof saved.app === "string" && saved.app.trim(), name + ": reference app required");
      assert.match(saved.commit, /^[a-f0-9]{7,40}$/, name + ": commit required");
      assert.match(saved.checked, /^\d{4}-\d{2}-\d{2}$/, name + ": review date required");
      assert.equal(new Date(saved.checked).toISOString().slice(0, 10), saved.checked, name + ": invalid date");
    }
  }
});

test("every reader in code has a levels.json row", () => {
  const known = new Set(rows.flatMap(ids));
  const missing = [...codeTools()].filter(([id]) => !known.has(id));
  assert.deepEqual(missing, [], "readers without a row in docs/adapters/levels.json");
  const claimed = new Set(rows.flatMap((r) => r.code));
  for (const dir of ["quota", "speed", "tokenacct"]) {
    const ignore = levels.notReaders[dir] ?? [];
    const loose = listGo(dir).filter((f) => !ignore.includes(base(f)) && !claimed.has(dir + "/" + f));
    assert.deepEqual(loose, [], dir + "/ files that are neither listed under a row's code nor under notReaders");
  }
});

test("a claimed level has its evidence on disk", () => {
  for (const row of rows) {
    for (const rel of row.code) assert.ok(exists(rel), row.tool + ": code path missing: " + rel);
    for (const [k, lv] of Object.entries(row.levels)) {
      if (lv.status === "met") {
        assert.ok(lv.evidence.length > 0, row.tool + " " + k + ": met needs test evidence");
        assert.ok(lv.evidence.every((e) => e.endsWith("_test.go")), row.tool + " " + k + ": evidence must be Go tests");
      }
      for (const rel of lv.evidence) assert.ok(exists(rel), row.tool + " " + k + ": evidence missing: " + rel);
      if (lv.proof) assert.ok(exists(lv.proof) || fs.existsSync(path.join(root, lv.proof)), row.tool + " " + k + ": proof missing: " + lv.proof);
    }
  }
});

// The L3 level is split into three declared capabilities (session, title, speed). Every tool states each
// one; a capability that is not met says why, and a tool without speed reads "speed: not available (<reason>)".
const CAPS = ["session", "title", "speed"];
const capLine = (name, c) => (c.status === "met" ? name + ": available" : name + ": not available (" + c.reason + ")");

test("D540 every tool declares session, title and speed with evidence or a reason", () => {
  for (const row of rows) {
    assert.deepEqual(Object.keys(row.capabilities ?? {}).sort(), [...CAPS].sort(), row.tool + ": declare session, title and speed");
    for (const name of CAPS) {
      const c = row.capabilities[name];
      assert.ok(STATUS.has(c.status), row.tool + " " + name + ": bad status");
      for (const rel of c.evidence) assert.ok(exists(rel) && rel.endsWith("_test.go"), row.tool + " " + name + ": evidence must be an existing Go test: " + rel);
      if (c.status === "met") assert.ok(c.evidence.length > 0, row.tool + " " + name + ": met needs a test");
      else if (c.status !== "n/a") assert.ok(typeof c.reason === "string" && c.reason.length > 0, row.tool + " " + name + ": " + capLine(name, c));
    }
    // L3 met means the tool has sessions.
    if (row.levels.L3.status === "met") assert.equal(row.capabilities.session.status, "met", row.tool + ": L3 met needs the session capability");
  }
  assert.equal(capLine("speed", rows.find((r) => r.tool === "opencode").capabilities.speed).startsWith("speed: not available ("), true);
});

test("current and proven follow from the level statuses", () => {
  for (const row of rows) {
    let current = 0;
    for (const k of [1, 2, 3]) {
      const status = row.levels["L" + k].status;
      if (status === "n/a") continue;
      if (status !== "met") break;
      current = k;
    }
    assert.equal(row.current, current, row.tool + ": current should be " + current);
    // proven: L2 and L3 also need a recorded real-log run (the proof path).
    let proven = 0;
    for (let k = 1; k <= current; k++) {
      const lv = row.levels["L" + k];
      if (lv.status === "n/a") continue;
      if (k >= 2 && !lv.proof) break;
      proven = k;
    }
    assert.equal(row.proven, proven, row.tool + ": proven should be " + proven);
  }
});
