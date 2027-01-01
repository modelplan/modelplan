// SPDX-License-Identifier: MIT
import { readFileSync, writeFileSync, readdirSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = fileURLToPath(new URL('.', import.meta.url));
const root = join(folder, '../..');
export const messages = 'cli/internal/catalogue/i18n/messages';
const wire = 'clients/swift/ModelPlanWire/Sources/ModelPlanWire';
export const copies = wire + '/messages';
export const cockpit = 'desktop/cockpit/generated/catalogue.ts';
const json = value => JSON.stringify(value, null, 2) + '\n';
function read(dir, name) {
  const source = readFileSync(join(dir, name), 'utf8');
  const value = JSON.parse(source);
  // JSON.parse silently keeps the last occurrence of a duplicate key.
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const keys = source.match(/"(?:\\.|[^"\\])*"\s*:/g) ?? [];
    if (keys.length !== Object.keys(value).length) throw Error(name + ': duplicate key or nested object');
  }
  return value;
}
const reserved = new Set([
  'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete',
  'do', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'for', 'function', 'if',
  'import', 'in', 'instanceof', 'new', 'null', 'return', 'super', 'switch', 'this', 'throw',
  'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield', 'await', 'let', 'static',
  'implements', 'interface', 'package', 'private', 'protected', 'public', 'arguments', 'eval',
  'format', 'patterns', 'message', 'constructor', 'sentence', 'text',
]);
/** A dotted key is the key on the wire; its functions are named in lower camel case. */
export const identifier = key => key.replace(/\.([a-z])/g, (_, letter) => letter.toUpperCase());
const types = new Set(['text', 'number', 'date', 'duration', 'plural']);

