// SPDX-License-Identifier: MIT
// Turns the "Design-captures:" line of a PR body into the list of registered capture scenarios to run.
// The trusted parser checks the head's registry. Main's registry is used only to diagnose a missing scene.
import fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ID = /^[a-z0-9][a-z0-9-]*$/;
const TEST_DIR = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/";
const TOOLS_DIR = "desktop/native/tools/ci/";
export const SCENE_DIR = TOOLS_DIR + "design-captures.d";
const SURFACES = [
  "desktop/native/ModelPlanSettings/Sources/",
  "desktop/native/ModelPlanTEShell/Sources/",
  "desktop/native/ModelPlanCockpitShell/Sources/",
  "desktop/native/ModelPlanCockpitWeb/Sources/",
];
const plainPath = (p) => typeof p === "string" && !p.startsWith("/") && p.split("/").every((s) => s && s !== "." && s !== "..");

export function readCaptures(input = fileURLToPath(new URL("../" + SCENE_DIR, import.meta.url))) {
  // Remove the single-file fallback once no open PR head uses the old registry.
  const fromFile = input.endsWith(".json");
  const root = fromFile ? join(dirname(input), basename(SCENE_DIR)) : input;
  const legacy = fromFile ? input : join(dirname(input), "design-capture-registry.json");
  const files = fs.existsSync(root) ? fs.readdirSync(root).filter(file => file.endsWith(".json")) : [];
  if (!files.length) {
    const registry = JSON.parse(fs.readFileSync(legacy, "utf8"));
    const problems = registryProblems(registry);
    if (problems.length) throw new Error(problems.join("; "));
    return registry;
  }
  return captureRegistry(files, file => fs.readFileSync(join(root, file), "utf8"));
}

// The gate can read the same registry from a commit without checking out PR code.
export function captureRegistry(files, read) {
  const scenarios = Object.create(null);
  const surfaces = SURFACES.map(path => ({ path, scenarios: [] }));
  let primary;
  for (const file of files.sort()) {
    const { id, surfaces: paths, default: isDefault = false, ...scene } = JSON.parse(read(file));
    if (typeof id !== "string" || !ID.test(id)) throw new Error(`${file}: invalid scene id`);
    if (Object.hasOwn(scenarios, id)) throw new Error(`${file}: duplicate scene ${id}`);
    if (file !== id + ".json") throw new Error(`${file}: expected ${id}.json`);
    if (typeof isDefault !== "boolean" || (isDefault && primary)) throw new Error(`${file}: invalid or duplicate default`);
    if (isDefault) primary = id;
    if (!Array.isArray(paths)) throw new Error(`${file}: surfaces must be a list`);
    for (const path of paths) {
      const surface = surfaces.find(s => s.path === path);
      if (!surface) throw new Error(`${file}: unknown surface ${path}`);
      if (surface.scenarios.includes(id)) throw new Error(`${file}: duplicate surface ${path}`);
      surface.scenarios.push(id);
    }
    scenarios[id] = scene;
  }
  const registry = { default: primary, scenarios, surfaces: surfaces.filter(s => s.scenarios.length) };
  const problems = registryProblems(registry);
  if (problems.length) throw new Error(problems.join("; "));
  return registry;
}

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
  const surfaces = registry.surfaces ?? [];
  if (!Array.isArray(surfaces)) return [...problems, "surfaces must be a list"];
  for (const s of surfaces) {
    if (typeof s?.path !== "string" || !s.path.endsWith("/") || !plainPath(s.path.slice(0, -1))) problems.push(`surface ${s?.path}: path must be a directory ending in /`);
    if (!Array.isArray(s?.scenarios) || !s.scenarios.length || !s.scenarios.every((id) => Object.hasOwn(scenarios, id))) {
      problems.push(`surface ${s?.path}: scenarios must list registered ids`);
    }
  }
  return problems;
}

const DECLARED = /^\s*design-captures\s*:/im;
export const declares = (body) => DECLARED.test(body ?? "");
const visualLines = (body) => String(body ?? "").split("\n")
  .flatMap((line) => /^\s*Visual-change\s*:[ \t]*(\S.*)/i.exec(line.replace(/[*`]/g, ""))?.[1] ?? []);
const isNone = (value) => /^none\b/i.test(value);
// A Visual-change line that declares something: bold or code marks aside, a value that does not start with "none".
export const visualChange = (body) => visualLines(body).some((value) => !isNone(value));

// Why a PR needs a Design-captures line it does not have, or null. paths: its changed files. A change under a registered
// surface needs one unless every Visual-change line says none, and there is one: silence is not a declaration.
export function missingDeclaration(body, paths, registry) {
  const touched = (registry.surfaces ?? []).filter((s) => paths.some((p) => p.startsWith(s.path)));
  if (!touched.length || declares(body)) return null;
  if (visualLines(body).length && !visualChange(body)) return null;
  const ids = [...new Set(touched.flatMap((s) => s.scenarios))];
  return `This PR changes ${touched.map((s) => s.path).join(", ")}, which design captures show, but its body has no Design-captures line. ` +
    `Add "Design-captures: <id>[, <id>...]" with the scenarios that show the change (for these paths: ${ids.join(", ")}), ` +
    'or "Visual-change: none" when nothing visible changes. See docs/design-captures.md';
}

// Returns { ids } or { error }. No declaration selects the registry default.
export function parseDeclaration(body, registry, main) {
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
        if (main && Object.hasOwn(main.scenarios, id)) {
          return { error: `merge main: scene ${id} came after this branch` };
        }
        const known = Object.keys(registry.scenarios).sort().join(", ");
        return { error: `Unknown design-capture scenario "${raw.trim()}". Registered: ${known}` };
      }
      if (!ids.includes(id)) ids.push(id);
    }
  }
  return { ids };
}

export function plan(body, registry, paths = [], main) {
  const parsed = parseDeclaration(body, registry, main);
  if (parsed.error) return parsed;
  const missing = missingDeclaration(body, paths, registry);
  if (missing) return { error: missing, missingDeclaration: true };
  return { scenarios: parsed.ids.map((id) => ({ ...registry.scenarios[id], id })), npm: parsed.ids.some((id) => registry.scenarios[id].npmBuild) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const registry = readCaptures(process.argv[2]);
  if (process.argv[3] === "--outputs") {
    console.log(JSON.stringify(registry.scenarios[process.argv[4]].outputs));
    process.exit(0);
  }
  const main = process.argv[3] && readCaptures(process.argv[3]);
  const paths = process.env.CHANGED_FILES ? fs.readFileSync(process.env.CHANGED_FILES, "utf8").split("\n").filter(Boolean) : [];
  const result = plan(process.env.PR_BODY ?? "", registry, paths, main);
  if (result.error) {
    if (result.missingDeclaration && process.env.GITHUB_OUTPUT) {
      fs.appendFileSync(process.env.GITHUB_OUTPUT, "missing_declaration=true\n");
    }
    console.log(`::error::${result.error}`);
    process.exit(1);
  }
  console.log(`Scenarios: ${result.scenarios.map((s) => s.id).join(", ")}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `plan=${JSON.stringify(result)}\nnpm=${result.npm}\n`);
}
