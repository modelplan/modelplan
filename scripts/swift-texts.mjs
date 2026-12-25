#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// #3314 (step 1 of #3278, ADR 0002): the engine should decide what a subscription says, and the app should draw it. A pull
// request may not add to the texts Swift chooses by itself. This counts them at the base and at the head with one counter
// and compares each surface. No number is stored, so two changes that each remove or keep texts never collide.
//
//   node scripts/swift-texts.mjs [<event file>]     run in the repository root; reads commits, not the working tree
//   SWIFT_TEXTS_BASE       the base commit; default: the merge base with origin/main. An unreadable base is red.
//   SWIFT_TEXTS_BODY_FILE  without an event file: a draft of the pull request body
//
// WHAT IS COUNTED, per Swift file, comments left out:
//   1. every string literal that holds a Chinese character: a sentence written in Swift, one per Chinese half of a
//      Chinese/English pair, however the pair is picked (`english ? …`, `both(…)`, `SettingsText(…)`, a `switch`);
//   2. every read of a member of one of the Swift word tables named in TABLES (`WidgetCardText.usedUp`): a sentence
//      written elsewhere in Swift and chosen here. A member that hands back no words is not one: a static member the
//      table declares as a yes/no, a number, a date or a colour (found in the declaration), or one of NOT_WORDS.
// A file also counts its extensions (`Name+Part.swift` beside `Name.swift`). A surface is the sum of its files.
// NOT counted: English with no Chinese half, a language pick between two texts the engine sent (`value.en`/`value.zh`),
// and files that SURFACES does not list. A listed file can hold words of the app's own (menu commands, alerts); the rule
// cannot tell them apart, so they are in the count.
//
// WHAT IS RED: a surface with more texts than at the base. A surface that needs more for a short time says so in one line
// of the pull request body, and then has to grow by exactly that number:
//   Swift-texts: +<n> <widget|hover card|menus>, <reason>
// A listed file renamed to a name that is not listed is still counted in its surface for that change, so its texts do not
// leave the count without leaving the app; a warning asks to list the new name.
//
// MERGE GROUP: the queue builds one merge commit per entry on top of the entry ahead, so base_sha..HEAD is the change of
// the one pull request the group's ref names (pr-<n>-…), and the current body of that pull request is the one read. The
// entries ahead are part of the base; each was judged in its own group, with its own body. A change without Swift sources
// cannot grow a surface, so its group asks GitHub nothing.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ownNumbers } from './repair-marks.mjs';

const NATIVE_ROOT = 'desktop/native/';
const APP = 'ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/';
const SETTINGS = 'ModelPlanSettings/Sources/ModelPlanSettings/';
const LOGIC = 'ModelPlanDock/Logic/';
const NATIVE = 'ModelPlanDock/Native/';

// Paths under desktop/native/. Each file is listed once, under the surface it mostly serves: the card and the menu draw
// the same rows, and StaticDockPreviewHost hosts the widget and also writes the headline of its hover card.
export const SURFACES = {
  widget: [
    APP + 'StaticDockPreviewHost.swift', APP + 'TEWidgetMediumFace.swift', APP + 'WidgetEmptyReason.swift',
    NATIVE + 'DockInstrumentView.swift', NATIVE + 'DockTEStrip.swift', NATIVE + 'TEWidgetFace.swift',
    LOGIC + 'DockBindingWindow.swift', LOGIC + 'TEWidgetCaption.swift', LOGIC + 'TEWidgetReturnTime.swift',
    APP + 'CommunityReaderFactsBinding.swift',
  ],
  'hover card': [
    APP + 'EngineDockContentProvider.swift', APP + 'CommunityUnboundDockRows.swift', APP + 'CommunityDockObservation.swift',
    APP + 'EngineResetEventWording.swift', SETTINGS + 'WidgetCardText.swift', LOGIC + 'DockCardContent.swift',
    LOGIC + 'DockInstrumentModel.swift', LOGIC + 'DockNextBlock.swift', LOGIC + 'RunOutWording.swift',
    NATIVE + 'DockCardView.swift', APP + 'APIBalanceRing.swift', APP + 'CommunityReaderReason.swift',
  ],
  menus: [
    APP + 'EngineDockMenuApplication.swift', APP + 'EngineDockMenuComposition.swift', APP + 'CommunityMenuBar.swift',
    APP + 'EngineMenuBarTitle.swift', APP + 'MenuAlertLine.swift', APP + 'ProviderDiagnosticSummary.swift',
    SETTINGS + 'AlertSentence.swift',
  ],
};
const TABLES = ['AlertSentence', 'EngineRowsText', 'ReaderCauseTable', 'ReadingLadder', 'RunOutWording', 'TEWidgetCaption',
  'TEWidgetCardWords', 'TEWidgetOverage', 'TEWidgetTime', 'WidgetCardText'];
