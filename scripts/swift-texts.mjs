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
//      written elsewhere in Swift and chosen here. The members in NOT_WORDS hand back no words and are not counted.
// A file also counts its extensions (`Name+Part.swift` beside `Name.swift`). A surface is the sum of its files.
// NOT counted: English with no Chinese half, a language pick between two texts the engine sent (`value.en`/`value.zh`),
// and files that SURFACES does not list. A listed file can hold words of the app's own (menu commands, alerts); the rule
// cannot tell them apart, so they are in the count. A file that cannot be scanned, at the base or at the head, is left out
// of both counts with a warning: else it would redden every pull request, also the one that repairs it.
//
// #3435: subscription decisions in the three Dock files also have their own ceilings. Each file's base count is its
// limit, even with a Swift-texts declaration. A removal lowers that limit on the next comparison, with no saved baseline.
//
// WHAT IS RED: a surface with more texts than at the base. A surface that needs more for a short time says so in one line
// of the pull request body, and then has to grow by exactly that number:
//   Swift-texts: +<n> <widget|hover card|menus>, <reason>
// A listed file renamed to a name that is not listed is still counted in its surface for that change, so its texts do not
// leave the count without leaving the app; a warning asks to list the new name.
//
// MERGE GROUP: the queue builds one merge commit per entry on top of the entry ahead, so base_sha..HEAD is the change of
// the one pull request the group's ref names (pr-<n>-…). The entries ahead are part of the base; each was judged in its
// own group. The change is counted first, and the current body of that pull request is read only when a surface grew.
// After three failed reads the group passes with a warning: the same change was judged on its pull request.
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
    APP + 'StaticDockPreviewHost.swift', APP + 'TEWidgetTileFace.swift', APP + 'WidgetEmptyReason.swift',
    NATIVE + 'DockInstrumentView.swift', NATIVE + 'DockTEStrip.swift', NATIVE + 'TEWidgetFace.swift',
    LOGIC + 'DockBindingWindow.swift', APP + 'CommunityReaderFactsBinding.swift',
  ],
  'hover card': [
    APP + 'EngineDockContentProvider.swift', APP + 'CommunityUnboundDockRows.swift', APP + 'CommunityDockObservation.swift',
    APP + 'EngineResetEventWording.swift', SETTINGS + 'WidgetCardText.swift', LOGIC + 'DockCardContent.swift',
    LOGIC + 'DockInstrumentModel.swift', LOGIC + 'DockNextBlock.swift', LOGIC + 'RunOutWording.swift',
    NATIVE + 'DockCardView.swift', APP + 'APIBalanceRing.swift', APP + 'CommunityReaderReason.swift',
    LOGIC + 'TEWidgetCardWords.swift',
  ],
  menus: [
    APP + 'EngineDockMenuApplication.swift', APP + 'EngineDockMenuComposition.swift', APP + 'CommunityMenuBar.swift',
    APP + 'EngineMenuBarTitle.swift', APP + 'MenuAlertLine.swift', APP + 'ProviderDiagnosticSummary.swift',
    SETTINGS + 'AlertSentence.swift',
  ],
};
const TABLES = ['AlertSentence', 'EngineRowsText', 'ReaderCauseTable', 'ReadingLadder', 'RunOutWording', 'TEWidgetCaption',
  'TEWidgetCardWords', 'TEWidgetOverage', 'TEWidgetTime', 'WidgetCardText'];
// Members of those tables that hand back a yes/no, a number, an id, a key, a set of codes, a colour or an age, never words.
const NOT_WORDS = new Set(['AlertSentence.causeKey', 'AlertSentence.isUnreadable', 'AlertSentence.notOpen', 'AlertSentence.notUnreadable',
  'ReaderCauseTable.canonical', 'ReaderCauseTable.isGLM', 'ReaderCauseTable.outsideSettings', 'ReaderCauseTable.rowIsGLM',
  'ReaderCauseTable.rowIsKeyProvider', 'ReaderCauseTable.rowIsKiro', 'RunOutWording.textHex', 'RunOutWording.textRGB',
  'RunOutWording.tone', 'TEWidgetCardWords.timeLeft', 'WidgetCardText.age']);
