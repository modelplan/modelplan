// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync,existsSync,rmSync,mkdirSync,writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { verifyRuntimeGraph } from '../runtime-graph.mjs';
const project=fileURLToPath(new URL('../../../cockpit/',import.meta.url));
// build.mjs compiles into a private directory: the shared .tmp/compiled is imported by parallel unit tests.
const buildEnv={...process.env,MODELPLAN_COCKPIT_COMPILED:project+'.tmp/bundle-compiled'};
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
test('both editions have reproducible bounded manifests; community excludes reserved assets',()=>{
  for(const edition of ['community','official']) {
    // A reused compilation directory must not ship a deleted source.
    mkdirSync(project+'.tmp/bundle-compiled/src',{recursive:true});
    for(const suffix of ['js','d.ts'])writeFileSync(project+'.tmp/bundle-compiled/src/removed-module.'+suffix,'export const retired = true;\n');
    rmSync(project+'.tmp/'+edition,{recursive:true,force:true});
    execFileSync(process.execPath,[project+'build.mjs',...(edition==='official'?['--official']:[])],{stdio:'pipe',env:buildEnv});
    const root=project+'.tmp/'+edition+'/',manifest=JSON.parse(readFileSync(root+'bundle-manifest.json'));
    assert.equal(manifest.edition,edition);assert.equal(manifest.interfaceOnly,true);
    if(edition==='community')verifyRuntimeGraph(root,manifest);
    for(const suffix of ['js','d.ts'])assert.equal(existsSync(root+'src/removed-module.'+suffix),false,'stale compiled files must not ship');
    assert.ok(!Object.keys(manifest.files).some(name=>name.includes('session-state')));
    // #2176: the Glance is native; the page has no Glance form to ship.
    assert.ok(!Object.keys(manifest.files).some(name=>/skins\/te\/glance\./.test(name)));
    assert.doesNotMatch(readFileSync(root+'cockpit.css','utf8'),/data-form=glance|[.]te-glance-/);
    assert.doesNotMatch(readFileSync(root+'cockpit.css','utf8'),/--session-|session-transition-flash|[.]session-state/);
    for(const [name,hash]of Object.entries(manifest.files))assert.equal(digest(readFileSync(root+name)),hash,name);
    for(const name of Object.keys(manifest.files).filter(name=>name.endsWith('.css'))){
      const css=readFileSync(root+name,'utf8');
      const teBreathe='@media (prefers-reduced-motion:no-preference) {\n  .te-deck[data-active=true][data-reduce-motion=false]:not([data-steady-lamp=true]) .te-sub[data-running=true][aria-pressed=false] .te-running-lamp {\n    animation:te-breathe var(--te-lamp-breath-time) cubic-bezier(.45,0,.55,1) infinite;\n  }\n}';
      if(name==='cockpit.css'){
        assert.equal(css.split(teBreathe).length-1,edition==='official'?1:0,'only active TE Deck working lamps and Glance activity dots breathe');
        if(edition==='official')assert.match(css,/--te-lamp-breath-time:\s*4s\s*;/,'the working lamp keeps the signed 4s period');
      }
      assert.doesNotMatch(css.replace(teBreathe,''),/\binfinite\b/i,name);
    }
    const html=readFileSync(root+'index.html','utf8');
    for(const rule of ["connect-src 'none'","frame-src 'none'","object-src 'none'","base-uri 'none'","form-action 'none'"])assert.ok(html.includes(rule));
    // The page runs no timer of its own: every repaint comes from the native side or an input.
    for(const name of Object.keys(manifest.files).filter(name=>name.endsWith('.js')))assert.doesNotMatch(readFileSync(root+name,'utf8'),/\b(?:setTimeout|setInterval|requestAnimationFrame)\s*\(/,name);
    if(edition==='official'){assert.ok(Object.hasOwn(manifest.files,'assets/brands/SOURCES.md'));assert.match(readFileSync(root+'NOTICES.txt','utf8'),/Vendor marks: third-party trademarks.*assets\/brands\/SOURCES[.]md/);}
    else assert.equal(existsSync(root+'assets/brands'),false,'community has no vendor marks');
    for(const name of Object.keys(manifest.files)){
      assert.doesNotMatch(name,/workbench-data|three[.]|^runtime\/|^study\/|^prototype\/|[.]webp$/i);
      const brands=['openai-white','claude','cursor','copilot','opencode','zai-white','zhipu','x-white','qwen','alibaba','deepseek','kimi-white','minimax','gemini','xiaomi','grok','kiro','amp'].map(mark=>`assets/brands/${mark}.svg`);
      if(name.endsWith('.svg'))assert.ok(edition==='official'&&['assets/te/deck-silver.svg','assets/te/deck-black.svg','assets/te/logo/ring-silver-ink-24.svg','assets/te/logo/ring-silver-ink-32.svg','assets/te/logo/ring-black-ink-24.svg','assets/te/logo/ring-black-ink-32.svg',...brands].includes(name),`unapproved SVG: ${name}`);
    }
    execFileSync(process.execPath,[project+'build.mjs',...(edition==='official'?['--official']:[])],{stdio:'pipe',env:buildEnv});
    assert.deepEqual(JSON.parse(readFileSync(root+'bundle-manifest.json')),manifest);
    if(edition==='community') {
      assert.equal(existsSync(root+'VISUAL-LICENSE.md'),false);
      assert.equal(existsSync(root+'fonts'),false);
    }else{
      assert.match(readFileSync(root+'VISUAL-LICENSE.md','utf8'),/ModelPlan Official Visuals/);
      assert.equal(existsSync(root+'fonts/manrope/OFL.txt'),true);
    }
  }
});
