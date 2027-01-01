// SPDX-License-Identifier: MIT
import { identifier } from './generate.mjs';

// Keep source offsets for diagnostics and conversion. Strings and comments must
// never supply delimiters for nested arguments.
function tokens(source) {
  const pattern = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|[\w$]+|[^\s]/g;
  return [...source.matchAll(pattern)].filter(m => !m[0].startsWith('//') && !m[0].startsWith('/*'))
    .map(m => ({ value: m[0], start: m.index, end: m.index + m[0].length }));
}

function argumentsOf(list, open) {
  const parts = [];
  let depth = 0;
  let start = open + 1;
  for (let i = start; i < list.length; i++) {
    const token = list[i].value;
    if ('([{'.includes(token)) depth++;
    if (')]}'.includes(token)) depth--;
    if (depth < 0 || (depth === 0 && token === ',')) {
      if (i > start) parts.push(list.slice(start, i));
      start = i + 1;
      if (depth < 0) return {parts, end: i};
    }
  }
  throw Error('Unclosed arguments');
}

function literal(part) {
  if (part?.length !== 1) return;
  return /^["']([\w.]+)["']$/.exec(part[0].value)?.[1];
}

function names(part, language) {
  if (!part) return [];
  const open = language === 'Go' ? part.findIndex(t => t.value === '{') : 0;
  const expected = language === 'Swift' ? '[' : '{';
  if (open < 0 || part[open]?.value !== expected) return;
  if (language === 'Go' && part[0].value !== 'map') return;
  const {parts, end} = argumentsOf(part, open);
  if (end !== part.length - 1) return;
  if (language === 'Swift' && parts.length === 1 && parts[0][0].value === ':') return [];
  return parts.map(field => {
    if (language === 'TS' && field.length === 1 && /^\w+$/.test(field[0].value)) return field[0].value;
    if (field[1]?.value !== ':') return;
    return literal(field.slice(0, 1)) ?? (language === 'TS' ? field[0].value : undefined);
  });
}

export function checkCalls(files, tables) {
  const found = [];
  const messages = tables.get('en');
  for (const [path, source] of files) {
    const language = path.endsWith('.go') ? 'Go' : path.endsWith('.swift') ? 'Swift' : 'TS';
    const list = tokens(source);
    const value = i => list[i]?.value;
    for (let i = 0; i < list.length; i++) {
      const name = value(i);
      const go = language === 'Go' && name === 'Message' && value(i + 1) === '{' &&
        (value(i - 2) === 'catalogue' || path.startsWith('cli/internal/catalogue/'));
      const swift = language === 'Swift' && value(i - 2) === 'WireCatalogue' && value(i - 1) === '.';
      const ts = language === 'TS' && name === 'sentence' && value(i + 1) === '(' && value(i - 1) !== '.';
      if (!go && !swift && !ts) continue;
      const at = path + ':' + source.slice(0, list[i].start).split('\n').length;
      if (swift && name === 'packagedMessages' && path.endsWith('/ModelPlanCommunityApp/CommunityApp.swift')) continue;
      if (swift && (name !== 'sentence' || value(i + 1) !== '(')) {
        found.push(at + ': use WireCatalogue.sentence with a literal key');
        continue;
      }
      const {parts} = argumentsOf(list, i + 1);
      const field = label => parts.find(p => p[0].value === label && p[1]?.value === ':')?.slice(2);
      const key = literal(go ? field('Key') : parts[ts ? 1 : 0]);
      if (!key) {
        found.push(at + ': expected a literal key');
      } else if (!messages.has(key)) {
        found.push(at + ': unknown key ' + key);
      } else {
        const expected = messages.get(key).params.map(([name]) => name);
        const actual = names(go ? field('Params') : ts ? parts[2] : field('params'), language);
        if (!actual || JSON.stringify(actual.sort()) !== JSON.stringify(expected)) {
          found.push(at + ': ' + key + ' expects arguments [' + expected.join(', ') + ']');
        }
      }
    }
  }
  return found;
}

export function convertCalls(path, source, tables) {
  const go = path.endsWith('.go');
  const prefix = go ? 'catalogue' : 'WireCatalogue';
  if (!source.includes(prefix + '.')) return source;
  if (go && !/["`][^"`]*\/catalogue["`]/.test(source) && !/\bcatalogue\.[A-Z]\w*\s*\(/.test(source)) return source;
  const names = new Map();
  for (const [key, {params}] of tables.get('en')) {
    const name = identifier(key);
    names.set(go ? name[0].toUpperCase() + name.slice(1) : name, {key, params});
  }
  const list = tokens(source);
  const changes = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].value !== prefix || list[i + 1]?.value !== '.') continue;
    const name = list[i + 2]?.value;
    if (name === (go ? 'Message' : 'sentence') || (!go && name === 'packagedMessages')) continue;
    if (!go && name === 'loadMessages' && path.endsWith('/ModelPlanWireTests/DisplayMessageTests.swift')) continue;
    if (go && (list[i - 1]?.value === '.' || !/^[A-Z]/.test(name))) continue;
    if (go && !source.includes('/catalogue"') && !source.includes('/catalogue`') && list[i + 3]?.value !== '(') continue;
    const fail = () => {
      const line = source.slice(0, list[i].start).split('\n').length;
      throw Error(path + ':' + line + ': cannot convert ' + prefix + '.' + name);
    };
    const message = names.get(name);
    if (!message) fail();
    const {key, params} = message;
    const start = list[i].start;
    const call = list[i + 3]?.value === '(';
    if (!call) {
      if (go || params.length || list[i - 2]?.value !== 'catalogue' || list[i - 1]?.value !== ':') fail();
      changes.push([start, list[i + 2].end, '{ WireCatalogue.sentence("' + key + '", locale: $0)! }']);
      continue;
    }
    const {parts, end} = argumentsOf(list, i + 3);
    const text = part => source.slice(part[0].start, part.at(-1).end);
    let replacement;
    if (go) {
      if (parts.length !== params.length) fail();
      const fields = params.map(([name], j) => '"' + name + '": ' + text(parts[j]));
      const args = fields.length ? ', Params: map[string]any{' + fields.join(', ') + '}' : '';
      replacement = 'catalogue.Message{Key: "' + key + '"' + args + '}';
      if (list[end + 1]?.value === '.') replacement = '(' + replacement + ')';
    } else {
      if (params.length || parts.length !== 1 || parts[0][0].value !== 'locale' || parts[0][1]?.value !== ':') fail();
      replacement = 'WireCatalogue.sentence("' + key + '", ' + text(parts[0]) + ')!';
    }
    changes.push([start, list[end].end, replacement]);
    i = end;
  }
  for (const [start, end, replacement] of changes.reverse()) {
    source = source.slice(0, start) + replacement + source.slice(end);
  }
  return source;
}
