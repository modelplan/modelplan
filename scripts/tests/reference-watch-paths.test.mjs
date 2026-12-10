// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import test from "node:test";
import { referenceWatchConfig, referenceWatchPaths } from "../reference-watch-paths.mjs";

test("D702 reference watch includes the exact CodexBar Z.ai parser path from the port map", () => {
  const rows = referenceWatchPaths();
  const codexBarZai = rows.filter(({ app, tool }) => app === "codexbar" && tool === "zcode");
  assert.ok(codexBarZai.some(({ pattern }) => new RegExp(pattern).test("sources/codexbarcore/resources/plugins/zai.js")));
  assert.ok(!codexBarZai.some(({ pattern }) => new RegExp(pattern).test("sources/codexbarcore/resources/plugins/zaixjs")));
  assert.equal(new Set(rows.map(({ app, tool, pattern }) => `${app}/${tool}/${pattern}`)).size, rows.length);
});

test("D702 watch config keeps baselines and supplemental path rules", () => {
  const original = "REPO\tcodexbar\tCodexBar\thttps://github.com/steipete/CodexBar\tbaseline\tack\nPATH\tcodexbar\tzai\t^docs/zai\\.md$\n";
  const generated = referenceWatchConfig(original);
  assert.ok(generated.startsWith(original));
  assert.ok(generated.includes("^sources/codexbarcore/resources/plugins/zai\\.js$"));
  assert.ok(!generated.includes("PATH\tpulse\t"));
  assert.equal(referenceWatchConfig(generated), generated);
});