const tableRead = new RegExp(`\\b(?:${TABLES.join('|')})\\.(?!self\\b)[a-z]\\w*`, 'g');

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
      // `"""` opens a multiline string only before a line break: `#"""#` is a raw string that holds one quote.
      const open = match(/(#*)("""(?=[ \t]*\r?\n)|")/y);
      if (open) {
        readString(open[1], open[2]);
        // Keep empty fallbacks distinct from local wording, without exposing literal contents as code.
        code += literals.at(-1) ? '"x"' : '""';
        continue;
      }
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
        // Spaces keep the code of one interpolation apart from its neighbours, or a table read loses its word boundary.
        if (source[at] === '(') { at++; code += ' '; readCode(true); code += ' '; continue; }
      }
      text += source[at++];
    }
    at += end.length;
    literals.push(text);
  };
  readCode(false);
  return { literals, code };
}

export function countChosen(source) {
  const { literals, code } = scanSwift(source);
  return chosenTexts(literals, code);
}

function chosenTexts(literals, code) {
  return literals.filter(text => /\p{Script=Han}/u.test(text)).length + (code.match(tableRead) ?? []).filter(read => !NOT_WORDS.has(read)).length;
}

const owners = new Map([
  [APP + 'EngineDockContentProvider.swift', 'cli/internal/rows/build.go'],
  [APP + 'CommunityUnboundDockRows.swift', 'cli/internal/rows/mapping.go'],
  [APP + 'StaticDockPreviewHost.swift', 'cli/internal/rows/quota_headline.go'],
]);

// Count locally supplied outcomes. Comparisons and a language pick between engine fields are free.
// Count the first arm of a state ternary once, including when its second arm is another ternary.
const states = 'fresh|stale|unavailable|loading|ok|error|errorLastGood|denied|readerDisabled|unreadable|usedUp|failed|pending|needsConsent';
const outcome = String.raw`(?:[A-Z]\w*\s*)?\.\s*(?:` + states + String.raw`)\b`;
const stateChoice = new RegExp(
  String.raw`\b(?:return\s+|(?:cardState|cardReadingState|dataState|sourceState|state)\s*(?:=(?!=)|:)\s*)` + outcome, 'g');
