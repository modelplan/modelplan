// SPDX-License-Identifier: MIT
// The hosted CLI check and detached preflight use the same changed paths and offline test commands.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import registry from "../../cli/internal/quota/routes.registry.json" with { type: "json" };
import referenceMap from "./reference-map.json" with { type: "json" };

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const REGISTRY = "cli/internal/quota/routes.registry.json";
const SHARED = referenceMap.routeShared.map((pattern) => new RegExp(pattern));
const RUNNER_INPUTS = new Set([REGISTRY, "scripts/merge-gates/reference-map.json",
  "scripts/merge-gates/route-contracts.mjs", ".github/workflows/ci.yml", "cli/go.mod", "cli/go.sum"]);
const differentialPath = (path) => /zcode[_-]differential|^scripts\/zcode-reference-fixtures\.mjs$/.test(path);
const literal = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const routeContracts = registry.routes.map(({ id, authority, contract, ours }) => {
  if (!/^[a-f0-9]{40}$/.test(authority?.commit ?? "") || !authority?.files?.[0]?.path || !contract?.symbol ||
      !contract.inputs?.length || !contract.allowedDifferences?.every((value) => typeof value === "string" && value.trim()) ||
      !/^\.\/internal\/[a-z0-9]+$/.test(contract.test?.package ?? "") ||
      !/^Test[A-Za-z0-9_]+$/.test(contract.test?.name ?? "") ||
      (contract.test.subtest && contract.test.subtest !== id)) {
    throw new Error(`${id}: route requires a pinned function, inputs, allowed differences, and a named Go test`);
  }
  const paths = [...(contract.paths ?? [])].map((pattern) => new RegExp(pattern));
  const files = new Set([...contract.inputs, ...(ours ?? []).map(({ path }) => path)]);
  return { ...contract, id, files, pathPatterns: paths };
});

export function findRouteContracts(changed) {
  if (changed.some((file) => RUNNER_INPUTS.has(file) || SHARED.some((pattern) => pattern.test(file)))) return routeContracts;
  return routeContracts.filter(({ id, pathPatterns, files }) => changed.some((file) =>
    files.has(file) || pathPatterns.some((pattern) => pattern.test(file)) ||
    (id.startsWith("zcode.") && differentialPath(file))));
}

// A command can exit zero without running a single test. A pass event for the named test is required.
export function replayPassed(stdout, name) {
  return stdout.split("\n").filter(Boolean).some((line) => {
    const { Action, Test } = JSON.parse(line);
    return Action === "pass" && (Test === name || Test?.startsWith(name + "/"));
  });
}

function runTest({ name, subtest, package: pkg }) {
  const selector = [name, subtest].filter(Boolean).map((part) => `^${literal(part)}$`).join("/");
  const fullName = [name, subtest].filter(Boolean).join("/");
  const args = ["test", "-json", "-count=1", "-run", selector, pkg];
  const { status, stdout, stderr, error } = spawnSync("go", args, {
    cwd: new URL("../../cli/", import.meta.url), encoding: "utf8", timeout: 180_000, maxBuffer: 8 << 20,
  });
  if (status !== 0 || !replayPassed(stdout, fullName)) {
    process.stderr.write((stderr ?? "") + (stdout ?? ""));
    throw new Error(`go ${args.join(" ")} did not pass ${fullName}${error ? `: ${error.message}` : ""}`);
  }
  console.log(`PASS go ${args.join(" ")}`);
}

// The replay finds its cases by glob and passes without a deleted one, so every registered input has to be checked here.
function checkRouteInputs({ id, inputs }) {
  for (const path of inputs) {
    if (!path.startsWith("cli/") || path.split("/").includes("..") || !existsSync(new URL(`../../${path}`, import.meta.url))) {
      throw new Error(`${id}: missing replay input ${path}`);
    }
  }
}

// --inputs-only checks the affected routes' registered inputs without running Go (local preflight).
function main(argv) {
  const inputsOnly = argv[0] === "--inputs-only";
  const args = inputsOnly ? argv.slice(1) : argv;
  let changed = args;
  if (args[0] === "--base") {
    if (!args[1] || args.length !== 2 || args[1].startsWith("-")) throw new Error("Supply a Git base revision.");
    changed = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", args[1], "HEAD", "--"], {
      cwd: ROOT, encoding: "utf8",
    }).split("\0").filter(Boolean);
  }
  const routes = findRouteContracts(changed);
  const differential = changed.some(differentialPath) ||
    existsSync(new URL("../../cli/internal/quota/testdata/zcode-differential/reference.json", import.meta.url));
  if (!routes.length) console.log("No affected reader route contracts.");
  for (const route of routes) {
    checkRouteInputs(route);
    if (inputsOnly) continue;
    console.log(`Reader route ${route.id}`);
    runTest(route.test);
    // The differential pilot lands independently of the registry. Its fixtures are also checked when present.
    if (route.id.startsWith("zcode.") && differential) {
      runTest({ ...route.test, name: "TestD702ZCodeDifferential" });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
