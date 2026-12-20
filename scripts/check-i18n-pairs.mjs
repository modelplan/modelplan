#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// D18 / D516: every Chinese string literal in UI source needs an English counterpart.
//  - Swift (desktop/native, not tests): a string literal containing Chinese must sit within two lines of a second string
//    literal that has English words and no Chinese (the (en, zh) pair or the `chinese ? "中" : "en"` ternary).
//  - Cockpit string tables: every zh-CN entry has a non-empty English entry (checkTables().untranslated).
// An exception goes in scripts/i18n-pairs-allow.json as {"path|literal": "reason"} (keyed by file and the exact literal, so
// edits elsewhere in the file do not break it) and needs a reason that names where the English counterpart is.
import {readdirSync,readFileSync,existsSync} from 'node:fs';
import {join,relative,dirname} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Ideographs only: full-width punctuation alone ("；") is a separator, not text that needs a pair.
const cjk = /[\u{3400}-\u{9fff}]/u;
const literal = /"((?:[^"\\]|\\.)*)"/g;

function swiftFiles(dir, out = []) {
  for (const e of readdirSync(dir, {withFileTypes: true})) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (!/^(Tests|\.build|ContractChecks)$/.test(e.name)) swiftFiles(p, out); }
    else if (e.name.endsWith('.swift') && !/Tests?\.swift$/.test(e.name)) out.push(p);
  }
  return out;
}
const stripComment = line => { let q = false; for (let i = 0; i < line.length; i++) { if (line[i] === '\\') { i++; continue; } if (line[i] === '"') q = !q; else if (!q && line[i] === '/' && line[i + 1] === '/') return line.slice(0, i); } return line; };

export function swiftFindings(base = join(root, 'desktop/native'), allow = []) {
  const found = [];
  for (const file of swiftFiles(base)) {
    const lines = readFileSync(file, 'utf8').split('\n').map(stripComment);
    const rel = relative(root, file);
    lines.forEach((line, i) => {
      for (const m of line.matchAll(literal)) {
        if (!cjk.test(m[1])) continue;
        const lo = Math.max(0, i - 2);
        const hasEnglish = lines.slice(lo, i + 3).some((w, wi) => [...w.matchAll(literal)].some(x => !(lo + wi === i && x.index === m.index) && !cjk.test(x[1]) && /[A-Za-z]{2,}/.test(x[1])));
        if (!hasEnglish && !allow.includes(rel + '|' + m[1])) found.push(rel + ':' + (i + 1) + '  ' + line.trim().slice(0, 100) + '   [allow key: ' + rel + '|' + m[1] + ']');
      }
    });
  }
  return found;
}

export async function tableFindings() {
  const dir = join(root, 'desktop/cockpit/shared/runtime/');
  const i18n = await import(pathToFileURL(dir + 'i18n.js'));
  for (const strings of [dir + 'strings/', join(root, 'desktop/cockpit/study/rocket-r1/strings/')]) {
    for (const f of readdirSync(strings)) if (f.endsWith('.js')) await import(pathToFileURL(strings + f));
  }
  return i18n.checkTables().untranslated.map(k => 'cockpit table key without English: ' + k);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const allowFile = join(root, 'scripts/i18n-pairs-allow.json');
  const allow = existsSync(allowFile) ? Object.keys(JSON.parse(readFileSync(allowFile, 'utf8'))) : [];
  const found = [...swiftFindings(undefined, allow), ...await tableFindings()];
  if (found.length === 0) { console.error('Chinese UI text without an English counterpart (add the English, or see scripts/check-i18n-pairs.mjs):\n' + found.join('\n')); process.exit(1); }
  console.log('i18n pairs ok');
}
