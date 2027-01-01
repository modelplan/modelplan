// SPDX-License-Identifier: MIT
// Derive the web DTOs and the validator's reachable schema from the Go wire schema.
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
const schema = JSON.parse(await readFile(new URL('../../schema/app-cli/app-server.json', import.meta.url))), found = new Set();
const allowed = new Set(['$ref','description','type','properties','additionalProperties','required','items','enum','anyOf','format','pattern','minimum','maximum','minItems','maxItems','uniqueItems','minLength','maxLength']);
function visit(node) {
  for (const key of Object.keys(node)) if (!allowed.has(key)) throw Error('Unmodeled wire-schema keyword: '+key);
  // G3-96: the page's validator (src/schema.ts) refuses any value at a node with no type, $ref or anyOf, so such a node
  // would reject every message that carries the field. An enum alone is not enough; the schema must name its type.
  if (!node.$ref && !node.anyOf && !node.type) throw Error('Untyped wire-schema node: '+JSON.stringify(node).slice(0,120));
  if (node.$ref) {
    const name = node.$ref.replace('#/$defs/', '');
    if (!schema.$defs[name] || node.$ref !== '#/$defs/'+name) throw Error('Non-local schema reference');
    if (!found.has(name)) { found.add(name); visit(schema.$defs[name]); }
  }
  for (const value of Object.values(node.properties ?? {})) visit(value);
  if (node.items) visit(node.items);
  for (const value of node.anyOf ?? []) visit(value);
}
visit({$ref:'#/$defs/CockpitData'});
visit({$ref:'#/$defs/CockpitQueryParams'});
function type(node) {
  if (node.$ref) return 'Wire'+node.$ref.replace('#/$defs/','');
  if (node.anyOf) return node.anyOf.map(type).join(' | ');
  if (node.enum) return node.enum.map(JSON.stringify).join(' | ');
  if (node.type==='array') return `ReadonlyArray<${type(node.items)}>`;
  if (node.type==='object') return '{\n'+Object.entries(node.properties ?? {}).map(([key,value]) => `  readonly ${JSON.stringify(key)}${node.required?.includes(key)?'':'?'}: ${type(value)};`).join('\n')+'\n}';
  return ({integer:'number',number:'number',boolean:'boolean',string:'string',null:'null'})[node.type] ?? (()=>{throw Error('Unmodeled wire type');})();
}
const names=[...found].sort();
let output='// SPDX-License-Identifier: MIT\n// Generated from schema/app-cli/app-server.json (Go wire DTOs). DO NOT EDIT.\n';
output+="import type { Schema } from '../src/schema.js';\n\n";
output+=names.map(name=>`export type Wire${name} = ${type(schema.$defs[name])};`).join('\n\n');
const catalog = await readFile(new URL('../../schema/app-cli/display-messages.json', import.meta.url), 'utf8');
output+='\n\nexport const displayMessages = '+catalog.trim()+' as const satisfies Partial<Record<WireDisplayMessage["key"], WireText>>;';
output+='\n\nexport const definitions: Readonly<Record<string, Schema>> = '+JSON.stringify(Object.fromEntries(names.map(name=>[name,schema.$defs[name]])),null,2)+';\n';
const generatedDir = new URL('./generated/', import.meta.url);
const checking = process.argv.includes('--check');
const destination = new URL('wire.ts', generatedDir);
if (checking) {
  if (await readFile(destination,'utf8')!==output) throw Error('Web wire drift: npm run generate');
} else { await mkdir(generatedDir,{recursive:true}); await writeFile(destination,output); }

const providersSource = await readFile(new URL('../../schema/app-cli/provider-descriptors.json', import.meta.url), 'utf8');
const providersOutput = '// SPDX-License-Identifier: MIT\n// Generated from schema/app-cli/provider-descriptors.json. DO NOT EDIT.\nexport const providerCatalogue = '+providersSource.trim()+' as const;\n';
const providersDestination = new URL('providers.ts', generatedDir);
if (checking) {
  if (await readFile(providersDestination, 'utf8') !== providersOutput) throw Error('Provider catalogue drift: npm run generate');
  // The hardware, TE parameter and text catalogue generators check their own outputs.
  const expected = new Set(['wire.ts', 'catalogue.ts', 'providers.ts', 'hardware.ts', 'te-params.ts']);
  const unexpected = (await readdir(generatedDir)).filter(name => !expected.has(name)).sort();
  if (unexpected.length) throw Error(`Unexpected generated cockpit entries: ${unexpected.join(', ')}`);
} else {
  await writeFile(providersDestination, providersOutput);
}
