#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Extract the design values of the prototype snapshot into the measured sections of desktop/shared/te/params/params.json (D815, P2-11); the declared sections are kept. Run through heavy:
//   /home/dev/.local/bin/heavy --exclusive node desktop/tests/cockpit/fidelity/extract-tokens.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { refreshDeclared } from './proto-params.mjs';
import * as H from './harness.mjs';
import { FIXTURES } from './fixtures.mjs';
import { TOKENS_FILE, measureParts, readConstants, sha256, PROPS } from './tokens-lib.mjs';
import { recordTable } from './reference.mjs';

const env = await H.start({ build: false });
try {
  const themes = {};
  for (const theme of Object.keys(H.THEME)) {
    const proto = await H.protoSide(env, { theme });
    await proto.reset(FIXTURES.normal);
    themes[theme] = await measureParts(proto);
    await proto.page.close();
    for (const [id, v] of Object.entries(themes[theme])) if (!v) { console.error('prototype part not found: ' + theme + '/' + id); process.exitCode = 1; }
  }
  const kept = JSON.parse(readFileSync(TOKENS_FILE, 'utf8'));
  const tokens = {
    ...kept,
    source: { sha256: sha256(H.SNAPSHOT), fixture: 'normal (four plans), silver and black, 1x, English, default quota page, 7d range' },
    props: PROPS,
    themes,
    constants: Object.fromEntries(Object.entries(readConstants()).map(([k, v]) => [k, { note: v.note, proto: v.proto }])),
  };
  // declared sections are re-read from the same snapshot in the same write: a new source sha never sits over stale declarations
  writeFileSync(TOKENS_FILE, refreshDeclared(tokens, readFileSync(H.SNAPSHOT, 'utf8')));
  if (!process.exitCode) recordTable(JSON.parse(readFileSync(TOKENS_FILE, 'utf8'))); // a part that was not found leaves source.json as it was
  console.log('te-fidelity tokens: wrote ' + TOKENS_FILE + ' (' + Object.keys(themes.silver).length + ' parts x ' + Object.keys(themes).length + ' themes, ' + Object.keys(tokens.constants).length + ' constants)');
} finally { await env.close(); }
