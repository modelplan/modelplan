// SPDX-License-Identifier: MIT
import { cp,readFile,writeFile,mkdir,rm,readdir } from 'node:fs/promises';
import { verifyVisualPack } from '../../scripts/check-visual-pack.mjs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve,relative,dirname,sep } from 'node:path';
import { createHash } from 'node:crypto';
import { selectBuildEdition } from './internal-visual-boundary.mjs';
import { deckFlight } from './flight-build.mjs';
const here=fileURLToPath(new URL('.',import.meta.url)),repo=resolve(here,'../..');
// Internal integration is deliberately unavailable until its independently
// reviewed helper, trust anchors and exact resource mapping are integrated.
const official=selectBuildEdition(process.argv.slice(2))==='official';
execFileSync(process.execPath,[resolve(here,'generate-wire.mjs'),'--check'],{stdio:'inherit'});
// Copy only this compile's emitted files: a removed source can leave stale JS
// and declarations in a reused compiler directory. Do not publish that cache.
// MODELPLAN_COCKPIT_COMPILED redirects the compile (a test builds in a private directory so the shared .tmp/compiled
// that parallel unit tests import is never rewritten under them).
const compiled=resolve(here,process.env.MODELPLAN_COCKPIT_COMPILED||'.tmp/compiled');
execFileSync(process.execPath,[resolve(repo,'scripts/catalogue/generate.mjs'),'--cockpit'],{stdio:'inherit'});
const emitted=execFileSync(resolve(here,'node_modules/.bin/tsc'),['-p',here,'--outDir',compiled,'--listEmittedFiles'],{encoding:'utf8'})
  .split(/\r?\n/).filter(line=>line.startsWith('TSFILE: ')).map(line=>line.slice(8));
