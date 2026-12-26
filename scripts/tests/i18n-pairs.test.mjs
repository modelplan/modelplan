// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {pathToFileURL, fileURLToPath} from 'node:url';
import {generate, load} from '../catalogue/generate.mjs';
import {checkLiterals, differences, literalCount} from '../catalogue/literals.mjs';

const product = { test: (title, ...rest) => test('reads product files: ' + title, ...rest) };
const catalogue = fileURLToPath(new URL('../catalogue/', import.meta.url));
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
  for (const area of ['Go', 'Swift', 'TE']) {
    const counts = files => ({Go: {}, Swift: {}, TE: {}, [area]: files});
    const base = counts({a: 2});
    const smaller = counts({a: 1});
    assert.deepEqual(differences(smaller, smaller, base), []);
    assert.match(differences(smaller, base, base)[0], /lower the baseline/);
    assert.match(differences(counts({a: 1, b: 1}), smaller, base)[0], /b: 1 literals/);
    assert.match(differences(base, base, smaller)[0], /baseline increased/);
  }
});

product.test('checked-in Go, TypeScript and Apple resources match the catalogue', () => {
  for (const [name, contents] of Object.entries(generate(load()))) {
    assert.equal(readFileSync(join(catalogue, 'generated', name), 'utf8'), contents, name);
  }
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'catalogue-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const put = (name, data) => writeFileSync(join(dir, name + '.json'), JSON.stringify(data));
  put('locales', ['en', 'zh-CN']);
  put('en', {status: 'Ready', report: '{name}: {count, plural, one {# item} other {# items}}'});
  put('zh-CN', {status: '就绪', report: '{count, plural, other {# 项}}：{name}'});
  return {dir, put};
}

test('each locale must supply the same keys and typed parameters', t => {
  const {dir, put} = fixture(t);
  for (const [table, error] of [
    [{status: 'OK'}, /missing key report/],
    [{status: 'OK', extra: 'Extra'}, /unknown key extra/],
    [{status: 'OK', report: '{count, number} {name}'}, /parameters differ/],
    [{status: 'OK', report: '{count, plural, other {#}}'}, /parameters differ/],
    [{status: 'OK', report: '{count, plural, one {#}} {name}'}, /invalid message/],
    [{status: '  ', report: 'OK'}, /empty message/],
  ]) {
    put('zh-CN', table);
    assert.throws(() => load(dir), error);
  }
  writeFileSync(join(dir, 'zh-CN.json'), '{"status":"OK","status":"OK"}');
  assert.throws(() => load(dir), /duplicate key/);
});

test('a third locale needs one file and one list entry, with exact, base and English fallback', async t => {
  const {dir, put} = fixture(t);
  const detail = '{amount, number} / {day, date} / {elapsed, duration}';
  for (const locale of ['en', 'zh-CN']) {
    const table = JSON.parse(readFileSync(join(dir, locale + '.json'), 'utf8'));
    put(locale, {...table, detail});
  }
  const before = generate(load(dir));
  put('locales', ['en', 'zh-CN', 'qaa']);
  put('qaa', {status: 'Zor', report: '{name}: {count, plural, other {# zun}}', detail});
  const files = generate(load(dir));
  assert.equal(files['catalogue.go'], before['catalogue.go']);
  const strings = JSON.parse(files['Localizable.xcstrings']).strings;
  assert.equal(strings.status.localizations.qaa.stringUnit.value, 'Zor');
  const plural = strings.report.localizations.qaa.substitutions.count;
  assert.equal(plural.argNum, 1);
  assert.equal(plural.variations.plural.other.stringUnit.value, '%1$lld zun');
  assert.equal(strings.report.localizations['zh-CN'].stringUnit.value, '%#@count@：%2$@');

  mkdirSync(join(dir, 'generated'));
  copyFileSync(join(catalogue, 'format.ts'), join(dir, 'format.ts'));
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(dir, 'generated', name), contents);
  const api = await import(pathToFileURL(join(dir, 'generated/catalogue.ts')));
  assert.throws(() => api.report('en', {count: 1}), /Invalid catalogue parameter/);
  assert.equal(api.status('zh-cn'), '就绪');
  assert.equal(api.status('qaa'), 'Zor');
  assert.equal(api.status('qaa-AT'), 'Zor');
  assert.equal(api.status('fr-CA'), 'Ready');
  assert.equal(api.status('invalid_tag'), 'Ready');
  assert.equal(api.report('en', {name: 'A', count: 1}), 'A: 1 item');
  assert.equal(api.report('en', {name: 'A', count: 2}), 'A: 2 items');
  assert.equal(api.report('qaa-AT', {name: 'A', count: 2}), 'A: 2 zun');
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
  writeFileSync(join(go, 'catalogue_test.go'), [
    'package catalogue',
    'import "testing"',
    'func TestMessage(t *testing.T) {',
    '  m := Report(2, "A")',
    '  if m.Key != "report" || m.Params["count"] != int64(2) || m.Params["name"] != "A" { t.Fatal(m) }',
    '}',
  ].join('\n'));
  execFileSync('go', ['test', 'catalogue.go', 'catalogue_test.go'], {cwd: go});
});
