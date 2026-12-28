// SPDX-License-Identifier: MIT
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = fileURLToPath(new URL('.', import.meta.url));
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
  'format', 'patterns', 'message', 'constructor',
]);
const capitalize = name => name[0].toUpperCase() + name.slice(1);
const types = {
  text: ['string', 'string'],
  number: ['float64', 'number'],
  date: ['int64', 'number'],
  duration: ['int64', 'number'],
  plural: ['int64', 'number'],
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
          take(/^\{\s*/);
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
  return { tokens, params: [...params].sort() };
}

export function load(dir = folder) {
  const locales = read(dir, 'locales.json');
  if (!Array.isArray(locales) || !locales.includes('en') || new Set(locales).size !== locales.length) {
    throw Error('Expected unique locales including en');
  }
  const tables = new Map();
  for (const locale of locales) {
    if (typeof locale !== 'string' || Intl.getCanonicalLocales(locale)[0] !== locale) {
      throw Error('Expected a canonical locale tag');
    }
    const table = read(dir, locale + '.json');
    if (!table || typeof table !== 'object' || Array.isArray(table)) throw Error(locale + ': expected an object');
    const messages = new Map();
    for (const key of Object.keys(table).sort()) {
      if (!/^[a-z][A-Za-z0-9]*$/.test(key) || reserved.has(key)) throw Error('Invalid key ' + key);
      messages.set(key, parse(table[key], locale + '/' + key));
    }
    tables.set(locale, messages);
  }
  const source = tables.get('en');
  for (const [locale, messages] of tables) {
    for (const key of messages.keys()) {
      if (!source.has(key)) throw Error(locale + ': unknown key ' + key);
    }
    for (const [key, original] of source) {
      const translated = messages.get(key);
      if (!translated) throw Error(locale + ': missing key ' + key);
      if (json(original.params) !== json(translated.params)) throw Error(locale + ': parameters differ for ' + key);
    }
  }
  return tables;
}

function apple({ tokens, params }) {
  const position = name => params.findIndex(([id]) => id === name) + 1;
  const plural = tokens.find(item => item.type === 'plural');
  const literal = text => text.replaceAll('%', '%%');
  const format = (parts, count) => parts.map(item => {
    if (typeof item === 'string') return count ? literal(item).replaceAll('#', count) : literal(item);
    if (item.type === 'plural') return '%#@' + item.name + '@';
    return '%' + position(item.name) + '$@';
  }).join('');
  const unit = value => ({ stringUnit: { state: 'translated', value } });
  if (!plural) return unit(format(tokens));
  const variations = {};
  for (const [category, parts] of Object.entries(plural.forms)) {
    variations[category] = unit(format(parts, '%' + position(plural.name) + '$lld'));
  }
  return {
    ...unit(format(tokens)),
    substitutions: {
      [plural.name]: {
        argNum: position(plural.name),
        formatSpecifier: 'lld',
        variations: { plural: variations },
      },
    },
  };
}

export function generate(tables) {
  const strings = {};
  const go = ['// SPDX-License-Identifier: MIT', '// Code generated by generate.mjs. DO NOT EDIT.', 'package catalogue'];
  const ts = ['// SPDX-License-Identifier: MIT', '// Generated by generate.mjs.'];
  const patterns = {};
  for (const [locale, table] of tables) {
    patterns[locale] = Object.fromEntries([...table].map(([key, message]) => [key, message.tokens]));
  }
  const source = tables.get('en');
  if (!source.size) ts.push('export {};');
  if (source.size) {
    go.push('', 'type Message struct {', '\tKey    string `json:"key"`', '\tParams map[string]any `json:"params"`', '}');
    ts.push('import { format } from "../format.ts";', '', 'const patterns = ' + json(patterns).trimEnd() + ';');
  }
  for (const [key, { params }] of source) {
    const localizations = {};
    for (const [locale, table] of tables) localizations[locale] = apple(table.get(key));
    strings[key] = { extractionState: 'manual', localizations };

    const args = params.map(([name, type]) => 'p' + capitalize(name) + ' ' + types[type][0]);
    const fields = params.map(([name]) => '"' + name + '": p' + capitalize(name));
    go.push('', 'func ' + capitalize(key) + '(' + args.join(', ') + ') Message {',
      '\treturn Message{Key: "' + key + '", Params: map[string]any{' + fields.join(', ') + '}}', '}');
    const fieldsTS = params.map(([name, type]) => name + ': ' + types[type][1]);
    const input = fieldsTS.length ? ', params: { ' + fieldsTS.join('; ') + ' }' : '';
    ts.push('', 'export function ' + key + '(locale: string' + input + '): string {',
      '  return format(patterns, locale, "' + key + '", ' + (input ? 'params' : '{}') + ');', '}');
  }
  return {
    'catalogue.go': go.join('\n') + '\n',
    'catalogue.ts': ts.join('\n') + '\n',
    'Localizable.xcstrings': json({ sourceLanguage: 'en', strings, version: '1.0' }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = generate(load());
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(folder, 'generated', name), contents);
}
