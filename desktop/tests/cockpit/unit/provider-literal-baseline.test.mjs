// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {git} from '../../../../scripts/merge-gates/git.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '../../../..');
const inventoryPath = join(here, 'provider-id-inventory.json');
const readerPackages = ['quota', 'speed', 'tokenacct', 'rows', 'readers', 'detect', 'localusage', 'consent', 'appserver', 'qwenusage', 'cost', 'history', 'logindex', 'connections'];
const scopes = [
  {dir: 'desktop/cockpit/src/', ext: /\.(ts|js)$/},
  {dir: 'desktop/native/', ext: /\.swift$/},
  ...readerPackages.map(name => ({dir: `cli/internal/${name}/`, ext: /\.go$/})),
];
const excludedDir = /(^|\/)([^/]*Tests?|Checks|Fixtures|fixtures|verification|generated|\.build|\.tmp|node_modules)\//;
const excludedFile = /(Tests?|\.generated|\.d)\.(swift|ts|js)$|\.test\.(ts|js)$/;
const readJSON = path => JSON.parse(readFileSync(path, 'utf8'));

// Not provider ids: Go struct tags (json:"cursor") and the pagination key "cursor" used as a map or
// query key (params["cursor"], query.Get("cursor")). A comparison such as provider == "cursor" still counts.
const structTag = /`[^`\n]*\b[A-Za-z_]\w*:"[^"\n]*"[^`\n]*`/g;
const paginationReceiver = '(?:params|query|queries|values|args|body|payload|request|req|opts|options|form|filters|q|v|[\\w.]*Query\\(\\))';
const paginationKey = new RegExp(
  `\\b${paginationReceiver}\\s*\\[\\s*["'\`]cursor["'\`]\\s*\\]|\\b${paginationReceiver}\\.(?:Get|Set|Add|Del|Has)\\(\\s*["'\`]cursor["'\`]\\s*[,)]`, 'gi');
export const stripNonProviderKeys = (source, go) => (go ? source.replace(structTag, '``') : source).replace(paginationKey, '[]');

