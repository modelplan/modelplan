// Pins the plugins and Skill to a CLI release: writes cli-pin.json (version, release URL and the SHA-256 of
// each macOS/Linux archive, from the release's checksums.txt), including bundled Skill copies, and moves
// the plugins' own versions up when the pin changes, so that plugin updates carry it to users.
//   node scripts/pin-cli.mjs v0.5.10   pin that release
//   node scripts/pin-cli.mjs v0.5.10 --native   also pin the packaged native helper and generate its identity.
//        Needs the release's consent capture, its provenance and its source commit in test_consent_input.py first;
//        without them it lists what is missing or wrong and writes nothing.
//   node scripts/pin-cli.mjs --check   the pins agree and match the release's checksums, and a pin
//                                      changed since HEAD^1 came with new plugin versions (CI)
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { bumpPlugins, missedBumps, pluginVersions } from "./plugin-versions.mjs";
import { releaseAssetResponse, releaseAssetText } from "./release-asset.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const targets = ["claude-code/cli-pin.json", "codex/cli-pin.json", "skills/model-plan/cli-pin.json", "claude-code/skills/model-plan/cli-pin.json", "codex/skills/model-plan/cli-pin.json"];
const keys = ["darwin_arm64", "darwin_amd64", "linux_arm64", "linux_amd64"];
const repo = "https://github.com/modelplan/modelplan/releases/download";

async function pinFor(tag) {
  const text = await releaseAssetText("modelplan/modelplan", tag, "checksums.txt");
  const sums = Object.fromEntries(text.trim().split("\n").map(l => l.trim().split(/\s+/).reverse()));
  const sha256 = Object.fromEntries(keys.map(k => {
    const s = sums[`modelplan_${k}.tar.gz`];
    if (!/^[0-9a-f]{64}$/.test(s ?? "")) throw Error(`${tag}: no checksum for ${k}`);
    return [k, s];
  }));
  return { version: tag.replace(/^v/, ""), release: `${repo}/${tag}`, sha256 };
}

