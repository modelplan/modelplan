// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const split = fileURLToPath(new URL("../surfaces/split.mjs", import.meta.url));
for (const action of ["add", "change"]) {
  test(`branches that ${action} different scenes merge cleanly`, t => {
    const cwd = mkdtempSync(join(tmpdir(), "scenes-"));
    t.after(() => rmSync(cwd, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
    const commit = name => {
      git("add", "-A");
      git("commit", "-qm", name);
    };
    const dir = join(cwd, "schema/app-cli/surfaces");
    const old = join(dir, "scenes.json");
    const scene = name => join(dir, "scenes", name + ".json");
    git("init", "-q", "-b", "base");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.org");
    mkdirSync(dir, { recursive: true });
    const names = ["left", "right"];
    writeFileSync(old, JSON.stringify({ version: 1, scenes: action === "add" ? [] : names.map(name => ({ name })) }));
    execFileSync(process.execPath, [split], { cwd });
    commit("base");
    for (const name of names) {
      git("switch", "-qc", name, "base");
      writeFileSync(scene(name), JSON.stringify({ name, changed: true }, null, 2) + "\n");
      commit(name);
    }
    git("merge", "--no-edit", "left");
    for (const name of names) assert.deepEqual(JSON.parse(readFileSync(scene(name))), { name, changed: true });
  });
}
