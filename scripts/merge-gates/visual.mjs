// SPDX-License-Identifier: MIT
// D489 (owner 2026-11-28): the full-cockpit visual check without shared baseline images.
// Retired with the Rocket cockpit (#2524): the `visual` job of U11 cockpit web (.github/workflows/u11-cockpit.yml) keeps
// the TE pictures and compares nothing, so no run records a comparison any more and none is asked for (hasVisualRecord).
// Records that a run does carry are still judged as below. Such a run rendered the four full-* scenes for the PR's
// base and head on one runner, pixel-diffed them and recorded the result as
// notice annotations: one META_TITLE record and one SCENE_TITLE record per scene. modelplan-gates reads them back and
// decides here, so a later `Visual-change:` edit of the PR body or a trusted VISUAL-ACCEPT comment re-evaluates without
// a new render.
//
// Rule: every changed pixel must lie inside the union of the areas the PR body declares on a `Visual-change:` line
// (names or aliases from the area list in the meta record; `none` declares nothing). No line declares nothing,
// so any change fails. A trusted comment line `VISUAL-ACCEPT @ <head sha>` accepts every change at that head.
// D681 (owner 2026-12-10; D674, D670): the rocket scenes report only. For an ordinary PR every result above (a change
// outside the declaration, an unreadable or unbound report, a missing run) is reported in the status info and never blocks
// (reportOnlyVisual). The one blocking rule left: a PR labelled `skin-split` or titled as the content/skin split is the
// "pure refactor" proof and must show zero changed pixels on the rocket scenes; its Visual-change line and VISUAL-ACCEPT
// do not apply, and a report that is incomplete, unreadable or for another comparison fails it too (skinSplit, judgeVisual strict).
// Each box carries `cover`: changed-pixel counts keyed by the "+"-joined set of areas containing the pixel ("" = in
// no area). A box is outside the declaration when any of its keys shares no area with it.

export const VISUAL_WORKFLOW = ".github/workflows/u11-cockpit.yml";
export const VISUAL_JOB = "visual";
export const META_TITLE = "D489 cockpit visual";
export const SCENE_TITLE = "D489 cockpit visual scene";
export const SCENES = Object.freeze(["full-day-en", "full-day-zh-CN", "full-night-en", "full-night-zh-CN"]);
const SHA = /^[0-9a-f]{40}$/;
const NAME = /^[a-z][a-z0-9-]{0,31}$/;

