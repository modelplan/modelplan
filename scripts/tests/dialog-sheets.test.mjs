// SPDX-License-Identifier: MIT
// #2997: a dialog started from a window is a sheet on that window; one with no window goes through AppDialog, which puts
// it on the display the user last clicked. So a bare runModal() is refused outside the helper and the start and quit files.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { MODAL_FILES, bareModalCalls, modalScanned } from "../dialog-policy.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
const APP = "desktop/native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/";
const at = (path, source) => bareModalCalls([[path, source]]);

test("a new bare runModal() is refused, in every form that blocks the app", () => {
  for (const line of [
    "alert.runModal()",
    "if panel.runModal() == .OK {}",
    "NSApp.runModal(for: window)",
    "let session = NSApp.beginModalSession(for: window)",
    "NSApp.runModalSession(session)",
    "let ask = alert.runModal",
  ]) assert.deepEqual(at(APP + "DiagnosticsExport.swift", "let a = 1\n" + line), [`${APP}DiagnosticsExport.swift:2: ${line}`], line);
});

test("comments are not calls, and the helper and the start and quit files may block", () => {
  assert.deepEqual(at(APP + "X.swift", "// alert.runModal()\n/* panel.runModal() */\nAppDialog.run(alert)"), []);
  assert.deepEqual(at(APP + "X.swift", "let url = \"https://example.invalid\"; alert.runModal()").length, 1, "a URL does not hide the rest of its line");
  for (const path of MODAL_FILES) assert.deepEqual(at(path, "alert.runModal()"), [], path);
  assert.deepEqual([...MODAL_FILES].map((p) => p.split("/").at(-1)).sort(),
    ["AppDialog.swift", "LegacyAppNotice.swift", "PreferencesBootstrap.swift", "UncleanQuitMarker.swift"]);
});

test("only shipped Swift is scanned", () => {
  assert.ok(modalScanned(APP + "DiagnosticsExport.swift"));
  assert.ok(modalScanned("desktop/native/ModelPlanSettings/Sources/ModelPlanSettings/CockpitPluginClose.swift"));
  assert.ok(!modalScanned("desktop/native/ModelPlanSettings/Tests/ModelPlanSettingsTests/AppDialogTests.swift"));
  assert.ok(!modalScanned("scripts/dialog-policy.mjs"));
});

test("the tree has no bare runModal()", () => {
  const paths = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8", maxBuffer: 64 << 20 })
    .split("\0").filter(modalScanned);
  assert.ok(paths.length > 100, "the Swift sources are found");
  for (const path of MODAL_FILES) assert.ok(paths.includes(path), `${path} is listed but gone: take it off the list`);
  assert.deepEqual(bareModalCalls(paths.map((p) => [p, readFileSync(root + p, "utf8")])), []);
});
