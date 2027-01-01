// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { plan, readCaptures } from "../design-captures-plan.mjs";

const registry = readCaptures();

test("the unconfirmed key scenario presents the app's own sheet, dialog and entry, and measures the entry's sentences (#4292)", () => {
  const p = plan("Design-captures: te-reader-key-unconfirmed", registry);
  assert.equal(p.error, undefined);
  assert.equal(p.npm, true, "the Deck page is the official bundle");
  const [scenario] = p.scenarios;
  const names = ["sheet-unconfirmed", "dialog-paste-refused", "subs-row-unconfirmed", "entry-unconfirmed", "entry-test-unconfirmed",
    "entry-test-typed-unconfirmed", "entry-paste-refused", "entry-reply-lost", "deck-unconfirmed"];
  const pictures = names.flatMap(name => ["silver", "black"].flatMap(finish => ["en-US", "zh-CN"].map(locale => `${name}-${finish}-${locale}.png`)));
  assert.deepEqual(scenario.outputs, ["manifest.json", ...pictures]);
  assert.equal(scenario.verifier, "desktop/native/tools/ci/design-capture-pilot/verify_reader_key_unconfirmed.py");
  const read = file => fs.readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
  const [settings, deck, harness] = ["SettingsWindowCaptureTests", "DesignCapture2487", "DesignCaptureReaderKeyUnconfirmed"]
    .map(name => read(scenario.harnessFiles.find(file => file.endsWith(`/${name}.swift`))));
  assert.ok(harness.includes(`func ${scenario.filter.split("/")[1]}()`));
  assert.match(harness, /TEManagedSubscriptions\.unconfirmedKeyAlert\(\.zai, language: language\)/);
  assert.match(harness, /TEManagedSubscriptions\.keyResultAlert\(message, language: language\)/);
  assert.match(harness, /edgeDeck\(capture, area: "unconfirmed"/);
  assert.match(deck, /"unconfirmed": "key_save_unconfirmed"/);
  const entries = ["subs-row-unconfirmed", "entry-unconfirmed", "entry-test-unconfirmed", "entry-test-typed-unconfirmed",
    "entry-paste-refused", "entry-reply-lost"];
  for (const name of entries) assert.ok(settings.includes(`("${name}", [`), name);
  assert.match(harness, /losesReply: true\) \{ await lostReplyBackend\(\) \}/);
  // The verifier counts every measured picture, so a family that is dropped or not measured fails the job.
  const count = entries.length * 4;
  assert.match(read(scenario.verifier), new RegExp(`len\\(measured\\) != ${count}:`));
});
