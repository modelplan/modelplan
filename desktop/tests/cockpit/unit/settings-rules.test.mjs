// SPDX-License-Identifier: MIT
// #3387, #3404: which sentence or control the native Settings shows in which state. Swift does not build here, so each
// test reads the rule from the Swift source and runs its conditions against the states; rendering and clicks stay in
// the native tests.
import assert from 'node:assert/strict';
import { causeWords } from '../quota-display-fixture.mjs';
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

test('#4236 a closed reader with no known cause has the short Diagnostics label', () => {
  const diagnostics = native('ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/TEDiagnosticsSection.swift');
  const key = found(diagnostics, /case "closed": return WireCatalogue\.sentence\("([^"]+)", locale: t\.english \? "en" : "zh-CN"\)!/);
  const words = JSON.parse(readFileSync(new URL(
    '../../../../cli/internal/catalogue/i18n/messages/settings/' + key + '.json', import.meta.url), 'utf8'));
  assert.deepEqual([words['zh-CN'], words.en], ['原因未知', 'Unknown cause']);
});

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
  const unavailable = ['此副本不支持，请用系统设置里的登录项', 'Not available in this copy. Use Login Items in System Settings'];
  assert.deepEqual(note('unavailable'), unavailable);
  // The catalogue says the same, and its notification words are what the Notifications row shows.
  const catalogue = native('ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/EngineDockMenuApplication.swift');
  const said = key => found(catalogue, new RegExp(`else \\{ context\\.unavailableControls\\[\\.${key}\\] = \\.init\\(("[^"]+", "[^"]+")\\)`))
    .slice(1, -1).split('", "');
  assert.deepEqual(said('login'), [unavailable[1], unavailable[0]]);
  assert.deepEqual(said('notificationConsent'),
    ['Not available in this copy. Use Notifications in System Settings', '此副本不支持，请用系统设置里的通知']);
  // The Settings journey, which only a Mac runs, expects the same English words.
  const journey = native('ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/NormalEntrySettingsJourneyTests.swift');
  for (const key of ['login', 'notificationConsent']) {
    assert.equal(found(journey, new RegExp(`\\.${key}: "([^"]+)",`)), said(key)[0], `${key} in the journey`);
  }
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

