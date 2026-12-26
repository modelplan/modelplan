// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const baselinePath = 'scripts/catalogue/literals.json';
const areas = {
  Go: ['cli/internal/rows', 'cli/internal/surfaces'],
  Swift: ['desktop/native'],
  TE: ['desktop/cockpit/src', 'desktop/cockpit/shared/runtime'],
};

// Count text-bearing tokens conservatively. A string can reach a view through
// a variable, so a list of known UI calls alone would miss new sentences.
export function literalCount(source, area) {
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
      if (/[\p{L}\p{N}\p{S}]/u.test(text)) count++;
    }
  }
  code();
  return count;
}

export function inventory() {
  const result = {};
  for (const [area, dirs] of Object.entries(areas)) {
    const files = result[area] = {};
    for (const dir of dirs) {
      const names = readdirSync(join(root, dir), { recursive: true }).sort();
      for (const name of names) {
        if (/(^|\/)(\w*Tests|ContractChecks|LogicChecks|InstrumentProof|WindowInputProof|verification|tools|rocket|\.build|node_modules|testdata)\//.test(name)) continue;
        if (/(?:Package\.swift|_test\.go|Tests?\.swift|\.test\.[jt]s|\.d\.ts)$/.test(name)) continue;
        if (!({ Go: /\.go$/, Swift: /\.swift$/, TE: /\.[jt]s$/ })[area].test(name)) continue;
        const path = join(dir, name);
        const count = literalCount(readFileSync(join(root, path), 'utf8'), area);
        if (count) files[path] = count;
      }
    }
  }
  return result;
}

export function differences(actual, baseline, base = null) {
  const findings = [];
  for (const area of Object.keys(areas)) {
    const paths = new Set([...Object.keys(actual[area]), ...Object.keys(baseline[area])]);
    for (const path of paths) {
      const count = actual[area][path] ?? 0;
      const limit = baseline[area][path] ?? 0;
      if (base && limit > (base[area][path] ?? 0)) {
        findings.push(path + ': baseline increased above the base revision');
      }
      if (count !== limit) {
        const action = count > limit ? 'move new text to the catalogue' : 'lower the baseline';
        findings.push(path + ': ' + count + ' literals, baseline ' + limit + ' — ' + action);
      }
    }
  }
  return findings;
}

export function checkLiterals() {
  const baseline = JSON.parse(readFileSync(join(root, baselinePath), 'utf8'));
  let base = null;
  const event = process.env.GITHUB_EVENT_PATH && JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const ref = event?.merge_group?.base_sha ?? event?.pull_request?.base.sha ?? event?.before ?? 'origin/main';
  const git = args => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' });
  // The introducing revision has no baseline in its parent.
  if (git(['ls-tree', ref, '--', baselinePath])) {
    base = JSON.parse(git(['show', ref + ':' + baselinePath]));
  }
  return differences(inventory(), baseline, base);
}
