// SPDX-License-Identifier: MIT
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publishedApp, mainMerges, collect, writeDraft } from "../draft-app-notes.mjs";
import { generatedRevert } from "../approved-target.mjs";

const base = "a".repeat(40);
const head = "4".repeat(40);
const repo = { full_name: "modelplan/modelplan" };
const release = { tag_name: "macos-v1.0.0-beta.3-b1", draft: false, published_at: "2026-01-01", target_commitish: base };
const history = [4, 3, 2, 1].map(n => `${String(n).repeat(40)}\tMerge pull request #${n} from branch`);
const log = () => [...history, base + "\tLast release", "b".repeat(40) + "\tEarlier"].join("\n");
const merges = mainMerges(base, head, log);
const pair = (en, zh) => `Release notes (en): ${en}\nRelease notes (zh): ${zh}`;
const pulls = merges.map(({ number, commit }, i) => ({
  number, merge_commit_sha: commit, merged_at: "2026-01-02", user: { type: "User" },
  base: { ref: "main", repo }, body: [pair("Glance shows dates.", "速览显示日期。"), "Release notes: no visible change",
    "", pair("Settings shows usage.", "设置显示用量。")][i],
}));

test("drafts and CLI releases cannot move the boundary, and only first-parent merges count", () => {
  assert.equal(publishedApp([release, { ...release, draft: true, published_at: "2026-02-01" },
    { ...release, tag_name: "v2.0.0", published_at: "2026-03-01" }]), release);
  assert.throws(() => publishedApp([]), /Missing/);
  assert.throws(() => publishedApp([{ ...release, target_commitish: "main" }]), /exact/);
  assert.throws(() => mainMerges(base, head, () => history.join("\n")), /first-parent/);
  assert.throws(() => mainMerges(base, base, log), /Wrong main head/);
  assert.throws(() => mainMerges(base, head, () => log().replace(history[0], head + "\tUnknown")), /Unidentified/);
  assert.deepEqual(merges.map(m => m.number), [1, 2, 3, 4]);
});

test("paired drafts follow merge order, report gaps and preserve existing files", async t => {
  const dir = mkdtempSync(join(tmpdir(), "app-notes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { entries, missing } = await collect(merges, pulls.toReversed());
  assert.deepEqual(missing, [3]);
  const files = writeDraft("1.0.0-beta.6", entries, dir);
  assert.deepEqual(files.map(f => readFileSync(f, "utf8")),
    ["Glance shows dates.\n\nSettings shows usage.\n", "速览显示日期。\n\n设置显示用量。\n"]);
  assert.throws(() => writeDraft("../other", entries, dir), /Invalid/);
  assert.throws(() => writeDraft("1.0.0", [], dir), /No bilingual/);
  writeFileSync(join(dir, "1.0.0.zh.md"), "existing");
  assert.throws(() => writeDraft("1.0.0", entries, dir), /exists/);
  assert.equal(existsSync(join(dir, "1.0.0.en.md")), false);
});

test("missing or wrong evidence stops collection until recovered", async () => {
  await assert.rejects(collect(merges, pulls.slice(1)), /Missing PRs 1/);
  for (const wrong of [{ merge_commit_sha: head }, { merged_at: null }, { body: undefined, user: null },
    { base: { ref: "other", repo } }]) {
    await assert.rejects(collect(merges, [{ ...pulls[0], ...wrong }, ...pulls.slice(1)]), /evidence/);
  }
  assert.equal((await collect(merges, pulls)).entries.length, 2);
});

test("a generated revert needs a workflow incident at this exact head", async () => {
  const pr = { ...pulls[0], user: { login: "author", type: "User" },
    head: { ref: "train-revert/pr-7-" + base.slice(0, 12), sha: head, repo },
    body: "NEW-PR-REASON: train revert (D587 WP3, incident https://github.com/modelplan/modelplan/issues/12)" };
  const state = { attribution: { kind: "culprit", culprit: { pr: 7, sha: base } }, revertPr: 1, revertHead: head };
  const issue = { user: { login: "github-actions[bot]", type: "Bot" }, body: `<!-- train-red-state ${JSON.stringify(state)} -->` };
  assert.equal(await generatedRevert(pr, n => n === 12 && issue), true);
  assert.equal(await generatedRevert({ ...pr, head: { ...pr.head, sha: base } }, () => issue), false);
  assert.equal(await generatedRevert(pr, () => ({ ...issue, user: pr.user })), false);
  assert.deepEqual((await collect([merges[0]], [pr], () => issue)).missing, []);
});
