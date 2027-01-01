// SPDX-License-Identifier: MIT
// Temporary migration for branches that still have the two locale tables.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { sync, messages } from './generate.mjs';
import { join } from 'node:path';

const target = messages;
const locales = ['en', 'zh-CN'];
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
const paths = locales.map(locale => 'scripts/catalogue/' + locale + '.json');

function legacy(path) {
  // A modify/delete conflict keeps the old side in the working tree.
  // For a content conflict, use both index stages and reject divergent edits.
  const source = readFileSync(path, 'utf8');
  const inputs = source.includes('<<<<<<< ') ? [2, 3].map(stage => git('show', ':' + stage + ':' + path)) : [source];
  const result = Object.create(null);
  for (const input of inputs) {
    const table = JSON.parse(input);
    if (!table || typeof table !== 'object' || Array.isArray(table) ||
        (input.match(/"(?:\\.|[^"\\])*"\s*:/g) ?? []).length !== Object.keys(table).length) {
      throw Error('Invalid table or duplicate key in ' + path);
    }
    for (const [key, value] of Object.entries(table)) {
      if (key in result && result[key] !== value) throw Error('Conflicting text for ' + key);
      result[key] = value;
    }
  }
  return result;
}

if (paths.some(path => existsSync(path))) {
  const tables = paths.map(legacy);
  const files = new Map();
  for (const key of new Set(tables.flatMap(Object.keys))) {
    if (!/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)*$/.test(key)) throw Error('Invalid key ' + key);
    const pair = Object.fromEntries(locales.map((locale, index) => {
      const value = tables[index][key];
      if (typeof value !== 'string' || !value.trim()) throw Error('Missing ' + locale + ' for ' + key);
      return [locale, value];
    }));
    const path = join(target, key + '.json');
    if (existsSync(path)) {
      const old = JSON.parse(readFileSync(path, 'utf8'));
      if (locales.some(locale => old[locale] !== pair[locale])) throw Error('Conflicting text for ' + key);
    } else {
      files.set(path, JSON.stringify(pair, null, 2) + '\n');
    }
  }
  mkdirSync(target, { recursive: true });
  for (const [path, contents] of files) writeFileSync(path, contents);
  console.log('Split ' + files.size + ' new messages');
}

sync();
