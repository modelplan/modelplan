// SPDX-License-Identifier: MIT
// The published open data (https://modelplan.ai/open-data.json): its format, the files scripts/data-sync.mjs derives from it, and
// the merge gate's proof that a data mirror's data/ is byte for byte that release (#3183). It lives here because the gate checks out
// only a few folders and because these rules decide what lands without a model's review.
import { createHash } from "node:crypto";
import { ensure, git } from "./git.mjs";
import { CONTEXT } from "./rules.mjs";

export const SOURCE = "https://modelplan.ai/open-data.json";
// Written by data-sync.mjs, never by the export.
export const OWN = new Set(["data/README.md", "data/LICENSE", "data/manifest.json"]);
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function validate(bundle) {
  if (bundle?.schemaVersion !== 1 || !/^\d+\.\d+\.\d+$/.test(bundle.version ?? "")) throw Error("open data: unknown format");
  if (!bundle.license?.id || !bundle.license?.url) throw Error("open data: no license");
  if (!Array.isArray(bundle.files) || !bundle.files.length) throw Error("open data: no files");
  const seen = new Set();
  for (const f of bundle.files) {
    if (typeof f.path !== "string" || !/^data\/[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(f.path) || f.path.split("/").some(s => s.startsWith("."))) throw Error(`open data: bad path ${f.path}`);
    if (OWN.has(f.path) || seen.has(f.path)) throw Error(`open data: reserved or repeated path ${f.path}`);
    if (typeof f.content !== "string" || sha256(f.content) !== f.sha256) throw Error(`open data: ${f.path} does not match its sha256`);
    if (typeof f.description !== "string" || typeof f.license !== "string") throw Error(`open data: ${f.path} lacks description or license`);
    seen.add(f.path);
  }
  return bundle;
}

export function readme(text, bundle) {
  const rows = bundle.files.map(f => `| [\`${f.path.slice(5)}\`](${f.path.slice(5)}) | ${f.description} | ${f.license} |`);
  const table = ["<!-- files:start -->", "| File | What it holds | License |", "| --- | --- | --- |", ...rows, "<!-- files:end -->"].join("\n");
  return text.replace(/<!-- files:start -->[\s\S]*<!-- files:end -->/, table);
}
export const manifestOf = bundle => JSON.stringify({
  source: SOURCE, version: bundle.version, license: bundle.license, redactedKeys: bundle.redactedKeys ?? {},
  files: bundle.files.map(({ path, description, license, sha256 }) => ({ path, description, license, sha256 })),
}, null, 2) + "\n";

// ---- The gate's comparison ----
// head and parent: Map of path -> { mode, bytes } for everything below data/ (dataTree). parent is the main commit the mirror ran on.
// Nothing the head says about itself counts: the release gives every expected byte, and the parent the text around the README table
// and the LICENSE, which data-sync.mjs never changes. Returns null when they are the same, else the reason, naming the first file.
export function mirrorProblem({ bundle, head, parent }) {
  const release = `release ${bundle.version}`;
  const expected = new Map(bundle.files.map((f) => [f.path, f.sha256]));
  const text = parent.get("data/README.md")?.bytes, license = parent.get("data/LICENSE")?.bytes;
  if (!text || !license) return "data/README.md or data/LICENSE is missing on the main commit";
  expected.set("data/manifest.json", sha256(manifestOf(bundle)));
  expected.set("data/README.md", sha256(readme(text.toString("utf8"), bundle)));
  expected.set("data/LICENSE", sha256(license));
  const problems = [];
  for (const [path, hash] of expected) {
    const file = head.get(path);
    if (!file) problems.push(`${path} is missing, ${release} has it`);
    else if (file.mode !== "100644") problems.push(`${path} is not a plain file (mode ${file.mode})`);
    else if (sha256(file.bytes) !== hash) problems.push(`${path} differs from ${release}`);
  }
  for (const path of head.keys()) if (!expected.has(path)) problems.push(`${path} is not in ${release}`);
  return problems.length ? problems[0] + (problems.length > 1 ? ` (and ${problems.length - 1} more)` : "") : null;
}

// Every entry below data/ of one commit, read from git as raw bytes.
export function dataTree(cwd, sha) {
  if (!ensure(cwd, sha)) throw new Error(`commit ${sha.slice(0, 8)} not found`);
  const entries = git(cwd, ["ls-tree", "-r", "-z", "--full-tree", sha, "--", "data/"]).split("\0").filter(Boolean).map((line) => {
    const [, mode, type, oid, path] = /^(\d+) (\w+) ([0-9a-f]+)\t([\s\S]+)$/.exec(line);
    return { mode, type, oid, path };
  });
  const blobs = entries.filter((e) => e.type === "blob");
  // The gate's clone has no blobs: ask for all of them at once. What this misses, cat-file fetches one by one, or it throws.
  if (blobs.length) git(cwd, ["-c", "fetch.negotiationAlgorithm=noop", "fetch", "-q", "--no-tags", "--no-write-fetch-head", "--filter=blob:none", "origin", ...new Set(blobs.map((e) => e.oid))], { allowFail: true });
  return new Map(entries.map((e) => [e.path, { mode: e.mode, bytes: e.type === "blob" ? git(cwd, ["cat-file", "blob", e.oid], { encoding: "buffer" }) : Buffer.alloc(0) }]));
}

// The site publishes one release, the current one. Anonymous: no token goes to it.
async function publishedRelease(fetcher) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetcher(SOURCE, { headers: { "user-agent": "modelplan-merge-gate" }, signal: AbortSignal.timeout(15_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return validate(await res.json());
    } catch (e) { if (attempt === 2) throw e; }
  }
}

// #3322: a head does not change, so its proof does not expire. The record is the gate App's own status on exactly that head: every
// verdict on a proven head begins with the proof (rules.mjs), and the status history keeps it when later statuses follow.
const GATE_BOT = Object.freeze({ login: "modelplan-gates[bot]", id: 364911924 });
async function recorded(gh, head, proof) {
  const history = await gh.all(`/commits/${head}/statuses`);
  return history.some((s) => s.context === CONTEXT && s.creator?.login === GATE_BOT.login && s.creator.id === GATE_BOT.id
    && s.description?.startsWith(`${proof};`));
}

// { state: "success" | "failure" | "pending", why } for an admitted data mirror (rules.mjs dataSyncProblem holds, so parent is the main
// commit its run checked out). version: the one the branch names. Only success opens the gate: pending is a read to try again,
// failure a mirror that is not the published release, or one whose release is no longer the published one and was never proven.
export async function readMirror({ cwd, head, parent, version, gh = null, fetcher = fetch }) {
  if (!version) return { state: "failure", why: "the branch names no release version" };
  const proof = `data/ is byte for byte release ${version}`;
  if (gh && await recorded(gh, head, proof)) return { state: "success", why: proof };
  let bundle;
  try { bundle = await publishedRelease(fetcher); }
  catch (e) { return { state: "pending", why: `release ${version} cannot be read from open-data.json: ${String(e?.message || e).slice(0, 80)}` }; }
  if (bundle.version !== version) return { state: "failure", why: `release ${version} cannot be read: open-data.json now holds ${bundle.version}` };
  try {
    const why = mirrorProblem({ bundle, head: dataTree(cwd, head), parent: dataTree(cwd, parent) });
    return why ? { state: "failure", why } : { state: "success", why: proof };
  } catch (e) { return { state: "pending", why: `data/ of the head cannot be read: ${String(e?.message || e).split("\n")[0].slice(0, 80)}` }; }
}
