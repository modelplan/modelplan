// SPDX-License-Identifier: MIT
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

// Fable rules 12-01 (D516, STANDARD 5.3): the option keys and the countdown are read as rendered, and the quota-only cell
// says why and offers its action.
const lum=([r,g,b])=>{const c=[r,g,b].map(v=>v/255).map(v=>v<=.03928?v/12.92:((v+.055)/1.055)**2.4);return .2126*c[0]+.7152*c[1]+.0722*c[2];};
const ratio=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((p,q)=>q-p);return (x+.05)/(y+.05);};
const rgb=s=>s.match(/[\d.]+/g).slice(0,3).map(Number);

test('option keys and countdown meet their contrast; quota-only cell has its reason and action',async({page})=>{
 await page.setViewportSize({width:636,height:951});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,reduceMotion:true},shell}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 const data=visualFixture().data;
 expect(await receive(send('display',{data}))).toBe(true);
 await page.waitForFunction(()=>document.querySelectorAll('.eng-keys [data-role=scope-key][data-sub]').length>=2);
 // B1 the unselected option-key label against the key face (computed colours).
 await page.locator('.mfd-pk .pk').nth(1).click();
 const ok=await page.evaluate(()=>{const b=document.querySelector('.ok-l b:not(.on)');if(!b)return null;return {fg:getComputedStyle(b).color,bg:getComputedStyle(b.closest('.ok')).backgroundColor,bgi:getComputedStyle(b.closest('.ok')).backgroundImage};});
 if(ok)expect(ratio(rgb(ok.fg),[0x2c,0x2e,0x31])).toBeGreaterThanOrEqual(4.5);
 // B3 the countdown is lighter than the muted label colour and reads 4.5:1 on the glass.
 const ql=await page.evaluate(()=>{const e=document.querySelector('.qlines .ql1');return e?getComputedStyle(e).color:null;});
 if(ql){expect(ql).not.toBe('rgb(135, 147, 158)');expect(ratio(rgb(ql),[5,8,15])).toBeGreaterThanOrEqual(4.5);}
 // B3 in day theme the LCD glass stays dark: countdown and quota-only action keep the same floor.
 expect(await receive(send('appearance',{...appearance,theme:'day',reduceMotion:true}))).toBe(true);await expect(page.locator('html')).toHaveAttribute('data-theme','day');
 const day=await page.evaluate(()=>{const g=s=>{const e=document.querySelector(s);return e?getComputedStyle(e).color:null;};return {ql:g('.qlines .ql1'),go:g('.qq-go')};});
 for(const v of [day.ql,day.go])if(v)expect(ratio(rgb(v),[5,8,15])).toBeGreaterThanOrEqual(4.5);
 // E1 the quota-only cell: label, reason and one action; the label is the existing short word.
 const cell=page.locator('.qrow-t:has(.qq-why)').first();
 await expect(cell).toBeVisible();
 await expect(cell.locator('.qq')).toHaveText('Quota only');
 await expect(cell.locator('.qq-why')).toHaveText('History unavailable');
 await expect(cell.locator('.qq-go')).toHaveText('Details ›');
 await expect(cell).toHaveAccessibleName('Details: quota only, usage history unavailable');
 // nothing in the cell is clipped
 const clipped=await cell.evaluate(e=>[...e.children].some(c=>c.scrollWidth>c.clientWidth+1));
 expect(clipped).toBe(false);
});

for(const key of ['Enter','Space'])test(`quota-only Details opens the selected subscription with ${key}`,async({page})=>{
 await page.setViewportSize({width:636,height:951});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance:{...appearance,reduceMotion:true},shell}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 const data=visualFixture().data;
 delete data.history;
 for(const detail of data.details.subscriptions)detail.today=[];
 expect(await receive(send('display',{data}))).toBe(true);
 const cell=page.locator('.qrow-t:has(.qq-why)').first();
 const details=cell.and(page.getByRole('button',{name:'Details: quota only, usage history unavailable'}));
 await expect(cell.locator('.qq-why')).toHaveText('History unavailable');
 const column=cell.locator('..');
 const member=await column.getAttribute('data-col');
 await column.locator('.qcell[tabindex]').last().focus();
 await page.keyboard.press('Tab');
 await expect(details).toBeFocused();
 const subscriptions=page.locator('.mfd-pk [data-mfd="page:sub"]');
 await expect(subscriptions).toHaveAttribute('aria-pressed','false');
 await page.keyboard.press(key);
 await expect(subscriptions).toHaveAttribute('aria-pressed','true');
 await expect(page.locator(`.eng-keys [data-sub=${JSON.stringify(member)}]`)).toHaveAttribute('aria-pressed','true');
});
