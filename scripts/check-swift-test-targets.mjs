#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Every Swift test target below desktop/native is run by some workflow (#3298). GitHub does not know Swift targets, so a
// package that no job names keeps tests that never run: this compares the two sides.
//
// A target counts as run when a `swift test --package-path <dir>` in a workflow or a composite action reaches its source
// directory (the package's own manifest, or another manifest that declares the same directory: the root desktop/native
// manifest runs most lane packages that way) and leaves at least one XCTest case in. `swift test list` and
// a `--filter` run do not count. `--skip` takes tests out, and so does the `preexistingSkip` of
// native-test-partition.json for a run whose arguments come from a shell array: the native test partition builds those
// arrays and verifies that its legs ran the rest of the package.
//
// A target that only an opt-in or manual workflow runs is listed in OPT_IN with its reason. A target that is built and
// never run on purpose is listed in FROZEN with its reason, and is printed as not run.
//
// Limits: it reads this checkout's workflows, so an edit of trusted-mac.yml counts before the callers' pin moves to it,
// and it judges by workflow triggers, not by each job's `if:`. It finds classes as the pull request Mac planner does
// (XCTest only): a target in which it finds none is red.
import { readFileSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { testClasses } from "./mac-compile/plan.mjs";

export const NATIVE = "desktop/native";
// "<package dir>#<target>": "why only an opt-in or manual workflow runs it".
export const OPT_IN = Object.freeze({});
// "<package dir>#<target>": "why it is built and never run".
export const FROZEN = Object.freeze({
  "desktop/native#ModelPlanAppCLIContractTests": "frozen (#315): its only class, GeneratedDecoderTests, is left out by --skip in the native job",
  "desktop/native/ModelPlanAppIntegration#ModelPlanAppCLIConsentContractTests": "frozen (#315): its only class, GeneratedConsentPortTests, is in preexistingSkip of native-test-partition.json",
});
const PARTITION = `${NATIVE}/tools/ci/native-test-partition.json`;
const AUTOMATIC_TRIGGERS = ["push", "pull_request", "pull_request_target", "merge_group", "schedule"];
// Its only trigger is workflow_dispatch, but train-cadence.yml dispatches it for main: not a manual workflow.
export const DISPATCHED_AUTOMATICALLY = [".github/workflows/train.yml"];

const SWIFT_COMMENTS = /("(?:\\.|[^"\\\n])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;

// The text of one call's own arguments, without what nested (...) and [...] hold (.product(name:) is not the target's).
function ownArguments(code, start) {
  let depth = 1, own = "";
  for (let i = start; i < code.length; i++) {
    const c = code[i];
    if (c === '"') {
      const literal = /"(?:\\.|[^"\\\n])*"/y;
      literal.lastIndex = i;
      const found = literal.exec(code);
      if (!found) break;
      if (depth === 1) own += found[0];
      i += found[0].length - 1;
    } else if (c === "(" || c === "[") {
      depth++;
    } else if (c === ")" || c === "]") {
      if (--depth === 0) return own;
    } else if (depth === 1) {
      own += c;
    }
  }
  throw new Error("unbalanced testTarget(...)");
}

export function testTargets(manifest) {
  const code = manifest.replace(SWIFT_COMMENTS, (_, literal) => literal ?? " ");
  return [...code.matchAll(/\.testTarget\s*\(/g)].map((call) => {
    const own = ownArguments(code, call.index + call[0].length);
    const name = /\bname\s*:\s*"([^"]+)"/.exec(own)?.[1];
    if (!name) throw new Error("a testTarget without a literal name");
    const path = /\bpath\s*:\s*"([^"]+)"/.exec(own)?.[1];
    if (!path && /\bpath\s*:/.test(own)) throw new Error(`${name}: path is not a literal`);
    if (/\b(sources|exclude)\s*:/.test(own)) throw new Error(`${name}: sources/exclude narrow a test target; teach this check first`);
    return { name, path: path ?? `Tests/${name}` };
  });
}