const statePair = new RegExp(String.raw`\?\s*` + outcome + String.raw`\s*:`, 'g');
const textField = /\bboth\s*\(\s*"x"|\b(?:conclusion|reason|reasonText|nextStep|nextStepText|stateLabel|keychainReason|status)\s*(?::\s*String\s*)?(?:=(?!=)|:)\s*(?:\w+\s*\?\s*)?"x"/g;
const localWording = /\breturn\s+(?:\w+\s*\?\s*)?"x"|\?\?\s*"x"|\breturn\s*\(\s*"x"/g;
// A local quota verdict can also choose between already written headlines.
const quotaVerdict = /\b(?:usedUp|lasts|overage|blocked)\s*=(?!=)\s*[\w.()?\s]*?(?:&&|\|\||==|!=|>=|<=|\?\s+[^?])/g;

// Follow the decision functions by name, including nested closures, rather than by line range.
// The scanner has already removed braces in comments and literal text.
function functionBody(code, name) {
  const start = new RegExp(String.raw`\bfunc\s+` + name + String.raw`\s*\([^{}]*\)[^{]*\{`).exec(code);
  if (!start) return '';
  const body = code.slice(start.index + start[0].length);
  let depth = 1;
  for (const brace of body.matchAll(/[{}]/g)) {
    depth += brace[0] === '{' ? 1 : -1;
    if (!depth) return body.slice(0, brace.index);
  }
  return body;
}

function decisions(file, code) {
  const card = file.endsWith('StaticDockPreviewHost.swift');
  const words = card ? functionBody(code, 'teCardContent') : code;
  const choices = card ? words : functionBody(code, 'guidance') + ' ' + functionBody(code, 'cardBadge');
  const reads = (words.replace(/\s*\.\s*/g, '.').match(tableRead) ?? []).filter(read => !NOT_WORDS.has(read));
  const verdicts = card ? (words.match(quotaVerdict) ?? []).length : 0;
  return verdicts + reads.length + (code.match(textField) ?? []).length + (choices.match(localWording) ?? []).length
    + (code.match(stateChoice) ?? []).length + (code.match(statePair) ?? []).length;
}

const git = (root, ...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
const filesAt = (root, rev) => new Set(git(root, 'ls-tree', '-r', '-z', '--name-only', rev, '--', NATIVE_ROOT)
  .split('\0').filter(Boolean).map(path => path.slice(NATIVE_ROOT.length)));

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
  return compare(root, base, head, body, warnings).found;
}

function compare(root, base, head, body, warnings) {
  let decisionsGrew = false;
  for (const rev of [base, head]) git(root, 'rev-parse', '--verify', `${rev}^{commit}`);
  const before = filesAt(root, base), after = filesAt(root, head), renamed = renames(root, base, head);
  const counts = new Map();
  // null: the file cannot be scanned. A git failure still throws.
  const count = (rev, path) => {
    const key = `${rev}:${NATIVE_ROOT}${path}`;
    if (!counts.has(key)) {
      const source = git(root, 'show', key);
      try {
        const { literals, code } = scanSwift(source);
        counts.set(key, { texts: chosenTexts(literals, code), code });
      } catch (error) {
        counts.set(key, null);
        warnings.push(`${key} cannot be scanned (${error.message}); it is left out of the count, at the base and at the head.`);
      }
    }
    return counts.get(key);
  };
  const listed = Object.values(SURFACES).flat();
  const { allowed, unreadable } = declared(body);
  const found = unreadable.map(line => `unreadable or repeated line in the pull request body: ${JSON.stringify(line)}. Write it as: Swift-texts: +<n> <${Object.keys(SURFACES).join('|')}>, <reason>`);
  // Renames of a listed file to a name no surface lists.
  const unlisted = [...renamed].filter(([to, from]) => to.endsWith('.swift') && !surfaceFiles(listed, [to]).length && surfaceFiles(listed, [from]).length);
  for (const [to, from] of unlisted) {
    if (count(head, to)?.texts > 0) warnings.push(`${from} was renamed to ${to}: list the new name in SURFACES (scripts/swift-texts.mjs), or its texts are not counted from the next change on.`);
  }
  for (const [surface, files] of Object.entries(SURFACES)) {
    const present = [...surfaceFiles(files, after), ...unlisted.filter(([, from]) => surfaceFiles(files, [from]).length).map(([to]) => to)];
    // A file that was renamed into a listed name is counted at the base under its old name, unless a surface counts that already.
    const followed = present.map(path => renamed.get(path)).filter(path => path && before.has(path) && !surfaceFiles(listed, [path]).length);
    const atBaseFiles = [...new Set([...surfaceFiles(files, before), ...followed])];
    // A file that cannot be scanned on either side leaves both, under its old and its new name.
    const oldName = path => renamed.get(path) ?? path;
    const broken = new Set([...present.filter(path => count(head, path) === null).map(oldName), ...atBaseFiles.filter(path => count(base, path) === null)]);
    const now = present.filter(path => !broken.has(oldName(path)));
    const was = atBaseFiles.filter(path => !broken.has(path));
    for (const path of now) {
      const previous = oldName(path);
      const owner = [...owners.keys()].find(file => surfaceFiles([file], [path, previous]).length);
      if (!owner) continue;
      const limit = was.includes(previous) ? decisions(owner, count(base, previous).code) : 0;
      const actual = decisions(owner, count(head, path).code);
      if (actual > limit) {
        decisionsGrew = true;
        found.push(`${path}: ${actual} subscription decisions in Swift, ${limit} at the base. `
          + `Let the engine decide in ${owners.get(owner)} (ADR 0002).`);
      }
    }
    const total = now.reduce((sum, path) => sum + count(head, path).texts, 0);
    const atBase = was.reduce((sum, path) => sum + count(base, path).texts, 0);
    const delta = total - atBase, n = allowed.get(surface);
    if (n === undefined ? delta <= 0 : delta === n) continue;
    if (n !== undefined) {
      found.push(`${surface}: the body says +${n}, the surface changed by ${signed(delta)} (${total} texts, ${atBase} at the base). Write the exact number, or take the line out.`);
      continue;
    }
    const grown = now.map(path => [path, count(head, path).texts - (was.includes(renamed.get(path) ?? path) ? count(base, renamed.get(path) ?? path).texts : 0)])
      .filter(([, more]) => more > 0).map(([path, more]) => `${path} +${more}`);
    found.push(`${surface}: ${total} texts chosen in Swift, ${atBase} at the base (${grown.join(', ')}). Let the engine send the new text (ADR 0002). `
      + `If it has to stay for a while, say so in the pull request body: Swift-texts: +${delta} ${surface}, <reason>`);
  }
  return { found, decisionsGrew };
}

// The body of a pull request, read up to three times: every failure of GitHub or the network counts, a 403 too.
async function readBody(number, env) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${env.GITHUB_API_URL}/repos/${env.GITHUB_REPOSITORY}/pulls/${number}`, {
        headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${env.GITHUB_TOKEN}` }, signal: AbortSignal.timeout(10_000) });
      if (!response.ok) throw new Error(`GitHub answered ${response.status}`);
      return (await response.json()).body ?? '';
    } catch (error) {
      if (attempt === 3) throw error;
    }
    await new Promise(done => setTimeout(done, attempt * 1000));
  }
}

