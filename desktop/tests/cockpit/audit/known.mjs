// SPDX-License-Identifier: MIT
// Known product bugs the audit found (D863). An entry marks one invariant violation on one scenario as expected, with a reference, so the suite is
// green today and goes red the day the bug is fixed (the entry must then be deleted: "flipped"). Product code is not fixed in the audit's PR.
import { readFileSync } from 'node:fs';

export const ALL_KNOWN = JSON.parse(readFileSync(new URL('./known-bugs.json', import.meta.url), 'utf8'));
// Reader entries are exercised by TestProviderSurfaceReaderDiagnostics in Go.
export const KNOWN = ALL_KNOWN.filter(entry => entry.harness !== 'reader');

const matches = (entry, v) => entry.invariant === v.invariant && (entry.scenario === '*' || entry.scenario === v.scenario) &&
  (!entry.views || entry.views.includes(v.view.kind + ':' + v.view.page)) &&
  (!entry.scopes || entry.scopes.includes(v.view.scope)) && (!entry.contains || v.detail.includes(entry.contains));

export const knownFinding = (violation, known = KNOWN) => known.find(entry => matches(entry, violation));

/**
 * violations: [{ invariant, scenario, view, detail }]; ran: Set of scenario ids that ran; full: whether every entry's states were run.
 * Returns { unexpected, expected (entry id -> count), flipped (entries that no longer reproduce; only judged on a full run) }.
 */
export function classify(violations, ran, { full = false, known = KNOWN } = {}) {
  const hits = new Map(known.map(e => [e.id, 0])), unexpected = [];
  for (const v of violations) {
    const entry = knownFinding(v, known);
    if (entry) hits.set(entry.id, hits.get(entry.id) + 1); else unexpected.push(v);
  }
  const flipped = !full ? [] : known.filter(e => hits.get(e.id) === 0 && (e.scenario === '*' ? ran.size > 0 : ran.has(e.scenario)));
  return { unexpected, expected: hits, flipped };
}