// The words of one shell command, up to the first pipe, redirect, separator or comment.
function commandWords(rest) {
  const words = [];
  for (const [word] of rest.matchAll(/\d*[<>]|(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'|;&<>()#])+|[|;&()#]/g)) {
    if (/^(\d*[<>]|[|;&()#])$/.test(word)) break;
    words.push(word.replace(/^(["'])([\s\S]*)\1$/, "$2"));
  }
  return words;
}

// Whether the text before a command leaves it inside a string or behind a comment.
const notACommand = (prefix) => {
  let open = "";
  for (let i = 0; i < prefix.length; i++) {
    const c = prefix[i];
    if (c === "\\" && open !== "'") i++;
    else if (open) open = c === open ? "" : open;
    else if (c === '"' || c === "'") open = c;
    else if (c === "#" && /\s/.test(prefix[i - 1] ?? " ")) return true;
  }
  return open !== "";
};

// Every `swift test` of one workflow or action file: the package it names and how it is narrowed.
export function swiftTestRuns(text) {
  const runs = [];
  let variables = {};
  for (const line of text.replace(/\\\r?\n\s*/g, " ").split("\n")) {
    if (/^\s*-\s+(name|id|if|uses|run|env|shell)\s*:/.test(line)) variables = {}; // a new step: its shell starts empty
    const assigned = /^\s*(\w+)=(["']?)([\w./-]+)\2\s*$/.exec(line);
    if (assigned) variables[assigned[1]] = assigned[3];
    if (/^\s*(-\s+)?(name|if)\s*:|^\s*(-\s+)?(run:\s*)?(echo|printf)\b/.test(line)) continue;
    for (const call of line.matchAll(/(?<![\w./-])swift\s+test(?=\s)/g)) {
      if (notACommand(line.slice(0, call.index))) continue;
      const words = commandWords(line.slice(call.index + call[0].length));
      if (words[0] === "list" || words.includes("--list-tests")) continue;
      const values = (flag) => words.flatMap((w, i) => (w === flag ? [words[i + 1] ?? ""] : w.startsWith(`${flag}=`) ? [w.slice(flag.length + 1)] : []));
      const named = values("--package-path")[0]?.replace(/^\$\{?(\w+)\}?$/, (all, variable) => variables[variable] ?? all);
      if (!named) continue;
      const array = words.some((w) => /^\$\{\w+\[@\]\}$/.test(w));
      const swiftFlags = values("-Xswiftc");
      const defines = swiftFlags.flatMap((flag, i) => {
        if (flag === "-D") return [swiftFlags[i + 1]];
        return flag.startsWith("-D") ? [flag.slice(2)] : [];
      });
      if ((values("--configuration")[0] ?? values("-c")[0] ?? "debug") === "debug") defines.push("DEBUG");
      runs.push({ dir: posix.normalize(named).replace(/\/$/, ""), filtered: values("--filter").length > 0, skip: values("--skip"), array, defines });
    }
  }
  return runs;
}

function triggers(text) {
  const block = /^on:[ \t]*([^\n]*)\n((?:(?:[ \t]+[^\n]*|#[^\n]*|)(?:\n|$))*)/m.exec(text);
  if (!block) return [];
  const inline = block[1].replace(/#.*$/, "").match(/\w+/g);
  if (inline) return inline;
  const lines = block[2].split("\n").filter((l) => l.trim() && !l.trim().startsWith("#"));
  const indent = lines[0]?.match(/^\s*/)[0].length;
  return lines.filter((l) => l.match(/^\s*/)[0].length === indent).map((l) => /\w+/.exec(l)?.[0]);
}

// The workflow and action files that start without a person: those with an automatic trigger, and all they call.
export function automaticFiles(files) {
  const workflows = [...files.keys()].filter((f) => f.startsWith(".github/workflows/"));
  const reached = new Set(workflows.filter((f) => DISPATCHED_AUTOMATICALLY.includes(f) || triggers(files.get(f)).some((t) => AUTOMATIC_TRIGGERS.includes(t))));
  for (const file of reached) { // a Set visits what is added while it is walked
    for (const [, local, pinned] of files.get(file).matchAll(/^\s*(?:-\s+)?uses:\s*(?:\.\/(\.github\/[^\s#@]+)|modelplan\/modelplan\/(\.github\/workflows\/[^\s@]+)@)/gm)) {
      const called = local ?? pinned;
      for (const candidate of [called, `${called}/action.yml`, `${called}/action.yaml`]) if (files.has(candidate)) reached.add(candidate);
    }
  }
  return reached;
}

// Only branches known to be active on the Mac for this run can prove coverage.
function activeSwift(source, defines) {
  const code = source.replace(SWIFT_COMMENTS, " ");
  const branches = [];
  let active = true;
  return code.split("\n").filter((line) => {
    const directive = /^\s*#(if|elseif|else|endif)\b(.*)/.exec(line);
    if (!directive) return active;
    const [, kind, condition] = directive;
    if (kind === "if") branches.push({ parent: active, taken: false });
    const branch = branches.at(-1);
    if (kind === "endif") {
      active = branches.pop().parent;
    } else {
      const terms = condition.trim().split(/\s*&&\s*/);
      const known = kind === "else" || terms.every((term) => /^(?:!?\w+|os\(macOS\)|canImport\((?:AppKit|Darwin)\))$/.test(term));
      const matches = kind === "else" || terms.every((term) =>
        term.startsWith("!") ? !defines.has(term.slice(1)) : defines.has(term));
      active = branch.parent && !branch.taken && known && matches;
      // An unsupported expression leaves the remaining alternatives uncertain too.
      branch.taken ||= matches || !known;
    }
    return false;
  }).join("\n");
}

// Collect direct members of each class and its extensions, including extensions in other files.
function testMethods(sources) {
  const methods = new Map();
  for (const code of sources) {
    const scopes = [];
    const tokens = /\b(?:class|extension)\s+(\w+)\s*(?::[\w., \t]+)?\s*\{|((?:\b(?:private|fileprivate|static|class|final|override|nonisolated|public|internal|open)\s+)*)\bfunc\s+(test\w*)\s*\(\s*\)|[{}]/g;
    const signature = /\s*(?:async\s*)?(?:throws\s*)?(?:->\s*(?:Void|\(\s*\))\s*)?\{/y;
    for (const match of code.matchAll(tokens)) {
      const [token, owner, modifiers, method] = match;
      if (token === "}") scopes.pop();
      else if (method) {
        const name = scopes.at(-1);
        if (!name) continue;
        if (/\b(?:private|fileprivate|static|class)\b/.test(modifiers)) continue;
        signature.lastIndex = match.index + token.length;
        if (!signature.test(code)) continue;
        if (!methods.has(name)) methods.set(name, []);
        methods.get(name).push(method);
      } else scopes.push(owner);
    }
  }
  return methods;
}

// files: Map of repository path to text, for the Swift files and the partition manifest below NATIVE and the workflow and
// action files.
export function checkSwiftTestTargets(files, optIn = OPT_IN, frozen = FROZEN) {
  const targets = [];
  for (const [file, text] of files) {
    if (!file.startsWith(`${NATIVE}/`) || posix.basename(file) !== "Package.swift") continue;
    const dir = posix.dirname(file);
    let declared;
    try { declared = testTargets(text); } catch (error) { throw new Error(`${file}: ${error.message}`); }
    for (const { name, path } of declared) targets.push({ id: `${dir}#${name}`, dir, name, sources: posix.join(dir, path) });
  }
  for (const target of targets) {
    const inside = [...files].filter(([file]) => file.startsWith(`${target.sources}/`) && file.endsWith(".swift"));
    target.inside = inside.map(([, text]) => text);
    target.classes = target.inside.flatMap(testClasses);
  }
  const partition = files.has(PARTITION) ? JSON.parse(files.get(PARTITION)).packages : {};
  const preexisting = new Map(Object.values(partition).map((p) => [p.packagePath, p.preexistingSkip ?? []]));
  const automatic = automaticFiles(files);
  const runners = new Map(); // source directory -> the files that run it
  for (const [file, text] of files) {
    if (!file.startsWith(".github/")) continue;
    for (const run of swiftTestRuns(text)) {
      if (run.filtered) continue;
      // Both lists are regular expressions that swift test matches against <module>.<class>/<test>.
      const skips = [...run.skip, ...(run.array ? preexisting.get(run.dir) ?? [] : [])].map((pattern) => new RegExp(pattern));
      const defines = new Set([...run.defines, "os(macOS)", "canImport(AppKit)", "canImport(Darwin)", "true"]);
      for (const target of targets) {
        if (target.dir !== run.dir) continue;
        const sources = target.inside.map((source) => activeSwift(source, defines));
        const methods = testMethods(sources);
        const included = sources.flatMap(testClasses).some((c) => {
          const prefix = `${target.name}.${c}/`;
          return methods.get(c)?.some((method) => !skips.some((skip) => skip.test(prefix + method)));
        });
        if (!included) continue;
        if (!runners.has(target.sources)) runners.set(target.sources, new Set());
        runners.get(target.sources).add(file);
      }
    }
  }
  const problems = [], run = [], manual = [], notRun = [];
  if (!targets.length) problems.push(`no test target found below ${NATIVE}: the check reads nothing`);
  for (const target of targets) {
    const by = [...(runners.get(target.sources) ?? [])].sort();
    const label = `${target.id} (${target.sources})`;
    const reason = Object.hasOwn(optIn, target.id) ? optIn[target.id] : undefined;
    const why = Object.hasOwn(frozen, target.id) ? frozen[target.id] : undefined;
    if (why !== undefined) {
      if (by.length) problems.push(`${label}: listed in FROZEN, but ${by[0]} runs it; remove the entry`);
      else if (!why.trim()) problems.push(`${label}: listed in FROZEN without its reason`);
      else notRun.push({ id: target.id, reason: why });
    } else if (!target.classes.length) {
      problems.push(`${label}: no XCTestCase class found in its sources, so nothing shows that it runs`);
    } else if (!by.length) {
      problems.push(`${label}: no workflow runs it (no job names its package, or every run skips all its tests); add it to a job, or list it in FROZEN with its reason`);
    } else if (by.some((f) => automatic.has(f))) {
      run.push({ id: target.id, by: by.filter((f) => automatic.has(f)) });
      if (reason !== undefined) problems.push(`${label}: listed in OPT_IN, but ${run.at(-1).by[0]} runs it on its own; remove the entry`);
    } else if (reason?.trim()) {
      manual.push({ id: target.id, by, reason });
    } else {
      problems.push(`${label}: only an opt-in or manual workflow runs it (${by.join(", ")}); list it in OPT_IN with its reason`);
    }
  }
  for (const id of Object.keys(optIn)) {
    if (!targets.some((t) => t.id === id)) problems.push(`${id}: listed in OPT_IN, but there is no such test target`);
  }
  for (const id of Object.keys(frozen)) {
    if (!targets.some((t) => t.id === id)) problems.push(`${id}: listed in FROZEN, but there is no such test target`);
  }
  return { problems, run, manual, notRun };
}

export function repositoryFiles(root) {
  const files = new Map();
  const walk = (dir, wanted) => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name !== ".build" && entry.name !== "node_modules") walk(path, wanted);
      } else if (wanted(entry.name)) {
        files.set(path, readFileSync(join(root, path), "utf8"));
      }
    }
  };
  walk(NATIVE, (name) => name.endsWith(".swift") || name === posix.basename(PARTITION));
  walk(".github/workflows", (name) => /\.ya?ml$/.test(name));
  walk(".github/actions", (name) => /^action\.ya?ml$/.test(name));
  return files;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { problems, run, manual, notRun } = checkSwiftTestTargets(repositoryFiles(fileURLToPath(new URL("..", import.meta.url))));
  for (const { id, by } of run) console.log(`run: ${id} by ${by.join(", ")}`);
  for (const { id, by, reason } of manual) console.log(`opt-in: ${id} by ${by.join(", ")}: ${reason}`);
  for (const { id, reason } of notRun) console.log(`not run: ${id}: ${reason}`);
  for (const problem of problems) console.error(`error: ${problem}`);
  if (problems.length) process.exit(1);
}
