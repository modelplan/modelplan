import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { describe, summary } from "./data-sync.mjs";
import { validate } from "./merge-gates/open-data.mjs";

const sha = text => createHash("sha256").update(text).digest("hex");
const file = (path, content) => ({ path, content, sha256: sha(content), description: "d", license: "CC-BY-4.0" });
const bundle = files => ({ schemaVersion: 1, version: "1.2.3", license: { id: "CC-BY-4.0", url: "https://x" }, files });

test("the export is checked before anything is written", () => {
  validate(bundle([file("data/a.json", "{}\n"), file("data/sub/b.md", "x")]));
  const bad = file("data/a.json", "{}\n");
  bad.content = "{ }\n";
  assert.throws(() => validate(bundle([bad])), /sha256/);
  for (const path of ["data/../x.json", "README.md", "data/.hidden", "data/README.md", "data/manifest.json"])
    assert.throws(() => validate(bundle([file(path, "x")])), /path/);
  assert.throws(() => validate(bundle([file("data/a.json", "1"), file("data/a.json", "1")])), /repeated/);
  assert.throws(() => validate({ ...bundle([file("data/a.json", "1")]), schemaVersion: 2 }), /format/);
});

test("changes are told in records added, removed and changed", () => {
  const before = JSON.stringify({ plans: [{ id: "pro", price: 20 }, { id: "max", price: 100 }, { id: "old" }] });
  const after = JSON.stringify({ plans: [{ id: "pro", price: 22 }, { id: "max", price: 100 }, { id: "team" }] });
  assert.equal(describe("data/p.json", before, after), "added `team`; removed `old`; changed `pro`");
  assert.equal(describe("data/p.json", '{"a":1,"b":[1,2]}', '{"a":2,"b":[1,3]}'), "2 values changed");
  assert.equal(describe("data/p.json", '{"a":1}', '{ "a": 1 }'), "formatting only");
  assert.equal(describe("data/p.json", null, "{}"), "new file");
  const many = n => JSON.stringify(Array.from({ length: n }, (_, i) => ({ id: `m${i}` })));
  assert.match(describe("data/p.json", "[]", many(10)), /`m7` and 2 more$/);
});

test("the pull request body names the release and each file", () => {
  const body = summary({ version: "1.2.3", previous: "1.2.2", changes: [{ path: "data/a.json", what: "changed `pro`" }] });
  assert.match(body, /ModelPlan 1\.2\.3 \(was 1\.2\.2\)/);
  assert.match(body, /\| `data\/a\.json` \| changed `pro` \|/);
});

// #3322: the workflow's own publishing step, run as written, with stand-ins for gh and git.
const REPO = "modelplan/modelplan", NEW = `https://github.com/${REPO}/pull/9`;
const BOT = { login: "github-actions[bot]", id: 41898282 }, PERSON = { login: "someone", id: 5 };
const mirror = (number, version, { user = BOT, repo = REPO } = {}) =>
  ({ number, user, head: { ref: `data/sync-${version}-${number}00`, repo: { full_name: repo } } });
function publish(open, missing = "") {
  const dir = mkdtempSync(path.join(tmpdir(), "data-sync-"));
  try {
    const at = name => path.join(dir, name), script = fileURLToPath(new URL("./data-sync.mjs", import.meta.url));
    const yml = readFileSync(new URL("../.github/workflows/data-sync.yml", import.meta.url), "utf8");
    const step = yml.slice(yml.indexOf("run: |", yml.indexOf("name: Open a pull request")) + "run: |\n".length)
      .replace(/^ {10}/gm, "").replaceAll("scripts/data-sync.mjs", `'${script}'`);
    mkdirSync(at("data"));
    mkdirSync(at("bin"));
    writeFileSync(at("data/manifest.json"), '{"version":"0.27.26"}');
    // The second listing also holds the pull request the run has just opened.
    writeFileSync(at("before.json"), JSON.stringify([open]));
    writeFileSync(at("after.json"), JSON.stringify([open, [mirror(9, "0.27.26")]]));
    const stub = (name, text) => { writeFileSync(at(`bin/${name}`), `#!/bin/sh\necho "${name} $*" >> calls\n${text}\n`); chmodSync(at(`bin/${name}`), 0o755); };
    stub("git", 'if [ "$1" = status ]; then echo " M data/plans.json"; fi');
    stub("gh", `case "$1 $2" in
  "api --paginate") if [ -e created ]; then cat after.json; else cat before.json; fi ;;
  "pr view") echo "data/sync-0.27.26-900 aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" ;;
  "api repos/"*) case "$2" in
    *"/${missing}/runs?head_sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&event=workflow_dispatch") echo 0 ;;
    *) echo 1 ;;
  esac ;;
  "pr create") touch created; echo ${NEW} ;;
esac`);
    execFileSync("bash", ["-c", step], { cwd: dir, stdio: "pipe", env: { ...process.env, PATH: `${at("bin")}${path.delimiter}${process.env.PATH}`,
      GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: REPO, GITHUB_RUN_ID: "900", GITHUB_STEP_SUMMARY: at("summary"), RUNNER_TEMP: dir } });
    const calls = existsSync(at("calls")) ? readFileSync(at("calls"), "utf8").split("\n") : [];
    return {
      opened: calls.some(c => c.startsWith("gh pr create ")),
      pushed: calls.some(c => c.startsWith("git push ")),
      closed: calls.filter(c => c.startsWith("gh pr close ")),
      dispatched: calls.filter(c => c.startsWith("gh workflow run ")),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const numbers = closed => closed.map(c => Number(c.split(" ")[3]));

test("#3322: a newer release closes the open mirror of an older one, with the reason", () => {
  const { opened, closed } = publish([mirror(1, "0.27.24")]);
  assert.ok(opened);
  assert.deepEqual(numbers(closed), [1]);
  assert.equal(closed[0], `gh pr close 1 --comment Closed by data-sync: A newer release, ModelPlan 0.27.26, replaces this mirror. See ${NEW}.`);
});

test("#3322: an open mirror of the published release is left alone and no second one is opened", () => {
  assert.deepEqual(publish([mirror(1, "0.27.26")]), { opened: false, pushed: false, closed: [], dispatched: [] });
});

test("#3645: a held mirror retries only the missing dispatch at its head", () => {
  for (const workflow of ["ci.yml", "repo-checks.yml"]) {
    const result = publish([mirror(9, "0.27.26")], workflow);
    assert.deepEqual(result.dispatched, [`gh workflow run ${workflow} --ref data/sync-0.27.26-900`]);
    assert.equal(result.opened, false);
  }
});

test("#3338: a held release still closes the older mirror without opening a second one", () => {
  const { opened, pushed, closed } = publish([mirror(1, "0.27.24"), mirror(9, "0.27.26")]);
  assert.equal(opened, false);
  assert.equal(pushed, false);
  assert.deepEqual(numbers(closed), [1]);
  assert.ok(closed[0].endsWith(`See ${NEW}.`), closed[0]);
});

test("#3322: only the workflow bot's mirrors of this repository count", () => {
  const { opened, closed } = publish([
    mirror(1, "0.27.24"),
    mirror(2, "0.27.24", { user: PERSON }),
    mirror(3, "0.27.26", { user: PERSON }),
    mirror(4, "0.27.24", { repo: "someone/modelplan" }),
    mirror(5, "0.27.26", { repo: "someone/modelplan" }),
  ]);
  assert.ok(opened);
  assert.deepEqual(numbers(closed), [1]);
});
