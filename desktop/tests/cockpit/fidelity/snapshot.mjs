#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// One command to snapshot the approved prototype (D815, #2640): node snapshot.mjs [<directory>]  (default: $TE_PROTO_DIR).
// snapshot/source.json names the only approved file and its sha256; any other file is refused before it is copied. The prototype is an
// unreleased design, so the copy is gitignored (AGENTS.md). This tool never writes source.json. Exit 3: no directory or no file there.
import { chmodSync, copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { SNAPSHOT } from './harness.mjs';
import { DIR_ENV, readReference, resolvePrototype } from './reference.mjs';

const ref = readReference();
const found = resolvePrototype(ref, process.argv[2] || process.env[DIR_ENV]);
if (found.problem) { console.error('te-fidelity snapshot: ' + found.problem.message); process.exit(found.problem.code === 'wrong-hash' ? 1 : 3); }
mkdirSync(dirname(SNAPSHOT), { recursive: true });
rmSync(SNAPSHOT, { force: true }); // a read-only source leaves a read-only copy that a later snapshot could not overwrite
copyFileSync(found.path, SNAPSHOT);
chmodSync(SNAPSHOT, 0o644);
console.log('te-fidelity snapshot: v' + ref.version + ' ' + ref.sha256.slice(0, 12) + ' from ' + found.path + '. Next: npm run fidelity:tokens');
