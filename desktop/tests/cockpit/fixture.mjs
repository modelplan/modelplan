// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { origin } from './port.mjs';
import { withQuotaDisplay } from './quota-display-fixture.mjs';
export const pageId='00000000-0000-4000-8000-000000000001';
export const sessionId='00000000-0000-4000-8000-000000000002';
export const source={origin,isMainFrame:true};
// Q1: an older client never negotiated windowDeadlinesV1, so the engine sends it no display deadlines. Scenarios that
// move a window's clocks by hand model that client; the full-field capture's fixed deadlines would otherwise end them.
export function withoutDeadlines(value) {
  for(const row of value.projection.rows)for(const account of row.accounts){
    delete account.nextChangeAt;
    if(account.credits){delete account.credits.observedAt;delete account.credits.displayUntil;}
    for(const window of account.windows){delete window.displayUntil;delete window.displayEnds;delete window.nextChangeAt;}
  }
  for(const group of value.subscriptions??[])for(const member of group.accounts)withoutDeadlines({projection:{rows:[{accounts:[member.account]}]}});
  return value;
}
export const capture=()=>JSON.parse(readFileSync(new URL('../../../schema/app-cli/captures/WireCockpitData.json',import.meta.url)));
// A hand-made display gets the quotaDisplay Go would send for it. rawCommands sends every payload as it is (transport tests).
export function commands() {
  const send=rawCommands();
  return (type,extra={})=>send(type,type==='display'&&extra.data?.projection?{...extra,data:withQuotaDisplay(extra.data)}:extra);
}
export function rawCommands() {
  let sequence=0;
  return (type,extra={})=>JSON.stringify({version:2,pageId,sessionId,requestId:`00000000-0000-4000-8000-${String(++sequence).padStart(12,'0')}`,sequence:String(sequence),storeEpoch:'epoch-z',generation:'41',viewRevision:'3',type,...extra});
}
export const appearance={theme:'night',locale:'en',reduceMotion:false,reduceTransparency:false,showProjectNames:true};
export const shell={profile:'open',attached:true,forcedClosed:false,tier:'tall',scope:'all'};
export function sample() {
  const value=capture();
  // Generic browser scenarios model an older client without negotiated details.
  delete value.details;
  for(const window of Object.values(value.history?.usage??{}))if(window && typeof window==='object')delete window.bindings;
  withoutDeadlines(value);
  // The scenarios below rewrite windows and clocks. Keep engine verdicts in capture() for tests using the original facts.
  for(const row of value.projection.rows){
    delete row.quotaDisplay;
    for(const account of row.accounts)delete account.quotaDisplay;
  }
  for(const group of value.subscriptions)for(const {account} of group.accounts)delete account.quotaDisplay;
  // The local day the engine counted on: the browser specs' clock is on this day unless a test moves it.
  value.calculatedOn='2026-11-04';
  const seed=value.projection.rows[0];
  value.projection.rows=[["codex","Codex"],["claude","Claude Code"],["cursor","Cursor"],["gemini","Gemini CLI"]].map(([id,name],index)=>{const row=structuredClone(seed);row.id=id;row.name={en:name,zh:name};if(index)row.accounts.forEach(a=>{a.subscriptionRef=null;a.accountLocator=null;});return row;});
  // All structure comes from a real Go encoding; only synthetic display labels
  // and a finite reading vary for deterministic, legible visual scenarios.
  value.projection.rows.forEach(row=>{
    row.reason.text={en:'Reading available',zh:'已有读数'};
    row.accounts.forEach(account=>{
      account.plan.name={en:'Synthetic plan',zh:'模拟方案'};
      account.observedAt='2026-10-29T12:00:00Z';
      account.windows.forEach(window=>{window.observedAt=null;/* scenarios move the account's clock; the capture's own window time would stay behind */window.remainingPercent=75;window.limitKey='main';window.poolKey='main';delete window.modelScope;window.label={en:'5 hours',zh:'5 小时'};});
    });
  });
  for(const group of value.subscriptions)for(const member of group.accounts)member.account.plan.name={en:'Synthetic plan',zh:'模拟方案'};
  value.projection.rowsSummary.text={en:'Your available readings',zh:'可用读数'};
  return value;
}

