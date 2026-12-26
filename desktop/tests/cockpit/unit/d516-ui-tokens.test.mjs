// SPDX-License-Identifier: MIT
// D516/D519 STANDARD section 3: one colour token table for web and native. Lint: generated files in sync, the near-duplicate
// hexes the standard retires are gone, native status and
// notice colours come from UIToken and not from AppKit system colours, and the three hint levels have one token each.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {dirname,resolve,relative,join} from 'node:path';

const desktop=resolve(dirname(fileURLToPath(import.meta.url)),'../../..');
const read=p=>readFileSync(resolve(desktop,p),'utf8');
const tokens=JSON.parse(read('shared/ui-tokens.json'));
const colours={...tokens.skins.rocket.colours,...tokens.colours};
const walk=(dir,pred,out=[])=>{for(const e of readdirSync(resolve(desktop,dir),{withFileTypes:true})){const p=join(dir,e.name);if(e.isDirectory()){if(!['node_modules','.build','.tmp','generated'].includes(e.name))walk(p,pred,out);}else if(pred(p))out.push(p);}return out;};
const HEX=/#[0-9a-fA-F]{6}\b/g;
const GENERATED=new Set(['cockpit/prototype/prototype-tokens.css','cockpit/src/ui-tokens.ts']);
// maker identity (ADR 0007) and art stay outside this lint.
const EXEMPT=new Set(['cockpit/src/livery-table.ts','cockpit/prototype/prototype-theme.css','cockpit/prototype/prototype-rocket.css','cockpit/prototype/prototype-style.css',...GENERATED]);
const cockpitFiles=()=>[...walk('cockpit/web',p=>p.endsWith('.css')),...walk('cockpit/prototype',p=>p.endsWith('.css')),...walk('cockpit/src',p=>p.endsWith('.ts'))].filter(p=>!EXEMPT.has(p));

test('generated token files match shared/ui-tokens.json',()=>{
 execFileSync(process.execPath,[resolve(desktop,'scripts/gen-ui-tokens.mjs'),'--check'],{stdio:'pipe'});
});

