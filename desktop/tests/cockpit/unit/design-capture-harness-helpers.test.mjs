// SPDX-License-Identifier: MIT
// #3660: the capture job restores the subject head's test directory and copies in only a scenario's harnessFiles
// (.github/workflows/mac-compile-pr-job.yml). The subject head is older than main, so a staged file that calls a helper
// from a file the scenario does not stage fails to compile as soon as that helper is new. No Swift is compiled here: the
// test reads names. It reports every name that a staged file takes from an unstaged file of the test target or of the
// harness directory, unless the name is in `onSubjectHeads`. It does not see a helper that keeps its name and changes
// its parameters.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const TESTS = 'desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/';
const PILOT = 'desktop/native/tools/ci/design-capture-pilot/';
const root = new URL('../../../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const registry = JSON.parse(read('desktop/native/tools/ci/design-capture-registry.json'));
const sources = new Map([TESTS, PILOT].flatMap(dir => readdirSync(new URL(dir, root), { recursive: true })
  .filter(name => name.endsWith('.swift')).map(name => [dir + name, read(dir + name)])));

// Helpers that staged files take from unstaged ones, and that subject heads already have: each was declared in the test
// target of main at 355503394. Add a name only after you have seen it on the heads that declare the scenario; otherwise
// list its file in that scenario's harnessFiles.
const onSubjectHeads = `
  CommunityCockpitEntryTests CommunityCockpitEntryTests.repoRoot
  RouteClient RouteClient.cockpit RouteClient.cockpitPending RouteClient.cockpitWaiter RouteClient.refresh RouteClient.stop
  RouteClient.suspendCockpit
  SettingsJourneyClient SettingsJourneyClient.cockpit SettingsJourneyClient.context SettingsJourneyClient.refresh
  SettingsJourneyClient.stop SettingsJourneyClient.store
  TEGlanceFaceTests TEGlanceFaceTests.drawCaptureScenes TEWidgetTileFaceTests TEWidgetTileFaceTests.drawCaptureScenes
  WP15Engine WP15Engine.asked WP15Engine.context WP15Engine.previewedAt WP15Engine.rows WP15Engine.start
  WP15Engine.stop WP15Engine.store WP15Rows WP15Rows.Member WP15Rows.snapshot Member.name Member.ref Member.tight
  engineTile engineWidget expandedWidgetSettingsStore g1Wait normalEntryTestEnvironment presentSyntheticHostCard
  publishLifecycleConsent teWidgetScene
`.trim().split(/\s+/);

/** Identifiers, punctuation and `#if` lines: no comments, and no string text outside its interpolations. */
function tokens(swift) {
  const out = [];
  let i = 0;
  const skipComment = () => {
    if (swift.startsWith('//', i)) {
      while (i < swift.length && swift[i] !== '\n') i++;
      return true;
    }
    if (!swift.startsWith('/*', i)) return false;
    for (let depth = 0; i < swift.length;) {
      if (swift.startsWith('/*', i)) { depth++; i += 2; } else if (swift.startsWith('*/', i)) { depth--; i += 2; } else i++;
      if (!depth) break;
    }
    return true;
  };
  const string = () => {
    const hashes = /#*/y;
    hashes.lastIndex = i;
    const pounds = hashes.exec(swift)[0];
    if (swift[i + pounds.length] !== '"') return false;
    const quote = swift.startsWith('"""', i + pounds.length) ? '"""' : '"';
    const close = quote + pounds, escape = '\\' + pounds;
    for (i += pounds.length + quote.length; i < swift.length;) {
      if (swift.startsWith(close, i)) { i += close.length; break; }
      if (swift.startsWith(escape + '(', i)) { i += escape.length + 1; code(true); }
      else i += swift.startsWith(escape, i) ? escape.length + 1 : 1;
    }
    return true;
  };
  function code(interpolation) {
    for (let parens = 0; i < swift.length;) {
      if (skipComment() || string()) continue;
      const rest = /#(?:if|elseif|else|endif)\b[^\n]*|`?[A-Za-z_$][A-Za-z0-9_]*`?|\S/y;
      rest.lastIndex = i;
      const found = rest.exec(swift)?.[0];
      if (!found) { i++; continue; }
      i += found.length;
      if (interpolation && found === ')' && !parens--) return;
      if (interpolation && found === '(') parens++;
      out.push(found.startsWith('#i') || found.startsWith('#e') ? found.split('//')[0].trim() : found.replaceAll('`', ''));
    }
  }
  code(false);
  return out;
}

/** The tokens that the compiler sees with these flags. A condition this test cannot judge counts as true. */
function active(all, flags) {
  const holds = condition => {
    const expression = condition.replace(/\b(?:canImport|os|arch|compiler|swift|targetEnvironment)\s*\([^)]*\)/g, 'true')
      .replace(/\b[A-Za-z_]\w*\b/g, word => String(word === 'true' || flags.has(word)));
    assert.match(expression, /^(?:true|false|[!&|() ])+$/, `#if ${condition}`);
    return Function(`return ${expression}`)();
  };
  const out = [], stack = [];
  for (const token of all) {
    if (token.startsWith('#if')) stack.push({ on: holds(token.slice(3).trim()), done: false });
    else if (token.startsWith('#elseif')) {
      const top = stack.at(-1);
      top.done ||= top.on;
      top.on = !top.done && holds(token.slice(7).trim());
    } else if (token.startsWith('#else')) {
      const top = stack.at(-1);
      top.on = !(top.done || top.on);
    } else if (token === '#endif') stack.pop();
    else if (stack.every(level => level.on)) out.push(token);
  }
  return out;
}

