// SPDX-License-Identifier: MIT
// #3199: every check that reads native source text lives in this suite, which runs on each pull request (#2933). The
// browser shards do not run for a change that touches only native files.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { linkCompiledStudy } from '../compiled-study-link.mjs';
import { edgeClock, teEdgeFixture } from '../te-edge-fixture.mjs';
import { acceptanceSeedHash, edgeCountsShown, edgePageLamps } from '../native-values.mjs';

const native = path => readFileSync(new URL('../../../native/' + path, import.meta.url), 'utf8');

test('the settings entry uses the running edition for legacy migration (#3840)', () => {
  const entry = native('ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/EngineRowsEntry.swift');
  const factory = entry.split('func makeSettingsStore(')[1].split('func make(')[0];
  assert.match(factory, /edition: ProductionEdition = \.current/);
  assert.match(factory, /product: edition == \.official \? \.official : \.community/);
});

test('no one-time hint names a detach key on the TE Deck, which has none (#4332)', () => {
  const te = new URL('../../../cockpit/src/skins/te/', import.meta.url);
  for (const name of readdirSync(te).filter(name => name.endsWith('.ts'))) {
    assert.doesNotMatch(readFileSync(new URL(name, te), 'utf8'), /data-detach|'detach'|'putBack'/, name);
  }
  const layout = native('ModelPlanCockpitWeb/Sources/ModelPlanCockpitWeb/CockpitWindowController+Layout.swift');
  assert.match(layout, /var attachmentHintAnchor: CockpitAttachmentHintAnchor\? \{\s*guard !usesTE, let window,/);
});

test('the native USD balance uses the engine dollar sign in both languages (#3271)', () => {
  const swift = native('ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/M5CreditsDisplayFormat.swift');
  const currency = swift.slice(swift.indexOf('static func currencyText('), swift.indexOf('static func moneyText('));
  // Foundation's zh_CN default adds US to the engine's $18.46.
  assert.match(currency, /formatter\.currencyCode = code\s+if code == "USD" \{ formatter\.currencySymbol = "\$" \}/);
});

test('the outside-tier capture waits for the lit High point and its equal-cost peer in both languages', async t => {
  linkCompiledStudy();
  const src = '../../../cockpit/.tmp/compiled/src/';
  const { modelMap } = await import(src + 'skins/te/models.js');
  const { modelKeys, quotaRows } = await import(src + 'skins/te/quota.js');
  const harness = native('tools/ci/design-capture-pilot/DesignCapture2487.swift');
  const script = harness.split('private static let reviewScenes = """')[1].split('"""')[0];
  const reviewScene = Function(script + '\nreturn reviewScene')();
  const wait = harness.split('let mark = below ? "NONE" : "EXTR"')[1].split('XCTAssertEqual')[0];
  assert.ok(wait.includes('[data-role=te-lit-model]'));
  assert.ok(wait.includes('[data-model-id=comparison-2]'));
  assert.doesNotMatch(wait, /data-model-id=comparison-0/);
  assert.match(wait, /Model 1 ★H.*!document\.querySelector\('\[data-role=te-preview-point\]'\)/);
  assert.match(wait, /equalCost\)\?\.dataset\.cost === '3'/);
  const now = Date.parse(edgeClock);
  globalThis.document = { createElement: () => ({ getContext: () => null }) };
  t.after(() => { delete globalThis.document; });
  for (const tier of ['extreme', 'none']) {
    const data = reviewScene(teEdgeFixture, tier, edgeClock);
    const keys = modelKeys(data, quotaRows(data, now), '7d', now, true, true, true);
    assert.equal(keys[0].current, tier);
    assert.equal(keys[0].model.efforts.find(level => level.effort === 'high').cost, 3);
    for (const locale of ['en', 'zh-CN']) {
      const chart = modelMap(keys, keys[0], null, false, locale).html;
      assert.match(chart, /data-role="te-lit-model"[^>]*aria-label="Model 1 · [^"]*×1\.0/);
      assert.match(chart, /data-model-id="comparison-2"[^>]*data-cost="3"[^>]*aria-label="Model 3 · [^"]*×1\.0/);
      assert.doesNotMatch(chart, /data-role="te-preview-point"/);
    }
  }
});

