// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,copyFileSync,globSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {cockpit, copies, messages, sync, generate, load, overview} from '../catalogue/generate.mjs';
import {checkCalls, convertCalls} from '../catalogue/calls.mjs';
import {checkLiterals, literalCount} from '../catalogue/literals.mjs';

const product = { test: (title, ...rest) => test('reads product files: ' + title, ...rest) };
const root = fileURLToPath(new URL('../../', import.meta.url));
import {swiftFindings,tableFindings} from '../check-i18n-pairs.mjs';

const dirWith=text=>{const d=mkdtempSync(join(tmpdir(),'i18n-'));mkdirSync(join(d,'S'));writeFileSync(join(d,'S/A.swift'),text);return d;};

test('a Chinese-only Swift literal is flagged, a pair or ternary is not',()=>{
 assert.equal(swiftFindings(dirWith('let a = "仅中文"\n')).length,1);
 assert.deepEqual(swiftFindings(dirWith('let a = t("Not connected", "未连接")\n')),[]);
 assert.deepEqual(swiftFindings(dirWith('let a = chinese ? "未知" : "unknown"\n')),[]);
 assert.deepEqual(swiftFindings(dirWith('let a = "仅中文" // "English in a comment"\n')).length,1);
});
test('the cockpit tables and the Swift tree have no unpaired Chinese outside the baseline',async()=>{
 assert.deepEqual(await tableFindings(),[]);
});

product.test('feedback describes automatic attachments in both languages', () => {
  const note = JSON.parse(readFileSync(join(root, messages, 'settings/settings.feedbackNote.json'), 'utf8'));
  assert.match(note.en, /No file is attached automatically\.$/);
  assert.match(note['zh-CN'], /不会自动附上文件。$/);
});

product.test('Go, Swift and TE literal counts can only decrease', () => {
  assert.deepEqual(checkLiterals(), []);
});

test('the literal guard counts text in pairs, templates and interpolations, ignoring comments', () => {
  assert.equal(literalCount('import ( "fmt" )\nvar x = "Ready"', 'Go'), 1);
  assert.equal(literalCount('Text{EN: "New", ZH: "新"} // "comment"', 'Go'), 2);
  assert.equal(literalCount('Text("Ready") /* "comment" */', 'Swift'), 1);
  assert.equal(literalCount(String.raw`Text("Status: \(ok ? "On" : "Off")")`, 'Swift'), 3);
  assert.equal(literalCount('label.textContent = \x60Ready: \x24{ok ? "On" : "Off"}\x60', 'TE'), 3);
  assert.equal(literalCount('import x from "./x.js"; const re = /["\x27]/; title = "New"', 'TE'), 1);
});

test('protocol comparisons and RPC names do not consume the allowance for visible text', () => {
  assert.equal(literalCount('e.Step == "initialize" || e.Step == "getUsage"', 'Go'), 0);
  assert.equal(literalCount('case "getUsage": rpc("initialize")', 'Go'), 0);
  assert.equal(literalCount('let method = "initialize"; if step == "getUsage" {}', 'Swift'), 0);
  assert.equal(literalCount('send({method: "getUsage", action: "initialize"})', 'TE'), 0);
  assert.equal(literalCount('Text{EN: "initialize", ZH: "启动"}', 'Go'), 2);
  assert.equal(literalCount('Text("initialize")', 'Swift'), 1);
  assert.equal(literalCount('label.textContent = "initialize"', 'TE'), 1);
  assert.equal(literalCount('node.setAttribute("aria-label", "ready")', 'TE'), 1);
  assert.equal(literalCount('node.setAttribute("role", "button")', 'TE'), 0);
});

test('short display labels count even when they look like identifiers or wrap to another line', () => {
  assert.equal(literalCount('let title = english\n ? "ready"\n : "就绪"', 'Swift'), 2);
  assert.equal(literalCount('Button("ok").accessibilityHint("retry").help("open")', 'Swift'), 3);
  assert.equal(literalCount('node.append(document.createTextNode(\n  "ready"))', 'TE'), 1);
  assert.equal(literalCount('node.insertAdjacentText("beforeend", "open")', 'TE'), 1);
  assert.equal(literalCount('node.insertAdjacentText("beforeend", label)', 'TE'), 0);
  assert.equal(literalCount('Text{EN:\n "ready", ZH: "就绪"}', 'Go'), 2);
});

