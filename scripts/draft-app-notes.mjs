#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Public GitHub metadata and local main history only. Never check out a PR or run its code.
import { execFileSync } from "node:child_process";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generatedRevert } from "./approved-target.mjs";
import { releaseNotes } from "./merge-gates/rules.mjs";

const repo = "modelplan/modelplan";
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 << 20 }).trim();
const versionPattern = /^\d+\.\d+\.\d+(?:-beta\.\d+)?$/;
const sha = /^[0-9a-f]{40}$/;

function get(path) {
  const result = execFileSync("curl", ["-q", "-fsS", "--max-time", "60", "--retry", "2",
    `https://api.github.com/repos/${repo}/${path}`], { encoding: "utf8", maxBuffer: 64 << 20 });
  return JSON.parse(result);
}

function* pages(path, read) {
  for (let page = 1; ; page++) {
    const rows = read(`${path}&per_page=100&page=${page}`);
    if (!Array.isArray(rows)) throw new Error("Incomplete GitHub listing");
    yield* rows;
    if (rows.length < 100) break;
  }
}

export function publishedApp(releases) {
  const apps = releases.filter(r => /^macos-v\d+\.\d+\.\d+(?:-beta\.\d+)?-b\d+$/.test(r.tag_name)
    && r.draft === false && r.published_at);
  apps.sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at));
  const latest = apps[0];
  if (!latest || !Number.isFinite(Date.parse(latest.published_at)) || !sha.test(latest.target_commitish))
    throw new Error("Missing published Mac release or exact source commit");
  return latest;
}

export function mainMerges(base, head, log = git) {
  if (!sha.test(base) || !sha.test(head)) throw new Error("Expected full commit hashes");
  const history = log("log", "--first-parent", "--format=%H%x09%s", head).split("\n");
  if (!history[0].startsWith(head + "\t")) throw new Error("Wrong main head");
  const boundary = history.findIndex(line => line.startsWith(base + "\t"));
  if (boundary < 0) throw new Error("Published commit missing from main's first-parent history");
  return history.slice(0, boundary).reverse().map(line => {
    const match = /^([0-9a-f]{40})\tMerge pull request #(\d+) from /.exec(line);
    if (!match) throw new Error("Unidentified main commit " + line.slice(0, 40));
    return { commit: match[1], number: Number(match[2]) };
  });
}

export async function collect(merges, pulls, readIssue) {
  const entries = [];
  const missing = [];
  const pending = new Map(merges.map(m => [m.number, m.commit]));
  if (pending.size !== merges.length) throw new Error("Duplicate PR in main history");
  const found = new Map();
  for (const pr of pulls) {
    if (!pending.has(pr.number)) continue;
    if (pr.merge_commit_sha !== pending.get(pr.number) || !pr.merged_at || pr.base?.ref !== "main"
      || pr.base.repo?.full_name !== repo || !["User", "Bot"].includes(pr.user?.type) || (pr.body !== null && typeof pr.body !== "string"))
      throw new Error(`Wrong or incomplete merge evidence for #${pr.number}`);
    found.set(pr.number, pr);
    pending.delete(pr.number);
    if (!pending.size) break;
  }
  if (pending.size) throw new Error("Missing PRs " + [...pending.keys()].join(", "));
  for (const { number } of merges) {
    const pr = found.get(number);
    const generated = await generatedRevert(pr, readIssue);
    const notes = releaseNotes(pr, { generated });
    if (notes.problem) missing.push(number);
    else if (notes.en) entries.push(notes);
  }
  return { entries, missing };
}

export function writeDraft(version, entries, dir = "desktop/native/update/notes") {
  if (!versionPattern.test(version)) throw new Error("Invalid app version");
  if (!entries.length) throw new Error("No bilingual entries to draft");
  const files = ["en", "zh"].map(lang => join(dir, `${version}.${lang}.md`));
  if (files.some(path => existsSync(path))) throw new Error("A notes file already exists");
  const written = [];
  try {
    for (const [index, lang] of ["en", "zh"].entries()) {
      writeFileSync(files[index], entries.map(entry => entry[lang]).join("\n\n") + "\n", { flag: "wx" });
      written.push(files[index]);
    }
  } catch (error) {
    for (const path of written) unlinkSync(path);
    throw error;
  }
  return files;
}

async function main(version) {
  if (!versionPattern.test(version)) throw new Error("Usage: node scripts/draft-app-notes.mjs <version>");
  const latest = publishedApp([...pages("releases?", get)]);
  const head = git("rev-parse", "origin/main");
  const merges = mainMerges(latest.target_commitish, head);
  const pulls = pages("pulls?state=closed&base=main&sort=updated&direction=desc", get);
  const { entries, missing } = await collect(merges, pulls, n => get(`issues/${n}`));
  console.log(`${latest.tag_name} to ${head}, ${merges.length} PRs, ${entries.length} pairs`);
  if (missing.length) console.error("Review missing or invalid declarations for PRs " + missing.join(", "));
  console.log(writeDraft(version, entries).join("\n"));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv[2]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
