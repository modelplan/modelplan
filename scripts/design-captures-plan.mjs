// SPDX-License-Identifier: MIT
// Turns the "Design-captures:" line of a PR body into the list of registered capture scenarios to run.
// The workflow runs this from the trusted main checkout, with the registry from that checkout and the PR body
// read from the API; nothing from the PR's own files is executed or trusted.
import fs from "node:fs";
import { fileURLToPath } from "node:url";

const ID = /^[a-z0-9][a-z0-9-]*$/;
const TEST_DIR = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/";
const TOOLS_DIR = "desktop/native/tools/ci/";
const plainPath = (p) => typeof p === "string" && !p.startsWith("/") && p.split("/").every((s) => s && s !== "." && s !== "..");

export function registryProblems(registry) {
  const problems = [];
  const scenarios = registry?.scenarios;
  if (!scenarios || typeof scenarios !== "object" || Array.isArray(scenarios)) return ["registry has no scenarios object"];
  for (const [id, s] of Object.entries(scenarios)) {
    const bad = (why) => problems.push(`${id}: ${why}`);
    if (!ID.test(id)) bad("id must be lowercase letters, digits and hyphens");
    if (typeof s?.filter !== "string" || !/^\w+\/\w+$/.test(s.filter)) bad("filter must be Class/testName");
    if (!Array.isArray(s?.harnessFiles) || !s.harnessFiles.every((p) => plainPath(p) && (p.startsWith(TEST_DIR) || p.startsWith(TOOLS_DIR)) && p.endsWith(".swift"))) {
      bad(`harnessFiles must be .swift files under ${TEST_DIR} or ${TOOLS_DIR}`);
    }
    if (!Array.isArray(s?.swiftFlags) || !s.swiftFlags.every((f) => /^-D[A-Z0-9_]+$/.test(f))) bad("swiftFlags must be -DNAME flags");
    if (typeof s?.npmBuild !== "boolean") bad("npmBuild must be a boolean");
    if (!Array.isArray(s?.outputs) || !s.outputs.length || !s.outputs.every((f) => /^[\w.-]+$/.test(f) && f !== "." && f !== "..")) {
      bad("outputs must list plain file names");
    }
    if (s?.verifier !== null && !(plainPath(s?.verifier) && s.verifier.startsWith(TOOLS_DIR) && s.verifier.endsWith(".py"))) {
      bad(`verifier must be null or a .py under ${TOOLS_DIR}`);
    }
  }
  if (!ID.test(registry.default ?? "") || !(registry.default in scenarios)) problems.push("default must name a registered scenario");
  return problems;
}

// Returns { ids } or { error }. No declaration selects the registry default.
export function parseDeclaration(body, registry) {
  const problems = registryProblems(registry);
  if (problems.length) return { error: `The design-capture registry is invalid: ${problems.join("; ")}` };
  const lines = String(body ?? "").split(/\r?\n/).filter((l) => /^\s*design-captures\s*:/i.test(l));
  if (!lines.length) return { ids: [registry.default] };
  const ids = [];
  for (const line of lines) {
    const value = line.replace(/^\s*design-captures\s*:/i, "").trim();
    if (!value) return { error: "The Design-captures line lists no scenario" };
    for (const raw of value.split(",")) {
      const id = raw.trim().toLowerCase();
      if (!Object.hasOwn(registry.scenarios, id)) {
        const known = Object.keys(registry.scenarios).join(", ");
        return { error: `Unknown design-capture scenario "${raw.trim()}". Registered: ${known}` };
      }
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return { ids };
}

export function plan(body, registry) {
  const parsed = parseDeclaration(body, registry);
  if (parsed.error) return parsed;
  return { scenarios: parsed.ids.map((id) => ({ id, ...registry.scenarios[id] })), npm: parsed.ids.some((id) => registry.scenarios[id].npmBuild) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const registry = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
  const result = plan(process.env.PR_BODY ?? "", registry);
  if (result.error) {
    console.log(`::error::${result.error}`);
    process.exit(1);
  }
  console.log(`Scenarios: ${result.scenarios.map((s) => s.id).join(", ")}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `plan=${JSON.stringify(result)}\nnpm=${result.npm}\n`);
}