test('the Git base allows moves and reductions but rejects growth in each area independently', t => {
  const dir = mkdtempSync(join(tmpdir(), 'literal-check-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', args, {cwd: dir, encoding: 'utf8', stdio: 'pipe'}).trim();
  const put = (path, text) => {
    const file = join(dir, path);
    mkdirSync(dirname(file), {recursive: true});
    writeFileSync(file, text);
  };
  const commit = message => {
    git('add', '-A');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', message);
  };
  git('init', '-q');
  put('desktop/native/A.swift', 'Text("Ready")\nText("Waiting")');
  put('cli/internal/rows/input.go', 'var x = Text{EN: "Ready", ZH: "就绪"}');
  const reader = 'clients/swift/ModelPlanWire/Sources/ModelPlanWire/Catalogue.swift';
  put(reader, '// SPDX-License-Identifier: MIT\n// Generated by scripts/catalogue/generate.mjs. DO NOT EDIT.\nText("Old display text")');
  commit('base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const base = git('rev-parse', 'HEAD');

  put('desktop/native/A.swift', '');
  put('desktop/native/B.swift', 'Text("Ready")\nText("Waiting")');
  put('cli/internal/rows/input.go', 'var x = e.Step == "initialize" || e.Step == "getUsage"');
  put(reader, 'enum WireCatalogue {}');
  put('desktop/native/Tests/A.swift', 'Text("Fixture")');
  commit('move and reduce');
  assert.deepEqual(checkLiterals(dir, null), []);

  put('desktop/native/B.swift', 'Text("Ready")\nText("Waiting")\nText("New")');
  put('desktop/cockpit/src/strings/te/new.ts', 'export const words = { ready: "ready" };');
  commit('grow two areas');
  const findings = checkLiterals(dir, null);
  assert.equal(findings.length, 2);
  assert.match(findings[0], /^Swift: 1 new visible literal/);
  assert.match(findings[1], /^TE: 1 new visible literal/);
  assert.deepEqual(checkLiterals(dir, {merge_group: {base_sha: base}}), findings);
  assert.deepEqual(checkLiterals(dir, {pull_request: {base: {sha: base}}}), findings);

  const previous = git('rev-parse', 'HEAD');
  put('cli/internal/surfaces/input.go', 'var x = Text{EN: "Retry", ZH: "重试"}');
  commit('new Go text');
  const go = checkLiterals(dir, {merge_group: {base_sha: previous}});
  assert.equal(go.length, 1);
  assert.match(go[0], /^Go: 2 new visible literals/);
  assert.deepEqual(checkLiterals(dir, {pull_request: {base: {sha: base}}}), go);
  assert.deepEqual(checkLiterals(dir, null), findings);
});

product.test('the Swift resources match each message', () => {
  sync(root, true);
});

test('literal keys and exact parameter names are required in each language', t => {
  const {dir} = fixture(t);
  const tables = load(dir);
  const valid = [
    ['a.swift', 'WireCatalogue.sentence("report", locale: lang, params: ["name": title, "count": n])'],
    ['a.swift', 'WireCatalogue.sentence("status", locale: locale)'],
    ['b.ts', 'sentence(locale, "report", {count, name: label(x, y)})'],
    ['c.go', 'catalogue.Message{Params: map[string]any{"count": n, "name": label}, Key: "report"}'],
  ];
  assert.deepEqual(checkCalls(valid, tables), []);
  for (const [file, source] of [
    ['a.swift', 'WireCatalogue.sentence("missing", locale: locale)'],
    ['b.ts', 'sentence(locale, "missing")'],
    ['c.go', 'catalogue.Message{Params: map[string]any{}, Key: "missing"}'],
    ['a.swift', 'WireCatalogue.sentence(key, locale: locale)'],
    ['b.ts', 'sentence(locale, key)'],
    ['c.go', 'catalogue.Message{Key: key}'],
    ['a.swift', 'WireCatalogue.sentence("status", locale: locale, params: ["other": x])'],
    ['b.ts', 'sentence(locale, "report", {count})'],
    ['c.go', 'catalogue.Message{Params: map[string]any{"count": n, "wrong": x}, Key: "report"}'],
    ['c.go', 'catalogue.Message{Key: "status", Params: variables}'],
    ['a.swift', 'let fn = WireCatalogue.status'],
    ['b.ts', 'sentence(locale, "status" + suffix)'],
  ]) assert.equal(checkCalls([[file, source]], tables).length, 1, source);
});

test('legacy callers become literal calls or fail at their source line', t => {
  const {dir} = fixture(t);
  const tables = load(dir);
  assert.equal(convertCalls('a.swift', 'SettingsText(catalogue: WireCatalogue.status)', tables),
    'SettingsText(catalogue: { WireCatalogue.sentence("status", locale: $0)! })');
  assert.equal(convertCalls('a.go', 'catalogue.Report(count, name(x, y))', tables),
    'catalogue.Message{Key: "report", Params: map[string]any{"count": count, "name": name(x, y)}}');
  assert.throws(() => convertCalls('a.swift', '\nlet f = WireCatalogue.unknown', tables), /a.swift:2/);
});

/** The places in product source that write out a sentence of the catalogue in two of its languages. */
function ownCopies(files, tables) {
  const found = [];
  const keys = [...tables.get('en').keys()];
  const words = keys.map(key => [key, [...tables.values()].map(table => table.get(key).tokens).filter(tokens => tokens.length === 1)
    .map(([text]) => text).filter(text => typeof text === 'string')]);
  for (const [path, source] of files) {
    const lines = source.split('\n');
    for (const [key, [first, ...others]] of words) lines.forEach((line, i) => {
      const near = lines.slice(Math.max(0, i - 2), i + 3).join('\n');
      const quotes = (text, inside) => ['"', "'", '`'].some(mark => inside.includes(mark + text + mark));
      if (first && quotes(first, line) && others.some(text => quotes(text, near))) found.push(path + ':' + (i + 1) + ' ' + key);
    });
  }
  return found;
}

test('a surface with its own copy of a catalogue sentence is found, in Go, Swift and TypeScript', t => {
  const {dir} = fixture(t);
  const copies = [
    ['a.go', 'CodeReady: {EN: "Ready", ZH: "就绪"},'],
    ['b.swift', 'return english\n ? "Ready"\n : "就绪"'],
    ['c.ts', "const words = { en: 'Ready', 'zh-CN': '就绪' };"],
  ];
  const clean = [['d.swift', 'Text("Ready for it", "就绪了")'], ['e.go', 'log("Ready")'], ['f.ts', "status(locale) // '就绪'"]];
  assert.deepEqual(ownCopies([...copies, ...clean], load(dir)), ['a.go:1 status', 'b.swift:2 status', 'c.ts:1 status']);
});

product.test('no surface keeps its own language pair of a sentence that moved to the catalogue', () => {
  const paths = globSync(['cli/**/*.go', 'clients/**/*.swift', 'desktop/native/**/*.swift', 'desktop/cockpit/{src,shared,generated}/**/*.{ts,js}',
    'schema/app-cli/display-messages.json'], {cwd: root, exclude: name => ['node_modules', '.build', 'Tests'].includes(name)})
    .filter(path => !/_test\.go$|Tests?\.swift$/.test(path) && path !== cockpit);
  assert.ok(paths.length > 500);
  const files = paths.map(path => [path, readFileSync(join(root, path), 'utf8')]);
  const tables = load();
  assert.deepEqual(ownCopies(files, tables), []);
  assert.deepEqual(checkCalls(files.filter(([path]) => !path.endsWith('/Catalogue.swift')), tables), []);
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'catalogue-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const put = (name, data) => writeFileSync(join(dir, name + '.json'), JSON.stringify(data));
  put('status', {en: 'Ready', 'zh-CN': '就绪'});
  put('report', {en: '{name}: {count, plural, one {# item} other {# items}}', 'zh-CN': '{count, plural, other {# 项}}：{name}'});
  return {dir, put};
}

test('missing, stale and orphaned files fail the resource check', t => {
  const {dir: base} = fixture(t);
  const source = join(base, messages, 'page', 'nested');
  mkdirSync(source, {recursive: true});
  copyFileSync(join(base, 'status.json'), join(source, 'status.json'));
  sync(base);
  const copy = join(base, copies, 'page/nested/status.json');
  assert.match(overview(join(base, messages)), /page\/nested\tstatus\tReady\t就绪/);
  const other = join(base, messages, 'other');
  mkdirSync(other);
  copyFileSync(copy, join(other, 'status.json'));
  assert.throws(() => sync(base, true), /Duplicate key status/);
  rmSync(join(other, 'status.json'));
  writeFileSync(copy, '{}');
  assert.throws(() => sync(base, true), /Stale/);
  sync(base);
  copyFileSync(copy, join(base, copies, 'extra.json'));
  assert.throws(() => sync(base, true), /Orphan/);
  rmSync(copy);
  rmSync(join(base, copies, 'extra.json'));
  assert.throws(() => sync(base, true), /ENOENT/);
});

test('a retained legacy table fails the check and names the conversion', t => {
  const {dir: base} = fixture(t);
  const source = join(base, messages, 'page');
  mkdirSync(source, {recursive: true});
  copyFileSync(join(base, 'status.json'), join(source, 'status.json'));
  sync(base);
  sync(base, true);
  const tables = ['en.json', 'zh-CN.json'].map(name => join(base, 'scripts/catalogue', name));
  mkdirSync(dirname(tables[0]), {recursive: true});
  for (const kept of [[tables[0]], [tables[1]], tables]) {
    for (const path of kept) writeFileSync(path, '{}');
    assert.throws(() => sync(base, true), /split\.mjs/);
    for (const path of kept) rmSync(path);
  }
  sync(base, true);
});

test('each message must supply every locale and matching typed parameters', t => {
  const {dir, put} = fixture(t);
  const en = '{name}: {count, plural, one {# item} other {# items}}';
  for (const [pair, error] of [
    [{en}, /missing zh-CN/],
    [{en, 'zh-CN': en, extra: 'Extra'}, /unknown locale extra/],
    ...[
      ['{count, number} {name}', /parameters differ/],
      ['{count, plural, other {#}}', /parameters differ/],
      ['{count, plural, one {#}} {name}', /invalid message/],
      ['{count, plural, one {#} other {# for {name}}}', /missing parameter name in one/],
      ['  ', /empty message/],
    ].map(([zh, error]) => [{en, 'zh-CN': zh}, error]),
  ]) {
    put('report', pair);
    assert.throws(() => load(dir), error);
  }
  writeFileSync(join(dir, 'report.json'), '{"en":"OK","en":"OK"}');
  assert.throws(() => load(dir), /duplicate key/);
});

test('a plural branch keeps the space after its brace', async t => {
  const {dir, put} = fixture(t);
  put('done', {en: 'Processed{count, plural, one { # item} other { # items }}now',
    'zh-CN': '已处理{count, plural, other { # 项}}'});
  const api = await compiled(dir, generate(load(dir)));
  assert.equal(api.done('en', {count: 1}), 'Processed 1 itemnow');
  assert.equal(api.done('en', {count: 2}), 'Processed 2 items now');
  assert.equal(api.done('zh-CN', {count: 2}), '已处理 2 项');
});

test('a key may name its area with a dot, but not the function of another key', t => {
  const {dir, put} = fixture(t);
  const pair = {en: 'Ready', 'zh-CN': '就绪'};
  put('summary.ready', pair);
  assert.deepEqual(Object.keys(generate(load(dir))), [cockpit]);
  for (const name of ['summaryReady', 'summary.', 'summary.Ready']) {
    put(name, pair);
    assert.throws(() => load(dir), /Invalid key/);
    rmSync(join(dir, name + '.json'));
  }
});

async function compiled(dir, files) {
  for (const name of ['generated', 'src']) mkdirSync(join(dir, name));
  copyFileSync(join(root, 'desktop/cockpit/src/catalogue-format.ts'), join(dir, 'src/catalogue-format.ts'));
  // Node runs the TypeScript source here, so the import names the file that tsc would compile.
  writeFileSync(join(dir, 'generated/catalogue.ts'), files[cockpit].replace('catalogue-format.js', 'catalogue-format.ts'));
  return import(pathToFileURL(join(dir, 'generated/catalogue.ts')));
}

test('a third locale supports exact, base and English fallback', async t => {
  const {dir, put} = fixture(t);
  const detail = '{amount, number} / {day, date} / {elapsed, duration}';
  const greeting = 'Hello {name}';
  const locales = dir + '-locales';
  mkdirSync(locales);
  t.after(() => rmSync(locales, {recursive: true, force: true}));
  writeFileSync(join(locales, 'locales.json'), JSON.stringify(['en', 'zh-CN', 'qaa']));
  put('status', {en: 'Ready', 'zh-CN': '就绪', qaa: 'Zor'});
  put('report', {en: '{name}: {count, plural, one {# item} other {# items}}',
    'zh-CN': '{count, plural, other {# 项}}：{name}', qaa: '{name}: {count, plural, other {# zun}}'});
  put('detail', {en: detail, 'zh-CN': detail, qaa: detail});
  put('greeting', {en: greeting, 'zh-CN': greeting, qaa: '{name}, zo'});
  const files = generate(load(dir, locales));
  const api = await compiled(dir, files);
  assert.throws(() => api.report('en', {count: 1}), /Invalid catalogue parameter/);
  assert.equal(api.status('zh-cn'), '就绪');
  assert.equal(api.status('qaa'), 'Zor');
  assert.equal(api.status('qaa-AT'), 'Zor');
  assert.equal(api.status('fr-CA'), 'Ready');
  assert.equal(api.status('invalid_tag'), 'Ready');
  assert.equal(api.report('en', {name: 'A', count: 1}), 'A: 1 item');
  assert.equal(api.report('en', {name: 'A', count: 2}), 'A: 2 items');
  assert.equal(api.report('qaa-AT', {name: 'A', count: 2}), 'A: 2 zun');
  assert.equal(api.sentence('qaa-AT', 'status'), 'Zor');
  assert.equal(api.sentence('en', 'newer.key'), undefined);
  assert.equal(api.sentence('en', 'greeting'), undefined, 'a missing parameter');
  assert.equal(api.sentence('en', 'greeting', {name: '{name}'}), 'Hello {name}');
  const values = {amount: 1234.5, day: 0, elapsed: 90};
  for (const locale of ['en', 'zh-CN']) {
    const expected = [
      new Intl.NumberFormat(locale).format(values.amount),
      new Intl.DateTimeFormat(locale).format(values.day),
      new Intl.DurationFormat(locale).format({minutes: 1, seconds: 30}),
    ];
    assert.equal(api.detail(locale, values), expected.join(' / '));
  }
  const go = join(dir, 'generated');
  copyFileSync(join(root, 'cli/internal/catalogue/catalogue.go'), join(go, 'catalogue.go'));
  mkdirSync(join(go, 'i18n/messages/area/nested'), {recursive: true});
  for (const name of ['status', 'report', 'detail', 'greeting']) {
    copyFileSync(join(dir, name + '.json'), join(go, 'i18n/messages/area/nested', name + '.json'));
  }
  writeFileSync(join(go, 'catalogue_test.go'), [
    'package catalogue',
    'import "testing"',
    'func TestMessage(t *testing.T) {',
    '  m := Message{Key: "report", Params: map[string]any{"count": int64(2), "name": "A"}}',
    '  if m.Key != "report" || m.Params["count"] != int64(2) || m.Params["name"] != "A" { t.Fatal(m) }',
    '  if text, ok := m.Text("en"); ok || text != "" { t.Fatal("a plural is not formatted here", text) }',
    '  for locale, want := range map[string]string{"zh-cn": "就绪", "qaa": "Zor", "qaa-AT": "Zor", "fr-CA": "Ready", "invalid_tag": "Ready", "": "Ready"} {',
    '    if text, ok := (Message{Key: "status"}).Text(locale); !ok || text != want { t.Fatal(locale, text) }',
    '  }',
    '  if text, ok := (Message{Key: "greeting", Params: map[string]any{"name": "{name}"}}).Text("qaa-AT"); !ok || text != "{name}, zo" { t.Fatal(text) }',
    '  if text, ok := (Message{Key: "greeting"}).Text("en"); ok || text != "" { t.Fatal("missing parameter", text) }',
    '  if text, ok := (Message{Key: "newer.key"}).Text("en"); ok || text != "" { t.Fatal("unknown key", text) }',
    '}',
  ].join('\n'));
  execFileSync('go', ['test', 'catalogue.go', 'catalogue_test.go'], {cwd: go});
});

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'catalogue-merge-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const run = (cmd, ...args) => execFileSync(cmd, args, {cwd: dir, encoding: 'utf8', stdio: 'pipe'}).trim();
  const git = (...args) => run('git', ...args);
  const put = (path, contents) => {
    const dest = join(dir, path);
    mkdirSync(dirname(dest), {recursive: true});
    writeFileSync(dest, JSON.stringify(contents));
  };
  const commit = title => {
    git('add', '-A');
    git('commit', '-qm', title);
  };
  git('init', '-q');
  writeFileSync(join(dir, '.gitignore'), cockpit + '\n');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  mkdirSync(join(dir, 'scripts/catalogue'), {recursive: true});
  for (const file of ['generate.mjs', 'split.mjs', 'calls.mjs', 'locales.json']) {
    copyFileSync(join(root, 'scripts/catalogue', file), join(dir, 'scripts/catalogue', file));
  }
  return {dir, git, put, commit, split: () => run(process.execPath, 'scripts/catalogue/split.mjs')};
}

test('eight branches add a message each and merge without shared generated files', t => {
  const {dir, git, put, commit, split} = scratch(t);
  put(join(messages, 'page/page.initial.json'), {en: 'Initial', 'zh-CN': '初始'});
  split();
  commit('base');
  git('branch', 'queue');
  const base = git('rev-parse', 'HEAD');
  for (let i = 0; i < 8; i++) {
    const branch = 'text' + i;
    git('checkout', '-qb', branch, base);
    put(join(messages, 'page/page.text' + i + '.json'), {en: 'Text ' + i, 'zh-CN': '文字 ' + i});
    split();
    commit(branch);
    assert.equal(git('diff', '--name-only', base, 'HEAD').split('\n').length, 2);
    git('checkout', '-q', 'queue');
    git('merge', '--no-ff', '-qm', 'merge ' + branch, branch);
    sync(dir, true);
  }
  assert.equal(load(join(dir, messages)).get('en').size, 9);
});

test('a modify/delete merge carries branch deletions and additions and refuses divergent edits', t => {
  const {dir, git, put, commit, split} = scratch(t);
  const legacy = (en, zh) => {
    put('scripts/catalogue/en.json', en);
    put('scripts/catalogue/zh-CN.json', zh);
  };
  legacy({'page.old': 'Old', 'page.keep': 'Keep'}, {'page.old': '旧', 'page.keep': '保留'});
  commit('base');
  git('branch', 'legacy');
  split();
  git('rm', 'scripts/catalogue/en.json', 'scripts/catalogue/zh-CN.json');
  commit('migration');
  git('branch', 'migration');
  git('checkout', '-q', 'legacy');
  legacy({'page.new': 'New', 'page.keep': 'Keep'}, {'page.new': '新', 'page.keep': '保留'});
  commit('replace one message');
  git('branch', 'unconverted');
  assert.throws(() => git('merge', '--no-commit', 'migration'));
  assert.match(git('ls-files', '-u'), /scripts\/catalogue\/en.json/);
  split();
  assert.equal(git('ls-files', '-u'), '');
  assert.equal(git('diff', '--name-only'), '');
  assert.match(git('diff', '--cached', '--name-only'), /messages\/page\/page.new.json/);
  assert.deepEqual([...load(join(dir, messages)).get('en').keys()], ['page.keep', 'page.new']);
  sync(dir, true);
  commit('converted');
  git('checkout', '-qb', 'divergent', 'migration');
  put(join(messages, 'page/page.old.json'), {en: 'Changed', 'zh-CN': '变更'});
  split();
  commit('edit the removed key');
  assert.throws(() => git('merge', '--no-commit', 'unconverted'));
  assert.throws(split, /Conflicting text for page.old/);
});
