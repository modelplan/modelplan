#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #3368: which self-tests of the process scripts a pull request may leave out.
//
//   node scripts/process-tests.mjs                  repo-checks.yml, on a pull request's merge commit: prints "false" when the
//                                                   change touches nothing a listed test reads, else "true". Anything that
//                                                   cannot be read ends with an error, and the workflow then runs every test.
//   node scripts/process-tests.mjs --trace [test…]  Linux with strace: runs the `node --test` files of repo-checks.yml (or the
//                                                   named ones), records every file they and their child processes open, and
//                                                   writes scripts/process-tests.json. It also says why a test is not listed.
//
// A test is listed when all it reads of this repository is scripts/, .github/ and PROCESS_INPUTS. A test that reads anything
// else, asks Git about this repository, or was never traced stays in every run. In a file that has both kinds, the tests that
// read product files are written `product.test(…)` with `const product = marked(test)`. That puts PRODUCT before their title:
// the trace leaves them out, and repo-checks.yml runs them in every run.
// The list can age, because a listed test can start to read something new. That change is under scripts/ or .github/, so it
// runs everything itself, and the merge group, the main train and a manual run never ask this script.
import { execFileSync, spawn } from "node:child_process";
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
export const LIST = "scripts/process-tests.json";
export const PRODUCT = "reads product files: ";
export const marked = (test) => ({ test: (title, ...rest) => test(PRODUCT + title, ...rest) });
// Files of the process that live beside the product. A change to one runs every self-test. A file that only a quick test reads
// is not worth that: the test stays in every run.
export const PROCESS_INPUTS = [
  "desktop/native/tools/ci/gui-test-map.json",
  "desktop/native/tools/ci/gui-watchdog.pl",
  "desktop/native/tools/ci/native-test-partition.json",
  "desktop/native/verification/scenario-tiers.tsv",
];
const PROCESS = /^(?:scripts|\.github)(?:\/|$)/;

// Whether the changed paths touch what the listed tests read. list: {test file: [paths it reads outside scripts/ and .github/]}.
export function processChanged(paths, list) {
  const reads = list && typeof list === "object" && !Array.isArray(list) ? Object.values(list) : [];
  if (!reads.length || !reads.every((r) => Array.isArray(r) && r.every((p) => PROCESS_INPUTS.includes(p)))) throw new Error(`${LIST} is not a list of tests and their inputs`);
  if (!paths.length) throw new Error("the change names no file");
  return paths.some((path) => PROCESS.test(path) || reads.flat().includes(path));
}

// The self-test files a workflow text runs with `node --test`.
export const selfTests = (text) => [...new Set([...text.matchAll(/node --test [^\n]*/g)].flatMap(([line]) => line.match(/scripts\/tests\/[\w.-]+\.test\.mjs/g) ?? []))].sort();

// What the lines of a `strace -f -y -e trace=%file` record show was read of the checkout at `top`, outside scripts/ and .github/. A path
// that does not exist is no read. The index and what lies in objects/ of the checkout's own Git directory stand for any file;
// every Git command looks at objects/ itself to find its repository.
export async function outsideReads(lines, top, exists = existsSync) {
  const files = new Set(), dirs = new Set(), cwds = new Map();
  for await (const line of lines) {
    const pid = line.split(" ", 1)[0], at = /AT_FDCWD<([^<>]*)>/.exec(line)?.[1];
    if (at) cwds.set(pid, at);
    let named = [...line.matchAll(/<([^<>]*)>, "((?:[^"\\]|\\.)*)"/g)].map(([, dir, path]) => resolve(dir, path));
    // A call without a directory of its own (access, chdir, execve): the process's last known one, or else the checkout.
    if (!named.length) named = [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)].slice(0, 1).map(([, path]) => resolve(cwds.get(pid) ?? top, path));
    if (/^\d+ +chdir\(.*= 0$/.test(line)) cwds.set(pid, named[0]);
    for (const full of named) {
      const path = relative(top, full);
      if (path.startsWith("..") || PROCESS.test(path)) continue;
      if (path === ".git" || path.startsWith(".git/")) {
        if (/^\.git\/(?:index$|objects\/)/.test(path)) files.add(".git");
      } else if (path === "") {
        if (line.includes("O_DIRECTORY")) files.add(".");
      } else if (path.includes("\\") || exists(full)) (/O_DIRECTORY|S_IFDIR/.test(line) ? dirs : files).add(path);
    }
  }
  // Looking up a file also looks up the directories above it.
  for (const dir of dirs) if (![...files, ...dirs].some((path) => path.startsWith(`${dir}/`))) files.add(dir);
  return [...files].sort();
}

function traced(test) {
  const dir = mkdtempSync(join(tmpdir(), "process-tests-")), out = join(dir, "trace");
  const args = ["-f", "--seccomp-bpf", "-y", "-qq", "-s", "4096", "-e", "trace=%file", "-e", "signal=none", "-o", out,
    process.execPath, "--test", `--test-skip-pattern=^${PRODUCT}`, test];
  return new Promise((done, fail) => {
    // strace also waits for processes the test leaves behind; a test that does so for long is not traced.
    const child = spawn("strace", args, { cwd: root, env: { ...process.env, MODELPLAN_REQUIRE_YAML: "1" }, stdio: "ignore", timeout: 1_200_000 });
    child.on("error", fail);
    child.on("close", async (code) => {
      try {
        done(code !== 0 ? null : await outsideReads(createInterface({ input: createReadStream(out, "latin1") }), root.replace(/\/$/, "")));
      } catch (error) { fail(error); } finally { rmSync(dir, { recursive: true, force: true }); }
    });
  });
}

async function trace(named) {
  const all = selfTests(readFileSync(join(root, ".github/workflows/repo-checks.yml"), "utf8"));
  const list = named.length ? JSON.parse(readFileSync(join(root, LIST), "utf8")) : {};
  // The test of this list is red while the list is old, so it is never traced and runs always.
  const queue = (named.length ? [...named] : all).filter((test) => test !== "scripts/tests/process-tests.test.mjs");
  await Promise.all(Array.from({ length: Math.max(1, availableParallelism() - 1) }, async () => {
    for (let test; (test = queue.shift());) {
      const reads = await traced(test);
      delete list[test];
      if (!reads) {
        console.log(`every run  ${test}: red or not finished under strace, so its reads are not known`);
        process.exitCode = 1;
        continue;
      }
      const product = reads.filter((path) => !PROCESS_INPUTS.includes(path));
      if (!product.length) list[test] = reads;
      console.log(product.length ? `every run  ${test}: ${product.slice(0, 3).join(", ")}${product.length > 3 ? ` and ${product.length - 3} more` : ""}` : `listed     ${test}: ${reads.join(", ") || "nothing else"}`);
    }
  }));
  writeFileSync(join(root, LIST), `${JSON.stringify(Object.fromEntries(Object.entries(list).sort(([a], [b]) => (a < b ? -1 : 1))), null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  if (process.argv[2] === "--trace") await trace(process.argv.slice(3));
  else {
    // The first parent of a pull request's merge commit is its base. A rename counts as both names.
    const paths = execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", "HEAD^1", "HEAD"], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\0").filter(Boolean);
    console.log(processChanged(paths, JSON.parse(readFileSync(LIST, "utf8"))));
  }
}
