// SPDX-License-Identifier: MIT
// The known-mismatch list of the TE fidelity test (D815, review macrevb-1798-1): a ratchet on EXACT values. Each entry records the
// prototype and skin value of one difference; any other value, any new difference and any fixed one fails. Pure functions, no browser.
export const keyOf = d => [d.theme, d.part, d.kind, d.prop].join('|');
const entryOf = d => ({ theme: d.theme, part: d.part, kind: d.kind, prop: d.prop, proto: String(d.proto), skin: String(d.impl) });

export function seed(diffs, snapshot) {
  const known = diffs.map(entryOf).sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
  return { note: 'Skin differences from design-tokens.json with their exact prototype and skin values. The test fails on a new difference, on a changed value and on a fixed one still listed; write mode only removes.', snapshot, known };
}

export function judge(diffs, list, { snapshot } = {}) {
  if (snapshot !== undefined && list.snapshot !== snapshot) throw new Error('known-mismatches.json belongs to another prototype snapshot (' + String(list.snapshot).slice(0, 12) + ' vs ' + String(snapshot).slice(0, 12) + '): re-seed it (FIDELITY_SEED_KNOWN=1)');
  const byKey = new Map(list.known.map(e => [keyOf(e), e]));
  const fresh = [], changed = [], seen = new Set();
  for (const d of diffs) {
    const e = byKey.get(keyOf(d));
    if (!e) { fresh.push(d); continue; }
    seen.add(keyOf(d));
    if (e.proto !== String(d.proto) || e.skin !== String(d.impl)) changed.push({ ...d, was: e });
  }
  const gone = list.known.filter(e => !seen.has(keyOf(e)));
  return { fresh, changed, gone };
}

/** Write mode: drop fixed entries. Adding or widening (a new or changed difference) is refused. */
export function prune(list, diffs) {
  const { fresh, changed, gone } = judge(diffs, list);
  if (fresh.length || changed.length) throw new Error('refusing to add or widen known mismatches: ' + fresh.length + ' new, ' + changed.length + ' changed');
  const drop = new Set(gone.map(keyOf));
  return { ...list, known: list.known.filter(e => !drop.has(keyOf(e))) };
}
