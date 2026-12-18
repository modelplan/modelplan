// SPDX-License-Identifier: MIT
// Tee test output, emitting only bounded, structured identifiers from known failure lines.
// Call in a pipefail pipeline so the original test exit status remains authoritative.
import { createInterface } from "node:readline";

const ID = /^[A-Za-z_][A-Za-z0-9_./:-]{0,199}$/;
export function failedTestIds(output) {
  const ids = [];
  for (const line of output.split("\n")) {
    const swift = /Test Case '-\[(?:[\w.]+\.)?(\w+) (\w+)\]' failed\b/.exec(line);
    const go = /^\s*--- FAIL: (\S+) \(/.exec(line);
    const python = /^(?:FAIL|ERROR): \w+ \(([\w.]+)\)/.exec(line);
    const node = /^(?:not ok \d+ - |✖ )([A-Za-z_][A-Za-z0-9_./:-]*)\s*$/.exec(line);
    const id = swift ? `${swift[1]}.${swift[2]}` : go?.[1] ?? python?.[1] ?? node?.[1];
    if (ID.test(id ?? "")) ids.push(id);
  }
  return [...new Set(ids)];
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