const isName = token => /^[A-Za-z_$]/.test(token ?? '');
const TYPE_WORDS = new Set(['class', 'struct', 'enum', 'actor', 'protocol', 'extension']);

/**
 * What one file declares and uses. `declared`: the names another file can reach, at top level (`type: ''`) or as a
 * member of a type. `members`, `bound`: the type members and the bare names that the file binds itself.
 */
function parse(list) {
  const declared = [], types = new Set(), members = new Set(), bound = new Set(), uses = [];
  const scopes = [];
  let opening = null, hidden = false, parameters = 0, awaiting = false;
  for (let i = 0; i < list.length; i++) {
    const token = list[i], before = list[i - 1], after = list[i + 1];
    const scope = scopes.at(-1);
    if (token === '{') { scopes.push(opening ?? { type: null }); opening = null; hidden = false; awaiting = false; continue; }
    if (token === '}') { scopes.pop(); continue; }
    if (awaiting && token === '(') parameters = 1, awaiting = false;
    else if (parameters && token === '(') parameters++;
    else if (parameters && token === ')') parameters--;
    if ((token === 'private' || token === 'fileprivate') && after !== '(') { hidden = true; continue; }
    if (!isName(token)) continue;
    const reachable = !hidden && scopes.every(level => !level.hidden);
    const atDeclarationLevel = !scope || scope.type !== null;
    const declare = name => {
      bound.add(name);
      if (!atDeclarationLevel) return;
      if (scope) members.add(name);
      if (reachable) declared.push({ type: scope?.type ?? '', name });
    };
    if (TYPE_WORDS.has(token) && isName(after) && !['func', 'var', 'let'].includes(after)) {
      let name = after, end = i + 1;
      while (list[end + 1] === '.' && isName(list[end + 2])) name = list[end += 2];
      if (token !== 'extension') { declare(name); types.add(name); }
      else uses.push({ name, member: false });
      opening = { type: name, kind: token, hidden: !reachable };
      hidden = false;
      i = end;
      continue;
    }
    if ((token === 'func' || token === 'var' || token === 'let' || token === 'typealias') && isName(after)) {
      declare(after);
      awaiting = token === 'func';
      // `let a: A, b: B` declares b too.
      for (let end = i + 2, depth = 0; (token === 'var' || token === 'let') && end < list.length; end++) {
        const next = list[end];
        depth += '([<'.includes(next) ? 1 : ')]>'.includes(next) ? -1 : 0;
        if (depth < 0 || (!depth && ['{', '}', '=', 'let', 'var', 'func', 'case', 'if', 'guard', 'return'].includes(next))) break;
        if (!depth && next === ',' && isName(list[end + 1]) && list[end + 2] === ':') declare(list[end + 1]);
      }
      hidden = false;
      i++;
      continue;
    }
    if (token === 'init') { awaiting = true; hidden = false; continue; }
    if (token === 'case' && scope?.kind === 'enum') {
      for (let end = i + 1, depth = 0; isName(list[end]);) {
        declare(list[end]);
        for (end++; end < list.length && !(depth === 0 && [',', 'case', '}', 'func', 'var', 'static'].includes(list[end])); end++) {
          depth += list[end] === '(' ? 1 : list[end] === ')' ? -1 : 0;
        }
        if (list[end] !== ',') { i = end - 1; break; }
        end++;
      }
      continue;
    }
    // A parameter, a closure's argument or a `for` variable.
    if (parameters && after === ':') bound.add(token);
    if (before === 'for' || ((before === '{' || before === ',') && (after === 'in' || after === ','))) bound.add(token);
    // An argument label names no declaration.
    if (after === ':' && (before === '(' || before === ',')) continue;
    uses.push({ name: token, member: before === '.' });
  }
  return { declared, types, members, bound, uses };
}

