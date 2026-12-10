// SPDX-License-Identifier: MIT
// Print generated PATH rows, or append them to a supplied reference-watch config.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import map from "./merge-gates/reference-map.json" with { type: "json" };

export function referenceWatchPaths(portMap = map) {
  const rows = new Map();
  for (const { tool, aspects, selection } of portMap.tools) {
    const refs = [selection, ...Object.values(aspects).flatMap(({ primary, secondary }) => [primary, secondary])];
    for (const ref of refs) {
      if (!ref?.file) continue;
      const app = ref.app.toLowerCase().replace(/[\s-]/g, "");
      const path = ref.file.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const pattern = `^${path}$`;
      rows.set(`PATH\t${app}\t${tool}\t${pattern}`, { app, tool, pattern });
    }
  }
  return [...rows.keys()].sort().map((key) => rows.get(key));
}

export function referenceWatchConfig(base = "") {
  const lines = base.trimEnd().split("\n");
  const repos = new Set(lines.filter((line) => line.startsWith("REPO\t")).map((line) => line.split("\t")[1]));
  const generated = referenceWatchPaths()
    .filter(({ app }) => !base || repos.has(app))
    .map(({ app, tool, pattern }) => `PATH\t${app}\t${tool}\t${pattern}`);
  const combined = [...new Set([...lines.filter(Boolean), ...generated])];
  return combined.join("\n") + "\n";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length > 3) throw new Error("Usage: node scripts/reference-watch-paths.mjs [reference-watch.conf]");
  process.stdout.write(referenceWatchConfig(process.argv[2] ? readFileSync(process.argv[2], "utf8") : ""));
}
