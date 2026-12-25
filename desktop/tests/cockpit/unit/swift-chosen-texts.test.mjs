// SPDX-License-Identifier: MIT
// #3314 (step 1 of #3278, ADR 0002): the engine should decide what a subscription says, and the app should draw it. This
// counts the texts Swift still chooses by itself, so that the number only goes down. It reads source text only.
//
// WHAT IS COUNTED, per Swift file, comments left out:
//   1. every string literal that holds a Chinese character: a sentence written in Swift, one per Chinese half of a
//      Chinese/English pair, however the pair is picked (`english ? …`, `both(…)`, `SettingsText(…)`, a `switch`);
//   2. every read of a member of one of the Swift word tables named in TABLES (`WidgetCardText.usedUp`): a sentence
//      written elsewhere in Swift and chosen here.
// A file also counts its extensions (`Name+Part.swift` beside `Name.swift`). The numbers are in swift-chosen-texts.json.
// NOT counted: English with no Chinese half, a language pick between two texts the engine sent (`value.en`/`value.zh`),
// and files that SURFACES does not list. A listed file can hold words of the app's own (menu commands, alerts); the rule
// cannot tell them apart, so they are in its number.
//
// The 44 and 19 of the issue were the lines with `english ?` in EngineDockContentProvider and CommunityUnboundDockRows.
// That rule misses `both(…)` and the word tables, so the numbers here are others.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';

const APP = 'ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';
const SETTINGS = 'ModelPlanSettings/Sources/ModelPlanSettings/';
const LOGIC = 'ModelPlanDock/Logic/';
const NATIVE = 'ModelPlanDock/Native/';

// Paths under desktop/native/. Each file is listed once, under the surface it mostly serves: the card and the menu draw
// the same rows, and StaticDockPreviewHost hosts the widget and also writes the headline of its hover card.
const SURFACES = {
  widget: [
    APP + 'StaticDockPreviewHost.swift', APP + 'TEWidgetMediumFace.swift', APP + 'WidgetEmptyReason.swift',
    NATIVE + 'DockInstrumentView.swift', NATIVE + 'DockTEStrip.swift', NATIVE + 'TEWidgetFace.swift',
    LOGIC + 'DockBindingWindow.swift', LOGIC + 'TEWidgetCaption.swift', LOGIC + 'TEWidgetReturnTime.swift',
  ],
  hoverCard: [
    APP + 'EngineDockContentProvider.swift', APP + 'CommunityUnboundDockRows.swift', APP + 'CommunityDockObservation.swift',
    APP + 'EngineResetEventWording.swift', SETTINGS + 'WidgetCardText.swift', LOGIC + 'DockCardContent.swift',
    LOGIC + 'DockInstrumentModel.swift', LOGIC + 'DockNextBlock.swift', LOGIC + 'RunOutWording.swift',
    NATIVE + 'DockCardView.swift',
  ],
  menus: [
    APP + 'EngineDockMenuApplication.swift', APP + 'EngineDockMenuComposition.swift', APP + 'CommunityMenuBar.swift',
    APP + 'EngineMenuBarTitle.swift', APP + 'MenuAlertLine.swift', APP + 'ProviderDiagnosticSummary.swift',
    SETTINGS + 'AlertSentence.swift',
  ],
};
const TABLES = ['AlertSentence', 'EngineRowsText', 'ReaderCauseTable', 'ReadingLadder', 'RunOutWording', 'TEWidgetCaption',
  'TEWidgetCardWords', 'TEWidgetOverage', 'TEWidgetTime', 'WidgetCardText'];
// Members of those tables that map an id and hand back no words.
const NOT_WORDS = ['canonical', 'outsideSettings'];
const tableRead = new RegExp(`\\b(?:${TABLES.join('|')})\\.(?!(?:${NOT_WORDS.join('|')})\\b)[a-z]\\w*`, 'g');