const cache = new Map();
function facts(file, text, flags) {
  const key = `${file}\n${[...flags].sort()}\n${text.length}`;
  if (!cache.has(key)) cache.set(key, parse(active(tokens(text), flags)));
  return cache.get(key);
}

/** Every name a staged file takes from a file the scenario does not stage, as `Type.name` or `name`. */
function borrowed(scenario, files = sources) {
  const flags = new Set(['DEBUG', ...scenario.swiftFlags.map(flag => flag.slice(2))]);
  const all = [...files].map(([file, text]) => [file, facts(file, text, flags)]);
  const testTypes = new Set(all.flatMap(([, f]) => [...f.types]));
  const staged = new Set(scenario.harnessFiles);
  const out = new Map();
  for (const file of staged) {
    assert.ok(files.has(file), `${file} is not a source this test reads`);
    const own = facts(file, files.get(file), flags);
    const mentioned = new Set(own.uses.map(use => use.name));
    for (const { name, member } of own.uses) {
      if (member ? own.members.has(name) : own.bound.has(name)) continue;
      // A member of a test type is reachable only from a file that names the type; an extension of an app or system
      // type from any file, but only with a dot.
      const reaches = d => d.name === name && (d.type === '' ? !member
        : testTypes.has(d.type) ? mentioned.has(d.type) : member);
      const owners = all.flatMap(([path, f]) => f.declared.filter(reaches).map(d => ({ path, d })));
      if (!owners.length || owners.some(owner => staged.has(owner.path))) continue;
      for (const { path, d } of owners) {
        const symbol = d.type ? `${d.type}.${name}` : name;
        out.set(symbol, { file, declaredIn: path });
      }
    }
  }
  return out;
}

const missing = (scenario, files) => [...borrowed(scenario, files)].filter(([symbol]) => !onSubjectHeads.includes(symbol))
  .map(([symbol, at]) => `${at.file.split('/').at(-1)} uses ${symbol} from ${at.declaredIn.split('/').at(-1)}`);

test('every capture scenario stages the files of the helpers its harness takes from the test target (#3660)', () => {
  const problems = Object.entries(registry.scenarios).flatMap(([id, scenario]) => missing(scenario).map(why => `${id}: ${why}`));
  assert.deepEqual(problems, []);
});

test('each name listed as present on subject heads is still taken from an unstaged file (#3660)', () => {
  const taken = new Set(Object.values(registry.scenarios).flatMap(scenario => [...borrowed(scenario).keys()]));
  assert.deepEqual(onSubjectHeads.filter(symbol => !taken.has(symbol)), []);
});

test('a helper that only an unstaged file declares is reported, and staging its file clears the report (#3660)', () => {
  const files = new Map([
    ['Harness.swift', `extension Journeys {
      func testCapture() throws {
        let word = "Helper.quoted \\(Helper.interpolated())" // Helper.commented
        try Helper().draw(into: word)
        #if EXTRA
        flagged()
        #endif
      }
    }`],
    ['Helper.swift', `final class Helper {
      func draw(into: String) {}
      static func interpolated() -> String { "" }
      static func quoted() {}
      static func commented() {}
      private func hidden() {}
    }
    func flagged() {}`],
    ['Journeys.swift', 'final class Journeys {}'],
  ]);
  const scenario = { harnessFiles: ['Harness.swift'], swiftFlags: [] };
  const symbols = input => [...borrowed(input, files).keys()].sort();
  assert.deepEqual(symbols(scenario), ['Helper', 'Helper.draw', 'Helper.interpolated', 'Journeys']);
  assert.deepEqual(symbols({ ...scenario, swiftFlags: ['-DEXTRA'] }), ['Helper', 'Helper.draw', 'Helper.interpolated', 'Journeys', 'flagged']);
  assert.deepEqual(symbols({ ...scenario, harnessFiles: ['Harness.swift', 'Helper.swift', 'Journeys.swift'] }), []);
});
