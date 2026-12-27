// SPDX-License-Identifier: MIT
// Pure helpers of the TE prototype-vs-build diff tool (D766): colour/length comparison, explained-diff matching, verdict, report.
// The browser half lives in te-proto-diff.mjs.
import { EVIDENCE_NOTE } from '../../tests/cockpit/fidelity/reference.mjs';

export const STYLE_PROPS=['color','backgroundColor','backgroundImage','borderTopColor','borderTopWidth','borderTopStyle','borderBottomColor','borderBottomWidth',
 'borderTopLeftRadius','boxShadow','opacity','fontFamily','fontSize','fontWeight','letterSpacing','textTransform','outlineColor','outlineWidth','outlineStyle'];
/** Compare the prototype as it opens (#2640), skipping the older CSS layer in the same file. */
export const REFERENCE_MATERIAL='d26';
// In that material a canvas draws the surface of the keys, the knob and the screen. Their elements compute to "transparent" and "none" there,
// which says nothing about the design, so these properties are neither recorded nor compared. Text, boxes, opacity and outlines are.
const SURFACE=['backgroundColor','backgroundImage','borderTopColor','borderTopWidth','borderTopStyle','borderBottomColor','borderBottomWidth','borderTopLeftRadius','boxShadow'];
export const drawnOnCanvas=part=>part.startsWith('key-')||part==='knob'||part==='screen';
export const comparedProps=(part,props=STYLE_PROPS)=>drawnOnCanvas(part)?props.filter(p=>!SURFACE.includes(p)):props;

const COLOUR=new Set(['color','backgroundColor','borderTopColor','borderBottomColor','outlineColor']);
const LENGTH=new Set(['borderTopWidth','borderBottomWidth','borderTopLeftRadius','fontSize','letterSpacing','outlineWidth']);
export const BOX_TOLERANCE=1;
export const COLOUR_TOLERANCE=2;
export const LENGTH_TOLERANCE=0.5;