function scan(root, ids, revision) {
  const escaped = ids.map(id => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const quoted = new RegExp(`["'](?:${escaped})["']`, 'gi');
  const goQuoted = new RegExp(`["'\`](?:${escaped})["'\`]`, 'gi');
  const list = revision ? ['ls-tree', '-r', '--name-only', revision] : ['ls-files'];
  const paths = git(root, [...list, '-z', '--', ...scopes.map(s => s.dir)]).split('\0').filter(Boolean).sort();
  const counts = {};
  for (const file of paths) {
    if (!scopes.some(s => file.startsWith(s.dir) && s.ext.test(file))) continue;
    if (excludedDir.test(file) || excludedFile.test(file)) continue;
    const source = revision ? git(root, ['show', revision + ':' + file]) : readFileSync(join(root, file), 'utf8');
    if (file.endsWith('.go') && (/(^|\/)(testdata|readertest)\//.test(file) || /(_test|\.generated)\.go$/.test(file) || /^\/\/ Code generated .* DO NOT EDIT\.$/m.test(source))) continue;
    const count = (stripNonProviderKeys(source, file.endsWith('.go')).match(file.endsWith('.go') ? goQuoted : quoted) || []).length;
    if (count) counts[file] = count;
  }
  return counts;
}

function checkoutBase(root) {
  // U11 checks out a single commit. Only the working tree can differ from HEAD there.
  if (git(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true') return 'HEAD';
  return git(root, ['merge-base', 'origin/main', 'HEAD']).trim();
}

function check(root, ids, base = checkoutBase(root)) {
  const before = scan(root, ids, base);
  const after = scan(root, ids);
  const changes = new Map();
  for (const file of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const delta = (after[file] ?? 0) - (before[file] ?? 0);
    if (!delta) continue;
    const folder = dirname(file);
    const change = changes.get(folder) ?? {delta: 0, increases: []};
    change.delta += delta;
    if (delta > 0) change.increases.push(`${file}: ${before[file] ?? 0} -> ${after[file]} provider-id literal(s)`);
    changes.set(folder, change);
  }
  const grew = [...changes.values()].filter(change => change.delta > 0).flatMap(change => change.increases);
  assert.deepEqual(grew, [], 'Provider ids must come from the provider descriptor. Remove new literals.');
}

function engineInventory() {
  return execFileSync('go', ['run', './cmd/provider-inventory'], {
    cwd: join(repo, 'cli'), encoding: 'utf8',
  });
}

if (process.argv.includes('--generate-inventory')) {
  writeFileSync(inventoryPath, engineInventory());
}

test('no new provider-id literals in cockpit, native and Go readers', () => {
  const ids = readJSON(inventoryPath);
  if (process.argv.includes('--check-inventory') || process.env.PROVIDER_LITERAL_CHECK_INVENTORY === '1') {
    assert.deepEqual(ids, JSON.parse(engineInventory()), 'Provider inventory is stale. Run this test with --generate-inventory.');
  }
  check(repo, ids, process.env.PROVIDER_LITERAL_BASE || undefined);
});

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'provider-literal-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], {cwd: root, encoding: 'utf8'}).trim();
  git('init', '-q');
  const write = (file, source) => {
    const path = join(root, file);
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, source);
    git('add', '--', file);
  };
  const commit = () => {
    git('commit', '-q', '--allow-empty', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  return {root, git, write, commit, check: (base, ids = ['zai']) => check(root, ids, base), remove: file => git('rm', '-q', '--', file)};
}

for (const file of ['desktop/native/Sources/Example.swift', ...readerPackages.map(name => `cli/internal/${name}/example.go`)]) {
  test(`reports a new provider literal on a change only to ${file}`, t => {
    const f = fixture(t);
    const base = f.commit();
    f.write(file, '"zai" "NEW-PROVIDER"');
    assert.throws(() => f.check(base, ['zai', 'new-provider']), error => error.actual.includes(file + ': 0 -> 2 provider-id literal(s)'));
  });
}

test('pagination keys and struct tags are not provider debt; a real comparison is', t => {
  const f = fixture(t);
  const file = 'cli/internal/quota/example.go';
  const base = f.commit();
  f.write(file, 'type r struct { Next string `json:"zai"` }\nx := params["cursor"]\ny := q.Get("cursor")\n');
  f.check(base, ['zai', 'cursor']);
  for (const source of ['const providers = ["cursor"]', 'providerEnabled["cursor"]', 'enabled.Get("cursor")']) {
    f.write(file, source);
    assert.throws(() => f.check(base, ['zai', 'cursor']), error => error.actual.includes(`${file}: 0 -> 1 provider-id literal(s)`), source);
  }
  f.write(file, 'type r struct { Next string `json:"zai"` }\nif provider == "cursor" {}\n');
  assert.throws(() => f.check(base, ['zai', 'cursor']), error => error.actual.includes(`${file}: 0 -> 1 provider-id literal(s)`));
});

test('a decrease passes on its own and an increase names the file', t => {
  const f = fixture(t);
  const file = 'desktop/cockpit/src/example.ts';
  f.write(file, '// "zai"\nconst id = "zai";');
  const base = f.commit();
  f.write(file, 'const id = "zai";');
  f.commit();
  f.check(base);
  f.write(file, '"zai" "zai" "zai"');
  f.commit();
  assert.throws(() => f.check(base), error => error.actual.includes(file + ': 2 -> 3 provider-id literal(s)'));
});

test('a deleted file offsets a new file only in the same folder', t => {
  const f = fixture(t);
  const old = 'cli/internal/quota/old.go';
  const next = 'cli/internal/quota/new.go';
  f.write(old, 'const id = `zai`');
  const base = f.commit();
  f.remove(old);
  f.write(next, 'const id = "zai"');
  f.commit();
  f.check(base);
  f.write(next, '"zai" "zai"');
  assert.throws(() => f.check(base), error => error.actual.includes(next + ': 0 -> 2 provider-id literal(s)'));
  f.commit();
  f.remove(next);
  const other = 'cli/internal/quota/sub/new.go';
  f.write(other, '"zai"');
  assert.throws(() => f.check(base), error => error.actual.includes(other + ': 0 -> 1 provider-id literal(s)'));
});

test('a depth-one checkout without a supplied base checks the working tree against HEAD', t => {
  const f = fixture(t);
  const file = 'desktop/cockpit/src/example.ts';
  f.write(file, '"zai"');
  const base = f.commit();
  f.commit();
  const shallow = join(f.root, 'shallow');
  f.git('clone', '-q', '--depth=1', pathToFileURL(f.root).href, shallow);
  check(shallow, ['zai']);
  writeFileSync(join(shallow, file), '"zai" "zai"');
  assert.throws(() => check(shallow, ['zai']), error => error.actual.includes(file + ': 1 -> 2 provider-id literal(s)'));
  assert.throws(() => check(shallow, ['zai'], base), /git ls-tree/);
});

test('the standalone check reports growth from an earlier commit on the branch', t => {
  const f = fixture(t);
  const base = f.commit();
  f.git('update-ref', 'refs/remotes/origin/main', base);
  const file = 'desktop/cockpit/src/example.ts';
  f.write(file, '"zai"');
  f.commit();
  f.write('unrelated.txt', 'unrelated');
  f.commit();
  assert.throws(() => f.check(), error => error.actual.includes(file + ': 0 -> 1 provider-id literal(s)'));
});

function pullRequestBaseRef() {
  const bases = readFileSync(join(repo, '.github/workflows/repo-checks.yml'), 'utf8').split(/^ {6}- /m)
    .filter(part => part.includes('provider-literal-baseline.test.mjs') || /npm test --prefix desktop\/cockpit$/m.test(part))
    .map(part => part.match(/^\s*PROVIDER_LITERAL_BASE:\s*(.+?)\s*$/m)?.[1]);
  assert.equal(bases.length, 1);
  const expression = bases[0]?.match(/^\$\{\{(.*)\}\}$/)?.[1];
  assert.ok(expression);
  return new Function('github', 'return (' + expression + ')')({event_name: 'pull_request', event: {}});
}

test('the sole provider check in repo-checks.yml uses the first parent on pull requests', () => {
  assert.equal(pullRequestBaseRef(), 'HEAD^1');
});

// The PR merge commit was built when main had two literals. origin/main has moved on since.
function staleMergeCommit(t, {mainCount, prCount = 2}) {
  const f = fixture(t);
  const file = 'cli/internal/history/history.go';
  const commit = count => {
    f.write(file, '"zai"\n'.repeat(count));
    return f.commit();
  };

  f.git('symbolic-ref', 'HEAD', 'refs/heads/main');
  const base = commit(2);
  f.git('checkout', '-q', '-b', 'pr');
  commit(prCount);
  f.git('checkout', '-q', '-b', 'merge', 'main');
  f.git('merge', '-q', '--no-ff', '-m', 'merge pr', 'pr');
  f.git('checkout', '-q', 'main');
  if (mainCount !== 2) commit(mainCount);
  f.git('update-ref', 'refs/remotes/origin/main', 'main');
  f.git('checkout', '-q', 'merge');

  const ref = pullRequestBaseRef();
  assert.equal(f.git('rev-parse', ref), base);
  assert.deepEqual(scan(f.root, ['zai'], ref), {[file]: 2});
  return {file, check: () => f.check(ref)};
}

for (const [direction, mainCount] of [['higher', 3], ['lower', 1]]) {
  test(`a stale PR merge commit passes against its first parent when main has a ${direction} count`, t => {
    const f = staleMergeCommit(t, {mainCount});
    f.check();
  });
}

for (const [main, mainCount] of [['is unchanged', 2], ['has since added the same literal', 3]]) {
  test(`a PR merge commit that adds a literal fails when main ${main}`, t => {
    const f = staleMergeCommit(t, {mainCount, prCount: 3});
    assert.throws(f.check, error => error.actual.includes(`${f.file}: 2 -> 3 provider-id literal(s)`));
  });
}
