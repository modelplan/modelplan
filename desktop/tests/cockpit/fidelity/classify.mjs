// SPDX-License-Identifier: MIT
// Sorts one fidelity run into three things (#2640): planned differences (each with the issue that brings it), new differences, and missing
// or failed comparisons. A run with a missing comparison is incomplete whatever it did compare. Pure functions and one file read.
import { readFileSync } from 'node:fs';
import { EVIDENCE_NOTE } from './reference.mjs';

/** Issues a planned difference may name: #2597, #2600, #2098, and #2624 and #2607 with their slices. */
export const PLANNED_ISSUES = [2597, 2600, 2098, 2624, 2633, 2634, 2635, 2636, 2637, 2607, 2644, 2645, 2646];

// The fields that name one difference. A planned entry gives all of them exactly: no wildcard can hide a second difference.
const FIELDS = {
  trace: ['scenario', 'step', 'aspect', 'proto', 'skin'],
  token: ['theme', 'part', 'kind', 'prop', 'proto', 'skin'],
  frame: ['scenario', 't', 'crop'], // plus maxRatio: a larger share of differing pixels is a new difference
};

export function validatePlanned(entries) {
  for (const [i, e] of entries.entries()) {
    const bad = why => { throw new Error('planned-differences.json entry ' + i + ': ' + why); };
    if (!FIELDS[e.section]) bad('section must be trace, token or frame');
    if (!PLANNED_ISSUES.includes(e.issue)) bad('issue ' + e.issue + ' is not one that brings a planned difference');
    const want = ['issue', 'section', ...FIELDS[e.section], ...(e.section === 'frame' ? ['maxRatio'] : [])];
    for (const k of want) if (e[k] === undefined) bad('missing field ' + k);
    for (const k of Object.keys(e)) if (!want.includes(k)) bad('unknown field ' + k);
  }
  return entries;
}

export const loadPlanned = file => validatePlanned(JSON.parse(readFileSync(file, 'utf8')).planned);

/** Every difference of a run.mjs report.json. Rest rows are fixture context, not differences. */
export function differences(result) {
  const trace = result.scenarios.flatMap(s => s.rows.map(d => ({ section: 'trace', scenario: d.scenario, step: d.step, aspect: d.aspect, proto: d.proto, skin: d.skin })));
  const frame = result.scenarios.flatMap(s => s.frames.filter(f => f.over).map(f => ({ section: 'frame', scenario: s.id, t: f.t, crop: f.crop, ratio: f.ratio })));
  const token = result.tokens.map(d => ({ section: 'token', theme: d.theme, part: d.part, kind: d.kind, prop: d.prop, proto: d.proto, skin: d.impl }));
  return [...trace, ...token, ...frame];
}

const matches = (entry, d) => entry.section === d.section && FIELDS[d.section].every(k => String(entry[k]) === String(d[k])) && (d.section !== 'frame' || d.ratio <= entry.maxRatio);

export function classify(diffs, entries) {
  const planned = [], fresh = [], seen = new Set();
  for (const d of diffs) {
    const entry = entries.find(e => matches(e, d));
    if (entry) { seen.add(entry); planned.push({ ...d, issue: entry.issue }); } else fresh.push(d);
  }
  return { planned, fresh, unseen: entries.filter(e => !seen.has(e)) };
}

export const incompleteVerdict = reason => ({ complete: false, reasons: [reason], planned: [], fresh: [], unseen: [] });

/** result: report.json of run.mjs, or null when it wrote none. wanted: the scenario ids asked for. approved: the reference sha256. */
export function fidelityVerdict(result, entries, { wanted, approved }) {
  if (!result) return incompleteVerdict('the fidelity run produced no report');
  const reasons = [...result.errors, ...(result.missing ?? [])];
  if (!approved.startsWith(result.meta.snapshot || 'none')) reasons.push('the run compared another snapshot than the pinned prototype');
  const ran = new Set(result.scenarios.map(s => s.id));
  for (const id of wanted) if (!ran.has(id)) reasons.push('scenario not compared: ' + id);
  if (result.meta.tokensMatchSnapshot !== true && !reasons.some(r => r.startsWith('design tokens'))) reasons.push('design tokens not compared');
  const sorted = classify(differences(result), entries);
  return { complete: !reasons.length, reasons, ...sorted, unseen: reasons.length ? [] : sorted.unseen };
}

const cell = v => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const what = d => d.section === 'trace' ? [d.scenario + ' / ' + d.step, d.aspect, d.proto, d.skin]
  : d.section === 'token' ? [d.theme + ' / ' + d.part, d.kind + ' ' + d.prop, d.proto, d.skin]
    : [d.scenario + ' / t=' + d.t, 'frame ' + d.crop, '-', (d.ratio * 100).toFixed(2) + '% of pixels'];
const table = (head, rows) => ['| ' + head.join(' | ') + ' |', '|' + head.map(() => '---').join('|') + '|', ...rows.map(r => '| ' + r.map(cell).join(' | ') + ' |')];

export function renderVerdict(v, ref) {
  const out = ['', '## Prototype fidelity (' + (ref ? 'pinned prototype v' + ref.version + ', sha256 ' + ref.sha256.slice(0, 12) + ', #' + ref.issue : 'no pinned prototype') + ')', '',
    EVIDENCE_NOTE, '',
    v.complete ? 'Comparison: complete.' : 'Comparison: INCOMPLETE. It is repeated on the next run and the audited marker does not move.', '',
    '### Missing or failed comparison (' + v.reasons.length + ')', '', ...(v.reasons.length ? v.reasons.map(r => '- ' + cell(r)) : ['None.']), '',
    '### New differences (' + v.fresh.length + '), for the dispatcher', '',
    ...(v.fresh.length ? table(['where', 'what', 'prototype', 'build'], v.fresh.map(what)) : ['None.']), '',
    '### Planned differences (' + v.planned.length + ')', '',
    ...(v.planned.length ? table(['issue', 'where', 'what', 'prototype', 'build'], v.planned.map(d => ['#' + d.issue, ...what(d)])) : ['None.']), ''];
  if (v.unseen.length) out.push('Planned entries that no longer appear (delete them): ' + v.unseen.map(e => '#' + e.issue + ' ' + e.section + ' ' + FIELDS[e.section].map(k => e[k]).join(' ')).join('; '), '');
  return out.join('\n');
}