test('the Models capture waits for the page’s empty and unscored messages in both languages', async () => {
  const { teModelWords } = await import('../../../cockpit/.tmp/compiled/src/strings/te/models.js');
  const harness = native('tools/ci/design-capture-pilot/DesignCapture2487.swift');
  for (const [variable, key] of [['empty', 'noModels'], ['unscored', 'empty']]) {
    const line = harness.split('let ' + variable + ' = locale == "en-US" ? ')[1].split('\n')[0];
    assert.equal(line, '"' + teModelWords.en[key] + '" : "' + teModelWords['zh-CN'][key] + '"');
  }
});

test('the replacement handshake preserves located reset readings only at the disconnected floor (#3950)', () => {
  const notifier = native('ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/EngineResetNotifier.swift');
  const clear = notifier.slice(notifier.indexOf('func clearPrivateViews'), notifier.indexOf('func apply('));
  assert.match(clear, /invalidation.reason == .connectionLost/);
  assert.match(clear, /disconnectedFloor = invalidation.previous\?\.floor/);
  assert.match(clear, /invalidation.reason == \.generationAdvanced, let disconnectedFloor,\s*invalidation.nextFloor == disconnectedFloor/);
  assert.match(clear, /readings = readings.filter \{ \$0.value.locator != nil \}/);
});

test('the copied design-capture lamp script matches the Swift source (#2487)', () => {
  const harness = native('tools/ci/design-capture-pilot/DesignCapture2487.swift');
  assert.equal(/edgePageLamps = """\n([\s\S]*?)\n"""/.exec(harness)?.[1], edgePageLamps);
});

test('the copied count-only capture wait matches the Swift source (#2400)', () => {
  const harness = native('tools/ci/design-capture-pilot/DesignCapture2487.swift');
  assert.equal(/edgeCountsShown = """\n([\s\S]*?)\n"""/.exec(harness)?.[1], edgeCountsShown);
});

