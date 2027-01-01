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
test('community ships the TE Deck layout and native hardware keeps only the two displays',()=>{
  execFileSync(process.execPath,[project+'build.mjs'],{stdio:'pipe',env:buildEnv});
  const root=project+'.tmp/community/';
  const css=readFileSync(root+'cockpit.css','utf8');
  const {surfaces}=JSON.parse(readFileSync(project+'../shared/te/layout/deck.layout.json','utf8'));
  const deck=surfaces.find(surface=>surface.id==='range-lever');
  const part=id=>deck.parts.find(item=>item.id===id);
  const rule=selector=>{
    const start=css.indexOf(selector+' {');
    assert.notEqual(start,-1,selector);
    return css.slice(start,css.indexOf('}',start));
  };
  const layout=rule('.te-deck[data-form=deck]');
  assert.ok(layout.includes('width: '+deck.width+'px'));
  assert.ok(layout.includes('height: '+deck.height+'px'));
  for(const [selector,box] of [['.te-screen',part('lcd-main').bezel],['.te-dot',part('lcd-model').bezel],
    ['.te-range',part('range-lever').rect],['.te-dial',part('knob').rect]]){
    const style=rule(selector);
    for(const [key,value] of Object.entries({left:box.x,top:box.y,width:box.w,height:box.h})){
      assert.ok(style.includes(key+': '+value+'px'),selector+' '+key);
    }
  }
  assert.match(rule('.te-deck > .te-key'),/position: absolute/);
  assert.match(rule('.te-deck[data-hardware=native] > :not(.te-screen, .te-dot, .te-keyboard-help)'),/display: none/);
  assert.doesNotMatch(css,/url\(|LicenseRef-ModelPlan-Visuals/);
});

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
    const scene='runtime/field-scene/launch-field.js';
    assert.equal(Object.hasOwn(manifest.files,scene),edition==='official',scene);
    assert.equal(Object.hasOwn(manifest.files,'runtime/field-scene/cockpit-scene.bundle.js'),false,'the D39 scene is gone');
    // Only the field's own page (script and stylesheet link) names the component, and the script imports it dynamically
    // (glm-618-2: the ban covers every other file).
    for(const name of Object.keys(manifest.files).filter(name=>/\.(?:js|html|css)$/.test(name)&&name!==scene&&name!=='src/field-page.js'&&name!=='field.html'&&name!=='flight.html'&&name!=='flight-inspection.js'&&!name.startsWith('runtime/')))assert.doesNotMatch(readFileSync(root+name,"utf8"),/field-scene|cockpit-scene/,name);
    assert.equal(Object.hasOwn(manifest.files,'field.html'),edition==='official','field.html');
    if(edition==='official'){
      assert.match(readFileSync(root+'src/field-page.js','utf8'),/await import\(url\)/);
      assert.match(readFileSync(root+'src/field-page.js','utf8'),/dim:false/,'native paints the dim (D298)');
      assert.match(readFileSync(root+'field.html','utf8'),/href="runtime\/field-scene\/launch-field\.css"/);
    }
    else for(const gone of ['src/field-page.js','src/field-shape.js'])assert.equal(Object.hasOwn(manifest.files,gone),false);
    // D207: the scene flies the website's fleet r4 rockets; their atlases ship once, beside the vendor marks under the
    // scene's base URL (./assets/), byte-equal to the reserved registry, and the community edition has none.
    const atlases=Object.keys(manifest.files).filter(name=>name.startsWith('assets/art/rockets/'));
    assert.equal(Object.hasOwn(manifest.files,'flight.html'),edition==='official');
    assert.equal(Object.hasOwn(manifest.files,'flight.js'),edition==='official');
    assert.equal(Object.hasOwn(manifest.files,'flight-inspection.js'),edition==='official');
    assert.equal(Object.hasOwn(manifest.files,'launch-flight.js'),edition==='official');
    assert.equal(Object.hasOwn(manifest.files,'deck-flight.js'),edition==='official');
    if (edition==='official') {
      assert.equal(manifest.files['launch-flight.js'], JSON.parse(readFileSync(project+'../official-visuals/runtime/manifest.json','utf8')).files.find(f=>f.file==='launch-flight/launch-flight.js').sha256);
      for (const name of atlases.filter(name=>!name.includes('/flat/'))) assert.equal(manifest.files['flight-assets/art/rockets/'+name.slice(19)],manifest.files[name],name);
      for (const name of ['alibaba','claude','kimi-white','meta','openai-white','xiaomi-mi','qwen','zai-white','minimax','gemini','xiaomi','x-white','deepseek']) assert.ok(manifest.files[`flight-assets/brands/${name}.svg`],name);
    }
    if(edition==='official'){
      const policy=JSON.parse(readFileSync(project+'../../source-policy.json','utf8')).reservedVisuals.binaries;
      const vehicles=['falcon9','falcon-heavy','new-glenn','vulcan','long-march-2f','long-march-5','long-march-3b','starship'];
      const sprites=atlases.filter(name=>name.startsWith('assets/art/rockets/flat/'));
      assert.deepEqual(atlases.filter(name=>!sprites.includes(name)).sort(),vehicles.flatMap(v=>['512','256','mat'].map(p=>`assets/art/rockets/${v}-${p}.webp`)).sort());
      assert.equal(sprites.length,114,'WP-22: the 2D fallback sprites ship with the official edition');
      for(const name of atlases)assert.equal(manifest.files[name],policy['desktop/official-visuals/runtime/field-scene/rockets/'+name.slice(19)],name);
      assert.ok(!Object.keys(manifest.files).some(name=>name.startsWith('runtime/field-scene/rockets/')),'atlases ship once');
      const code=readFileSync(root+scene,'utf8');assert.match(code,/art\/rockets\//);assert.match(code,/art\/rockets\/flat\//);
      // Offline only: the component names no network host but the three.js shader citation and the SVG/XHTML namespaces.
      assert.deepEqual([...new Set(code.match(/https?:\/\/[a-z0-9.-]+/gi))].sort(),['http://www.w3.org','https://jcgt.org']);
    } else assert.deepEqual(atlases,[]);
    for(const name of Object.keys(manifest.files).filter(name=>name.endsWith('.js')&&name!==scene&&name!=='launch-flight.js'&&name!=='deck-flight.js'&&name!=='flight.js'))assert.doesNotMatch(readFileSync(root+name,'utf8'),/\b(?:setTimeout|setInterval|requestAnimationFrame)\s*\(/,name);
    if(edition==='official'){assert.ok(Object.hasOwn(manifest.files,'assets/brands/SOURCES.md'));assert.match(readFileSync(root+'NOTICES.txt','utf8'),/Vendor marks: third-party trademarks.*assets\/brands\/SOURCES[.]md/);}
    else assert.equal(existsSync(root+'assets/brands'),false,'community has no vendor marks');
    for(const name of Object.keys(manifest.files)){
      if(name.startsWith('runtime/'))assert.ok(edition==='official'&&/^runtime\/(manifest\.json|field-scene\/(README\.md|launch-field\.(js|css)))$/.test(name),name);
      if(name.endsWith('.webp'))assert.ok(atlases.includes(name)||name.startsWith('flight-assets/art/rockets/'),name);
      assert.doesNotMatch(name,/workbench-data|three[.]|^study\/|^prototype\//i);
      const brands=['openai-white','claude-rounded','claude','cursor','copilot','opencode','zai-white','zhipu','x-white','qwen','alibaba','deepseek','kimi-white','minimax','gemini','xiaomi','grok','kiro','amp'].map(mark=>`assets/brands/${mark}.svg`);
      if(name.endsWith('.svg')&&!name.startsWith('flight-assets/brands/'))assert.ok(edition==='official'&&['assets/te/deck-silver.svg','assets/te/deck-black.svg','assets/te/logo/ring-silver-ink-24.svg','assets/te/logo/ring-silver-ink-32.svg','assets/te/logo/ring-black-ink-24.svg','assets/te/logo/ring-black-ink-32.svg',...brands].includes(name),`unapproved SVG: ${name}`);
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
