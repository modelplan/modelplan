// SPDX-License-Identifier: MIT
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = fileURLToPath(new URL('.', import.meta.url));
/** Each generated file stands with its reader, so there is one copy of it. Paths are relative to the repository. */
export const destinations = {
  'catalogue.go': 'cli/internal/catalogue/catalogue.go',
  'catalogue.ts': 'desktop/cockpit/generated/catalogue.ts',
  'Catalogue.swift': 'clients/swift/ModelPlanWire/Sources/ModelPlanWire/Catalogue.swift',
  'Localizable.xcstrings': 'scripts/catalogue/generated/Localizable.xcstrings',
};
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
const identifier = key => key.replace(/\.([a-z])/g, (_, letter) => letter.toUpperCase());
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
    const names = new Set();
    for (const key of Object.keys(table).sort()) {
      const name = identifier(key);
      if (!/^[a-z][A-Za-z0-9]*(\.[a-z][A-Za-z0-9]*)*$/.test(key) || reserved.has(name) || names.has(name)) throw Error('Invalid key ' + key);
      names.add(name);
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

const quoted = text => JSON.stringify(text);
// Go and Swift fill in text only; every other type needs the plural and number rules of the language.
const textOnly = message => message.params.every(([, type]) => type === 'text');
const segments = message => message.tokens.map(part => typeof part === 'string' ? part : '{' + part.name + '}');

function goText(tables) {
  const lines = ['// Locales with the text of each message, cut at its parameters ("{name}").',
    '// A message with a plural, number, date or duration is not here: its surface formats it.',
    'var patterns = []struct {', '\tlocale   string', '\tmessages map[string][]string', '}{'];
  for (const [locale, table] of tables) {
    lines.push('\t{' + quoted(locale) + ', map[string][]string{');
    for (const [key, message] of table) {
      if (textOnly(message)) lines.push('\t\t' + quoted(key) + ': {' + segments(message).map(quoted).join(', ') + '},');
    }
    lines.push('\t}},');
  }
  return [...lines, '}', '',
    '// Text formats the message in the requested locale, else its base language, else English.',
    '// It is false for a message that Go cannot format or that lacks a parameter.',
    'func (m Message) Text(locale string) (string, bool) {',
    '\tbase, _, _ := strings.Cut(locale, "-")',
    '\tfor _, tag := range []string{locale, base, "en"} {',
    '\t\tfor _, table := range patterns {',
    '\t\t\tif !strings.EqualFold(table.locale, tag) {', '\t\t\t\tcontinue', '\t\t\t}',
    '\t\t\tvar out strings.Builder',
    '\t\t\tfor _, part := range table.messages[m.Key] {',
    '\t\t\t\tif strings.HasPrefix(part, "{") {',
    '\t\t\t\t\tvalue, ok := m.Params[strings.Trim(part, "{}")].(string)',
    '\t\t\t\t\tif !ok {', '\t\t\t\t\t\treturn "", false', '\t\t\t\t\t}',
    '\t\t\t\t\tpart = value', '\t\t\t\t}',
    '\t\t\t\tout.WriteString(part)', '\t\t\t}',
    '\t\t\treturn out.String(), strings.TrimSpace(out.String()) != ""',
    '\t\t}', '\t}', '\treturn "", false', '}'];
}

// The app is built with `swift build`, which copies a string catalogue without compiling it.
function swift(tables) {
  const lines = ['// SPDX-License-Identifier: MIT', '// Generated by scripts/catalogue/generate.mjs. DO NOT EDIT.', 'import Foundation', '',
    '/// The sentences of scripts/catalogue. A message with a plural, number, date or duration is not here yet.',
    'public enum WireCatalogue {',
    '    /// The text of each message by locale, cut at its parameters ("{name}").',
    '    private static let patterns: [String: [String: [String]]] = ['];
  for (const [locale, table] of tables) {
    const entries = [...table].filter(([, message]) => textOnly(message));
    lines.push('        ' + quoted(locale.toLowerCase()) + ': [' + (entries.length ? '' : ':],'));
    for (const [key, message] of entries) lines.push('            ' + quoted(key) + ': [' + segments(message).map(quoted).join(', ') + '],');
    if (entries.length) lines.push('        ],');
  }
  lines.push('    ]', '',
    '    /// The requested locale, else its base language, else English. Nil for a key this build does not know',
    '    /// or a missing parameter: the caller then shows the delivered text, never the key.',
    '    public static func sentence(_ key: String, locale: String, params: [String: String] = [:]) -> String? {',
    '        let tag = locale.lowercased()',
    '        let base = String(tag.prefix { $0 != "-" })',
    '        guard let parts = [tag, base, "en"].lazy.compactMap({ patterns[$0] }).first?[key] else { return nil }',
    '        var text = ""',
    '        for part in parts {',
    '            guard part.hasPrefix("{") else { text += part; continue }',
    '            guard let value = params[String(part.dropFirst().dropLast())] else { return nil }',
    '            text += value',
    '        }',
    '        return text.contains { !$0.isWhitespace } ? text : nil',
    '    }');
  for (const [key, message] of tables.get('en')) {
    // With a parameter, blank values could leave no sentence; the general function above says so with nil.
    if (message.params.length) continue;
    lines.push('', '    public static func ' + identifier(key) + '(locale: String) -> String {',
      '        sentence(' + quoted(key) + ', locale: locale)!', '    }');
  }
  return [...lines, '}'].join('\n') + '\n';
}

export function generate(tables) {
  const strings = {};
  const go = ['// SPDX-License-Identifier: MIT', '// Code generated by scripts/catalogue/generate.mjs. DO NOT EDIT.', '',
    '// Package catalogue holds the sentences of scripts/catalogue for the engine.', 'package catalogue'];
  const ts = ['// SPDX-License-Identifier: MIT', '// Generated by scripts/catalogue/generate.mjs. DO NOT EDIT.'];
  const patterns = {};
  for (const [locale, table] of tables) {
    patterns[locale] = Object.fromEntries([...table].map(([key, message]) => [key, message.tokens]));
  }
  const source = tables.get('en');
  if (!source.size) ts.push('export {};');
  if (source.size) {
    go.push('', 'import "strings"', '', '// Message is a sentence by its key and typed parameters.', 'type Message struct {',
      '\tKey    string         `json:"key"`', '\tParams map[string]any `json:"params"`', '}', '', ...goText(tables));
    ts.push('import { format } from "../src/catalogue-format.js";', '', 'const patterns = ' + json(patterns).trimEnd() + ';', '',
      '/** Undefined for a key this build does not know or a wrong parameter: the caller then shows the delivered text, never the key. */',
      'export function sentence(locale: string, key: string, params: Record<string, string | number> = {}): string | undefined {',
      '  if (!Object.hasOwn(patterns.en, key)) return undefined;',
      '  try { return format(patterns, locale, key, params); } catch { return undefined; }', '}');
  }
  for (const [key, { params }] of source) {
    const localizations = {};
    for (const [locale, table] of tables) localizations[locale] = apple(table.get(key));
    strings[key] = { extractionState: 'manual', localizations };

    const args = params.map(([name, type]) => 'p' + capitalize(name) + ' ' + types[type][0]);
    const fields = params.map(([name]) => '"' + name + '": p' + capitalize(name));
    const name = identifier(key);
    go.push('', '// ' + capitalize(name) + ' is the message ' + quoted(key) + '.', 'func ' + capitalize(name) + '(' + args.join(', ') + ') Message {',
      '\treturn Message{Key: "' + key + '", Params: map[string]any{' + fields.join(', ') + '}}', '}');
    const fieldsTS = params.map(([name, type]) => name + ': ' + types[type][1]);
    const input = fieldsTS.length ? ', params: { ' + fieldsTS.join('; ') + ' }' : '';
    ts.push('', 'export function ' + name + '(locale: string' + input + '): string {',
      '  return format(patterns, locale, "' + key + '", ' + (input ? 'params' : '{}') + ');', '}');
  }
  return {
    'catalogue.go': go.join('\n') + '\n',
    'catalogue.ts': ts.join('\n') + '\n',
    'Catalogue.swift': swift(tables),
    'Localizable.xcstrings': json({ sourceLanguage: 'en', strings, version: '1.0' }),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const files = generate(load());
  for (const [name, contents] of Object.entries(files)) writeFileSync(join(folder, '../..', destinations[name]), contents);
}
