// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";
import { sharedHarness } from "./design-captures-helpers.mjs";

test("the Alerts hover delivers AppKit events and captures the real tooltip in both finishes and languages", () => {
  const [scene] = plan("Design-captures: 2487-te-alerts", readCaptures()).scenarios;
  assert.ok(scene.states.includes("alerts"));
  for (const finish of ["silver", "black"]) for (const locale of ["en-US", "zh-CN"]) {
    assert.ok(scene.outputs.includes(`alerts-key-hover-${finish}-${locale}.png`));
  }
  const source = fs.readFileSync(new URL("../../" + sharedHarness, import.meta.url), "utf8");
  assert.match(source, /images\.append\(try await captureAlertsKeyHover\(\)\)/);
  const hover = source.slice(source.indexOf("func captureAlertsKeyHover()"));
  assert.match(hover, /application\.nextEvent\([\s\S]*?application\.sendEvent\(event\)/);
  assert.match(hover, /try movePointer\(to: point\)[\s\S]*?while ContinuousClock\.now < deadline \{[\s\S]*?deliverEvents\(\)[\s\S]*?SCShareableContent\.current/);
  assert.match(hover, /XCTAssertEqual\(button\.toolTip, title\)/);
  assert.match(hover, /SCContentFilter\(desktopIndependentWindow: tip\)/);
  assert.match(hover, /XCTFail\("The Alerts tooltip did not appear"\)/);
});

// What the shared capture file branches on: the names in its `case` labels and its comparisons of an area, and its tests.
function sharedBranches(text) {
  const found = new Set();
  const strings = clause => (clause.match(/"[^"\n]*"/g) ?? []).forEach(name => found.add(name.slice(1, -1)));
  for (const [, labels] of text.matchAll(/\bcase\s+((?:"[^"\n]*"\s*,\s*)*"[^"\n]*")\s*:/g)) strings(labels);
  for (const [clause] of text.matchAll(/\bcase let [^\n]*?where [^\n]*?:\s*$/gm)) strings(clause);
  for (const [clause] of text.matchAll(/\b(?:area|name)(?:\s*[!=]=\s*|\.(?:hasPrefix|hasSuffix|contains)\()"[^"\n]*"/g)) strings(clause);
  for (const [clause] of text.matchAll(/\[[^\]\n]*\]\.contains\(area\)/g)) strings(clause);
  for (const [, test] of text.matchAll(/\bfunc\s+(test\w*)\s*\(/g)) found.add(test);
  return [...found];
}

// The names the file branched on when the lists moved out (#4286). A name may leave this list; none joins it.
const BRANCHES = new Set(`-kept -no-updater -unconfirmed- 30d- 30d-announced-monthly 30d-hard-stop-then-paid 30d-overage-off 30d-overage-paid
  after-remove alerts-half-read all-kept date-reset- date-reset-confirmed-today date-reset-today date-reset-today-30d
  deck deck-half-read deck-light deck-waiting keys- keys-history keys-no-history-all keys-no-history-one kiro-
  kiro-format-no-updater kiro-format-update kiro-kept kiro-kept-no-updater local-counts mcp- mcp-single mixed-counts
  models-nine models-off-dock no-usage-source option-rejected-kept parse- parse-kept parse-kept-no-updater quota-all-
  quota-all-failed quota-all-named-countdown quota-all-spare-resets quota-counted-used quota-counts quota-payg-
  quota-payg-alone quota-payg-shared range retired-kept rows- rows-failed rows-long-plan rows-old rows-reading
  rows-top share-local-count share-no-record share-unassigned testHostedDesignCaptureStates unconfirmed unread-
  unread-keychain unread-network unread-retired unread-retired-kept unsubscribed-counts usage
  usage-all-30d-record-before-range usage-all-7d-record-inside-range usage-all-today where where-unassigned
  window-kept usage-kept usage-unbound-name deck-no-tool where-no-project -long-name mcp-single-percentage`.split(/\s+/));

test("a new capture area adds no branch to the shared capture file (#4286)", () => {
  const text = fs.readFileSync(new URL("../../" + sharedHarness, import.meta.url), "utf8");
  const added = source => sharedBranches(source).filter(name => !BRANCHES.has(name));
  assert.deepEqual(added(text), [], "a new area lists its states in its scene file, or has a test in a file of its own: docs/design-captures.md");
  // The ways a branch was added before, each of which this finds.
  for (const branch of ['} else if area == "new-area" {', 'if area.hasPrefix("new-area") {', 'if ["new-area"].contains(area) {',
    'case "new-area", "new-area":', 'case let name where name.hasPrefix("new-area"):']) {
    assert.deepEqual(added(`${text}\n        ${branch}\n`), ["new-area"], branch);
  }
  for (const name of ["testHostedDesignCaptureNewArea", "testNewArea"]) {
    assert.deepEqual(added(`${text}\n    func ${name}() {}\n`), [name]);
  }
});
