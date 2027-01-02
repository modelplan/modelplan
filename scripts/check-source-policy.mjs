import { guiGuardProblems, isWorkflowFile, parseWorkflowYaml, stepTimeoutProblems, trainFallbackProblems, trustedMacCaptureProblems, trustedMacPinProblems, workflowProblems } from "./workflow-policy.mjs";
import assert from "node:assert/strict";
import { bareModalCalls, modalScanned } from "./dialog-policy.mjs";
import { verifyPortholePack } from "./check-porthole-pack.mjs";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { verifyFontPack } from "./check-font-pack.mjs";
const root = resolve(new URL("..", import.meta.url).pathname);
const read = async (p) => readFile(resolve(root, p));
const hash = (b) => createHash("sha256").update(b).digest("hex");
const policy = JSON.parse(await read("source-policy.json"));
verifyFontPack(root);
verifyPortholePack(root);
execFileSync(process.execPath, [resolve(root, "scripts/quota-colour.mjs"), "--check"]);
const gitList = (...args) =>
  execFileSync("git", ["ls-files", ...args, "-z"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter(Boolean);
const tracked = gitList("--cached", "--others", "--exclude-standard");
const reserved = policy.reservedVisuals;
const inReserved = (p) => p.startsWith(reserved.prefix);
for (const p of tracked) {
  if (p.startsWith("docs/assets/") || p.startsWith("codex/ui/kit/"))
    assert.ok(
      Object.hasOwn(policy.legacyVisuals, p),
      `new official visual belongs under ${reserved.prefix} with its reserved license: ${p}`,
    );
  assert.ok(
    inReserved(p) || !/(^|\/)official-visuals\//.test(p),
    `official visuals live only under ${reserved.prefix}: ${p}`,
  );
  assert.ok(
    !policy.privatePrefixes.some((prefix) => p.startsWith(prefix)),
    `private source path: ${p}`,
  );
  assert.ok(
    !/(^|\/)\.env(?:$|\.)|\.(pem|key)$/.test(p),
    `credential-like file: ${p}`,
  );
}
for (const [p, sha] of Object.entries(policy.legacyVisuals))
  assert.equal(
    hash(await read(p)),
    sha,
    `legacy visual changed: ${p}; put new official assets under ${reserved.prefix}`,
  );
// Reserved official visuals: LicenseRef-ModelPlan-Visuals-1.0 under one prefix, never MIT-labelled.
// Exceptions are exact historical MIT bytes and hash-listed binaries.
assert.equal(reserved.prefix, "desktop/official-visuals/");
assert.equal(reserved.license, "LicenseRef-ModelPlan-Visuals-1.0");
assert.equal(reserved.licenseFile, reserved.prefix + "LICENSE.md", "reserved prefix must contain LICENSE.md");
assert.ok(tracked.includes(reserved.licenseFile), "reserved prefix must contain LICENSE.md: " + reserved.licenseFile);
const licenseBytes = await read(reserved.licenseFile);
assert.ok(licenseBytes.toString().includes(reserved.license), "reserved license must name " + reserved.license);
assert.ok(
  licenseBytes.equals(await read(reserved.licenseText)),
  `${reserved.licenseText} must equal ${reserved.licenseFile}`,
);
const spdxReserved = new RegExp(
  String.raw`^\W{0,8}SPDX-License-Identifier"?:\s*"?` + reserved.license.replaceAll(".", "\\.") + String.raw`\b`,
  "m",
);
const listed = { ...reserved.historicalMit, ...reserved.binaries };
for (const [p, sha] of Object.entries(listed)) {
  assert.ok(inReserved(p) && tracked.includes(p), "listed reserved-visual file missing: " + p);
  assert.equal(
    hash(await read(p)),
    sha,
    Object.hasOwn(reserved.historicalMit, p)
      ? `historical MIT visual changed: ${p}; the change is reserved: drop it from historicalMit and add the ${reserved.license} header (or list a binary)`
      : `reserved binary changed: ${p}; audit it and update its hash in reservedVisuals.binaries`,
  );
}
for (const p of tracked) {
  const bytes = await read(p);
  if (p.startsWith("desktop/native/verification/") || p.startsWith("tools/")) {
    assert.ok(
      !/\/(?:mnt|home)\//.test(bytes.toString()),
      `verification/tools must use configured paths, not owner mount/home literals: ${p}`,
    );
    const isTest = /\/(?:tests\/|test_[^/]+\.py$|test-[^/]+\.mjs$)/.test(p);
    if (p !== "desktop/native/verification/bin/release.py" && !isTest) {
      assert.ok(
        !/\b(?:guardianGO|m1Released|[A-Za-z_]\w*Confirmed)\b/.test(bytes.toString()),
        `release approval fields belong only in the M1 release writer and tests: ${p}`,
      );
    }
  }
  if (!inReserved(p)) {
    assert.ok(
      !spdxReserved.test(bytes.toString()),
      `${reserved.license} files belong under ${reserved.prefix}: ${p}`,
    );
    continue;
  }
  if (p === reserved.licenseFile || Object.hasOwn(listed, p)) continue;
  const text = bytes.toString();
  assert.ok(
    !bytes.includes(0) && Buffer.from(text).equals(bytes),
    `reserved binary must be listed with its SHA-256 in reservedVisuals.binaries: ${p}`,
  );
  assert.ok(spdxReserved.test(text), `reserved visual must carry SPDX-License-Identifier: ${reserved.license}: ${p}`);
  assert.ok(!/SPDX-License-Identifier"?:\s*"?MIT\b/.test(text), `reserved visual must not carry an MIT header: ${p}`);
}
// Native status templates are explicit packaged copies of the reviewed reserved rasters.
for (const [packaged, canonical] of [
  ["desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/Resources/tray.png", "desktop/official-visuals/icons/tray-outline.png"],
  ["desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/Resources/tray@2x.png", "desktop/official-visuals/icons/tray-outline@2x.png"],
]) {
  assert.ok(tracked.includes(packaged) && tracked.includes(canonical), `missing native tray copy: ${packaged}`);
  assert.deepEqual(await read(packaged), await read(canonical), `native tray copy differs: ${packaged}`);
}
// The community build never reads the reserved prefix: only build.mjs's --official branch names it.
for (const p of tracked.filter((p) => p.startsWith("desktop/") && !inReserved(p) && !p.startsWith("desktop/tests/") && !p.endsWith(".md"))) {
  const code = (await read(p)).toString().replace(/^\s*\/\/.*$/gm, "");
  if (!code.includes("official-visuals")) continue;
  // Owner-approved native App inclusion is restricted to the checked-in Dock
  // package; web community bundles retain their existing official-only gate.
  if (p === "desktop/native/ModelPlanAppIntegration/Package.swift") {
    assert.equal(code.split("official-visuals").length, 2, "one native Dock package reference");
    assert.ok(code.includes('.package(path: "../../official-visuals/dock")'), "exact native Dock package reference");
    continue;
  }
  // D842 (owner 12-14): the TE Deck shell renderer (MIT) links the reserved TE shell material package (shader source
  // and scene files) and nothing else from the reserved prefix.
  if (p === "desktop/native/ModelPlanTEShell/Package.swift") {
    assert.equal(code.split("official-visuals").length, 2, "one native TE shell material package reference");
    assert.ok(code.includes('.package(path: "../../official-visuals/te-shell")'), "exact native TE shell material package reference");
    continue;
  }
  if (p === "desktop/native/tools/package-neutral.sh") {
    assert.equal(code.split("official-visuals").length, 4, "one native visual license, app icon and TE template reference");
    const officialIconBlock = [
      'if [ "$edition" = official ]; then',
      '    cp "$repo_root/desktop/official-visuals/icons/AppIcon.icns" "$app/Contents/Resources/AppIcon.icns"',
      '    mkdir -p "$app/Contents/Resources/TE"',
      '    for size in 16 32; do',
      '        cp "$repo_root/desktop/official-visuals/te/menubar-mark-v2-$size.png" "$app/Contents/Resources/TE/"',
      '    done',
    ].join("\n");
    assert.ok(code.includes(officialIconBlock), "the two reserved TE template representations are copied in the official branch");
    assert.ok(code.includes('cp "$repo_root/desktop/official-visuals/icons/AppIcon.icns" "$app/Contents/Resources/AppIcon.icns"'), "exact native app icon copy");
    assert.ok(code.includes('cp "$repo_root/desktop/official-visuals/LICENSE.md" "$app/Contents/Resources/VISUAL-LICENSE.md"'), "exact native visual license copy");
    continue;
  }
  if (p === "desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/V01TrayTemplateTests.swift") {
    assert.equal(code.split("official-visuals").length, 2, "one tray reference path in the native test");
    assert.ok(code.includes('repo.appendingPathComponent("desktop/official-visuals/icons/" + name)'), "exact native tray reference directory");
    assert.ok(code.includes('let name = scale == 1 ? "tray-outline.png" : "tray-outline@2x.png"'), "exact 1x/2x tray references");
    continue;
  }
  if (p === "desktop/third-party/notices.json") {
    assert.equal(code.split("official-visuals").length, 3, "two three.js references in the notice catalog");
    assert.ok(code.includes('"desktop/official-visuals/runtime/launch-flight/launch-flight.js"'), "flight three.js attribution path");
    assert.ok(code.includes('"desktop/official-visuals/runtime/field-scene/launch-field.js"'), "exact three.js attribution path");
    continue;
  }
  assert.ok(p === "desktop/cockpit/build.mjs", "community build must not read the reserved visuals: " + p);
  const end = "} else {";
  const branch = code.slice(code.indexOf("if (official) {"), code.indexOf(end));
  assert.ok(
    code.indexOf("if (official) {") >= 0 && code.split("official-visuals").length === branch.split("official-visuals").length,
    "community build must not read the reserved visuals outside the --official branch",
  );
}
// Cockpit admission pins are generated at build time from the canonical build (check-bundle-pins.py --write) and
// never committed, so parallel cockpit PRs cannot conflict on them (D69).
{
  const generated = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CockpitBundlePins.generated.swift";
  const factory = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/CommunityCockpitApplicationFactory.swift";
  assert.ok(!tracked.includes(generated), "generated cockpit pins must not be committed: " + generated);
  assert.ok(
    !/"(community|official)"\s*:\s*"[a-f0-9]{64}"/.test((await read(factory)).toString()),
    "cockpit manifest pins are generated at build time; do not commit them in " + factory,
  );
}
const core = JSON.parse(await read("reader/manifest.json"));
assert.deepEqual(Object.keys(core.files).sort(), ["LICENSE", "public-reader.d.mts", "public-reader.mjs"], "only publication verification may be exported here");
for (const [p, meta] of Object.entries(core.files)) {
  assert.match(p, /^[a-z0-9.-]+$/i);
  assert.equal(meta.license, "MIT");
  const bytes = await read("reader/" + p);
  assert.equal(hash(bytes), meta.sha256, "public reader integrity: " + p);
  assert.ok(
    !/aa_[A-Za-z0-9]{28,}|sk-or-v1-[a-f0-9]{40,}/.test(bytes.toString()),
    "credential-like content in " + p,
  );
}
// Legacy BY exports remain historical grants. New SA exports must obey the narrowed allowlist.
const dataManifest = JSON.parse(await read("data/manifest.json"));
if (dataManifest.license.id === "CC-BY-SA-4.0") {
 const allowed = new Set(["data/client-harness-aliases.json", "data/plan-reader-aliases.json", "data/model-developers.json", "data/model-identities.json", "data/calibration/official-guidance.json", "data/schemas/ranker-input.schema.json", "data/schemas/ranker-output.schema.json", "data/vendor-effort-defaults.json"]);
 for (const item of dataManifest.files) assert.ok(allowed.has(item.path) || item.path.startsWith("data/real-api-pricing/"), "production data must not re-enter the open package: " + item.path);
}
for (const p of ["AGENTS.md", "CLAUDE.md"])
  assert.match((await read(p)).toString(), /AGENTS\.md|source-policy/);
const stepTimeoutBaseline = JSON.parse((await read("scripts/step-timeout-baseline.json")).toString());
for (const p of tracked.filter(isWorkflowFile)) {
  const s = (await read(p)).toString();
  const problems = workflowProblems(s, p);
  assert.deepEqual(problems, [], "public workflow runner/trigger policy: " + p + " " + problems.join(", "));
  const parsed = parseWorkflowYaml(s);
  assert.ok(!parsed.error, "workflow does not parse: " + p + " " + parsed.error);
  if (parsed.doc) {
    const timeoutProblems = stepTimeoutProblems(parsed.doc, p, stepTimeoutBaseline);
    assert.deepEqual(timeoutProblems, [], "workflow step timeouts (CI hang review 2026-12-04): " + timeoutProblems.join("; "));
  }
}
{
  const files = {};
  for (const p of tracked.filter(isWorkflowFile)) files[p] = (await read(p)).toString();
  const problems = [...trustedMacCaptureProblems(files[".github/workflows/trusted-mac.yml"]), ...trustedMacPinProblems(files)];
  assert.deepEqual(problems, [], "trusted-mac capture and pin (D715): " + problems.join(", "));
}
{
  const trusted = (await read(".github/workflows/trusted-mac.yml")).toString();
  const problems = [...guiGuardProblems(trusted), ...trainFallbackProblems(trusted)];
  assert.deepEqual(problems, [], "trusted-mac runner admission (D94, D857): " + problems.join(", "));
}
assert.ok(
  !(await read("desktop/cockpit/build.mjs"))
    .toString()
    .includes("kit('kit/tokens.css')"),
  "community build must not silently load official visual kit",
);
// #2997: a dialog opens through AppDialog, as a sheet on its window or on the clicked display.
{
  const sources = [];
  for (const p of tracked.filter(modalScanned)) sources.push([p, (await read(p)).toString()]);
  const problems = bareModalCalls(sources);
  assert.deepEqual(problems, [], "bare modal dialog, use AppDialog (scripts/dialog-policy.mjs): " + problems.join("; "));
}
console.log(
  "source, license, public-reader integrity and community-build policy verified",
);