// Members of those tables that hand back an id, a key, a set of codes, a colour or an age, never words.
const NOT_WORDS = ['AlertSentence.causeKey', 'AlertSentence.notUnreadable', 'ReaderCauseTable.canonical', 'ReaderCauseTable.outsideSettings',
  'RunOutWording.textHex', 'RunOutWording.textRGB', 'RunOutWording.tone', 'WidgetCardText.age'];
const tableRead = new RegExp(`\\b(?:${TABLES.join('|')})\\.(?!self\\b)[a-z]\\w*`, 'g');
const PLAIN = 'Bool|Int|Double|Float|CGFloat|TimeInterval|Date|Color|NSColor';

/** Splits Swift source into the text of its string literals and the code around them; comments belong to neither. */
function scanSwift(source) {
  const literals = [];
  let code = '';
  let at = 0;
  const match = pattern => { pattern.lastIndex = at; return pattern.exec(source); };
  const misread = what => { throw new Error(what); };
  const blockComment = () => {
    let depth = 0;
    do {
      const mark = match(/\/\*|\*\//g) ?? misread('unterminated block comment');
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
      // A regex literal may hold a quote: `#/…/#`, or `/…/` where a value begins.
      const regex = source[at] === '#' ? match(/(#+)\/[\s\S]*?\/\1/y)
        : source[at] === '/' && /(?:^|[=(,:[{};!&|?]|\breturn)$/.test(code.slice(-200).trimEnd()) ? match(/\/(?![\s)])(?:\\.|[^/\\\n])+\//y) : null;
      if (regex) { at += regex[0].length; code += '""'; continue; }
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
      if (at >= source.length || (quote !== '"""' && source[at] === '\n')) misread('unterminated string literal near: ' + text.slice(0, 80));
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

// The static members of a table, declared in `source`, that hold or return a PLAIN type: `Table.member`.
function plainMembers(source) {
  const { code } = scanSwift(source);
  const found = [];
  for (const opened of code.matchAll(new RegExp(`\\b(?:enum|struct|class|extension)\\s+(${TABLES.join('|')})\\b[^{]*\\{`, 'g'))) {
    const from = opened.index + opened[0].length;
    let at = from;
    for (let depth = 1; at < code.length && depth; at++) depth += code[at] === '{' ? 1 : code[at] === '}' ? -1 : 0;
    const plain = new RegExp(`\\bstatic\\s+(?:func\\s+(\\w+)[^{}]*?->\\s*(?:${PLAIN})\\??\\s*\\{|(?:let|var)\\s+(\\w+)\\s*(?::\\s*(?:${PLAIN})\\b|=\\s*(?:-?\\d|true\\b|false\\b)))`, 'g');
    for (const member of code.slice(from, at).matchAll(plain)) found.push(`${opened[1]}.${member[1] ?? member[2]}`);
  }
  return found;
}

export function countChosen(source, notWords = new Set(NOT_WORDS)) {
  const { literals, code } = scanSwift(source);
  return literals.filter(text => /\p{Script=Han}/u.test(text)).length + (code.match(tableRead) ?? []).filter(read => !notWords.has(read)).length;
}

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
const filesAt = (root, rev) => new Set(git(root, 'ls-tree', '-r', '-z', '--name-only', rev, '--', NATIVE_ROOT)
  .split('\0').filter(Boolean).map(path => path.slice(NATIVE_ROOT.length)));

// `parse` of one committed file; a misread names the file.
function read(root, key, parse) {
  const source = git(root, 'show', key);
  try { return parse(source); } catch (error) { throw new Error(`${key}: ${error.message}`); }
}

// NOT_WORDS plus what the tables declare at either commit: one set, so that both are counted alike.
function notWordsAt(root, revs) {
  const notWords = new Set(NOT_WORDS);
  for (const rev of revs) {
    let declaring = '';
    try {
      declaring = git(root, 'grep', '-l', '-z', '-E', `(enum|struct|class|extension)[[:space:]]+(${TABLES.join('|')})`, rev, '--', `${NATIVE_ROOT}*.swift`);
    } catch (error) {
      if (error.status !== 1) throw error; // 1: no file declares a table
    }
    for (const key of declaring.split('\0').filter(Boolean)) for (const member of read(root, key, plainMembers)) notWords.add(member);
  }
  return notWords;
}

// The files of `present` that a surface counts: its listed files and their extensions.
function surfaceFiles(listed, present) {
  return [...present].filter(path => listed.some(file => {
    const stem = file.slice(0, -'.swift'.length);
    return path === file || (path.startsWith(stem + '+') && path.endsWith('.swift') && !path.slice(stem.length).includes('/'));
  }));
}

// The renames of this change, new path -> old path, both under desktop/native/.
function renames(root, base, head) {
  const fields = git(root, 'diff', '--name-status', '-z', '-M', '--diff-filter=R', base, head, '--', NATIVE_ROOT).split('\0').filter(Boolean);
  const found = new Map();
  for (let i = 0; i + 2 < fields.length; i += 3) found.set(fields[i + 2].slice(NATIVE_ROOT.length), fields[i + 1].slice(NATIVE_ROOT.length));
  return found;
}

// The `Swift-texts:` lines of a body: the number each surface may grow by, and the lines that are not readable.
export function declared(body) {
  const prose = String(body ?? '').replace(/<!--[\s\S]*?-->/g, ' ').replace(/(```|~~~)[\s\S]*?\1/g, ' ');
  const allowed = new Map(), unreadable = [];
  const form = new RegExp(`^ {0,3}Swift-texts:\\s*\\+([1-9]\\d*)\\s+(${Object.keys(SURFACES).join('|')})\\s*,\\s*\\S.*$`);
  for (const line of prose.split(/\r?\n/)) {
    if (!/^ {0,3}Swift-texts\s*:/i.test(line)) continue; // indented further is a Markdown code block
    const found = form.exec(line);
    if (found && !allowed.has(found[2])) allowed.set(found[2], Number(found[1]));
    else unreadable.push(line.trim());
  }
  return { allowed, unreadable };
}

const signed = number => (number > 0 ? '+' : '') + number;

/** Empty when the change is allowed; else one line per refusal. Throws when a commit cannot be read. `warnings` collects
 *  what is worth a look but refuses nothing. */
export function judge(root, base, head, body, warnings = []) {
  for (const rev of [base, head]) git(root, 'rev-parse', '--verify', `${rev}^{commit}`);
  const before = filesAt(root, base), after = filesAt(root, head), renamed = renames(root, base, head);
  const notWords = notWordsAt(root, [base, head]);
  const counts = new Map();
  const count = (rev, path) => {
    const key = `${rev}:${NATIVE_ROOT}${path}`;
    if (!counts.has(key)) counts.set(key, read(root, key, source => countChosen(source, notWords)));
    return counts.get(key);
  };
  const listed = Object.values(SURFACES).flat();
  const { allowed, unreadable } = declared(body);
  const found = unreadable.map(line => `unreadable or repeated line in the pull request body: ${JSON.stringify(line)}. Write it as: Swift-texts: +<n> <${Object.keys(SURFACES).join('|')}>, <reason>`);
  // Renames of a listed file to a name no surface lists.
  const unlisted = [...renamed].filter(([to, from]) => to.endsWith('.swift') && !surfaceFiles(listed, [to]).length && surfaceFiles(listed, [from]).length);
  for (const [to, from] of unlisted) {
    if (count(head, to) > 0) warnings.push(`${from} was renamed to ${to}: list the new name in SURFACES (scripts/swift-texts.mjs), or its texts are not counted from the next change on.`);
  }
  for (const [surface, files] of Object.entries(SURFACES)) {
    const now = [...surfaceFiles(files, after), ...unlisted.filter(([, from]) => surfaceFiles(files, [from]).length).map(([to]) => to)];
    // A file that was renamed into a listed name is counted at the base under its old name, unless a surface counts that already.
    const followed = now.map(path => renamed.get(path)).filter(path => path && before.has(path) && !surfaceFiles(listed, [path]).length);
    const was = [...new Set([...surfaceFiles(files, before), ...followed])];
    const total = now.reduce((sum, path) => sum + count(head, path), 0);
    const atBase = was.reduce((sum, path) => sum + count(base, path), 0);
    const delta = total - atBase, n = allowed.get(surface);
    if (n === undefined ? delta <= 0 : delta === n) continue;
    if (n !== undefined) {
      found.push(`${surface}: the body says +${n}, the surface changed by ${signed(delta)} (${total} texts, ${atBase} at the base). Write the exact number, or take the line out.`);
      continue;
    }
    const grown = now.map(path => [path, count(head, path) - (was.includes(renamed.get(path) ?? path) ? count(base, renamed.get(path) ?? path) : 0)])
      .filter(([, more]) => more > 0).map(([path, more]) => `${path} +${more}`);
    found.push(`${surface}: ${total} texts chosen in Swift, ${atBase} at the base (${grown.join(', ')}). Let the engine send the new text (ADR 0002). `
      + `If it has to stay for a while, say so in the pull request body: Swift-texts: +${delta} ${surface}, <reason>`);
  }
  return found;
}

// One read of the API, tried again when GitHub or the network fails for a moment.
async function get(url, token) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
      if (attempt === 3 || (response.status < 500 && response.status !== 429)) return response;
    } catch (error) {
      if (attempt === 3) throw error;
    }
    await new Promise(done => setTimeout(done, attempt * 1000));
  }
}

// The body that speaks for this change. A merge group event carries none, so the one of the entry its ref names is read now.
async function bodyOf(root, base, eventFile, env) {
  if (!eventFile) return env.SWIFT_TEXTS_BODY_FILE ? readFileSync(env.SWIFT_TEXTS_BODY_FILE, 'utf8') : '';
  const event = JSON.parse(readFileSync(eventFile, 'utf8'));
  if (!event.merge_group) {
    if (!event.pull_request) throw new Error('the event names no pull request');
    return event.pull_request.body ?? '';
  }
  if (!git(root, 'diff', '--name-only', base, 'HEAD', '--', `${NATIVE_ROOT}*.swift`)) return '';
  const [number] = ownNumbers(event);
  const response = await get(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/pulls/${number}`, env.GITHUB_TOKEN);
  if (!response.ok) throw new Error(`cannot read the body of #${number}: GitHub answered ${response.status}`);
  return (await response.json()).body ?? '';
}

async function main() {
  const root = process.cwd();
  const base = process.env.SWIFT_TEXTS_BASE || git(root, 'merge-base', 'origin/main', 'HEAD').trim();
  // %, CR and LF would end or alter a workflow command.
  const data = value => value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
  const warnings = [];
  const found = judge(root, base, 'HEAD', await bodyOf(root, base, process.argv[2], process.env), warnings);
  for (const line of warnings) console.log(`::warning title=Swift-chosen texts (#3314)::${data(line)}`);
  if (!found.length) {
    console.log(`Swift-chosen texts: no surface grew against ${base} beyond what the body declares.`);
    return;
  }
  for (const line of found) console.log(`::error title=Swift-chosen texts (#3314)::${data(line)}`);
  process.exitCode = 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch(error => {
    console.log(`::error title=Swift-chosen texts (#3314)::${String(error.message).replace(/[\r\n]+/g, ' ')}`);
    process.exitCode = 1;
  });
}
