// SPDX-License-Identifier: MIT
// #3660: the capture job restores the subject head's test directory and copies in only a scenario's harnessFiles
// (.github/workflows/mac-compile-pr-job.yml). Both sets of files come from the same head. No Swift is compiled here: the
// test reads names. It reports every name that a staged file takes from an unstaged file of the test target or of the
// harness directory, unless the name is in `onSubjectHeads`. It does not see a helper that keeps its name and changes
// its parameters.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { readCaptures } from '../../../../scripts/design-captures-plan.mjs';

const TESTS = 'desktop/native/ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/';
const PILOT = 'desktop/native/tools/ci/design-capture-pilot/';
const root = new URL('../../../../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const registry = readCaptures();
const sources = new Map([TESTS, PILOT].flatMap(dir => readdirSync(new URL(dir, root), { recursive: true })
  .filter(name => name.endsWith('.swift')).map(name => [dir + name, read(dir + name)])));

// Helpers that staged files take from unstaged files in the head's integration test target.
const onSubjectHeads = `
  CommunityCockpitEntryTests CommunityCockpitEntryTests.repoRoot
  DesignCapture3051 DesignCapture3051.drawCauseCards DesignCapture3051.failureRows
  DesignCapture3051.providerID
  SettingsWindowCaptureTests SettingsWindowCaptureTests.drawKiroSettings
  RouteClient RouteClient.cockpit RouteClient.cockpitPending RouteClient.cockpitWaiter RouteClient.refresh RouteClient.stop
  RouteClient.suspendCockpit
  SettingsJourneyClient SettingsJourneyClient.cockpit SettingsJourneyClient.context SettingsJourneyClient.refresh
  SettingsJourneyClient.stop SettingsJourneyClient.store
  TEGlanceFaceTests TEGlanceFaceTests.drawCaptureScenes TEWidgetTileFaceTests TEWidgetTileFaceTests.drawCaptureScenes
  WidgetTableRow WidgetTableRow.en WidgetTableRow.id WidgetTableRow.live WidgetTableRow.scene WidgetTableRow.zh
  WP15Engine WP15Engine.context WP15Engine.rows WP15Engine.start
  WP15Engine.stop
  engineTile engineWidget expandedWidgetSettingsStore normalEntryTestEnvironment presentSyntheticHostCard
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
  // Index this scenario's active declarations once, preserving file and declaration order.
  const declarations = new Map();
  for (const [path, facts] of all) {
    for (const d of facts.declared) {
      if (!declarations.has(d.name)) declarations.set(d.name, []);
      declarations.get(d.name).push({ path, d });
    }
  }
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
      const reaches = ({ d }) => d.type === '' ? !member
        : testTypes.has(d.type) ? mentioned.has(d.type) : member;
      const owners = (declarations.get(name) ?? []).filter(reaches);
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
  const taken = new Set();
  for (const scenario of Object.values(registry.scenarios)) {
    for (const [symbol, { declaredIn }] of borrowed(scenario)) {
      if (onSubjectHeads.includes(symbol)) assert.ok(declaredIn.startsWith(TESTS), `${symbol} in ${declaredIn}`);
      taken.add(symbol);
    }
  }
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

// Two compile errors of one capture run that names alone can show (#3607).
/** Every `@_spi` member or type of the product modules: its group and the module that declares it. */
const spiDeclarations = new Map(readdirSync(new URL('desktop/native/', root), { recursive: true })
  .flatMap(name => {
    const module = /^(?:[^/]+\/Sources\/([^/]+)|(ModelPlanDock))\/.*\.swift$/.exec(name);
    if (!module || name.includes('.build/')) return [];
    const declaration = /@_spi\((\w+)\)(?:\s+@\w+)*(?:\s+(?:public|final|static|nonisolated|private\(set\)))*?\s+(?:var|let|func|struct|class|enum|protocol|actor|typealias)\s+(?!func\b|var\b)(\w+)/g;
    return [...read('desktop/native/' + name).matchAll(declaration)]
      .map(([, group, symbol]) => [symbol, { group, module: module[1] ?? module[2] }]);
  }));

/** The `@_spi` names that a staged file uses without importing their group from their module. */
function hiddenSPI(scenario, files = sources, spi = spiDeclarations) {
  const flags = new Set(['DEBUG', ...scenario.swiftFlags.map(flag => flag.slice(2))]);
  return scenario.harnessFiles.flatMap(file => {
    const text = files.get(file), own = facts(file, text, flags);
    const imports = new Set([...active(tokens(text), flags).join(' ')
      .matchAll(/@ _spi \( (\w+) \) (?:@ testable )?import (\w+)/g)].map(([, group, module]) => `${group} ${module}`));
    return [...new Set(own.uses.map(use => use.name))]
      .filter(name => spi.has(name) && !own.members.has(name) && !own.bound.has(name))
      .filter(name => !imports.has(`${spi.get(name).group} ${spi.get(name).module}`))
      .map(name => `${file.split('/').at(-1)} uses ${name} without @_spi(${spi.get(name).group}) import ${spi.get(name).module}`);
  });
}

/** The `…ForChecks` methods of the product files that declare `@MainActor` types. */
const mainActorChecks = new Set(readdirSync(new URL('desktop/native/', root), { recursive: true })
  .filter(name => /^(?:[^/]+\/Sources\/|ModelPlanDock\/).*\.swift$/.test(name) && !name.includes('.build/'))
  .map(name => read('desktop/native/' + name)).filter(text => text.includes('@MainActor'))
  .flatMap(text => [...text.matchAll(/(?<!nonisolated (?:public )?(?:static )?)\bfunc (\w+ForChecks)\b/g)].map(found => found[1])));

/**
 * Local functions inside a closure that call a method of the harness's own type, or a `…ForChecks` method of a
 * `@MainActor` view, and do not say `@MainActor`. The compiler does not give them the closure's actor, so that call
 * does not compile (#3820).
 */
function unisolated(list, methods = parse(list).members) {
  const out = [], closures = [];
  /** A brace that opens a closure with named arguments: `{ a, b in`. */
  const takesArguments = i => {
    for (; i < list.length && /^(?:[A-Za-z_$]\w*|[,()\[\]:.?<>@-])$/.test(list[i]); i++) {
      if (list[i] === 'in') return true;
      if (/^(?:for|if|guard|let|var|func|return|try|await|switch|while|case)$/.test(list[i])) return false;
    }
    return false;
  };
  const callsMethod = i => {
    let depth = 0;
    for (i = list.indexOf('{', i); i < list.length; i++) {
      if (list[i] === '{') depth++;
      else if (list[i] === '}' && !--depth) return false;
      else if (list[i + 1] === '(' && (list[i - 1] === '.' ? mainActorChecks : methods).has(list[i])) return true;
    }
    return false;
  };
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '{') closures.push(takesArguments(i + 1));
    else if (list[i] === '}') closures.pop();
    else if (list[i] === 'func' && closures.includes(true) && !(list[i - 2] === '@' && list[i - 1] === 'MainActor')
      && callsMethod(i)) out.push(list[i + 1]);
  }
  return out;
}

test('a staged file imports the SPI group of every product name it uses (#3607)', () => {
  assert.deepEqual(spiDeclarations.get('teTapeTimeForChecks'), { group: 'DockResourceChecks', module: 'ModelPlanDock' });
  const problems = Object.entries(registry.scenarios).flatMap(([id, scenario]) => hiddenSPI(scenario).map(why => `${id}: ${why}`));
  assert.deepEqual(problems, []);
});

test('a staged file puts a local function that calls its type from a closure on the main actor (#3607)', () => {
  const problems = Object.entries(registry.scenarios).flatMap(([id, scenario]) => {
    const flags = new Set(['DEBUG', ...scenario.swiftFlags.map(flag => flag.slice(2))]);
    return scenario.harnessFiles.flatMap(file => unisolated(active(tokens(sources.get(file)), flags))
      .map(name => `${id}: ${file.split('/').at(-1)} func ${name}`));
  });
  assert.deepEqual(problems, []);
});

test('the SPI and main actor checks report what they are for (#3607)', () => {
  const spi = new Map([['hidden', { group: 'Checks', module: 'Product' }]]);
  const report = text => hiddenSPI({ harnessFiles: ['H.swift'], swiftFlags: [] }, new Map([['H.swift', text]]), spi).length;
  assert.equal(report('@testable import Product\nfunc f(view: View) { view.hidden() }'), 1);
  assert.equal(report('@_spi(Checks) import Other\nfunc g(view: View) { view.hidden() }'), 1);
  assert.equal(report('@_spi(Checks) @testable import Product\nfunc h(view: View) { view.hidden() }'), 0);
  const harness = body => tokens(`final class H { func write() {} func f() { ${body} } }`);
  assert.deepEqual(unisolated(harness('run { a, b in func save() { write() }\n for x in a { @MainActor func kept() { write() } } }')), ['save']);
  assert.deepEqual(unisolated(harness('func press() { write() }\n for x in y { func step() { write() } }')), []);
  assert.deepEqual(unisolated(harness('run { a in func plain() { a.write() } }')), []);
  assert.ok(mainActorChecks.has('teLinesForChecks'));
  assert.deepEqual(unisolated(harness('run { card in func drawn() { card.teLinesForChecks("sign") } }')), ['drawn']);
  assert.deepEqual(unisolated(harness('run { card in @MainActor func drawn() { card.teLinesForChecks("sign") } }')), []);
});
