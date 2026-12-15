// SPDX-License-Identifier: MIT
// Regenerate with: node scripts/zcode-reference-fixtures.mjs <Token Monitor clone>
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const clone = process.argv[2];
if (!clone) throw new Error("Pass a local Token Monitor clone containing the pinned commit.");

const registry = JSON.parse(readFileSync(new URL("../cli/internal/quota/routes.registry.json", import.meta.url)));
const { commit } = registry.routes.find(({ id }) => id === "zcode.provider_file_key").authority;
const parser = "src/shared/providers/zai/limits.js";
const fixtures = new URL("../cli/internal/quota/testdata/zcode-differential/", import.meta.url);
const { clock, cases } = JSON.parse(readFileSync(new URL("inputs.json", fixtures)));
const checkout = mkdtempSync(join(tmpdir(), "zcode-oracle-"));

try {
  const archive = execFileSync("git", ["-C", clone, "archive", "--format=tar.gz", commit, "package.json", "src/shared"], { maxBuffer: 8 << 20 });
  execFileSync("tar", ["-xzf", "-", "-C", checkout], { input: archive });
  const { parseZaiUsage } = createRequire(import.meta.url)(join(checkout, parser));
  const RealDate = Date;
  globalThis.Date = class extends RealDate {
    constructor(...args) { super(...(args.length ? args : [clock])); }
    static now() { return RealDate.parse(clock); }
  };
  const expected = Object.fromEntries(Object.entries(cases).map(([id, body]) => [
    id, parseZaiUsage(body).windows.map((window) => ({
      kind: window.kind,
      minutes: window.windowMinutes ?? null,
      usedRatio: window.usedPercent == null ? null : window.usedPercent / 100,
      reset: window.resetsAt ?? null,
    })),
  ]));
  writeFileSync(new URL("reference.json", fixtures), JSON.stringify({ commit, parser, clock, cases: expected }, null, 2) + "\n");
} finally {
  rmSync(checkout, { recursive: true, force: true });
}
