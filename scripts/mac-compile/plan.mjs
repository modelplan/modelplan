#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Plan for the Mac compile check (mac-compile.yml): which Swift packages a PR touches and which XCTest classes
// to run in each. Ported from the coordinator's compile-first.sh, which used to brief a Mac agent with the same
// selection:
// - a touched file is a file under desktop/native that the PR adds, changes, renames or deletes and that can change a
//   build or a test (#3032: resources and fixtures too, not only sources; documents never);
// - its package is the nearest ancestor directory with a Package.swift;
// - the classes are every `class X: ... XCTestCase` declared in that package, including embedded test targets, attributes
//   such as @MainActor allowed, minus NEVER_RUN and classes disabled in the test build;
// - a class list longer than FILTER_MAX runs the whole package minus NEVER_RUN; a package without XCTest classes
//   only builds its tests.
// - ModelPlanAppIntegration is the exception (it is ~540 window/GUI-style cases, over the compile Mac's time limit):
//   it never runs whole. It builds its tests and runs only the classes declared in the test files the PR itself
//   touches, and at most APP_INTEGRATION_MAX_CLASSES of them. Above that cap the full queue suite runs the tests.
//   A changed test file with no selection fails planning unless its tests are explicitly excluded.
// Rocket-only classes and cases listed in rocket-frozen.json at <base> (never at <head>) stay out of the required run (D709).
// Usage: node scripts/mac-compile/plan.mjs <base> <head> (base: the merge base of main and the PR head), in a clone
// that has both commits. Prints one TSV row per package:
// dir, scratch, mode (filter | skip | build-tests), filter, skip, swiftc flags, optional changed-file evidence (JSON).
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

