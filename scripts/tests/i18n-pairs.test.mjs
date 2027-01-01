// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,copyFileSync,globSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {cockpit, copies, messages, sync, generate, load, identifier} from '../catalogue/generate.mjs';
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
  commit('base');
  git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const base = git('rev-parse', 'HEAD');

  put('desktop/native/A.swift', '');
  put('desktop/native/B.swift', 'Text("Ready")\nText("Waiting")');
  put('cli/internal/rows/input.go', 'var x = e.Step == "initialize" || e.Step == "getUsage"');
  put('clients/swift/ModelPlanWire/Sources/ModelPlanWire/CatalogueCalls/status.swift', 'Text("Generated")');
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

product.test('native callers and the Swift resources match each message', () => {
  sync(root, true);
});

function missingKeys(files, tables) {
  const keys = [...tables.get('en').keys()];
  const names = keys.map(identifier);
  const found = [];
  for (const [path, source] of files) {
    for (const [, literal, go] of source.matchAll(/\b(?:WireCatalogue\.sentence|sentence)\(\s*["']([\w.]+)["']|(?:catalogue\.Message|Message)\s*\{\s*Key:\s*"([\w.]+)"/g)) {
      const key = literal ?? go;
      if (!keys.includes(key)) found.push(path + ': ' + key);
    }
    for (const [, name] of source.matchAll(/\bWireCatalogue\.(\w+)/g)) {
      if (name !== 'sentence' && !names.includes(name)) found.push(path + ': ' + name);
    }
  }
  return found;
}

test('a reference to a missing key fails even if the runtime can fall back', t => {
  const {dir} = fixture(t);
  assert.deepEqual(missingKeys([['a.swift', 'WireCatalogue.sentence("missing", locale: locale)']], load(dir)), ['a.swift: missing']);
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
    .filter(path => !/_test\.go$|Tests?\.swift$/.test(path) && path !== cockpit && !path.includes('/CatalogueCalls/'));
  assert.ok(paths.length > 500);
  const files = paths.map(path => [path, readFileSync(join(root, path), 'utf8')]);
  const tables = load();
  assert.deepEqual(ownCopies(files, tables), []);
  assert.deepEqual(missingKeys(files.filter(([path]) => !path.endsWith('/Catalogue.swift')), tables), []);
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
  const source = join(base, messages);
  mkdirSync(source, {recursive: true});
  copyFileSync(join(base, 'status.json'), join(source, 'status.json'));
  sync(base);
  const copy = join(base, copies, 'status.json');
  writeFileSync(copy, '{}');
  assert.throws(() => sync(base, true), /Stale/);
  sync(base);
  copyFileSync(copy, join(base, copies, 'extra.json'));
  assert.throws(() => sync(base, true), /Orphan/);
  rmSync(copy);
  rmSync(join(base, copies, 'extra.json'));
  assert.throws(() => sync(base, true), /ENOENT/);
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
  assert.match(generate(load(dir))['cli/internal/catalogue/summary.ready.generated.go'], /func SummaryReady\(\) Message/);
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
  mkdirSync(join(go, 'i18n/messages'), {recursive: true});
  for (const name of ['status', 'report', 'detail', 'greeting']) {
    copyFileSync(join(dir, name + '.json'), join(go, 'i18n/messages', name + '.json'));
    writeFileSync(join(go, name + '.go'), files['cli/internal/catalogue/' + name + '.generated.go']);
  }
  writeFileSync(join(go, 'catalogue_test.go'), [
    'package catalogue',
    'import "testing"',
    'func TestMessage(t *testing.T) {',
    '  m := Report(2, "A")',
    '  if m.Key != "report" || m.Params["count"] != int64(2) || m.Params["name"] != "A" { t.Fatal(m) }',
    '  if text, ok := m.Text("en"); ok || text != "" { t.Fatal("a plural is not formatted here", text) }',
    '  for locale, want := range map[string]string{"zh-cn": "就绪", "qaa": "Zor", "qaa-AT": "Zor", "fr-CA": "Ready", "invalid_tag": "Ready", "": "Ready"} {',
    '    if text, ok := Status().Text(locale); !ok || text != want { t.Fatal(locale, text) }',
    '  }',
    '  if text, ok := Greeting("{name}").Text("qaa-AT"); !ok || text != "{name}, zo" { t.Fatal(text) }',
    '  if text, ok := (Message{Key: "greeting"}).Text("en"); ok || text != "" { t.Fatal("missing parameter", text) }',
    '  if text, ok := (Message{Key: "newer.key"}).Text("en"); ok || text != "" { t.Fatal("unknown key", text) }',
    '}',
  ].join('\n'));
  execFileSync('go', ['test', 'catalogue.go', 'status.go', 'report.go', 'greeting.go', 'detail.go', 'catalogue_test.go'], {cwd: go});
});
