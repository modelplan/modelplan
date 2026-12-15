// SPDX-License-Identifier: MIT
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const fs=require('node:fs'),path=require('node:path'),{ PNG }=require(process.env.PNG_MODULE || '../../../cockpit/node_modules/playwright-core/lib/utilsBundle.js');
const [ref,metal,out]=process.argv.slice(2);
if (!ref || !metal || !out) throw new Error('usage: compare-lamps.mjs <WebKit dir> <Metal dir> <output dir>');
fs.mkdirSync(out,{recursive:true});
const lamps=JSON.parse(fs.readFileSync(path.join(ref,'lamps.json')));
const rows=[],matrix=[];
const pixel=(im,x,y)=>[...im.data.subarray((y*im.width+x)*4,(y*im.width+x)*4+3)];
for(const {theme,style,state,cx,cy} of lamps) {
 const a=PNG.sync.read(fs.readFileSync(path.join(ref,`${theme}-${state}.png`)));
 const b=PNG.sync.read(fs.readFileSync(path.join(metal,`${theme}-${state}.png`)));
 const pad=(b.width-a.width)/2;
 if(a.width!==1160||a.height!==1056||pad!==128) throw new Error('Unexpected comparison size');
 const results=[];
 for(let i=0;i<16;i++){
   const r=.25+.5*i,x=Math.floor((cx+r)*2),y=Math.floor(cy*2);
   const p=pixel(a,x,y),q=pixel(b,x+pad,y+pad);
   const d=Math.max(...p.map((v,k)=>Math.abs(v-q[k])));
   results.push({distance:r,webkit:p,metal:q,max:d});
   rows.push([theme,style,state,r,...p,...q,d].join(','));
 }
 matrix.push({theme,style,state,max:Math.max(...results.map(x=>x.max)),fails:results.filter(x=>x.max>10).length,results});
 const span=36,scale=4,img=new PNG({width:span*scale*2,height:span*scale});
 for(let y=0;y<img.height;y++)for(let x=0;x<img.width;x++){
   const side=x>=span*scale, p=side?b:a;
   const sx=Math.floor(cx*2)-span/2+Math.floor((x%(span*scale))/scale)+(side?pad:0);
   const sy=Math.floor(cy*2)-span/2+Math.floor(y/scale)+(side?pad:0);
   const i=(y*img.width+x)*4;const rgb=pixel(p,sx,sy);
   img.data.set([...rgb,255],i);
 }
 fs.writeFileSync(path.join(out,`${theme}-${style}-${state}-4x.png`),PNG.sync.write(img));
}
if(matrix.length!==24 || new Set(matrix.map(x=>[x.theme,x.style,x.state].join('/'))).size!==24) throw new Error('Expected 24 distinct combinations');
fs.writeFileSync(path.join(out,'samples.csv'),'Finish,Key,Lamp,Distance pt,WebKit R,WebKit G,WebKit B,Metal R,Metal G,Metal B,Max abs RGB\n'+rows.join('\n')+'\n');
fs.writeFileSync(path.join(out,'metrics.json'),JSON.stringify(matrix,null,2)+'\n');
console.log(matrix.map(({theme,style,state,max,fails})=>[theme,style,state,max,fails].join('\t')).join('\n'));
if (matrix.some(row => row.fails > 0)) process.exitCode = 1;
