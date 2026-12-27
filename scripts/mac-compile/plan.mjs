#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Plan for the Mac compile check (mac-compile.yml): which Swift packages a PR touches and which XCTest classes
// to run in each. Ported from the coordinator's compile-first.sh, which used to brief a Mac agent with the same
// selection:
// - a touched file is a file under desktop/native that the PR adds, changes, renames or deletes and that can change a
//   build or a test (#3032: resources and fixtures too, not only sources; documents never);
// - its package is the nearest ancestor directory with a Package.swift;
// - the classes are every `class X: ... XCTestCase` declared in that package (not in a sub-package), attributes
//   such as @MainActor allowed, minus NEVER_RUN;
// - a class list longer than FILTER_MAX runs the whole package minus NEVER_RUN; a package without XCTest classes
//   only builds its tests.
// - ModelPlanAppIntegration is the exception (it is ~540 window/GUI-style cases, over the compile Mac's time limit):
//   it never runs whole. It builds its tests and runs only the classes declared in the test files the PR itself
//   touches, and at most APP_INTEGRATION_MAX_CLASSES of them (more than that, or none, means build-tests only). The
//   full suite is the GUI and headless legs' job (desktop.yml, native-test-partition.json).
// Rocket-only classes and cases listed in rocket-frozen.json at <base> (never at <head>) stay out of the required run (D709).
// Usage: node scripts/mac-compile/plan.mjs <base> <head> (base: the merge base of main and the PR head), in a clone
// that has both commits. Prints one TSV row per package:
// dir, scratch name, mode (filter | skip | build-tests), filter pattern, skip pattern, extra swiftc flags (- for none).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = "desktop/native";
// A changed file that can change a build or a test. The pull request job passes the stricter macAffected (rules.mjs).
export const isInput = (file) => !file.endsWith(".md");
// DockBehaviourTests, DockClickFocusTests and CockpitContextMenuAndReloadTests need the real window server or event
// queue (a shared compile Mac delivers other events first; GUI CI runs them). GeneratedDecoderTests and
// GeneratedConsentPortTests are frozen (#315); hosted CI skips them too.
export const NEVER_RUN = Object.freeze(["DockBehaviourTests", "DockClickFocusTests", "CockpitContextMenuAndReloadTests", "GeneratedDecoderTests", "GeneratedConsentPortTests"]);
// D480 (11-27): hosted macos-15 measures SettingsB5GridTests a consistent +7 px off (it passes on the owner's GUI runner), so the
// hosted pull request job (mac-compile-pr.yml, D486) never runs these classes; the owner pool and the GUI legs still do.
export const HOSTED_NEVER_RUN = Object.freeze(["SettingsB5GridTests"]);
const LEFT_OUT = "desktop/native/tools/ci/gui-left-out.json";
const PARTITION = "desktop/native/tools/ci/native-test-partition.json";
const MODULE = "ModelPlanAppIntegrationTests"; // swift test ids read <module>.<class>/<test>
export const FILTER_MAX = 700;
export const LIMITED_PACKAGE = "ModelPlanAppIntegration";
// Past this many touched classes a "targeted" run is just the broad suite again, which overran the 45 minute limit.
export const APP_INTEGRATION_MAX_CLASSES = 8;
export const CLASS_RE = /^[ \t]*(?:@[A-Za-z0-9_]+(?:\([^)]*\))?[ \t]+)*(?:(?:final|open|public|internal|private|fileprivate) )*class ([A-Za-z0-9_]+)[ \t]*:[ \t]*[A-Za-z0-9_., ]*XCTestCase/gm;

// Nearest ancestor of file (a repo-relative path) that is a package directory, or null.
export function ownerPackage(file, packages) {
  let p = path.posix.dirname(file);
  while (p !== "." && p !== "/" && p !== "") {
    if (packages.has(p)) return p;
    p = path.posix.dirname(p);
  }
  return null;
}

export function testClasses(source) {
  return [...source.matchAll(CLASS_RE)].map((m) => m[1]);
}

