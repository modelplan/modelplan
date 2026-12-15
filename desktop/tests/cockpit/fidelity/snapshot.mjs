#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// One command to re-snapshot the D26 prototype (D815): node snapshot.mjs [<prototype.html>]  (default: $TE_PROTO_HTML or the exchange copy).
// The prototype is an unreleased design: the snapshot HTML is gitignored (AGENTS.md keeps unreleased designs out of the repository); only
// snapshot/source.json (path, size, sha256) is committed so a changed prototype is visible in review. Then re-extract the tokens.
import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { SNAPSHOT } from './harness.mjs';
import { sha256 } from './tokens-lib.mjs';

const from = resolve(process.argv[2] || process.env.TE_PROTO_HTML || '/mnt/dev-data/exchange/te-cockpit-1209/d26-proto.html');
if (!existsSync(from)) { console.error('te-fidelity snapshot: prototype not found: ' + from); process.exit(3); }
mkdirSync(dirname(SNAPSHOT), { recursive: true });
rmSync(SNAPSHOT, { force: true }); // a read-only source leaves a read-only copy that a later snapshot could not overwrite
copyFileSync(from, SNAPSHOT);
chmodSync(SNAPSHOT, 0o644);
const meta = { from, bytes: statSync(SNAPSHOT).size, sha256: sha256(SNAPSHOT) };
writeFileSync(resolve(dirname(SNAPSHOT), 'source.json'), JSON.stringify(meta, null, 1) + '\n');
console.log('te-fidelity snapshot: ' + meta.sha256.slice(0, 12) + ' (' + meta.bytes + ' bytes) from ' + from + '. Next: npm run fidelity:tokens');
