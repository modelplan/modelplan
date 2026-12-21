// SPDX-License-Identifier: MIT
// Provider literals are frozen per file. The original surface baseline and the
// additional debt captured when coverage expanded may only shrink.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join, relative} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '../../../..');
const inventoryPath = join(here, 'provider-id-inventory.json');
const baselinePath = join(here, 'provider-literal-baseline.json');
const expandedPath = join(here, 'provider-literal-expanded-baseline.json');
const readerPackages = ['quota', 'speed', 'tokenacct', 'rows', 'readers', 'detect', 'localusage', 'consent', 'appserver', 'qwenusage', 'cost', 'history', 'logindex', 'connections'];
const scopes = [
  {dir: 'desktop/cockpit/src/', ext: /\.(ts|js)$/},
  {dir: 'desktop/native/', ext: /\.swift$/},
  ...readerPackages.map(name => ({dir: `cli/internal/${name}/`, ext: /\.go$/})),
];
const excludedDir = /(^|\/)([^/]*Tests?|Checks|Fixtures|fixtures|verification|generated|\.build|\.tmp|node_modules)\//;
const excludedFile = /(Tests?|\.generated|\.d)\.(swift|ts|js)$|\.test\.(ts|js)$/;
const readJSON = path => JSON.parse(readFileSync(path, 'utf8'));
const writeJSON = (path, value) => writeFileSync(path, JSON.stringify(value, null, 1) + '\n');

// Not provider ids: Go struct tags (json:"cursor") and the pagination key "cursor" used as a map or
// query key (params["cursor"], query.Get("cursor")). A comparison such as provider == "cursor" still counts.
const structTag = /`[^`\n]*\b[A-Za-z_]\w*:"[^"\n]*"[^`\n]*`/g;
const paginationReceiver = '(?:params|query|queries|values|args|body|payload|request|req|opts|options|form|filters|q|v|[\\w.]*Query\\(\\))';
const paginationKey = new RegExp(
  `\\b${paginationReceiver}\\s*\\[\\s*["'\`]cursor["'\`]\\s*\\]|\\b${paginationReceiver}\\.(?:Get|Set|Add|Del|Has)\\(\\s*["'\`]cursor["'\`]\\s*[,)]`, 'gi');
export const stripNonProviderKeys = (source, go) => (go ? source.replace(structTag, '``') : source).replace(paginationKey, '[]');

