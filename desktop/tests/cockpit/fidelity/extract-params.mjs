#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Refresh the prototype-declared sections of desktop/shared/te/params/params.json (timing table, light89, section 16) from the snapshot.
// No browser needed. Then: node desktop/shared/te/params/generate.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { SNAPSHOT } from './harness.mjs';
import { refreshDeclared } from './proto-params.mjs';
import { TABLE_FILE } from '../../../shared/te/params/generate.mjs';
import { sha256 } from './tokens-lib.mjs';
import { assertApproved, recordTable } from './reference.mjs';

assertApproved(SNAPSHOT);
const table = JSON.parse(readFileSync(TABLE_FILE, 'utf8'));
if (table.source.sha256 !== sha256(SNAPSHOT)) { console.error('te params: the table was extracted from another prototype: run fidelity:tokens first'); process.exit(1); }
writeFileSync(TABLE_FILE, refreshDeclared(table, readFileSync(SNAPSHOT, 'utf8')));
recordTable(JSON.parse(readFileSync(TABLE_FILE, 'utf8')));
console.log('te params: refreshed tok26, light89, lcdEdge in ' + TABLE_FILE);