// Stage the capture alongside its destination so a failed generator leaves no partial fixture.
async function generateUpgradeFixture(tag, pin) {
  const upgrade = path.join(root, "cli/cmd/modelplan/testdata/upgrade");
  const name = "modelplan_linux_amd64";
  const response = await releaseAssetResponse("modelplan/modelplan", tag, name + ".tar.gz");
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(archive).digest("hex") !== pin.sha256.linux_amd64) {
    throw Error(`${tag}: Linux amd64 archive checksum mismatch`);
  }
  const temp = await mkdtemp(path.join(upgrade, ".capture-"));
  try {
    const binary = path.join(temp, "modelplan");
    const output = path.join(temp, "fixture");
    const helper = execFileSync("tar", ["-xzOf", "-", `${name}/modelplan`], { input: archive, maxBuffer: 128 << 20 });
    await writeFile(binary, helper, { mode: 0o700 });
    execFileSync("sh", [path.join(upgrade, "generate.sh"), binary, output], { stdio: "inherit" });
    await rename(output, path.join(upgrade, tag));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

// One asset per line, so the hooks' POSIX sh can read it with sed.
const render = p => `{\n  "version": "${p.version}",\n  "release": "${p.release}",\n  "sha256": {\n${keys.map(k => `    "${k}": "${p.sha256[k]}"`).join(",\n")}\n  }\n}\n`;

const nativePin = "desktop/native/consent-cli-pin.json";
const nativeTools = "desktop/native/tools";
const fixtures = "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/Fixtures";
const consentTest = `${nativeTools}/distribution/test_consent_input.py`;

// What the native distribution suite would still reject after pinning (the checks of test_consent_input.py's
// capture-and-provenance test, which nothing here can generate). Empty when the release evidence is complete.
async function nativeEvidenceProblems(pin) {
  const read = f => readFile(path.join(root, f)).catch(e => { if (e.code === "ENOENT") return null; throw e; });
  const problems = [];
  const parse = (file, bytes) => {
    try { return JSON.parse(bytes); } catch { problems.push(`${file} is not JSON`); return null; }
  };
  const captureFile = `${fixtures}/consent-v${pin.version}-synthetic.json`;
  const provenanceFile = `${fixtures}/consent-v${pin.version}-provenance.json`;
  const capture = await read(captureFile);
  const provenanceBytes = await read(provenanceFile);
  const expected = /provenance\["sourceCommit"\], "([0-9a-f]{40})"/.exec(String(await read(consentTest)))?.[1];
  if (!expected) problems.push(`no expected source commit found in ${consentTest}`);

  if (!capture) problems.push(`missing consent capture ${captureFile}: the unmodified \`consent --json\` output of the released v${pin.version} CLI`);
  else {
    const output = parse(captureFile, capture);
    if (output && output.mode !== "off") problems.push(`${captureFile}: "mode" must be "off"`);
  }
  if (!provenanceBytes) {
    problems.push(`missing capture provenance ${provenanceFile}`);
    if (expected) problems.push(`set the expected source commit in ${consentTest} (now ${expected}) to the sourceCommit of v${pin.version}`);
    return problems;
  }
  const p = parse(provenanceFile, provenanceBytes);
  if (!p) return problems;
  const wrong = field => problems.push(`${provenanceFile}: "${field}" is missing or does not match`);
  if (p.cliVersion !== pin.version) wrong("cliVersion");
  if (!keys.includes(p.capturePlatform)) wrong("capturePlatform");
  else if (p.sourceArchiveSHA256 !== pin.sha256[p.capturePlatform]) wrong("sourceArchiveSHA256");
  if (capture && p.outputSHA256 !== createHash("sha256").update(capture).digest("hex")) wrong("outputSHA256");
  if (capture && p.bytes !== capture.length) wrong("bytes");
  if (JSON.stringify(p.command) !== '["consent","--json"]') wrong("command");
  if (p.exit !== 0) wrong("exit");
  for (const gate of ["syntheticHomeOnly", "ownerHomeDenied", "networkDenied", "allReadersOff"]) if (p[gate] !== true) wrong(gate);
  for (const gate of ["outsideDirectoryReadDenied", "networkSocketDenied"]) if (p.isolation?.[gate] !== true) wrong(`isolation.${gate}`);
  if (!/^[0-9a-f]{64}$/.test(p.rawSourceHelperSHA256 ?? "")) wrong("rawSourceHelperSHA256");
  if (!/^[0-9a-f]{40}$/.test(p.sourceCommit ?? "")) wrong("sourceCommit");
  else if (expected && p.sourceCommit !== expected) problems.push(`set the expected source commit in ${consentTest} (now ${expected}) to ${p.sourceCommit}, the sourceCommit in ${provenanceFile}`);
  return problems;
}

const [arg, option, extra] = process.argv.slice(2);
if (arg === "--check" && option === undefined) {
  const pins = await Promise.all(targets.map(t => readFile(path.join(root, t), "utf8")));
  if (new Set(pins).size !== 1) throw Error("the plugins and Skill pin different CLI releases");
  const pin = JSON.parse(pins[0]);
  if (render(await pinFor("v" + pin.version)) !== pins[0]) throw Error(`cli-pin.json does not match release v${pin.version}`);
  // On a pull request's merge commit, and on a push to main, HEAD^1 is the base.
  const base = f => execFileSync("git", ["show", `HEAD^1:${f}`], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const missed = missedBumps(JSON.parse(base(targets[0])).version, pin.version, pluginVersions(base), pluginVersions(f => readFileSync(path.join(root, f), "utf8")));
  if (missed.length) throw Error(`the CLI pin moved to v${pin.version} but these keep their version, so plugin updates would not deliver it: ${missed.join(", ")}`);
  console.log(`CLI pin v${pin.version} matches its release`);
} else if (/^v\d+\.\d+\.\d+$/.test(arg ?? "") && (option === undefined || option === "--native") && extra === undefined) {
  const pin = await pinFor(arg);
  const text = render(pin);
  const problems = option === "--native" ? await nativeEvidenceProblems(pin) : [];
  if (problems.length) {
    console.error(`${arg}: nothing was pinned; the native release evidence is incomplete:\n${problems.map(p => `  - ${p}`).join("\n")}`);
    process.exit(1);
  }
  const native = option === "--native" ? {
    ...pin,
    sourceSHA256ByArchitecture: JSON.parse(execFileSync("python3", [`${nativeTools}/distribution/cli-pin-source-hashes.py`], {
      cwd: root, input: text, encoding: "utf8",
    })),
  } : null;
  const moved = JSON.parse(await readFile(path.join(root, targets[0]), "utf8")).version !== arg.slice(1);
  if (moved) await generateUpgradeFixture(arg, pin);
  for (const t of targets) await writeFile(path.join(root, t), text);
  if (moved) await bumpPlugins(root);
  if (native) {
    await writeFile(path.join(root, nativePin), JSON.stringify(native, null, 2) + "\n");
    execFileSync("python3", [`${nativeTools}/generate-consent-cli-identity.py`], { cwd: root, stdio: "inherit" });
    console.log(`pinned ${arg} in ${nativePin} and regenerated the native identity`);
  }
  console.log(`pinned ${arg} in ${targets.join(", ")}${moved ? "; plugin versions moved up" : ""}`);
} else {
  console.error("usage: node scripts/pin-cli.mjs vX.Y.Z [--native] | --check");
  process.exit(2);
}
