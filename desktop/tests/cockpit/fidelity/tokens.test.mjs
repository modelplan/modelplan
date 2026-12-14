// SPDX-License-Identifier: MIT
// Fails when the built TE skin differs from the prototype design tokens (D815). Opt-in, not part of npm test:
//   /home/dev/.local/bin/heavy --exclusive npm run test:fidelity --prefix desktop/cockpit
// known-mismatches.json lists today's differences (the PR that added the harness did not touch the skin). The test fails on a NEW
// difference and on a listed one that no longer exists (delete it then), so the list only shrinks. FIDELITY_STRICT=1 fails on any.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as H from './harness.mjs';
import { FIXTURES } from './fixtures.mjs';
import { compareToTokens, loadTokens, measureParts, readConstants, sha256 } from './tokens-lib.mjs';
import { judge, keyOf, prune, seed } from './ratchet.mjs';

const KNOWN = resolve(H.here, 'known-mismatches.json');
const skip = existsSync(H.SNAPSHOT) ? false : 'no prototype snapshot (npm run fidelity:snapshot --prefix desktop/cockpit)';

test('D815: the built TE skin matches the prototype design tokens', { skip, timeout: 600000 }, async () => {
  const tokens = loadTokens();
  assert.equal(tokens.source.sha256, sha256(H.SNAPSHOT), 'design-tokens.json was extracted from another prototype: run npm run fidelity:tokens');
  const env = await H.start({ build: process.env.FIDELITY_NO_BUILD !== '1' });
  let diffs;
  try {
    const skin = {};
    for (const theme of Object.keys(tokens.themes)) {
      const side = await H.skinSide(env, FIXTURES.normal, { theme });
      skin[theme] = await measureParts(side);
      await side.close();
    }
    diffs = compareToTokens(tokens, skin, readConstants({ proto: false }));
  } finally { await env.close(); }
  const snapshot = tokens.source.sha256;
  const exists = existsSync(KNOWN);
  if (process.env.FIDELITY_SEED_KNOWN === '1') {
    // a baseline may only be created for a new design: no list yet, or a list of another snapshot (D837 freeze / re-snapshot)
    assert.ok(!exists || JSON.parse(readFileSync(KNOWN, 'utf8')).snapshot !== snapshot, 'known-mismatches.json already belongs to this snapshot: it can only shrink (FIDELITY_WRITE_KNOWN=1)');
    writeFileSync(KNOWN, JSON.stringify(seed(diffs, snapshot), null, 1) + '\n');
    return;
  }
  const list = process.env.FIDELITY_STRICT === '1' ? seed([], snapshot) : JSON.parse(readFileSync(KNOWN, 'utf8'));
  if (process.env.FIDELITY_WRITE_KNOWN === '1') { // only removes; throws on anything new or changed
    writeFileSync(KNOWN, JSON.stringify(prune(list, diffs), null, 1) + '\n');
    return;
  }
  const { fresh, changed, gone } = judge(diffs, list, { snapshot });
  const show = d => '  ' + [d.theme, d.part, d.kind, d.prop, 'prototype=' + d.proto, 'skin=' + d.impl].join(' | ');
  assert.equal(fresh.length, 0, 'skin differs from the prototype tokens:\n' + fresh.map(show).join('\n'));
  assert.equal(changed.length, 0, 'a known difference changed value:\n' + changed.map(c => show(c) + '   [was prototype=' + c.was.proto + ' skin=' + c.was.skin + ']').join('\n'));
  assert.equal(gone.length, 0, 'fixed differences still listed in known-mismatches.json (run FIDELITY_WRITE_KNOWN=1):\n' + gone.map(keyOf).join('\n'));
});