test('the day column and the dark column exist for every token and the red text variant is #ff5f5f',()=>{
 for(const [name,t] of Object.entries(colours)){assert.match(t.dark,/^#[0-9a-f]{6}$/,name);assert.match(t.day,/^#[0-9a-f]{6}$/,name);}
 assert.equal(colours['status.crit.text'].dark,'#ff5f5f');
 assert.equal(colours['status.crit'].dark,'#ef4444');
 assert.equal(colours.info.dark,'#9fd2ff');
});

test('retired near-duplicate hexes (STANDARD 3, rule 4) appear nowhere in the cockpit sources',()=>{
 const retired=['f2b84b','e7bb83','dfb16d','e7bc86','c6ccd4','b9c2ca','c3cad0','7d868e','5d6873','6f7a85','f6d38a','e26b53','62d5ff','9cc2ff','c4b5ff','7fd4b8','e8c788'];
 const hits=[];
 for(const f of [...cockpitFiles(),...EXEMPT].filter(f=>!GENERATED.has(f)&&f!=='cockpit/src/livery-table.ts')){const t=read(f);for(const h of retired)if(new RegExp('#'+h+'\\b','i').test(t))hits.push(f+' '+h);}
 assert.deepEqual(hits,[]);
});

const forbidden=new Set(Object.entries(colours)
 .filter(([name])=>name==='info'||name.startsWith('status.'))
 .flatMap(([,token])=>[token.dark,token.day]));

function rawStatusColours(source){
 return (source.match(HEX)||[]).map(h=>h.toLowerCase()).filter(h=>forbidden.has(h));
}

test('ordinary hex values are allowed and both themes forbid raw status and info colours in either case',()=>{
 assert.deepEqual(rawStatusColours('#123456 #abcdef'),[]);
 for(const [name,token] of Object.entries(colours)){
  if(name!=='info'&&!name.startsWith('status.'))continue;
  for(const theme of ['dark','day']){
   const value=token[theme];
   for(const hex of [value,value.toUpperCase()]){
    assert.deepEqual(rawStatusColours('color: '+hex),[value],name+' '+theme+' '+hex);
   }
  }
 }
});

test('cockpit CSS and TS use tokens for status and info colours',()=>{
 const tokenRaw=[];
 for(const f of cockpitFiles()){
  const statusRaw=rawStatusColours(read(f));
  if(statusRaw.length)tokenRaw.push(f+' '+statusRaw.join(','));
 }
 assert.deepEqual(tokenRaw,[],'status/info colours come from var(--st-*) / UI_TOKEN');
});

test('--blue is one colour and the legacy palette no longer reaches the cockpit build',()=>{
 const defs=[];
 for(const f of walk('cockpit/prototype',p=>p.endsWith('.css')).concat(walk('cockpit/web',p=>p.endsWith('.css'))))for(const m of read(f).matchAll(/--blue:([^;}]+)/g))defs.push(m[1].trim());
 assert.deepEqual([...new Set(defs)],['var(--trial)']);
 const style=read('cockpit/prototype/prototype-style.css');
 assert.doesNotMatch(style,/--red:#|--blue:#|--gold:#/);
});

test('three hint levels, one token each; amber is a hint colour only for the run-out warning (D667 supersedes D516 there)',()=>{
 const css=read('cockpit/prototype/prototype-tokens.css');
 assert.match(css,/--hint-alert:var\(--st-crit-text\)/);assert.match(css,/--hint-notice:var\(--trial\)/);assert.match(css,/--hint-normal:var\(--ink-2\)/);
 const mfd=read('cockpit/prototype/prototype-mfd.css'),eng=read('cockpit/prototype/prototype-engine.css'),ck=read('cockpit/web/cockpit.css');
 assert.match(mfd,/\.al-red,\.al-amber\{color:var\(--hint-alert\)\}\.al-blue\{color:var\(--hint-notice\)\}/);
 assert.match(ck,/\.al-grey\{color:var\(--hint-normal-label\)\}/);
 assert.match(eng,/\.qtxt\.warn,\.ck-eng \.qtxt\.crit\{color:var\(--hint-alert\)\}/);
 // D667 (owner 2026-12-09): "预计 … 后用完" is the amber warning, red text stays for credits being drawn (.ql2.crit).
 assert.match(ck,/\.ck-eng \.qlines \.ql2\.warn\{color:var\(--st-mid\)\}\.ck-eng \.qlines \.ql2\.crit\{color:var\(--hint-alert\)\}/);
 for(const sel of ['.ag-run span','.w7-run span','.mo-m.runout','.cp-l.warn'])assert.ok((ck+eng).split('\n').some(l=>l.includes(sel)&&/^[^{]*\{[^}]*color:var\(--st-mid\)/.test(l.split(sel)[1]??'')),'D667 run-out amber: '+sel);
 // Amber stays off every other hint: plain .qtxt lines and the crit line never take it.
 for(const sel of ['.qtxt.crit','.ql2.crit'])for(const line of (ck+eng).split('\n').filter(l=>l.includes(sel)))assert.doesNotMatch(line.split(sel)[1]??'',/^[^{]*\{[^}]*color:var\(--st-mid\)/,sel);
});

const swiftFiles=()=>walk('native',p=>p.endsWith('.swift')&&!/\/(Tests|ShellTests|InstrumentProof|WindowInputProof|LogicChecks|S1GalleryCore|\.build)\//.test(p)&&!p.endsWith('UIToken.swift'));
test('native status, notice and star colours come from UIToken, not AppKit system colours',()=>{
 const re=/\.(systemRed|systemOrange|systemGreen|systemYellow|systemBlue)\b/g,hits=[];
 // art effects (working glow, resource pool shimmer) keep system hues: they are never text or status marks.
 const ART=new Set(['native/Sources/ModelPlanPrimitives/ResourcePool.swift','native/ModelPlanAppIntegration/Sources/ModelPlanAppIntegration/QuotaWidgetSpotlight.swift']); // spotlight: system-accent halo fallback (window chrome)
 for(const f of swiftFiles()){if(ART.has(f))continue;const n=(read(f).match(re)||[]).length;if(n)hits.push(f+' '+n);}
 assert.deepEqual(hits,[]);
 for(const f of swiftFiles()){const t=read(f);assert.doesNotMatch(t,/52\.0\/255,\s*199\.0\/255,\s*89\.0\/255/,f+': the hard-coded green notice');}
});

test('every native module that uses UIToken carries the generated file; pure RGB tables equal the token file',()=>{
 for(const f of swiftFiles()){if(!/UIToken\./.test(read(f)))continue;const dir=f.split('/').slice(0,-1);
  let ok=false;for(let i=dir.length;i>1;i--){if(existsSync(resolve(desktop,dir.slice(0,i).join('/'),'UIToken.swift'))||(i===dir.length&&false)){ok=true;break;}}
  if(!ok){ // the file lives in the module's source root: search the sibling folders of the module
   const mod=dir.slice(0,2).join('/');ok=walk(mod,p=>p.endsWith('/UIToken.swift')).length>0;}
  assert.ok(ok,f+' needs a UIToken.swift in its module');}
 const ring=read('native/ModelPlanDock/Logic/DockPluginRing.swift');
 const have=[...ring.matchAll(/case \.(warning|critical|normal)[^\n]*c\(0x([0-9a-f]{6})\)/g)].map(m=>[m[1],'#'+m[2]]);
 const want={warning:colours['status.warn'].dark,critical:colours['status.crit'].dark,normal:colours['status.ok'].dark};
 for(const [k,v] of have)assert.equal(v,want[k],'DockPluginStatusColour '+k);
 assert.ok(have.length>=2);
});

test('D516 hint tokens: Settings reader states and overview alerts use hint levels, the Dock has no colour literals',()=>{
 const settings=read('native/ModelPlanSettings/Sources/ModelPlanSettings/SettingsScopeConsentView.swift');
 assert.doesNotMatch(settings,/UIToken\.warn/,'reader-state phrases are normal ink or notice, never the gauge amber');
 assert.match(settings,/UIToken\.hintNormal/);assert.match(settings,/UIToken\.hintNotice/);
 const overview=read('native/ModelPlanInstruments/Sources/ModelPlanInstruments/NeutralOverviewRecipe.swift');
 assert.doesNotMatch(overview,/UIToken\.warn/);assert.match(overview,/UIToken\.hintAlert/);assert.match(overview,/UIToken\.hintNotice/);
 const dock=read('native/ModelPlanDock/Native/DockSliverView.swift');
 assert.doesNotMatch(dock,/\d+\.0\/255/,'DockSliverView takes blue/amber/green from UIToken');
 assert.match(dock,/UIToken\.warn/);assert.match(dock,/UIToken\.info/);assert.match(dock,/UIToken\.ok/);
 for(const f of ['native/Sources/ModelPlanPrimitives/UIToken.swift','native/ModelPlanDock/Native/UIToken.swift']){
  const t=read(f);for(const n of ['hintNormal','hintNormalLabel','hintNotice','hintAlert','hintAlertMark'])assert.match(t,new RegExp('static var '+n+':'),f+' '+n);
 }
});
