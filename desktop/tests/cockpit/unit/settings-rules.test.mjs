// SPDX-License-Identifier: MIT
// #3387, #3404: which sentence or control the native Settings shows in which state. Swift does not build here, so each
// test reads the rule from the Swift source and runs its conditions against the states; rendering and clicks stay in
// the native tests.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const native = path => readFileSync(new URL('../../../native/' + path, import.meta.url), 'utf8');
const settings = file => native('ModelPlanSettings/Sources/ModelPlanSettings/' + file);

/** The first capture of `pattern`, which must be there. */
const found = (source, pattern) => {
  const match = pattern.exec(source);
  assert.ok(match, `not in the source: ${pattern}`);
  return match[1];
};

/** A Swift Boolean expression or ternary of these shapes, run with the given names. */
const run = (swift, names) => {
  const js = swift.replace(/\/\/.*$/gm, '').replace(/== \.(\w+)/g, "=== '$1'").replace(/!= nil/g, '!= null')
    .replace(/, (?=!|scope\.)/g, ' && ');
  return new Function(...Object.keys(names), `return (${js});`)(...Object.values(names));
};

/** The branches of the if / else-if chain that starts with `first`, in source order. */
const chain = (swift, first) => {
  const start = swift.indexOf(first);
  assert.ok(start >= 0, `not in the source: ${first}`);
  const indent = swift.slice(swift.lastIndexOf('\n', start) + 1, start);
  return swift.slice(start, swift.indexOf(`\n${indent}}\n`, start)).split(`\n${indent}} else `)
    .map(part => ({ condition: found(part, /^if (.+) \{\n/), body: part.slice(part.indexOf(' {\n') + 3) }));
};

test('the login item says why it cannot be switched (#3387)', () => {
  const swift = native('ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/TEGeneralSection.swift');
  const defined = name => found(swift, new RegExp(`let ${name} = ([\\s\\S]*?)\\n {8}(?:let|if) `));
  const branches = chain(swift, 'if let failure {');
  const note = (login, place = {}) => {
    const capabilities = { login, loginNotInApplications: false, loginTranslocated: false, ...place };
    const failure = null;
    const outsideApplications = run(defined('outsideApplications'), { capabilities });
    const needsSystemSettings = run(defined('needsSystemSettings'), { capabilities, failure });
    const names = { failure, outsideApplications, needsSystemSettings, capabilities };
    const branch = branches.find(({ condition }) => run(condition.replace(/^let /, ''), names));
    return branch ? found(branch.body, /\bt\("([^"]+", "[^"]+)"\)/).split('", "') : null;
  };
  assert.deepEqual(note('requiresApproval'), ['需要在 系统设置 › 登录项 里允许', 'Allow it in System Settings › Login Items']);
  assert.deepEqual(note('unavailable'),
    ['此应用副本不可用，请使用系统设置中的登录项', 'Unavailable for this copy of the app. Use Login Items in System Settings']);
  for (const place of [{ loginNotInApplications: true }, { loginTranslocated: true }]) {
    assert.deepEqual(note('unavailable', place), ['先把 ModelPlan 放进“应用程序”文件夹', 'Move ModelPlan to the Applications folder first']);
  }
  assert.equal(note('notRegistered'), null);
});

test('only a path with a saved choice is said to be no longer detected (#3404)', () => {
  const branches = chain(settings('SettingsScopeConsentView.swift'), 'if !scope.route.isKnown');
  const sentence = (state, facts = {}) => {
    const scope = { state, detected: false, retired: false, disabledReason: null, ...facts };
    const branch = branches.find(({ condition }) => run(condition
      .replace('!scope.route.isKnown || scope.route == .knownUnknown', 'unknownRoute')
      .replace(/facts\.scopes\.contains\(where: \{.*\}\)/, 'toolFound'), { scope, unknownRoute: false, toolFound: !!facts.toolFound }));
    return branch ? found(branch.body, /\.init\("([^"]+", "[^"]+)"\)/).split('", "') : null;
  };
  const gone = ['This tool is no longer detected. Saved permissions can still be revoked or forgotten.', '未检测到该工具；仍可撤销或忘记已保存权限。'];
  assert.deepEqual(sentence('unset'), ['Not detected on this Mac.', '本机未检测到。']);
  assert.deepEqual(sentence('allowed'), gone);
  assert.deepEqual(sentence('denied'), gone);
  assert.deepEqual(sentence('unset', { retired: true }), gone);
  assert.match(sentence('unset', { toolFound: true })[0], /^Nothing to read on this path/);
});

test("an API account's key field is its one Add key, and is not optional (#3404)", () => {
  const api = found(settings('ReaderKey.swift'), /var isAPIAccount: Bool \{ self == \.(\w+) \}/);
  assert.equal(api, 'deepseek');
  const rule = found(settings('ReaderKeyEntryView.swift'), /title\.stringValue = ([\s\S]*?)\n {8}field\.placeholderString/)
    .replace(/SettingsWords\.text\(("[^"]*", "[^"]*"), language\)/g, '[$1]')
    .replace('entry.provider.title.value(language)', 'providerName').replace('entry.provider.isAPIAccount', 'isAPIAccount');
  const title = (provider, saved = false, inline = true) =>
    run(rule, { providerName: provider, saved, inline, isAPIAccount: provider === api });
  assert.deepEqual(title('deepseek'), ['Add a key', '添加密钥']);
  assert.deepEqual(title('zai'), ['Add a key (optional)', '添加密钥（可选）']);
  assert.deepEqual(title('deepseek', true), ['A key is saved', '已保存密钥']);
  assert.equal(title('deepseek', false, false), 'deepseek');

  const rows = settings('SubscriptionRowsView.swift');
  const stands = found(rows, /func keyFieldStandsIn\(for row: SubscriptionRow, entry: NSView\?\) -> Bool \{\n {8}(.+)\n/)
    .replace('row.withCapabilityFix.fix?.target', 'target')
    .replace('ReaderKeyProvider(rawValue: row.tool)?.isAPIAccount == true', 'isAPIAccount');
  const hidden = (entry, target, isAPIAccount) => run(stands, { entry, target, isAPIAccount });
  assert.equal(hidden({}, 'addKey', true), true);
  assert.equal(hidden(null, 'addKey', true), false, 'no open field');
  assert.equal(hidden({}, 'retry', true), false, 'another step keeps its link');
  assert.equal(hidden({}, 'addKey', false), false, 'another tool keeps its link');
  // Both row layouts ask that rule before they show either link.
  for (const layout of [rows, settings('SubscriptionRowsView+Hosted.swift')]) {
    assert.match(layout, /let offered = keyFieldStandsIn\(for: row, entry: entry\) \? nil : fix\n/);
    assert.match(layout, /if let offered \{/);
    assert.match(layout, /let caused = row\.withCauseFix, !keyFieldStandsIn\(for: caused, entry: entry\)/);
  }
});

test('the collapsed list names tools and accounts (#3404)', () => {
  const rows = settings('SubscriptionRowsView.swift');
  const words = found(rows, /configuration\.notInstalledExpanded\n\s*\? \.init\("([^"]+", "[^"]+)"\)/).split('", "');
  assert.deepEqual(words, ['Hide supported tools and accounts that are not set up', '收起尚未设置的受支持工具和账户']);
});

test('a row whose key was removed stays in view, and the list it moves to opens once (#3404)', () => {
  assert.match(settings('ReaderKey.swift'), /if reply\.outcome == \.removed \{ typed = ""; onRemoved\?\(\) \}/);
  const view = settings('SettingsScopeConsentView.swift');
  assert.match(view, /self\?\.keyEntryOpen\.insert\(provider\.rawValue\); self\?\.removedKeyTools\.insert\(provider\.rawValue\)/);
  assert.match(view, /if !moved\.isEmpty \{ notInstalledExpanded = true; removedKeyTools\.subtract\(moved\) \}/);
});
