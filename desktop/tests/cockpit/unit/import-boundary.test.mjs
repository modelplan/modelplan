// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import ts from '../../../cockpit/node_modules/typescript/lib/typescript.js';

const cockpit = fileURLToPath(new URL('../../../cockpit/', import.meta.url));
const rocket = 'src/skins/rocket/';

function* modules(dir) {
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* modules(path);
    else if (/\.(?:[cm]?js|tsx?)$/.test(entry.name)) yield path;
  }
}

function imports(file) {
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const paths = [];
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) paths.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require')) {
      if (node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) paths.push(node.arguments[0].text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteralLike(node.argument.literal)) {
      paths.push(node.argument.literal.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return paths;
}

test('shared cockpit and TE modules cannot import Rocket or study implementations', () => {
  const violations = [];
  for (const file of [...modules(join(cockpit, 'src')), ...modules(join(cockpit, 'shared'))]) {
    const importer = relative(cockpit, file).split(sep).join('/');
    if (importer.startsWith(rocket)) continue;
    for (const specifier of imports(file)) {
      if (!specifier.startsWith('.') && !specifier.startsWith('/')) continue;
      const target = specifier.startsWith('/')
        ? relative(cockpit, resolve(cockpit, '.' + specifier)).split(sep).join('/')
        : relative(cockpit, resolve(file, '..', specifier)).split(sep).join('/');
      // The application entry point is the sole composition root for both skins.
      if (importer === 'src/main.ts' && target === rocket + 'index.js') continue;
      if (target.startsWith(rocket) || target.startsWith('study/')) violations.push(`${importer} -> ${target}`);
    }
  }
  assert.deepEqual(violations, []);
});
