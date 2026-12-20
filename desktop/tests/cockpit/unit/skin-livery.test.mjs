// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync,existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const repo=fileURLToPath(new URL('../../../../',import.meta.url));
const visuals=repo+'desktop/official-visuals/cockpit/';
const css=readFileSync(visuals+'hull/skin.css','utf8');
const policy=JSON.parse(readFileSync(repo+'source-policy.json','utf8')).reservedVisuals.binaries;
// Where a root-absolute url() in the bundled sheet comes from in the source tree.
const source=path=>path.startsWith('/assets/hull/')?'desktop/official-visuals/cockpit/hull/assets/'+path.slice(13):
  path.startsWith('/assets/porthole-switch')?'desktop/official-visuals/cockpit/strip/assets/'+path.slice(8):null;
const urls=text=>[...text.matchAll(/url\("([^"]+)"\)/g)].map(m=>m[1]);
// D604: the grey colourway is everything from its banner on; the rules before it are graphite's.
const [graphite,greyRaw]=css.split('/* ---- D604: original side-frame grey'),grey=greyRaw?.replace(/^[\s\S]*?\*\//,'');
test('D604: graphite stays the default; every grey rule is keyed on html[data-skin="grey"] and only grey files are named there',()=>{
  assert.ok(grey,'grey block present');
  assert.doesNotMatch(graphite.replace(/\/\*[\s\S]*?\*\//g,''),/data-skin|\/grey\//,'the default rules never name the grey colourway');
  const rules=grey.replace(/\/\*[\s\S]*?\*\//g,'').split('}').map(r=>r.trim()).filter(r=>r&&!r.startsWith('@media'));
  assert.ok(rules.length>=8);
  for(const rule of rules)assert.match(rule.replace(/^@media[^{]*\{\s*/,''),/^:root(\[data-theme="night"\])?\[data-skin="grey"\]/,rule.slice(0,80));
  for(const u of urls(grey))assert.match(u,/^\/assets\/(hull\/grey\/|porthole-switch-open-grey@3x\.png$)/,u);
  // The pack's six pieces that differ in grey: title edge, cap slab, aft plates, wall tile (and its mask), canopy frame, open switch.
  for(const piece of ['title-edge-1x','title-edge-2x','cap-slab.svg','aft-890-1x','aft-closed-2x','lower-skin-890-1x','lower-skin-890-2x','canopy-890-2x','porthole-switch-open-grey@3x'])assert.ok(urls(grey).some(u=>u.includes(piece)),piece);
});
test('D604: every file the sheet names exists and is registered with its SHA-256',()=>{
  for(const u of urls(css)){
    const rel=source(u);
    if(!rel){assert.ok(u.startsWith('/assets/logo.svg')||u.startsWith('/runtime/'),'unmapped url '+u);continue;}
    assert.ok(existsSync(repo+rel),rel);
    assert.equal(createHash('sha256').update(readFileSync(repo+rel)).digest('hex'),policy[rel],'registry hash: '+rel);
  }
  // Both colourways' pack pieces are in the source tree, registered, even those the page does not draw.
  for(const name of ['cap-closed-1x.png','cap-closed-2x.png','canopy-890-1x.png'])assert.ok(policy['desktop/official-visuals/cockpit/hull/assets/grey/'+name],name);
  for(const name of ['porthole-switch-open.png','porthole-switch-open@2x.png','porthole-switch-open@3x.png'])assert.ok(policy['desktop/official-visuals/cockpit/strip/assets/'+name],name);
});
test('D604: the page sets html[data-skin] from the host and never from its own storage',()=>{
  const view=readFileSync(repo+'desktop/cockpit/src/skins/rocket/view.ts','utf8');
  assert.match(view,/skin\(value\)\{document\.documentElement\.dataset\.skin=value;\}/);
  assert.doesNotMatch(readFileSync(repo+'desktop/cockpit/src/bridge.ts','utf8'),/localStorage|sessionStorage/);
});
