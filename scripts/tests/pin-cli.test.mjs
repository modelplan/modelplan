// SPDX-License-Identifier: MIT
// `pin-cli.mjs vX.Y.Z --native` must not succeed while the native distribution suite would still fail for want of
// release evidence. The command runs in a copy of the files it touches, with the release download stubbed.
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repo = fileURLToPath(new URL("../../", import.meta.url));
async function checkReleaseSteps(section, train, review, tagCreated) {
  const [guide, workflow] = await Promise.all([
    readFile(path.join(repo, "CONTRIBUTING.md"), "utf8"),
    readFile(path.join(repo, ".github/workflows/release.yml"), "utf8"),
  ]);
  const steps = guide.match(section)?.[0];
  assert.ok(steps, "missing CLI release steps");
  assert.doesNotMatch(steps, /\bpush\b|git tag|打[^。]*标签|推送.*标签/);

  const dispatch = workflow.match(/^# +(?<command>gh workflow run release\.yml .+)$/m).groups.command;
  const publish = workflow.match(/^# +(?<command>gh release edit .+)$/m).groups.command;
  const version = dispatch.match(/-f version=(\d+\.\d+\.\d+)/)[1];
  let remaining = steps;
  for (const step of [
    train,
    dispatch.replace(version, "X.Y.Z").replace("<full commit of main>", "<sha>"),
    review,
    publish.replace(version, "X.Y.Z").replace("<the same commit>", "<sha>"),
    tagCreated,
    "node scripts/pin-cli.mjs vX.Y.Z",
  ]) {
    const index = remaining.indexOf(step);
    assert.notEqual(index, -1, `missing or out of order: ${step}`);
    remaining = remaining.slice(index + step.length);
  }
}

test("the English CLI release steps match release.yml", async () => {
  await checkReleaseSteps(/The plugins bring their own CLI[\s\S]*?(?=\n\nBy contributing you agree)/,
    "passing main train", "Check the draft", "creates the tag");
});

test("the Chinese CLI release steps match release.yml", async () => {
  await checkReleaseSteps(/插件自带 CLI[\s\S]*?(?=\n\n\*\*Pull request\*\*)/, "已通过 main train 检查", "检查草稿", "创建标签");
});

const native = "desktop/native";
const fixtures = `${native}/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/Fixtures`;
const consentTest = `${native}/tools/distribution/test_consent_input.py`;
const captureFile = `${fixtures}/consent-v9.9.9-synthetic.json`;
const provenanceFile = `${fixtures}/consent-v9.9.9-provenance.json`;
const commit = "a".repeat(40);
const archives = { darwin_arm64: "1".repeat(64), darwin_amd64: "2".repeat(64), linux_arm64: "3".repeat(64), linux_amd64: "4".repeat(64) };
const copied = [
  "scripts/pin-cli.mjs", "scripts/plugin-versions.mjs", "scripts/release-asset.mjs",
  "claude-code/cli-pin.json", "codex/cli-pin.json", "skills/model-plan/cli-pin.json",
  "claude-code/skills/model-plan/cli-pin.json", "codex/skills/model-plan/cli-pin.json",
  "claude-code/.claude-plugin/plugin.json", "codex/.codex-plugin/plugin.json",
  `${native}/consent-cli-pin.json`, `${native}/tools/generate-consent-cli-identity.py`, consentTest,
  `${native}/tools/distribution/source_cli.py`,
  `${native}/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CommunityConsentCLIIdentity.generated.swift`,
  `${native}/verification/u5-real-input-scenario.json`,
];

async function put(root, file, text) {
  await mkdir(path.dirname(path.join(root, file)), { recursive: true });
  await writeFile(path.join(root, file), text);
}

async function copyOfRepo(t) {
  const root = await mkdtemp(path.join(tmpdir(), "pin-cli-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const file of copied) await put(root, file, await readFile(path.join(repo, file)));
  // Stands in for the step that downloads the published archives and hashes their helpers.
  await put(root, `${native}/tools/distribution/cli-pin-source-hashes.py`, `print('{"arm64": "${"5".repeat(64)}", "x86_64": "${"6".repeat(64)}"}')\n`);
  const helper = "modelplan_linux_amd64/modelplan";
  await put(root, helper, "#!/bin/sh\necho released-state\n");
  await chmod(path.join(root, helper), 0o755);
  const archive = spawnSync("tar", ["-czf", "-", helper], { cwd: root });
  assert.equal(archive.status, 0);
  const linux_amd64 = createHash("sha256").update(archive.stdout).digest("hex");
  const sums = Object.entries({ ...archives, linux_amd64 }).map(([k, s]) => `${s}  modelplan_${k}.tar.gz`).join("\n");
  await put(root, "release-stub.mjs", `
    globalThis.fetch = async url => new Response(url.endsWith("/checksums.txt")
      ? ${JSON.stringify(sums)} : Buffer.from("${archive.stdout.toString("base64")}", "base64"));
  `);
  await put(root, "cli/cmd/modelplan/testdata/upgrade/generate.sh", `set -eu
mkdir -p "$2/config" "$2/cache"
"$1" > "$2/config/consent.json"
"$1" > "$2/cache/state.json"
`);
  return root;
}

async function writeEvidence(root, { capture = '{"mode":"off"}\n', ...changes } = {}) {
  await put(root, captureFile, capture);
  await put(root, provenanceFile, JSON.stringify({
    command: ["consent", "--json"], syntheticHomeOnly: true, ownerHomeDenied: true, networkDenied: true, allReadersOff: true,
    capturePlatform: "linux_arm64", sourceCommit: commit, sourceArchiveSHA256: archives.linux_arm64,
    rawSourceHelperSHA256: "7".repeat(64), outputSHA256: createHash("sha256").update(capture).digest("hex"),
    bytes: Buffer.byteLength(capture), exit: 0, isolation: { outsideDirectoryReadDenied: true, networkSocketDenied: true },
    cliVersion: "9.9.9", ...changes,
  }));
}

async function expectCommit(root, sha) {
  const file = path.join(root, consentTest);
  const text = await readFile(file, "utf8");
  const next = text.replace(/(provenance\["sourceCommit"\], ")[0-9a-f]{40}/, `$1${sha}`);
  assert.notEqual(next, text, "the suite still names an expected source commit");
  await writeFile(file, next);
}

const pin = (root, ...args) => spawnSync(process.execPath, ["--import", pathToFileURL(path.join(root, "release-stub.mjs")).href, path.join(root, "scripts/pin-cli.mjs"), "v9.9.9", ...args], { encoding: "utf8" });

// The suite's own capture-and-provenance test, run against the copy.
const suite = root => spawnSync("python3", ["-B", path.join(root, consentTest), "NativeConsentInputTests.test_current_release_capture_and_provenance_match_native_input"], { encoding: "utf8" });

async function snapshot(root) {
  const files = (await readdir(root, { recursive: true, withFileTypes: true })).filter(e => e.isFile()).map(e => path.join(e.parentPath, e.name)).sort();
  return Object.fromEntries(await Promise.all(files.map(async f => [path.relative(root, f), await readFile(f, "utf8")])));
}

async function refused(root, ...expected) {
  const before = await snapshot(root);
  const run = pin(root, "--native");
  assert.equal(run.status, 1, run.stdout + run.stderr);
  assert.doesNotMatch(run.stdout, /pinned/);
  for (const text of expected) assert.ok(run.stderr.includes(text), `${text}\nnot in:\n${run.stderr}`);
  assert.deepEqual(await snapshot(root), before, "a refused pin writes nothing");
}

test("--native for a release without its capture and provenance reports them and writes nothing", async t => {
  const root = await copyOfRepo(t);
  await refused(root, captureFile, provenanceFile, `expected source commit in ${consentTest}`);
});

test("--native with the capture but the previous release's expected source commit writes nothing", async t => {
  const root = await copyOfRepo(t);
  await writeEvidence(root);
  await refused(root, `expected source commit in ${consentTest}`, commit);
});

test("--native refuses evidence the distribution suite would reject", async t => {
  const root = await copyOfRepo(t);
  await expectCommit(root, commit);
  const cases = {
    cliVersion: { cliVersion: "9.9.8" },
    capturePlatform: { capturePlatform: "plan9", sourceArchiveSHA256: undefined },
    sourceArchiveSHA256: { sourceArchiveSHA256: archives.darwin_arm64 },
    outputSHA256: { outputSHA256: "0".repeat(64) },
    bytes: { bytes: 1 },
    command: { command: ["consent"] },
    exit: { exit: 1 },
    networkDenied: { networkDenied: false },
    "isolation.networkSocketDenied": { isolation: { outsideDirectoryReadDenied: true } },
    rawSourceHelperSHA256: { rawSourceHelperSHA256: "short" },
    sourceCommit: { sourceCommit: "short" },
    mode: { capture: '{"mode":"on"}\n' },
  };
  for (const [field, changes] of Object.entries(cases)) {
    await writeEvidence(root, changes);
    await refused(root, `"${field}"`);
  }
  await writeEvidence(root);
  await put(root, provenanceFile, "{");
  await refused(root, `${provenanceFile} is not JSON`);
});

test("--native with complete evidence pins, and the distribution suite accepts the result", async t => {
  const root = await copyOfRepo(t);
  await writeEvidence(root);
  await expectCommit(root, commit);
  const run = pin(root, "--native");
  assert.equal(run.status, 0, run.stdout + run.stderr);
  assert.equal(JSON.parse(await readFile(path.join(root, native, "consent-cli-pin.json"), "utf8")).version, "9.9.9");
  const checked = suite(root);
  assert.equal(checked.status, 0, checked.stderr);
});

test("a pin without --native needs no native evidence", async t => {
  const root = await copyOfRepo(t);
  const run = pin(root);
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const fixture = path.join(root, "cli/cmd/modelplan/testdata/upgrade/v9.9.9");
  assert.equal(await readFile(path.join(fixture, "config/consent.json"), "utf8"), "released-state\n");
  assert.equal(await readFile(path.join(fixture, "cache/state.json"), "utf8"), "released-state\n");
  const before = await snapshot(root);
  assert.equal(pin(root).status, 0);
  assert.deepEqual(await snapshot(root), before);
});

test("a bad archive or a failed capture leaves pins and fixtures untouched", async t => {
  const root = await copyOfRepo(t);
  const generator = "cli/cmd/modelplan/testdata/upgrade/generate.sh";
  await put(root, generator, 'mkdir "$2"\ntouch "$2/partial"\nexit 1\n');
  const before = await snapshot(root);
  assert.equal(pin(root).status, 1);
  assert.deepEqual(await snapshot(root), before);
  const stub = path.join(root, "release-stub.mjs");
  await put(root, "release-stub.mjs", (await readFile(stub, "utf8")) + `
    const original = globalThis.fetch;
    globalThis.fetch = url => url.endsWith(".tar.gz") ? new Response("corrupt") : original(url);
  `);
  const corrupt = await snapshot(root);
  const run = pin(root);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /checksum mismatch/);
  assert.deepEqual(await snapshot(root), corrupt);
});
