// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const areas = {
  Go: ['cli/internal/rows', 'cli/internal/surfaces'],
  Swift: ['desktop/native', 'clients/swift'],
  TE: ['desktop/cockpit/src', 'desktop/cockpit/shared/runtime'],
};

// Short labels and protocol identifiers can have identical spelling.
// Prefer the display context, including word tables, over the spelling.
function visible(text, prefix, suffix, words) {
  if (!/[\p{L}\p{N}\p{S}]/u.test(text)) return false;
  if (/\bWireCatalogue\.sentence\(\s*$/.test(prefix) || /\bcatalogue\.Message\{\s*Key:\s*$/.test(prefix)) return false;
  if (/^\s*[!=]==?/.test(suffix) || /(?:[!=]==?|\bcase)\s*$/.test(prefix)) return false;
  if (/^\s*:/.test(suffix) && /(?:^|[{,])\s*$/.test(prefix)) return false;
  if (/\b(?:rpc|request|send|dispatch|call|invoke|postMessage|querySelector|classList\.\w+)\s*\(\s*$/.test(prefix)) return false;
  if (/\bsetAttribute\([^()]*$/.test(prefix)) {
    return /\bsetAttribute\(\s*["'](?:aria-label|title|placeholder|alt)["']\s*,\s*$/.test(prefix);
  }
  if (/^\s*(?:https?:\/\/|\/\w|#[\da-f]{3,8}\b)/i.test(text)) return false;
  if (words || /\b(?:EN|ZH|text|title|label|message|caption|placeholder|textContent|innerText|accessibilityLabel|accessibilityHint|ariaLabel|tooltip|subtitle|help)\s*[:=]\s*$/i.test(prefix)) return true;
  if (/\binsertAdjacentText\s*\([^()]*$/.test(prefix)) return /,\s*$/.test(prefix);
  if (/\b(?:Text|Label|Button|SettingsText|text|t|both|same|accessibilityLabel|accessibilityHint|help|localizedString|createTextNode|setTitle|setText)\s*\([^()]*$/i.test(prefix)) return true;
  // A short word on either side of a language choice is still a label.
  if (/\b(?:english|chinese|isEnglish|isChinese)\b[^;{}]*\?[^;{}]*$/i.test(prefix)) return true;
  if (/^[\w.:/-]+$/.test(text) &&
      /\b(?:method|step|status|errorCode|code|kind|id|key|source|type|event|command|role|action)\s*[:=]\s*$/i.test(prefix)) return false;
  return !/^[a-z][\w.:/-]*$/.test(text) && !/^[\w-]+(?:[.:/][\w-]+)+$/.test(text);
}

export function literalCount(source, area, words = false) {
  let count = 0;
  let cursor = 0;
  const swift = area === 'Swift';
  const go = area === 'Go';
  const token = /\/\/[^\n]*|\/\*|\/|\x60|"|'|[{}()]/g;
  let imports = false;
  function code(close = null) {
    let depth = 0;
    while (cursor < source.length) {
      token.lastIndex = cursor;
      const match = token.exec(source);
      if (!match) return;
      const start = match.index;
      const mark = match[0];
      cursor = token.lastIndex;
      if (mark === '/*') {
        let nesting = 1;
        while (nesting && cursor < source.length) {
          const next = source.slice(cursor).match(/\/\*|\*\//);
          if (!next) return;
          cursor += next.index + 2;
          if (next[0] === '*/') nesting--;
          else if (swift) nesting++;
        }
        continue;
      }
      if (mark === '/' && area === 'TE' && /(?:^|[=(:,!&|?;]|\breturn)\s*$/.test(source.slice(0, start))) {
        const regex = source.slice(cursor).match(/^(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n])*\//);
        if (regex) cursor += regex[0].length;
      }
      if (mark === close && !depth) return;
      if (go && mark === '(' && /\bimport\s*$/.test(source.slice(0, start))) imports = true;
      if (go && mark === ')') imports = false;
      if (mark === '{' || mark === '(') depth++;
      if (mark === '}' || mark === ')') depth--;
      if (mark.startsWith('/') || /[{}()]/.test(mark)) continue;
      if (swift && mark !== '"') continue;
      const prefix = source.slice(source.lastIndexOf('\n', start - 1) + 1, start);
      const hashes = swift ? prefix.match(/#*$/)[0] : '';
      const multiline = swift && source.startsWith('"""', start);
      const end = (multiline ? '"""' : mark) + hashes;
      if (multiline) cursor += 2;
      const template = area === 'TE' && mark === '\x60';
      const raw = go && mark === '\x60';
      const open = swift ? '\\' + hashes + '(' : template ? '$' + '{' : null;
      let text = '';
      while (cursor < source.length) {
        if (source.startsWith(end, cursor)) {
          cursor += end.length;
          break;
        }
        if (open && source.startsWith(open, cursor)) {
          cursor += open.length;
          code(swift ? ')' : '}');
          continue;
        }
        if (!raw && source[cursor] === '\\') {
          text += source.slice(cursor, cursor + 2);
          cursor += 2;
        } else {
          text += source[cursor++];
        }
      }
      if (go && (imports || /^\s*import\s/.test(prefix) || mark === "'" ||
          (raw && /^\w+:"/.test(text)) || /\bregexp\.MustCompile\(\s*$/.test(prefix))) continue;
      if (area === 'TE' && /\b(?:from|import)\s*\(?\s*$/.test(prefix)) continue;
      // A wrapped ternary or call can put its display context on the preceding line.
      const context = /^\s*(?:[?:]\s*)?$/.test(prefix)
        ? source.slice(Math.max(0, start - 256), start)
        : prefix;
      if (visible(text, context, source.slice(cursor, cursor + 64), words)) count++;
    }
  }
  code();
  return count;
}

function areaFor(path) {
  if (/(^|\/)(\w*Tests|ContractChecks|LogicChecks|InstrumentProof|WindowInputProof|verification|tools|rocket|\.build|node_modules|testdata)\//.test(path)) return;
  if (/(?:Package\.swift|_test\.go|Tests?\.swift|\.test\.[jt]s|\.d\.ts)$/.test(path)) return;
  for (const [area, dirs] of Object.entries(areas)) {
    if (dirs.some(dir => path.startsWith(dir + '/')) &&
        ({ Go: /\.go$/, Swift: /\.swift$/, TE: /\.[jt]s$/ })[area].test(path)) return area;
  }
}

export function checkLiterals(cwd = root, event = process.env.GITHUB_EVENT_PATH &&
    JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'))) {
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  // The first parent of GitHub's PR merge commit is the checked-out base.
  // A queue entry instead builds on the preceding entry.
  const base = event?.merge_group?.base_sha ?? (event?.pull_request ? 'HEAD^1' :
    event?.before && !/^0+$/.test(event.before) ? event.before : git('merge-base', 'origin/main', 'HEAD').trim());
  const changes = git('diff', '--name-status', '--no-renames', '-z', base, '--', ...Object.values(areas).flat()).split('\0');
  const totals = Object.fromEntries(Object.keys(areas).map(area => [area, { before: 0, after: 0 }]));
  // Unchanged files cancel. Count both sides of moves, even across areas.
  for (let i = 0; i < changes.length - 1; i += 2) {
    const status = changes[i];
    const path = changes[i + 1];
    const area = areaFor(path);
    if (!area) continue;
    const words = area === 'TE' && path.includes('/strings/');
    if (status !== 'A') {
      const previous = git('show', base + ':' + path);
      const generated = path === 'clients/swift/ModelPlanWire/Sources/ModelPlanWire/Catalogue.swift' &&
        previous.startsWith('// SPDX-License-Identifier: MIT\n// Generated by scripts/catalogue/generate.mjs. DO NOT EDIT.');
      if (!generated) totals[area].before += literalCount(previous, area, words);
    }
    if (status !== 'D') totals[area].after += literalCount(readFileSync(join(cwd, path), 'utf8'), area, words);
  }
  return Object.entries(totals)
    .filter(([, {before, after}]) => after > before)
    .map(([area, {before, after}]) => area + ': ' + (after - before) +
      ' new visible literals (' + before + ' → ' + after + ' in changed files). Move new text to the catalogue.');
}