// The refusals of this change; null when a merge group passes because its body cannot be read.
async function verdict(root, base, eventFile, env, warnings) {
  const judged = body => { warnings.length = 0; return compare(root, base, 'HEAD', body, warnings); };
  if (!eventFile) return judged(env.SWIFT_TEXTS_BODY_FILE ? readFileSync(env.SWIFT_TEXTS_BODY_FILE, 'utf8') : '').found;
  const event = JSON.parse(readFileSync(eventFile, 'utf8'));
  if (!event.merge_group) {
    if (!event.pull_request) throw new Error('the event names no pull request');
    return judged(event.pull_request.body ?? '').found;
  }
  // Only surface growth can require a body in a merge group.
  const unasked = judged('');
  // No body can excuse a new subscription decision, even if the queue cannot read the pull request.
  if (!unasked.found.length || unasked.decisionsGrew) return unasked.found;
  const [number] = ownNumbers(event);
  let body;
  try { body = await readBody(number, env); } catch (error) {
    warnings.push(`cannot read the body of #${number} (${error.message}). The same change was judged on its pull request, so this merge group passes.`);
    return null;
  }
  return judged(body).found;
}

// %, CR and LF would end or alter a workflow command.
const data = value => value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');

async function main() {
  const root = process.cwd();
  const base = process.env.SWIFT_TEXTS_BASE || git(root, 'merge-base', 'origin/main', 'HEAD').trim();
  const warnings = [];
  const found = await verdict(root, base, process.argv[2], process.env, warnings);
  for (const line of warnings) console.log(`::warning title=Swift-chosen texts (#3314)::${data(line)}`);
  if (!found) return;
  if (!found.length) {
    console.log(`Swift-chosen texts: no surface grew against ${base} beyond what the body declares.`);
    return;
  }
  for (const line of found) console.log(`::error title=Swift-chosen texts (#3314)::${data(line)}`);
  process.exitCode = 1;
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch(error => {
    console.log(`::error title=Swift-chosen texts (#3314)::${data(String(error.message))}`);
    process.exitCode = 1;
  });
}