export function messageFiles(dir) {
  const files = new Map();
  function walk(folder) {
    for (const entry of readdirSync(join(dir, folder), { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else {
        if (!entry.isFile() || !path.endsWith('.json')) throw Error('Unexpected file ' + path);
        const key = basename(path, '.json');
        if (files.has(key)) throw Error('Duplicate key ' + key + ' in ' + files.get(key) + ' and ' + path);
        files.set(key, path);
      }
    }
  }
  if (existsSync(dir)) walk('');
  return files;
}

// A flat ICU subset maps to one native plural substitution per message.
// Keep the parameter signature independent of the order used by translators.
function parse(message, label) {
  if (typeof message !== 'string' || !message.trim()) throw Error(label + ': empty message');
  const params = new Map();
  let cursor = 0;
  const fail = () => { throw Error(label + ': invalid message at ' + cursor); };
  function take(pattern) {
    const match = pattern.exec(message.slice(cursor));
    if (!match) fail();
    cursor += match[0].length;
    return match[0].trim();
  }
  function parts(plural = null) {
    const result = [];
    while (cursor < message.length && message[cursor] !== '}') {
      if (message[cursor] !== '{') {
        const start = cursor;
        take(/^[^{}]+/);
        result.push(message.slice(start, cursor));
        continue;
      }
      take(/^\{\s*/);
      const name = take(/^[a-z][A-Za-z0-9]*\s*/);
      const type = message[cursor] === ',' ? take(/^,\s*[a-z]+\s*/).slice(1).trim() : 'text';
      if (!types.has(type) || (params.has(name) && params.get(name) !== type)) fail();
      if (name === 'constructor') fail();
      params.set(name, type);
      const part = { name, type };
      if (type === 'plural') {
        if (plural || result.some(item => item.type === 'plural')) fail();
        take(/^,\s*/);
        part.forms = {};
        while (message[cursor] !== '}') {
          const category = take(/^(zero|one|two|few|many|other)\s*/);
          if (Object.hasOwn(part.forms, category)) fail();
          take(/^\{/); // the space after the brace belongs to the text
          part.forms[category] = parts(name);
          take(/^\}\s*/);
        }
        if (!part.forms.other) fail();
      }
      take(/^\}/);
      result.push(part);
    }
    if (!result.some(item => typeof item !== 'string' || item.trim())) fail();
    return result;
  }
  const tokens = parts();
  if (cursor !== message.length) fail();
  // A parameter used only in a plural branch must survive every choice.
  // Parameters outside the plural are already present in every rendering.
  const plural = tokens.find(part => part.type === 'plural');
  if (plural) {
    const shared = new Set(tokens.map(part => part.name));
    for (const [category, branch] of Object.entries(plural.forms)) {
      const names = new Set(branch.map(part => part.name));
      for (const name of params.keys()) {
        if (!shared.has(name) && !names.has(name)) {
          throw Error(label + ': missing parameter ' + name + ' in ' + category);
        }
      }
    }
  }
  return { tokens, params: [...params].sort() };
}

export function load(dir = join(root, messages), localesDir = folder) {
  const locales = read(localesDir, 'locales.json');
  if (!Array.isArray(locales) || !locales.includes('en') || new Set(locales).size !== locales.length) {
    throw Error('Expected unique locales including en');
  }
  const tables = new Map();
  for (const locale of locales) {
    if (typeof locale !== 'string' || Intl.getCanonicalLocales(locale)[0] !== locale) {
      throw Error('Expected a canonical locale tag');
    }
    tables.set(locale, new Map());
  }
  const names = new Set();
  for (const [key, file] of messageFiles(dir)) {
    const name = identifier(key);
    if (!file.endsWith('.json') || !/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)*$/.test(key) ||
        reserved.has(name) || names.has(name.toLowerCase())) throw Error('Invalid key ' + file);
    names.add(name.toLowerCase());
    const pair = read(dir, file);
    if (!pair || typeof pair !== 'object' || Array.isArray(pair)) throw Error(file + ': expected an object');
    for (const locale of Object.keys(pair)) {
      if (!tables.has(locale)) throw Error(file + ': unknown locale ' + locale);
    }
    for (const [locale, table] of tables) {
      if (!Object.hasOwn(pair, locale)) throw Error(file + ': missing ' + locale);
      table.set(key, parse(pair[locale], locale + '/' + key));
    }
  }
  const source = tables.get('en');
  if (!source.size) throw Error('Empty message catalogue in ' + dir);
  for (const [locale, table] of tables) {
    for (const [key, original] of source) {
      if (json(original.params) !== json(table.get(key).params)) throw Error(locale + ': parameters differ for ' + key);
    }
  }
  return tables;
}

const header = '// SPDX-License-Identifier: MIT\n// Generated by scripts/catalogue/generate.mjs. DO NOT EDIT.';
export function generate(tables) {
  const files = {};
  const ts = [header];
  const patterns = {};
  for (const [locale, table] of tables) {
    patterns[locale] = Object.fromEntries([...table].map(([key, message]) => [key, message.tokens]));
  }
  const source = tables.get('en');
  if (!source.size) ts.push('export {};');
  if (source.size) {
    ts.push('import { format } from "../src/catalogue-format.js";', '', 'const patterns = ' + json(patterns).trimEnd() + ';', '',
      '/** Undefined for a key this build does not know or a wrong parameter: the caller then shows the delivered text, never the key. */',
      'export function sentence(locale: string, key: string, params: Record<string, string | number> = {}): string | undefined {',
      '  if (!Object.hasOwn(patterns.en, key)) return undefined;',
      '  try { return format(patterns, locale, key, params); } catch { return undefined; }', '}');
  }
  for (const [key, { params }] of source) {
    const name = identifier(key);
    const fieldsTS = params.map(([name, type]) => name + ': ' + (type === 'text' ? 'string' : 'number'));
    const input = fieldsTS.length ? ', params: { ' + fieldsTS.join('; ') + ' }' : '';
    ts.push('', 'export function ' + name + '(locale: string' + input + '): string {',
      '  return format(patterns, locale, "' + key + '", ' + (input ? 'params' : '{}') + ');', '}');
  }
  files[cockpit] = ts.join('\n') + '\n';
  return files;
}

export function sync(base = root, check = false, cockpitOnly = false) {
  for (const old of ['scripts/catalogue/en.json', 'scripts/catalogue/zh-CN.json']) {
    if (check && existsSync(join(base, old))) throw Error(old + ' is no longer read: run node scripts/catalogue/split.mjs, then commit the new files');
  }
  const dir = join(base, messages);
  const files = generate(load(dir));
  if (cockpitOnly) {
    mkdirSync(dirname(join(base, cockpit)), { recursive: true });
    writeFileSync(join(base, cockpit), files[cockpit]);
    return;
  }
  const source = messageFiles(dir);
  const target = join(base, copies);
  for (const path of source.values()) {
    if (dirname(path) === '.') throw Error('Choose a surface folder for ' + path);
    files[join(copies, path)] = readFileSync(join(dir, path));
  }
  for (const path of messageFiles(target).values()) {
    if (Object.hasOwn(files, join(copies, path))) continue;
    if (check) throw Error('Orphan ' + path);
    rmSync(join(target, path));
  }
  for (const [path, contents] of Object.entries(files)) {
    const target = join(base, path);
    if (check) {
      if (path !== cockpit && !readFileSync(target).equals(Buffer.from(contents))) throw Error('Stale ' + path);
    } else {
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, contents);
    }
  }
}

export function overview(dir = join(root, messages)) {
  const locales = [...load(dir).keys()];
  const lines = [['Folder', 'Key', ...locales].join('\t')];
  for (const [key, path] of messageFiles(dir)) {
    const pair = read(dir, path);
    lines.push([dirname(path), key, ...locales.map(locale => pair[locale])].join('\t'));
  }
  return lines.join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--overview')) console.log(overview());
  else sync(root, process.argv.includes('--check'), process.argv.includes('--cockpit'));
}