// For behavioral tests that exercise a live quota change, construct current
// windows explicitly; leave the historical capture used by visual tests alone.
export function currentSample() {
  const value=sample(),deadline=new Date(Date.now()+3600000).toISOString();
  for(const row of value.projection.rows)for(const account of row.accounts){
    account.valueState='current';account.freshUntil=deadline;
    for(const window of account.windows){window.current=true;window.validUntil=deadline;window.resetsAt=null;}
  }
  return value;
}
// The porthole flicker (owner D39/D-H) is the one continuous decoration; c-porthole-still.spec.mjs owns its
// gates (active, open, Reduce Motion) and counts it there. Specs about other motion see the page without it.
export async function excludePortholeFlicker(page){
  await page.addInitScript(()=>{
    const own=Document.prototype.getAnimations;
    Document.prototype.getAnimations=function(){return own.call(this).filter(a=>!a.effect?.target?.closest?.('.ck-still'));};
    const style=window.getComputedStyle;
    window.getComputedStyle=function(element,pseudo){const s=style.call(window,element,pseudo);return element?.closest?.('.ck-still')?new Proxy(s,{get:(t,k)=>k==='animationIterationCount'?'1':Reflect.get(t,k)}):s;};
  });
}

// A client that negotiated details, with the shape the engine sends: the verified publication and
// no session or Today producer yet (#549, #548). Unlike visualFixture(), this models the normal entry.
export function sampleWithDetails(){
 const data=sample();
 data.details={version:1,sources:['quota-reserve','quota-thresholds'],subscriptions:[],sessions:[],sessionCoverage:'unavailable',resetEvents:[],alerts:[],publication:{contractVersion:1,publicationId:'0123456789abcdef01234567',publishedAt:'2026-10-24T12:00:00Z',source:'client',truncated:false,models:[
  {id:'model-a',name:'Alpha',developerId:'openai',recommended:'medium',efforts:[{effort:'low',label:'Low',star:false,ability:30,cost:1,time:null},{effort:'medium',label:'Med',star:true,ability:40,cost:2,time:null}]},
  {id:'model-b',name:'Bravo',developerId:'anthropic',recommended:'high',efforts:[{effort:'high',label:'High',star:true,ability:50,cost:3,time:null}]},
 ]}};
 return data;
}

/** This device's recorded history of the given sessions, with their totals as the tokens of every range. Only a history
 * session states the tokens of the shown range (#4078); a live or recent session's total spans all its recorded days. */
export function historyOfSessions(recent){
 const sums=total=>({total,input:total,output:0,cacheRead:0,cacheWrite:0,complete:true});
 const none={tokens:sums(0),costUsd:null,costState:'unpriced',count:0,share:0};
 const sessions=recent.map(({sessionRef,source,subscriptionRef,model,effort,lastObservedAt,totalTokens})=>({
  sessionRef,source,subscriptionRef,model,effort,lastObservedAt,firstObservedAt:lastObservedAt,tokens:sums(totalTokens),
  projectRef:null,projectKind:'none',projectState:'none',projectLabel:null,title:model,modelApprox:false,
  costUsd:null,costState:'unpriced',running:false,share:0.25}));
 const usage={tokens:sums(recent.reduce((sum,session)=>sum+session.totalTokens,0)),costUsd:null,costState:'unpriced',
  projectCount:0,sessionCount:sessions.length,projects:[],sessions,otherProjects:none,otherSessions:none,backgroundReview:null};
 const entity={entities:0,top:[],totalObservedOutputTokens:0};
 const ranking={attribution:'source',measure:'observed-output-tokens',recent7d:entity,recent30d:entity};
 return {version:1,coverage:'local-history',dailyFrom:null,recordingSince:null,cycles:[],daily:[],hourly:[],
  sources:['codex'],tools:ranking,models:ranking,projects:{recent7d:[],recent30d:[]},subscriptions:[],
  usage:{measure:'total-tokens',today:usage,recent7d:usage,recent30d:usage}};
}