if(!emitted.includes(resolve(compiled,'src/main.js'))||!emitted.includes(resolve(compiled,'generated/wire.js')))throw Error('Missing emitted bundle entry');
const output=resolve(here,'.tmp',official?'official':'community');
await rm(output,{recursive:true,force:true});await mkdir(output,{recursive:true});
for(const file of emitted){
  const name=relative(compiled,file);
  if(!['src','generated'].includes(name.split(sep)[0]))throw Error('Unexpected emitted bundle path');
  const destination=resolve(output,name);await mkdir(dirname(destination),{recursive:true});await cp(file,destination);
}
await cp(resolve(here,'web/index.html'),resolve(output,'index.html'));
// Renderer code only. Visual resources are managed separately by their owner.
const sharedModules=[
  'alert-sentence.js','model-display.js','i18n.js','quota-colour.js','reserve-expiry.js','mfd-pages/fmt.js',
  'strings/plugins.js','strings/common.js','strings/mfd.js','strings/host.js','strings/run-out-words.js',
];
for(const name of sharedModules){
  const target=resolve(output,'shared/runtime',name);await mkdir(dirname(target),{recursive:true});
  await cp(resolve(here,'shared/runtime',name),target);
}
let css=await readFile(resolve(here,'web/tokens.css'),'utf8')+'\n'+await readFile(resolve(here,'web/cockpit.css'),'utf8');
const notices=['MIT: cockpit bridge, schema adapter and community layout.'];
if (official) {
  // Only this explicit edition reads reserved artwork; the default never does.
  const assets=resolve(repo,'desktop/official-visuals');
  verifyVisualPack(repo);
  await mkdir(resolve(output,'runtime'),{recursive:true});
  await cp(resolve(assets,'runtime/manifest.json'),resolve(output,'runtime/manifest.json'));
  await cp(resolve(assets,'runtime/field-scene'),resolve(output,'runtime/field-scene'),{recursive:true});
  await cp(resolve(assets,'runtime/launch-flight/launch-flight.js'),resolve(output,'launch-flight.js'));
  const flightSource=await readFile(resolve(output,'launch-flight.js'),'utf8');
  await writeFile(resolve(output,'deck-flight.js'),deckFlight(flightSource));
  await cp(resolve(here,'web/flight.html'),resolve(output,'flight.html'));
  await cp(resolve(here,'web/flight.js'),resolve(output,'flight.js'));
  await cp(resolve(here,'web/flight-inspection.js'),resolve(output,'flight-inspection.js'));
  await cp(resolve(here,'web/field.html'),resolve(output,'field.html'));
  // D207: the field's fleet r4 rockets read their albedo/material atlases under its asset base, ./assets/art/rockets/, and
  // (WP-22) the 2D fallback its sprites under ./assets/art/rockets/flat/. They move there from the copied pack (no second
  // copy), each checked against the reserved-visuals registry.
  const rocketPack=resolve(output,'runtime/field-scene/rockets'),rocketOut=resolve(output,'assets/art/rockets');await mkdir(resolve(rocketOut,'flat'),{recursive:true});
  const visualPolicy=JSON.parse(await readFile(resolve(repo,'source-policy.json'),'utf8'));
  for(const name of [...(await readdir(rocketPack)).filter(name=>name!=='flat'),...(await readdir(resolve(rocketPack,'flat'))).map(name=>'flat/'+name)]){
    const bytes=await readFile(resolve(rocketPack,name)),expected=visualPolicy.reservedVisuals.binaries['desktop/official-visuals/runtime/field-scene/rockets/'+name];
    if(!name.endsWith('.webp')||!expected||createHash('sha256').update(bytes).digest('hex')!==expected)throw Error('Unapproved launch-field rocket atlas: '+name);
    await writeFile(resolve(rocketOut,name),bytes);
  }
  const flightRockets=resolve(output,'flight-assets/art/rockets');await mkdir(flightRockets,{recursive:true});
  for(const name of (await readdir(rocketOut)).filter(name=>name.endsWith('.webp')))await cp(resolve(rocketOut,name),resolve(flightRockets,name));
  await rm(rocketPack,{recursive:true});
  // D43: every provider's mark (src/provider-marks.ts) ships under ./assets/brands/, the filled tiles as their glyphs (#2987).
  const marks=resolve(repo,'desktop/third-party/dock-resources/Resources/Marks'),brands=resolve(output,'assets/brands');await mkdir(brands,{recursive:true});
  for(const [name,source] of Object.entries({'openai-white.svg':'openai.svg','claude-rounded.svg':'claude.svg','claude.svg':'claude.svg','zhipu.svg':'zhipu.svg','x-white.svg':'x.svg','qwen.svg':'qwen.svg','alibaba.svg':'qwen.svg','deepseek.svg':'deepseek.svg','kimi-white.svg':'kimi.svg','minimax.svg':'minimax.svg','gemini.svg':'gemini.svg','xiaomi.svg':'xiaomi.svg','cursor.svg':'cursor.svg','copilot.svg':'copilot.svg','opencode.svg':'opencode-outline.svg','zai-white.svg':'zai-white.svg','antigravity.png':'antigravity.png','grok.svg':'grok.svg','kiro.svg':'kiro-glyph.svg','amp.svg':'amp.svg','droid.png':'droid-glyph.png','SOURCES.md':'SOURCES.md'}))await cp(resolve(marks,source),resolve(brands,name));
  const flightBrands=resolve(output,'flight-assets/brands');await mkdir(flightBrands,{recursive:true});
  for(const name of ['qwen.svg','zai-white.svg','minimax.svg','gemini.svg','xiaomi.svg','x-white.svg','deepseek.svg'])await cp(resolve(brands,name),resolve(flightBrands,name));
  await cp(resolve(assets,'runtime/launch-flight/brands'),flightBrands,{recursive:true});
  await cp(resolve(assets,'LICENSE.md'),resolve(output,'VISUAL-LICENSE.md'));
  // Fonts are independently public OFL assets; keep their notices beside them.
  await cp(resolve(repo,'desktop/third-party/fonts'),resolve(output,'fonts'),{recursive:true});
  const te=resolve(assets,'te'),teOut=resolve(output,'assets/te');
  await mkdir(teOut,{recursive:true});
  for(const mark of ['deck-silver.svg','deck-black.svg'])await cp(resolve(te,mark),resolve(teOut,mark));
  await mkdir(resolve(teOut,'logo'),{recursive:true});
  for(const ring of ['silver','black'])for(const size of [24,32])await cp(resolve(te,`logo/ring-${ring}-ink-${size}.svg`),resolve(teOut,`logo/ring-${ring}-ink-${size}.svg`));
  css="@import url('./fonts/fonts.css');\n"+css+'\n'+await readFile(resolve(te,'deck.css'),'utf8');
  notices.push('Official appearance/artwork: LicenseRef-ModelPlan-Visuals-1.0; see VISUAL-LICENSE.md.','Fonts: OFL-1.1; see fonts/*/OFL.txt and fonts/README.md.','Vendor marks: third-party trademarks, not under our licences; see assets/brands/SOURCES.md.');
} else {
  css+='\n'+await readFile(resolve(here,'web/te-layout.css'),'utf8');
  notices.push('Community edition excludes reserved artwork.');
  // The launch field is official only; its page has no place in this edition.
  await rm(resolve(output,'src/field-page.js'),{force:true});
}
await writeFile(resolve(output,'cockpit.css'),css);
await cp(resolve(repo,'LICENSE'),resolve(output,'LICENSE.txt'));
await writeFile(resolve(output,'NOTICES.txt'),notices.join('\n')+'\n');
const files={};
async function inventory(path,prefix='') {
  const {readdir}=await import('node:fs/promises');
  for(const entry of await readdir(path,{withFileTypes:true})) {
    const name=prefix+entry.name;
    if(entry.isDirectory())await inventory(resolve(path,entry.name),name+'/');
    else if(entry.isFile())files[name]=createHash('sha256').update(await readFile(resolve(path,entry.name))).digest('hex');
    else throw Error('Bundle must not contain links');
  }
}
await inventory(output);
await writeFile(resolve(output,'bundle-manifest.json'),JSON.stringify({schemaVersion:1,edition:official?'official':'community',interfaceOnly:true,files},null,2)+'\n');
console.log(output);