test('a path with nothing to select has no status line unless a choice is saved (#3404)', () => {
  const view = settings('SettingsScopeConsentView.swift');
  const branches = chain(view, 'if !scope.route.isKnown');
  // The two sentences that say the path has nothing, and no other, mark it as having nothing to select.
  const marked = branches.filter(({ body }) => /\bnothingToSelect = true\b/.test(body))
    .map(({ body }) => found(body, /\.init\("([^"]+)"/).split('.')[0]);
  assert.deepEqual(marked, ['Nothing to read on this path: the tool is installed but no key for it was found', 'Not detected on this Mac']);
  // The only status line, on by default or not, stands behind that mark and the missing saved choice.
  const guard = found(view, /\n {12}if (.+) \{\n {16}label\(Self\.pathStatus\(/);
  assert.equal(view.match(/Self\.pathStatus\(/g).length, 1);
  const drawn = (nothingToSelect, state) => run(guard, { nothingToSelect, scope: { state } });
  assert.equal(drawn(true, 'unset'), false);
  assert.equal(drawn(true, 'allowed'), true);
  assert.equal(drawn(true, 'denied'), true);
  assert.equal(drawn(false, 'unset'), true);
});

test('AppKit dims the disabled licences link once (#3404)', () => {
  const swift = native('ModelPlanTEShell/Sources/ModelPlanTEShell/TEWindowText.swift');
  const link = swift.slice(swift.indexOf('final class TEWindowLink'));
  assert.match(link, /final class TEWindowLink: NSButton/);
  assert.match(link, /setAccessibilityRole\(\.link\)/);
  assert.doesNotMatch(link, /alphaValue|disabledControlOpacity|override (?:func draw|var isEnabled)/);
  const page = native('ModelPlanTEShell/Sources/ModelPlanTEShell/TESettingsPage.swift');
  assert.match(page, /if control is TEWindowReadout \{ control\.alphaValue =/);
  assert.equal(page.match(/alphaValue/g).length, 1, 'only readouts get a separate opacity');

  const about = native('ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/TEAboutSection.swift');
  const button = found(about, /notices\.isEnabled = (.+)/);
  const row = found(about, /id: "licenses".*controls: \[notices\], enabled: (.+)\)\)/);
  for (const isEmpty of [true, false]) {
    const names = { c: { licenseNotices: { isEmpty } } };
    assert.equal(run(button, names), !isEmpty);
    assert.equal(run(row, names), !isEmpty);
  }
});

test("an API account's key field is its one Add key, and is not optional (#3404)", () => {
  const api = found(settings('ReaderKey.swift'), /var isAPIAccount: Bool \{ self == \.(\w+) \}/);
  assert.equal(api, 'deepseek');
  const rule = found(settings('ReaderKeyEntryView.swift'), /title\.stringValue = ([\s\S]*?)\n {8}field\.placeholderString/)
    .replace(/SettingsWords\.text\(("[^"]*", "[^"]*"), language\)/g, '[$1]')
    .replace('entry.provider.title.value(language)', 'providerName').replace('entry.provider.isAPIAccount', 'isAPIAccount')
    .replace('ReaderKeyStatus.unconfirmedReason.value(language)', `[${found(settings('ReaderKey.swift'), /static let unconfirmedReason = SettingsText\(("[^"]*", "[^"]*")\)/)}]`);
  const title = (provider, saved = false, inline = true, unconfirmed = false) =>
    run(rule, { providerName: provider, saved, inline, unconfirmed, isAPIAccount: provider === api });
  assert.deepEqual(title('deepseek'), ['Add a key', '添加密钥']);
  assert.deepEqual(title('zai'), ['Add a key (optional)', '添加密钥（可选）']);
  assert.deepEqual(title('deepseek', true), ['A key is saved', '已保存密钥']);
  assert.equal(title('deepseek', false, false), 'deepseek');
  // #4292: two keys wait, so the heading claims no saved key; the row and the Deck say the same words.
  const reason = causeWords('zai', 'key_save_unconfirmed').text;
  assert.deepEqual(title('zai', true, true, true), [reason.en, reason.zh]);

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

test('the subscription order note names the surfaces in each edition (#4054)', () => {
  const app = 'ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';
  const hasDeck = found(native(app + 'EngineDockMenuApplication+Edition.swift'), /var editionHasDeck: Bool \{ (.+) \}/);
  assert.match(native(app + 'EngineDockMenuApplication.swift'), /scopeConsentEntry\.view\.showsDeckColumns = editionHasDeck/);
  assert.match(settings('SettingsScopeConsentView.swift'), /showsDeckColumns: showsDeckColumns/);
  const rows = settings('SubscriptionRowsView.swift');
  const note = found(rows, /let orderNote: SettingsText = ([\s\S]*?)\n\s*note\(orderNote, id: "subscriptions.added.note"\)/);
  const words = edition => run(note.replaceAll('.init(', 'pair('), {
    configuration: { showsDeckColumns: run(hasDeck, { edition }) }, pair: (en, zh) => [en, zh],
  });
  assert.deepEqual(words('official'), [
    'The order sets the Quota Bar rings and the Deck columns. An alias changes only the displayed name.',
    '顺序同时决定额度条的圈和完整面板的列。别名只改显示名。',
  ]);
  assert.deepEqual(words('neutral'), [
    'The order sets the Quota Bar rings. An alias changes only the displayed name.',
    '顺序决定额度条的圈。别名只改显示名。',
  ]);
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
  assert.match(view, /if !moved\.isEmpty \{ availableExpanded = true; notInstalledExpanded = true; removedKeyTools\.subtract\(moved\) \}/);
});

test('a removed key has a result on its row even when the field goes away (#3975)', () => {
  const view = settings('SettingsScopeConsentView.swift');
  const row = found(view, /(private func rowKeyEntry\([\s\S]*?\n    })/);
  const rule = found(row, /guard (row\.section != \.notInstalled \|\| provider\.isAPIAccount) else/);
  const missing = found(row, /guard row\.section != \.notInstalled[^\n]*\n\s*return (.+)/);
  const entry = settings('ReaderKeyEntryView.swift');
  assert.match(entry, /addArrangedSubview\(help\)\n\s*addArrangedSubview\(result\)/);
  assert.doesNotMatch(entry, /removeArrangedSubview\(result\)|resultForRow/);
  assert.match(row, /return \(entry, nil\)/);
  const note = found(entry, /(func removalNote\([\s\S]*?\n    })/);
  assert.match(note, /inlineEntries\[provider\]\?\.entry\.message, message == ReaderKeyOutcome\.removed\.message else \{ return nil \}/);
  assert.match(note, /let label = SettingsHostedLabel\(wrappingLabelWithString: message\.value\(language\)\)/);
  assert.match(note, /label\.setAccessibilityIdentifier\("readerkey\." \+ provider\.rawValue \+ "\.result"\)/);
  assert.match(note, /look\?\.dress\(label, \.note\)\n\s*return label/);
  assert.match(settings('SubscriptionRowsView.swift'), /if let removalNote \{\s*below\.addArrangedSubview\(removalNote\)/);
  assert.match(settings('SubscriptionRowsView+Hosted.swift'), /if let removalNote \{ views\.append\(removalNote\) \}/);
  for (const tool of ['zai', 'opencodego', 'deepseek']) {
    const provider = { isAPIAccount: tool === 'deepseek' };
    const field = run(rule.replace('!= .notInstalled', "!== 'notInstalled'"), { row: { section: 'notInstalled' }, provider });
    if (!field) assert.equal(missing, '(nil, keySection?.removalNote(for: provider))', tool);
  }
});
