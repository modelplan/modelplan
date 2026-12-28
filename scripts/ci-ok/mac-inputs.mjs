// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// U10 contracts discovers these modules directly in the distribution directory.
// Keep ambiguous names, subdirectories and the tools themselves in Mac scope.
export const distributionTest = (path) =>
  /^desktop\/native\/tools\/distribution\/test_[a-zA-Z0-9_]*\.py$/.test(path);

// Git's -z output preserves both names of a rename and all unusual path characters.
export function macInputs(paths) {
  return paths.split("\0").filter((path) => !distributionTest(path)).join("\0");
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.stdout.write(macInputs(readFileSync(0, "utf8")));
}