const VISUAL_LINE = /^\s*\**Visual-change(?::\*{0,2}|\*{0,2}:)\s*(.*)$/i;
// The PR body's declaration: every `Visual-change:` line counts (names split on commas or spaces, lower-cased).
export function parseVisualChange(body) {
  const areas = new Set();
  let present = false;
  for (const line of String(body ?? "").split("\n")) {
    const m = VISUAL_LINE.exec(line.replace(/\r$/, ""));
    if (!m) continue;
    present = true;
    for (const name of m[1].replace(/[`*]/g, "").split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean))
      if (name !== "none") areas.add(name);
  }
  return { present, areas: [...areas] };
}

export const SPLIT_LABEL = "skin-split";
const SPLIT_TITLE = /content\s*\/\s*skin\s+split|\bskin[- ]split\b/i;
export function skinSplit(pr) {
  const labels = (pr?.labels ?? []).map((l) => (typeof l === "string" ? l : l?.name));
  return labels.includes(SPLIT_LABEL) || SPLIT_TITLE.test(String(pr?.title ?? ""));
}

const ACCEPT_LINE = /^\s*VISUAL-ACCEPT @ ([0-9a-f]{40})\s*$/;
// items: the trusted feed (rules.mjs feed()), so only the trusted account's comments and reviews reach here.
export function visualAccepted(items, head) {
  return (items ?? []).some((x) => String(x.body ?? "").split("\n").some((l) => ACCEPT_LINE.exec(l.replace(/\r$/, ""))?.[1] === head));
}

function validBox(b) {
  if (!Array.isArray(b) || b.length !== 6 || !b.slice(0, 5).every((n) => Number.isInteger(n) && n >= 0)) return false;
  const cover = b[5];
  if (!cover || typeof cover !== "object" || Array.isArray(cover)) return false;
  const entries = Object.entries(cover);
  return entries.length > 0 && entries.every(([k, n]) => Number.isInteger(n) && n > 0 && (k === "" || k.split("+").every((a) => NAME.test(a))))
    && entries.reduce((s, [, n]) => s + n, 0) === b[4];
}

// Whether a readable annotation list carries any part of a D489 comparison. A list that could not be read may carry one.
export const hasVisualRecord = (annotations) => !Array.isArray(annotations)
  || annotations.some((a) => a?.title === META_TITLE || a?.title === SCENE_TITLE);

// annotations: the visual job's check-run annotations. Returns { ok, why } or { ok, meta, scenes: Map(scene -> record) }.
// Anything missing, duplicated or malformed is not ok, which never passes.
export function parseVisualRecord(annotations) {
  if (!Array.isArray(annotations)) return { ok: false, why: "visual report unreadable" };
  const notes = (title) => annotations.filter((a) => a?.title === title && a.annotation_level === "notice");
  const json = (s) => { try { return JSON.parse(s); } catch { return null; } };
  const metas = notes(META_TITLE);
  if (metas.length !== 1) return { ok: false, why: `visual report: ${metas.length} ${META_TITLE} records` };
  const meta = json(metas[0].message);
  if (!meta || meta.v !== 1 || !SHA.test(meta.base ?? "") || !SHA.test(meta.subject ?? "") || !meta.areas || typeof meta.areas !== "object"
    || !Object.entries(meta.areas).every(([n, al]) => NAME.test(n) && Array.isArray(al) && al.every((a) => NAME.test(a))))
    return { ok: false, why: "visual report: invalid meta record" };
  const scenes = new Map();
  for (const a of notes(SCENE_TITLE)) {
    const r = json(a.message);
    if (!r || r.v !== 1 || !SCENES.includes(r.scene) || scenes.has(r.scene) || !Number.isInteger(r.pixels) || !Array.isArray(r.boxes)
      || !r.boxes.every(validBox) || r.boxes.reduce((s, b) => s + b[4], 0) !== r.pixels)
      return { ok: false, why: `visual report: invalid scene record${r?.scene ? ` ${r.scene}` : ""}` };
    scenes.set(r.scene, r);
  }
  const missing = SCENES.filter((s) => !scenes.has(s));
  if (missing.length) return { ok: false, why: `visual report: no record for ${missing.join(", ")}` };
  return { ok: true, meta, scenes };
}

// Whether the head's visual report shows a changed pixel in the compared scenes; null when there is no readable report of
// this head. Logged beside the designer decision (#2526); it gates nothing.
export function pictureChanged(visual, head) {
  if (visual?.run?.head_sha !== head || visual.job?.conclusion !== "success") return null;
  const record = parseVisualRecord(visual.annotations);
  if (!record.ok || record.meta.head !== head) return null;
  return SCENES.some((scene) => record.scenes.get(scene).pixels > 0);
}

// Declared names (or aliases) -> canonical area names, using the area list the report carries.
export function resolveDeclared(declared, areas) {
  const byName = new Map();
  for (const [name, aliases] of Object.entries(areas ?? {})) for (const n of [name, ...aliases]) byName.set(n, name);
  const known = new Set(), unknown = [];
  for (const d of declared) (byName.has(d) ? known.add(byName.get(d)) : unknown.push(d));
  return { known: [...known], unknown };
}

const where = (cover) => [...new Set(Object.keys(cover).flatMap((k) => (k ? k.split("+") : [])))].join("+") || "no area";
export const boxText = (scene, b) => `${scene} ${b[0]},${b[1]} ${b[2]}x${b[3]} (${b[4]} px) in ${where(b[5])}`;

// The decision for one record. declared: the names on the Visual-change lines; accepted: a trusted VISUAL-ACCEPT at
// the head. Returns { state: "success"|"failure", why, outside: [box text] }.
export function judgeVisual(record, { declared = [], present = false, accepted = false, strict = false } = {}) {
  if (!record?.ok) return { state: "failure", why: record?.why ?? "visual report unreadable", outside: [] };
  if (strict) {
    const boxes = SCENES.flatMap((scene) => record.scenes.get(scene).boxes.map((b) => boxText(scene, b)));
    return boxes.length ? { state: "failure", why: `visual change on a content/skin split PR (D681): zero pixel change required; ${boxes.join("; ")}`, outside: boxes }
      : { state: "success", why: "visual: no pixel change", outside: [] };
  }
  const { known, unknown } = resolveDeclared(declared, record.meta.areas);
  const allowed = new Set(known);
  const outside = [];
  let changed = 0;
  for (const scene of SCENES) for (const b of record.scenes.get(scene).boxes) {
    changed += b[4];
    if (Object.keys(b[5]).some((k) => !(k ? k.split("+") : []).some((a) => allowed.has(a)))) outside.push(boxText(scene, b));
  }
  const decl = present ? (known.length ? known.join(", ") : "none") : "no Visual-change line";
  const unk = unknown.length ? `; unknown area ${unknown.join(", ")} (known: ${Object.keys(record.meta.areas).join(", ")})` : "";
  if (!changed) return { state: "success", why: "visual: no pixel change", outside };
  if (!outside.length) return { state: "success", why: `visual: ${changed} px inside ${decl}${unk}`, outside };
  if (accepted) return { state: "success", why: `visual: VISUAL-ACCEPT at head (${outside.length} boxes outside ${decl})`, outside };
  return { state: "failure", why: `visual change outside declared areas (${decl}): ${outside.join("; ")}${unk}; declare Visual-change: <area> or VISUAL-ACCEPT @ head`, outside };
}

// The gate's visual state. visual: { run, job, annotations, expectedBase } as evaluate.mjs read it (job = the run's `visual`
// job). bind(meta, run) ties the report to the comparison the gate computes now (bindPr / bindGroup) and returns
// { state, problem } on a mismatch or the declaration to judge against: { declared, present, accepted }.
// null when nothing is required: no U11 cockpit run at all (the change touches no cockpit path), a run still going or
// not green (ciState already holds or fails it), a visual job skipped by queue-scope (a merge group whose tree is a PR
// head's tree), or a run without a visual job (a PR run made before D489 landed; its merge group's run has the job).
// A green visual job that recorded no comparison at all (#2524 retired them) needs none either, in a PR and in a group.
// One with an unreadable or incomplete record fails; a record for another comparison is pending (PR) or fails (group).
// required (merge groups, macrevb-1320-3): the group changes a watched path against its queue base, so a missing run,
// missing visual job or skipped visual job FAILS instead of passing; only a report bound to that base counts.
export function visualState(visual, bind, { required = false } = {}) {
  const run = visual?.run;
  const none = (why) => (required ? { state: "failure", why: `changes cockpit paths since its base but ${why}; no visual comparison against the queue base`, outside: [] } : null);
  if (!run) return none("has no U11 cockpit run");
  if (run.status !== "completed" || run.conclusion !== "success") return null;
  if (!visual.job) return none("its U11 cockpit run has no visual job");
  if (visual.job.conclusion === "skipped") return none("its visual job was skipped");
  const fail = (why) => ({ state: "failure", why, outside: [] });
  if (visual.job.conclusion !== "success") return fail(`visual job ${visual.job.conclusion}`);
  if (!hasVisualRecord(visual.annotations)) return null;
  const record = parseVisualRecord(visual.annotations);
  if (!record.ok) return fail(record.why);
  const b = bind(record.meta, run);
  if (!b) return fail("visual report not bound: no binding");
  if (b.problem) return { state: b.state, why: b.problem, outside: [] };
  const v = judgeVisual(record, b);
  return b.note ? { ...v, why: `${v.why}; ${b.note}`, note: b.note } : v;
}

// D681: what an ordinary (not skin-split) PR's visual result becomes: a failure or a pending state is reported and passes.
export function reportOnlyVisual(v) {
  if (!v || v.state === "success") return v;
  return { state: "success", why: `visual report-only (D681): ${v.why}`, outside: v.outside ?? [], report: `visual report-only (D681): ${v.why}` };
}

const short = (sha) => String(sha ?? "none").slice(0, 8);
export const OTHER_BASE = "visual report is for another base — re-run U11";
// R11 ruling (#1320 round 3, amended): no ancestry proof, no search over earlier merges. A merge group's report counts
// only for its exact base and head; at PR level the head must match and a base difference is noted, not blocking.
const mismatch = (meta, base, head) => !base || meta.base !== base || meta.head !== head;   // bindGroup
const detail = (meta, base, head) => `(report base ${short(meta.base)} head ${short(meta.head)}; expected base ${short(base)} head ${short(head)})`;

// A PR: expectedBase is the first parent of the PR's current merge ref, read by the gate from GitHub (null when it
// cannot be read). A report for another head, or from another head's run, is PENDING until U11 re-runs. Amended ruling
// (no stuck PRs after every main move): a report for the PR head against another base is judged normally, and the
// status notes the base difference; the merge group then re-checks against its exact base (bindGroup).
export function bindPr(head, decl, expectedBase) {
  return (meta, run) => {
    if (run.head_sha !== head || meta.head !== head) return { state: "pending", problem: `${OTHER_BASE} ${detail(meta, expectedBase, head)}` };
    if (meta.base !== expectedBase) return { ...decl, note: `report base ${short(meta.base)} ≠ current base ${short(expectedBase)}; the merge queue re-checks against the exact base` };
    return decl;
  };
}

// The paths whose change can move a cockpit pixel: U11 cockpit web's pull_request/queue path list (QUEUE_PATHS in
// .github/workflows/u11-cockpit.yml; a test keeps the two equal).
export const VISUAL_PATHS = "^(desktop/cockpit/|desktop/tests/cockpit/|desktop/official-visuals/|desktop/third-party/fonts/|schema/app-cli/|source-policy\\.json$|scripts/check-source-policy\\.mjs$|scripts/check-visual-pack\\.mjs$|\\.github/workflows/u11-cockpit\\.yml$)";
const VISUAL_PATHS_RE = new RegExp(VISUAL_PATHS);
export const visualPathsChanged = (paths) => !Array.isArray(paths) || paths.some((p) => VISUAL_PATHS_RE.test(p));
// Whether base..head changes a watched path, from `git diff -z --name-only` (NUL-delimited, so a non-ASCII or quoted name
// is read verbatim, as the workflow's grep -z reads it). git(args) returns stdout or null on error; an error counts as
// changed (fail closed).
export function visualRequiredFromDiff(git, base, head) {
  const out = git(["diff", "--no-renames", "-z", "--name-only", base, head]);
  return out === null ? true : visualPathsChanged(out.split("\0").filter(Boolean));
}

// The merge_group.base_sha of a queue run: GitHub names the queue branch gh-readonly-queue/main/pr-<n>-<base sha>.
const QUEUE_BRANCH = /^gh-readonly-queue\/main\/pr-[0-9]+-([0-9a-f]{40})$/;
export const queueBase = (run) => QUEUE_BRANCH.exec(String(run?.head_branch ?? ""))?.[1] ?? null;

// A merge group: the report's head is the group commit and its base is the run's merge_group.base_sha; otherwise
// FAILURE. The declarations and accepts of every PR in the group count (union).
export function bindGroup(groupSha, steps) {
  return (meta, run) => {
    const base = queueBase(run);
    if (!groupSha || run.head_sha !== groupSha || mismatch(meta, base, groupSha))
      return { state: "failure", problem: `visual report is for another comparison ${detail(meta, base, groupSha)}` };
    const vs = steps.map((s) => s.decl ?? { declared: [], present: false, accepted: false });
    return { declared: [...new Set(vs.flatMap((v) => v.declared))], present: vs.some((v) => v.present), accepted: vs.some((v) => v.accepted), strict: vs.some((v) => v.strict) };
  };
}
