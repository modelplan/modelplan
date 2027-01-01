// SPDX-License-Identifier: MIT
import { readFileSync, writeFileSync, readdirSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = fileURLToPath(new URL('.', import.meta.url));
const root = join(folder, '../..');
export const messages = 'cli/internal/catalogue/i18n/messages';
const wire = 'clients/swift/ModelPlanWire/Sources/ModelPlanWire';
export const copies = wire + '/messages';
export const cockpit = 'desktop/cockpit/generated/catalogue.ts';
const goCalls = 'cli/internal/catalogue';
const swiftCalls = wire + '/CatalogueCalls';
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
const capitalize = name => name[0].toUpperCase() + name.slice(1);
const types = {
  text: 'string',
  number: 'float64',
  date: 'int64',
  duration: 'int64',
  plural: 'int64',
};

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
      if (!Object.hasOwn(types, type) || (params.has(name) && params.get(name) !== type)) fail();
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
  for (const file of readdirSync(dir).sort()) {
    const key = file.slice(0, -5);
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
    const args = params.map(([name, type]) => 'p' + capitalize(name) + ' ' + types[type]);
    const fields = params.map(([name]) => '"' + name + '": p' + capitalize(name));
    const name = identifier(key);
    const fn = capitalize(name);
    files[goCalls + '/' + key + '.generated.go'] = [header, 'package catalogue', '',
      '// ' + fn + ' is the message "' + key + '".',
      'func ' + fn + '(' + args.join(', ') + ') Message {',
      '\treturn Message{Key: "' + key + '", Params: map[string]any{' + fields.join(', ') + '}}', '}', ''].join('\n');
    if (!params.length) {
      files[swiftCalls + '/' + key + '.swift'] = [header, 'extension WireCatalogue {',
        '    public static func ' + name + '(locale: String) -> String {',
        '        sentence("' + key + '", locale: locale)!', '    }', '}', ''].join('\n');
    }
    const fieldsTS = params.map(([name, type]) => name + ': ' + (type === 'text' ? 'string' : 'number'));
    const input = fieldsTS.length ? ', params: { ' + fieldsTS.join('; ') + ' }' : '';
    ts.push('', 'export function ' + name + '(locale: string' + input + '): string {',
      '  return format(patterns, locale, "' + key + '", ' + (input ? 'params' : '{}') + ');', '}');
  }
  files[cockpit] = ts.join('\n') + '\n';
  return files;
}

export function sync(base = root, check = false, cockpitOnly = false) {
  const dir = join(base, messages);
  const files = generate(load(dir));
  if (cockpitOnly) {
    mkdirSync(dirname(join(base, cockpit)), { recursive: true });
    writeFileSync(join(base, cockpit), files[cockpit]);
    return;
  }
  for (const file of readdirSync(dir)) files[copies + '/' + file] = readFileSync(join(dir, file));
  for (const folder of [copies, swiftCalls, goCalls]) {
    const target = join(base, folder);
    if (!existsSync(target)) continue;
    for (const file of readdirSync(target)) {
      if (folder === goCalls && !file.endsWith('.generated.go')) continue;
      const path = folder + '/' + file;
      if (Object.hasOwn(files, path)) continue;
      if (check) throw Error('Orphan ' + path);
      rmSync(join(base, path));
    }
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  sync(root, process.argv.includes('--check'), process.argv.includes('--cockpit'));
}
