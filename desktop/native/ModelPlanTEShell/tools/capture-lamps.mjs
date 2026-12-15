// SPDX-License-Identifier: MIT
// Run through the project heavy lock. The frozen prototype stays outside the checkout.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const {webkit} = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || '../../../cockpit/node_modules/playwright');
const [prototype,out]=process.argv.slice(2);
if (!prototype || !out) throw new Error('usage: capture-lamps.mjs <frozen d26-final-v2.html> <output directory>');
if (createHash('md5').update(await readFile(prototype)).digest('hex') !== 'b10598611fbb983b5faf05d6ac28ab88') {
  throw new Error('Expected the P2-14 frozen D26 material snapshot');
}
await mkdir(out,{recursive:true});
const browser=await webkit.launch();
const result=[];
try {
  for (const theme of ['silver','black']) {
    const page=await browser.newPage({viewport:{width:1600,height:1000},deviceScaleFactor:2});
    try {
      await page.addInitScript(()=>localStorage.setItem('d26zoom','1'));
      await page.clock.install();
      await page.goto(pathToFileURL(prototype).href);
      await page.waitForFunction(()=>window.D26?.stats().draws>0);
      await page.evaluate(theme=>{
        document.querySelector('#fit').style.transform='none';
        D14.set({scen:'normal',lang:'en',theme,themeMode:theme,range:'w',act:'steady'});
        D14.form('deck',{noAnim:true});
      },theme==='silver'?'s':'k');
      await page.addStyleTag({content: `
        #deck .wm6,#deck svg.mpl,#deck .k7 span,#deck .k7 svg,#deck .gl6>svg,#deck .starmark { opacity:0!important; }
        #deck .lp8::after { transition:none!important; animation:none!important; }
      `});
      await page.waitForTimeout(250);
      await page.clock.pauseAt(new Date(Date.now()+700));
      for(const state of ['orange','white','off']){
        const boxes=await page.evaluate(state=>{
          const deck=document.querySelector('#deck>.d6'), root=deck.getBoundingClientRect(), keys=deck.querySelectorAll('.k7');
          return [['dark','key-sub-2',6],['grey','key-all',4],['light','key-page-quota',11],['model','key-model-1',15]].map(([style,id,index])=>{
            const e=keys[index].querySelector('.lp8');
            e.classList.remove('lp9o','on8');
            if(state==='off')delete e.dataset.g;
            else {e.classList.add(state==='orange'?'lp9o':'on8'); e.dataset.g=state==='orange'?'o':'w';}
            const b=e.getBoundingClientRect();
            return {style,id:id+'-lamp',cx:b.x-root.x+b.width/2,cy:b.y-root.y+b.height/2,w:b.width,h:b.height};
          });
        },state);
        await page.locator('#deck > .d6').screenshot({path:join(out,`${theme}-${state}.png`)});
        result.push(...boxes.map(box=>({...box,theme,state})));
      }
      const tiers=await page.evaluate(()=>{
        const deck=document.querySelector('#deck>.d6'),root=deck.getBoundingClientRect();
        return [...deck.querySelectorAll('.l6')].map(e=>{const r=e.getBoundingClientRect();return [r.x-root.x,r.y-root.y,r.width,r.height];});
      });
      console.log(theme,'tiers',JSON.stringify(tiers));
    } finally {await page.close();}
  }
} finally {await browser.close();}
await writeFile(join(out,'lamps.json'),JSON.stringify(result,null,2));
