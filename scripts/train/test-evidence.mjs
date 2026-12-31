// SPDX-License-Identifier: MIT
// Tee test output, emitting only bounded, structured identifiers from known failure lines.
// Call in a pipefail pipeline so the original test exit status remains authoritative.
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";

const ID = /^[A-Za-z_][A-Za-z0-9_./:-]{0,199}$/;

function nodeTestId(line) {
  const spec = /^\s*✖ (?:(.+) \(\d+(?:\.\d+)?ms\)|([A-Za-z_][A-Za-z0-9_./:-]*))\s*$/.exec(line);
  const tap = /^\s*not ok \d+ - (.+?)\s*$/.exec(line);
  const name = spec?.[1] ?? spec?.[2] ?? tap?.[1];
  // A module load failure can print its absolute filename in place of a test name.
  if (!name || /^(?:\/|[A-Za-z]:[\\/]|file:)/.test(name) || / # (?:TODO|SKIP)\b/i.test(name)) return;
  if (ID.test(name)) return name;
  const stem = name.replace(/[^A-Za-z0-9_]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 180) || "test";
  const hash = createHash("sha256").update(name).digest("hex").slice(0, 12);
  return `node.${stem}.${hash}`;
}

export function failedTestIds(output, { structuredOnly = false, subtests } = {}) {
  const ids = [];
  for (const line of output.split("\n")) {
    const swift = /Test Case '-\[(?:[\w.]+\.)?(\w+) (\w+)\]' failed\b/.exec(line);
    const go = /^\s*--- FAIL: (\S+) \(/.exec(line);
    const python = /^(?:FAIL|ERROR): \w+ \(([\w.]+)\)/.exec(line);
    // Node and TAP titles are arbitrary prose, even when they look like IDs.
    // Never derive public incident identifiers from those descriptions.
    // Keep free-form subtest paths only for the in-memory comparison of attempts.
    if (structuredOnly && go?.[1].includes("/")) subtests?.add(go[1]);
    const goId = structuredOnly ? go?.[1].split("/")[0] : go?.[1];
    const id = swift ? `${swift[1]}.${swift[2]}` : goId ?? python?.[1] ?? (structuredOnly ? null : nodeTestId(line));
    if (ID.test(id ?? "")) ids.push(id);
  }
  return [...new Set(ids)];
}

export async function readJobAnnotations(gh, jobId) {
  const { items, complete } = await gh.pages(`/check-runs/${jobId}/annotations`, null, 1000);
  if (!complete) throw new Error("incomplete train annotation listing");
  return items;
}

export function testIds(notes, stage) {
  return [...new Set((notes ?? []).filter((a) => a.title === "main train test failure")
    .map((a) => String(a.message).split(" | "))
    .filter((parts) => parts.length === 2 && parts[0] === stage && ID.test(parts[1]))
    .map((parts) => parts[1]))].sort();
}

if (import.meta.url === "file://" + process.argv[1]) {
  const stage = process.argv[2];
  if (!/^[a-z][a-z0-9-]*$/.test(stage ?? "")) throw new Error("invalid composite stage");
  const seen = new Set();
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    console.log(line);
    for (const id of failedTestIds(line)) {
      if (seen.has(id)) continue;
      seen.add(id);
      console.log(`::error title=main train test failure::${stage} | ${id}`);
    }
  }
}
