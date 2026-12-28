// SPDX-License-Identifier: MIT
// The one prototype the fidelity tools read (#2640): version 5. It is evidence for pages without a state table, not the measure
// (docs/design-reference.md). snapshot/source.json pins it: version, file name, sha256, the issue that pinned it. It holds no local
// path: the caller gives the directory (an argument or TE_PROTO_DIR), and the file's hash is checked before anything reads the file.
// source.json also records what the parameter table was read from (parameterTable) and the values that are void: those of older versions, and
// those read from the older look inside the pinned file (docs/design-reference.md). A table that only carries the new hash over them fails. Node built-ins only: the nightly and the unit tests import this without a browser.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REFERENCE_FILE = fileURLToPath(new URL('./snapshot/source.json', import.meta.url));
export const DIR_ENV = 'TE_PROTO_DIR';
export const EVIDENCE_NOTE = 'Prototype evidence for pages without a state table. For design review, use the state table, approved pictures and params.json in that order (docs/design-reference.md).';
const HASH = /^[0-9a-f]{64}$/;
const sha256 = data => createHash('sha256').update(data).digest('hex');

export function readReference(file = REFERENCE_FILE) {
  const ref = JSON.parse(readFileSync(file, 'utf8'));
  const bad = why => { throw new Error('pinned prototype ' + file + ': ' + why); };
  const keys = Object.keys(ref).sort().join(',');
  if (keys !== 'file,issue,parameterTable,sha256,version,voidValuesSha256') bad('unexpected keys ' + keys);
  if (!Number.isInteger(ref.version) || ref.version < 1) bad('version must be a positive integer');
  if (typeof ref.file !== 'string' || !/^[\w.-]+\.html$/.test(ref.file)) bad('file must be a bare file name, without a path');
  if (!HASH.test(ref.sha256)) bad('sha256 must be 64 hex digits');
  if (!Number.isInteger(ref.issue) || ref.issue < 1) bad('issue must be the pinning issue number');
  if (!HASH.test(ref.parameterTable?.sha256) || !HASH.test(ref.parameterTable?.valuesSha256)) bad('parameterTable needs sha256 and valuesSha256');
  if (!Array.isArray(ref.voidValuesSha256) || !ref.voidValuesSha256.every(x => HASH.test(x))) bad('voidValuesSha256 must be a list of sha256');
  return ref;
}

/** The pinned file in `where` (a directory, or the file itself), hash checked: { path } or { problem: { code, message } }. */
export function resolvePrototype(ref, where) {
  const problem = (code, message) => ({ problem: { code, message } });
  if (!where) return problem('no-directory', 'no directory for the pinned prototype ' + ref.file + ' (pass it or set ' + DIR_ENV + ')');
  let path = resolve(where);
  if (existsSync(path) && statSync(path).isDirectory()) path = resolve(path, ref.file);
  if (!existsSync(path)) return problem('not-found', 'the pinned prototype was not found: ' + path);
  const got = sha256(readFileSync(path));
  if (got !== ref.sha256) return problem('wrong-hash', 'wrong hash: ' + path + ' is ' + got.slice(0, 12) + ', the pinned prototype v' + ref.version + ' is ' + ref.sha256.slice(0, 12));
  return { path };
}

/** The path of the pinned file; throws for any other (a snapshot left from an older reference is refused). */
export function assertApproved(path, ref = readReference()) {
  const found = resolvePrototype(ref, path);
  if (found.problem) throw new Error(found.problem.message);
  return found.path;
}

const canonical = v => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']'
  : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);

/** Hash of every value of the parameter table that is read or measured from the prototype (no notes, stamps or declared-only values). */
export function valuesDigest(table) {
  const constants = Object.fromEntries(Object.entries(table.constants).map(([id, c]) => [id, c.proto]));
  const { wall, seal, print } = table.lcdEdge;
  return sha256(canonical({ themes: table.themes, constants, tok26: table.tok26, light89: table.light89, lcdEdge: { wall, seal, print } }));
}

/** Why the table's recorded hashes do not hold against the pinned prototype; empty when they do. */
export function recordedHashProblems(table, ref) {
  const out = [], recorded = ref.parameterTable, digest = valuesDigest(table), isVoid = ref.voidValuesSha256.includes(digest);
  if (table.source.sha256 !== recorded.sha256) out.push('params.json says it was read from ' + table.source.sha256.slice(0, 12) + ', the reference records ' + recorded.sha256.slice(0, 12));
  if (table.declared.sha256 !== table.source.sha256) out.push('the declared and measured sections of params.json carry different hashes');
  if (digest !== recorded.valuesSha256) out.push('the prototype values in params.json differ from the recorded extraction (regenerate them from the pinned prototype, do not edit them)');
  if (recorded.sha256 === ref.sha256 && isVoid) out.push('params.json carries the pinned hash but its values are void (an older version, or the older look inside the pinned file)');
  if (recorded.sha256 !== ref.sha256 && !isVoid) out.push('a parameter table behind the pinned prototype may only hold the recorded values of a void version');
  return out;
}

/** The extraction tools call this after they wrote the table from the pinned file: records its hash and values in source.json. */
export function recordTable(table, file = REFERENCE_FILE) {
  const ref = readReference(file);
  if (table.source.sha256 !== ref.sha256) throw new Error('the parameter table was not read from the pinned prototype');
  ref.parameterTable = { sha256: table.source.sha256, valuesSha256: valuesDigest(table) };
  writeFileSync(file, JSON.stringify(ref, null, 1) + '\n');
}