function scan(root, ids) {
  const escaped = ids.map(id => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const quoted = new RegExp(`["'](?:${escaped})["']`, 'gi');
  const goQuoted = new RegExp(`["'\`](?:${escaped})["'\`]`, 'gi');
  const paths = execFileSync('git', ['ls-files', '-z', '--', ...scopes.map(s => s.dir)], {
    cwd: root, encoding: 'utf8', maxBuffer: 1 << 26,
  }).split('\0').filter(Boolean).sort();
  const counts = {};
  for (const file of paths) {
    if (!scopes.some(s => file.startsWith(s.dir) && s.ext.test(file))) continue;
    if (excludedDir.test(file) || excludedFile.test(file)) continue;
    const source = readFileSync(join(root, file), 'utf8');
    if (file.endsWith('.go') && (/(^|\/)(testdata|readertest)\//.test(file) || /(_test|\.generated)\.go$/.test(file) || /^\/\/ Code generated .* DO NOT EDIT\.$/m.test(source))) continue;
    const count = (stripNonProviderKeys(source, file.endsWith('.go')).match(file.endsWith('.go') ? goQuoted : quoted) || []).length;
    if (count) counts[file] = count;
  }
  return counts;
}

// The allowances at the base revision, or null while the base has no baseline (this lint's introduction).
function baseAllowances(root, ref = process.env.PROVIDER_LITERAL_BASE || 'origin/main') {
  const show = path => {
    try {
      return JSON.parse(execFileSync('git', ['show', `${ref}:${path}`], {cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']}));
    } catch { return null; }
  };
  const original = show(relative(repo, baselinePath));
  const additional = show(relative(repo, expandedPath));
  return original && additional ? {original, additional} : null;
}

function check(root, ids, originalPath, additionalPath, update = false, base = null) {
  const original = readJSON(originalPath);
  const additional = readJSON(additionalPath);
  const now = scan(root, ids);
  const grew = [];
  const shrunk = [];
  const raised = [];
  for (const file of new Set([...Object.keys(now), ...Object.keys(original), ...Object.keys(additional)])) {
    const count = now[file] ?? 0;
    const was = (original[file] ?? 0) + (additional[file] ?? 0);
    if (count > was) grew.push(`${file}: ${count} provider-id literal(s), baseline ${was}`);
    if (count < was) shrunk.push(file);
    const allowed = base ? (base.original[file] ?? 0) + (base.additional[file] ?? 0) : null;
    if (allowed !== null && was > allowed) raised.push(`${file}: allowance ${was}, base ${allowed}`);
  }
  assert.deepEqual(raised, [], 'A file\'s literal allowance may not rise above the base revision; remove the literal instead of raising the baseline.');
  assert.deepEqual(grew, [], 'Provider ids must come from the provider descriptor. Remove new literals.');
  if (update && shrunk.length) {
    for (const file of shrunk) {
      const count = now[file] ?? 0;
      const retained = Math.min(count, original[file] ?? 0);
      if (retained) original[file] = retained;
      else delete original[file];
      if (count > retained) additional[file] = count - retained;
      else delete additional[file];
    }
    writeJSON(originalPath, original);
    writeJSON(additionalPath, additional);
    return;
  }
  assert.deepEqual(shrunk, [], 'Counts went down: record it with `node desktop/tests/cockpit/unit/provider-literal-baseline.test.mjs --update`');
}

function engineInventory() {
  return execFileSync('go', ['run', './cmd/provider-inventory'], {
    cwd: join(repo, 'cli'), encoding: 'utf8',
  });
}

if (process.argv.includes('--generate-inventory')) {
  writeFileSync(inventoryPath, engineInventory());
}

test('no new provider-id literals in cockpit, native and Go readers (shrink-only baseline)', () => {
  const ids = readJSON(inventoryPath);
  const liveIds = process.argv.includes('--check-inventory') ? JSON.parse(engineInventory()) : ids;
  check(repo, liveIds, baselinePath, expandedPath, process.argv.includes('--update'), baseAllowances(repo));
  assert.deepEqual(ids, liveIds, 'Provider inventory is stale. Run this test with --generate-inventory.');
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'provider-literal-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  execFileSync('git', ['init', '-q'], {cwd: root});
  const original = join(root, 'baseline.json');
  const additional = join(root, 'expanded.json');
  writeJSON(original, {});
  writeJSON(additional, {});
  const write = (file, source) => {
    const path = join(root, file);
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, source);
    execFileSync('git', ['add', '--', file], {cwd: root});
  };
  return {original, additional, write, checkIds: ids => check(root, ids, original, additional),
    checkBase: base => check(root, ['zai', 'new-provider'], original, additional, false, base), check: (update = false) => check(root, ['zai', 'new-provider'], original, additional, update)};
}

for (const file of ['desktop/native/Sources/Example.swift', ...readerPackages.map(name => `cli/internal/${name}/example.go`)]) {
  test(`reports a new provider literal on a change only to ${file}`, t => {
    const f = fixture(t);
    f.write(file, '"zai" "NEW-PROVIDER"');
    assert.throws(() => f.check(), error => error.actual.includes(`${file}: 2 provider-id literal(s), baseline 0`));
    assert.throws(() => f.check(true));
    assert.deepEqual(readJSON(f.original), {});
    assert.deepEqual(readJSON(f.additional), {});
  });
}

test('pagination keys and struct tags are not provider debt; a real comparison is', t => {
  const f = fixture(t);
  const file = 'cli/internal/quota/example.go';
  f.write(file, 'type r struct { Next string `json:"zai"` }\nx := params["cursor"]\ny := q.Get("cursor")\n');
  f.checkIds(['zai', 'cursor']);
  for (const source of ['const providers = ["cursor"]', 'providerEnabled["cursor"]', 'enabled.Get("cursor")']) {
    f.write(file, source);
    assert.throws(() => f.checkIds(['zai', 'cursor']), error => error.actual.includes(`${file}: 1 provider-id literal(s), baseline 0`), source);
  }
  f.write(file, 'type r struct { Next string `json:"zai"` }\nx := params["cursor"]\ny := q.Get("cursor")\n');
  f.write(file, 'type r struct { Next string `json:"zai"` }\nif provider == "cursor" {}\n');
  assert.throws(() => f.checkIds(['zai', 'cursor']), error => error.actual.includes(`${file}: 1 provider-id literal(s), baseline 0`));
});

test('raising a baseline allowance above the base revision is rejected', t => {
  const f = fixture(t);
  const go = 'cli/internal/quota/example.go';
  f.write(go, '"zai"');
  writeJSON(f.original, {[go]: 1});
  f.check();
  assert.throws(() => f.checkBase({original: {}, additional: {}}), error => error.actual.includes(`${go}: allowance 1, base 0`));
  f.checkBase({original: {[go]: 1}, additional: {}});
  f.checkBase({original: {[go]: 2}, additional: {}});
});

test('only --update lowers counts; growth prevents all baseline changes', t => {
  const f = fixture(t);
  const swift = 'desktop/native/Sources/Example.swift';
  const go = 'cli/internal/quota/example.go';
  writeJSON(f.original, {[swift]: 2});
  writeJSON(f.additional, {[go]: 2});
  f.write(swift, '"zai"');
  f.write(go, '"zai" "zai" "zai"');
  assert.throws(() => f.check(true));
  assert.deepEqual(readJSON(f.original), {[swift]: 2});
  assert.deepEqual(readJSON(f.additional), {[go]: 2});
  f.write(go, '`zai`');
  assert.throws(() => f.check());
  assert.deepEqual(readJSON(f.original), {[swift]: 2});
  assert.deepEqual(readJSON(f.additional), {[go]: 2});
  f.check(true);
  assert.deepEqual(readJSON(f.original), {[swift]: 1});
  assert.deepEqual(readJSON(f.additional), {[go]: 1});
  f.check();
});