function swiftCode(source) {
  // Ignore braces in comments and strings. Leave unsupported syntax in the filter
  // when it could change which declarations the scanner sees.
  if (/##"|#"""|\\#\(/.test(source)) return null;
  const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|#"[^\n]*?"#|"""[ \t]*\n[\s\S]*?\n[ \t]*"""|"(?:\\.|[^"\\\n])*"/g, (text) => {
    if (text.startsWith("/*") && text.includes("/*", 2)) return text;
    return " ";
  });
  return /["\x60]|\/\*|\*\//.test(code) ? null : code;
}

// Track the owner at each opening brace. A nested type or method body ends at its own
// closing brace, so the next method belongs to the enclosing class again.
function testCases(source) {
  if (source.includes('#"')) return null;
  const code = swiftCode(source);
  if (code === null || /#(?:if|else|elseif|endif)\b/.test(code)) return null;
  const scopes = [];
  const cases = [];
  const tokens = /\b(?:class|extension)\s+(\w+)\s*(?::[\w., \t]+)?\{|\bfunc\s+(test\w*)|[{}]/g;
  for (const [token, owner, method] of code.matchAll(tokens)) {
    if (owner || token === "{") scopes.push(owner);
    else if (token === "}") {
      if (!scopes.length) return null;
      scopes.pop();
    } else if (method) {
      // Only a direct member of a known class or extension proves a case can be left out.
      if (scopes.length !== 1 || !scopes[0]) return null;
      cases.push([scopes[0], method]);
    }
  }
  return scopes.length ? null : cases;
}

// Check the whole package, including extensions in untouched files. Keep a class unless
// we find at least one case and all are listed.
function optInClasses(classes, sources, skips) {
  const candidates = new Set(Object.keys(skips).map((id) => id.split("/")[0]).filter((c) => classes.has(c)));
  if (!candidates.size) return [];
  const seen = new Set();
  for (const source of sources) {
    const mentioned = [...candidates].filter((c) => source.includes(c));
    if (!mentioned.length) continue;
    const cases = testCases(source);
    if (!cases) {
      for (const c of mentioned) candidates.delete(c);
      continue;
    }
    for (const [name, method] of cases) {
      if (!candidates.has(name)) continue;
      seen.add(name);
      if (!Object.hasOwn(skips, name + "/" + method)) candidates.delete(name);
    }
  }
  return [...candidates].filter((c) => seen.has(c));
}

function testPolicy(read) {
  const { skips, buildFlags } = read(LEFT_OUT);
  const allowed = read(PARTITION).packages?.["app-integration"]?.allowedSkips;
  return { skips, buildFlags, allowed };
}

// The plain compile row never supplies the U11 CLI. Other partition skips
// (e.g. a missing display) can still run, so unknown reasons keep their tests.
function needsRealCLI({ reason }) {
  return /^requires the (?:real synthetic-test|synthetic real) CLI supplied and required by the U11 workflow$/.test(reason)
    || /^needs the real synthetic-test CLI, which the native job does not build(?:; U11 builds and supplies it)?$/.test(reason);
}

// A file wholly behind an opt-in build flag contributes no class to the plain build.
// Keep conditional declarations with other branches in the filter.
function flaggedFile(source, buildFlags) {
  if (!source.includes("#if")) return false;
  const guard = swiftCode(source)?.trim().match(/^#if[ \t]+(\w+)[ \t]*\n([\s\S]*)\n[ \t]*#endif$/);
  if (!guard || !Object.hasOwn(buildFlags, guard[1])) return false;
  let depth = 0;
  for (const [, directive] of guard[2].matchAll(/^[ \t]*#(if|else|elseif|endif)\b/gm)) {
    if (directive === "if") depth++;
    else if (depth === 0) return false; // An outer branch or an earlier end to the guard.
    else if (directive === "endif") depth--;
  }
  return depth === 0;
}

// changed: repo-relative paths the PR touches; files: every tracked path at the head; read(path) -> file text.
export function plan(changed, files, read, rocket = {}, affected = isInput,
  // The hosted job runs this planner from its trusted main checkout. The CLI supplies its own base below.
  { skips = {}, buildFlags = {}, allowed = {} } = testPolicy((file) =>
    JSON.parse(readFileSync(new URL(`../../${file}`, import.meta.url), "utf8")))) {
  const cliSkips = Object.entries(allowed).filter(([, rule]) => needsRealCLI(rule));
  const appSkips = { ...skips, ...Object.fromEntries(cliSkips) };
  const packages = new Set(files.filter((f) => f.startsWith(ROOT + "/") && /(^|\/)Package\.swift$/.test(f)).map((f) => path.posix.dirname(f)));
  const touched = new Set();
  const touchedFiles = new Map();
  for (const f of changed) {
    if (!f.startsWith(ROOT + "/") || !affected(f)) continue;
    const pkg = ownerPackage(f, packages);
    if (!pkg) continue;
    touched.add(pkg);
    if (!touchedFiles.has(pkg)) touchedFiles.set(pkg, []);
    touchedFiles.get(pkg).push(f);
  }
  const skip = NEVER_RUN.join("|");
  const prefix = "app-integration:";
  const frozenClasses = (rocket.nativeGuiClasses ?? []).filter((name) => /^app-integration:\w+$/.test(name))
    .map((name) => name.slice(prefix.length));
  const frozenCases = Object.keys(rocket.nativeGuiCases ?? {}).filter((name) => /^app-integration:\w+\/test\w+$/.test(name))
    .map((name) => name.slice(prefix.length));
  // Every selector is anchored to the test module and the class (and case), so "G3CardMarkAndGapTests" cannot also skip "TEG3CardMarkAndGapTests".
  const anchored = [...frozenClasses.map((c) => `^${MODULE}\\.${c}/`), ...frozenCases.map((c) => `^${MODULE}\\.${c}$`)];
  return [...touched].sort().map((dir) => {
    const limited = path.posix.basename(dir) === LIMITED_PACKAGE;
    const classes = new Set();
    const sources = new Map();
    const swift = files.filter((f) => f.endsWith(".swift") && ownerPackage(f, packages) === dir);
    const selected = limited ? swift.filter((f) => touchedFiles.get(dir).includes(f)) : swift;
    for (const f of selected) {
      sources.set(f, read(f));
      if (limited && flaggedFile(sources.get(f), buildFlags)) continue;
      for (const c of testClasses(sources.get(f))) {
        if (!NEVER_RUN.includes(c) && !(limited && frozenClasses.includes(c))) classes.add(c);
      }
    }
    function* packageSources() {
      for (const f of swift) yield sources.get(f) ?? read(f);
    }
    const excluded = optInClasses(classes, packageSources(), limited ? appSkips : skips);
    for (const c of excluded) classes.delete(c);
    const filter = [...classes].sort().join("|");
    let mode = "filter";
    if (!filter || (limited && classes.size > APP_INTEGRATION_MAX_CLASSES)) mode = "build-tests";
    else if (!limited && filter.length > FILTER_MAX) mode = "skip";
    const extraSkips = limited ? anchored : [];
    if (mode === "skip") extraSkips.push(...excluded);
    return { dir, scratch: dir.replaceAll("/", "_"), mode, filter: mode === "filter" ? filter : "",
      skip: [skip, ...extraSkips].join("|") };
  });
}

// Packages that cannot be built standalone by a PR run (it passes no extra flags): the U11 verification host needs
// -DMODELPLAN_TEST_ONLY_SPI on its dependencies, which only trusted-mac.yml passes.
export const NOT_STANDALONE = Object.freeze(["desktop/native/verification"]);

// Seed run (owner dispatch on main): every row a PR run can schedule (withTestTargets), each built with its tests (never run)
// in its own scratch and the same flags, so a PR row always finds its warm products. The verification host is built too, with
// the SPI flag it needs. Left out: sub-packages whose sources the root package already declares as its own targets
// (declared by the root and depending on it, so a standalone build fails with "conflicting name": ModelPlanCockpitShell,
// ModelPlanField; run 44422368763).
export function seedPlan(files, read) {
  const swift = files.filter((f) => f.startsWith(ROOT + "/") && f.endsWith(".swift"));
  const rootPaths = [...read(`${ROOT}/Package.swift`).matchAll(/path:\s*"([^"]+)"/g)].map((m) => m[1]);
  const embedded = (dir) => {
    if (dir === ROOT) return false;
    const rel = dir.slice(ROOT.length + 1);
    // Both: the root declares this directory's sources as its own targets, and the package depends on the root.
    return rootPaths.some((p) => p.startsWith(rel + "/")) && /\.package\([^)]*path:\s*"\.\."/.test(read(`${dir}/Package.swift`));
  };
  return withTestTargets(plan(swift, files, read)
    .filter((r) => !embedded(r.dir))
    .map((r) => ({ ...r, mode: "build-tests", filter: "" })), files, swift, read, { seed: true });
}

// The merge group (trusted-mac.yml) builds test targets a PR's touched-package list never reaches: a source change in one
// package can break the tests or host of a package that depends on it (#1051/#1103: AppIntegration's tests; a Selection-
// only change breaking a root-only test caller; a Settings-only change breaking the wired verification host). A PR whose
// test targets do not compile must fail mac-compile, so every package that depends (transitively) on a changed package is
// built too, tests built and never run. The graph comes from the Package.swift files, not a hand list: a `.package(...
// path:)` dependency is an edge, and so is a root target whose `path:` lies inside a sub-package directory (the root
// compiles those sources as its own targets). SwiftPM allows an import only along these edges, so they are the import graph.
// The merge group also compiles AppIntegration and the verification host with -DMODELPLAN_TEST_ONLY_SPI, which switches
// extra test-only code on (U11WiredAdapter failed #1252 for lack of it), so those two are built in that configuration
// too (the verification host only in it); the seed builds the same rows.
export const SPI_FLAG = "-DMODELPLAN_TEST_ONLY_SPI";
export const SPI_PACKAGES = Object.freeze([`${ROOT}/${LIMITED_PACKAGE}`, `${ROOT}/ModelPlanCockpitWeb`, ...NOT_STANDALONE]);

export function localPackageDependencies(dir, manifest) {
  return [...manifest.matchAll(/\.package\([^)]*?path:\s*"([^"]+)"/g)]
    .map((match) => path.posix.normalize(path.posix.join(dir, match[1])));
}

// dependents: package dir -> Set of package dirs that directly depend on it.
export function dependencyGraph(files, read) {
  const packages = new Set(files.filter((f) => /(^|\/)Package\.swift$/.test(f)).map((f) => path.posix.dirname(f)));
  const dependents = new Map([...packages].map((d) => [d, new Set()]));
  for (const dir of packages) {
    const text = read(`${dir}/Package.swift`) ?? "";
    for (const dep of localPackageDependencies(dir, text)) {
      if (dep !== dir && dependents.has(dep)) dependents.get(dep).add(dir);
    }
    if (dir === ROOT) {
      for (const m of text.matchAll(/path:\s*"([^"]+)"/g)) {
        for (const sub of packages) if (sub !== ROOT && sub.startsWith(ROOT + "/") && m[1].startsWith(sub.slice(ROOT.length + 1) + "/")) dependents.get(sub).add(ROOT);
      }
    }
  }
  return { packages, dependents };
}

// Packages that depend, directly or not, on any package owning a changed input (the touched ones included).
export function dependentClosure(changed, files, read, affected = isInput) {
  const { packages, dependents } = dependencyGraph(files, read);
  const seen = new Set();
  const queue = changed.filter(affected).map((f) => ownerPackage(f, packages)).filter(Boolean);
  while (queue.length) {
    const d = queue.pop();
    if (seen.has(d)) continue;
    seen.add(d);
    queue.push(...dependents.get(d));
  }
  return seen;
}

export function withTestTargets(rows, files, changed, read, { seed = false, affected = isInput } = {}) {
  const { dependents } = dependencyGraph(files, read);
  const embedded = (dir) => {
    if (dir === ROOT || !dir.startsWith(ROOT + "/")) return false;
    // Both: the root declares this directory's sources as its own targets, and the package depends on the root.
    return dependents.get(dir)?.has(ROOT) && dependents.get(ROOT)?.has(dir);
  };
  const out = rows.map((r) => (NOT_STANDALONE.includes(r.dir) ? { ...r, scratch: r.dir.replaceAll("/", "_") + "_spi", flags: SPI_FLAG } : r)); // one scratch name per (package, flags)
  const skip = NEVER_RUN.join("|");
  const add = (dir, flags) => {
    const scratch = dir.replaceAll("/", "_") + (flags ? "_spi" : "");
    if (!out.some((r) => r.dir === dir && (r.flags || "") === (flags || ""))) out.push({ dir, scratch, mode: "build-tests", filter: "", skip, ...(flags ? { flags } : {}) });
  };
  const closure = seed ? new Set(files.filter((f) => /(^|\/)Package\.swift$/.test(f)).map((f) => path.posix.dirname(f))) : dependentClosure(changed, files, read, affected);
  for (const dir of [...closure].sort()) {
    if (!dir.startsWith(ROOT + "/") && dir !== ROOT) continue; // other trees (clients/swift...) have their own CI; here only their dependents matter
    if (embedded(dir)) continue;
    if (!NOT_STANDALONE.includes(dir)) add(dir);
    if (SPI_PACKAGES.includes(dir)) add(dir, SPI_FLAG);
  }
  return out;
}

// The rows for the hosted pool: HOSTED_NEVER_RUN classes leave every filter and join every skip pattern. A filter left
// empty only builds its tests.
export function forHosted(rows) {
  return rows.map((r) => {
    const keep = r.filter && r.filter !== "-" ? r.filter.split("|").filter((c) => !HOSTED_NEVER_RUN.includes(c)).join("|") : r.filter;
    const mode = r.mode === "filter" && !keep ? "build-tests" : r.mode;
    return { ...r, filter: keep, mode, skip: [...new Set([...String(r.skip).split("|").filter(Boolean), ...HOSTED_NEVER_RUN])].join("|") };
  });
}

export function toTsv(rows) {
  return rows.map((r) => [r.dir, r.scratch, r.mode, r.filter || "-", r.skip, r.flags || "-"].join("\t")).join("\n");
}

// Trees whose Package.swift files form the dependency graph (desktop/native packages depend on these).
const TREES = [ROOT, "clients/swift", "desktop/official-visuals", "desktop/third-party"];

function main(argv) {
  const hosted = argv.includes("--hosted");
  argv = argv.filter((a) => a !== "--hosted");
  const seed = argv[0] === "--seed";
  const [base, head] = seed ? [null, argv[1]] : argv;
  if (!head || (!seed && !base)) throw new Error("usage: plan.mjs <base> <head> | plan.mjs --seed <head>");
  const git = (...a) => execFileSync("git", a, { encoding: "utf8", maxBuffer: 64 << 20 });
  const list = (...a) => git(...a).split("\0").filter(Boolean);
  if (seed) {
    const all = list("ls-tree", "-r", "-z", "--name-only", head, "--", ...TREES);
    process.stdout.write(toTsv(seedPlan(all, (f) => git("show", `${head}:${f}`))) + "\n");
    return;
  }
  const changed = list("diff", "--no-renames", "--name-only", "-z", "--diff-filter=ACMRD", base, head, "--", ...TREES);
  const files = list("ls-tree", "-r", "-z", "--name-only", head, "--", ...TREES);
  // PR files are only read as text (git show), never checked out or run here.
  const read = (f) => git("show", `${head}:${f}`);
  // The Rocket-only exclusions come from the trusted base (the merge base with main), never from the PR head: a PR that
  // adds entries cannot exempt its own tests; the entries take effect after it merges.
  const rocketPath = "desktop/tests/cockpit/rocket-frozen.json";
  const rocket = list("ls-tree", "-z", "--name-only", base, "--", rocketPath).includes(rocketPath)
    ? JSON.parse(git("show", `${base}:${rocketPath}`)) : {};
  const policy = testPolicy((file) => list("ls-tree", "-z", "--name-only", base, "--", file).includes(file)
    ? JSON.parse(git("show", `${base}:${file}`)) : {});
  const owner = withTestTargets(plan(changed, files, read, rocket, isInput, policy), files, changed, read);
  const rows = hosted ? forHosted(owner) : owner;
  process.stdout.write(rows.length ? toTsv(rows) + "\n" : "");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main(process.argv.slice(2));
