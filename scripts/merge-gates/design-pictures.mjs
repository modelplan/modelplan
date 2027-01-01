// SPDX-License-Identifier: MIT
// #4099. A picture-only review is an explicit claim about every PNG in a
// complete capture. This report is independent of the exact-head gate.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { captureRegistry, plan, SCENE_DIR } from "../design-captures-plan.mjs";
import { designReviews, designVerdict, macBuildJob, macBuildMatchesBase, macComparison, macPrRunsOf, prPaths } from "./rules.mjs";
import * as git from "./git.mjs";

const hash = value => createHash("sha256").update(value).digest("hex");
const picture = /^PICTURE: ([a-z0-9-]+\/[\w.-]+\.png) (silver|black|light|dark) (en|zh-CN) ([\w-]+\/[\w.-]+) ([a-f0-9]{64}) ([a-f0-9]{64})$/;

export function pictureReview(items, head) {
  const reviews = [...designReviews(items)];
  const prior = reviews.filter(r => r.head !== head);
  const source = prior.at(-1);
  // A later fail, a behaviour look or a second verdict on the source
  // prevents falling back to a more convenient, older picture pass.
  if (source?.decision !== "pass" || prior.filter(r => r.head === source.head).length !== 1) return null;
  if (reviews.some(r => r.head === head && r.at <= source.at)) return null;
  if (designVerdict(items, head) === "ambiguous") return null;
  const evidence = source.body.find(line => line.startsWith("EVIDENCE: "));
  const run = Number(/^EVIDENCE: pictures ([1-9]\d*)$/.exec(evidence)?.[1]);
  if (!Number.isSafeInteger(run)) return null;
  const pictures = new Map();
  for (const line of source.body.slice(1)) {
    if (!line || line.startsWith("DESIGN: ") || line === evidence || /^Design-source: [a-f0-9]{64}$/.test(line)) continue;
    const match = picture.exec(line);
    if (!match) return null;
    const [, path, finish, language, row, revision, digest] = match;
    if (pictures.has(path)) return null;
    const name = path.split("/")[1].slice(0, -4);
    const tokens = name.split("-");
    if (tokens.filter(t => /^(silver|black|light|dark)$/.test(t)).join() !== finish ||
        tokens.filter(t => /^(en|zh)$/.test(t)).join() !== language.split("-")[0]) return null;
    pictures.set(path, { finish, language, row, revision, digest });
  }
  return pictures.size ? { head: source.head, run, pictures } : null;
}

// The table's row is the unit of revision. An unrelated row can change.
export function rowRevision(rows, id) {
  const matches = rows.filter(row => row.id === id);
  return matches.length === 1 ? hash(JSON.stringify(matches[0])) : null;
}

export function comparePictures(review, before, after) {
  const changed = new Set([...(before.incomplete ?? []), ...(after.incomplete ?? [])]);
  const paths = new Set([...review.pictures.keys(), ...before.pictures.keys(), ...after.pictures.keys()]);
  for (const path of paths) {
    const judged = review.pictures.get(path);
    const scene = path.split("/")[0];
    if (!judged || !before.scenes.has(scene) || before.scenes.get(scene) !== after.scenes.get(scene) ||
        before.pictures.get(path) !== judged.digest || after.pictures.get(path) !== judged.digest ||
        before.rows.get(judged.row) !== judged.revision || after.rows.get(judged.row) !== judged.revision)
      changed.add(path);
  }
  return { wouldSave: changed.size === 0, lookAgain: [...changed].sort() };
}

// Read the registry and rows from Git objects only. The PR's code never runs
// in the evaluator. Bind the request to the full scene definitions too.
function requestAt(cwd, sha, body, files, review) {
  const read = path => git.git(cwd, ["cat-file", "blob", `${sha}:${path}`]);
  const names = git.git(cwd, ["ls-tree", "--name-only", "-z", `${sha}:${SCENE_DIR}`])
    .split("\0").filter(file => file.endsWith(".json"));
  const registry = captureRegistry(names, file => read(`${SCENE_DIR}/${file}`));
  const requested = plan(body, registry, prPaths(files));
  if (requested.error) throw new Error("unreadable capture request");
  const scenes = new Map(), expected = new Set();
  for (const scene of requested.scenarios) {
    scenes.set(scene.id, hash(JSON.stringify(scene)));
    const pngs = scene.outputs.filter(name => name.endsWith(".png"));
    if (!pngs.length) throw new Error("scene without pictures");
    for (const name of pngs) {
      const path = `${scene.id}/${name}`;
      if (expected.has(path)) throw new Error("duplicate output");
      expected.add(path);
    }
  }
  const tables = new Map(), rows = new Map();
  for (const { row } of review.pictures.values()) {
    const [table, id] = row.split("/");
    if (!tables.has(table)) tables.set(table, JSON.parse(read(`desktop/tests/shared/states/${table}.json`)));
    rows.set(row, rowRevision(tables.get(table), id));
  }
  return { scenes, expected, rows };
}

// Read untrusted ZIPs in memory, without extracting paths or importing code
// from the checkout. Bound both the compressed download and the PNG payload.
export function pictureHashes(zip) {
  const output = execFileSync("python3", ["-I", "-S", "-c", String.raw`
import hashlib, io, json, sys, zipfile
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    pictures = {}
    total = 0
    for entry in archive.infolist():
        name = entry.filename
        if not name.lower().endswith(".png"):
            continue
        total += entry.file_size
        if name in pictures or total > 256 * 1024 * 1024:
            raise ValueError("duplicate or oversized pictures")
        data = archive.read(entry)
        if not data.startswith(b"\x89PNG\r\n\x1a\n"):
            raise ValueError("invalid PNG")
        pictures[name] = hashlib.sha256(data).hexdigest()
    print(json.dumps(pictures))
`], { input: zip, timeout: 10000, maxBuffer: 1024 * 1024, stdio: ["pipe", "pipe", "pipe"] });
  return new Map(Object.entries(JSON.parse(output)));
}