test('#3820 the first failed sign-in returns the bilingual cause without a last-read date', () => {
  // The engine words the card: the cause, and a date only for an account that was read before.
  const engine = readFileSync(new URL('../../../../cli/internal/surfaces/hover.go', import.meta.url), 'utf8');
  assert.match(engine, /if at == nil \{\s*return rows\.Text\{\}\s*\}\s*value := b\.hoverClock\(\*at\)\s*return localized\(/);
  for (const language of ['ZH', 'EN']) {
    assert.ok(engine.includes('catalogue.Message{Key: "hover.lastOk", Params: map[string]any{"value": value.' + language + '}}'));
  }
  assert.match(engine, /c\.Conclusion = joined\(" · ", c\.Cause, c\.LastOK\)/);
  assert.match(engine, /c\.Conclusion = plus\(same\("\? "\), c\.Conclusion\)/);
  const card = native('ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/TEHoverCard.swift');
  assert.match(card, /let lastOK = words\(card\.lastOk\)/);
  assert.doesNotMatch(card, /lastSuccessfulReadAt|last ok |上次成功/);
});

test('#3831: the subscription permission cases use the manager’s exact bilingual notices', () => {
  const swift = native('ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/TEManagedSubscriptions.swift');
  const cases = JSON.parse(readFileSync(new URL('../subscription-permission-cases.json', import.meta.url), 'utf8'));
  for (const row of cases) {
    assert.ok(swift.includes(`.init("${row.en}", "${row.zh}")`), row.id);
  }
});

test('a change to a Deck click fixture alone runs the browser spec, which reads the native test’s file (#4286)', () => {
  const workflow = readFileSync(new URL('../../../../.github/workflows/u11-cockpit.yml', import.meta.url), 'utf8');
  const watched = new RegExp(/^ +QUEUE_PATHS: (\^\(.+\))$/m.exec(workflow)[1]);
  const spec = readFileSync(new URL('../browser/deck-click-list.spec.mjs', import.meta.url), 'utf8');
  const mount = native('ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/NativeDeckMountTests.swift');
  const folder = 'ModelPlanAppIntegration/Tests/ModelPlanAppIntegrationTests/Fixtures/';
  assert.ok(spec.includes(`new URL('../../../native/${folder}', import.meta.url)`));
  for (const [name, type] of [['deck-click-list', 'json'], ['deck-lcd-probe', 'js']]) {
    assert.ok(spec.includes(`new URL('${name}.${type}', fixtures)`), name);
    assert.ok(mount.includes(`Bundle.module.url(forResource: "${name}", withExtension: "${type}")`), name);
    assert.match(`desktop/native/${folder}${name}.${type}`, watched);
  }
});

test('only the Quota Bar drag states use hand pointers (#3302, #4084)', () => {
  const root = new URL('../../../native/', import.meta.url);
  for (const folder of ['ModelPlanCockpitWeb/Sources/', 'ModelPlanTEShell/Sources/', 'ModelPlanAppIntegration/Sources/', 'ModelPlanDock/Native/']) {
    const files = readdirSync(new URL(folder, root), { recursive: true }).filter(name => name.endsWith('.swift'));
    assert.ok(files.length > 5, folder);
    for (const name of files) {
      const source = native(folder + name);
      if (folder + name === 'ModelPlanDock/Native/DockInstrumentView.swift') {
        assert.deepEqual(source.split('\n').filter(line => /\b(?:openHand|closedHand|pointingHand)\b/.test(line)).map(line => line.trim()), [
          'if backgroundDragDelegate?.isBackgroundMoving == true{NSCursor.closedHand.set()}',
          'else if isPainted(atLocal: point), backgroundDragDelegate?.backgroundCanDrag(local: point) == true{NSCursor.openHand.set()}',
          'if handler.isBackgroundMoving{NSCursor.closedHand.set()}',
          'if handler.isBackgroundMoving{NSCursor.closedHand.set()}'
        ]);
      } else assert.doesNotMatch(source, /\b(?:openHand|closedHand|pointingHand)\b/, folder + name);
    }
  }
});

test('the five surfaces use one menu definition and the former lists and labels are gone (#3303)', () => {
  const app = 'ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';
  const web = 'ModelPlanCockpitWeb/Sources/ModelPlanCockpitWeb/';
  const root = new URL('../../../native/', import.meta.url);
  // #4671 brings one former line back, Find Quota Bar in the menu bar icon's menu: these two lines and no others.
  const restored = { [app + 'SurfaceMenu.swift']: [
    'case .findQuotaBar: return EngineRowsText.findQuotaWidget\n',
    'case .findQuotaBar: id = "status.findQuotaWidget"\n'
  ] };
  for (const folder of [app, web]) {
    for (const file of readdirSync(new URL(folder, root)).filter(name => name.endsWith('.swift'))) {
      let source = native(folder + file);
      for (const line of restored[folder + file] ?? []) {
        assert.equal(source.split(line).length, 2, line);
        source = source.replace(line, '');
      }
      assert.doesNotMatch(source, /\b(?:CockpitContextMenu|CockpitMenuTarget|StatusMenuRangeSelector|MenuRangeSummary|teStatusMenu|cockpitPlacementMenuItems|rangeTotalLine)\b/, file);
      assert.doesNotMatch(source, /Attach to menu bar|Float as window|Reset Position|Quota Bar Size|Find Quota Bar|Bring Deck Back|"(?:贴在菜单栏|独立窗口|重置位置|额度条大小|找回完整面板)"/, file);
      assert.doesNotMatch(source, /SettingsText\("Find Quota Bar"|EngineRowsText\.(?:findQuotaWidget|attachToMenuBar|resetPosition|widgetSize|rangeSelector|cockpitMenu)/, file);
      assert.doesNotMatch(source, /status\.(?:range|attachToMenuBar|findQuotaWidget|resetPosition)|deck\.menu\.size|dock\.menu\.quit/, file);
    }
  }
  assert.match(native(app + 'CommunityCockpitApplicationFactory.swift'), /SurfaceMenu\.deck\(moved: page\.isAwayFromMark\)/);
  assert.match(native(app + 'StaticDockPreviewHost.swift'), /SurfaceMenu\.widget\.items/);
  assert.match(native(app + 'EngineDockMenuApplication.swift'), /SurfaceMenu\.status\(hasUpdate: update != nil, quotaBarOn: widgetShown,\s*recovery: lifecyclePaused \? recovery : nil, problem: problem\)/);
  const host = native(app + 'EngineDockMenuApplication.swift');
  assert.match(host, /let surface = SurfaceMenu\.application/);
  assert.match(host, /windowMinimizeItem = NSMenuItem\(.*keyEquivalent: "m"\)/);
  assert.doesNotMatch(host + native(app + 'EngineRowsText.swift'), /Close Window|关闭窗口|applicationMinimizeItem|closeCockpit|closeWindow/);
  assert.doesNotMatch(host, /Close Deck|收起大面板/);
  assert.match(native(app + 'EngineRowsText.swift'), /static let closeDeck = SettingsText\("Close Deck", "收起大面板"\)/);
  assert.match(native(app + 'SurfaceMenu.swift'), /case \.dockIcon\(let deckOpen\):\s*return deckOpen \? \[\.closeDeck\] : \[\]/);
  assert.match(host, /func applicationDockMenu\([\s\S]*?SurfaceMenu\.dockIcon\(deckOpen: canCloseDeckFromDock\)/);
  assert.match(host, /private func closeDeckFromDock\(\) \{\s*guard canCloseDeckFromDock else \{ return \}[\s\S]*?owner\.closeThroughInputOwner\(\)[\s\S]*?console\?\.requestClose\(\)/);
  assert.match(native(web + 'CockpitWindowController+Input.swift'), /guard window != nil, !ending, !closing, !deckInputOwned else \{ return nil \}/);
  assert.match(native(app + 'SurfaceMenu.swift'), /case \.application:\s*return \[\.about, \.settings, \.close, \.separator, \.quit\]/);
  assert.match(native(web + 'CockpitWindowInput.swift'), /override func performClose[\s\S]*?onOwnedClose\?\(\)[\s\S]*?else if let onHideRequest \{ onHideRequest\(\) \}/);
  assert.match(native(app + 'SurfaceMenu.swift'), /keyEquivalent: "w", selector: #selector\(NSWindow\.performClose\(_:\)\)/);
  assert.match(native(app + 'TEGlanceWindow.swift'), /override func performClose\(_ sender: Any\?\) \{ onDismiss\?\(\) \}/);
  assert.doesNotMatch(native(app + 'TEEntryRouter.swift'), /\bmenuClose\b/);
  assert.doesNotMatch(native(app + 'SurfaceMenu.swift'), /SettingsText\(/);
});

test('Find Quota Bar is a line of the menu bar icon menu only, while the Quota Bar is on (#4671)', () => {
  const app = 'ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';
  const menu = native(app + 'SurfaceMenu.swift');
  // Directly below Show Quota Bar, and only with the bar on.
  assert.match(menu, /rows \+= \[\.openDeck, \.openGlance, \.showQuotaBar\]\s*if quotaBarOn \{ rows\.append\(\.findQuotaBar\) \}/);
  assert.equal(menu.match(/rows\.append\(\.findQuotaBar\)|\[[^\]]*\.findQuotaBar[^\]]*\]/g).length, 1, 'no other surface lists it');
  const host = native(app + 'EngineDockMenuApplication.swift');
  assert.match(host, /actions: addingStatusFind\(to: actions, offered: widgetShown\)/);
  // The line is never disabled: Find runs while readings are paused too, and so does its shortcut.
  assert.match(host, /!lifecyclePaused \|\| action == \.toggleDock \|\| inLaunchPause/);
  const find = native(app + 'EngineDockMenuApplication+Help.swift').split('func findQuotaWidget() {')[1];
  assert.doesNotMatch(find, /!(?:self\.)?lifecyclePaused/);
  assert.match(find, /allowDockPresentation\(forFind: true\)/);
  assert.match(native(app + 'EngineDockMenuApplication+Help.swift'), /func addingStatusFind\([\s\S]*?guard offered else \{ return actions \}[\s\S]*?actions\[\.findQuotaBar\] = \{ \[weak self\] in\s*guard let self, self\.teStatusInputOwner == nil else \{ return \}\s*self\.findQuotaWidget\(\)/);
  for (const file of ['CommunityCockpitApplicationFactory.swift', 'StaticDockPreviewHost.swift']) {
    assert.doesNotMatch(native(app + file), /findQuotaBar|findQuotaWidget/, file);
  }
  assert.match(native(app + 'EngineRowsText.swift'), /static let findQuotaWidget = SettingsText\(\s*WireCatalogue\.sentence\("widget\.findQuotaBar", locale: SettingsLanguage\.english\.rawValue\)!,\s*WireCatalogue\.sentence\("widget\.findQuotaBar", locale: SettingsLanguage\.chinese\.rawValue\)!\)/);
  const words = JSON.parse(readFileSync(new URL(
    '../../../../cli/internal/catalogue/i18n/messages/widget/widget.findQuotaBar.json', import.meta.url), 'utf8'));
  assert.deepEqual(words, { en: 'Find Quota Bar', 'zh-CN': '找到额度条' });
  // Find moves nothing, so the shortcut's note says that it shows where the bar is.
  assert.match(native(app + 'TEGeneralSection.swift'), /note: t\("额度条被挡住或找不到时，指出它在哪里", "Shows where it is when covered or lost"\)/);
});

test('the Deck only supplies an Open Glance action while the host is available (#3303)', () => {
  const app = 'ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';
  const factory = native(app + 'CommunityCockpitApplicationFactory.swift');
  const host = native(app + 'EngineDockMenuApplication.swift');
  assert.match(factory, /owner\.canOpenGlance = .*application\?\.canOpenGlanceFromDeck/);
  const start = factory.indexOf('func makeContextMenu(');
  const deck = factory.slice(start, factory.indexOf('return menu', start));
  assert.match(deck, /var actions: \[SurfaceMenu\.Key: \(\) -> Void\] = \[/);
  assert.doesNotMatch(deck, /\.openGlance\s*:/);
  assert.match(deck, /if canOpenGlance\(\) \{\s*actions\[\.openGlance\] = \{ \[weak self, weak page\] in\s*if page\?\.deckInputOwned == false \{ self\?\.openGlance\?\(\) \}\s*\}\s*\}/);
  assert.match(deck, /surface\.items\(language: .*actions: actions\)/);
  assert.match(host, /var canOpenGlanceFromDeck: Bool \{\s*[^}]*teGlance != nil/);
  assert.match(host, /func openGlanceFromDeck\(\) \{\s*guard canOpenGlanceFromDeck else/);
});

test('a changed acceptance seed reaches the browser specs through its hash', () => {
  const text = native('verification/walkthrough/seed-acceptance.json');
  assert.equal(createHash('sha256').update(text).digest('hex'), acceptanceSeedHash, 'seed-acceptance.json changed: update its hash in native-values.mjs');
});

test('no browser spec or its helper reads Swift source', () => {
  const root = new URL('../', import.meta.url);
  // Every folder but unit/: a spec can import a helper from any of them (#3212).
  const files = readdirSync(root, { recursive: true }).filter(name => name.endsWith('.mjs') && !name.startsWith('unit/'));
  for (const name of ['browser/te-unproven.spec.mjs', 'fidelity/fixtures.mjs']) {
    assert.ok(files.includes(name), name + ': the specs and their helpers are still where this looks');
  }
  // A path (`x.swift`) or an extension pattern (`(swift|ts)`); comments may name Swift files.
  const reading = files.filter(name => readFileSync(new URL(name, root), 'utf8').split('\n')
    .some(line => !/^\s*(\/\/|\/?\*)/.test(line) && /\\?\.swift\b|[(|]swift[|)]/.test(line)));
  assert.deepEqual(reading, [], 'put the check in unit/: a native-only change runs no browser shard');
});

test('#2014 the slow factor for review recordings is off by default and applied once to each Glance timing', () => {
  // Swift does not run in this suite, so this reads the source: every line that uses the factor, as a whole.
  const desktop = new URL('../../../', import.meta.url);
  const sources = directory => readdirSync(new URL(directory, desktop), { recursive: true })
    .filter(name => /\.(swift|ts)$/.test(name) && !/(^|\/)(Tests|\.build|node_modules)\//.test(name))
    .map(name => [directory + name, readFileSync(new URL(directory + name, desktop), 'utf8')]);
  const all = [...sources('native/'), ...sources('cockpit/src/')];
  const glance = 'native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/TEGlance';
  const using = (pattern, name) => all.find(([file]) => file === name)[1].split('\n').map(line => line.trim())
    .filter(line => pattern.test(line) && !line.startsWith('//'));
  assert.deepEqual(all.filter(([, text]) => /\bslowFactor\b|\btok26\.slow\b/.test(text)).map(([name]) => name), [glance + 'Window.swift']);
  assert.deepEqual(using(/\bslowFactor\b/, glance + 'Window.swift'), [
    'var slowFactor: Double = 1',
    'DispatchQueue.main.asyncAfter(deadline: .now() + Self.contentWaitSeconds * slowFactor) { [weak self] in',
    'let seconds = TEGlanceMotion.duration(opening: opening, from: from, reduceMotion: reduce, slow: slowFactor)',
    'back.duration = Self.springBackSeconds * slowFactor',
  ]);
  // Reduce Motion adds no spring-back: the one line that adds it is gated, as a zero duration would still animate.
  assert.deepEqual(using(/\.add\(back\b/, glance + 'Window.swift'), [
    'if !environment.reduceMotion() { layer.add(back, forKey: "te.glance.spring") }',
  ]);
  // The open and close duration takes the factor once; progress only passes it on to that duration.
  const geometry = using(/\bslow\b/, glance + 'Geometry.swift');
  assert.equal(geometry.length, 4);
  assert.match(geometry[0], /^static func duration\(.*slow: Double = 1\) -> Double \{$/);
  assert.equal(geometry[1], 'return remaining == 0 ? 0 : full * max(0.4, remaining) * slow');
  assert.match(geometry[2], /^static func progress\(.*slow: Double = 1\) -> CGFloat \{$/);
  assert.equal(geometry[3], 'let length = duration(opening: opening, from: from, reduceMotion: reduceMotion, slow: slow)');
});

test('#4268 the native Deck holds the fixed key names of the page’s first frame, and no other word', () => {
  // browser/te-fixed-keys.spec.mjs holds this record to the page.
  const recorded = JSON.parse(readFileSync(new URL('../deck-first-frame-legends.json', import.meta.url), 'utf8'));
  const swift = native('ModelPlanTEShell/Sources/ModelPlanShellInterface/HardwareFixedLegends.generated.swift');
  for (const [locale, name] of [['en', 'en'], ['zh-CN', 'zhCN']]) {
    const rows = swift.split(`let ${name}: [HardwareLegend] = [\n`)[1].split('\n  ]')[0].split('\n').map(line => {
      const [, partId, text, icon] = line.match(/^    \.init\(partId: "([^"]*)", text: "([^"]*)"(?:, icon: "([^"]*)")?\),$/);
      return { partId, text, ...(icon ? { icon } : {}) };
    });
    // Every other print comes from an account, a reading or its order.
    const fixed = recorded[locale].filter(({ partId }) => !/^key-(sub|model)-/.test(partId));
    const byPart = (a, b) => a.partId.localeCompare(b.partId);
    assert.equal(fixed.length, 11);
    assert.deepEqual(rows.sort(byPart), fixed.sort(byPart), locale);
  }
});
