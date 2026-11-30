// SPDX-License-Identifier: MIT
// Post-merge sampling #930 (2026-11-14), with Settings' "show all models" off (D123):
// (1) a model used earlier this week is "in use" through the recorded sessions (details.recentSessions), not only the
//     live ones, so it leads the set (D123); D391 (owner 11-22): the recorded session counts only when a ticked
//     subscription runs its tool — one of no subscription keeps no model (g3-178 covers the exclusion);
// (2) a stale reading does not remove a subscription's published models: the plan is still the user's.
// The built page through its normal bridge; synthetic data only.
import {test,expect} from '../../../cockpit/node_modules/@playwright/test/index.mjs';
import {appearance,commands,pageId,shell,excludePortholeFlicker} from '../fixture.mjs';
import {visualFixture} from '../visual-fixture.mjs';

test.beforeEach(async({page})=>excludePortholeFlicker(page));
const model=(id,developerId)=>({id,name:'Synthetic '+id,developerId,recommended:'medium',efforts:[{effort:'low',label:'Low',star:false,ability:30,cost:1,time:null},{effort:'medium',label:'Med',star:true,ability:40,cost:2,time:null}]});
const CLAUDE='0000000000000002';
function fixture(){
 const data=visualFixture().data;
 const publication=[model('gpt-a','openai'),model('gpt-b','openai'),model('claude-a','anthropic')];
 data.details.publication={contractVersion:1,publicationId:'0123456789abcdef01234567',publishedAt:'2026-10-24T12:00:00Z',source:'client',truncated:true,models:publication};
 data.details.publishedModels=[...publication,model('claude-b','anthropic'),model('gemini-a','google'),model('gpt-c','openai'),model('grok-a','xai')];
 data.details.sessions=[];
 return data;
}
async function open(page,data){
 await page.addInitScript(()=>{window.webkit={messageHandlers:{cockpit:{postMessage(){}}}};});
 await page.goto('/?pageId='+pageId);await page.waitForFunction(()=>!!window.modelPlanCockpit);
 const send=commands(),receive=raw=>page.evaluate(raw=>window.modelPlanCockpit.receive(raw),raw);
 expect(await receive(send('load',{appearance,shell,redBelow:25}))).toBe(true);
 expect(await receive(send('visibility',{visible:true,occluded:false,key:true}))).toBe(true);
 expect(await receive(send('display',{data}))).toBe(true);
 return {send,receive};
}
const names=page=>page.locator('.fd-ch:not(.empty) .fd-strip').evaluateAll(list=>list.map(e=>e.getAttribute('aria-label').split(':')[0]));
const allNames=async page=>{const out=[];const lcd=page.locator('.bank-lcd');const total=await lcd.count()?Number((await lcd.textContent()).match(/\/(\d+)/)[1]):1;
 for(let i=0;i<total;i++){out.push(...await names(page));if(i<total-1)await page.locator('[data-bank="1"]').click();}return out;};

test('D494 a model recorded two days ago by a ticked tool, without a live session, sorts by 7-day tokens and does not lead',async({page})=>{
	const data=fixture();
	data.details.recentSessions=[{sessionRef:'00000000000000b1',source:'claude',subscriptionRef:null,model:'claude-b',effort:'medium',projectLabel:null,lastObservedAt:new Date(Date.now()-2*86_400_000).toISOString()}];
	await open(page,data);
	const all=await allNames(page);
	// The claude subscription runs the tool, so its recorded session is admitted (D391) and the model stays in the set (D135),
	// but D494 (owner 11-29): only a session running right now leads; a recorded one no longer lifts the model.
	expect(all).toContain('Synthetic claude-b');expect(all[0]).not.toBe('Synthetic claude-b');
});

test('D494 the same model with a session running now leads the faders',async({page})=>{
	const data=fixture();
	data.details.sessions=[{sessionRef:'00000000000000b2',source:'claude',subscriptionRef:null,model:'claude-b',effort:'medium',projectLabel:null,lastObservedAt:new Date().toISOString(),state:'running',rate:null}];
	await open(page,data);
	expect((await allNames(page))[0]).toBe('Synthetic claude-b');
});

test('sampling-930 a stale reading keeps the subscription\'s published models',async({page})=>{
 const data=fixture();
 for(const row of data.projection.rows)if(row.id==='claude')for(const account of row.accounts)account.valueState='retained';
 for(const s of data.subscriptions)for(const a of s.accounts)if(a.tool==='claude')a.account.valueState='retained';
 const {send,receive}=await open(page,data);
 expect([...await allNames(page)].sort()).toEqual(['Synthetic claude-a','Synthetic claude-b','Synthetic gemini-a','Synthetic gpt-a','Synthetic gpt-b','Synthetic gpt-c']);
 expect(await receive(send('shell',{...shell,scope:CLAUDE}))).toBe(true);
 expect([...await allNames(page)].sort()).toEqual(['Synthetic claude-a','Synthetic claude-b']);
});