// Track the owner at each opening brace. A nested type or method body ends at its own
// closing brace, so the next method belongs to the enclosing class again.
export function testCases(source) {
  // Ignore braces in comments and strings. Leave unsupported syntax in the filter
  // when it could change which declarations the scanner sees.
  if (source.includes('"""') || source.includes('#"')) return null;
  const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\\n])*"/g, (text) => {
    if (text.startsWith("/*") && text.includes("/*", 2)) return text;
    return " ";
  });
  if (/["\x60]|\/\*|\*\/|#(?:if|else|elseif|endif)\b/.test(code)) return null;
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

// null means possibly active. A false condition needs a trusted reason to excuse
// a changed file. An empty list proves inactivity but grants no exemption.
function disabled(condition, flags, spi) {
  const reasons = [];
  for (const clause of condition.split("||")) {
    const terms = clause.split("&&").map((term) => term.trim());
    const flag = terms.find((term) => Object.hasOwn(flags, term) && !(spi && term === "MODELPLAN_TEST_ONLY_SPI"));
    if (flag) {
      reasons.push(flag);
    } else if (terms.some((term) => ["false", "!DEBUG", "!os(macOS)", "!canImport(AppKit)"].includes(term)
      || /^os\((?:iOS|tvOS|watchOS|visionOS|Linux|Windows)\)$/.test(term)
      || (!spi && term === "MODELPLAN_TEST_ONLY_SPI"))) {
      reasons.push(null);
    } else {
      return null;
    }
  }
  return reasons.includes(null) ? [] : reasons;
}

function runnableSource(source, flags, spi) {
  if (!source.includes("#if")) return { active: source };
  const branches = [];
  const active = [];
  // Ignore directives in comments and strings, including embedded scripts.
  const code = source.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, " ");
  if (code.includes("*/")) return { active: source }; // nested block comments
  const exclusions = [];
  for (const line of code.split("\n")) {
    const directive = /^\s*#(if|elseif|else|endif)\b(.*)/.exec(line);
    if (directive) {
      const [, kind, condition] = directive;
      if (kind !== "if") branches.pop();
      if (kind !== "endif") branches.push(disabled(condition, flags, spi));
    } else {
      const disabledBy = branches.filter(Boolean);
      if (!disabledBy.length) active.push(line);
      else if (testClasses(line).length || /\bfunc\s+test\w*\s*\(\s*\)/.test(line)) {
        exclusions.push(disabledBy.find((reason) => reason.length) ?? []);
      }
    }
  }
  const trustedFlags = exclusions.every((reason) => reason.length) ? [...new Set(exclusions.flat())] : [];
  return { active: active.join("\n"), trustedFlags };
}

// changed: repo-relative paths the PR touches; files: every tracked path at the head; read(path) -> file text.
// The hosted job runs this planner from its trusted main checkout. The CLI supplies its own base below.
const trusted = () => JSON.parse(readFileSync(new URL(`../../${LEFT_OUT}`, import.meta.url), "utf8"));
const rootPaths = (read) => [...read(`${ROOT}/Package.swift`).matchAll(/path:\s*"([^"]+)"/g)].map((m) => m[1]);

export function plan(changed, files, read, rocket = {}, affected = isInput,
  skips = trusted().skips, flags = trusted().buildFlags) {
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
    const changedTests = new Map();
    const evidence = [];
    // The root compiles test targets inside lane packages even though those packages own the files.
    const embeddedTests = dir === ROOT ? rootPaths(read).filter((p) => p.includes("/Tests/")) : [];
    const swift = files.filter((f) => {
      if (!f.endsWith(".swift")) return false;
      if (dir === ROOT && f.startsWith(`${ROOT}/tools/ci/design-capture-pilot/`)) return false;
      return ownerPackage(f, packages) === dir || embeddedTests.some((p) => f.startsWith(`${ROOT}/${p}/`));
    });
    const selected = limited ? swift.filter((f) => touchedFiles.get(dir).includes(f)) : swift;
    for (const f of selected) {
      sources.set(f, read(f));
      const source = sources.get(f);
      const { active, trustedFlags } = runnableSource(source, flags, NOT_STANDALONE.includes(dir));
      const declared = testClasses(active);
      const required = (c) => !NEVER_RUN.includes(c) && !(limited && frozenClasses.includes(c));
      const candidates = declared.filter(required);
      for (const c of candidates) classes.add(c);
      if (!touchedFiles.get(dir).includes(f)) continue;
      // A production method called test is not an XCTest declaration. A test
      // file can also contribute methods through an extension of another class.
      const named = declared.length ? declared : testClasses(source);
      if (named.length && !named.some(required)) {
        if (limited && named.every((name) => frozenClasses.includes(name))) {
          evidence.push({ file: f, excluded: "trusted frozen classes " + named.join(", ") });
        }
        continue;
      }
      const testPath = /\/[^/]*Tests\//.test(f);
      if (!named.length && !testPath) continue;
      const extensions = !named.length && /\bextension\s+\w+/.test(active) ? testCases(active) : [];
      if (extensions === null) {
        // Unsupported literals leave the case names unknown. Only an already
        // selected XCTest class can supply evidence for this extension.
        for (const [, name] of active.matchAll(/\bextension\s+(\w+)/g)) candidates.push(name);
      } else {
        for (const [name] of extensions) if (required(name)) candidates.push(name);
      }
      if (named.length || /Tests\.swift$/.test(f) || extensions === null || extensions.length) {
        changedTests.set(f, { candidates, trustedFlags, extensions });
      }
    }
    // AppIntegration reads only touched files. A scanned extension with test
    // methods touches its owning class even when the declaration is elsewhere.
    if (limited) {
      const owners = new Set([...changedTests.values()].filter((item) => item.extensions?.length)
        .flatMap((item) => item.candidates.filter((name) => !classes.has(name))));
      if (owners.size) {
        for (const f of swift) {
          if (sources.has(f)) continue;
          const { active } = runnableSource(read(f), flags, false);
          for (const name of testClasses(active)) if (owners.has(name)) classes.add(name);
        }
      }
    }
    function* packageSources() {
      for (const f of swift) yield sources.get(f) ?? read(f);
    }
    const excluded = optInClasses(classes, packageSources(), skips);
    for (const c of excluded) classes.delete(c);
    const filter = [...classes].sort().join("|");
    let mode = "filter";
    if (!filter || (limited && classes.size > APP_INTEGRATION_MAX_CLASSES)) mode = "build-tests";
    else if (!limited && filter.length > FILTER_MAX) mode = "skip";
    for (const [file, { candidates, trustedFlags, extensions }] of changedTests) {
      const selected = [...new Set(candidates.filter((c) => classes.has(c)))];
      if (selected.length) {
        // The class cap defers the whole run, never an empty file.
        if (mode === "build-tests") continue;
        const cases = extensions?.filter(([name]) => classes.has(name)).map(([name, method]) => `${name}/${method}`);
        evidence.push({ file, classes: selected, ...(cases?.length ? { cases } : {}) });
      } else if (extensions === null) {
        evidence.push({ file, warning: "could not be scanned" });
      } else if (candidates.length && candidates.every((c) => excluded.includes(c))) {
        evidence.push({ file, excluded: "trusted capture skips" });
      } else if (!candidates.length && trustedFlags?.length) {
        evidence.push({ file, excluded: "trusted build flags " + trustedFlags.join(", ") });
      } else {
        throw new Error(`No tests selected from changed file ${file}`);
      }
    }
    const extraSkips = limited ? anchored : [];
    if (mode === "skip") extraSkips.push(...excluded);
    return { dir, scratch: dir.replaceAll("/", "_"), mode, filter: mode === "filter" ? filter : "",
      skip: [skip, ...extraSkips].join("|"), ...(evidence.length ? { evidence } : {}) };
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
  const paths = rootPaths(read);
  const embedded = (dir) => {
    if (dir === ROOT) return false;
    const rel = dir.slice(ROOT.length + 1);
    // Both: the root declares this directory's sources as its own targets, and the package depends on the root.
    return paths.some((p) => p.startsWith(rel + "/")) && /\.package\([^)]*path:\s*"\.\."/.test(read(`${dir}/Package.swift`));
  };
  // A seed builds packages without selecting changed tests.
  const packages = new Set(files.filter((f) => f.startsWith(ROOT + "/") && f.endsWith("/Package.swift")).map((f) => path.posix.dirname(f)));
  const manifests = [...new Set(swift.map((f) => ownerPackage(f, packages)).filter(Boolean))].map((dir) => `${dir}/Package.swift`);
  return withTestTargets(plan(manifests, files, read)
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
    const evidence = r.evidence?.map((item) => {
      if (!item.classes) return item;
      const classes = item.classes.filter((c) => !HOSTED_NEVER_RUN.includes(c));
      if (!classes.length) return { file: item.file, excluded: "hosted never-run list" };
      const cases = item.cases?.filter((id) => classes.includes(id.split("/")[0]));
      return { ...item, classes, ...(cases ? { cases } : {}) };
    });
    return { ...r, filter: keep, mode, ...(evidence ? { evidence } : {}),
      skip: [...new Set([...String(r.skip).split("|").filter(Boolean), ...HOSTED_NEVER_RUN])].join("|") };
  });
}

export function toTsv(rows) {
  return rows.map((r) => {
    const fields = [r.dir, r.scratch, r.mode, r.filter || "-", r.skip, r.flags || "-"];
    if (r.evidence) fields.push(JSON.stringify(r.evidence));
    return fields.join("\t");
  }).join("\n");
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
  const leftOut = list("ls-tree", "-z", "--name-only", base, "--", LEFT_OUT).includes(LEFT_OUT)
    ? JSON.parse(git("show", `${base}:${LEFT_OUT}`)) : {};
  const owner = withTestTargets(plan(changed, files, read, rocket, isInput, leftOut.skips ?? {}, leftOut.buildFlags ?? {}), files, changed, read);
  const rows = hosted ? forHosted(owner) : owner;
  process.stdout.write(rows.length ? toTsv(rows) + "\n" : "");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main(process.argv.slice(2));