export async function capturePictures(gh, pr, head, build, request, base) {
  const { run, job } = build ?? {};
  const subject = { number: pr.number, head, repo: pr.head.repo.full_name };
  if (!run || !job || !macPrRunsOf([run], subject).length || job.run_id !== run.id ||
      !Number.isSafeInteger(run.id) || macBuildJob([job]) !== job ||
      job.head_sha !== head || job.run_attempt !== run.run_attempt || !Number.isSafeInteger(run.run_attempt) ||
      job.conclusion !== "success" || job.status !== "completed" ||
      (base && !macBuildMatchesBase(job, macComparison(pr, base)))) return null;
  const done = job.steps?.filter(s => s.name === "The captures are made and kept");
  if (done?.length !== 1 || done[0].conclusion !== "success") return null;
  const list = await gh.pages(`/actions/runs/${run.id}/artifacts`, "artifacts", 100);
  const matches = list.items.filter(a => a.name === `design-captures-pr-${pr.number}-${head}`);
  const artifact = matches[0];
  if (!list.complete || matches.length !== 1 || artifact.expired !== false ||
      !/^sha256:[a-f0-9]{64}$/.test(artifact.digest)) return null;
  const zip = await gh.downloadArtifact(artifact.id);
  if (artifact.digest !== `sha256:${hash(zip)}`) return null;
  const pictures = pictureHashes(zip);
  const paths = new Set([...request.expected, ...pictures.keys()]);
  const incomplete = [...paths].filter(path => !pictures.has(path) || !request.expected.has(path));
  return { ...request, pictures, incomplete };
}

export async function designPictureReport({ gh, cwd, pr, files, items, macBuild, macBase, onUnreadable }) {
  const head = pr.head.sha;
  const review = pictureReview(items, head);
  if (!review) return null;
  const decision = designVerdict(items, head);
  const fault = [...designReviews(items)].some(r =>
    r.head === head && r.decision === "fail" && r.body.some(line => /^EVIDENCE: fault \S/.test(line)));
  const result = { from: review.head, decision, fault };
  const unavailable = { ...result, unavailable: true, wouldSave: false, lookAgain: ["all"] };
  if (!macBuild?.job || !macBase) return unavailable;
  try {
    const comparison = await compareArchives({ gh, cwd, pr, files, macBuild, macBase, review });
    if (!comparison) return unavailable;
    const wouldPassFailure = comparison.wouldSave && decision === "fail";
    return { ...result, ...comparison, wouldSave: comparison.wouldSave && !wouldPassFailure, wouldPassFailure };
  } catch {
    onUnreadable?.();
    return unavailable;
  }
}

async function compareArchives({ gh, cwd, pr, files, macBuild, macBase, review }) {
  const head = pr.head.sha;
  if (!git.ensure(cwd, review.head) || !git.isAncestor(cwd, review.head, head)) return null;
  const current = requestAt(cwd, head, pr.body, files, review);
  const after = await capturePictures(gh, pr, head, macBuild, current, macBase);
  if (!after) return null;
  const run = await gh.get(`/actions/runs/${review.run}`);
  if (run.id !== review.run || !macPrRunsOf([run], { number: pr.number, head: review.head, repo: pr.head.repo.full_name }).length)
    return null;
  const job = macBuildJob(await gh.runJobs(run));
  const previous = requestAt(cwd, review.head, pr.body, [], review);
  const before = await capturePictures(gh, pr, review.head, { run, job }, previous);
  if (!before || before.incomplete.length) return null;
  return comparePictures(review, before, after);
}

// One look per PR head. An observed failure wins even if the same head
// was evaluated before the review arrived or the comment was later edited.
export function summarizePictures(records, start) {
  const end = start + 14 * 86400000;
  const heads = new Map();
  for (const record of records) {
    const time = Date.parse(record.at);
    if (!(time >= start && time < end)) continue;
    const key = `${record.pr}@${record.head}`;
    const previous = heads.get(key);
    const failed = previous?.decision === "fail" || record.decision === "fail";
    const fault = previous?.fault || record.fault;
    const latest = previous && time < Date.parse(previous.at) ? previous : record;
    // An expired archive cannot erase a comparison made while it was readable.
    const comparison = previous && (record.unavailable || (!previous.unavailable && latest === previous)) ? previous : record;
    const matched = comparison?.wouldSave || comparison?.wouldPassFailure;
    heads.set(key, {
      ...latest, fault, decision: failed ? "fail" : latest.decision,
      unavailable: comparison.unavailable,
      wouldSave: matched && !failed, wouldPassFailure: matched && failed,
    });
  }
  const looks = [...heads.values()];
  return {
    wouldSave: looks.filter(r => r.wouldSave).length,
    confirmed: looks.filter(r => r.wouldSave && r.decision === "pass").length,
    awaitingReview: looks.filter(r => r.wouldSave && r.decision === "missing").length,
    wouldPassFailure: looks.filter(r => r.wouldPassFailure).map(r => `${r.pr}@${r.head}`),
    // Count a fault conservatively until a readable comparison rules out reuse.
    confirmedFaults: looks.filter(r => r.fault && (r.wouldPassFailure || r.unavailable)).map(r => `${r.pr}@${r.head}`),
  };
}