/** Splits Swift source into the text of its string literals and the code around them; comments belong to neither. */
function scanSwift(source) {
  const literals = [];
  let code = '';
  let at = 0;
  const match = pattern => { pattern.lastIndex = at; return pattern.exec(source); };
  const blockComment = () => {
    let depth = 0;
    do {
      const mark = match(/\/\*|\*\//g);
      assert.ok(mark, 'unterminated block comment');
      depth += mark[0] === '/*' ? 1 : -1;
      at = mark.index + 2;
    } while (depth > 0);
  };
  // Reads code to the end of the file, or to the `)` that closes an interpolation.
  const readCode = interpolation => {
    let depth = 0;
    while (at < source.length) {
      if (source.startsWith('//', at)) { while (at < source.length && source[at] !== '\n') at++; continue; }
      if (source.startsWith('/*', at)) { blockComment(); continue; }
      const open = match(/(#*)("""|")/y);
      if (open) { readString(open[1], open[2]); code += '""'; continue; }
      const char = source[at++];
      if (interpolation && char === '(') depth++;
      if (interpolation && char === ')' && depth-- === 0) return;
      code += char;
    }
  };
  const readString = (hashes, quote) => {
    at += hashes.length + quote.length;
    const end = quote + hashes, escape = '\\' + hashes;
    let text = '';
    while (!source.startsWith(end, at)) {
      // A misreading must fail loudly, never count less.
      assert.ok(at < source.length && (quote === '"""' || source[at] !== '\n'), 'unterminated string literal near: ' + text.slice(0, 80));
      if (source.startsWith(escape, at)) {
        at += escape.length;
        if (source[at] === '(') { at++; readCode(true); continue; }
      }
      text += source[at++];
    }
    at += end.length;
    literals.push(text);
  };
  readCode(false);
  return { literals, code };
}

function countChosen(source) {
  const { literals, code } = scanSwift(source);
  return literals.filter(text => /\p{Script=Han}/u.test(text)).length + (code.match(tableRead) ?? []).length;
}

/** Empty when every number is exact; else one line per file that says what to do. */
function problems(now, written) {
  return [...new Set([...Object.keys(now), ...Object.keys(written)])].flatMap(file => {
    const is = now[file], was = written[file];
    if (is === was) return [];
    if (is === undefined) return [`${file}: has a number but is not in SURFACES; remove the number`];
    if (was === undefined) return [`${file}: is in SURFACES but has no number; write ${is}`];
    return is > was
      ? [`${file}: ${is} texts chosen in Swift, the number is ${was}. Let the engine send the new text (ADR 0002); do not raise the number.`]
      : [`${file}: ${is} texts chosen in Swift, the number is ${was}. Lower the number to ${is}.`];
  });
}

const native = new URL('../../../native/', import.meta.url);
function countFile(path) {
  const slash = path.lastIndexOf('/') + 1, folder = path.slice(0, slash), stem = path.slice(slash, -'.swift'.length);
  const extensions = readdirSync(new URL(folder, native)).filter(name => name.startsWith(stem + '+') && name.endsWith('.swift'));
  return [path, ...extensions.map(name => folder + name)]
    .reduce((sum, file) => sum + countChosen(readFileSync(new URL(file, native), 'utf8')), 0);
}

test('the texts Swift chooses by itself are exactly the numbers beside this test, surface by surface (#3314)', () => {
  const written = JSON.parse(readFileSync(new URL('swift-chosen-texts.json', import.meta.url), 'utf8'));
  assert.deepEqual(Object.keys(written), Object.keys(SURFACES), 'the surfaces of swift-chosen-texts.json');
  const listed = Object.values(SURFACES).flat();
  assert.equal(new Set(listed).size, listed.length, 'a file is listed under one surface only');
  const found = Object.entries(SURFACES).flatMap(([surface, files]) =>
    problems(Object.fromEntries(files.map(file => [file, countFile(file)])), written[surface]).map(line => `${surface}: ${line}`));
  assert.deepEqual(found, []);
});

const synthetic = `
  let title = english ? "Used up" : "已用完"
  func both(_ en: String, _ zh: String) -> String { english ? en : zh }
  let next = both("Check Settings", "在设置检查")
  let line = WidgetCardText.reading.value(language)
`;

test('one more choice is red, and one fewer is red until the number is lowered (synthetic source)', () => {
  const written = { 'Synthetic.swift': countChosen(synthetic) };
  assert.equal(written['Synthetic.swift'], 3);
  assert.deepEqual(problems({ 'Synthetic.swift': countChosen(synthetic) }, written), []);
  for (const choice of ['let more = english ? "Paid" : "按量付费"', 'let more = both("Old", "旧读数")',
    'let more = WidgetCardText.usedUp.value(language)']) {
    const [line, ...rest] = problems({ 'Synthetic.swift': countChosen(synthetic + choice) }, written);
    assert.match(line ?? '', /4 texts chosen in Swift, the number is 3\. Let the engine send/, choice);
    assert.deepEqual(rest, []);
  }
  const fewer = countChosen(synthetic.replace('let line = WidgetCardText.reading.value(language)', ''));
  assert.match(problems({ 'Synthetic.swift': fewer }, written)[0] ?? '', /Lower the number to 2\./);
});

test('the counter reads Swift as Swift: comments are no texts, interpolations are read (#3314)', () => {
  assert.equal(countChosen('// "注释" WidgetCardText.today\n/// "注释"\n/* "注释" /* 里面 */ "注释" */'), 0);
  assert.equal(countChosen('let url = "https://example.invalid/*"; let next = "下一步"'), 1);
  assert.equal(countChosen('let a = "quote \\" // 不是注释"'), 1);
  assert.equal(countChosen('let a = "\\(english ? "used" : "用完") of \\(WidgetCardText.today.value(language))"'), 2);
  assert.equal(countChosen('let a = """\n第一行 "引号"\n第二行\n"""\nlet b = #"原样 "引号" \\(不是代码)"#'), 2);
  assert.equal(countChosen('let id = ReaderCauseTable.canonical(tool); let w: WidgetCardText.Age; let t = row.name.zh'), 0);
  assert.throws(() => countChosen('let a = "开着'), /unterminated string literal/);
});
