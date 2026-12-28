// SPDX-License-Identifier: MIT
// The pure half of the TE prototype-vs-build diff tool (desktop/cockpit/tools/te-proto-diff.mjs, D766).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseColor,colorsClose,diffBox,diffStyles,applyExplained,verdict,renderReport,stateKey,interactionMissing,comparedProps,REFERENCE_MATERIAL,STYLE_PROPS} from '../../../cockpit/tools/te-proto-diff-lib.mjs';

test('colours parse from computed rgb and rgba values',()=>{
 assert.deepEqual(parseColor('rgb(10, 20, 30)'),[10,20,30,1]);
 assert.deepEqual(parseColor('rgba(10, 20, 30, 0.5)'),[10,20,30,0.5]);
 assert.deepEqual(parseColor('transparent'),[0,0,0,0]);
 assert.equal(parseColor('url(x)'),null);
});
test('colours within the tolerance are equal and two fully transparent colours always are',()=>{
 assert.ok(colorsClose('rgb(10, 20, 30)','rgb(11, 19, 30)'));
 assert.ok(!colorsClose('rgb(10, 20, 30)','rgb(30, 20, 30)'));
 assert.ok(colorsClose('rgba(255, 0, 0, 0)','transparent'));
 assert.ok(!colorsClose('rgba(0, 0, 0, 0.5)','rgba(0, 0, 0, 1)'));
});
test('box differences name the axis and ignore sub-pixel noise',()=>{
 assert.deepEqual(diffBox({x:20,y:100,w:76,h:40},{x:20.4,y:100,w:76,h:40}),[]);
 assert.deepEqual(diffBox({x:20,y:100,w:76,h:40},{x:20,y:108,w:80,h:40}),[{prop:'y',proto:100,impl:108},{prop:'w',proto:76,impl:80}]);
});
test('style differences cover colour, border, shadow, radius and font, with per-kind tolerance',()=>{
 const a={color:'rgb(0, 0, 0)',borderTopWidth:'1px',boxShadow:'rgba(0, 0, 0, 0.2) 0px 1px 0px 0px',borderTopLeftRadius:'6px',fontFamily:'"Inter", sans-serif',fontSize:'11px',fontWeight:'600'};
 assert.deepEqual(diffStyles(a,{...a,fontFamily:'Inter,sans-serif',borderTopLeftRadius:'6.3px',color:'rgb(1, 0, 0)'}),[]);
 const d=diffStyles(a,{...a,boxShadow:'none',fontSize:'13px',borderTopWidth:'2px'});
 assert.deepEqual(d.map(x=>x.prop).sort(),['borderTopWidth','boxShadow','fontSize']);
 assert.equal(diffStyles(a,{...a,fontFamily:'Mono'}).length,1);
 assert.deepEqual(diffStyles({letterSpacing:'0.22px'},{letterSpacing:'normal'}),[],'normal spacing is zero');
 assert.equal(diffStyles({letterSpacing:'2px'},{letterSpacing:'normal'}).length,1);
});
test('an explained entry matches by part, state, theme and prop; missing fields match anything',()=>{
 const diffs=[{part:'knob',state:'quota-4plans',theme:'silver',prop:'w',kind:'box'},{part:'key-page-quota',state:'quota-4plans',theme:'black',prop:'boxShadow',kind:'style'}];
 const out=applyExplained(diffs,[{part:'knob',reason:'D24: cap is smaller in the prototype only',ref:'audit A-pre'}]);
 assert.equal(out[0].explained,'D24: cap is smaller in the prototype only (audit A-pre)');
 assert.equal(out[1].explained,null);
 assert.equal(applyExplained(diffs,[{part:'knob',theme:'black',reason:'x'}])[0].explained,null);
 assert.equal(applyExplained(diffs,[{part:'knob',reason:''}])[0].explained,null,'an entry needs a reason');
});
test('D766: the verdict is zero-diff, explained or different',()=>{
 assert.equal(verdict([]),'ZERO-DIFF');
 assert.equal(verdict([{explained:'r'}]),'EXPLAINED');
 assert.equal(verdict([{explained:'r'},{explained:null}]),'DIFFERENT');
});
test('F08: a missing mapped part is never ZERO-DIFF or EXPLAINED, and the report says so',()=>{
 const missing=[{part:'tape',state:'quota-4plans/silver',side:'build'}];
 assert.equal(verdict([],missing),'INCOMPLETE');
 assert.equal(verdict([{explained:'r'}],missing),'INCOMPLETE');
 assert.equal(verdict([{explained:null}],missing),'DIFFERENT');
 assert.equal(verdict([],[]),'ZERO-DIFF');
 const md=renderReport({meta:{},diffs:[],pixels:[],missing,errors:[]});
 assert.match(md,/Verdict: INCOMPLETE/);assert.doesNotMatch(md,/ZERO-DIFF/);
});
test('state keys are stable',()=>assert.equal(stateKey('quota-4plans','silver','hover','key-page-usage'),'quota-4plans/silver/hover/key-page-usage'));
test('the report lists the verdict, every unexplained diff and the pixel numbers',()=>{
 const md=renderReport({meta:{proto:'p.html',lang:'zh',themes:['silver','black'],when:'2026-12-12T00:00:00Z'},
  diffs:[{part:'knob',state:'quota-4plans',theme:'silver',kind:'box',prop:'w',proto:80,impl:72,explained:null},{part:'knob',state:'quota-4plans',theme:'silver',kind:'style',prop:'color',proto:'a',impl:'b',explained:'known'}],
  pixels:[{state:'quota-4plans',theme:'silver',interaction:'base',part:null,diffPixels:120,total:1000,ratio:0.12,image:'states/x.png'}],
  missing:[{part:'tape',state:'quota-4plans',side:'proto'}],errors:[]});
 assert.match(md,/Verdict: DIFFERENT/);
 assert.match(md,/Prototype evidence for pages without a state table/);
 assert.doesNotMatch(md,/tables are the contract/);
 assert.match(md,/knob/);assert.match(md,/12\.00%/);assert.match(md,/known/);assert.match(md,/tape/);
 assert.match(renderReport({meta:{},diffs:[],pixels:[],missing:[],errors:[]}),/Verdict: ZERO-DIFF/);
});
test('F08: a part missing in ANY interaction lookup, on either side, is recorded as missing',()=>{
 const f={found:true},n={found:false};
 const rec=(o)=>interactionMissing({part:'key',tag:'quota/silver',interaction:'press',regionOnly:false,pbase:f,ibase:f,p2:f,i2:f,...o});
 assert.deepEqual(rec({}),[]);
 // the prototype control matched before the press and vanished during it while the build counterpart remains
 assert.deepEqual(rec({p2:n}),[{part:'key',state:'quota/silver/press',side:'prototype'}]);
 assert.deepEqual(rec({i2:n}),[{part:'key',state:'quota/silver/press',side:'build'}]);
 assert.deepEqual(rec({pbase:n,p2:n}),[{part:'key',state:'quota/silver/press',side:'prototype'}]);
 assert.deepEqual(rec({ibase:n,i2:n}),[{part:'key',state:'quota/silver/press',side:'build'}]);
 assert.deepEqual(rec({p2:n,i2:n}).map(m=>m.side),['prototype','build']);
 // a region-only prototype part has no prototype lookup to fail
 assert.deepEqual(rec({regionOnly:true,pbase:null,p2:{found:true}}),[]);
 assert.equal(verdict([],rec({p2:n})),'INCOMPLETE');
});
test('F08: a focus target that accepts focus and then stops matching is recorded as missing',()=>{
 const f={found:true},n={found:false};
 // the focus re-query after the settle finds nothing on either side
 const proto=interactionMissing({part:'key',tag:'quota/silver',interaction:'focus',regionOnly:false,pbase:f,ibase:f,p2:n,i2:f});
 assert.deepEqual(proto,[{part:'key',state:'quota/silver/focus',side:'prototype'}]);
 const build=interactionMissing({part:'key',tag:'quota/silver',interaction:'focus',regionOnly:false,pbase:f,ibase:f,p2:f,i2:n});
 assert.deepEqual(build,[{part:'key',state:'quota/silver/focus',side:'build'}]);
 assert.equal(verdict([],proto),'INCOMPLETE');
});

test('#2640: the look the reference opens with is measured, and what it draws on a canvas is not compared',()=>{
 assert.equal(REFERENCE_MATERIAL,'d26');
 for(const part of ['key-all','knob','screen']){
  const props=comparedProps(part);
  assert.ok(!props.some(p=>/^(background|border|boxShadow)/.test(p)),part);
  for(const p of ['color','opacity','fontSize','outlineColor'])assert.ok(props.includes(p),part+' '+p);
 }
 assert.deepEqual(comparedProps('wordmark'),STYLE_PROPS);
 for(const file of ['../../../cockpit/tools/te-proto-diff.mjs','../fidelity/harness.mjs']){
  const src=readFileSync(new URL(file,import.meta.url),'utf8');
  assert.match(src,/D14\.material\(mat\)/,file);assert.doesNotMatch(src,/'d24'/,file);
 }
});