export function parseColor(s){
 if(typeof s!=='string')return null;
 const t=s.trim().toLowerCase();
 if(t==='transparent')return [0,0,0,0];
 const m=t.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/);
 if(!m)return null;
 const a=m[4]===undefined?1:m[4].endsWith('%')?parseFloat(m[4])/100:parseFloat(m[4]);
 return [Number(m[1]),Number(m[2]),Number(m[3]),a];
}
export function colorsClose(a,b,tol=COLOUR_TOLERANCE){
 const x=parseColor(a),y=parseColor(b);
 if(!x||!y)return a===b;
 if(x[3]===0&&y[3]===0)return true;
 return [0,1,2].every(i=>Math.abs(x[i]-y[i])<=tol)&&Math.abs(x[3]-y[3])<=0.02;
}
const px=s=>{if(s==='normal')return 0;const n=parseFloat(s);return Number.isFinite(n)?n:null};
const family=s=>String(s).split(',')[0].replace(/["']/g,'').trim().toLowerCase();
const flat=s=>String(s).replace(/\s+/g,' ').trim();

export function diffBox(p,i,tol=BOX_TOLERANCE){
 const out=[];
 for(const prop of ['x','y','w','h'])if(Math.abs(p[prop]-i[prop])>tol)out.push({prop,proto:p[prop],impl:i[prop]});
 return out;
}
export function diffStyles(p,i,props=STYLE_PROPS){
 const out=[];
 for(const prop of props){
  const a=p[prop],b=i[prop];
  if(a===undefined&&b===undefined)continue;
  let same;
  if(COLOUR.has(prop))same=colorsClose(a,b);
  else if(LENGTH.has(prop)){const x=px(a),y=px(b);same=x!==null&&y!==null?Math.abs(x-y)<=LENGTH_TOLERANCE:flat(a)===flat(b)}
  else if(prop==='fontFamily')same=family(a)===family(b);
  else if(prop==='opacity')same=Math.abs(Number(a)-Number(b))<=0.02;
  else same=flat(a)===flat(b);
  if(!same)out.push({prop,proto:a,impl:b});
 }
 return out;
}

// explained: [{part?, state?, theme?, interaction?, prop?, kind?, reason, ref?}]. A missing field matches anything; an entry without a reason explains nothing.
export function applyExplained(diffs,explained=[]){
 const fields=['part','state','theme','interaction','prop','kind'];
 return diffs.map(d=>{
  const hit=explained.find(e=>e.reason&&String(e.reason).trim()&&fields.every(f=>e[f]===undefined||e[f]==='*'||e[f]===d[f]));
  return {...d,explained:hit?hit.reason+(hit.ref?' ('+hit.ref+')':''):null};
 });
}
export function verdict(diffs,missing=[]){
 if(diffs.some(d=>!d.explained))return 'DIFFERENT';
 if(missing.length)return 'INCOMPLETE';
 return diffs.length?'EXPLAINED':'ZERO-DIFF';
}
// F08: a mapped part absent in ANY interaction lookup (before or during hover/press/focus), on either side, is a missing part.
export function interactionMissing({part,tag,interaction,regionOnly=false,pbase,ibase,p2,i2}){
 const out=[],state=tag+'/'+interaction;
 if(!regionOnly&&(!pbase?.found||!p2?.found))out.push({part,state,side:'prototype'});
 if(!ibase?.found||!i2?.found)out.push({part,state,side:'build'});
 return out;
}
export const stateKey=(state,theme,interaction,part)=>[state,theme,interaction,part].filter(Boolean).join('/');

const cell=v=>String(v??'').replace(/\|/g,'\\|').replace(/\n/g,' ');
export function renderReport({meta={},diffs,pixels,missing,errors,pixelTolerance=0.01}){
 const v=verdict(diffs,missing);
 const open=diffs.filter(d=>!d.explained),done=diffs.filter(d=>d.explained);
 const L=[];
 L.push('# TE prototype vs build diff','');
 L.push(EVIDENCE_NOTE,'');
 L.push('Verdict: '+v,'');
 L.push('- prototype: '+(meta.proto??'-'),'- language: '+(meta.lang??'-')+', themes: '+(meta.themes??[]).join(', '),'- rendered: '+(meta.when??'-'),'- unexplained: '+open.length+', explained: '+done.length+', missing parts: '+missing.length+', errors: '+errors.length,'');
 const table=(title,rows)=>{
  L.push('## '+title,'');
  if(!rows.length){L.push('None.','');return}
  L.push('| state | theme | interaction | part | kind | property | prototype | build | note |','|---|---|---|---|---|---|---|---|---|');
  for(const d of rows)L.push('| '+[d.state,d.theme,d.interaction??'base',d.part,d.kind,d.prop,d.proto,d.impl,d.explained??''].map(cell).join(' | ')+' |');
  L.push('');
 };
 table('Unexplained differences',open);
 table('Explained differences',done);
 L.push('## Pixel diff per state','');
 if(!pixels.length)L.push('None.','');
 else{
  L.push('| state | theme | interaction | part | differing pixels | share | image |','|---|---|---|---|---|---|---|');
  for(const p of pixels)L.push('| '+[p.state,p.theme,p.interaction,p.part??'(whole state)',p.diffPixels+' / '+p.total,(p.ratio*100).toFixed(2)+'%'+(p.ratio>pixelTolerance?' (over '+(pixelTolerance*100)+'%)':''),p.image??''].map(cell).join(' | ')+' |');
  L.push('','Fixtures differ between prototype and build (vendors, numbers, models). Whole-state pixel shares give context for the box and style differences.','');
 }
 L.push('## Missing parts','');
 if(!missing.length)L.push('None.','');
 else{L.push('| state | part | missing on |','|---|---|---|');for(const m of missing)L.push('| '+[m.state,m.part,m.side].map(cell).join(' | ')+' |');L.push('')}
 L.push('## Errors','');
 if(!errors.length)L.push('None.','');else{for(const e of errors)L.push('- '+cell(e));L.push('')}
 return L.join('\n');
}
